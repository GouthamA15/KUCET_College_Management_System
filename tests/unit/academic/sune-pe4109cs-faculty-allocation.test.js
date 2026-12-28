import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  nextAllocId: 1,
  nextStudentRowId: 1,
  nextLogId: 1,
  nowDate: '2026-10-15',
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
  state.nextAllocId = 1;
  state.nextStudentRowId = 1;
  state.nextLogId = 1;
  state.nowDate = '2026-10-15';
  state.allocations = [];
  state.batchStudents = [];
  state.auditLogs = [];
  state.archiveLogs = [];

  state.staffAccounts = [
    { id: 90001, name: 'Faculty Owner A', email: 'faculty.owner@kucet-test.example', employee_id: 'KU-SYNTH-001', account_status: 'ACTIVE' },
    { id: 210001, name: 'Faculty Co-Teacher B', email: 'faculty.coteacher@kucet-test.example', employee_id: 'KU-SYNTH-002', account_status: 'ACTIVE' },
    { id: 99999, name: 'NonOwnerCseHod', email: 'otherhod@kucet.ac.in', employee_id: 'KU-OTHER-HOD', account_status: 'ACTIVE' },
    { id: 3, name: 'Ronny', email: 'ronny@kucet.ac.in', employee_id: 'KU-RONNY', account_status: 'ACTIVE' },
  ];

  state.assignments = [
    // Authoritative PE4109CS institutional owner: Faculty Owner A (90001)
    { id: 420014, staff_account_id: 90001, subject_code: 'PE4109CS', subject_name: 'Python Lab', branch: 'CSE', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: true },
    // Unrelated subject owned by Lucky in CSD
    { id: 330014, staff_account_id: 210001, subject_code: 'PCS-701DS', subject_name: 'Cloud Computing', branch: 'CSD', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: true },
    // Unrelated First-Year subject owned by Ronny
    { id: 570014, staff_account_id: 3, subject_code: 'BSC101', subject_name: 'Physics', branch: 'CSE', course_semester: 1, academic_term: 1, academic_year: '2026-27', is_active: true },
  ];

  state.semesters = [
    { id: 180017, academic_year: '2026-27', semester: 1, start_date: '2026-08-09', end_date: '2027-02-10' },
  ];

  state.students = [
    { id: 1, roll_no: '23567T0901', name: 'Reg Student 01', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 2, roll_no: '23567T0902', name: 'Reg Student 02', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 30, roll_no: '23567T0930', name: 'Reg Student 30', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 31, roll_no: '23567T0931', name: 'Reg Student 31', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 63, roll_no: '23567T0963', name: 'Reg Student 63', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 64, roll_no: '245670964L', name: 'Lat Student 64L', student_status: 'ACTIVE', academic_offset_years: 1 },
    { id: 66, roll_no: '245670966L', name: 'Lat Student 66L', student_status: 'ACTIVE', academic_offset_years: 1 },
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
              return { ...a, ...staff, id: isJoinedStaff ? staff.id : a.id, name: staff.name, email: staff.email };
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

// Actual Faculty Owner A identity from college_db
const SUNE_ACCOUNT = {
  id: 90001,
  staffId: 90001,
  name: 'Faculty Owner A',
  email: 'faculty.owner@kucet-test.example',
  employee_id: 'KU-SYNTH-001',
  role: 'faculty',
  branch: 'CSE',
  branches: ['CSE', 'CSD', 'IT'],
  is_hod: true,
  hod_department_code: 'CSE',
  hod_branches: ['CSE'],
  authorized_branches: ['CSE'],
  is_first_year_coordinator: false,
  is_principal: false,
};

const LUCKY_ACCOUNT = {
  id: 210001,
  staffId: 210001,
  name: 'Faculty Co-Teacher B',
  email: 'faculty.coteacher@kucet-test.example',
  employee_id: 'KU-SYNTH-002',
  role: 'faculty',
  branch: 'CSD',
  branches: ['CSE', 'CSD', 'IT'],
  is_hod: true,
  hod_department_code: 'IT',
  hod_branches: ['IT'],
  authorized_branches: ['IT'],
  is_first_year_coordinator: false,
  is_principal: false,
};

const NON_OWNER_CSE_HOD = {
  id: 99999,
  staffId: 99999,
  name: 'NonOwnerCseHod',
  email: 'otherhod@kucet.ac.in',
  role: 'faculty',
  branch: 'CSE',
  is_hod: true,
  hod_department_code: 'CSE',
  hod_branches: ['CSE'],
  authorized_branches: ['CSE'],
  is_first_year_coordinator: false,
  is_principal: false,
};

const UNRELATED_FACULTY = {
  id: 3,
  staffId: 3,
  name: 'Ronny',
  email: 'ronny@kucet.ac.in',
  role: 'faculty',
  branch: 'CSE',
  is_hod: false,
  is_first_year_coordinator: false,
  is_principal: false,
};

describe('Actual Assigned Faculty Regression — Faculty Owner A (90001) on PE4109CS', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
  });

  it('identifies Sune (90001) as assigned_faculty, grants ASSIGNED_FACULTY + can_manage_allocation:true despite CSE HOD role, and completes Preview -> Draft -> Publish -> 409 Lock', async () => {
    getAuthUser.mockResolvedValue(SUNE_ACCOUNT);

    // 1-3. GET permission check for Sune on PE4109CS
    const getRes = await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.meta.assigned_faculty?.id).toBe(90001);
    expect(getBody.meta.assigned_faculty?.name).toBe('Faculty Owner A');
    expect(getBody.meta.mode).toBe('ASSIGNED_FACULTY');
    expect(getBody.meta.can_manage_allocation).toBe(true);
    expect(getBody.meta.is_read_only_oversight).toBe(false);

    // 4. Preview both ranges
    const prevRes = await previewPOST(new Request('http://localhost/api/staff/hod/lab-batches/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27',
        branch: 'CSE',
        semester: 7,
        subject_code: 'PE4109CS',
        batch_1_range: 'R1-R30',
        batch_2_range: 'R31-R63, L64-L66',
      }),
    }));
    expect(prevRes.status).toBe(200);
    const prevBody = await prevRes.json();
    expect(prevBody.data.batch_1_student_ids).toEqual([1, 2, 30]);
    expect(prevBody.data.batch_2_student_ids).toEqual([31, 63, 64, 66]);

    // 5. Save DRAFT
    const draftRes = await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27',
        branch: 'CSE',
        semester: 7,
        subject_code: 'PE4109CS',
        batch_1_student_ids: prevBody.data.batch_1_student_ids,
        batch_2_student_ids: prevBody.data.batch_2_student_ids,
        auto_publish: false,
      }),
    }));
    expect(draftRes.status).toBe(200);
    const draftBody = await draftRes.json();
    expect(draftBody.data.status).toBe('DRAFT');

    // 6. Publish DRAFT
    const pubRes = await labBatchesPUT(new Request('http://localhost/api/staff/hod/lab-batches', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allocation_id: draftBody.data.id,
        action: 'PUBLISH',
      }),
    }));
    expect(pubRes.status).toBe(200);
    expect((await pubRes.json()).data.status).toBe('PUBLISHED');

    // Subsequent edit blocked with 409 lock
    const lockedRes = await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academic_year: '2026-27',
        branch: 'CSE',
        semester: 7,
        subject_code: 'PE4109CS',
        batch_1_student_ids: [1],
        batch_2_student_ids: [31],
        auto_publish: false,
      }),
    }));
    expect(lockedRes.status).toBe(409);
  });

  it('denies Lucky (210001) and unrelated faculty (3) with 403 when Sune owns PE4109CS, and keeps a non-owner CSE HOD in Read-Only Oversight', async () => {
    // 7. Lucky does NOT receive ownership of PE4109CS
    getAuthUser.mockResolvedValue(LUCKY_ACCOUNT);
    expect((await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'))).status).toBe(403);
    expect((await previewPOST(new Request('http://localhost/api/staff/hod/lab-batches/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ academic_year: '2026-27', branch: 'CSE', semester: 7, subject_code: 'PE4109CS', batch_1_range: 'R1-R30', batch_2_range: 'R31-R63' }),
    }))).status).toBe(403);
    expect((await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ academic_year: '2026-27', branch: 'CSE', semester: 7, subject_code: 'PE4109CS', batch_1_student_ids: [1], batch_2_student_ids: [31] }),
    }))).status).toBe(403);

    // 8. Unrelated faculty receives 403
    getAuthUser.mockResolvedValue(UNRELATED_FACULTY);
    expect((await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'))).status).toBe(403);
    expect((await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ academic_year: '2026-27', branch: 'CSE', semester: 7, subject_code: 'PE4109CS', batch_1_student_ids: [1], batch_2_student_ids: [31] }),
    }))).status).toBe(403);

    // 9. Genuine CSE HOD without assignment stays strictly Read-Only Oversight
    getAuthUser.mockResolvedValue(NON_OWNER_CSE_HOD);
    const hodGet = await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    expect(hodGet.status).toBe(200);
    const hodBody = await hodGet.json();
    expect(hodBody.meta.mode).toBe('ADMINISTRATIVE_OVERSIGHT');
    expect(hodBody.meta.can_manage_allocation).toBe(false);
    expect(hodBody.meta.is_read_only_oversight).toBe(true);
    expect(hodBody.meta.assigned_faculty?.id).toBe(90001);

    expect((await previewPOST(new Request('http://localhost/api/staff/hod/lab-batches/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ academic_year: '2026-27', branch: 'CSE', semester: 7, subject_code: 'PE4109CS', batch_1_range: 'R1-R30', batch_2_range: 'R31-R63' }),
    }))).status).toBe(403);
  });

  it('preserves assignment ownership when Sune also holds conflicting HOD affiliation in another department (e.g. IT)', async () => {
    getAuthUser.mockResolvedValue({
      ...SUNE_ACCOUNT,
      branch: 'CSD',
      hod_department_code: 'IT',
      hod_branches: ['IT'],
      authorized_branches: ['IT'],
    });
    const getRes = await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
    expect(getRes.status).toBe(200);
    const body = await getRes.json();
    expect(body.meta.mode).toBe('ASSIGNED_FACULTY');
    expect(body.meta.can_manage_allocation).toBe(true);
    expect(body.meta.is_read_only_oversight).toBe(false);
  });
});
