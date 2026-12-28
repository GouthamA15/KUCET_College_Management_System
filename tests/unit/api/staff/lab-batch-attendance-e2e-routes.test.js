import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  getPublishedAllocationRecord: vi.fn(),
  getPublishedBatchStudentIds: vi.fn(),
  isSemesterActive: vi.fn().mockResolvedValue(true),
  calculateYearAndSemesterAsync: vi.fn().mockResolvedValue({ year: 1, semester: 1 }),
  getCollegeAcademicYear: vi.fn().mockResolvedValue('2026-27'),
  updateLectureTopic: vi.fn().mockResolvedValue({ success: true, topic_covered: 'Lab Expt 1' }),
  validateAttendanceDate: vi.fn().mockResolvedValue(true),
  invalidateStreakSnapshots: vi.fn().mockResolvedValue(),
  savePendingAttendance: vi.fn(),
  getPendingAttendance: vi.fn(),
  broadcastUpdate: vi.fn(),
  eventPublish: vi.fn(),
  dbSelectQueue: [],
  dbInsertCalls: [],
  dbUpdateCalls: [],
  dbDeleteCalls: [],
}));

vi.mock('@/lib/api-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getAuthUser: mocks.getAuthUser };
});

vi.mock('@/services/academic/LabBatchAllocationService', () => ({
  LabBatchAllocationService: {
    getPublishedAllocationRecord: mocks.getPublishedAllocationRecord,
    getPublishedBatchStudentIds: mocks.getPublishedBatchStudentIds,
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
  const fixed = new Date('2026-11-04T09:00:00Z');
  return {
    Clock: { now: vi.fn(() => fixed), isTimeTraveling: vi.fn(() => false) },
    getNow: vi.fn(() => fixed),
    default: { now: vi.fn(() => fixed) },
  };
});

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), runWithContext: vi.fn((c, fn) => fn()) },
}));

