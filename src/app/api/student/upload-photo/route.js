import logger from '@/lib/logger';
import { db } from '@/db';
import { students, studentImages } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { apiError, apiResponse, getAuthUser } from '@/lib/api-utils';
import { storage } from '@/lib/providers';

export async function POST(req) {
  const user = await getAuthUser('student');
  if (!user) {
    return apiError('Please login again.', 401);
  }

  try {
    const body = await req.json();
    const { roll_no, pfp } = body;

    if (!roll_no) {
      return apiError('Missing roll_no parameter.', 400);
    }

    // Security check: Student can only update their own photo
    if (user.roll_no !== roll_no) {
      return apiError('Forbidden: Access denied.', 403);
    }

    const student = await db.query.students.findFirst({
      columns: { id: true },
      where: eq(students.roll_no, roll_no)
    });

    if (!student) {
      return apiError('Student record not found.', 404);
    }
    const studentId = student.id;

    if (pfp) {
      // 1. Authoritative server-side security validation, normalization, and quality checks
      const {
        validateAndNormalizeStudentMedia,
        isValidationPersistable,
        buildValidationErrorPayload,
        toNormalizedDataUri,
      } = await import('@/services/media/StudentMediaValidationService');

      const validation = await validateAndNormalizeStudentMedia(pfp, {
        type: 'photo',
        source: 'student_upload_photo',
      });

      if (!isValidationPersistable(validation)) {
        return new Response(
          JSON.stringify(buildValidationErrorPayload(validation, 'Photograph')),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // 2. Capture existing photo key BEFORE replacing (safe ordering: do NOT delete yet!)
      const existing = await db.query.studentImages.findFirst({
        where: eq(studentImages.student_id, studentId)
      });
      const oldPfpKey = existing?.pfp || null;

      // 3. Upload normalized image with a new storage key
      let pfpStorageKey;
      try {
        const { STORAGE_FOLDERS } = await import('@/lib/storage-config');
        const uploadRes = await storage.upload(
          toNormalizedDataUri(validation),
          STORAGE_FOLDERS.STUDENTS_PFP
        );
        pfpStorageKey = uploadRes?.path || uploadRes;
      } catch (uploadError) {
        logger.error("Storage upload failed:", uploadError);
        return apiError(`Upload failed: ${uploadError.message}`, 500);
      }

      if (!pfpStorageKey || typeof pfpStorageKey !== 'string') {
        return apiError('Upload failed: Invalid storage key returned.', 500);
      }

      // 4. Update Database with storage key (NOT a URL); rollback new file on DB failure
      try {
        await db.insert(studentImages)
          .values({
            student_id: studentId,
            pfp: pfpStorageKey
          })
          .onDuplicateKeyUpdate({ set: { pfp: pfpStorageKey } });
      } catch (dbError) {
        logger.error("Database update failed for student pfp:", dbError);
        await storage.delete(pfpStorageKey).catch(() => {});
        return apiError('Database update failed.', 500);
      }

      // 5. Delete old photo ONLY after DB update succeeds
      if (oldPfpKey && oldPfpKey !== pfpStorageKey) {
        await storage.delete(oldPfpKey).catch(err => {
          logger.warn('Old photo deletion warning (non-fatal):', err.message);
        });
      }

      // 6. Real-time broadcast for React refresh
      try {
        const { broadcastUpdate } = await import('@/lib/sse');
        broadcastUpdate('PROFILE_PHOTO_UPDATED', { roll_no, student_id: studentId });
      } catch (e) {
        logger.warn('SSE broadcast failed (non-fatal):', e.message);
      }

      return apiResponse({
        success: true,
        validationStatus: validation.status,
        wasAutoCorrected: validation.wasAutoCorrected,
        issues: validation.issues,
      });

    } else {
      // Remove picture action
      try {
        const existing = await db.query.studentImages.findFirst({
          where: eq(studentImages.student_id, studentId)
        });

        if (existing?.pfp) {
          await storage.delete(existing.pfp).catch(err => {
            logger.error("Storage deletion warning:", err);
          });
        }

        await db.delete(studentImages).where(eq(studentImages.student_id, studentId));

        // 6. Real-time broadcast for React refresh
        try {
          const { broadcastUpdate } = await import('@/lib/sse');
          broadcastUpdate('PROFILE_PHOTO_REMOVED', { roll_no, student_id: studentId });
        } catch (e) {
          logger.warn('SSE broadcast failed (non-fatal):', e.message);
        }
      } catch (dbError) {
        logger.error("Database deletion failed for student pfp:", dbError);
        return apiError('Database update failed.', 500);
      }
    }

    return apiResponse({ success: true });
  } catch (err) {
    logger.error("Unexpected photo upload route error:", err);
    return apiError('Unexpected server error.', 500);
  }
}
