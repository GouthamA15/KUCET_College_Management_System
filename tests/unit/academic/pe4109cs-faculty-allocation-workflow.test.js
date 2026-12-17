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
  substitutions: [],
  staffAccounts: [],
  affiliations: [],
  departments: [],
  programs: [],
  syllabusSubjects: [],
  syllabusStructure: [],
  semesters: [],
  students: [],
  collegeInfo: [{ id: 1, academic_year: '2026-27' }],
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
  state.substitutions = [];

  state.staffAccounts = [
    { id: 210001, name: 'Faculty Co-Teacher B', email: 'faculty.coteacher@kucet-test.example', account_status: 'ACTIVE' },
    { id: 90001, name: 'Faculty Owner A', email: 'sune.hod@kucet.ac.in', account_status: 'ACTIVE' },
    { id: 180001, name: 'Goutham', email: 'goutham.csd@kucet.ac.in', account_status: 'ACTIVE' },
    { id: 30001, name: 'PlainFaculty', email: 'plain@kucet.ac.in', account_status: 'ACTIVE' },
    { id: 40001, name: 'OtherBranchFac', email: 'otherbranch@kucet.ac.in', account_status: 'ACTIVE' },
  ];

  state.departments = [
    { id: 1, department_code: 'CSE' },
    { id: 2, department_code: 'CSD' },
    { id: 3, department_code: 'IT' },
  ];
  state.programs = [
    { id: 1, program_code: 'CSE' },
    { id: 2, program_code: 'CSD' },
    { id: 3, program_code: 'IT' },
  ];
  state.affiliations = [
    { id: 780015, staff_account_id: 210001, department_id: 2, program_id: 2, dept_code: 'CSD', prog_code: 'CSD' },
    { id: 780016, staff_account_id: 210001, department_id: 1, program_id: 1, dept_code: 'CSE', prog_code: 'CSE' },
    { id: 780017, staff_account_id: 210001, department_id: 3, program_id: 3, dept_code: 'IT', prog_code: 'IT' },
  ];

  state.syllabusSubjects = [
    { subject_code: 'PE4109CS', subject_name: 'Python Lab', subject_type: 'lab' },
    { subject_code: 'PW4108CS', subject_name: 'Project Work Lab', subject_type: 'lab' },
    { subject_code: 'PE4109IT', subject_name: 'IT Python Lab', subject_type: 'lab' },
    { subject_code: 'PCS-702DSL', subject_name: 'Data Science Lab', subject_type: 'lab' },
    { subject_code: 'ESC103L', subject_name: 'First Year Workshop Lab', subject_type: 'lab' },
  ];

  state.syllabusStructure = [
    { subject_code: 'PE4109CS', branch: 'CSE', semester: 7, subject_name: 'Python Lab', subject_type: 'lab' },
    { subject_code: 'PW4108CS', branch: 'CSE', semester: 7, subject_name: 'Project Work Lab', subject_type: 'lab' },
    { subject_code: 'PE4109IT', branch: 'IT', semester: 7, subject_name: 'IT Python Lab', subject_type: 'lab' },
    { subject_code: 'PCS-702DSL', branch: 'CSD', semester: 7, subject_name: 'Data Science Lab', subject_type: 'lab' },
    { subject_code: 'ESC103L', branch: 'CSE', semester: 1, subject_name: 'First Year Workshop Lab', subject_type: 'lab' },
  ];

  state.assignments = [
    // Target owner: Lucky (210001) teaches PE4109CS in CSE Sem 7
    { id: 420014, staff_account_id: 210001, subject_code: 'PE4109CS', subject_name: 'Python Lab', subject_type: 'lab', branch: 'CSE', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: true, mid_max: 25 },
    // Goutham teaches CSD Sem 7 lab
    { id: 420015, staff_account_id: 180001, subject_code: 'PCS-702DSL', subject_name: 'Data Science Lab', subject_type: 'lab', branch: 'CSD', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: true, mid_max: 25 },
    // Different subject in same CSE Sem 7 cohort
    { id: 420016, staff_account_id: 30001, subject_code: 'PW4108CS', subject_name: 'Project Work Lab', subject_type: 'lab', branch: 'CSE', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: true, mid_max: 25 },
    // Same subject code in CSD instead of CSE, plus different semester in CSE
    { id: 420017, staff_account_id: 40001, subject_code: 'PE4109CS', subject_name: 'Python Lab', subject_type: 'lab', branch: 'CSD', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: true, mid_max: 25 },
    { id: 420018, staff_account_id: 40002, subject_code: 'PE4109CS', subject_name: 'Python Lab', subject_type: 'lab', branch: 'CSE', course_semester: 5, academic_term: 1, academic_year: '2026-27', is_active: true, mid_max: 25 },
    // First-year lab for coordinator test
    { id: 420019, staff_account_id: 30001, subject_code: 'ESC103L', subject_name: 'First Year Workshop Lab', subject_type: 'lab', branch: 'CSE', course_semester: 1, academic_term: 1, academic_year: '2026-27', is_active: true, mid_max: 25 },
  ];

  state.semesters = [
    { id: 180017, academic_year: '2026-27', semester: 1, start_date: '2026-08-09', end_date: '2027-02-10' },
    { id: 180018, academic_year: '2026-27', semester: 2, start_date: '2027-02-15', end_date: '2027-06-30' },
  ];

  // Realistic CSE Sem 7 non-contiguous cohort with Regular + Lateral students
  state.students = [
    { id: 1, roll_no: '23567T0901', name: 'Reg Student 01', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 2, roll_no: '23567T0902', name: 'Reg Student 02', student_status: 'ACTIVE', academic_offset_years: 0 },
    // serial 03 gap (non-contiguous)
    { id: 4, roll_no: '23567T0904', name: 'Reg Student 04', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 30, roll_no: '23567T0930', name: 'Reg Student 30', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 31, roll_no: '23567T0931', name: 'Reg Student 31', student_status: 'ACTIVE', academic_offset_years: 0 },
    { id: 35, roll_no: '23567T0935', name: 'Reg Student 35', student_status: 'ACTIVE', academic_offset_years: 0 },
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

/**
 * Extract structured `{ col, op, val }` conditions from a Drizzle expression tree
 * by checking column objects and parameter encoder nodes.
 */
function parseDrizzleConditions(node) {
  const preds = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n.queryChunks)) {
      const chunks = n.queryChunks;
      let col = null;
      let op = '=';
      let val = undefined;
      for (const ch of chunks) {
        if (ch && typeof ch === 'object' && typeof ch.name === 'string' && !('value' in ch)) {
          col = ch.name;
        } else if (ch && typeof ch === 'object' && 'value' in ch && ch.encoder !== undefined) {
          val = ch.value;
        } else if (ch && typeof ch === 'object' && Array.isArray(ch.value)) {
          const text = ch.value.join('');
          if (text.includes('<>')) op = '<>';
          else if (text.toLowerCase().includes(' in ')) op = 'in';
        }
      }
      if (col && val !== undefined) {
        preds.push({ col, op, val });
      }
      for (const ch of chunks) {
        if (ch && typeof ch === 'object' && Array.isArray(ch.queryChunks)) {
          walk(ch);
        }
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
      if (rVal === p.val) return false;
    } else if (p.op === 'in' && Array.isArray(p.val)) {
      const list = p.val.map(v => typeof v === 'string' ? v.toUpperCase() : v);
      const norm = typeof rVal === 'string' ? rVal.toUpperCase() : rVal;
      if (!list.includes(norm)) return false;
    } else {
      if (typeof rVal === 'number' || typeof p.val === 'number') {
        if (Number(rVal) !== Number(p.val)) return false;
      } else if (String(rVal ?? '') !== String(p.val ?? '')) {
        return false;
      }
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

vi.mock('@/lib/academic-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getCollegeAcademicYear: vi.fn(async () => state.collegeInfo[0]?.academic_year || '2026-27'),
    getCurrentCalendarSession: vi.fn(async () => ({ academicYear: '2026-27', semester: 1 })),
  };
});

