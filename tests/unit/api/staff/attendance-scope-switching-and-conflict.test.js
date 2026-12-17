import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  getPublishedAllocationRecord: vi.fn(),
  getPublishedBatchStudentIds: vi.fn(),
  validateWholeClassSubmission: vi.fn(),
  isSemesterActive: vi.fn().mockResolvedValue(true),
  calculateYearAndSemesterAsync: vi.fn().mockResolvedValue({ year: 4, semester: 7 }),
  getCollegeAcademicYear: vi.fn().mockResolvedValue('2026-27'),
  updateLectureTopic: vi.fn().mockResolvedValue({ success: true, topic_covered: 'Python Lab Expt' }),
  validateAttendanceDate: vi.fn().mockResolvedValue(true),
  invalidateStreakSnapshots: vi.fn().mockResolvedValue(),
  broadcastUpdate: vi.fn(),
  eventPublish: vi.fn(),
  dbSelectQueue: [],
  dbInsertCalls: [],
  dbUpdateCalls: [],
  dbExecuteCalls: [],
  nextTransactionError: null,
}));

vi.mock('@/lib/api-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getAuthUser: mocks.getAuthUser };
});

vi.mock('@/services/academic/LabBatchAllocationService', () => ({
  LabBatchAllocationService: {
    getPublishedAllocationRecord: mocks.getPublishedAllocationRecord,
    getPublishedBatchStudentIds: mocks.getPublishedBatchStudentIds,
    validateWholeClassSubmission: mocks.validateWholeClassSubmission,
  },
}));

vi.mock('@/lib/academic-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isSemesterActive: mocks.isSemesterActive,
    calculateYearAndSemesterAsync: mocks.calculateYearAndSemesterAsync,
    getCollegeAcademicYear: mocks.getCollegeAcademicYear,
  };
});

vi.mock('@/services/AttendanceService', () => ({
  AttendanceService: {
    updateLectureTopic: mocks.updateLectureTopic,
    validateAttendanceDate: mocks.validateAttendanceDate,
  },
}));

vi.mock('@/services/attendance/UnifiedAttendanceRepository', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    UnifiedAttendanceRepository: {
      ...actual.UnifiedAttendanceRepository,
      invalidateStreakSnapshots: mocks.invalidateStreakSnapshots,
      getStreakCalculationDataset: vi.fn(),
    },
  };
});

vi.mock('@/lib/sse', () => ({ broadcastUpdate: mocks.broadcastUpdate }));
vi.mock('@/lib/events/EventBus', () => ({
  EventBus: { publish: mocks.eventPublish },
  DOMAIN_EVENTS: { ATTENDANCE_BATCH_SUBMITTED: 'ATTENDANCE_BATCH_SUBMITTED' },
}));

vi.mock('@/lib/clock', () => {
  const fixed = new Date('2026-12-16T09:00:00Z');
  return {
    Clock: { now: vi.fn(() => fixed), isTimeTraveling: vi.fn(() => false) },
    getNow: vi.fn(() => fixed),
    default: { now: vi.fn(() => fixed) },
  };
});

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), runWithContext: vi.fn((c, fn) => fn()) },
}));

vi.mock('@/db', () => {
  function getTableName(table) {
    if (!table) return 'unknown';
    return table[Symbol.for('drizzle:Name')] || table._?.name || 'unknown';
  }
  const makeSelectChain = () => {
    const nextRows = () => Promise.resolve(mocks.dbSelectQueue.shift() ?? []);
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      groupBy: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      then: (res, rej) => nextRows().then(res, rej),
    };
    return chain;
  };
  const makeDb = () => ({
    select: vi.fn(() => makeSelectChain()),
    execute: vi.fn(async (q) => {
      mocks.dbExecuteCalls.push(q);
      return [[]];
    }),
    insert: vi.fn((table) => ({
      values: (vals) => {
        mocks.dbInsertCalls.push({ table: getTableName(table), vals });
        const p = Promise.resolve([{ insertId: 9901 }]);
        p.onDuplicateKeyUpdate = () => Promise.resolve([{ affectedRows: 1 }]);
        return p;
      },
    })),
    update: vi.fn((table) => ({
      set: (vals) => ({
        where: () => {
          mocks.dbUpdateCalls.push({ table: getTableName(table), vals });
          return Promise.resolve([{ affectedRows: 1 }]);
        },
      }),
    })),
    delete: vi.fn(() => ({ where: () => Promise.resolve([]) })),
  });
  const root = makeDb();
  root.transaction = vi.fn(async (cb) => {
    if (mocks.nextTransactionError) {
      const err = mocks.nextTransactionError;
      mocks.nextTransactionError = null;
      throw err;
    }
    return cb(makeDb());
  });
  return { db: root };
});

