import { z } from 'zod';
import { wrapHandler } from '@/lib/api-utils';
import EnrollmentAndCurriculumService from '@/services/academic/EnrollmentAndCurriculumService';

const curriculumSchema = z.object({
  regulationId: z.number().int().positive(),
  branch: z.string().trim().min(2).max(50),
  semester: z.number().int().min(1).max(8),
  courses: z.array(z.object({
    subject_code: z.string().trim().min(2).max(50),
    credits: z.number().min(0).max(20),
    is_mandatory_non_credit: z.boolean().optional(),
    max_cie_marks: z.number().min(0).max(100).optional(),
    max_see_marks: z.number().min(0).max(200).optional(),
    is_lateral_exempted: z.boolean().optional(),
  })).min(1),
});

export const POST = wrapHandler({
  auth: 'admin',
  schema: curriculumSchema,
  handler: async (_req, { data }) => {
    const courses = await EnrollmentAndCurriculumService.upsertCurriculumCredits(data);
    return { courses };
  },
});