vi.mock('@/lib/academic-authorization', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isAcademicYearLocked: vi.fn(async ({ academic_year }) => {
      const locked = state.archiveLogs.some(l => l.academic_year === academic_year && l.archive_type === 'SEMESTER');
      return locked ? { isLocked: true, reason: `Academic year ${academic_year} is archived.` } : { isLocked: false };
    }),
    getInstitutionalBranches: vi.fn(async () => ['CSE', 'ECE', 'EEE', 'MECH', 'CIVIL', 'IT', 'CSD']),
  };
});

vi.mock('@/db', () => {
  function buildExecutor() {
    const select = vi.fn(() => ({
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
              const sub = state.syllabusSubjects.find(sb => sb.subject_code === a.subject_code) || {};
              return { ...a, ...staff, ...sub, id: a.id, name: staff.name, email: staff.email, subject_type: sub.subject_type || a.subject_type };
            });
          } else if (tblName === 'faculty_substitutions') {
            rows = [...state.substitutions];
          } else if (tblName === 'staff_academic_affiliations') {
            rows = [...state.affiliations];
          } else if (tblName === 'syllabus_structure') {
            rows = state.syllabusStructure.map(s => ({ ...s }));
          } else if (tblName === 'syllabus_subjects') {
            rows = [...state.syllabusSubjects];
          } else if (tblName === 'college_info') {
            rows = [...state.collegeInfo];
          } else if (tblName === 'semesters') {
            rows = [...state.semesters];
          } else if (tblName === 'students') {
            rows = [...state.students];
          } else if (tblName === 'lab_batch_allocations') {
            rows = state.allocations.map(a => {
              const sub = state.syllabusSubjects.find(sb => sb.subject_code === a.subject_code) || {};
              return { ...a, subject_name: sub.subject_name || a.subject_code };
            });
          } else if (tblName === 'lab_batch_students') {
            rows = state.batchStudents.map(bs => {
              const alloc = state.allocations.find(a => a.id === bs.allocation_id) || {};
              return { ...bs, ...alloc, id: bs.id, batch_number: bs.batch_number };
            });
          } else if (tblName === 'lab_batch_allocation_audit_logs') {
            rows = [...state.auditLogs];
          } else if (tblName === 'archive_operations_log') {
            rows = [...state.archiveLogs];
          }

          if (whereCond) {
            // Special handling for OR condition in assignments route
            if (tblName === 'faculty_subject_assignments' && joinedTables.includes('syllabus_subjects') && !joinedTables.includes('staff_accounts')) {
              const preds = parseDrizzleConditions(whereCond);
              const staffPred = preds.find(p => p.col === 'staff_account_id');
              const branchPreds = preds.filter(p => p.col === 'branch');
              const idPred = preds.find(p => p.col === 'id');
              if (staffPred || branchPreds.length > 0) {
                rows = rows.filter(r => {
                  if (idPred && Number(r.id) !== Number(idPred.val)) return false;
                  const matchStaff = staffPred && Number(r.staff_account_id) === Number(staffPred.val);
                  const matchBranch = branchPreds.some(bp => {
                    if (Array.isArray(bp.val)) return bp.val.includes(r.branch);
                    return r.branch === bp.val;
                  });
                  return matchStaff || matchBranch;
                });
              }
            } else {
              const preds = parseDrizzleConditions(whereCond);
              if (tblName === 'students') {
                rows = rows.filter(r => r.student_status === 'ACTIVE');
              } else if (preds.length > 0) {
                rows = rows.filter(r => matchesPredicates(r, preds));
              }
            }
          }

          if (tblName === 'lab_batch_allocations' && _orderBy) {
            rows.sort((a, b) => (b.version || 0) - (a.version || 0));
          } else if (tblName === 'lab_batch_allocation_audit_logs' && _orderBy) {
            rows.sort((a, b) => (b.id || 0) - (a.id || 0));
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
              return {
                ...a,
                ...vals,
                published_at: vals.status === 'PUBLISHED' ? new Date().toISOString() : vals.published_at ?? a.published_at,
              };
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

import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';
import { getAuthUser } from '@/lib/api-utils';
import { GET as assignmentsGET } from '@/app/api/staff/faculty/assignments/route';
import { GET as availableSubjectsGET } from '@/app/api/staff/hod/available-subjects/route';
import { GET as labBatchesGET, POST as labBatchesPOST, PUT as labBatchesPUT } from '@/app/api/staff/hod/lab-batches/route';
import { POST as previewPOST } from '@/app/api/staff/hod/lab-batches/preview/route';

const LUCKY_USER = {
  id: 210001,
  name: 'Faculty Co-Teacher B',
  role: 'faculty',
  branch: 'CSD', // Legacy unordered LIMIT 1 affiliation bug trigger
  branches: ['CSD', 'CSE', 'IT'],
  is_hod: true,
  hod_department_code: 'IT',
  hod_branches: ['IT'],
  is_first_year_coordinator: false,
  is_principal: false,
};

const PLAIN_PE4109CS_USER = {
  ...LUCKY_USER,
  is_hod: false,
  hod_department_code: null,
  hod_branches: [],
  branch: 'CSE',
  branches: ['CSE'],
};

const SUNE_CSE_HOD = {
  id: 90001,
  name: 'Faculty Owner A',
  role: 'faculty',
  branch: 'CSE',
  branches: ['CSE'],
  is_hod: true,
  hod_department_code: 'CSE',
  hod_branches: ['CSE'],
  is_first_year_coordinator: false,
  is_principal: false,
};

const COORDINATOR_USER = {
  id: 80001,
  name: 'FirstYearCoord',
  role: 'faculty',
  branch: 'CSE',
  is_hod: false,
  is_first_year_coordinator: true,
  is_principal: false,
};

const PRINCIPAL_USER = {
  id: 1,
  name: 'Principal',
  role: 'principal',
  is_hod: false,
  is_principal: true,
  is_designated_supervisor: true,
};

const ADMIN_USER = {
  id: 99,
  name: 'SuperAdmin',
  role: 'admin',
  is_hod: false,
};

describe('Lucky (210001) Pre-Reassignment Fixture Workflow (Groups A–F)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
  });

  describe('Group A — Assigned Faculty (Dual-Role IT-HOD + CSE-Faculty & Plain Faculty)', () => {
    it('excludes unrelated CSD HOD-branch contamination when resolving Lucky assignments and CSE subjects', async () => {
      getAuthUser.mockResolvedValue(LUCKY_USER);

      const assignRes = await assignmentsGET(new Request('http://localhost/api/staff/faculty/assignments'));
      expect(assignRes.status).toBe(200);
      const assignBody = await assignRes.json();
      const codes = assignBody.data.map(a => `${a.branch}:${a.subject_code}`);
      expect(codes).toContain('CSE:PE4109CS');
      expect(codes).not.toContain('CSD:PCS-702DSL');

      const availLuckyCseRes = await availableSubjectsGET(new Request('http://localhost/api/staff/hod/available-subjects?branch=CSE&semester=7'));
      expect(availLuckyCseRes.status).toBe(403);

      const availLuckyItRes = await availableSubjectsGET(new Request('http://localhost/api/staff/hod/available-subjects?branch=IT&semester=7'));
      expect(availLuckyItRes.status).toBe(200);
      const availLuckyItBody = await availLuckyItRes.json();
      expect(availLuckyItBody.data.map(s => s.subject_code)).toEqual(['PE4109IT']);

      getAuthUser.mockResolvedValue(SUNE_CSE_HOD);
      const availSuneCseRes = await availableSubjectsGET(new Request('http://localhost/api/staff/hod/available-subjects?branch=CSE&semester=7'));
      expect(availSuneCseRes.status).toBe(200);
      const availSuneCseBody = await availSuneCseRes.json();
      expect(availSuneCseBody.data.map(s => s.subject_code)).toEqual(['PE4109CS', 'PW4108CS']);
    });

    it('grants assigned faculty (both dual-role Lucky and plain faculty) write/manage mode on PE4109CS and completes Preview -> Draft -> Edit -> Publish -> Read-Only Lock', async () => {
      for (const actor of [LUCKY_USER, PLAIN_PE4109CS_USER]) {
        resetState();
        getAuthUser.mockResolvedValue(actor);

        // 1. GET permission check
        const getRes = await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
        expect(getRes.status).toBe(200);
        const getBody = await getRes.json();
        expect(getBody.meta.can_manage_allocation).toBe(true);
        expect(getBody.meta.is_read_only_oversight).toBe(false);
        expect(getBody.meta.mode).toBe('ASSIGNED_FACULTY');
        expect(getBody.meta.assigned_faculty?.name).toBe('Faculty Co-Teacher B');

        // 2. Preview Regular + Lateral ranges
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
        expect(prevBody.data.batch_1_student_ids).toEqual([1, 2, 4, 30]);
        expect(prevBody.data.batch_2_student_ids).toEqual([31, 35, 63, 64, 66]);

        // 3. Save DRAFT (must remain DRAFT)
        const draftRes = await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            academic_year: '2026-27',
            branch: 'CSE',
            semester: 7,
            subject_code: 'PE4109CS',
            batch_1_name: 'CSE-7 Batch A',
            batch_2_name: 'CSE-7 Batch B',
            batch_1_student_ids: prevBody.data.batch_1_student_ids,
            batch_2_student_ids: prevBody.data.batch_2_student_ids,
            auto_publish: false,
          }),
        }));
        expect(draftRes.status).toBe(200);
        const draftBody = await draftRes.json();
        expect(draftBody.data.status).toBe('DRAFT');

        // 4. Edit DRAFT before publishing (e.g. move student 31 to Batch 1)
        const editDraftRes = await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            academic_year: '2026-27',
            branch: 'CSE',
            semester: 7,
            subject_code: 'PE4109CS',
            batch_1_name: 'CSE-7 Batch A',
            batch_2_name: 'CSE-7 Batch B',
            batch_1_student_ids: [1, 2, 4, 30, 31],
            batch_2_student_ids: [35, 63, 64, 66],
            auto_publish: false,
          }),
        }));
        expect(editDraftRes.status).toBe(200);

        // 5. Publish DRAFT via PUT
        const pubRes = await labBatchesPUT(new Request('http://localhost/api/staff/hod/lab-batches', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            allocation_id: draftBody.data.id,
            action: 'PUBLISH',
            change_reason: 'Initial Semester 7 split',
          }),
        }));
        expect(pubRes.status).toBe(200);
        const pubBody = await pubRes.json();
        expect(pubBody.data.status).toBe('PUBLISHED');

        // 6. Active-period immutability check after publish
        const lockedRes = await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            academic_year: '2026-27',
            branch: 'CSE',
            semester: 7,
            subject_code: 'PE4109CS',
            batch_1_student_ids: [1, 2, 4, 30],
            batch_2_student_ids: [31, 35, 63, 64, 66],
            auto_publish: false,
          }),
        }));
        expect(lockedRes.status).toBe(409);
        const lockedBody = await lockedRes.json();
        expect(lockedBody.code).toBe('ALLOCATION_LOCKED_FOR_PERIOD');
      }
    });
  });

  describe('Group B — Administrative Oversight Mode (HOD, Coordinator, Principal, Admin)', () => {
    it('allows HOD, Coordinator, Principal, and Admin read-only GET inspection, and blocks all preview-mutation/save/publish actions with 403', async () => {
      await LabBatchAllocationService.saveAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 7,
        subjectCode: 'PE4109CS',
        batch1StudentIds: [1, 2],
        batch2StudentIds: [31, 35],
        staffId: 210001,
        autoPublish: false,
      });
      await LabBatchAllocationService.saveAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 1,
        subjectCode: 'ESC103L',
        batch1StudentIds: [1, 2],
        batch2StudentIds: [31, 35],
        staffId: 30001,
        autoPublish: false,
      });

      const observers = [
        { user: SUNE_CSE_HOD, sem: 7, sub: 'PE4109CS', allocId: 1 },
        { user: COORDINATOR_USER, sem: 1, sub: 'ESC103L', allocId: 2 },
        { user: PRINCIPAL_USER, sem: 7, sub: 'PE4109CS', allocId: 1 },
        { user: ADMIN_USER, sem: 7, sub: 'PE4109CS', allocId: 1 },
      ];

      for (const { user, sem, sub, allocId } of observers) {
        getAuthUser.mockResolvedValue(user);

        // Read inspection succeeds with read-only oversight flags
        const getRes = await labBatchesGET(new Request(`http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=${sem}&subject_code=${sub}`));
        expect(getRes.status).toBe(200);
        const getBody = await getRes.json();
        expect(getBody.meta.can_manage_allocation).toBe(false);
        expect(getBody.meta.is_read_only_oversight).toBe(true);
        expect(getBody.meta.mode).toBe('ADMINISTRATIVE_OVERSIGHT');
        expect(getBody.data.history.versions.length).toBeGreaterThanOrEqual(1);

        // Preview range request blocked (403)
        const prevRes = await previewPOST(new Request('http://localhost/api/staff/hod/lab-batches/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            academic_year: '2026-27',
            branch: 'CSE',
            semester: sem,
            subject_code: sub,
            batch_1_range: 'R1-R30',
            batch_2_range: 'R31-R63',
          }),
        }));
        expect(prevRes.status).toBe(403);

        // Save Draft blocked (403)
        const saveRes = await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            academic_year: '2026-27',
            branch: 'CSE',
            semester: sem,
            subject_code: sub,
            batch_1_student_ids: [1],
            batch_2_student_ids: [31],
            auto_publish: false,
          }),
        }));
        expect(saveRes.status).toBe(403);

        // Publish blocked (403)
        const pubRes = await labBatchesPUT(new Request('http://localhost/api/staff/hod/lab-batches', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            allocation_id: allocId,
            action: 'PUBLISH',
          }),
        }));
        expect(pubRes.status).toBe(403);
      }
    });
  });

  describe('Group C — Unauthorized Faculty & Impersonation Guard', () => {
    it('rejects another-subject faculty, another-branch faculty, another-semester faculty, unassigned faculty, and payload staff_id spoofing', async () => {
      const unauthorizedUsers = [
        { id: 30001, name: 'PW4108CS Fac', role: 'faculty', branch: 'CSE', is_hod: false },
        { id: 40001, name: 'CSD PE4109CS Fac', role: 'faculty', branch: 'CSD', is_hod: false },
        { id: 40002, name: 'Sem5 PE4109CS Fac', role: 'faculty', branch: 'CSE', is_hod: false },
        { id: 99999, name: 'Unassigned Fac', role: 'faculty', branch: 'CSE', is_hod: false },
      ];

      for (const badUser of unauthorizedUsers) {
        getAuthUser.mockResolvedValue(badUser);

        const getRes = await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
        expect(getRes.status).toBe(403);

        const prevRes = await previewPOST(new Request('http://localhost/api/staff/hod/lab-batches/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            academic_year: '2026-27',
            branch: 'CSE',
            semester: 7,
            subject_code: 'PE4109CS',
            staff_id: 210001,
            created_by_staff_id: 210001,
            batch_1_range: 'R1-R30',
            batch_2_range: 'R31-R63',
          }),
        }));
        expect(prevRes.status).toBe(403);

        const postRes = await labBatchesPOST(new Request('http://localhost/api/staff/hod/lab-batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            academic_year: '2026-27',
            branch: 'CSE',
            semester: 7,
            subject_code: 'PE4109CS',
            staff_id: 210001,
            created_by_staff_id: 210001,
            batch_1_student_ids: [1, 2],
            batch_2_student_ids: [31, 35],
            auto_publish: true,
          }),
        }));
        expect(postRes.status).toBe(403);
      }
    });
  });

  describe('Group D — Range Parser, Collisions, Warnings & Exact Roster Persistence', () => {
    it('supports R-prefix, L-prefix, non-contiguous exact rolls, deduplication, unresolved warnings, and rejects invalid ranges, overlaps, and R/L serial collisions', async () => {
      // 1. Non-contiguous R + L + exact roll + duplicate + unresolved warning
      const ok = await LabBatchAllocationService.previewBatchAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 7,
        batch1Range: 'R1-R30, R1, 23567T0904',
        batch2Range: 'R31-R35, L64-L66, 23567T0999',
      });
      expect(ok.batch_1_student_ids).toEqual([1, 2, 4, 30]);
      expect(ok.batch_2_student_ids).toEqual([31, 35, 64, 66]);
      expect(ok.unallocated_students.map(s => s.id)).toEqual([63]);
      expect(ok.unresolved_tokens).toEqual(['23567T0999']);
      expect(ok.duplicate_tokens.length).toBeGreaterThanOrEqual(1);
      expect(ok.warnings.length).toBe(2);

      // 2. Invalid range syntax
      await expect(
        LabBatchAllocationService.previewBatchAllocation({
          academicYear: '2026-27',
          branch: 'CSE',
          semester: 7,
          batch1Range: 'R30-R1',
          batch2Range: 'R31-R63',
        })
      ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_RANGE' });

      // 3. Student overlap between Batch 1 & Batch 2
      await expect(
        LabBatchAllocationService.previewBatchAllocation({
          academicYear: '2026-27',
          branch: 'CSE',
          semester: 7,
          batch1Range: 'R1-R35',
          batch2Range: 'R30-R63',
        })
      ).rejects.toMatchObject({ statusCode: 400, code: 'BATCH_OVERLAP' });

      // 4. Unprefixed Regular / Lateral serial collision
      state.students.push({
        id: 201,
        roll_no: '245670901L',
        name: 'Lat Serial 01 Collision',
        student_status: 'ACTIVE',
        academic_offset_years: 1,
      });
      await expect(
        LabBatchAllocationService.previewBatchAllocation({
          academicYear: '2026-27',
          branch: 'CSE',
          semester: 7,
          batch1Range: '1-30',
          batch2Range: 'R31-R63',
        })
      ).rejects.toMatchObject({ statusCode: 400, code: 'AMBIGUOUS_ROLL_RANGE' });

      // 5. Prefixed R1-R30 and L1 disambiguate cleanly on the exact same colliding cohort
      const disambiguated = await LabBatchAllocationService.previewBatchAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 7,
        batch1Range: 'R1-R30',
        batch2Range: 'L1',
      });
      expect(disambiguated.batch_1_student_ids).not.toContain(201);
      expect(disambiguated.batch_2_student_ids).toEqual([201]);

      // 6. Persisted allocation exact membership check
      const saved = await LabBatchAllocationService.saveAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 7,
        subjectCode: 'PE4109CS',
        batch1StudentIds: disambiguated.batch_1_student_ids,
        batch2StudentIds: disambiguated.batch_2_student_ids,
        staffId: 210001,
        autoPublish: false,
      });
      const fetched = await LabBatchAllocationService.getAllocation({ allocationId: saved.id });
      expect(fetched.batch_1_students.map(s => s.id)).toEqual(disambiguated.batch_1_student_ids);
      expect(fetched.batch_2_students.map(s => s.id)).toEqual(disambiguated.batch_2_student_ids);
    });
  });

  describe('Group E — Draft Preservation, Idempotent Publish & Post-Semester New Period', () => {
    it('enforces draft status preservation, idempotent publish, active-period 409 lock, and next-semester fresh allocation without mutating history', async () => {
      const draft = await LabBatchAllocationService.saveAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 7,
        subjectCode: 'PE4109CS',
        batch1StudentIds: [1, 2, 4, 30],
        batch2StudentIds: [31, 35, 63, 64, 66],
        staffId: 210001,
        autoPublish: false,
      });
      expect(draft.status).toBe('DRAFT');

      const pub1 = await LabBatchAllocationService.publishAllocation({ allocationId: draft.id, staffId: 210001 });
      expect(pub1.alreadyPublished).toBe(false);
      expect(pub1.data.status).toBe('PUBLISHED');

      const pub2 = await LabBatchAllocationService.publishAllocation({ allocationId: draft.id, staffId: 210001 });
      expect(pub2.alreadyPublished).toBe(true);
      expect(pub2.data.status).toBe('PUBLISHED');

      // Semester 7 maps to academic_term 1 -> still active on 2026-10-15 (end_date 2027-02-10)
      state.assignments.push({
        id: 420020,
        staff_account_id: 210001,
        subject_code: 'PE4109CS',
        subject_name: 'Python Lab',
        subject_type: 'lab',
        branch: 'CSE',
        course_semester: 8,
        academic_term: 2,
        academic_year: '2026-27',
        is_active: true,
      });

      await expect(
        LabBatchAllocationService.saveAllocation({
          academicYear: '2026-27',
          branch: 'CSE',
          semester: 8,
          subjectCode: 'PE4109CS',
          batch1StudentIds: [31, 35],
          batch2StudentIds: [1, 2],
          staffId: 210001,
          autoPublish: true,
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'PRIOR_SEMESTER_STILL_ACTIVE' });

      // Advance clock past Semester 1 end_date ('2027-02-10') -> Semester 8 allowed
      state.nowDate = '2027-02-15';
      const sem8 = await LabBatchAllocationService.saveAllocation({
        academicYear: '2026-27',
        branch: 'CSE',
        semester: 8,
        subjectCode: 'PE4109CS',
        batch1StudentIds: [31, 35, 63],
        batch2StudentIds: [1, 2, 4, 30, 64, 66],
        staffId: 210001,
        autoPublish: true,
      });
      expect(sem8.status).toBe('PUBLISHED');

      // Prior Semester 7 allocation & memberships remain untouched
      const sem7After = await LabBatchAllocationService.getAllocation({ allocationId: draft.id });
      expect(sem7After.batch_1_students.map(s => s.id)).toEqual([1, 2, 4, 30]);
      expect(sem7After.batch_2_students.map(s => s.id)).toEqual([31, 35, 63, 64, 66]);
    });
  });

  describe('Group F — Cohort Preload, Active Flag Guard & Normalization', () => {
    it('returns non-zero cohort overview before first draft save and rejects inactive faculty assignments', async () => {
      getAuthUser.mockResolvedValue(LUCKY_USER);
      const preDraftRes = await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
      expect(preDraftRes.status).toBe(200);
      const preDraftBody = await preDraftRes.json();
      expect(preDraftBody.meta.can_manage_allocation).toBe(true);
      expect(preDraftBody.meta.mode).toBe('ASSIGNED_FACULTY');
      expect(preDraftBody.data.allocation).toBeNull();
      expect(preDraftBody.data.counts.total).toBe(9);
      expect(preDraftBody.data.unallocated_students.length).toBe(9);

      // Inactive assignment must NOT grant write ownership
      state.assignments[0].is_active = false;
      const inactiveRes = await labBatchesGET(new Request('http://localhost/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS'));
      expect(inactiveRes.status).toBe(403);
    });
  });
});
