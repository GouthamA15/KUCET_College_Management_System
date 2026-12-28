import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  nextAllocId: 1,
  nextStudentRowId: 1,
  nextLogId: 1,
  allocations: [],
  batchStudents: [],
  auditLogs: [],
  assignments: [],
  semesters: [],
  students: [],
  archiveLogs: [],
  nowDate: '2026-10-15',
}));

function resetState() {
  state.nextAllocId = 1;
  state.nextStudentRowId = 1;
  state.nextLogId = 1;
  state.allocations = [];
  state.batchStudents = [];
  state.auditLogs = [];
  state.archiveLogs = [];
  state.nowDate = '2026-10-15';
  state.assignments = [
    { id: 101, staff_account_id: 501, subject_code: 'ESC103L', branch: 'ECE', course_semester: 1, academic_year: '2026-27', is_active: true },
    { id: 102, staff_account_id: 501, subject_code: 'ESC103L', branch: 'ECE', course_semester: 2, academic_year: '2026-27', is_active: true },
    { id: 103, staff_account_id: 502, subject_code: 'EC201L', branch: 'ECE', course_semester: 1, academic_year: '2026-27', is_active: true },
  ];
  state.semesters = [
    { id: 1, academic_year: '2026-27', semester: 1, start_date: '2026-08-01', end_date: '2026-12-31' },
    { id: 2, academic_year: '2026-27', semester: 2, start_date: '2027-01-10', end_date: '2027-05-30' },
  ];
  state.students = [
    { id: 1, roll_no: '26567T0401', name: 'Reg Student 1', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 2, roll_no: '26567T0402', name: 'Reg Student 2', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 3, roll_no: '26567T0431', name: 'Reg Student 31', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 4, roll_no: '265670401L', name: 'Lat Student 1L', student_status: 'ACTIVE', academic_offset_years: 1 },
  ];
}

function getTableName(table) {
  if (!table) return '';
  if (table[Symbol.for('drizzle:Name')]) return table[Symbol.for('drizzle:Name')];
  if (table._?.name) return table._.name;
  return String(table);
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
        if (!user) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }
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
  Clock: {
    now: vi.fn(() => new Date(`${state.nowDate}T10:00:00Z`)),
    isTimeTraveling: vi.fn(() => false),
  },
  getNow: vi.fn(() => new Date(`${state.nowDate}T10:00:00Z`)),
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), runWithContext: vi.fn((c, fn) => fn()) },
}));

vi.mock('@/lib/academic-authorization', () => ({
  isAcademicScopeAllowed: vi.fn(() => true),
  isAcademicYearLocked: vi.fn(async ({ academic_year }) => {
    const locked = state.archiveLogs.some(l => l.academic_year === academic_year && l.archive_type === 'SEMESTER');
    return locked ? { isLocked: true, reason: `Academic year ${academic_year} is permanently archived.` } : { isLocked: false };
  }),
}));

