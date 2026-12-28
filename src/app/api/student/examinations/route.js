import { z } from 'zod';
import { wrapHandler } from '@/lib/api-utils';
import { validateRollNo } from '@/lib/rollNumber';
import ExaminationService from '@/services/academic/ExaminationService';
import ResultsAndProgressionService from '@/services/academic/ResultsAndProgressionService';

const submitRegistrationSchema = z.object({
  examSessionId: z.number().int().positive(),
  subjectCodes: z.array(z.string().trim().min(1).max(50)).min(1),
  paymentRef: z.string().trim().max(255).optional().nullable(),
});

export const GET = wrapHandler({
  auth: 'student',
  handler: async (req, { user }) => {
    const { searchParams } = new URL(req.url);
    const examSessionId = searchParams.get('examSessionId');

    const [sessions, registrations, hallTickets, academicSummary] = await Promise.all([
      ExaminationService.listExamSessions({ status: 'OPEN' }),
      ExaminationService.getStudentRegistrations({ studentId: user.student_id }),
      ExaminationService.getStudentHallTickets({ studentId: user.student_id }),
      ResultsAndProgressionService.getStudentAcademicSummary(user.student_id, { publishedOnly: true }),
    ]);

    const isLateral =
      academicSummary?.student?.entryType === 'LATERAL' ||
      validateRollNo(user.roll_no).admissionType === 'Lateral';
    const filteredSessions = isLateral
      ? sessions.filter((s) => Number(s.semester) >= 3)
      : sessions;

    let eligibility = null;
    if (examSessionId) {
      eligibility = await ExaminationService.getEligibleSubjectsForStudent({
        studentId: user.student_id,
        examSessionId: Number(examSessionId),
      });
    }

    return {
      sessions: filteredSessions,
      registrations,
      hallTickets,
      academicSummary,
      eligibility,
    };
  },
});

export const POST = wrapHandler({
  auth: 'student',
  schema: submitRegistrationSchema,
  handler: async (_req, { data, user }) => {
    // Strictly bind to authenticated student_id (IDOR-safe)
    const result = await ExaminationService.submitExamRegistration({
      studentId: user.student_id,
      examSessionId: data.examSessionId,
      subjectCodes: data.subjectCodes,
      paymentRef: data.paymentRef || null,
      actorUser: user,
    });
    return result;
  },
});
