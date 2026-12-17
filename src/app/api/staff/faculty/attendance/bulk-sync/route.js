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
import { Clock } from '@/lib/clock';
import crypto from 'crypto';
import { z } from 'zod';

const itemSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  client_op_id: z.string().optional(),
  assignment_id: z.preprocess(v => Number(v), z.number().int().positive()),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  session: z.number().int().min(1).max(8),
  batch_number: z.preprocess(v => v !== undefined && v !== null ? Number(v) : 0, z.number().int().min(0).max(2).default(0)),
  allocation_id: z.preprocess(v => v ? Number(v) : null, z.number().int().positive().optional().nullable()),
  topic_covered: z.string().trim().max(500).optional().nullable(),
  attendance_data: z.array(z.object({
    student_id: z.number().int().positive(),
    status: z.enum(['PRESENT', 'ABSENT', 'NCC', 'MEDICAL'])
  })).min(1, "Attendance data cannot be empty")
});

const bulkSchema = z.object({
  records: z.array(itemSchema).min(1, "Records array cannot be empty")
});

export async function POST(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const json = await request.json();
    const validated = bulkSchema.parse(json);
    // Deterministic ordering by (assignment_id, date, session, batch_number) prevents lock-order deadlocks
    const records = [...validated.records].sort((a, b) => {
      if (a.assignment_id !== b.assignment_id) return a.assignment_id - b.assignment_id;
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.session !== b.session) return a.session - b.session;
      return (a.batch_number || 0) - (b.batch_number || 0);
    });

    const collegeRows = await db.select().from(collegeInfoTable).where(eq(collegeInfoTable.id, 1)).limit(1);
    const collegeInfo = collegeRows[0] || null;

    const syncedIds = [];
    const errors = [];
    const successfulEvents = [];
    const topicEvents = [];

    await db.transaction(async (tx) => {
      for (const record of records) {
        const {
          assignment_id,
          date,
          session,
          batch_number = 0,
          allocation_id: recordAllocationId = null,
          attendance_data,
          id: offlineId,
          client_op_id,
          topic_covered
        } = record;
        const recordIdentifier = offlineId ?? client_op_id;

        if (new Set(attendance_data.map(item => Number(item.student_id))).size !== attendance_data.length) {
          errors.push({ id: recordIdentifier, error: 'Duplicate student_id values are not allowed in attendance_data.' });
          continue;
        }

        // 1. Verify assignment existence
        const assignments = await tx.select({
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
          errors.push({ id: recordIdentifier, error: `Assignment #${assignment_id} not found` });
          continue;
        }

        const assignment = assignments[0];
        if ((assignment.is_active === false || assignment.is_active === 0) && user.role !== 'admin') {
          errors.push({ id: recordIdentifier, error: `Assignment #${assignment_id} is no longer active` });
          continue;
        }

        // 2. Authorization
        let isAuthorized = false;
        if (assignment.faculty_id === user.id || user.role === 'admin') {
          isAuthorized = true;
        } else if (user.is_principal || user.is_hod) {
          const authorizedBranches = user.authorized_branches || (user.branch ? [user.branch] : []);
          if (authorizedBranches.includes(assignment.branch) || user.branch === assignment.branch) {
            isAuthorized = true;
          }
        } else {
          const sub = await tx.select()
            .from(facultySubstitutions)
            .where(and(
              eq(facultySubstitutions.original_assignment_id, assignment_id),
              eq(facultySubstitutions.substitute_faculty_id, user.id),
              eq(facultySubstitutions.substitution_date, date)
            ))
            .limit(1);
          if (sub.length > 0) isAuthorized = true;
        }

        if (!isAuthorized) {
          errors.push({ id: recordIdentifier, error: `Unauthorized for assignment #${assignment_id}` });
          continue;
        }

        // 3. Semester Lock check
        const { subject_code, branch, course_semester, academic_year } = assignment;
        if (!await isSemesterActive(course_semester, academic_year, collegeInfo)) {
          errors.push({ id: recordIdentifier, error: `Semester ended for assignment #${assignment_id}` });
          continue;
        }

        // 3b. Calendar & Makeup Class validation
        try {
          const { AttendanceService } = await import('@/services/AttendanceService');
          if (typeof AttendanceService?.validateAttendanceDate === 'function') {
            await AttendanceService.validateAttendanceDate({
              assignmentId: assignment_id,
              date,
              sessionNumber: session,
              academicYear: academic_year,
              semester: course_semester,
              tx
            });
          }
        } catch (valErr) {
          errors.push({ id: recordIdentifier, error: valErr.message });
          continue;
        }

        // Canonical ID
        const canonicalRows = await tx.select({ id: facultySubjectAssignments.id })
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

        // 3c. Revalidate batch allocation & student membership inside transaction (do NOT silently convert to batch 0)
        let resolvedAllocationId = null;
        if (batch_number > 0) {
          const { allocation: pubAlloc, studentIdSet } = await LabBatchAllocationService.getPublishedBatchStudentIds({
            academicYear: academic_year,
            branch,
            semester: course_semester,
            subjectCode: subject_code,
            batchNumber: batch_number,
            dbClient: tx
          });

          if (!pubAlloc) {
            errors.push({
              id: recordIdentifier,
              error: `Offline sync rejected: No published allocation found for Batch ${batch_number} (${subject_code} ${academic_year} Sem ${course_semester}).`
            });
            continue;
          }

          if (recordAllocationId && Number(recordAllocationId) !== Number(pubAlloc.id)) {
            errors.push({
              id: recordIdentifier,
              error: `Offline sync rejected: Allocation ID mismatch (${recordAllocationId} vs published ${pubAlloc.id}).`
            });
            continue;
          }

          const mismatched = attendance_data.filter(item => !studentIdSet.has(Number(item.student_id)));
          if (mismatched.length > 0) {
            errors.push({
              id: recordIdentifier,
              error: `Offline sync rejected: ${mismatched.length} student(s) do not belong to Batch ${batch_number}.`
            });
            continue;
          }

          resolvedAllocationId = pubAlloc.id;
        } else if (typeof LabBatchAllocationService?.validateWholeClassSubmission === 'function') {
          const wholeClassCheck = await LabBatchAllocationService.validateWholeClassSubmission({
            academicYear: academic_year,
            branch,
            semester: course_semester,
            subjectCode: subject_code,
            submittedStudentIds: attendance_data.map(item => item.student_id),
            dbClient: tx
          });
          if (wholeClassCheck && wholeClassCheck.valid === false) {
            errors.push({ id: recordIdentifier, error: wholeClassCheck.message });
            continue;
          }
        }

        const syncTime = Clock.now(request);
        const totalStudents = attendance_data.length;
        const presentCount = attendance_data.filter(i => i.status === 'PRESENT').length;
        const absentCount = attendance_data.filter(i => i.status === 'ABSENT').length;
        const cleanTopic = (topic_covered && topic_covered.trim().length >= 2) ? topic_covered.trim().slice(0, 500) : null;

        const slotList = await acquireSlotSessionsForUpdate({
          tx,
          targetAssignmentId,
          date,
          sessionNumber: session
        });

        const normBatch = batch_number || 0;
        const conflictingSlot = findConflictingSlotSession(slotList, normBatch);

        if (conflictingSlot) {
          const conflictBatch = Number(conflictingSlot.batch_number) || 0;
          errors.push({
            id: recordIdentifier,
            error: `Offline sync rejected: Session S${session} on ${date} already has a submitted ${conflictBatch === 0 ? 'Whole Class' : `Batch ${conflictBatch}`} record (#${conflictingSlot.id}).`
          });
          continue;
        }

        const existingSession = slotList.find((r) =>
          r?.batch_number === undefined || r?.batch_number === null
            ? true
            : (Number(r.batch_number) || 0) === normBatch
        ) || null;

        let sessionId;
        const finalTopic = cleanTopic || existingSession?.topic_covered || null;

        if (existingSession) {
          sessionId = existingSession.id;
          await tx.update(attendanceSessions)
            .set({
              submitted_at: syncTime,
              is_active: false,
              ...(resolvedAllocationId ? { allocation_id: resolvedAllocationId } : {}),
              total_students: totalStudents,
              present_count: presentCount,
              absent_count: absentCount,
              topic_covered: finalTopic
            })
            .where(eq(attendanceSessions.id, sessionId));
        } else {
          const [insRes] = await tx.insert(attendanceSessions).values({
            assignment_id: targetAssignmentId,
            attendance_date: date,
            session_number: session,
            batch_number: batch_number || 0,
            allocation_id: resolvedAllocationId,
            faculty_id: user.id,
            submitted_at: syncTime,
            is_active: false,
            session_pin: '0000',
            session_token: crypto.randomBytes(32).toString('hex'),
            expires_at: syncTime,
            total_students: totalStudents,
            present_count: presentCount,
            absent_count: absentCount,
            topic_covered: finalTopic
          });
          sessionId = insRes.insertId;
        }

        // 2. Bulk upsert attendance records linking directly to session_id with unique constraint
        const values = attendance_data.map(item => ({
          session_id: sessionId,
          student_id: item.student_id,
          assignment_id: targetAssignmentId,
          date: date,
          session: session,
          status: item.status,
          submitted_at: syncTime
        }));

        await tx.insert(studentAttendance)
          .values(values)
          .onDuplicateKeyUpdate({
            set: {
              status: sql`VALUES(status)`,
              submitted_at: sql`VALUES(submitted_at)`,
              session_id: sql`VALUES(session_id)`
            }
          });

        if (recordIdentifier !== undefined && recordIdentifier !== null) {
          syncedIds.push(recordIdentifier);
        }

        if (cleanTopic) {
          topicEvents.push({
            assignment_id,
            date,
            session_number: session,
            batch_number: batch_number || 0,
            topic_covered: cleanTopic
          });
        }

        successfulEvents.push({
          assignment_id: targetAssignmentId,
          session_id: sessionId,
          date,
          session,
          student_ids: attendance_data.map(item => item.student_id)
        });
      }
    });

    // Run topic persistence / notifications strictly AFTER transaction commit to avoid outer-db lock contention inside tx
    if (topicEvents.length > 0) {
      const { AttendanceService } = await import('@/services/AttendanceService');
      for (const tv of topicEvents) {
        try {
          if (typeof AttendanceService?.updateLectureTopic === 'function') {
            await AttendanceService.updateLectureTopic({
              assignmentId: tv.assignment_id,
              date: tv.date,
              sessionNumber: tv.session_number,
              batchNumber: tv.batch_number,
              topicCovered: tv.topic_covered,
              user
            });
          }
        } catch (topicErr) {
          logger.warn({ err: topicErr }, 'Bulk sync: post-commit lecture topic update failed');
        }
      }
    }

    // Fire batched domain events asynchronously outside tx after commit
    if (successfulEvents.length > 0) {
      Promise.resolve().then(async () => {
        try {
          const { EventBus, DOMAIN_EVENTS } = await import('@/lib/events/EventBus');
          for (const ev of successfulEvents) {
            EventBus.publish(DOMAIN_EVENTS.ATTENDANCE_BATCH_SUBMITTED, {
              assignment_id: ev.assignment_id,
              session_id: ev.session_id,
              date: ev.date,
              session: ev.session,
              student_ids: ev.student_ids
            });
          }
        } catch (ebErr) {
          logger.warn({ err: ebErr }, '[EventBus] Bulk sync attendance batch publish failed');
        }
      }).catch(() => {});
    }

    return apiResponse({
      message: `Bulk offline attendance processed successfully. Synced: ${syncedIds.length}`,
      synced_count: syncedIds.length,
      synced_ids: syncedIds,
      errors: errors.length > 0 ? errors : undefined
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return apiError(error.errors?.[0]?.message || 'Invalid input data', 400);
    }
    if (isDbLockOrConflictError(error)) {
      return apiError(
        'Concurrent offline attendance sync conflict in session slot. Please retry sync.',
        409,
        { code: 'CONCURRENT_ATTENDANCE_CONFLICT' }
      );
    }
    logger.error(error, '[BULK_ATTENDANCE_SYNC_ERROR]');
    return apiError('Internal Server Error', 500);
  }
}
