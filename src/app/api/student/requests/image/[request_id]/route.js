import logger from '@/lib/logger';
import { db } from '@/db';
import { studentRequests, studentRequestImages, students } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/api-utils';
import { serveAssetResponse } from '@/lib/server-assets';

export async function GET(req, context) {
  try {
    const params = await context.params;
    const { request_id } = params;
    const requestIdNum = parseInt(request_id);

    if (!request_id) {
      return new NextResponse('Request ID required', { status: 400 });
    }

    const user = await getAuthUser();
    if (!user) {
      return new NextResponse('Unauthorized', { status: 401 });
    }

    let isAuthorized = false;
    const role = String(user.role || '').toLowerCase();
    // Least privilege: institutional financial/certificate-review roles without branch isolation
    const authorizedRoles = ['admin', 'super_admin', 'principal', 'admission', 'admission_clerk', 'scholarship', 'scholarship_clerk', 'finance'];
    if (authorizedRoles.includes(role) || user.is_principal) {
      isAuthorized = true;
    } else if (role === 'hod' || (role === 'faculty' && Boolean(user.is_hod))) {
      // HODs may ONLY inspect payment proofs belonging to students within their authorized department(s)
      const rows = await db
        .select({
          student_id: studentRequests.student_id,
          roll_no: students.roll_no,
        })
        .from(studentRequests)
        .innerJoin(students, eq(studentRequests.student_id, students.id))
        .where(eq(studentRequests.request_id, requestIdNum))
        .limit(1);

      if (rows.length > 0 && rows[0].roll_no) {
        const { getBranchFromRoll } = await import('@/lib/rollNumber');
        const studentBranch = getBranchFromRoll(rows[0].roll_no);
        const branchCandidates = [
          ...(Array.isArray(user.authorized_branches) ? user.authorized_branches : []),
          ...(Array.isArray(user.hod_branches) ? user.hod_branches : []),
          ...(user.hod_department_code ? [user.hod_department_code] : []),
          ...(user.branch ? [user.branch] : []),
        ].map((b) => String(b).trim().toUpperCase()).filter(Boolean);

        if (studentBranch && branchCandidates.includes(String(studentBranch).trim().toUpperCase())) {
          isAuthorized = true;
        }
      }
    }

    if (!isAuthorized && user.student_id) {
      const request = await db.query.studentRequests.findFirst({
        columns: { student_id: true },
        where: eq(studentRequests.request_id, requestIdNum)
      });
      if (request && request.student_id === user.student_id) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return new NextResponse('Forbidden', { status: 403 });
    }

    const imageRow = await db.query.studentRequestImages.findFirst({
      where: eq(studentRequestImages.request_id, requestIdNum)
    });

    if (!imageRow || !imageRow.payment_screenshot) {
      return new NextResponse('Image not found', { status: 404 });
    }

    const assetValue = imageRow.payment_screenshot;
    return await serveAssetResponse(assetValue, {
      req,
      cacheControl: 'private, no-store, max-age=0, must-revalidate'
    });

  } catch (error) {
    logger.error('Error serving request image:', error);
    return new NextResponse('Internal Server Error', { status: 500 });
  }
}
