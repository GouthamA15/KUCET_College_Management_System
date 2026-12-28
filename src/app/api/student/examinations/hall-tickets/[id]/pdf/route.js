import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { hallTickets, examSessions, students } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { apiError, getAuthUser } from '@/lib/api-utils';
import { renderToBuffer } from '@react-pdf/renderer';
import React from 'react';
import HallTicketPDF from '@/pdf/templates/HallTicketPDF';

export async function GET(_req, { params }) {
  const user = await getAuthUser('student');
  if (!user || !user.student_id) {
    return apiError('Unauthorized', 401);
  }

  const resolvedParams = await params;
  const htId = Number(resolvedParams?.id);
  if (!Number.isInteger(htId) || htId <= 0) {
    return apiError('Invalid hall ticket ID', 400);
  }

  const ht = await db.query.hallTickets.findFirst({
    where: eq(hallTickets.id, htId),
  });
  if (!ht) {
    return apiError('Hall ticket not found', 404);
  }

  // Strict IDOR protection: only the owning student may download
  if (Number(ht.student_id) !== Number(user.student_id)) {
    return apiError('Forbidden', 403);
  }

  if (ht.status !== 'ISSUED') {
    return apiError('Hall ticket has been revoked and is no longer valid.', 403);
  }

  const secret = process.env.CERTIFICATE_SECRET || 'kucet_ht_fallback_secret';
  const expectedHash = crypto
    .createHmac('sha256', secret)
    .update(`${ht.hall_ticket_number}:${ht.roll_no}:${ht.exam_session_id}:${ht.registration_id}`)
    .digest('hex');

  const storedBuf = Buffer.from(String(ht.verification_hash || ''), 'utf8');
  const expectedBuf = Buffer.from(expectedHash, 'utf8');
  if (storedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(storedBuf, expectedBuf)) {
    return apiError('Hall ticket verification signature is invalid.', 403);
  }

  const [session, student] = await Promise.all([
    db.query.examSessions.findFirst({ where: eq(examSessions.id, ht.exam_session_id) }),
    db.query.students.findFirst({ where: eq(students.id, ht.student_id), columns: { name: true } }),
  ]);

  const pdfBuffer = await renderToBuffer(
    React.createElement(HallTicketPDF, {
      hallTicket: ht,
      sessionTitle: session?.title || 'KUCET Examination',
      studentName: student?.name || ht.metadata?.student_name,
    })
  );

  return new NextResponse(pdfBuffer, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${ht.hall_ticket_number}.pdf"`,
      'Cache-Control': 'private, no-store, max-age=0',
    },
  });
}
