import logger from '@/lib/logger';
import { db } from '@/db';
import { studentRequests, studentRequestImages } from '@/db/schema';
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
    // Least privilege: financial/certificate-review roles + HODs endorsing Stage 1 Bonafide/NOC requests
    // (excludes generic staff and non-HOD faculty)
    const authorizedRoles = ['admin', 'super_admin', 'principal', 'admission', 'admission_clerk', 'scholarship', 'scholarship_clerk', 'finance', 'hod'];
    if (authorizedRoles.includes(role) || user.is_principal || (role === 'faculty' && Boolean(user.is_hod))) {
      isAuthorized = true;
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