import { POST as attendancePOST, DELETE as attendanceDELETE } from '@/app/api/staff/faculty/attendance/route';
import { POST as bulkSyncPOST } from '@/app/api/staff/faculty/attendance/bulk-sync/route';
import { GET as sessionGET, POST as sessionPOST, DELETE as sessionDELETE } from '@/app/api/staff/faculty/attendance/session/route';
import { GET as reuseSessionDataGET } from '@/app/api/staff/faculty/attendance/reuse/session-data/route';

const SUNE_ASSIGNMENT = {
  id: 420014,
  subject_code: 'PE4109CS',
  subject_name: 'Python Lab',
  branch: 'CSE',
  course_semester: 7,
  academic_year: '2026-27',
  faculty_id: 90001,
  is_active: true,
};

describe('Part B & C Regression: Scope Switching, Partial Whole-Class Guard & Mixed-Scope Conflict', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbSelectQueue.length = 0;
    mocks.dbInsertCalls.length = 0;
    mocks.dbUpdateCalls.length = 0;
    mocks.dbExecuteCalls.length = 0;
    mocks.nextTransactionError = null;
    mocks.getAuthUser.mockResolvedValue({ id: 90001, role: 'faculty', branch: 'CSE', is_hod: true });
    mocks.validateWholeClassSubmission.mockResolvedValue({ valid: true, allocation_id: 90001 });
  });

  it('rejects Batch 2-only stale roster submitted with batch_number=0 (Whole Class) with 400 PARTIAL_WHOLE_CLASS_ROSTER', async () => {
    mocks.validateWholeClassSubmission.mockResolvedValue({
      valid: false,
      statusCode: 400,
      code: 'PARTIAL_WHOLE_CLASS_ROSTER',
      message: 'Whole Class attendance cannot be submitted with only Batch 2 students (34 of 68 allocated students). Reload the full Whole Class roster before saving.',
    });

    mocks.dbSelectQueue.push([SUNE_ASSIGNMENT], [{ id: 420014 }], [{ id: 1 }]);

    const res = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-16',
        session: 1,
        batch_number: 0,
        attendance_data: Array.from({ length: 34 }, (_, idx) => ({ student_id: 35 + idx, status: 'PRESENT' })),
      }),
    }));

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('PARTIAL_WHOLE_CLASS_ROSTER');
    expect(mocks.dbInsertCalls).toHaveLength(0);
  });

  it('rejects saving Batch 1 in the exact same (assignment, date, session) slot where Whole Class already exists (409 ATTENDANCE_SCOPE_CONFLICT)', async () => {
    mocks.getPublishedBatchStudentIds.mockResolvedValue({
      allocation: { id: 90001 },
      studentIdSet: new Set([1, 2, 3]),
    });

    // Queue: assignment -> canonical -> college -> tx existing slot rows (Whole Class #1170066)
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 1 }],
      [{ id: 1170066, batch_number: 0, submitted_at: new Date('2026-12-17T18:13:16Z'), topic_covered: null }]
    );

    const res = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-16',
        session: 1,
        batch_number: 1,
        attendance_data: [{ student_id: 1, status: 'PRESENT' }, { student_id: 2, status: 'PRESENT' }],
      }),
    }));

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe('ATTENDANCE_SCOPE_CONFLICT');
    expect(mocks.dbInsertCalls).toHaveLength(0);
  });

  it('rejects saving Whole Class (0) in the same slot where Batch 2 already exists (409 ATTENDANCE_SCOPE_CONFLICT)', async () => {
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 1 }],
      [{ id: 1170069, batch_number: 2, submitted_at: new Date('2026-12-17T18:14:27Z'), topic_covered: null }]
    );

    const res = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-15',
        session: 1,
        batch_number: 0,
        attendance_data: Array.from({ length: 68 }, (_, idx) => ({ student_id: 1 + idx, status: 'PRESENT' })),
      }),
    }));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('ATTENDANCE_SCOPE_CONFLICT');
    expect(mocks.dbInsertCalls).toHaveLength(0);
  });

  it('allows Batch 1 and Batch 2 to coexist in the same (assignment, date, session) slot without conflict', async () => {
    mocks.getPublishedBatchStudentIds.mockResolvedValue({
      allocation: { id: 90001 },
      studentIdSet: new Set([1, 2]),
    });

    // Batch 2 (batch_number=2) already saved in S1; saving Batch 1 (batch_number=1) in S1 must succeed!
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 1 }],
      [{ id: 1170069, batch_number: 2, submitted_at: new Date('2026-12-17T18:14:27Z'), topic_covered: null }]
    );

    const res = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-15',
        session: 1,
        batch_number: 1,
        attendance_data: [{ student_id: 1, status: 'PRESENT' }, { student_id: 2, status: 'PRESENT' }],
      }),
    }));

    expect(res.status).toBe(200);
    expect(mocks.dbInsertCalls.some(c => c.table === 'student_attendance')).toBe(true);
  });

  it('blocks deactivated faculty assignment (is_active = false) from POST /attendance and POST /session', async () => {
    mocks.dbSelectQueue.push([{ ...SUNE_ASSIGNMENT, is_active: false }]);
    const attRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-16',
        session: 1,
        batch_number: 0,
        attendance_data: [{ student_id: 1, status: 'PRESENT' }],
      }),
    }));
    expect(attRes.status).toBe(403);

    mocks.dbSelectQueue.push([{ ...SUNE_ASSIGNMENT, is_active: false }]);
    const sesRes = await sessionPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        attendance_date: '2026-12-16',
        session_number: 1,
        batch_number: 0,
      }),
    }));
    expect(sesRes.status).toBe(403);
  });

  it('rejects POST /session when incompatible scope already exists in that (assignment, date, session) slot', async () => {
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 1170066, batch_number: 0, is_active: false, submitted_at: new Date() }]
    );
    mocks.getPublishedAllocationRecord.mockResolvedValue({ id: 90001 });

    const sesRes = await sessionPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        attendance_date: '2026-12-16',
        session_number: 1,
        batch_number: 1,
      }),
    }));
    expect(sesRes.status).toBe(409);
    expect((await sesRes.json()).code).toBe('ATTENDANCE_SCOPE_CONFLICT');
  });

  it('bulk-sync reports error instead of saving partial Whole Class roster or overwriting conflicting slot scope', async () => {
    mocks.validateWholeClassSubmission.mockResolvedValue({
      valid: false,
      statusCode: 400,
      code: 'PARTIAL_WHOLE_CLASS_ROSTER',
      message: 'Whole Class attendance cannot be submitted with only Batch 2 students.',
    });

    mocks.dbSelectQueue.push(
      [{ id: 1 }], // collegeInfo
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }]
    );

    const res = await bulkSyncPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/bulk-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        records: [{
          id: 'offline-1',
          assignment_id: 420014,
          date: '2026-12-16',
          session: 1,
          batch_number: 0,
          attendance_data: [{ student_id: 35, status: 'PRESENT' }],
        }],
      }),
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.synced_count).toBe(0);
    expect(json.errors).toHaveLength(1);
    expect(json.errors[0].error).toContain('Batch 2 students');
  });

  it('reuse/session-data blocks copying a Batch 2 session into Whole Class (dest_batch=0)', async () => {
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 1170070, assignment_id: 420014, batch_number: 2, attendance_date: '2026-12-15', session_number: 2 }],
      [SUNE_ASSIGNMENT]
    );

    const res = await reuseSessionDataGET(new Request('http://localhost:3000/api/staff/faculty/attendance/reuse/session-data?destination_assignment_id=420014&source_session_id=1170070&dest_batch=0'));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('Batch mismatch');
  });

  it('rejects duplicate student_id values in POST /attendance (400 DUPLICATE_STUDENT_IDS) and bulk-sync', async () => {
    const attRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-16',
        session: 1,
        batch_number: 0,
        attendance_data: [
          { student_id: 1, status: 'PRESENT' },
          { student_id: 1, status: 'ABSENT' },
        ],
      }),
    }));
    expect(attRes.status).toBe(400);
    expect((await attRes.json()).code).toBe('DUPLICATE_STUDENT_IDS');
    expect(mocks.dbInsertCalls).toHaveLength(0);

    mocks.dbSelectQueue.push([{ id: 1 }]);
    const bsRes = await bulkSyncPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/bulk-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        records: [{
          id: 'dup-rec',
          assignment_id: 420014,
          date: '2026-12-16',
          session: 1,
          batch_number: 0,
          attendance_data: [
            { student_id: 1, status: 'PRESENT' },
            { student_id: 1, status: 'ABSENT' },
          ],
        }],
      }),
    }));
    expect(bsRes.status).toBe(200);
    const bsJson = await bsRes.json();
    expect(bsJson.synced_count).toBe(0);
    expect(bsJson.errors[0].error).toContain('Duplicate student_id');
  });

  it('verifies FacultyAttendanceContext implements synchronous reset, AbortController cancellation, sequence guards, and isRosterReady save blocking', () => {
    const ctxSource = fs.readFileSync(
      path.join(process.cwd(), 'src/context/FacultyAttendanceContext.js'),
      'utf8'
    );
    expect(ctxSource).toContain('studentsAbortRef');
    expect(ctxSource).toContain('studentsSeqRef');
    expect(ctxSource).toContain('statusSeqRef');
    expect(ctxSource).toContain('loadedBatchScope');
    expect(ctxSource).toContain('isRosterReady');
    expect(ctxSource).toContain('setBaseStudents([])');
    expect(ctxSource).toContain('if (!isRosterReady || loading || baseStudents.length === 0)');
  });

  it('skips parent assignment lock when slot rows already exist, and acquires parent FOR UPDATE only when slot is empty', async () => {
    // Non-empty slot: zero parent assignment locks executed
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 1 }],
      [{ id: 1170071, batch_number: 0, submitted_at: new Date(), topic_covered: null }]
    );
    const warmRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-01',
        session: 1,
        batch_number: 0,
        attendance_data: [{ student_id: 1, status: 'PRESENT' }],
      }),
    }));
    expect(warmRes.status).toBe(200);
    expect(mocks.dbExecuteCalls).toHaveLength(0);

    // Empty slot: acquires parent assignment lock and performs current re-read
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 1 }],
      [], // initial slotRows empty
      []  // re-read after FOR UPDATE still empty
    );
    const coldRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-19',
        session: 1,
        batch_number: 0,
        attendance_data: [{ student_id: 1, status: 'PRESENT' }],
      }),
    }));
    expect(coldRes.status).toBe(200);
    expect(mocks.dbExecuteCalls).toHaveLength(1);
  });

  it('returns 409 CONCURRENT_ATTENDANCE_CONFLICT on transaction lock loss across POST /attendance, POST /session, and POST /bulk-sync', async () => {
    const lockErr = Object.assign(new Error('Lock wait timeout exceeded'), { errno: 1205, code: 'ER_LOCK_WAIT_TIMEOUT' });

    mocks.dbSelectQueue.push([SUNE_ASSIGNMENT], [{ id: 420014 }], [{ id: 1 }]);
    mocks.nextTransactionError = lockErr;
    const attRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        date: '2026-12-16',
        session: 1,
        batch_number: 0,
        attendance_data: [{ student_id: 1, status: 'PRESENT' }],
      }),
    }));
    expect(attRes.status).toBe(409);
    expect((await attRes.json()).code).toBe('CONCURRENT_ATTENDANCE_CONFLICT');

    mocks.dbSelectQueue.push([SUNE_ASSIGNMENT], [{ id: 420014 }]);
    mocks.nextTransactionError = Object.assign(new Error('Write conflict'), { errno: 9007 });
    const sesRes = await sessionPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        attendance_date: '2026-12-16',
        session_number: 1,
        batch_number: 0,
      }),
    }));
    expect(sesRes.status).toBe(409);
    expect((await sesRes.json()).code).toBe('CONCURRENT_ATTENDANCE_CONFLICT');

    mocks.dbSelectQueue.push([{ id: 1 }]);
    mocks.nextTransactionError = Object.assign(new Error('Deadlock found'), { errno: 1213, code: 'ER_LOCK_DEADLOCK' });
    const bsRes = await bulkSyncPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/bulk-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        records: [{
          id: 'offline-lock',
          assignment_id: 420014,
          date: '2026-12-16',
          session: 1,
          batch_number: 0,
          attendance_data: [{ student_id: 1, status: 'PRESENT' }],
        }],
      }),
    }));
    expect(bsRes.status).toBe(409);
    expect((await bsRes.json()).code).toBe('CONCURRENT_ATTENDANCE_CONFLICT');
  });

  it('POST /session reactivates ended unsubmitted slot row without ER_DUP_ENTRY and blocks already-submitted slot with 409', async () => {
    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 777, batch_number: 0, is_active: false, submitted_at: null }]
    );
    const reactivateRes = await sessionPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        attendance_date: '2026-12-17',
        session_number: 1,
        batch_number: 0,
      }),
    }));
    expect(reactivateRes.status).toBe(200);
    const reactivateJson = await reactivateRes.json();
    expect(reactivateJson.session.id).toBe(777);
    expect(mocks.dbInsertCalls).toHaveLength(0);

    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 778, batch_number: 0, is_active: false, submitted_at: new Date() }]
    );
    const submittedRes = await sessionPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 420014,
        attendance_date: '2026-12-17',
        session_number: 2,
        batch_number: 0,
      }),
    }));
    expect(submittedRes.status).toBe(409);
    expect((await submittedRes.json()).code).toBe('SESSION_ALREADY_SUBMITTED');
  });

  it('validates batch param on GET/DELETE /session and blocks deactivated faculty on DELETE /attendance while clearing session counts', async () => {
    const badGet = await sessionGET(new Request('http://localhost:3000/api/staff/faculty/attendance/session?assignment_id=420014&batch=invalid'));
    expect(badGet.status).toBe(400);

    const badDel = await sessionDELETE(new Request('http://localhost:3000/api/staff/faculty/attendance/session?assignment_id=420014&batch=5', { method: 'DELETE' }));
    expect(badDel.status).toBe(400);

    mocks.dbSelectQueue.push([{ ...SUNE_ASSIGNMENT, is_active: false }]);
    const inactiveDel = await attendanceDELETE(new Request('http://localhost:3000/api/staff/faculty/attendance?assignment_id=420014&date=2026-12-16&session=1&batch=1', { method: 'DELETE' }));
    expect(inactiveDel.status).toBe(403);

    mocks.dbSelectQueue.push(
      [SUNE_ASSIGNMENT],
      [{ id: 420014 }],
      [{ id: 1 }],
      [{ id: 1170067 }],
      [{ student_id: 1 }]
    );
    const okDel = await attendanceDELETE(new Request('http://localhost:3000/api/staff/faculty/attendance?assignment_id=420014&date=2026-12-16&session=1&batch=1', { method: 'DELETE' }));
    expect(okDel.status).toBe(200);
    const resetCall = mocks.dbUpdateCalls.find(c => c.table === 'attendance_sessions');
    expect(resetCall?.vals).toMatchObject({
      submitted_at: null,
      is_active: false,
      total_students: 0,
      present_count: 0,
      absent_count: 0,
    });
  });

  it('bulk-sync processes records in deterministic assignment/date/session lock order and runs updateLectureTopic strictly post-commit outside tx', async () => {
    mocks.dbSelectQueue.push(
      [{ id: 1 }], // collegeInfo
      // sorted order puts 2026-12-14 before 2026-12-16
      [SUNE_ASSIGNMENT], [{ id: 420014 }], [], [],
      [SUNE_ASSIGNMENT], [{ id: 420014 }], [], []
    );

    const { db } = await import('@/db');
    let calledDuringTx = false;
    db.transaction.mockImplementationOnce(async (cb) => {
      const txRes = await cb({
        select: db.select,
        execute: db.execute,
        insert: db.insert,
        update: db.update,
        delete: db.delete,
      });
      calledDuringTx = mocks.updateLectureTopic.mock.calls.length > 0;
      return txRes;
    });

    const bsRes = await bulkSyncPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/bulk-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        records: [
          { id: 'r2', assignment_id: 420014, date: '2026-12-16', session: 2, batch_number: 0, topic_covered: 'Later Slot', attendance_data: [{ student_id: 1, status: 'PRESENT' }] },
          { id: 'r1', assignment_id: 420014, date: '2026-12-14', session: 1, batch_number: 0, topic_covered: 'Earlier Slot', attendance_data: [{ student_id: 1, status: 'PRESENT' }] },
        ],
      }),
    }));
    expect(bsRes.status).toBe(200);
    const json = await bsRes.json();
    expect(json.synced_ids).toEqual(['r1', 'r2']);
    expect(calledDuringTx).toBe(false);
    expect(mocks.updateLectureTopic).toHaveBeenCalledTimes(2);
    expect(mocks.updateLectureTopic.mock.calls[0][0].date).toBe('2026-12-14');
    expect(mocks.updateLectureTopic.mock.calls[1][0].date).toBe('2026-12-16');

    const badReuse = await reuseSessionDataGET(new Request('http://localhost:3000/api/staff/faculty/attendance/reuse/session-data?destination_assignment_id=420014&source_session_id=1170070&destination_batch=invalid'));
    expect(badReuse.status).toBe(400);
  });
});
