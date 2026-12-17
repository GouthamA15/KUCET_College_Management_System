import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  nextAllocId: 100,
  nextStudentRowId: 1000,
  nextLogId: 5000,
  nowDate: '2026-10-15',
  injectConcurrentPublishBeforeInsert: false,
  allocations: [],
  batchStudents: [],
  auditLogs: [],
  archiveLogs: [],
  assignments: [],
  staffAccounts: [],
  semesters: [],
  students: [],
}));

function resetState() {
  state.nextAllocId = 100;
  state.nextStudentRowId = 1000;
  state.nextLogId = 5000;
  state.nowDate = '2026-10-15';
  state.injectConcurrentPublishBeforeInsert = false;
  state.allocations = [];
  state.batchStudents = [];
  state.auditLogs = [];
  state.archiveLogs = [];

  state.staffAccounts = [
    { id: 90001, name: 'Faculty Owner A', email: 'faculty.owner@kucet-test.example', employee_id: 'KU-SYNTH-001', account_status: 'ACTIVE' },
    { id: 210001, name: 'Faculty Co-Teacher B', email: 'faculty.coteacher@kucet-test.example', employee_id: 'KU-SYNTH-002', account_status: 'ACTIVE' },
    { id: 99999, name: 'CseHodObserver', email: 'hod@kucet.ac.in', employee_id: 'KU-HOD', account_status: 'ACTIVE' },
    { id: 3, name: 'UnrelatedFaculty', email: 'ronny@kucet.ac.in', employee_id: 'KU-RONNY', account_status: 'ACTIVE' },
  ];

  // Both Sune (90001) and Lucky (210001) actively co-teach PE4109CS (CSE Sem 7, 2026-27)
  state.assignments = [
    { id: 420014, staff_account_id: 90001, subject_code: 'PE4109CS', subject_name: 'Python Lab', branch: 'CSE', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: true },
    { id: 420099, staff_account_id: 210001, subject_code: 'PE4109CS', subject_name: 'Python Lab', branch: 'CSE', course_semester: 7, academic_year: '2026-27', is_active: true },
    { id: 570014, staff_account_id: 3, subject_code: 'BSC101', subject_name: 'Physics', branch: 'CSE', course_semester: 1, academic_term: 1, academic_year: '2026-27', is_active: true },
  ];

  state.semesters = [
    { id: 180017, academic_year: '2026-27', semester: 1, start_date: '2026-08-09', end_date: '2027-02-10' },
  ];

  state.students = [
    { id: 1, roll_no: '23567T0901', name: 'Reg 01', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 2, roll_no: '23567T0902', name: 'Reg 02', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 3, roll_no: '23567T0931', name: 'Reg 31', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 4, roll_no: '245670964L', name: 'Lat 64L', student_status: 'ACTIVE', academic_offset_years: 1 },
  ];
}

function getTableName(table) {
  if (!table) return '';
  if (table[Symbol.for('drizzle:Name')]) return table[Symbol.for('drizzle:Name')];
  if (table._?.name) return table._.name;
  return String(table);
}

function parseDrizzleConditions(node) {
  const preds = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n.queryChunks)) {
      let col = null;
      let op = '=';
      let val = undefined;
      for (const ch of n.queryChunks) {
        if (ch && typeof ch === 'object' && typeof ch.name === 'string' && !('value' in ch)) {
          col = ch.name;
        } else if (ch && typeof ch === 'object' && 'value' in ch && ch.encoder !== undefined) {
          val = ch.value;
        } else if (ch && typeof ch === 'object' && Array.isArray(ch.value)) {
          if (ch.value.join('').includes('<>')) op = '<>';
        }
      }
      if (col && val !== undefined) preds.push({ col, op, val });
      for (const ch of n.queryChunks) {
        if (ch && typeof ch === 'object' && Array.isArray(ch.queryChunks)) walk(ch);
      }
    }
  };
  walk(node);
  return preds;
}

