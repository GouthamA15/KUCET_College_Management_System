import { z } from 'zod';
import { apiError, apiResponse, getAuthUser } from '@/lib/api-utils';
import {
  AdmissionDownloadError,
  MAX_BULK_EXPORT_SIZE,
  authorizeAdmissionDownload,
  getCanonicalIdentifier,
  resolveCustomIdentifiers,
} from '@/services/admission/AdmissionFormDownloadService';
import logger from '@/lib/logger';

const validateSchema = z.object({
  workflow: z.enum(['draft', 'finalize']),
  branch: z.string().trim().max(80).optional().nullable(),
  identifiers: z.union([z.string().max(20000), z.array(z.string().max(60)).max(MAX_BULK_EXPORT_SIZE * 2)]),
});

export async function POST(req) {
  try {
    const user = await getAuthUser();
    if (!user) {
      return apiError('Unauthorized', 401);
    }
    authorizeAdmissionDownload(user);

    const rawBody = await req.json().catch(() => null);
    const parsed = validateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return apiError(parsed.error.issues?.[0]?.message || 'Invalid validation request.', 400);
    }

    const result = await resolveCustomIdentifiers({
      identifiers: parsed.data.identifiers,
      workflow: parsed.data.workflow,
      branch: null,
    });

    return apiResponse({
      totalProvided: result.totalProvided,
      uniqueCount: result.uniqueCount,
      validCount: result.validRecords.length,
      duplicates: result.duplicates,
      notFound: result.notFound,
      wrongWorkflow: result.wrongWorkflow,
      wrongBranch: result.wrongBranch,
      validIdentifiers: result.validRecords.map((r) => ({
        id: r.id,
        identifier: getCanonicalIdentifier(r),
        branch: r.branch,
        name: r.name,
      })),
    });
  } catch (err) {
    if (err instanceof AdmissionDownloadError) {
      return apiError(err.message, err.statusCode, err.details);
    }
    logger.error({ err: err?.message }, 'Failed to validate custom admission identifiers');
    return apiError('Failed to validate identifiers.', 500);
  }
}