vi.mock('@react-pdf/renderer', () => ({
  pdf: vi.fn(() => ({ toBuffer: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4')) })),
  Document: ({ children }) => children,
  Page: ({ children }) => children,
  Text: ({ children }) => children,
  View: ({ children }) => children,
  Image: () => null,
  StyleSheet: { create: (s) => s },
}));

vi.mock('@/pdf/templates/FullAttendanceSessionPDF', () => ({ default: vi.fn(() => null) }));
vi.mock('@/pdf/templates/FullAttendanceExportPDF', () => ({ default: vi.fn(() => null) }));

function makeChain(resultPromise) {
  const p = Promise.resolve(resultPromise);
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    groupBy: () => chain,
    orderBy: () => chain,
    limit: () => p,
    then: (res, rej) => p.then(res, rej),
  };
  return chain;
}

vi.mock('@/db', () => {
  const buildOps = () => ({
    select: vi.fn(() => makeChain(mocks.dbSelectQueue.shift() ?? [])),
    insert: vi.fn((table) => ({
      values: vi.fn((vals) => {
        mocks.dbInsertCalls.push({ table: table?.[Symbol.for('drizzle:Name')], vals });
        const insPromise = Promise.resolve([{ insertId: 777 }]);
        return {
          onDuplicateKeyUpdate: vi.fn(() => Promise.resolve([{ affectedRows: 1 }])),
          then: (res, rej) => insPromise.then(res, rej),
        };
      }),
    })),
    update: vi.fn((table) => ({
      set: vi.fn((vals) => ({
        where: vi.fn(() => {
          mocks.dbUpdateCalls.push({ table: table?.[Symbol.for('drizzle:Name')], vals });
          return Promise.resolve([{ affectedRows: 1 }]);
        }),
      })),
    })),
    delete: vi.fn((table) => ({
      where: vi.fn(() => {
        mocks.dbDeleteCalls.push({ table: table?.[Symbol.for('drizzle:Name')] });
        return Promise.resolve([{ affectedRows: 1 }]);
      }),
    })),
  });
  const ops = buildOps();
  return {
    db: {
      ...ops,
      query: {
        syllabusSubjects: { findFirst: vi.fn().mockResolvedValue({ subject_type: 'lab' }) },
        attendanceSessions: { findFirst: vi.fn(async () => mocks.dbSelectQueue.shift()?.[0] || null) },
      },
      transaction: vi.fn(async (cb) => await cb(ops)),
    },
  };
});

import { POST as attendancePOST, DELETE as attendanceDELETE } from '@/app/api/staff/faculty/attendance/route';
import { GET as statusGET } from '@/app/api/staff/faculty/attendance/status/route';
import { POST as sessionPOST, DELETE as sessionDELETE } from '@/app/api/staff/faculty/attendance/session/route';
import { GET as studentsGET } from '@/app/api/staff/faculty/students/route';
import { POST as verifyPOST } from '@/app/api/student/attendance/verify/route';
import { GET as fullHistoryGET } from '@/app/api/staff/faculty/attendance/full-history/route';
import { GET as exportCsvGET } from '@/app/api/staff/faculty/attendance/export/csv/route';
import { GET as exportPdfGET } from '@/app/api/staff/faculty/attendance/export/pdf/route';
import { GET as reuseSessionDataGET } from '@/app/api/staff/faculty/attendance/reuse/session-data/route';
import { POST as bulkSyncPOST } from '@/app/api/staff/faculty/attendance/bulk-sync/route';
import { AttendanceCalculationService } from '@/services/academic/AttendanceCalculationService';
import { calculateStreakFromSequence } from '@/services/attendance/StreakService';
import { savePendingAttendance, saveAttendanceDraft, getAttendanceDraft } from '@/lib/idb-attendance';
import { pdf } from '@react-pdf/renderer';
import FullAttendanceExportPDF from '@/pdf/templates/FullAttendanceExportPDF';

describe('Phase 13.2, 13.4, 13.5 & 13.6 — Batch Attendance Routes, Verify, History, Exports & Streaks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbSelectQueue.length = 0;
    mocks.dbInsertCalls.length = 0;
    mocks.dbUpdateCalls.length = 0;
    mocks.dbDeleteCalls.length = 0;
  });

  const sampleAssignment = {
    id: 20,
    subject_code: 'ESC103L',
    subject_name: 'PPS Lab',
    branch: 'ECE',
    course_semester: 1,
    academic_year: '2026-27',
    faculty_id: 10,
    faculty_name: 'Dr. Lab',
  };

  it('Scenario F: GET /students & POST /attendance & POST /session fail closed when no PUBLISHED allocation exists', async () => {
    mocks.getAuthUser.mockResolvedValue({ id: 10, role: 'faculty', branch: 'ECE', is_hod: false });
    mocks.getPublishedAllocationRecord.mockResolvedValue(null);
    mocks.getPublishedBatchStudentIds.mockResolvedValue({ allocation: null, studentIdSet: new Set() });

    // GET /students?assignment_id=20&batch=1 returns meta.batch_configured = false
    mocks.dbSelectQueue.push([sampleAssignment], [{ id: 20 }]);
    const stRes = await studentsGET(new Request('http://localhost:3000/api/staff/faculty/students?assignment_id=20&batch=1'));
    expect(stRes.status).toBe(200);
    const stJson = await stRes.json();
    expect(stJson.data).toEqual([]);
    expect(stJson.meta.batch_configured).toBe(false);

    // POST /attendance batch 1 rejected 409 BATCH_ALLOCATION_REQUIRED
    mocks.dbSelectQueue.push([sampleAssignment], [{ id: 20 }], [{ id: 1 }]);
    const attRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 20, date: '2026-11-04', session: 1, batch_number: 1,
        attendance_data: [{ student_id: 101, status: 'PRESENT' }],
      }),
    }));
    expect(attRes.status).toBe(409);
    expect((await attRes.json()).code).toBe('BATCH_ALLOCATION_REQUIRED');
    expect(mocks.dbInsertCalls).toHaveLength(0);

    // POST /session batch 1 rejected 409 BATCH_ALLOCATION_REQUIRED
    mocks.dbSelectQueue.push([sampleAssignment], [{ id: 20 }]);
    const sesRes = await sessionPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assignment_id: 20, attendance_date: '2026-11-04', session_number: 1, batch_number: 1 }),
    }));
    expect(sesRes.status).toBe(409);
    expect(mocks.dbInsertCalls).toHaveLength(0);
  });

  it('POST /attendance enforces Batch 1 membership, rejects Batch 2 student (403), and populates allocation_id on session', async () => {
    mocks.getAuthUser.mockResolvedValue({ id: 10, role: 'faculty', branch: 'ECE', is_hod: false });
    mocks.getPublishedBatchStudentIds.mockResolvedValue({
      allocation: { id: 88 },
      studentIdSet: new Set([101, 102]),
    });

    // Submitting student 201 (Batch 2) inside Batch 1 -> 403 BATCH_MEMBERSHIP_MISMATCH
    mocks.dbSelectQueue.push([sampleAssignment], [{ id: 20 }], [{ id: 1 }]);
    const mismatchRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 20, date: '2026-11-04', session: 1, batch_number: 1,
        attendance_data: [{ student_id: 101, status: 'PRESENT' }, { student_id: 201, status: 'PRESENT' }],
      }),
    }));
    expect(mismatchRes.status).toBe(403);
    expect((await mismatchRes.json()).code).toBe('BATCH_MEMBERSHIP_MISMATCH');

    // Valid Batch 1 submission stores allocation_id = 88 & batch_number = 1
    mocks.dbSelectQueue.length = 0;
    mocks.dbSelectQueue.push([sampleAssignment], [{ id: 20 }], [{ id: 1 }], []);
    const okRes = await attendancePOST(new Request('http://localhost:3000/api/staff/faculty/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignment_id: 20, date: '2026-11-04', session: 1, batch_number: 1,
        attendance_data: [{ student_id: 101, status: 'PRESENT' }, { student_id: 102, status: 'ABSENT' }],
      }),
    }));
    expect(okRes.status).toBe(200);
    const sessionInsert = mocks.dbInsertCalls.find(c => c.table === 'attendance_sessions');
    expect(sessionInsert.vals.batch_number).toBe(1);
    expect(sessionInsert.vals.allocation_id).toBe(88);
  });

  it('Scenario D & Status Isolation: GET /status scopes by batch/session_id; DELETE requires batch and isolates Batch 1 from Batch 2', async () => {
    mocks.getAuthUser.mockResolvedValue({ id: 10, role: 'faculty', branch: 'ECE', is_hod: false });

    // GET /status with batch=1 reads session 501 only
    mocks.dbSelectQueue.push(
      [sampleAssignment],
      [{ id: 20 }],
      [{ id: 501, topic_covered: 'Batch 1 Topic', allocation_id: 88 }],
      [{ student_id: 101, status: 'PRESENT' }],
      [{ session: 1 }],
      [{ student_id: 101 }]
    );
    const stRes = await statusGET(new Request('http://localhost:3000/api/staff/faculty/attendance/status?assignment_id=20&date=2026-11-04&session=1&batch=1'));
    expect(stRes.status).toBe(200);
    const stJson = await stRes.json();
    expect(stJson.session_id).toBe(501);
    expect(stJson.batch_number).toBe(1);
    expect(stJson.topic_covered).toBe('Batch 1 Topic');

    // DELETE /attendance without batch param is rejected 400 (never deletes all batches)
    const delMissingBatch = await attendanceDELETE(new Request('http://localhost:3000/api/staff/faculty/attendance?assignment_id=20&date=2026-11-04&session=1', { method: 'DELETE' }));
    expect(delMissingBatch.status).toBe(400);

    // DELETE /attendance with batch=2 deletes only Batch 2 session (502) and leaves Batch 1 intact
    mocks.dbSelectQueue.length = 0;
    mocks.dbSelectQueue.push([sampleAssignment], [{ id: 20 }], [{ id: 1 }], [{ id: 502 }]);
    const delB2 = await attendanceDELETE(new Request('http://localhost:3000/api/staff/faculty/attendance?assignment_id=20&date=2026-11-04&session=1&batch=2', { method: 'DELETE' }));
    expect(delB2.status).toBe(200);
    expect(mocks.dbDeleteCalls).toHaveLength(1);
    expect(mocks.dbUpdateCalls[0].vals.submitted_at).toBeNull();

    // DELETE /session?assignment_id=20&batch=2 ends Batch 2 session safely under canonical ID
    mocks.dbSelectQueue.length = 0;
    mocks.dbSelectQueue.push([sampleAssignment], [{ id: 20 }], [{ id: 502, faculty_id: 10 }]);
    const endB2 = await sessionDELETE(new Request('http://localhost:3000/api/staff/faculty/attendance/session?assignment_id=20&batch=2', { method: 'DELETE' }));
    expect(endB2.status).toBe(200);
  });

  it('Scenario E: Student GPS/PIN verification fails CLOSED for unallocated or mismatched batch students and persists session_id', async () => {
    mocks.getAuthUser.mockResolvedValue({
      student_id: 101, id: 101, roll_no: '26567T0401', role: 'student', academic_offset_years: 0,
    });

    // 1. Unallocated student (allocation = []) attempting Batch 2 session -> 403 BATCH_NOT_ALLOCATED
    mocks.dbSelectQueue.push(
      [{ id: 601, assignment_id: 20, attendance_date: '2026-11-04', session_number: 1, batch_number: 2, allocation_id: 88, session_pin: '1234', session_token: 'tok', is_active: true, expires_at: new Date('2026-11-04T12:00:00Z') }],
      [sampleAssignment],
      [] // empty allocation lookup -> must fail closed!
    );
    const unallocRes = await verifyPOST(new Request('http://localhost:3000/api/student/attendance/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 601, pin: '1234', latitude: 18, longitude: 79 }),
    }));
    expect(unallocRes.status).toBe(403);
    expect((await unallocRes.json()).code).toBe('BATCH_NOT_ALLOCATED');

    // 2. Batch 1 student attempting Batch 2 session -> 403 BATCH_MISMATCH
    mocks.dbSelectQueue.length = 0;
    mocks.dbSelectQueue.push(
      [{ id: 601, assignment_id: 20, attendance_date: '2026-11-04', session_number: 1, batch_number: 2, allocation_id: 88, session_pin: '1234', session_token: 'tok', is_active: true, expires_at: new Date('2026-11-04T12:00:00Z') }],
      [sampleAssignment],
      [{ batch_number: 1, allocation_id: 88 }]
    );
    const mismatchRes = await verifyPOST(new Request('http://localhost:3000/api/student/attendance/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 601, pin: '1234', latitude: 18, longitude: 79 }),
    }));
    expect(mismatchRes.status).toBe(403);
    expect((await mismatchRes.json()).code).toBe('BATCH_MISMATCH');

    // 3. Valid Batch 1 student verifying in Batch 1 session -> 200 and persists session_id: 600
    mocks.dbSelectQueue.length = 0;
    mocks.dbSelectQueue.push(
      [{ id: 600, assignment_id: 20, attendance_date: '2026-11-04', session_number: 1, batch_number: 1, allocation_id: 88, session_pin: '1234', session_token: 'tok', is_active: true, expires_at: new Date('2026-11-04T12:00:00Z') }],
      [sampleAssignment],
      [{ batch_number: 1, allocation_id: 88 }],
      [], // existingSuccessLogs
      [], // existingAttendance
      [{ failed_count: 0, is_locked: 0 }], // pin failed logs
      [], // idLogs
      [{ id: 20 }] // canonicalRows
    );
    const okRes = await verifyPOST(new Request('http://localhost:3000/api/student/attendance/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 600, pin: '1234', latitude: 18, longitude: 79 }),
    }));
    expect(okRes.status).toBe(200);
    const saInsert = mocks.dbInsertCalls.find(c => c.table === 'student_attendance');
    expect(saInsert.vals.session_id).toBe(600);
  });

  it('Full History & CSV Export keep Batch 1 & Batch 2 separate without false ABSENT penalties', async () => {
    mocks.getAuthUser.mockResolvedValue({ id: 10, role: 'faculty', branch: 'ECE', is_hod: false });

    // Full history with concurrent Batch 1 (sid 501) and Batch 2 (sid 502) on same date & session
    mocks.dbSelectQueue.push(
      [sampleAssignment],
      [{ id: 20 }],
      [
        { student_id: 101, roll_no: '26567T0401', name: 'B1 Student', date: '2026-11-04', session: 1, session_id: 501, batch_number: 1, status: 'PRESENT', submitted_at: new Date() },
        { student_id: 201, roll_no: '26567T0431', name: 'B2 Student', date: '2026-11-04', session: 1, session_id: 502, batch_number: 2, status: 'PRESENT', submitted_at: new Date() },
      ],
      [],
      [
        { id: 501, date: '2026-11-04', session: 1, batch_number: 1, topic_covered: 'B1 Expt', submitted_at: new Date() },
        { id: 502, date: '2026-11-04', session: 1, batch_number: 2, topic_covered: 'B2 Expt', submitted_at: new Date() },
      ]
    );
    const histRes = await fullHistoryGET(new Request('http://localhost:3000/api/staff/faculty/attendance/full-history?assignment_id=20'));
    expect(histRes.status).toBe(200);
    const histJson = await histRes.json();
    expect(histJson.data.submittedSessions).toHaveLength(2);
    expect(histJson.data.submittedSessions.map(s => s.batch_number).sort()).toEqual([1, 2]);

    // CSV Export on Batch 1 & Batch 2 sessions shows '-' for ineligible batch cells & 100% each
    mocks.dbSelectQueue.length = 0;
    mocks.dbSelectQueue.push(
      [sampleAssignment],
      [{ id: 20 }],
      [
        { student_id: 101, roll_no: '26567T0401', name: 'B1 Student', date: '2026-11-04', session: 1, session_id: 501, batch_number: 1, allocation_id: 88, status: 'PRESENT' },
        { student_id: 201, roll_no: '26567T0431', name: 'B2 Student', date: '2026-11-05', session: 1, session_id: 502, batch_number: 2, allocation_id: 88, status: 'PRESENT' },
      ],
      [
        { id: 501, date: '2026-11-04', session: 1, batch_number: 1, allocation_id: 88, topic_covered: 'Expt 1' },
        { id: 502, date: '2026-11-05', session: 1, batch_number: 2, allocation_id: 88, topic_covered: 'Expt 2' },
      ],
      [
        { id: 101, roll_no: '26567T0401', name: 'B1 Student' },
        { id: 201, roll_no: '26567T0431', name: 'B2 Student' },
      ],
      [], // pubRows inside export
      [
        { allocation_id: 88, student_id: 101, batch_number: 1 },
        { allocation_id: 88, student_id: 201, batch_number: 2 },
      ]
    );
    const csvRes = await exportCsvGET(new Request('http://localhost:3000/api/staff/faculty/attendance/export/csv?assignment_id=20'));
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain('"26567T0401","B1 Student","P","-","1","1","0","100%"');
    expect(csvText).toContain('"26567T0431","B2 Student","-","P","1","1","0","100%"');
  });

  it('Bulk-Sync revalidates batch allocation & period and rejects stale allocation_id or cross-batch students without converting to Batch 0', async () => {
    mocks.getAuthUser.mockResolvedValue({ id: 10, role: 'faculty', branch: 'ECE', is_hod: false });
    mocks.getPublishedBatchStudentIds.mockResolvedValue({
      allocation: { id: 99 },
      studentIdSet: new Set([101]),
    });

    // Old-period operation pointing to stale allocation_id: 50 while published is 99 -> pushed to errors, 0 inserts!
    mocks.dbSelectQueue.push(
      [{ id: 1 }], // collegeInfo
      [sampleAssignment],
      [{ id: 20 }]
    );
    const syncRes = await bulkSyncPOST(new Request('http://localhost:3000/api/staff/faculty/attendance/bulk-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        records: [{
          client_op_id: 'op-stale-1',
          assignment_id: 20,
          date: '2026-11-04',
          session: 1,
          batch_number: 1,
          allocation_id: 50,
          attendance_data: [{ student_id: 101, status: 'PRESENT' }],
        }],
      }),
    }));
    expect(syncRes.status).toBe(200);
    const syncJson = await syncRes.json();
    expect(syncJson.synced_count).toBe(0);
    expect(syncJson.errors[0].error).toContain('Allocation ID mismatch');
    expect(mocks.dbInsertCalls).toHaveLength(0);
  });

  it('Streak Calculation & IDB Draft helpers maintain period & batch isolation', async () => {
    // Non-browser SSR-safe IDB helpers cleanly accept batch_number without throwing
    await expect(savePendingAttendance({ assignment_id: 20, date: '2026-11-04', session: 1, batch_number: 1 })).resolves.toBeNull();
    await expect(saveAttendanceDraft({ facultyId: 10, assignmentId: 20, date: '2026-11-04', session: 1, batchNumber: 1, statusMap: { 101: 'PRESENT' } })).resolves.toBeNull();
    await expect(getAttendanceDraft(10, 20, '2026-11-04', 1, 1)).resolves.toBeNull();

    // Streak sequence strictly counts eligible batch sessions
    const res = calculateStreakFromSequence(
      [
        { id: 1, session_number: 1, attendance_date: '2026-11-04', batch_number: 1, subject_code: 'ESC103L' },
        { id: 2, session_number: 2, attendance_date: '2026-11-05', batch_number: 1, subject_code: 'ESC103L' },
      ],
      [
        { session_id: 1, status: 'PRESENT' },
        { session_id: 2, status: 'PRESENT' },
      ]
    );
    expect(res.currentStreak).toBe(2);
    expect(res.totalEligibleClasses).toBe(2);
  });

  it('PDF Export computes per-student eligible totalConducted and leaves ineligible batch cells null', async () => {
    mocks.getAuthUser.mockResolvedValue({ id: 10, role: 'faculty', branch: 'ECE', is_hod: false });

    mocks.dbSelectQueue.push(
      [sampleAssignment],
      [{ id: 20 }],
      [
        { student_id: 101, roll_no: '26567T0401', name: 'B1 Student', date: '2026-11-04', session: 1, session_id: 501, batch_number: 1, allocation_id: 88, status: 'PRESENT' },
        { student_id: 201, roll_no: '26567T0431', name: 'B2 Student', date: '2026-11-05', session: 1, session_id: 502, batch_number: 2, allocation_id: 88, status: 'PRESENT' },
      ],
      [
        { id: 501, date: '2026-11-04', session: 1, batch_number: 1, allocation_id: 88, topic_covered: 'Expt 1', submitted_at: new Date() },
        { id: 502, date: '2026-11-05', session: 1, batch_number: 2, allocation_id: 88, topic_covered: 'Expt 2', submitted_at: new Date() },
      ],
      [
        { id: 101, roll_no: '26567T0401', name: 'B1 Student' },
        { id: 201, roll_no: '26567T0431', name: 'B2 Student' },
      ],
      [], // pubRows
      [
        { allocation_id: 88, student_id: 101, batch_number: 1 },
        { allocation_id: 88, student_id: 201, batch_number: 2 },
      ]
    );

    const pdfRes = await exportPdfGET(new Request('http://localhost:3000/api/staff/faculty/attendance/export/pdf?assignment_id=20&format=overall'));
    expect(pdfRes.status).toBe(200);
    expect(pdf).toHaveBeenCalled();
    const element = pdf.mock.calls.at(-1)?.[0];
    expect(element?.type).toBe(FullAttendanceExportPDF);
    const pdfProps = element?.props;
    const b1Row = pdfProps.students.find((s) => s.roll_no === '26567T0401');
    const b2Row = pdfProps.students.find((s) => s.roll_no === '26567T0431');
    expect(b1Row.totalConducted).toBe(1);
    expect(b1Row.totalPresent).toBe(1);
    expect(b1Row.percentage).toBe(100);
    expect(b2Row.totalConducted).toBe(1);
    expect(b2Row.totalPresent).toBe(1);
    expect(b2Row.percentage).toBe(100);
  });

  it('Reuse Session Data blocks cross-batch reuse, unconfigured target batches, and scopes destination roster strictly to Batch 1', async () => {
    mocks.getAuthUser.mockResolvedValue({ id: 10, role: 'faculty', branch: 'ECE', is_hod: false });

    // Cross-batch reuse (Batch 1 source -> Batch 2 destination) rejected 400
    mocks.dbSelectQueue.push(
      [sampleAssignment],
      [{ id: 501, assignment_id: 20, attendance_date: '2026-11-04', session_number: 1, batch_number: 1 }],
      [sampleAssignment]
    );
    const mismatchRes = await reuseSessionDataGET(new Request('http://localhost:3000/api/staff/faculty/attendance/reuse/session-data?destination_assignment_id=20&source_session_id=501&destination_batch=2'));
    expect(mismatchRes.status).toBe(400);

    // Unconfigured Batch 1 destination fails closed 409
    mocks.dbSelectQueue.length = 0;
    mocks.getPublishedBatchStudentIds.mockResolvedValue({ allocation: null, studentIdSet: new Set() });
    mocks.dbSelectQueue.push(
      [sampleAssignment],
      [{ id: 501, assignment_id: 20, attendance_date: '2026-11-04', session_number: 1, batch_number: 1 }],
      [sampleAssignment]
    );
    const unconfRes = await reuseSessionDataGET(new Request('http://localhost:3000/api/staff/faculty/attendance/reuse/session-data?destination_assignment_id=20&source_session_id=501&destination_batch=1'));
    expect(unconfRes.status).toBe(409);

    // Valid Batch 1 reuse returns only Batch 1 student roster
    mocks.dbSelectQueue.length = 0;
    mocks.getPublishedBatchStudentIds.mockResolvedValue({ allocation: { id: 88 }, studentIdSet: new Set([101]) });
    mocks.dbSelectQueue.push(
      [sampleAssignment],
      [{ id: 501, assignment_id: 20, attendance_date: '2026-11-04', session_number: 1, batch_number: 1, topic_covered: 'Lab 1' }],
      [sampleAssignment],
      [{ id: 101, roll_no: '26567T0401', name: 'B1 Student' }],
      [{ student_id: 101, status: 'PRESENT' }, { student_id: 201, status: 'ABSENT' }],
      [{ subject_type: 'lab' }]
    );
    const okReuseRes = await reuseSessionDataGET(new Request('http://localhost:3000/api/staff/faculty/attendance/reuse/session-data?destination_assignment_id=20&source_session_id=501&destination_batch=1'));
    expect(okReuseRes.status).toBe(200);
    const reuseJson = await okReuseRes.json();
    expect(reuseJson.total_destination_students).toBe(1);
    expect(reuseJson.attendance_records).toEqual([{ student_id: 101, status: 'PRESENT' }]);
  });

  it('AttendanceCalculationService computes batch-aware student attendance without penalizing missed other-batch slots', async () => {
    mocks.dbSelectQueue.push(
      [{ subject_code: 'ESC103L', batch_number: 1 }],
      [
        { assignmentId: 20, subjectCode: 'ESC103L', subjectName: 'PPS Lab', totalSessions: 2, attendedSessions: 2 },
        { assignmentId: 21, subjectCode: 'EC101', subjectName: 'Networks', totalSessions: 4, attendedSessions: 3 },
      ]
    );
    const calc = await AttendanceCalculationService.calculateCohortAttendance({
      studentId: 101,
      branch: 'ECE',
      semester: 1,
      academicYear: '2026-27',
    });
    expect(calc.success).toBe(true);
    expect(calc.totalRecordedSessions).toBe(6);
    expect(calc.totalAttendedSessions).toBe(5);
    expect(calc.attendancePercentage).toBeCloseTo(83.3, 1);
  });
});
