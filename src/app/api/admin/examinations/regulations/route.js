import { z } from 'zod';
import { wrapHandler } from '@/lib/api-utils';
import EnrollmentAndCurriculumService from '@/services/academic/EnrollmentAndCurriculumService';

const upsertRegulationSchema = z.object({
  regulation_code: z.string().trim().min(2).max(50),
  name: z.string().trim().min(2).max(255),
  effective_from_year: z.number().int().min(2000).max(2100),
  min_attendance_percent: z.number().min(0).max(100).optional(),
  condonation_min_percent: z.number().min(0).max(100).optional(),
  max_duration_regular_years: z.number().int().min(4).max(10).nullable().optional(),
  max_duration_lateral_years: z.number().int().min(3).max(10).nullable().optional(),
  require_fee_clearance: z.boolean().optional(),
  grade_scale: z.array(z.object({
    grade: z.string().trim().min(1).max(10),
    min_percent: z.number().min(0).max(100),
    grade_points: z.number().min(0).max(10),
    is_pass: z.boolean().optional(),
  })).nullable().optional(),
  pass_rules: z.object({
    min_see_percent: z.number().min(0).max(100).optional(),
    min_cie_percent: z.number().min(0).max(100).optional(),
    min_total_percent: z.number().min(0).max(100).optional(),
    include_failed_in_sgpa_denominator: z.boolean().optional(),
    cgpa_uses_cleared_only: z.boolean().optional(),
    cgpa_attempt_policy: z.enum(['BEST', 'LATEST']).optional(),
    exclude_mandatory_non_credit: z.boolean().optional(),
  }).nullable().optional(),
  promotion_rules: z.record(z.string(), z.any()).nullable().optional(),
  source_reference: z.string().trim().max(500).nullable().optional(),
});

const verifySchema = z.object({
  regulationId: z.number().int().positive(),
  activate: z.boolean().default(true),
});

export const GET = wrapHandler({
  auth: 'admin',
  handler: async () => {
    const regulations = await EnrollmentAndCurriculumService.listRegulations();
    return { regulations };
  },
});

export const POST = wrapHandler({
  auth: 'admin',
  schema: upsertRegulationSchema,
  handler: async (_req, { data, user }) => {
    const regulation = await EnrollmentAndCurriculumService.upsertRegulation(data, user);
    return { regulation };
  },
});

export const PATCH = wrapHandler({
  auth: 'admin',
  schema: verifySchema,
  handler: async (_req, { data, user }) => {
    const regulation = await EnrollmentAndCurriculumService.verifyAndActivateRegulation({
      regulationId: data.regulationId,
      activate: data.activate,
      adminUser: user,
    });
    return { regulation };
  },
});
