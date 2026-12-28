import { z } from 'zod';
import { wrapHandler } from '@/lib/api-utils';
import ExaminationService from '@/services/academic/ExaminationService';

const createSessionSchema = z.object({
  session_code: z.string().trim().min(3).max(80),
  title: z.string().trim().min(3).max(255),
  academic_year: z.string().trim().regex(/^\d{4}-\d{2}$/),
  semester: z.number().int().min(1).max(8),
  session_type: z.enum(['REGULAR', 'SUPPLEMENTARY', 'REGULAR_AND_SUPPLEMENTARY']).default('REGULAR_AND_SUPPLEMENTARY'),
  regulation_id: z.number().int().positive(),
  registration_start: z.string().optional().nullable(),
  registration_end: z.string().optional().nullable(),
  exam_fee_regular: z.number().min(0).optional(),
  exam_fee_supplementary_per_subject: z.number().min(0).optional(),
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED', 'LOCKED', 'RESULTS_PUBLISHED']).default('DRAFT'),
});

const patchSessionSchema = z.object({
  examSessionId: z.number().int().positive(),
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED', 'LOCKED', 'RESULTS_PUBLISHED']),
});

export const GET = wrapHandler({
  auth: ['admin', 'staff'],
  handler: async (req) => {
    const { searchParams } = new URL(req.url);
    const sessions = await ExaminationService.listExamSessions({
      academicYear: searchParams.get('academicYear'),
      semester: searchParams.get('semester'),
      status: searchParams.get('status'),
    });
    return { sessions };
  },
});

export const POST = wrapHandler({
  auth: 'admin',
  schema: createSessionSchema,
  handler: async (_req, { data, user }) => {
    const session = await ExaminationService.createExamSession(data, user);
    return { session };
  },
});

export const PATCH = wrapHandler({
  auth: 'admin',
  schema: patchSessionSchema,
  handler: async (_req, { data, user }) => {
    const session = await ExaminationService.updateExamSessionStatus({
      examSessionId: data.examSessionId,
      status: data.status,
      staffUser: user,
    });
    return { session };
  },
});
