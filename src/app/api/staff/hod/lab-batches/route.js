import { wrapHandler, apiError, apiResponse } from '@/lib/api-utils';
import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';
import { db } from '@/db';
import { facultySubjectAssignments } from '@/db/schema';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import logger from '@/lib/logger';

const saveSchema = z.object({
  academic_year: z.string().min(4),
  branch: z.string().min(1),
  semester: z.number().int().min(1).max(8),
  subject_code: z.string().min(1),
  batch_1_name: z.string().trim().max(50).default('Batch 1'),
  batch_2_name: z.string().trim().max(50).default('Batch 2'),
  batch_1_student_ids: z.array(z.number().int().positive()).default([]),
  batch_2_student_ids: z.array(z.number().int().positive()).default([]),
  change_reason: z.string().trim().optional().nullable(),
  auto_publish: z.boolean().default(false)
});

const putSchema = z.object({
  allocation_id: z.number().int().positive(),
  action: z.enum(['PUBLISH']),
  change_reason: z.string().trim().optional().nullable()
});

export const GET = wrapHandler({
  auth: ['hod', 'faculty', 'admin'],
  handler: async (req, { user }) => {
    const { searchParams } = new URL(req.url);
    const academic_year = searchParams.get('academic_year');
    const branch = searchParams.get('branch');
    const semesterStr = searchParams.get('semester');
    const subject_code = searchParams.get('subject_code');

    if (!academic_year || !branch || !semesterStr) {
      return apiError('academic_year, branch, and semester are required', 400);
    }

    const semester = parseInt(semesterStr, 10);
    if (isNaN(semester)) return apiError('Invalid semester', 400);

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
        'Forbidden: You are neither assigned to this practical subject nor authorized for cohort oversight.',
        403,
        { code: 'FORBIDDEN_ALLOCATION_ACCESS' }
      );
    }

    try {
      if (subject_code) {
        let details = await LabBatchAllocationService.getAllocation({
          academicYear: academic_year,
          branch: normBranch,
          semester,
          subjectCode: subject_code
        });
        if (!details) {
          details = await LabBatchAllocationService.getUnconfiguredCohortOverview({
            academicYear: academic_year,
            branch: normBranch,
            semester
          });
        }
        details.can_manage_allocation = permissions.can_manage_allocation;
        details.is_read_only_oversight = permissions.is_read_only_oversight;
        details.assigned_faculty = permissions.assigned_faculty;
        details.assigned_faculty_list = permissions.assigned_faculty_list;
        return apiResponse({
          data: details,
          meta: {
            academic_year,
            branch: normBranch,
            semester,
            subject_code,
            can_manage_allocation: permissions.can_manage_allocation,
            is_read_only_oversight: permissions.is_read_only_oversight,
            mode: permissions.mode,
            assigned_faculty: permissions.assigned_faculty,
            assigned_faculty_list: permissions.assigned_faculty_list
          }
        });
      }

      const list = await LabBatchAllocationService.listCohortAllocations({
        academicYear: academic_year,
        branch: normBranch,
        semester
      });

      if (!permissions.has_oversight_role) {
        const ownRows = await db.select({
          subject_code: facultySubjectAssignments.subject_code,
          is_active: facultySubjectAssignments.is_active
        })
          .from(facultySubjectAssignments)
          .where(and(
            eq(facultySubjectAssignments.staff_account_id, Number(user.id)),
            eq(facultySubjectAssignments.academic_year, academic_year),
            eq(facultySubjectAssignments.branch, normBranch),
            eq(facultySubjectAssignments.course_semester, semester)
          ));
        const ownSubjects = new Set(
          ownRows
            .filter(r => r && r.is_active !== false && r.is_active !== 0)
            .map(r => r.subject_code)
        );
        return apiResponse({
          data: list.filter(item => ownSubjects.has(item.subject_code)),
          meta: {
            can_manage_allocation: permissions.can_manage_allocation,
            is_read_only_oversight: permissions.is_read_only_oversight,
            mode: permissions.mode
          }
        });
      }

      return apiResponse({
        data: list,
        meta: {
          can_manage_allocation: permissions.can_manage_allocation,
          is_read_only_oversight: permissions.is_read_only_oversight,
          mode: permissions.mode
        }
      });
    } catch (err) {
      return apiError(err.message, err.statusCode || 500, err.code ? { code: err.code } : null);
    }
  }
});

export const POST = wrapHandler({
  auth: ['hod', 'faculty', 'admin'],
  handler: async (req, { user }) => {
    const json = await req.json();
    const parsed = saveSchema.safeParse(json);
    if (!parsed.success) {
      return apiError(parsed.error?.issues?.[0]?.message || parsed.error?.errors?.[0]?.message || 'Invalid parameters', 400);
    }

    const data = parsed.data;
    const normBranch = String(data.branch).trim().toUpperCase();

    const permissions = await LabBatchAllocationService.resolveLabAllocationPermissions({
      user,
      academicYear: data.academic_year,
      branch: normBranch,
      semester: data.semester,
      subjectCode: data.subject_code
    });

    if (!permissions.can_manage_allocation) {
      logger.warn({
        staffId: user?.id,
        role: user?.role,
        academicYear: data.academic_year,
        branch: normBranch,
        semester: data.semester,
        subjectCode: data.subject_code
      }, '[LAB_BATCH_SAVE_DENIED] Non-assigned caller attempted to save batch allocation');
      return apiError(
        'Forbidden: Only the faculty member assigned to teach this practical subject can configure or save its batch allocation.',
        403,
        { code: 'FORBIDDEN_ALLOCATION_OWNER' }
      );
    }

    try {
      const saved = await LabBatchAllocationService.saveAllocation({
        academicYear: data.academic_year,
        branch: normBranch,
        semester: data.semester,
        subjectCode: data.subject_code,
        batch1Name: data.batch_1_name,
        batch2Name: data.batch_2_name,
        batch1StudentIds: data.batch_1_student_ids,
        batch2StudentIds: data.batch_2_student_ids,
        staffId: user.id,
        changeReason: data.change_reason,
        autoPublish: data.auto_publish
      });

      return apiResponse({
        success: true,
        message: data.auto_publish
          ? 'Lab batch allocation published and locked for the academic period'
          : 'Lab batch allocation draft saved',
        data: saved
      });
    } catch (err) {
      if (err.statusCode === 403) {
        logger.warn({ staffId: user?.id, subjectCode: data.subject_code, code: err.code }, '[LAB_BATCH_SAVE_FORBIDDEN]');
      }
      return apiError(err.message, err.statusCode || 400, err.code ? { code: err.code } : null);
    }
  }
});

export const PUT = wrapHandler({
  auth: ['hod', 'faculty', 'admin'],
  handler: async (req, { user }) => {
    const json = await req.json();
    const parsed = putSchema.safeParse(json);
    if (!parsed.success) {
      return apiError(parsed.error?.issues?.[0]?.message || parsed.error?.errors?.[0]?.message || 'Invalid parameters', 400);
    }

    const { allocation_id, action, change_reason } = parsed.data;

    try {
      if (action === 'PUBLISH') {
        const result = await LabBatchAllocationService.publishAllocation({
          allocationId: allocation_id,
          staffId: user.id,
          reason: change_reason || 'Published by assigned faculty'
        });
        return apiResponse(result);
      }
      return apiError('Unsupported action', 400);
    } catch (err) {
      return apiError(err.message, err.statusCode || 400, err.code ? { code: err.code } : null);
    }
  }
});
