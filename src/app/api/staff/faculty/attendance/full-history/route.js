import logger from '@/lib/logger';
import { db } from '@/db';
import { studentAttendance, students, attendanceSessions, facultySubjectAssignments } from '@/db/schema';
import { eq, and, asc, desc, sql } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';

export async function GET(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const assignment_id = searchParams.get('assignment_id') ? parseInt(searchParams.get('assignment_id')) : null;
    const student_id = searchParams.get('student_id') ? parseInt(searchParams.get('student_id')) : null;

    if (!assignment_id) {
      return apiError('Assignment ID is required', 400);
    }

    // 1. Fetch assignment details (and canonical ID)
    const assignments = await db.select({
      subject_code: facultySubjectAssignments.subject_code,
      branch: facultySubjectAssignments.branch,
      academic_year: facultySubjectAssignments.academic_year,
      course_semester: facultySubjectAssignments.course_semester
    })
    .from(facultySubjectAssignments)
    .where(eq(facultySubjectAssignments.id, assignment_id))
    .limit(1);

    if (assignments.length === 0) {
      return apiError('Assignment not found', 404);
    }
    const assignment = assignments[0];

    let targetAssignmentId = assignment_id;
    if (assignment.subject_code && assignment.branch && assignment.course_semester != null && assignment.academic_year) {
      const canonicalRows = await db.select({ id: facultySubjectAssignments.id })
        .from(facultySubjectAssignments)
        .where(and(
          eq(facultySubjectAssignments.subject_code, assignment.subject_code),
          eq(facultySubjectAssignments.branch, assignment.branch),
          eq(facultySubjectAssignments.course_semester, assignment.course_semester),
          eq(facultySubjectAssignments.academic_year, assignment.academic_year)
        ))
        .orderBy(asc(facultySubjectAssignments.created_at))
        .limit(1);
      if (canonicalRows[0]?.id) {
        targetAssignmentId = canonicalRows[0].id;
      }
    }

    // If student_id is provided, fetch history for ONE student
    if (student_id) {
      const history = await db.select({
        date: sql`DATE_FORMAT(${studentAttendance.date}, '%Y-%m-%d')`,
        status: studentAttendance.status,
        session: studentAttendance.session,
        session_id: studentAttendance.session_id,
        batch_number: sql`COALESCE(${attendanceSessions.batch_number}, 0)`.mapWith(Number)
      })
      .from(studentAttendance)
      .leftJoin(attendanceSessions, eq(studentAttendance.session_id, attendanceSessions.id))
      .where(and(
        eq(studentAttendance.student_id, student_id),
        eq(studentAttendance.assignment_id, targetAssignmentId)
      ))
      .orderBy(desc(studentAttendance.date), desc(studentAttendance.session));

      return apiResponse({ data: history });
    }

    // If no student_id, fetch FULL GRID DATA for all students in this assignment
    const attendanceRaw = await db.select({
      student_id: studentAttendance.student_id,
      roll_no: students.roll_no,
      name: students.name,
      date: sql`DATE_FORMAT(${studentAttendance.date}, '%Y-%m-%d')`,
      session: studentAttendance.session,
      session_id: studentAttendance.session_id,
      status: studentAttendance.status,
      submitted_at: studentAttendance.submitted_at,
      created_at: studentAttendance.created_at
    })
    .from(studentAttendance)
    .innerJoin(students, eq(studentAttendance.student_id, students.id))
    .where(eq(studentAttendance.assignment_id, targetAssignmentId))
    .orderBy(asc(studentAttendance.date), asc(studentAttendance.session));

    const calendarTerm = ((Number(assignment.course_semester) - 1) % 2) + 1;

    // Get all generated dates for this semester from the Academic Calendar
    const { academicCalendar } = await import('@/db/schema');
    
    // We also need topic_covered for these dates
    const uniqueDates = await db.select({
      date: sql`DATE_FORMAT(${academicCalendar.date}, '%Y-%m-%d')`,
      day_type: academicCalendar.day_type,
      holiday_name: academicCalendar.holiday_name,
      session: sql`COALESCE(${attendanceSessions.session_number}, 1)`.mapWith(Number),
      batch_number: sql`COALESCE(${attendanceSessions.batch_number}, 0)`.mapWith(Number),
      topic_covered: attendanceSessions.topic_covered
    })
    .from(academicCalendar)
    .leftJoin(attendanceSessions, and(
      eq(attendanceSessions.assignment_id, targetAssignmentId),
      eq(attendanceSessions.attendance_date, sql`DATE_FORMAT(${academicCalendar.date}, '%Y-%m-%d')`)
    ))
    .where(and(
      eq(academicCalendar.academic_year, assignment.academic_year),
      eq(academicCalendar.semester, calendarTerm)
    ))
    .orderBy(asc(academicCalendar.date), asc(sql`COALESCE(${attendanceSessions.session_number}, 1)`));

    // Fetch session metadata directly from attendanceSessions for authoritative topic, batch & timestamp mapping
    let directSessionRows = [];
    try {
      const sessRes = await db.select({
        id: attendanceSessions.id,
        date: sql`DATE_FORMAT(${attendanceSessions.attendance_date}, '%Y-%m-%d')`,
        session: attendanceSessions.session_number,
        batch_number: attendanceSessions.batch_number,
        topic_covered: attendanceSessions.topic_covered,
        submitted_at: attendanceSessions.submitted_at
      })
      .from(attendanceSessions)
      .where(eq(attendanceSessions.assignment_id, targetAssignmentId));
      directSessionRows = Array.isArray(sessRes) ? sessRes : [];
    } catch (_e) {
      // Graceful fallback if attendanceSessions query fails
    }

    const directById = new Map();
    for (const d of directSessionRows) {
      if (d?.id != null) directById.set(d.id, d);
    }

    const attendance = (attendanceRaw || []).map((record) => {
      const linked = record.session_id ? directById.get(record.session_id) : null;
      return {
        ...record,
        batch_number: Number(linked?.batch_number ?? record.batch_number ?? 0) || 0,
      };
    });

    // Authoritative Submitted Sessions: group strictly by session_id or (date, session, batch_number)
    const sessionMap = new Map();
    for (const record of attendance) {
      const batchNum = Number(record.batch_number) || 0;
      const key = record.session_id
        ? `sid_${record.session_id}`
        : `${record.date}__${record.session}__B${batchNum}`;
      if (!sessionMap.has(key)) {
        sessionMap.set(key, {
          session_id: record.session_id || null,
          date: record.date,
          session: record.session,
          batch_number: batchNum,
          total_students: 0,
          present_count: 0,
          submitted_at: record.submitted_at || record.created_at || null,
          has_verified_submitted_at: Boolean(record.submitted_at),
        });
      }
      const entry = sessionMap.get(key);
      entry.total_students += 1;
      if (record.status === 'PRESENT') {
        entry.present_count += 1;
      }
      if (record.submitted_at && !entry.has_verified_submitted_at) {
        entry.submitted_at = record.submitted_at;
        entry.has_verified_submitted_at = true;
      }
    }

    const submittedSessions = Array.from(sessionMap.values()).map(s => {
      const directMatch = directSessionRows.find(d =>
        (s.session_id && d.id === s.session_id) ||
        (d.date === s.date && d.session === s.session && (Number(d.batch_number) || 0) === s.batch_number)
      );
      const matchedCal = (uniqueDates || []).find(u =>
        u.date === s.date && u.session === s.session && (Number(u.batch_number) || 0) === s.batch_number
      );
      const resolvedTopic = directMatch?.topic_covered || matchedCal?.topic_covered || null;
      const resolvedSubmittedAt = s.submitted_at || directMatch?.submitted_at || null;
      const resolvedBatch = Number(directMatch?.batch_number ?? s.batch_number) || 0;

      return {
        session_id: s.session_id || directMatch?.id || null,
        date: s.date,
        session: s.session,
        batch_number: resolvedBatch,
        topic_covered: resolvedTopic,
        submitted_at: resolvedSubmittedAt,
        is_historical: !s.has_verified_submitted_at && !directMatch?.submitted_at,
        total_students: s.total_students,
        present_count: s.present_count
      };
    }).sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.session !== b.session) return b.session - a.session;
      return a.batch_number - b.batch_number;
    });

    return apiResponse({ 
      data: {
        attendance, 
        submittedSessions,
        uniqueDates 
      }
    });
  } catch (error) {
    logger.error('Attendance Full History Error:', error);
    return apiError('Internal Server Error', 500);
  }
}
