import { NextResponse } from 'next/server';
import { apiError, getAuthUser, logAudit } from '@/lib/api-utils';
import {
  AdmissionDownloadError,
  authorizeAdmissionDownload,
  buildSafePdfFilename,
  generateAdmissionPdfBuffer,
  getEligibleDraftById,
} from '@/services/admission/AdmissionFormDownloadService';
import logger from '@/lib/logger';

export async function GET(req, context) {
  try {
    const user = await getAuthUser();
    if (!user) {
      return apiError('Unauthorized', 401);
    }
    authorizeAdmissionDownload(user);

    const params = await context?.params;
    const id = params?.id;
    const { searchParams } = new URL(req.url);
    const workflow = searchParams.get('workflow') || '';
    const branch = searchParams.get('branch') || null;

    const draft = await getEligibleDraftById({ id, workflow, branch });
    const pdfBuffer = await generateAdmissionPdfBuffer(draft);
    const filename = buildSafePdfFilename(draft);

    try {
      const normalizedUserType = String(user.role || '').toLowerCase() === 'admin' ? 'admin' : 'staff';
      await logAudit(req, {
        userId: user.staffId || user.id || null,
        userType: normalizedUserType,
        action: 'DOWNLOAD_ADMISSION_FORM_PDF',
        targetId: String(draft.id),
        targetType: 'admission_draft',
        after: { workflow, branch: draft.branch, status: draft.status },
      });
    } catch (auditErr) {
      logger.warn({ err: auditErr?.message, draftId: draft.id }, 'Audit log failed for admission PDF download');
    }

    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(pdfBuffer.length),
        'Cache-Control': 'private, no-cache, no-store, max-age=0, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      },
    });
  } catch (err) {
    if (err instanceof AdmissionDownloadError) {
      return apiError(err.message, err.statusCode, err.details);
    }
    logger.error({ err: err?.message }, 'Failed to download individual admission form PDF');
    return apiError('Failed to generate admission form PDF.', 500);
  }
}
