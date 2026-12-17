import logger from '@/lib/logger';
import { db } from '@/db';
import { 
  facultySubjectAssignments, 
  studentAttendance, 
  attendanceSessions,
  collegeInfo as collegeInfoTable,
  facultySubstitutions
} from '@/db/schema';
import { eq, and, asc, sql } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';
import { isSemesterActive } from '@/lib/academic-utils';
import {
  acquireSlotSessionsForUpdate,
  findConflictingSlotSession,
  isDbLockOrConflictError
} from '@/lib/attendance-concurrency';
import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';
import { Clock, getNow } from '@/lib/clock';
import crypto from 'crypto';
import { z } from 'zod';

export async function POST(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const json = await request.json();

    // --- ZERO TRUST VALIDATION ---
    const attendanceSchema = z.object({
      assignment_id: z.preprocess(v => Number(v), z.number().int().positive()),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      session: z.number().int().min(1).max(8),
      batch_number: z.preprocess(v => v !== undefined && v !== null ? Number(v) : 0, z.number().int().min(0).max(2).default(0)),
      allocation_id: z.preprocess(v => v ? Number(v) : null, z.number().int().positive().optional().nullable()),
      topic_covered: z.string().trim().max(500).optional().nullable(),
      copied_from_session_id: z.preprocess(v => v ? Number(v) : null, z.number().int().positive().optional().nullable()),
      attendance_data: z.array(z.object({
        student_id: z.number().int().positive(),
        status: z.enum(['PRESENT', 'ABSENT', 'NCC', 'MEDICAL'])
      })).min(1, "Attendance data cannot be empty")
    });

    const validatedData = attendanceSchema.parse(json);
    const {
      assignment_id,
      date,
      session,
      batch_number = 0,
      allocation_id: submittedAllocationId = null,
      topic_covered,
      copied_from_session_id,
      attendance_data
    } = validatedData;

    if (new Set(attendance_data.map(item => Number(item.student_id))).size !== attendance_data.length) {
      return apiError('Duplicate student_id values are not allowed in attendance_data.', 400, {
        code: 'DUPLICATE_STUDENT_IDS'
      });
    }

    // 1. Verify assignment existence and get details
    const assignments = await db.select({
      id: facultySubjectAssignments.id,
      subject_code: facultySubjectAssignments.subject_code,
      branch: facultySubjectAssignments.branch,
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

    const assignment = assignments[0];
    if ((assignment.is_active === false || assignment.is_active === 0) && user.role !== 'admin') {
      return apiError('Forbidden: This subject assignment is no longer active.', 403);
    }

    // 2. Authorization logic (Primary Faculty, HOD, Substitute, or Admin)
    let isAuthorized = false;

    if (assignment.faculty_id === user.id || user.role === 'admin') {
      isAuthorized = true;
    } else if (user.is_principal || user.is_hod) {
      const authorizedBranches = user.authorized_branches || (user.branch ? [user.branch] : []);
      if (authorizedBranches.includes(assignment.branch) || user.branch === assignment.branch) {
        isAuthorized = true;
      }
    } else {
      // Check for active substitution on this date
      const substitution = await db.select()
        .from(facultySubstitutions)
        .where(and(
          eq(facultySubstitutions.original_assignment_id, assignment_id),
          eq(facultySubstitutions.substitute_faculty_id, user.id),
          eq(facultySubstitutions.substitution_date, date)
        ))
        .limit(1);
      
      if (substitution.length > 0) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return apiError('Unauthorized to mark attendance for this assignment', 403);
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

    // Check if assignment is active
    const collegeRows = await db.select().from(collegeInfoTable).where(eq(collegeInfoTable.id, 1)).limit(1);
    const collegeInfo = collegeRows[0] || null;

    if (!await isSemesterActive(course_semester, academic_year, collegeInfo)) {
      return apiError('Semester has ended. Attendance locked.', 403);
    }

    // --- BATCH ALLOCATION & ROSTER MEMBERSHIP VERIFICATION ---
    let resolvedAllocationId = null;
    if (batch_number > 0) {
      const { allocation: pubAlloc, studentIdSet } = await LabBatchAllocationService.getPublishedBatchStudentIds({
        academicYear: academic_year,
        branch,
        semester: course_semester,
        subjectCode: subject_code,
        batchNumber: batch_number
      });

      if (!pubAlloc) {
        return apiError(
          `No published lab batch allocation exists for ${subject_code} (${branch} Sem ${course_semester}, ${academic_year}). Configure and publish Batch 1 & Batch 2 before taking batch attendance.`,
          409,
          { code: 'BATCH_ALLOCATION_REQUIRED' }
        );
      }

      if (submittedAllocationId && Number(submittedAllocationId) !== Number(pubAlloc.id)) {
        return apiError(
          `Submitted allocation ID (${submittedAllocationId}) does not match the active published allocation (${pubAlloc.id}) for this period.`,
          409,
          { code: 'ALLOCATION_MISMATCH' }
        );
      }

      const invalidStudents = attendance_data.filter(item => !studentIdSet.has(Number(item.student_id)));
      if (invalidStudents.length > 0) {
        return apiError(
          `Forbidden: ${invalidStudents.length} submitted student(s) do not belong to Batch ${batch_number} in the published allocation for ${subject_code}.`,
          403,
          { code: 'BATCH_MEMBERSHIP_MISMATCH' }
        );
      }

      resolvedAllocationId = pubAlloc.id;
    } else if (typeof LabBatchAllocationService?.validateWholeClassSubmission === 'function') {
      const wholeClassCheck = await LabBatchAllocationService.validateWholeClassSubmission({
        academicYear: academic_year,
        branch,
        semester: course_semester,
        subjectCode: subject_code,
        submittedStudentIds: attendance_data.map(item => item.student_id)
      });
      if (wholeClassCheck && wholeClassCheck.valid === false) {
        return apiError(
          wholeClassCheck.message,
          wholeClassCheck.statusCode || 400,
          { code: wholeClassCheck.code || 'PARTIAL_WHOLE_CLASS_ROSTER' }
        );
      }
    }

    // --- ACADEMIC CALENDAR & MAKEUP CLASS VALIDATION ---
    try {
      const { AttendanceService } = await import('@/services/AttendanceService');
      if (typeof AttendanceService?.validateAttendanceDate === 'function') {
        await AttendanceService.validateAttendanceDate({
          assignmentId: assignment_id,
          date,
          sessionNumber: session,
          academicYear: academic_year,
          semester: course_semester,
          tx: db
        });
      }
    } catch (valErr) {
      return apiError(valErr.message, 403);
    }

    // Transaction & Consolidated Atomic Persistence
    const submissionTime = Clock?.now ? Clock.now(request) : (typeof getNow === 'function' ? getNow(request) : new Date());

    const totalStudents = attendance_data.length;
    const presentCount = attendance_data.filter(i => i.status === 'PRESENT').length;
    const absentCount = attendance_data.filter(i => i.status === 'ABSENT').length;
    const cleanTopic = (topic_covered && topic_covered.trim().length >= 2) ? topic_covered.trim().slice(0, 500) : null;

    if (copied_from_session_id) {
      logger.info({
        destination_assignment_id: assignment_id,
        date,
        session,
        copied_from_session_id,
        faculty_id: user.id
      }, '[ReuseProvenance] Attendance saved with cross-session provenance');
    }

    let targetSessionId = null;
    let savedTopic = cleanTopic;

    await db.transaction(async (tx) => {
      const slotRows = await acquireSlotSessionsForUpdate({
        tx,
        targetAssignmentId,
        date,
        sessionNumber: session
      });

      const normBatch = batch_number || 0;
      const conflictingScopeSession = findConflictingSlotSession(slotRows, normBatch);

      if (conflictingScopeSession) {
        const conflictBatch = Number(conflictingScopeSession.batch_number) || 0;
        const conflictLabel = conflictBatch === 0 ? 'Whole Class' : `Batch ${conflictBatch}`;
        const requestedLabel = normBatch === 0 ? 'Whole Class' : `Batch ${normBatch}`;
        const conflictErr = new Error(
          `Attendance scope conflict: Session S${session} on ${date} already has a submitted ${conflictLabel} record (#${conflictingScopeSession.id}). Saving ${requestedLabel} in the same date & session slot would overwrite student session links. Use ${conflictLabel} or select another session slot.`
        );
        conflictErr.statusCode = 409;
        conflictErr.code = 'ATTENDANCE_SCOPE_CONFLICT';
        throw conflictErr;
      }

      const existingSession = slotRows.find((r) =>
        r?.batch_number === undefined || r?.batch_number === null
          ? true
          : (Number(r.batch_number) || 0) === normBatch
      ) || null;
      const topicToPersist = cleanTopic || existingSession?.topic_covered || null;
      savedTopic = topicToPersist;

      if (existingSession) {
        targetSessionId = existingSession.id;
        await tx.update(attendanceSessions)
          .set({
            submitted_at: submissionTime,
            is_active: false,
            ...(resolvedAllocationId ? { allocation_id: resolvedAllocationId } : {}),
            total_students: totalStudents,
            present_count: presentCount,
            absent_count: absentCount,
            topic_covered: topicToPersist
          })
          .where(eq(attendanceSessions.id, targetSessionId));
      } else {
        const [insRes] = await tx.insert(attendanceSessions).values({
          assignment_id: targetAssignmentId,
          attendance_date: date,
          session_number: session,
          batch_number: batch_number || 0,
          allocation_id: resolvedAllocationId,
          faculty_id: user.id,
          submitted_at: submissionTime,
          is_active: false,
          session_pin: '0000',
          session_token: crypto.randomBytes(32).toString('hex'),
          expires_at: submissionTime,
          total_students: totalStudents,
          present_count: presentCount,
          absent_count: absentCount,
          topic_covered: topicToPersist
        });
        targetSessionId = insRes.insertId;
      }

      // 2. Bulk upsert attendance records linking directly to session_id with unique constraint
      const values = attendance_data.map(item => ({
        session_id: targetSessionId,
        student_id: item.student_id,
        assignment_id: targetAssignmentId,
        date: date,
        session: session,
        status: item.status,
        submitted_at: submissionTime
      }));

      await tx.insert(studentAttendance)
        .values(values)
        .onDuplicateKeyUpdate({
          set: { 
            status: sql`VALUES(status)`,
            submitted_at: sql`VALUES(submitted_at)`,
            session_id: sql`VALUES(session_id)`,
            record_version: sql`${studentAttendance.record_version} + 1`,
            last_modified_by: user.id,
            last_modified_at: submissionTime
          }
        });

      const { UnifiedAttendanceRepository } = await import('@/services/attendance/UnifiedAttendanceRepository');
      await UnifiedAttendanceRepository.invalidateStreakSnapshots(
        attendance_data.map(item => item.student_id),
        tx
      );
    });

    // AUTO-SAVE TOPIC COVERED if provided
    if (cleanTopic) {
      try {
        const { AttendanceService } = await import('@/services/AttendanceService');
        const topicResult = await AttendanceService.updateLectureTopic({
          assignmentId: assignment_id,
          date,
          sessionNumber: session,
          ...(batch_number > 0 ? { batchNumber: batch_number } : {}),
          topicCovered: cleanTopic,
          user
        });
        savedTopic = topicResult.topic_covered;
      } catch (topicErr) {
        logger.warn({ err: topicErr }, 'Auto-saving lecture topic alongside attendance failed');
      }
    }

    // REAL-TIME: Notify HOD/Faculty
    try {
      const { broadcastUpdate } = await import('@/lib/sse');
      broadcastUpdate('ATTENDANCE_SAVED', { 
        faculty_id: user.id, 
        branch: assignment.branch 
      });
    } catch (sseErr) {
      console.warn('[SSE] Broadcast failed:', sseErr);
    }

    // DOMAIN EVENT: Trigger batched cache invalidation asynchronously
    Promise.resolve().then(async () => {
      try {
        const { EventBus, DOMAIN_EVENTS } = await import('@/lib/events/EventBus');
        const studentIds = attendance_data.map(item => item.student_id);
        EventBus.publish(DOMAIN_EVENTS.ATTENDANCE_BATCH_SUBMITTED, {
          assignment_id: targetAssignmentId,
          session_id: targetSessionId,
          date,
          session,
          student_ids: studentIds
        });
      } catch (ebErr) {
        logger.warn({ err: ebErr }, '[EventBus] Attendance batch publish failed');
      }
    }).catch(() => {});

    return apiResponse({ message: 'Attendance updated successfully', topic_covered: savedTopic });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return apiError(error.errors?.[0]?.message || 'Invalid input data', 400);
    }
    if (error?.statusCode && error?.code) {
      return apiError(error.message, error.statusCode, { code: error.code });
    }
    if (isDbLockOrConflictError(error)) {
      return apiError(
        'Concurrent attendance save conflict in this session slot. Please retry.',
        409,
        { code: 'CONCURRENT_ATTENDANCE_CONFLICT' }
      );
    }
    logger.error('Attendance Update Error:', error);
    return apiError('Internal Server Error', 500);
  }
}

export async function DELETE(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const assignment_id_raw = searchParams.get('assignment_id');
    const date = searchParams.get('date');
    const session_raw = searchParams.get('session');
    const batch_raw = searchParams.get('batch');

    if (batch_raw === null || batch_raw === '') {
      return apiError('Missing batch query parameter. Specify batch=0 (Whole Class), batch=1, or batch=2.', 400, { code: 'BATCH_PARAM_REQUIRED' });
    }

    // --- ZERO TRUST VALIDATION (Query Params) ---
    const deleteSchema = z.object({
      assignment_id: z.preprocess(v => Number(v), z.number().int().positive()),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      session: z.preprocess(v => Number(v), z.number().int().min(1).max(8)),
      batch: z.preprocess(v => Number(v), z.number().int().min(0).max(2))
    });

    const validatedData = deleteSchema.parse({
      assignment_id: assignment_id_raw,
      date,
      session: session_raw,
      batch: batch_raw
    });

    const { assignment_id, session, batch } = validatedData;

    // 1. Verify assignment existence and get details
    const assignments = await db.select({
      subject_code: facultySubjectAssignments.subject_code,
      branch: facultySubjectAssignments.branch,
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

    const assignment = assignments[0];
    if ((assignment.is_active === false || assignment.is_active === 0) && user.role !== 'admin') {
      return apiError('Forbidden: This subject assignment is no longer active.', 403);
    }

    // 2. Authorization logic (Primary Faculty, HOD/Principal, Substitute, or Admin)
    let isAuthorized = false;

    if (assignment.faculty_id === user.id || user.role === 'admin') {
      isAuthorized = true;
    } else if (user.is_principal || user.is_hod) {
      const authorizedBranches = user.authorized_branches || (user.branch ? [user.branch] : []);
      if (authorizedBranches.includes(assignment.branch) || user.branch === assignment.branch) {
        isAuthorized = true;
      }
    } else {
      // Check for active substitution on this date
      const substitution = await db.select()
        .from(facultySubstitutions)
        .where(and(
          eq(facultySubstitutions.original_assignment_id, assignment_id),
          eq(facultySubstitutions.substitute_faculty_id, user.id),
          eq(facultySubstitutions.substitution_date, date)
        ))
        .limit(1);
      
      if (substitution.length > 0) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return apiError('Unauthorized to delete attendance for this assignment', 403);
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

    const collegeRows = await db.select().from(collegeInfoTable).where(eq(collegeInfoTable.id, 1)).limit(1);
    const collegeInfo = collegeRows[0] || null;

    if (!await isSemesterActive(course_semester, academic_year, collegeInfo)) {
      return apiError('Semester has ended. Attendance locked.', 403);
    }

    await db.transaction(async (tx) => {
      const targetQuery = tx.select({ id: attendanceSessions.id })
        .from(attendanceSessions)
        .where(and(
          eq(attendanceSessions.assignment_id, targetAssignmentId),
          eq(attendanceSessions.attendance_date, date),
          eq(attendanceSessions.session_number, session),
          eq(attendanceSessions.batch_number, batch)
        ))
        .limit(1);
      const targetSessions = typeof targetQuery?.for === 'function' ? await targetQuery.for('update') : await targetQuery;

      const targetSession = targetSessions[0] || null;
      let existingRows = [];

      if (targetSession) {
        existingRows = await tx
          .select({ student_id: studentAttendance.student_id })
          .from(studentAttendance)
          .where(eq(studentAttendance.session_id, targetSession.id));

        await tx.delete(studentAttendance)
          .where(eq(studentAttendance.session_id, targetSession.id));

        await tx.update(attendanceSessions)
          .set({
            submitted_at: null,
            is_active: false,
            total_students: 0,
            present_count: 0,
            absent_count: 0
          })
          .where(eq(attendanceSessions.id, targetSession.id));
      } else if (batch === 0) {
        // Legacy fallback ONLY when batch=0 and no batch-specific sessions exist for that slot
        const otherBatchSessions = await tx.select({ id: attendanceSessions.id })
          .from(attendanceSessions)
          .where(and(
            eq(attendanceSessions.assignment_id, targetAssignmentId),
            eq(attendanceSessions.attendance_date, date),
            eq(attendanceSessions.session_number, session),
            sql`${attendanceSessions.batch_number} > 0`
          ))
          .limit(1);

        if (otherBatchSessions.length === 0) {
          existingRows = await tx
            .select({ student_id: studentAttendance.student_id })
            .from(studentAttendance)
            .where(and(
              eq(studentAttendance.assignment_id, targetAssignmentId),
              eq(studentAttendance.date, date),
              eq(studentAttendance.session, session)
            ));

          await tx.delete(studentAttendance)
            .where(and(
              eq(studentAttendance.assignment_id, targetAssignmentId),
              eq(studentAttendance.date, date),
              eq(studentAttendance.session, session)
            ));
        }
      }

      if (existingRows?.length > 0) {
        const { UnifiedAttendanceRepository } = await import('@/services/attendance/UnifiedAttendanceRepository');
        await UnifiedAttendanceRepository.invalidateStreakSnapshots(
          existingRows.map(r => r.student_id),
          tx
        );
      }
    });

    return apiResponse({ message: 'Attendance for the selected date has been deleted' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return apiError(error.errors?.[0]?.message || 'Invalid input data', 400);
    }
    if (isDbLockOrConflictError(error)) {
      return apiError(
        'Concurrent attendance deletion conflict in this session slot. Please retry.',
        409,
        { code: 'CONCURRENT_ATTENDANCE_CONFLICT' }
      );
    }
    logger.error('Attendance Delete Error:', error);
    return apiError('Internal Server Error', 500);
  }
}