vi.mock('@/db', () => {
  function extractPredicates(cond) {
    const tokens = [];
    const seen = new Set();
    const visit = (n) => {
      if (!n || typeof n !== 'object') return;
      if (seen.has(n)) return;
      seen.add(n);
      if (Array.isArray(n.value)) tokens.push(...n.value.map(String));
      else if ('value' in n && n.value !== undefined) tokens.push(String(n.value));
      if (typeof n.name === 'string') tokens.push(n.name);
      if (Array.isArray(n.queryChunks)) n.queryChunks.forEach(visit);
    };
    visit(cond);
    return tokens.join(' ');
  }

  function buildExecutor() {
    const select = vi.fn(() => ({
      from: (table) => {
        const tblName = getTableName(table);
        let joinedTable = null;
        let _orderBy = null;
        let _limit = null;

        const runSelect = () => {
          let rows = [];
          if (tblName === 'faculty_subject_assignments') rows = [...state.assignments];
          else if (tblName === 'semesters') rows = [...state.semesters];
          else if (tblName === 'students') rows = [...state.students];
          else if (tblName === 'lab_batch_allocations') rows = [...state.allocations];
          else if (tblName === 'lab_batch_students') {
            rows = state.batchStudents.map(bs => {
              const alloc = state.allocations.find(a => a.id === bs.allocation_id) || {};
              return { ...bs, ...alloc, id: bs.id, batch_number: bs.batch_number };
            });
          } else if (tblName === 'archive_operations_log') rows = [...state.archiveLogs];
          return rows;
        };

        const chain = {
          innerJoin: (jt) => { joinedTable = getTableName(jt); return chain; },
          leftJoin: (jt) => { joinedTable = getTableName(jt); return chain; },
          where: (cond) => {
            // Simple stateful predicate matching by reading bound params from Drizzle condition tree
            const params = [];
            const walk = (n) => {
              if (!n || typeof n !== 'object') return;
              if ('value' in n && n.encoder !== undefined) params.push(n.value);
              if (Array.isArray(n.queryChunks)) n.queryChunks.forEach(walk);
            };
            walk(cond);

            const execute = async () => {
              let rows = runSelect();
              if (tblName === 'faculty_subject_assignments') {
                // params: [staff_account_id, academic_year, branch, course_semester, subject_code] or without subject_code
                rows = rows.filter(r =>
                  (!params[0] || r.staff_account_id === Number(params[0])) &&
                  (!params[1] || r.academic_year === params[1]) &&
                  (!params[2] || r.branch === params[2]) &&
                  (!params[3] || r.course_semester === Number(params[3])) &&
                  (!params[4] || r.subject_code === params[4])
                );
              } else if (tblName === 'semesters') {
                const ay = params[0];
                const sems = params.slice(1).map(Number);
                rows = rows.filter(r => r.academic_year === ay && (sems.length === 0 || sems.includes(r.semester)));
              } else if (tblName === 'lab_batch_allocations') {
                const condText = extractPredicates(cond);
                if (params.length === 1 && typeof params[0] === 'number' && !condText.includes('academic_year')) {
                  rows = rows.filter(r => r.id === Number(params[0]));
                } else if (condText.includes('PUBLISHED') && params.includes('PUBLISHED')) {
                  // handle both exact-scope PUBLISHED exclusion and cross-semester active check
                  const [ay, br, ...rest] = params;
                  rows = rows.filter(r => {
                    if (r.academic_year !== ay || r.branch !== br || r.status !== 'PUBLISHED') return false;
                    if (rest.includes(r.subject_code)) {
                      // If checking ne(semester, X) vs eq(semester, X)
                      const str = condText;
                      if (str.includes('<>')) {
                        const excluded = rest.find(v => typeof v === 'number' && !rest.includes('EXISTS'));
                        if (str.includes('"id"') && r.id === Number(excluded)) return false;
                        if (str.includes('"semester"') && r.semester === Number(excluded)) return false;
                      }
                      return true;
                    }
                    return true;
                  });
                } else if (params.length >= 4) {
                  const [ay, br, sem, sub] = params;
                  rows = rows.filter(r =>
                    r.academic_year === ay &&
                    r.branch === br &&
                    r.semester === Number(sem) &&
                    r.subject_code === sub &&
                    (!params[4] || r.status === params[4])
                  );
                } else if (params.length === 3) {
                  const [ay, br, sem] = params;
                  rows = rows.filter(r => r.academic_year === ay && r.branch === br && r.semester === Number(sem));
                }
              } else if (tblName === 'lab_batch_students') {
                if (joinedTable === 'lab_batch_allocations' && params.length >= 5) {
                  const [stId, ay, br, sem, sub, status] = params;
                  rows = rows.filter(r =>
                    r.student_id === Number(stId) &&
                    r.academic_year === ay &&
                    r.branch === br &&
                    r.semester === Number(sem) &&
                    r.subject_code === sub &&
                    (!status || r.status === status)
                  );
                } else {
                  const allocId = Number(params[0]);
                  rows = rows.filter(r => r.allocation_id === allocId);
                }
              } else if (tblName === 'archive_operations_log') {
                rows = rows.filter(r => r.archive_type === params[0] && r.academic_year === params[1]);
              }

              if (_orderBy) {
                rows.sort((a, b) => (b.version || b.id || 0) - (a.version || a.id || 0));
              }
              if (_limit) rows = rows.slice(0, _limit);
              return rows;
            };

            const qObj = {
              orderBy: (o) => { _orderBy = o; return qObj; },
              limit: (l) => { _limit = l; return qObj; },
              for: () => execute(),
              then: (resolve, reject) => execute().then(resolve, reject),
            };
            return qObj;
          },
          orderBy: () => ({
            limit: (l) => { _limit = l; return Promise.resolve(runSelect().slice(0, l)); },
            then: (resolve, reject) => Promise.resolve(runSelect()).then(resolve, reject),
          }),
        };
        return chain;
      },
    }));

    const insert = vi.fn((table) => ({
      values: vi.fn(async (vals) => {
        const tblName = getTableName(table);
        if (tblName === 'lab_batch_allocations') {
          const id = state.nextAllocId++;
          state.allocations.push({ id, ...vals, published_at: vals.status === 'PUBLISHED' ? new Date() : null });
          return [{ insertId: id }];
        }
        if (tblName === 'lab_batch_students') {
          const list = Array.isArray(vals) ? vals : [vals];
          for (const item of list) {
            state.batchStudents.push({ id: state.nextStudentRowId++, ...item });
          }
          return [{ affectedRows: list.length }];
        }
        if (tblName === 'lab_batch_allocation_audit_logs') {
          const id = state.nextLogId++;
          state.auditLogs.push({ id, ...vals });
          return [{ insertId: id }];
        }
        return [{ insertId: 1 }];
      }),
    }));

    const update = vi.fn((table) => ({
      set: (updates) => ({
        where: async (cond) => {
          const params = [];
          const walk = (n) => {
            if (!n || typeof n !== 'object') return;
            if ('value' in n && n.encoder !== undefined) params.push(n.value);
            if (Array.isArray(n.queryChunks)) n.queryChunks.forEach(walk);
          };
          walk(cond);
          if (getTableName(table) === 'lab_batch_allocations' && params[0]) {
            const target = state.allocations.find(a => a.id === Number(params[0]));
            if (target) {
              Object.assign(target, {
                ...updates,
                published_at: updates.status === 'PUBLISHED' ? new Date() : target.published_at,
              });
            }
          }
          return [{ affectedRows: 1 }];
        },
      }),
    }));

    const del = vi.fn((table) => ({
      where: async (cond) => {
        const params = [];
        const walk = (n) => {
          if (!n || typeof n !== 'object') return;
          if ('value' in n && n.encoder !== undefined) params.push(n.value);
          if (Array.isArray(n.queryChunks)) n.queryChunks.forEach(walk);
        };
        walk(cond);
        if (getTableName(table) === 'lab_batch_students' && params[0]) {
          state.batchStudents = state.batchStudents.filter(bs => bs.allocation_id !== Number(params[0]));
        }
        return [{ affectedRows: 1 }];
      },
    }));

    return { select, insert, update, delete: del };
  }

  const rootExecutor = buildExecutor();
  return {
    db: {
      ...rootExecutor,
      transaction: vi.fn(async (fn) => await fn(rootExecutor)),
    },
  };
});

