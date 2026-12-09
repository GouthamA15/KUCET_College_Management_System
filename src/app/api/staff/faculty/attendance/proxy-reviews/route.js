import logger from '@/lib/logger';
import { db } from '@/db';
import {
  attendanceSessionLogs,
  attendanceSessions,
  attendanceAuditLogs,
  facultySubjectAssignments,
  facultySubstitutions,
  studentAttendance,
  students,
  staffAccounts
} from '@/db/schema';
import { eq, and, asc, desc, sql, or, isNull } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser, logAudit } from '@/lib/api-utils';
import { z } from 'zod';
import { Clock } from '@/lib/clock';

const reviewDecisionSchema = z.object({
  log_id: z.preprocess((v) => Number(v), z.number().int().positive()),
  decision: z.enum(['LEGITIMATE_SHARED_DEVICE', 'CONFIRMED_PROXY']),
  review_notes: z.string().trim().min(3, 'Review explanation (min 3 chars) is required for audit trail').max(500),
});

async function isUserAuthorizedForAssignment(user, assignment, dateStr = null) {
  if (!user || !assignment) return false;
  if (assignment.faculty_id === user.id || user.role === 'admin' || user.is_principal) {
    return true;
  }

  const authorizedBranches = (user.authorized_branches || (user.branch ? [user.branch] : [])).map((b) =>
    String(b).toUpperCase()
  );
  const assignmentBranch = String(assignment.branch || '').toUpperCase();

  if (user.is_hod && (authorizedBranches.includes(assignmentBranch) || !assignment.branch)) {
    return true;
  }
  if (user.is_first_year_coordinator && (assignment.course_semester === 1 || assignment.course_semester === 2)) {
    return true;
  }

  const subConditions = [
    eq(facultySubstitutions.original_assignment_id, assignment.id),
    eq(facultySubstitutions.substitute_faculty_id, user.id),
  ];
  if (dateStr) {
    subConditions.push(eq(facultySubstitutions.substitution_date, dateStr));
  }
  const substitution = await db
    .select({ id: facultySubstitutions.id })
    .from(facultySubstitutions)
    .where(and(...subConditions))
    .limit(1);

  return substitution.length > 0;
}

/**
 * GET /api/staff/faculty/attendance/proxy-reviews?assignment_id=X&status=PENDING
 * Lists SUSPICIOUS_PROXY events for an assignment so faculty can review shared-device collisions.
 */
export async function GET(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const assignmentId = searchParams.get('assignment_id') ? parseInt(searchParams.get('assignment_id'), 10) : null;
    const statusFilter = searchParams.get('status')?.toUpperCase() || null;

    if (!assignmentId || Number.isNaN(assignmentId)) {
      return apiError('assignment_id is required', 400);
    }

    const assignments = await db
      .select({
        id: facultySubjectAssignments.id,
        branch: facultySubjectAssignments.branch,
        course_semester: facultySubjectAssignments.course_semester,
        academic_year: facultySubjectAssignments.academic_year,
        subject_code: facultySubjectAssignments.subject_code,
        faculty_id: facultySubjectAssignments.staff_account_id,
      })
      .from(facultySubjectAssignments)
      .where(eq(facultySubjectAssignments.id, assignmentId))
      .limit(1);

    if (assignments.length === 0) {
      return apiError('Assignment not found', 404);
    }

    const assignment = assignments[0];
    const authorized = await isUserAuthorizedForAssignment(user, assignment);
    if (!authorized) {
      return apiError('Forbidden: Not authorized to inspect proxy events for this assignment', 403);
    }

    const conditions = [
      eq(attendanceSessions.assignment_id, assignmentId),
      eq(attendanceSessionLogs.status, 'SUSPICIOUS_PROXY'),
    ];
    if (statusFilter && ['PENDING', 'LEGITIMATE_SHARED_DEVICE', 'CONFIRMED_PROXY'].includes(statusFilter)) {
      conditions.push(eq(attendanceSessionLogs.review_status, statusFilter));
    }

    const rows = await db
      .select({
        log_id: attendanceSessionLogs.id,
        session_id: attendanceSessionLogs.session_id,
        attempting_student_id: attendanceSessionLogs.student_id,
        matched_student_id: attendanceSessionLogs.matched_student_id,
        review_status: attendanceSessionLogs.review_status,
        review_notes: attendanceSessionLogs.review_notes,
        reviewed_by_staff_id: attendanceSessionLogs.reviewed_by_staff_id,
        reviewed_at: attendanceSessionLogs.reviewed_at,
        created_at: attendanceSessionLogs.created_at,
        attendance_date: attendanceSessions.attendance_date,
        session_number: attendanceSessions.session_number,
        attempting_roll_no: students.roll_no,
        attempting_name: students.name,
        reviewer_name: staffAccounts.name,
      })
      .from(attendanceSessionLogs)
      .innerJoin(attendanceSessions, eq(attendanceSessionLogs.session_id, attendanceSessions.id))
      .innerJoin(students, eq(attendanceSessionLogs.student_id, students.id))
      .leftJoin(staffAccounts, eq(attendanceSessionLogs.reviewed_by_staff_id, staffAccounts.id))
      .where(and(...conditions))
      .orderBy(desc(attendanceSessionLogs.created_at));

    return apiResponse({ data: rows });
  } catch (err) {
    logger.error({ err: err?.message }, '[PROXY_REVIEWS_GET_ERROR]');
    return apiError('Internal Server Error', 500);
  }
}

