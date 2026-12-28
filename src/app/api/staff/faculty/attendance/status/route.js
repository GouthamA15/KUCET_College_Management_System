import logger from '@/lib/logger';
import { db } from '@/db';
import { 
  facultySubjectAssignments, 
  studentAttendance, 
  attendanceSessionLogs, 
  attendanceSessions 
} from '@/db/schema';
import { eq, and, asc } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';

export async function GET(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const assignment_id = searchParams.get('assignment_id') ? parseInt(searchParams.get('assignment_id')) : null;
    const date = searchParams.get('date');
    const session = searchParams.get('session') ? parseInt(searchParams.get('session')) : 1;
    const batchRaw = searchParams.get('batch');
    const hasBatchParam = batchRaw !== null && batchRaw !== '';
    const batchNumber = hasBatchParam ? parseInt(batchRaw, 10) : 0;

    if (!assignment_id || !date) {
      return apiError('assignment_id and date are required', 400);
    }
    if (hasBatchParam && (isNaN(batchNumber) || batchNumber < 0 || batchNumber > 2)) {
      return apiError('Invalid batch parameter (allowed: 0, 1, or 2)', 400);
    }

    // Verify assignment exists
    const assignments = await db.select({
      id: facultySubjectAssignments.id,
      subject_code: facultySubjectAssignments.subject_code,
      branch: facultySubjectAssignments.branch,
      course_semester: facultySubjectAssignments.course_semester,
      academic_year: facultySubjectAssignments.academic_year,
      faculty_id: facultySubjectAssignments.staff_account_id
    })
    .from(facultySubjectAssignments)
    .where(eq(facultySubjectAssignments.id, assignment_id))
    .limit(1);

    if (assignments.length === 0) {
      return apiError('Assignment not found', 404);
    }

    const assignment = assignments[0];

    // Authorization: primary faculty, HOD (authorized branches), Coordinator (Sem 1-2), Supervisor, or admin
    const authorizedBranches = (user.authorized_branches || (user.branch ? [user.branch] : [])).map(b => String(b).toUpperCase());
    const assignmentBranch = String(assignment.branch || '').toUpperCase();

    let isAuthorized = false;
    if (assignment.faculty_id === user.id || user.role === 'admin' || user.is_principal) {
      isAuthorized = true;
    } else if (user.is_hod && (authorizedBranches.includes(assignmentBranch) || !assignment.branch)) {
      isAuthorized = true;
    } else if (user.is_first_year_coordinator && (assignment.course_semester === 1 || assignment.course_semester === 2)) {
      isAuthorized = true;
    } else {
      const { facultySubstitutions } = await import('@/db/schema');
      const substitution = await db.select({ id: facultySubstitutions.id })
        .from(facultySubstitutions)
        .where(and(
          eq(facultySubstitutions.original_assignment_id, assignment_id),
          eq(facultySubstitutions.substitute_faculty_id, user.id)
        ))
        .limit(1);
      if (substitution.length > 0) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return apiError('Unauthorized to view attendance for this assignment', 403);
    }

    const { subject_code, branch, course_semester, academic_year } = assignment;

    // --- SHARED DATA LOGIC: Canonical ID ---
    const canonicalRows = await db.select({ id: facultySubjectAssignments.id })
      .from(facultySubjectAssignments)
      .where(and(
        eq(facultySubjectAssignments.subject_code, subject_code),
        eq(facultySubjectAssignments.branch, branch),
        eq(facultySubjectAssignments.course_semester, course_semester),
        eq(facultySubjectAssignments.academic_year, academic_year)
      ))
      .orderBy(asc(facultySubjectAssignments.created_at))
      .limit(1);
    
    const targetAssignmentId = canonicalRows[0]?.id || assignment_id;

    if (hasBatchParam) {
      // Batch-isolated status lookup (strictly separated by batch_number & session_id)
      const [sessionRow] = await db.select({
        id: attendanceSessions.id,
        topic_covered: attendanceSessions.topic_covered,
        allocation_id: attendanceSessions.allocation_id
      })
      .from(attendanceSessions)
      .where(and(
        eq(attendanceSessions.assignment_id, targetAssignmentId),
        eq(attendanceSessions.attendance_date, date),
        eq(attendanceSessions.session_number, session),
        eq(attendanceSessions.batch_number, batchNumber)
      ))
      .limit(1);

      let rows = [];
      if (sessionRow) {
        rows = await db.select({
          student_id: studentAttendance.student_id,
          status: studentAttendance.status
        })
        .from(studentAttendance)
        .where(eq(studentAttendance.session_id, sessionRow.id));
      } else if (batchNumber === 0) {
        // Legacy whole-class fallback when no batch sessions exist for that slot
        const [anyBatchRow] = await db.select({ id: attendanceSessions.id })
          .from(attendanceSessions)
          .where(and(
            eq(attendanceSessions.assignment_id, targetAssignmentId),
            eq(attendanceSessions.attendance_date, date),
            eq(attendanceSessions.session_number, session)
          ))
          .limit(1);

        if (!anyBatchRow) {
          rows = await db.select({
            student_id: studentAttendance.student_id,
            status: studentAttendance.status
          })
          .from(studentAttendance)
          .where(and(
            eq(studentAttendance.assignment_id, targetAssignmentId),
            eq(studentAttendance.date, date),
            eq(studentAttendance.session, session)
          ));
        }
      }

      const sessRows = await db.select({ session: attendanceSessions.session_number })
        .from(attendanceSessions)
        .where(and(
          eq(attendanceSessions.assignment_id, targetAssignmentId),
          eq(attendanceSessions.attendance_date, date),
          eq(attendanceSessions.batch_number, batchNumber)
        ))
        .groupBy(attendanceSessions.session_number)
        .orderBy(asc(attendanceSessions.session_number));

      const sessions = sessRows.map(r => r.session);
      const topic_covered = sessionRow?.topic_covered || null;

      const logRows = await db.select({ student_id: attendanceSessionLogs.student_id })
        .from(attendanceSessionLogs)
        .innerJoin(attendanceSessions, eq(attendanceSessionLogs.session_id, attendanceSessions.id))
        .where(and(
          eq(attendanceSessions.assignment_id, targetAssignmentId),
          eq(attendanceSessions.attendance_date, date),
          eq(attendanceSessions.session_number, session),
          eq(attendanceSessions.batch_number, batchNumber),
          eq(attendanceSessions.is_active, true),
          eq(attendanceSessionLogs.status, 'SUCCESS')
        ));

      const verified_ids = logRows.map(r => r.student_id);

      return apiResponse({
        data: rows,
        sessions,
        verified_ids,
        topic_covered,
        batch_number: batchNumber,
        session_id: sessionRow?.id || null
      });
    }

    // Legacy batch-unparameterized path (when ?batch= is omitted by older callers)
    const rows = await db.select({
      student_id: studentAttendance.student_id,
      status: studentAttendance.status
    })
    .from(studentAttendance)
    .where(and(
      eq(studentAttendance.assignment_id, targetAssignmentId),
      eq(studentAttendance.date, date),
      eq(studentAttendance.session, session)
    ));

    // Also return which sessions have records for this date
    const sessRows = await db.select({ session: studentAttendance.session })
      .from(studentAttendance)
      .where(and(
        eq(studentAttendance.assignment_id, targetAssignmentId),
        eq(studentAttendance.date, date)
      ))
      .groupBy(studentAttendance.session)
      .orderBy(asc(studentAttendance.session));

    const sessions = sessRows.map(r => r.session);

    // Fetch topic_covered for this assignment, date, and session
    const sessionTopicRows = await db.select({
      topic_covered: attendanceSessions.topic_covered
    })
    .from(attendanceSessions)
    .where(and(
      eq(attendanceSessions.assignment_id, targetAssignmentId),
      eq(attendanceSessions.attendance_date, date),
      eq(attendanceSessions.session_number, session),
      eq(attendanceSessions.batch_number, 0)
    ))
    .limit(1);

    const topic_covered = sessionTopicRows[0]?.topic_covered || null;

    // --- FETCH SELF-VERIFIED STUDENTS ---
    const logRows = await db.select({ student_id: attendanceSessionLogs.student_id })
      .from(attendanceSessionLogs)
      .innerJoin(attendanceSessions, eq(attendanceSessionLogs.session_id, attendanceSessions.id))
      .where(and(
        eq(attendanceSessions.assignment_id, targetAssignmentId),
        eq(attendanceSessions.attendance_date, date),
        eq(attendanceSessions.batch_number, 0),
        eq(attendanceSessions.is_active, true),
        eq(attendanceSessionLogs.status, 'SUCCESS')
      ));

    const verified_ids = logRows.map(r => r.student_id);

    return apiResponse({ data: rows, sessions, verified_ids, topic_covered });
  } catch (error) {
    logger.error('Attendance Status Error:', error);
    return apiError('Internal Server Error', 500);
  }
}
