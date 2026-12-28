import logger from '@/lib/logger';
import { db } from '@/db';
import { 
  attendanceSessions, 
  facultySubjectAssignments,
  facultySubstitutions
} from '@/db/schema';
import { eq, and, gt, asc } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';
import {
  acquireSlotSessionsForUpdate,
  findConflictingSlotSession,
  isDbLockOrConflictError,
  parseBatchParam
} from '@/lib/attendance-concurrency';
import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';
import crypto from 'crypto';
import { Clock } from '@/lib/clock';

async function resolveCanonicalAssignmentId(assignmentRow, fallbackId) {
  if (
    !assignmentRow?.subject_code ||
    !assignmentRow?.branch ||
    assignmentRow?.course_semester === undefined ||
    assignmentRow?.course_semester === null ||
    !assignmentRow?.academic_year
  ) {
    return fallbackId;
  }

  try {
    const canonicalRows = await db.select({ id: facultySubjectAssignments.id })
      .from(facultySubjectAssignments)
      .where(and(
        eq(facultySubjectAssignments.subject_code, assignmentRow.subject_code),
        eq(facultySubjectAssignments.branch, assignmentRow.branch),
        eq(facultySubjectAssignments.course_semester, assignmentRow.course_semester),
        eq(facultySubjectAssignments.academic_year, assignmentRow.academic_year)
      ))
      .orderBy(asc(facultySubjectAssignments.created_at))
      .limit(1);

    return canonicalRows?.[0]?.id || fallbackId;
  } catch (_e) {
    return fallbackId;
  }
}

/**
 * GET /api/staff/faculty/attendance/session?assignment_id=X
 * Check if there is an active session for the assignment
 */
export async function GET(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const assignment_id = searchParams.get('assignment_id') ? parseInt(searchParams.get('assignment_id'), 10) : null;
    const batchCheck = parseBatchParam(searchParams.get('batch'), 0);

    if (!assignment_id || isNaN(assignment_id)) {
      return apiError('Missing assignment_id', 400);
    }
    if (!batchCheck.valid) {
      return apiError('Invalid batch_number (allowed: 0, 1, or 2)', 400);
    }
    const batch_number = batchCheck.value;

    const assignmentRows = await db.select({
      id: facultySubjectAssignments.id,
      subject_code: facultySubjectAssignments.subject_code,
      branch: facultySubjectAssignments.branch,
      course_semester: facultySubjectAssignments.course_semester,
      academic_year: facultySubjectAssignments.academic_year
    })
    .from(facultySubjectAssignments)
    .where(eq(facultySubjectAssignments.id, assignment_id))
    .limit(1);

    const targetAssignmentId = assignmentRows[0]
      ? await resolveCanonicalAssignmentId(assignmentRows[0], assignment_id)
      : assignment_id;

    const sessions = await db.select({
      id: attendanceSessions.id,
      session_pin: attendanceSessions.session_pin,
      session_token: attendanceSessions.session_token,
      expires_at: attendanceSessions.expires_at,
      session_number: attendanceSessions.session_number,
      batch_number: attendanceSessions.batch_number,
      allocation_id: attendanceSessions.allocation_id,
      faculty_id: attendanceSessions.faculty_id
    })
    .from(attendanceSessions)
    .where(and(
      eq(attendanceSessions.assignment_id, targetAssignmentId),
      eq(attendanceSessions.batch_number, batch_number),
      eq(attendanceSessions.is_active, true),
      gt(attendanceSessions.expires_at, Clock.now(request))
    ))
    .limit(1);

    if (sessions.length === 0) {
      return apiResponse({ active: false });
    }

    // A session is active, check if the current user is the one who started it OR is authorized
    return apiResponse({ active: true, session: sessions[0] });
  } catch (error) {
    logger.error('Fetch Session Error:', error);
    return apiError('Internal Server Error', 500);
  }
}

/**
 * POST /api/staff/faculty/attendance/session
 * Create a new attendance session
 */