/**
 * POST /api/staff/faculty/attendance/proxy-reviews
 * Records an auditable faculty resolution for a SUSPICIOUS_PROXY collision.
 * Original student's legitimate attendance record is NEVER corrupted.
 */
export async function POST(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const body = await request.json().catch(() => null);
    const parsed = reviewDecisionSchema.safeParse(body);
    if (!parsed.success) {
      return apiError(parsed.error.issues?.[0]?.message || 'Invalid review request payload', 400);
    }

    const { log_id, decision, review_notes } = parsed.data;

    // 1. Fetch log, associated session, and assignment
    const logRows = await db
      .select({
        id: attendanceSessionLogs.id,
        session_id: attendanceSessionLogs.session_id,
        student_id: attendanceSessionLogs.student_id,
        matched_student_id: attendanceSessionLogs.matched_student_id,
        status: attendanceSessionLogs.status,
        review_status: attendanceSessionLogs.review_status,
        assignment_id: attendanceSessions.assignment_id,
        attendance_date: attendanceSessions.attendance_date,
        session_number: attendanceSessions.session_number,
        branch: facultySubjectAssignments.branch,
        course_semester: facultySubjectAssignments.course_semester,
        subject_code: facultySubjectAssignments.subject_code,
        academic_year: facultySubjectAssignments.academic_year,
        faculty_id: facultySubjectAssignments.staff_account_id,
      })
      .from(attendanceSessionLogs)
      .innerJoin(attendanceSessions, eq(attendanceSessionLogs.session_id, attendanceSessions.id))
      .innerJoin(facultySubjectAssignments, eq(attendanceSessions.assignment_id, facultySubjectAssignments.id))
      .where(eq(attendanceSessionLogs.id, log_id))
      .limit(1);

    if (logRows.length === 0) {
      return apiError('Proxy event log not found', 404);
    }

    const event = logRows[0];
    if (event.status !== 'SUSPICIOUS_PROXY') {
      return apiError('Only SUSPICIOUS_PROXY session events can be reviewed through this workflow', 400);
    }
    if (event.review_status && event.review_status !== 'PENDING') {
      return apiError('This suspicious proxy event has already been resolved', 409);
    }

    const authorized = await isUserAuthorizedForAssignment(
      user,
      {
        id: event.assignment_id,
        branch: event.branch,
        course_semester: event.course_semester,
        faculty_id: event.faculty_id,
      },
      event.attendance_date
    );
    if (!authorized) {
      return apiError('Forbidden: Not authorized to resolve proxy events for this assignment', 403);
    }

    // Resolve canonical assignment_id matching attendance/route.js
    const canonicalRows = await db
      .select({ id: facultySubjectAssignments.id })
      .from(facultySubjectAssignments)
      .where(
        and(
          eq(facultySubjectAssignments.subject_code, event.subject_code),
          eq(facultySubjectAssignments.branch, event.branch),
          eq(facultySubjectAssignments.course_semester, event.course_semester),
          eq(facultySubjectAssignments.academic_year, event.academic_year)
        )
      )
      .orderBy(asc(facultySubjectAssignments.created_at))
      .limit(1);

    const targetAssignmentId = canonicalRows[0]?.id || event.assignment_id;
    const now = Clock.now(request);
    const resolvedAttendanceStatus = decision === 'LEGITIMATE_SHARED_DEVICE' ? 'PRESENT' : 'ABSENT';
    const sessionNum = event.session_number || 1;

    await db.transaction(async (tx) => {
      // Atomic conditional update to guarantee single-resolution idempotency
      const [updateLogRes] = await tx
        .update(attendanceSessionLogs)
        .set({
          review_status: decision,
          reviewed_by_staff_id: user.id,
          reviewed_at: now,
          review_notes,
        })
        .where(
          and(
            eq(attendanceSessionLogs.id, log_id),
            eq(attendanceSessionLogs.status, 'SUSPICIOUS_PROXY'),
            or(eq(attendanceSessionLogs.review_status, 'PENDING'), isNull(attendanceSessionLogs.review_status))
          )
        );

      if (updateLogRes && updateLogRes.affectedRows === 0) {
        const conflictErr = new Error('This suspicious proxy event has already been resolved');
        conflictErr.statusCode = 409;
        throw conflictErr;
      }

      // Check existing attendance status for the attempting student (never touch matched_student_id!)
      const existingAtt = await tx
        .select({ id: studentAttendance.id, status: studentAttendance.status })
        .from(studentAttendance)
        .where(
          and(
            eq(studentAttendance.student_id, event.student_id),
            eq(studentAttendance.assignment_id, targetAssignmentId),
            eq(studentAttendance.date, event.attendance_date),
            eq(studentAttendance.session, sessionNum)
          )
        )
        .limit(1);

      const previousStatus = existingAtt[0]?.status || null;

      await tx
        .insert(studentAttendance)
        .values({
          session_id: event.session_id,
          student_id: event.student_id,
          assignment_id: targetAssignmentId,
          date: event.attendance_date,
          session: sessionNum,
          status: resolvedAttendanceStatus,
          submitted_at: now,
          last_modified_by: user.id,
        })
        .onDuplicateKeyUpdate({
          set: {
            status: resolvedAttendanceStatus,
            session_id: event.session_id,
            record_version: sql`${studentAttendance.record_version} + 1`,
            last_modified_by: user.id,
            last_modified_at: now,
          },
        });

      await tx.insert(attendanceAuditLogs).values({
        student_id: event.student_id,
        assignment_id: targetAssignmentId,
        attendance_date: event.attendance_date,
        session: sessionNum,
        previous_status: previousStatus || 'UNMARKED',
        new_status: resolvedAttendanceStatus,
        modified_by_staff_id: user.id,
        change_type: decision === 'LEGITIMATE_SHARED_DEVICE' ? 'PROXY_REVIEW_LEGITIMATE' : 'PROXY_REVIEW_CONFIRMED',
        reason: `[${decision}] ${review_notes}`,
        created_at: now,
      });

      const { UnifiedAttendanceRepository } = await import('@/services/attendance/UnifiedAttendanceRepository');
      if (UnifiedAttendanceRepository?.invalidateStreakSnapshots) {
        await UnifiedAttendanceRepository.invalidateStreakSnapshots([event.student_id], tx);
      }
    });

    await logAudit(request, {
      userId: user.id,
      userType: 'STAFF',
      action: `PROXY_EVENT_${decision}`,
      targetId: log_id,
      targetType: 'attendance_session_log',
      before: { review_status: event.review_status || 'PENDING' },
      after: {
        review_status: decision,
        attempting_student_id: event.student_id,
        matched_student_id: event.matched_student_id,
        final_attendance_status: resolvedAttendanceStatus,
        review_notes,
      },
    });

    return apiResponse({
      success: true,
      log_id,
      decision,
      final_attendance_status: resolvedAttendanceStatus,
      original_student_preserved: true,
    });
  } catch (err) {
    if (err?.statusCode === 409) {
      return apiError(err.message, 409);
    }
    logger.error({ err: err?.message }, '[PROXY_REVIEWS_POST_ERROR]');
    return apiError('Internal Server Error', 500);
  }
}