function matchesPredicates(row, preds) {
  for (const p of preds) {
    const rVal = row[p.col];
    if (p.op === '<>') {
      if (Number(rVal) === Number(p.val) || String(rVal ?? '') === String(p.val ?? '')) return false;
    } else if (typeof rVal === 'number' || typeof p.val === 'number') {
      if (Number(rVal) !== Number(p.val)) return false;
    } else if (String(rVal ?? '') !== String(p.val ?? '')) {
      return false;
    }
  }
  return true;
}

vi.mock('@/lib/api-utils', async (importOriginal) => {
  const actual = await importOriginal();
  const mockGetAuthUser = vi.fn();
  return {
    ...actual,
    getAuthUser: mockGetAuthUser,
    wrapHandler: (optionsOrHandler) => {
      const opts = typeof optionsOrHandler === 'object' ? optionsOrHandler : {};
      const handler = opts.handler || optionsOrHandler;
      return async (req, context = {}) => {
        const user = await mockGetAuthUser();
        if (!user) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        const result = await handler(req, { user, context });
        if (result instanceof Response) return result;
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };
    },
  };
});

vi.mock('@/lib/clock', () => ({
  Clock: { now: vi.fn(() => new Date(`${state.nowDate}T10:00:00Z`)), isTimeTraveling: vi.fn(() => false) },
  getNow: vi.fn(() => new Date(`${state.nowDate}T10:00:00Z`)),
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), runWithContext: vi.fn((c, fn) => fn()) },
}));

vi.mock('@/lib/academic-authorization', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isAcademicYearLocked: vi.fn(async () => ({ isLocked: false })),
  };
});

