import { apiError, _apiResponse, wrapHandler } from '@/lib/api-utils';
import { StudentService } from '@/services/StudentService';
import { studentCreateSchema } from '@/lib/validations/student';
import { getStorageProvider } from '@/lib/providers/storage/factory';
import { STORAGE_FOLDERS } from '@/lib/storage-config';

export const POST = wrapHandler({
  auth: 'admission',
  schema: studentCreateSchema,
  handler: async (req, { data, user }) => {
    if (user.role !== 'admission' && user.role !== 'admin') {
      return apiError('Forbidden: Only admission staff can add students', 403);
    }

    const storage = getStorageProvider();
    const {
      validateAndNormalizeStudentMedia,
      isValidationPersistable,
      buildValidationErrorPayload,
      toNormalizedDataUri,
    } = await import('@/services/media/StudentMediaValidationService');

    let uploadedPfpKey = null;
    let uploadedSigKey = null;

    if (data.pfp && typeof data.pfp === 'string' && data.pfp.startsWith('data:')) {
      const pfpVal = await validateAndNormalizeStudentMedia(data.pfp, {
        type: 'photo',
        source: 'staff_add_student',
      });
      if (!isValidationPersistable(pfpVal)) {
        return new Response(
          JSON.stringify(buildValidationErrorPayload(pfpVal, 'Photograph')),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const pfpRes = await storage.upload(toNormalizedDataUri(pfpVal), STORAGE_FOLDERS.ADMISSION_DRAFTS_PFP);
      uploadedPfpKey = typeof pfpRes === 'string' ? pfpRes : pfpRes?.path;
      data.pfp = uploadedPfpKey;
    }

    if (data.signature && typeof data.signature === 'string' && data.signature.startsWith('data:')) {
      const sigVal = await validateAndNormalizeStudentMedia(data.signature, {
        type: 'signature',
        source: 'staff_add_student',
      });
      if (!isValidationPersistable(sigVal)) {
        if (uploadedPfpKey) {
          await storage.delete(uploadedPfpKey).catch(() => {});
        }
        return new Response(
          JSON.stringify(buildValidationErrorPayload(sigVal, 'Signature')),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const sigRes = await storage.upload(toNormalizedDataUri(sigVal), STORAGE_FOLDERS.ADMISSION_DRAFTS_SIGNATURES);
      uploadedSigKey = typeof sigRes === 'string' ? sigRes : sigRes?.path;
      data.signature = uploadedSigKey;
    }

    const staffId = user.staffId || user.id;
    let studentId;
    try {
      studentId = await StudentService.upsertStudent(data, staffId);
    } catch (err) {
      if (uploadedPfpKey) await storage.delete(uploadedPfpKey).catch(() => {});
      if (uploadedSigKey) await storage.delete(uploadedSigKey).catch(() => {});
      throw err;
    }

    return { 
      success: true, 
      studentId, 
      roll_no: data.roll_no, 
      message: 'Student admitted successfully.' 
    };
  }
});
