import { wrapHandler, apiError, apiResponse } from '@/lib/api-utils';
import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';
import { z } from 'zod';
import logger from '@/lib/logger';

const previewSchema = z.object({
  academic_year: z.string().min(4),
  branch: z.string().min(1),
  semester: z.number().int().min(1).max(8),
  subject_code: z.string().optional().nullable(),
  batch_1_range: z.string().optional().nullable(),
  batch_2_range: z.string().optional().nullable(),
  manual_overrides: z.record(z.union([z.number(), z.string()])).optional().default({})
});

export const POST = wrapHandler({
  auth: ['hod', 'faculty', 'admin'],
  handler: async (req, { user }) => {
    const json = await req.json();
    const parsed = previewSchema.safeParse(json);
    if (!parsed.success) {
      return apiError(parsed.error.errors[0]?.message || 'Invalid parameters', 400);
    }

    const { academic_year, branch, semester, subject_code, batch_1_range, batch_2_range, manual_overrides } = parsed.data;
    const normBranch = String(branch).trim().toUpperCase();

    const permissions = await LabBatchAllocationService.resolveLabAllocationPermissions({
      user,
      academicYear: academic_year,
      branch: normBranch,
      semester,
      subjectCode: subject_code || null
    });

    if (!permissions.authorized) {
      return apiError(
        'Forbidden: You are not authorized to preview batch allocations for this subject/cohort.',
        403,
        { code: 'FORBIDDEN_ALLOCATION_ACCESS' }
      );
    }

    if (!permissions.can_manage_allocation) {
      logger.warn({
        staffId: user?.id,
        role: user?.role,
        academicYear: academic_year,
        branch: normBranch,
        semester,
        subjectCode: subject_code || null
      }, '[LAB_BATCH_PREVIEW_DENIED] Read-only observer attempted interactive batch range preview');
      return apiError(
        'Forbidden: Only the faculty member assigned to teach this practical subject can preview or modify batch ranges. Administrative oversight is strictly read-only.',
        403,
        { code: 'FORBIDDEN_ALLOCATION_OWNER' }
      );
    }

    try {
      const preview = await LabBatchAllocationService.previewBatchAllocation({
        academicYear: academic_year,
        branch: normBranch,
        semester,
        batch1Range: batch_1_range || '',
        batch2Range: batch_2_range || '',
        manualOverrides: manual_overrides || {}
      });

      return apiResponse({
        data: preview,
        meta: {
          can_manage_allocation: permissions.can_manage_allocation,
          is_read_only_oversight: permissions.is_read_only_oversight,
          mode: permissions.mode,
          assigned_faculty: permissions.assigned_faculty
        }
      });
    } catch (err) {
      return apiError(err.message, err.statusCode || 400, err.code ? { code: err.code } : null);
    }
  }
});