export async function POST(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const body = await request.json();
    const { assignment_id, latitude, longitude, accuracy, attendance_date, session_number, batch_number = 0, allocation_id: _ignoredClientAllocId = null } = body;
    const finalBatchNumber = Number(batch_number) || 0;

    if (finalBatchNumber < 0 || finalBatchNumber > 2) {
      return apiError('Invalid batch_number (allowed: 0, 1, or 2)', 400);
    }

    if (!assignment_id || !attendance_date) {
      return apiError('Missing assignment_id or attendance_date', 400);
    }

    // 1. Verify assignment existence and get details
    const assignments = await db.select({
      id: facultySubjectAssignments.id,
      branch: facultySubjectAssignments.branch,
      subject_code: facultySubjectAssignments.subject_code,
      course_semester: facultySubjectAssignments.course_semester,
      academic_year: facultySubjectAssignments.academic_year,
      faculty_id: facultySubjectAssignments.staff_account_id,
      is_active: facultySubjectAssignments.is_active
    })
    .from(facultySubjectAssignments)
    .where(eq(facultySubjectAssignments.id, assignment_id))
    .limit(1);

    if (assignments.length === 0) {
      return apiError('Assignment not found', 404);
    }

    const targetAssignment = assignments[0];
    if ((targetAssignment.is_active === false || targetAssignment.is_active === 0) && user.role !== 'admin') {
      return apiError('Forbidden: This subject assignment is no longer active.', 403);
    }

    // 2. Authorization logic (Primary Faculty, HOD, or Substitute)
    let isAuthorized = false;
    let authType = 'PRIMARY';

    if (targetAssignment.faculty_id === user.id || user.role === 'admin') {
      isAuthorized = true;
    } else if (user.is_principal || user.is_hod) {
      const authorizedBranches = user.authorized_branches || (user.branch ? [user.branch] : []);
      if (authorizedBranches.includes(targetAssignment.branch) || user.branch === targetAssignment.branch) {
        isAuthorized = true;
        authType = user.is_principal ? 'PRINCIPAL_OVERRIDE' : 'HOD_OVERRIDE';
      }
    } else {
      // Check for active substitution on this date
      const substitution = await db.select()
        .from(facultySubstitutions)
        .where(and(
          eq(facultySubstitutions.original_assignment_id, assignment_id),
          eq(facultySubstitutions.substitute_faculty_id, user.id),
          eq(facultySubstitutions.substitution_date, attendance_date)
        ))
        .limit(1);
      
      if (substitution.length > 0) {
        isAuthorized = true;
        authType = 'SUBSTITUTE';
      }
    }

    if (!isAuthorized) {
      return apiError('You are not authorized to start a session for this assignment (Not primary, HOD, or substitute)', 403);
    }

    const targetAssignmentId = await resolveCanonicalAssignmentId(targetAssignment, assignment_id);

    // Require valid PUBLISHED allocation for batch sessions (fail closed)
    let resolvedAllocationId = null;
    if (finalBatchNumber > 0) {
      const pubAlloc = await LabBatchAllocationService.getPublishedAllocationRecord({
        academicYear: targetAssignment.academic_year,
        branch: targetAssignment.branch,
        semester: targetAssignment.course_semester,
        subjectCode: targetAssignment.subject_code
      });

      if (!pubAlloc) {
        return apiError(
          `No published lab batch allocation exists for ${targetAssignment.subject_code}. Configure and publish Batch 1 & Batch 2 allocations before starting a batch session.`,
          409,
          { code: 'BATCH_ALLOCATION_REQUIRED' }
        );
      }
      resolvedAllocationId = pubAlloc.id;
    }

    const sessionPin = crypto.randomInt(1000, 9999).toString();
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const now = Clock.now(request);
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

    const runSessionTx = async (tx) => {
      const slotNum = session_number || 1;
      const existingSlotSessions = await acquireSlotSessionsForUpdate({
        tx,
        targetAssignmentId,
        date: attendance_date,
        sessionNumber: slotNum
      });

      const conflictingSlotSession = findConflictingSlotSession(existingSlotSessions, finalBatchNumber);

      if (conflictingSlotSession) {
        const conflictBatch = Number(conflictingSlotSession.batch_number) || 0;
        return {
          conflict: apiError(
            `Attendance scope conflict: Session S${slotNum} on ${attendance_date} already uses ${conflictBatch === 0 ? 'Whole Class' : `Batch ${conflictBatch}`}. Pick another session slot or keep the same batch scope.`,
            409,
            { code: 'ATTENDANCE_SCOPE_CONFLICT' }
          )
        };
      }

      const existingSameBatch = (existingSlotSessions || []).find((r) =>
        r?.batch_number !== undefined && r?.batch_number !== null && (Number(r.batch_number) || 0) === finalBatchNumber
      ) || null;

      if (existingSameBatch?.submitted_at) {
        return {
          conflict: apiError(
            `Attendance has already been submitted for this session slot (S${slotNum} on ${attendance_date}). Update attendance directly from the sheet instead of starting a new PIN session.`,
            409,
            { code: 'SESSION_ALREADY_SUBMITTED' }
          )
        };
      }

      // 3. Deactivate any existing sessions for this canonical assignment and batch
      await tx.update(attendanceSessions)
        .set({ is_active: false })
        .where(and(
          eq(attendanceSessions.assignment_id, targetAssignmentId),
          eq(attendanceSessions.batch_number, finalBatchNumber)
        ));

      // 5. Reactivate existing unsubmitted slot row OR insert a new session row cleanly
      if (existingSameBatch) {
        await tx.update(attendanceSessions)
          .set({
            faculty_id: user.id,
            session_pin: sessionPin,
            session_token: sessionToken,
            latitude: latitude ? String(latitude) : null,
            longitude: longitude ? String(longitude) : null,
            accuracy: accuracy ? parseFloat(accuracy) : null,
            allocation_id: resolvedAllocationId,
            expires_at: expiresAt,
            is_active: true
          })
          .where(eq(attendanceSessions.id, existingSameBatch.id));
        return { result: { insertId: existingSameBatch.id } };
      }

      const [inserted] = await tx.insert(attendanceSessions).values({
        assignment_id: targetAssignmentId,
        faculty_id: user.id,
        session_pin: sessionPin,
        session_token: sessionToken,
        latitude: latitude ? String(latitude) : null,
        longitude: longitude ? String(longitude) : null,
        accuracy: accuracy ? parseFloat(accuracy) : null,
        attendance_date: attendance_date,
        session_number: slotNum,
        batch_number: finalBatchNumber,
        allocation_id: resolvedAllocationId,
        expires_at: expiresAt,
        is_active: true
      });
      return { result: inserted };
    };

    const hasCompatibleTx = typeof db.transaction === 'function' && (!db.select?.mock || Boolean(db.transaction?.mock));
    const txOutcome = hasCompatibleTx
      ? await db.transaction(runSessionTx)
      : await runSessionTx(db);

    if (txOutcome?.conflict) return txOutcome.conflict;
    const result = txOutcome.result;

    // --- REAL-TIME: Notify Students/HOD ---
    try {
      const { broadcastUpdate } = await import('@/lib/sse');
      broadcastUpdate('SESSION_STARTED', { 
        assignment_id, 
        faculty_id: user.id, 
        branch: targetAssignment.branch,
        subject_code: targetAssignment.subject_code,
        sessionId: result.insertId,
        session_number: session_number || 1,
        auth_type: authType
      });
    } catch (sseErr) {
      console.warn('[SSE] Broadcast failed:', sseErr);
    }

    return apiResponse({
      message: `Session created successfully (${authType})`,
      session: {
        id: result.insertId,
        session_pin: sessionPin,
        session_token: sessionToken,
        expires_at: expiresAt,
        session_number: session_number || 1
      }
    });
  } catch (error) {
    if (isDbLockOrConflictError(error)) {
      return apiError(
        'Concurrent attendance session conflict in this slot. Please retry.',
        409,
        { code: 'CONCURRENT_ATTENDANCE_CONFLICT' }
      );
    }
    logger.error('Create Session Error:', error);
    return apiError('Internal Server Error', 500);
  }
}

