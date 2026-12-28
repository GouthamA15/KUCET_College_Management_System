import { and, eq, sql } from 'drizzle-orm';
import { attendanceSessions } from '@/db/schema';

/**
 * Lock existing sessions for an `(assignment_id, attendance_date, session_number)` slot.
 * Only when zero rows exist yet in that slot (where TiDB REPEATABLE READ snapshot reads
 * acquire no row/gap locks) does it serialize via `faculty_subject_assignments FOR UPDATE`
 * and perform a current re-read, avoiding unnecessary lock contention on other dates/sessions.
 */
export async function acquireSlotSessionsForUpdate({
  tx,
  targetAssignmentId,
  date,
  sessionNumber
}) {
  const selectSlotRows = async () => {
    const query = tx.select({
      id: attendanceSessions.id,
      batch_number: attendanceSessions.batch_number,
      is_active: attendanceSessions.is_active,
      submitted_at: attendanceSessions.submitted_at,
      topic_covered: attendanceSessions.topic_covered
    })
      .from(attendanceSessions)
      .where(and(
        eq(attendanceSessions.assignment_id, targetAssignmentId),
        eq(attendanceSessions.attendance_date, date),
        eq(attendanceSessions.session_number, sessionNumber)
      ))
      .limit(10);

    const rows = typeof query?.for === 'function' ? await query.for('update') : await query;
    return Array.isArray(rows) ? rows : [];
  };

  let slotRows = await selectSlotRows();
  if (slotRows.length === 0 && typeof tx.execute === 'function') {
    await tx.execute(sql`SELECT id FROM faculty_subject_assignments WHERE id = ${targetAssignmentId} FOR UPDATE`);
    slotRows = await selectSlotRows();
  }

  return slotRows;
}

/**
 * Detect whether a slot already contains an active or submitted session whose scope
 * conflicts with `targetBatchNumber` (Whole Class `0` vs Batch `1`/`2`).
 */
export function findConflictingSlotSession(slotRows, targetBatchNumber) {
  const normBatch = Number(targetBatchNumber) || 0;
  return (slotRows || []).find((r) => {
    if (r?.batch_number === undefined || r?.batch_number === null) return false;
    const rBatch = Number(r.batch_number) || 0;
    const hasLifecycleFlags = r.submitted_at !== undefined || r.is_active !== undefined;
    const isInUse = hasLifecycleFlags ? (Boolean(r.submitted_at) || Boolean(r.is_active)) : true;
    if (!isInUse) return false;
    return (normBatch === 0 && rBatch > 0) || (normBatch > 0 && rBatch === 0);
  }) || null;
}

/**
 * Identify MySQL / TiDB transient lock contention, deadlock, write-conflict, or unique-slot
 * race errors so routes roll back cleanly and return HTTP 409 instead of HTTP 500.
 */
export function isDbLockOrConflictError(err) {
  if (!err) return false;
  const errno = Number(err?.errno ?? err?.cause?.errno);
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  const message = String(err?.message || err?.cause?.message || '').toLowerCase();

  if ([1062, 1205, 1213, 8028, 9007].includes(errno)) {
    return true;
  }
  if (['ER_DUP_ENTRY', 'ER_LOCK_WAIT_TIMEOUT', 'ER_LOCK_DEADLOCK', 'ER_WRITE_CONFLICT'].includes(code)) {
    return true;
  }
  return (
    message.includes('deadlock') ||
    message.includes('lock wait timeout') ||
    message.includes('write conflict') ||
    message.includes('duplicate entry')
  );
}

/**
 * Parse and validate an optional `batch` query parameter (`0`, `1`, or `2`).
 */
export function parseBatchParam(rawValue, defaultValue = 0) {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return { valid: true, value: defaultValue };
  }
  if (!/^\d+$/.test(String(rawValue).trim())) {
    return { valid: false, value: null };
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed };
}
