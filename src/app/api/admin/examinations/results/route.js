import { z } from 'zod';
import { wrapHandler, apiError } from '@/lib/api-utils';
import ResultsAndProgressionService from '@/services/academic/ResultsAndProgressionService';

const marksSchema = z.object({
  mode: z.enum(['RECORD_MARKS', 'CALCULATE_RESULTS']),
  examSessionId: z.number().int().positive(),
  subjectCode: z.string().trim().min(2).max(50).optional(),
  entries: z.array(z.object({
    studentId: z.number().int().positive(),
    cieMarks: z.number().min(0).max(100).optional(),
    seeMarks: z.number().min(0).max(200).optional(),
    practicalMarks: z.number().min(0).max(200).optional().nullable(),
    projectMarks: z.number().min(0).max(200).optional().nullable(),
    isAbsent: z.boolean().optional(),
    credits: z.number().min(0).max(20).optional(),
    isMandatoryNonCredit: z.boolean().optional(),
  })).optional(),
  studentIds: z.array(z.number().int().positive()).optional(),
  publish: z.boolean().optional(),
});

export const POST = wrapHandler({
  auth: 'admin',
  schema: marksSchema,
  handler: async (_req, { data, user }) => {
    if (data.mode === 'RECORD_MARKS') {
      if (!data.subjectCode || !data.entries?.length) {
        return apiError('subjectCode and entries are required for RECORD_MARKS', 400);
      }
      const attempts = await ResultsAndProgressionService.recordCourseAttemptMarks({
        examSessionId: data.examSessionId,
        subjectCode: data.subjectCode,
        entries: data.entries,
        staffUser: user,
      });
      return { attempts };
    }

    const results = await ResultsAndProgressionService.calculateAndPublishSemesterResults({
      examSessionId: data.examSessionId,
      studentIds: data.studentIds,
      publish: Boolean(data.publish),
      staffUser: user,
    });
    return { results };
  },
});
