import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, getAuthUser, logAudit } from '@/lib/api-utils';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import {
  AdmissionDownloadError,
  MAX_BULK_EXPORT_SIZE,
  authorizeAdmissionDownload,
  generateBulkAdmissionFormsZip,
} from '@/services/admission/AdmissionFormDownloadService';
import logger from '@/lib/logger';

const bulkDownloadSchema = z.object({
  workflow: z.enum(['draft', 'finalize']),
  mode: z.enum(['branch', 'selected', 'custom']),
  branch: z.string().trim().max(80).optional().nullable(),
  entranceExam: z.string().trim().max(60).optional().nullable(),
  entryYear: z.union([z.number().int().min(2000).max(2100), z.string().trim().max(10), z.null(), z.undefined()]).optional(),
  ids: z.array(z.union([z.number().int().positive(), z.string().regex(/^\d+$/)])).max(MAX_BULK_EXPORT_SIZE * 2).optional(),
  identifiers: z.union([z.string().max(20000), z.array(z.string().max(60)).max(MAX_BULK_EXPORT_SIZE * 2)]).optional(),
});

export async function POST(req) {
  try {
    const user = await getAuthUser();
    if (!user) {
      return apiError('Unauthorized', 401);
    }
    authorizeAdmissionDownload(user);

    const rateCheck = await checkRateLimit(getTieredKey(req, 'admission-forms-bulk-zip'), 15, 600);
    if (!rateCheck.success) {
      return apiError('Too many bulk download requests. Please wait before trying again.', 429);
    }

    const rawBody = await req.json().catch(() => null);
    const parsed = bulkDownloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return apiError(parsed.error.issues?.[0]?.message || 'Invalid bulk download request.', 400);
    }

    const payload = parsed.data;
    const { buffer, filename, summary } = await generateBulkAdmissionFormsZip({
      workflow: payload.workflow,
      mode: payload.mode,
      branch: payload.branch || 'ALL',
      entranceExam: payload.entranceExam || null,
      entryYear: payload.entryYear ?? null,
      ids: payload.ids || [],
      identifiers: payload.identifiers || '',
    });

    try {
      const normalizedUserType = String(user.role || '').toLowerCase() === 'admin' ? 'admin' : 'staff';
      await logAudit(req, {
        userId: user.staffId || user.id || null,
        userType: normalizedUserType,
        action: 'BULK_DOWNLOAD_ADMISSION_FORMS_ZIP',
        targetId: `${payload.workflow}:${payload.mode}:${summary.branch}`,
        targetType: 'admission_draft_export',
        after: {
          workflow: summary.workflow,
          mode: summary.mode,
          branch: summary.branch,
          requested: summary.requested,
          generated: summary.generated,
          duplicateCount: summary.duplicateCount,
          notFoundCount: summary.notFoundCount,
          wrongWorkflowCount: summary.wrongWorkflowCount,
          wrongBranchCount: summary.wrongBranchCount,
          failedCount: summary.failedCount,
        },
      });
    } catch (auditErr) {
      logger.warn({ err: auditErr?.message }, 'Audit log failed for bulk admission ZIP download');
    }

    const headerSummary = Buffer.from(JSON.stringify({
      requested: summary.requested,
      generated: summary.generated,
      duplicateCount: summary.duplicateCount,
      notFoundCount: summary.notFoundCount,
      wrongWorkflowCount: summary.wrongWorkflowCount,
      wrongBranchCount: summary.wrongBranchCount,
      failedCount: summary.failedCount,
    })).toString('base64');

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, no-cache, no-store, max-age=0, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'X-Export-Summary': headerSummary,
      },
    });
  } catch (err) {
    if (err instanceof AdmissionDownloadError) {
      return apiError(err.message, err.statusCode, err.details);
    }
    logger.error({ err: err?.message }, 'Failed to generate bulk admission forms ZIP');
    return apiError('Failed to generate admission forms ZIP archive.', 500);
  }
}