/**
 * DELETE /api/staff/faculty/attendance/session
 * Manually end a session
 */
export async function DELETE(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const assignment_id = searchParams.get('assignment_id') ? parseInt(searchParams.get('assignment_id'), 10) : null;
    const batchCheck = parseBatchParam(searchParams.get('batch'), 0);

    if (!assignment_id || isNaN(assignment_id)) {
      return apiError('Missing assignment_id', 400);
    }
    if (!batchCheck.valid) {
      return apiError('Invalid batch_number (allowed: 0, 1, or 2)', 400);
    }
    const batch_number = batchCheck.value;

    // 1. Verify assignment existence
    const assignments = await db.select({
      id: facultySubjectAssignments.id,
      branch: facultySubjectAssignments.branch,
      subject_code: facultySubjectAssignments.subject_code,
      course_semester: facultySubjectAssignments.course_semester,
      academic_year: facultySubjectAssignments.academic_year,
      faculty_id: facultySubjectAssignments.staff_account_id,
      is_active: facultySubjectAssignments.is_active
    })
    .from(facultySubjectAssignments)
    .where(eq(facultySubjectAssignments.id, assignment_id))
    .limit(1);

    if (assignments.length === 0) {
      return apiError('Assignment not found', 404);
    }

    const targetAssignment = assignments[0];
    if ((targetAssignment.is_active === false || targetAssignment.is_active === 0) && user.role !== 'admin') {
      return apiError('Forbidden: This subject assignment is no longer active.', 403);
    }
    const targetAssignmentId = await resolveCanonicalAssignmentId(targetAssignment, assignment_id);

    const runEndSession = async (tx) => {
      const activeQuery = tx.select({
        id: attendanceSessions.id,
        faculty_id: attendanceSessions.faculty_id
      })
      .from(attendanceSessions)
      .where(and(
        eq(attendanceSessions.assignment_id, targetAssignmentId),
        eq(attendanceSessions.batch_number, batch_number),
        eq(attendanceSessions.is_active, true)
      ))
      .limit(1);
      const activeSessions = typeof activeQuery?.for === 'function' ? await activeQuery.for('update') : await activeQuery;

      if (activeSessions.length === 0) {
        return { empty: true };
      }

      const activeSession = activeSessions[0];
      const authorizedBranches = user.authorized_branches || (user.branch ? [user.branch] : []);
      const isPrimary = targetAssignment.faculty_id === user.id;
      const isCreator = activeSession.faculty_id === user.id;
      const isScopedAdmin = (user.is_hod || user.is_principal) && (authorizedBranches.includes(targetAssignment.branch) || user.branch === targetAssignment.branch);
      const isAdmin = user.role === 'admin';

      if (!isPrimary && !isCreator && !isScopedAdmin && !isAdmin) {
        return { forbidden: true };
      }

      await tx.update(attendanceSessions)
        .set({ is_active: false })
        .where(and(
          eq(attendanceSessions.assignment_id, targetAssignmentId),
          eq(attendanceSessions.batch_number, batch_number),
          eq(attendanceSessions.is_active, true)
        ));
      return { ended: true };
    };

    const hasCompatibleTx = typeof db.transaction === 'function' && (!db.select?.mock || Boolean(db.transaction?.mock));
    const endOutcome = hasCompatibleTx
      ? await db.transaction(runEndSession)
      : await runEndSession(db);

    if (endOutcome?.empty) {
      return apiResponse({ message: 'No active session found' });
    }
    if (endOutcome?.forbidden) {
      return apiError('You are not authorized to end this session', 403);
    }

    // --- REAL-TIME: Notify Students/HOD ---
    try {
      const { broadcastUpdate } = await import('@/lib/sse');
      broadcastUpdate('SESSION_ENDED', { 
        assignment_id, 
        faculty_id: user.id, 
        branch: targetAssignment.branch || user.branch 
      });
    } catch (sseErr) {
      console.warn('[SSE] Broadcast failed:', sseErr);
    }

    return apiResponse({ message: 'Session ended successfully' });
  } catch (error) {
    if (isDbLockOrConflictError(error)) {
      return apiError('Concurrent session termination conflict. Please retry.', 409, { code: 'CONCURRENT_ATTENDANCE_CONFLICT' });
    }
    logger.error('End Session Error:', error);
    return apiError('Internal Server Error', 500);
  }
}