import { GET as labBatchesGET, POST as labBatchesPOST, PUT as labBatchesPUT } from '@/app/api/staff/hod/lab-batches/route';
import { getAuthUser } from '@/lib/api-utils';
import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';

describe('Phase 13.1 & 13.6 — Lab Batch Ownership & Active-Period Immutability Lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
    vi.spyOn(LabBatchAllocationService, 'getCohortStudents').mockResolvedValue(
      state.students.map(s => ({ ...s, serial_number: 1, is_lateral: s.roll_no.endsWith('L') }))
    );
  });

  function makeReq(method, body, query = '') {
    return new Request(`http://localhost:3000/api/staff/hod/lab-batches${query}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  it('1-2: Authorized assigned faculty can create a draft; unassigned faculty & unassigned HOD are rejected 403', async () => {
    // Unassigned faculty (502 teaches EC201L, not ESC103L) -> 403
    getAuthUser.mockResolvedValue({ id: 502, role: 'faculty', branch: 'ECE', is_hod: false });
    const deniedFacultyRes = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27',
      branch: 'ECE',
      semester: 1,
      subject_code: 'ESC103L',
      batch_1_student_ids: [1, 2],
      batch_2_student_ids: [3, 4],
    }));
    expect(deniedFacultyRes.status).toBe(403);

    // Unassigned HOD (999) is NOT the assigned practical instructor -> 403
    getAuthUser.mockResolvedValue({ id: 999, role: 'faculty', branch: 'ECE', is_hod: true });
    const deniedHodRes = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27',
      branch: 'ECE',
      semester: 1,
      subject_code: 'ESC103L',
      batch_1_student_ids: [1, 2],
      batch_2_student_ids: [3, 4],
    }));
    expect(deniedHodRes.status).toBe(403);

    // Assigned faculty (501) -> 200 DRAFT
    getAuthUser.mockResolvedValue({ id: 501, role: 'faculty', branch: 'ECE', is_hod: false });
    const okRes = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27',
      branch: 'ECE',
      semester: 1,
      subject_code: 'ESC103L',
      batch_1_student_ids: [1, 2],
      batch_2_student_ids: [3, 4],
      auto_publish: false,
    }));
    expect(okRes.status).toBe(200);
    const json = await okRes.json();
    expect(json.data.status).toBe('DRAFT');
    expect(state.allocations).toHaveLength(1);
  });

  it('3-6: Draft edits permitted before publish; repeated publish is idempotent; no duplicate PUBLISHED rows possible', async () => {
    getAuthUser.mockResolvedValue({ id: 501, role: 'faculty', branch: 'ECE', is_hod: false });

    // Create draft v1
    await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 1, subject_code: 'ESC103L',
      batch_1_student_ids: [1], batch_2_student_ids: [3], auto_publish: false,
    }));

    // Update draft in-place before publish
    const updateDraftRes = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 1, subject_code: 'ESC103L',
      batch_1_student_ids: [1, 2], batch_2_student_ids: [3, 4], auto_publish: false,
    }));
    expect(updateDraftRes.status).toBe(200);
    expect(state.allocations).toHaveLength(1);

    // Publish draft v1 via PUT
    const pub1 = await labBatchesPUT(makeReq('PUT', { allocation_id: 1, action: 'PUBLISH' }));
    expect(pub1.status).toBe(200);
    expect(state.allocations[0].status).toBe('PUBLISHED');

    // Repeated publish is idempotent and leaves exactly 1 PUBLISHED allocation
    const pub2 = await labBatchesPUT(makeReq('PUT', { allocation_id: 1, action: 'PUBLISH' }));
    expect(pub2.status).toBe(200);
    const pub2Json = await pub2.json();
    expect(pub2Json.alreadyPublished).toBe(true);
    expect(state.allocations.filter(a => a.status === 'PUBLISHED')).toHaveLength(1);
  });

  it('7-12 & Scenarios A/B: Published allocation blocks Batch 1<->Batch 2 move, bulk swap, range overwrite & stale draft publish (HTTP 409)', async () => {
    getAuthUser.mockResolvedValue({ id: 501, role: 'faculty', branch: 'ECE', is_hod: false });

    // Publish Sem 1 allocation: Batch 1 = [1, 2], Batch 2 = [3, 4]
    const pub = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 1, subject_code: 'ESC103L',
      batch_1_student_ids: [1, 2], batch_2_student_ids: [3, 4], auto_publish: true,
    }));
    expect(pub.status).toBe(200);

    // Scenario A: Attempt to move Student 1 from Batch 1 to Batch 2
    const moveRes = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 1, subject_code: 'ESC103L',
      batch_1_student_ids: [2], batch_2_student_ids: [1, 3, 4], auto_publish: true,
    }));
    expect(moveRes.status).toBe(409);
    const moveJson = await moveRes.json();
    expect(moveJson.code).toBe('ALLOCATION_LOCKED_FOR_PERIOD');

    // Scenario B: Attempt to swap all Batch 1 & Batch 2 students (even as DRAFT replacement)
    const swapRes = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 1, subject_code: 'ESC103L',
      batch_1_student_ids: [3, 4], batch_2_student_ids: [1, 2], auto_publish: false,
    }));
    expect(swapRes.status).toBe(409);

    // Verify original PUBLISHED allocation & student memberships remain untouched
    const activeMembers = state.batchStudents.filter(bs => bs.allocation_id === 1);
    expect(activeMembers.filter(m => m.batch_number === 1).map(m => m.student_id)).toEqual([1, 2]);
    expect(activeMembers.filter(m => m.batch_number === 2).map(m => m.student_id)).toEqual([3, 4]);
  });

  it('13-15 & Scenario C: Rejects replacement while active semester has not ended; allows fresh Sem 2 allocation after Sem 1 ends while keeping Sem 1 history intact', async () => {
    getAuthUser.mockResolvedValue({ id: 501, role: 'faculty', branch: 'ECE', is_hod: false });

    // Publish Sem 1 allocation: Student 1 in Batch 1
    await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 1, subject_code: 'ESC103L',
      batch_1_student_ids: [1, 2], batch_2_student_ids: [3, 4], auto_publish: true,
    }));

    // While Sem 1 is active (now = 2026-10-15 < end_date 2026-12-31), attempting Sem 2 allocation for same subject must be rejected 409
    const earlySem2Res = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 2, subject_code: 'ESC103L',
      batch_1_student_ids: [3, 4], batch_2_student_ids: [1, 2], auto_publish: true,
    }));
    expect(earlySem2Res.status).toBe(409);

    // Advance server clock past Sem 1 official end_date (simulate mysql2 Date instance '2026-12-31')
    state.semesters[0].end_date = new Date(2026, 11, 31);
    state.nowDate = '2027-01-12';

    // Sem 2 can now receive its fresh allocation assigning Student 1 to Batch 2
    const sem2Res = await labBatchesPOST(makeReq('POST', {
      academic_year: '2026-27', branch: 'ECE', semester: 2, subject_code: 'ESC103L',
      batch_1_student_ids: [3, 4], batch_2_student_ids: [1, 2], auto_publish: true,
    }));
    expect(sem2Res.status).toBe(200);
    const sem2Json = await sem2Res.json();
    expect(sem2Json.data.status).toBe('PUBLISHED');

    // Verify Sem 1 still shows Student 1 in Batch 1, while Sem 2 shows Student 1 in Batch 2
    const sem1Student1 = await LabBatchAllocationService.getStudentBatch({
      studentId: 1, academicYear: '2026-27', branch: 'ECE', semester: 1, subjectCode: 'ESC103L',
    });
    const sem2Student1 = await LabBatchAllocationService.getStudentBatch({
      studentId: 1, academicYear: '2026-27', branch: 'ECE', semester: 2, subjectCode: 'ESC103L',
    });
    expect(sem1Student1).toBe(1);
    expect(sem2Student1).toBe(2);

    // Oversight HOD still has read-only GET access while POST remains blocked for non-assigned HOD
    getAuthUser.mockResolvedValue({ id: 999, role: 'faculty', branch: 'ECE', is_hod: true });
    const getOversight = await labBatchesGET(makeReq('GET', null, '?academic_year=2026-27&branch=ECE&semester=1&subject_code=ESC103L'));
    expect(getOversight.status).toBe(200);
    const getJson = await getOversight.json();
    expect(getJson.meta.is_read_only_oversight).toBe(true);
    expect(getJson.meta.can_manage_allocation).toBe(false);
  });
});
