import { z } from 'zod';
import { db } from '@/db';
import { examRegistrations, students, hallTickets } from '@/db/schema';
import { eq, desc } from 'drizzle-orm';
import { wrapHandler, apiError } from '@/lib/api-utils';
import ExaminationService from '@/services/academic/ExaminationService';

const actionSchema = z.object({
  action: z.enum(['VERIFY', 'APPROVE', 'REJECT', 'CANCEL', 'LOCK', 'ISSUE_HALL_TICKET', 'REVOKE_HALL_TICKET']),
  registrationId: z.number().int().positive().optional(),
  hallTicketId: z.number().int().positive().optional(),
  reason: z.string().trim().max(500).optional().nullable(),
  feeClearanceStatus: z.enum(['PENDING', 'PAID', 'EXEMPTED', 'NOT_REQUIRED']).optional().nullable(),
  examCentre: z.string().trim().max(255).optional(),
});

export const GET = wrapHandler({
  auth: ['admin', 'staff'],
  handler: async (req) => {
    const { searchParams } = new URL(req.url);
    const examSessionId = searchParams.get('examSessionId');
    if (!examSessionId) {
      return apiError('examSessionId query parameter is required', 400);
    }

    const rows = await db
      .select({
        registration: examRegistrations,
        roll_no: students.roll_no,
        student_name: students.name,
      })
      .from(examRegistrations)
      .innerJoin(students, eq(examRegistrations.student_id, students.id))
      .where(eq(examRegistrations.exam_session_id, Number(examSessionId)))
      .orderBy(desc(examRegistrations.created_at));

    const ticketRows = await db
      .select()
      .from(hallTickets)
      .where(eq(hallTickets.exam_session_id, Number(examSessionId)));

    const ticketByReg = new Map();
    for (const ht of ticketRows) {
      if (!ticketByReg.has(ht.registration_id) || ht.status === 'ISSUED') {
        ticketByReg.set(ht.registration_id, ht);
      }
    }

    return {
      registrations: rows.map((r) => ({
        ...r.registration,
        roll_no: r.roll_no,
        student_name: r.student_name,
        hall_ticket: ticketByReg.get(r.registration.id) || null,
      })),
    };
  },
});

export const PATCH = wrapHandler({
  auth: 'admin',
  schema: actionSchema,
  handler: async (_req, { data, user }) => {
    if (data.action === 'ISSUE_HALL_TICKET') {
      if (!data.registrationId) return apiError('registrationId is required', 400);
      const hallTicket = await ExaminationService.issueHallTicket({
        registrationId: data.registrationId,
        examCentre: data.examCentre,
        staffUser: user,
      });
      return { hallTicket };
    }

    if (data.action === 'REVOKE_HALL_TICKET') {
      if (!data.hallTicketId) return apiError('hallTicketId is required', 400);
      const hallTicket = await ExaminationService.revokeHallTicket({
        hallTicketId: data.hallTicketId,
        reason: data.reason,
        staffUser: user,
      });
      return { hallTicket };
    }

    if (!data.registrationId) return apiError('registrationId is required', 400);
    const registration = await ExaminationService.reviewExamRegistration({
      registrationId: data.registrationId,
      action: data.action,
      reason: data.reason,
      feeClearanceStatus: data.feeClearanceStatus,
      staffUser: user,
    });
    return { registration };
  },
});
