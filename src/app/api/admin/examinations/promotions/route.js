import { z } from 'zod';
import { wrapHandler } from '@/lib/api-utils';
import EnrollmentAndCurriculumService from '@/services/academic/EnrollmentAndCurriculumService';
import ResultsAndProgressionService from '@/services/academic/ResultsAndProgressionService';

const promotionOrEnrollmentSchema = z.object({
  mode: z.enum(['ENROLL', 'PROMOTE']),
  studentId: z.number().int().positive(),
  academicYear: z.string().trim().regex(/^\d{4}-\d{2}$/).optional(),
  semester: z.number().int().min(1).max(8).optional(),
  sourceAcademicYear: z.string().trim().regex(/^\d{4}-\d{2}$/).optional(),
  sourceSemester: z.number().int().min(1).max(8).optional(),
  targetAcademicYear: z.string().trim().regex(/^\d{4}-\d{2}$/).optional(),
  targetSemester: z.number().int().min(1).max(8).optional(),
  regulationId: z.number().int().positive().optional(),
  applyPromotion: z.boolean().optional(),
  overrideDecision: z.enum(['ELIGIBLE', 'NOT_ELIGIBLE', 'PENDING_VERIFICATION', 'REQUIRES_ADMIN_REVIEW', 'DETAINED']).optional(),
  reason: z.string().trim().max(500).optional(),
});

export const POST = wrapHandler({
  auth: 'admin',
  schema: promotionOrEnrollmentSchema,
  handler: async (_req, { data, user }) => {
    if (data.mode === 'ENROLL') {
      const enrollment = await EnrollmentAndCurriculumService.upsertSemesterEnrollment({
        studentId: data.studentId,
        academicYear: data.academicYear,
        semester: data.semester,
        regulationId: data.regulationId,
        staffUser: user,
      });
      return { enrollment };
    }

    const promotion = await ResultsAndProgressionService.evaluateAndApplyPromotion({
      studentId: data.studentId,
      sourceAcademicYear: data.sourceAcademicYear,
      sourceSemester: data.sourceSemester,
      targetAcademicYear: data.targetAcademicYear,
      targetSemester: data.targetSemester,
      regulationId: data.regulationId,
      applyPromotion: Boolean(data.applyPromotion),
      overrideDecision: data.overrideDecision,
      reason: data.reason,
      staffUser: user,
    });
    return promotion;
  },
});