vi.mock('@/db', () => {
  function buildExecutor() {
    const select = vi.fn((fields) => ({
      from: (table) => {
        const tblName = getTableName(table);
        let joinedTables = [];
        let whereCond = null;
        let _orderBy = null;
        let _limit = null;

        const runQuery = async () => {
          let rows = [];
          if (tblName === 'faculty_subject_assignments') {
            rows = state.assignments.map(a => {
              const staff = state.staffAccounts.find(s => s.id === a.staff_account_id) || {};
              const isJoinedStaff = joinedTables.includes('staff_accounts') || Boolean(fields?.email);
              return {
                ...a,
                ...staff,
                id: isJoinedStaff ? staff.id : a.id,
                name: staff.name,
                email: staff.email,
                is_active: a.is_active,
              };
            });
          } else if (tblName === 'semesters') rows = [...state.semesters];
          else if (tblName === 'students') rows = [...state.students];
          else if (tblName === 'lab_batch_allocations') rows = [...state.allocations];
          else if (tblName === 'lab_batch_students') {
            rows = state.batchStudents.map(bs => {
              const alloc = state.allocations.find(a => a.id === bs.allocation_id) || {};
              return { ...bs, ...alloc, id: bs.id, batch_number: bs.batch_number };
            });
          } else if (tblName === 'lab_batch_allocation_audit_logs') rows = [...state.auditLogs];
          else if (tblName === 'archive_operations_log') rows = [...state.archiveLogs];

          if (whereCond) {
            if (tblName === 'students') {
              rows = rows.filter(r => r.student_status === 'ACTIVE');
            } else {
              const preds = parseDrizzleConditions(whereCond);
              if (preds.length > 0) rows = rows.filter(r => matchesPredicates(r, preds));
            }
          }

          if (tblName === 'lab_batch_allocations' && _orderBy) {
            rows.sort((a, b) => (b.version || 0) - (a.version || 0));
          } else if (tblName === 'students') {
            rows.sort((a, b) => (a.roll_no || '').localeCompare(b.roll_no || ''));
          }

          if (_limit) rows = rows.slice(0, _limit);
          return rows;
        };

        const chain = {
          innerJoin: (jt) => { joinedTables.push(getTableName(jt)); return chain; },
          leftJoin: (jt) => { joinedTables.push(getTableName(jt)); return chain; },
          where: (cond) => { whereCond = cond; return chain; },
          orderBy: (o) => { _orderBy = o; return chain; },
          limit: (n) => { _limit = n; return chain; },
          for: () => runQuery(),
          then: (res, rej) => runQuery().then(res, rej),
        };
        return chain;
      },
    }));

    const insert = vi.fn((table) => ({
      values: async (vals) => {
        const tblName = getTableName(table);
        const list = Array.isArray(vals) ? vals : [vals];
        let lastId = 0;
        for (const item of list) {
          if (tblName === 'lab_batch_allocations') {
            // Simulate concurrent peer commit right before INSERT fires (ER_DUP_ENTRY race on version=1)
            if (state.injectConcurrentPublishBeforeInsert) {
              state.injectConcurrentPublishBeforeInsert = false;
              const peerAllocId = state.nextAllocId++;
              state.allocations.push({
                id: peerAllocId,
                academic_year: item.academic_year,
                branch: item.branch,
                semester: item.semester,
                subject_code: item.subject_code,
                batch_1_name: 'Batch 1',
                batch_2_name: 'Batch 2',
                status: 'PUBLISHED',
                version: 1,
                created_by_staff_id: 90001,
                published_at: new Date().toISOString(),
                created_at: new Date().toISOString(),
              });
              state.batchStudents.push(
                { id: state.nextStudentRowId++, allocation_id: peerAllocId, student_id: 1, batch_number: 1 },
                { id: state.nextStudentRowId++, allocation_id: peerAllocId, student_id: 2, batch_number: 1 },
                { id: state.nextStudentRowId++, allocation_id: peerAllocId, student_id: 3, batch_number: 2 },
                { id: state.nextStudentRowId++, allocation_id: peerAllocId, student_id: 4, batch_number: 2 },
              );
              const dupErr = new Error("Duplicate entry '2026-27-CSE-7-PE4109CS-1' for key 'uq_lab_allocation_version'");
              dupErr.errno = 1062;
              dupErr.code = 'ER_DUP_ENTRY';
              throw dupErr;
            }
            const dup = state.allocations.find(a =>
              a.academic_year === item.academic_year &&
              a.branch === item.branch &&
              Number(a.semester) === Number(item.semester) &&
              a.subject_code === item.subject_code &&
              Number(a.version) === Number(item.version)
            );
            if (dup) {
              const dupErr = new Error('Duplicate version key');
              dupErr.errno = 1062;
              dupErr.code = 'ER_DUP_ENTRY';
              throw dupErr;
            }
            const id = state.nextAllocId++;
            state.allocations.push({ id, published_at: null, ...item, created_at: new Date().toISOString() });
            lastId = id;
          } else if (tblName === 'lab_batch_students') {
            const id = state.nextStudentRowId++;
            state.batchStudents.push({ id, ...item });
            lastId = id;
          } else if (tblName === 'lab_batch_allocation_audit_logs') {
            const id = state.nextLogId++;
            state.auditLogs.push({ id, ...item, created_at: new Date().toISOString() });
            lastId = id;
          }
        }
        return [{ insertId: lastId }];
      },
    }));

    const update = vi.fn((table) => ({
      set: (vals) => ({
        where: async (cond) => {
          const tblName = getTableName(table);
          const preds = parseDrizzleConditions(cond);
          if (tblName === 'lab_batch_allocations') {
            state.allocations = state.allocations.map(a => {
              if (!matchesPredicates(a, preds)) return a;
              return { ...a, ...vals, published_at: vals.status === 'PUBLISHED' ? new Date().toISOString() : vals.published_at ?? a.published_at };
            });
          }
        },
      }),
    }));

    const del = vi.fn((table) => ({
      where: async (cond) => {
        const tblName = getTableName(table);
        const preds = parseDrizzleConditions(cond);
        if (tblName === 'lab_batch_students') {
          state.batchStudents = state.batchStudents.filter(bs => !matchesPredicates(bs, preds));
        }
      },
    }));

    return { select, insert, update, delete: del };
  }

  const root = buildExecutor();
  root.transaction = async (cb) => cb(buildExecutor());
  return { db: root };
});

import { getAuthUser } from '@/lib/api-utils';
import { GET as labBatchesGET, POST as labBatchesPOST, PUT as labBatchesPUT } from '@/app/api/staff/hod/lab-batches/route';
import { POST as previewPOST } from '@/app/api/staff/hod/lab-batches/preview/route';
import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';

const SUNE = { id: 90001, staffId: 90001, name: 'Faculty Owner A', role: 'faculty', branch: 'CSE', is_hod: true, hod_branches: ['CSE'], authorized_branches: ['CSE'] };
const LUCKY = { id: 210001, staffId: 210001, name: 'Faculty Co-Teacher B', role: 'faculty', branch: 'CSE', is_hod: false };
const HOD_OBSERVER = { id: 99999, staffId: 99999, name: 'CseHodObserver', role: 'faculty', branch: 'CSE', is_hod: true, hod_branches: ['CSE'], authorized_branches: ['CSE'] };
const UNRELATED = { id: 3, staffId: 3, name: 'UnrelatedFaculty', role: 'faculty', branch: 'CSE', is_hod: false };

describe('Part A: Shared Subject Offering-Level Lab Batch Allocation', () => {
  beforeEach(() => {
    resetState();
    vi.clearAllMocks();
  });

  it('authorizes both co-assigned faculty (Sune + Lucky) to share draft, edit, publish, and see identical published state', async () => {
    // 1. Both appear in assigned_faculty_list
    getAuthUser.mockResolvedValue(LUCKY);
    const getLucky = await labBatchesGET(new Request('http://localhost:3000/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    expect(getLucky.status).toBe(200);
    const gLuckyJson = await getLucky.json();
    expect(gLuckyJson.meta.mode).toBe('ASSIGNED_FACULTY');
    expect(gLuckyJson.meta.can_manage_allocation).toBe(true);
    expect(gLuckyJson.meta.assigned_faculty_list.map(f => f.id).sort()).toEqual([90001, 210001].sort());

    // 2. Lucky creates shared DRAFT
    const postLucky = await labBatchesPOST(new Request('http://localhost:3000/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27',
        branch: 'CSE',
        semester: 7,
        subject_code: 'PE4109CS',
        batch_1_student_ids: [1, 2],
        batch_2_student_ids: [3, 4],
        auto_publish: false,
      }),
    }));
    expect(postLucky.status).toBe(200);
    const allocId = (await postLucky.json()).data.id;

    // 3. Sune sees Lucky's exact DRAFT and can publish it (PUT)
    getAuthUser.mockResolvedValue(SUNE);
    const getSune = await labBatchesGET(new Request('http://localhost:3000/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    const gSuneJson = await getSune.json();
    expect(gSuneJson.data.allocation.id).toBe(allocId);
    expect(gSuneJson.data.batch_1_students.map(s => s.id)).toEqual([1, 2]);
    expect(gSuneJson.data.batch_2_students.map(s => s.id)).toEqual([3, 4]);

    const pubSune = await labBatchesPUT(new Request('http://localhost:3000/api/staff/hod/lab-batches', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allocation_id: allocId, action: 'PUBLISH' }),
    }));
    expect(pubSune.status).toBe(200);

    // 4. Both Sune and Lucky are now locked out of mid-period edits (409 ALLOCATION_LOCKED_FOR_PERIOD)
    const retrySune = await labBatchesPOST(new Request('http://localhost:3000/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27',
        branch: 'CSE',
        semester: 7,
        subject_code: 'PE4109CS',
        batch_1_student_ids: [1, 2, 3],
        batch_2_student_ids: [4],
        auto_publish: false,
      }),
    }));
    expect(retrySune.status).toBe(409);
    expect((await retrySune.json()).code).toBe('ALLOCATION_LOCKED_FOR_PERIOD');

    getAuthUser.mockResolvedValue(LUCKY);
    const retryLucky = await labBatchesPOST(new Request('http://localhost:3000/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27',
        branch: 'CSE',
        semester: 7,
        subject_code: 'PE4109CS',
        batch_1_student_ids: [1, 2, 3],
        batch_2_student_ids: [4],
        auto_publish: true,
      }),
    }));
    expect(retryLucky.status).toBe(409);
    expect((await retryLucky.json()).code).toBe('ALLOCATION_LOCKED_FOR_PERIOD');
  });

  it('removed faculty (is_active=false) immediately loses manage/preview/cohort access and disappears from assigned_faculty_list', async () => {
    // Deactivate Lucky's assignment (420099)
    state.assignments = state.assignments.map(a => a.id === 420099 ? { ...a, is_active: false } : a);

    // Sune sees ONLY Sune in assigned_faculty_list
    getAuthUser.mockResolvedValue(SUNE);
    const gSune = await labBatchesGET(new Request('http://localhost:3000/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    const gSuneJson = await gSune.json();
    expect(gSuneJson.meta.assigned_faculty_list.map(f => f.id)).toEqual([90001]);

    // Lucky gets 403 on GET, POST save, and POST preview
    getAuthUser.mockResolvedValue(LUCKY);
    const gLucky = await labBatchesGET(new Request('http://localhost:3000/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    expect(gLucky.status).toBe(403);

    const pLucky = await labBatchesPOST(new Request('http://localhost:3000/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27', branch: 'CSE', semester: 7, subject_code: 'PE4109CS',
        batch_1_student_ids: [1, 2], batch_2_student_ids: [3, 4],
      }),
    }));
    expect(pLucky.status).toBe(403);

    const prevLucky = await previewPOST(new Request('http://localhost:3000/api/staff/hod/lab-batches/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27', branch: 'CSE', semester: 7, subject_code: 'PE4109CS',
        batch_1_range: '1-2', batch_2_range: '31, 64L',
      }),
    }));
    expect(prevLucky.status).toBe(403);

    // Cohort list without subject_code also excludes PE4109CS when Lucky is deactivated (and fails closed for cohort access)
    const cohortLucky = await labBatchesGET(new Request('http://localhost:3000/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7'));
    expect(cohortLucky.status).toBe(403);
  });

  it('keeps HOD oversight read-only and unrelated faculty 403', async () => {
    getAuthUser.mockResolvedValue(HOD_OBSERVER);
    const gHod = await labBatchesGET(new Request('http://localhost:3000/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    expect(gHod.status).toBe(200);
    const jHod = await gHod.json();
    expect(jHod.meta.mode).toBe('ADMINISTRATIVE_OVERSIGHT');
    expect(jHod.meta.can_manage_allocation).toBe(false);

    const pHod = await labBatchesPOST(new Request('http://localhost:3000/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27', branch: 'CSE', semester: 7, subject_code: 'PE4109CS',
        batch_1_student_ids: [1, 2], batch_2_student_ids: [3, 4],
      }),
    }));
    expect(pHod.status).toBe(403);

    getAuthUser.mockResolvedValue(UNRELATED);
    const gUnrel = await labBatchesGET(new Request('http://localhost:3000/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    expect(gUnrel.status).toBe(403);
  });

  it('handles concurrent first-time save/publish ER_DUP_ENTRY race cleanly and returns 409 ALLOCATION_LOCKED_FOR_PERIOD instead of competing version or 500', async () => {
    // Peer wins the race right as second co-teacher inserts version=1
    state.injectConcurrentPublishBeforeInsert = true;

    await expect(
      LabBatchAllocationService.saveAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 7,
        subjectCode: 'PE4109CS',
        batch1StudentIds: [1, 2],
        batch2StudentIds: [3, 4],
        staffId: 210001,
        autoPublish: true,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'ALLOCATION_LOCKED_FOR_PERIOD',
    });

    // Only ONE published allocation row exists
    const pubRows = state.allocations.filter(a => a.status === 'PUBLISHED');
    expect(pubRows).toHaveLength(1);
    expect(pubRows[0].version).toBe(1);
  });
});
