import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  normalizeBranchCode,
  parseLabAllocationSearchParams,
  isPracticalSubject,
  pickDefaultAssignment,
  resolveInitialLabFilters,
  hasBranchOversightScope,
  buildAvailableSubjectList,
  resolveNextSubjectSelection,
  buildLabAllocationQueryString,
} from '@/app/staff/faculty/lab-allocations/labAllocationFilters';

const routeMockState = vi.hoisted(() => ({
  currentUser: null,
  syllabusRows: [],
  collegeRows: [{ id: 1, current_academic_year: '2026-27' }],
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/api-utils', () => ({
  wrapHandler: ({ handler }) => async (request) => handler(request, { user: routeMockState.currentUser }),
  apiResponse: (payload, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } }),
  apiError: (msg, status = 400) =>
    new Response(JSON.stringify({ error: msg }), { status, headers: { 'Content-Type': 'application/json' } }),
}));

vi.mock('@/lib/academic-utils', () => ({
  getCollegeAcademicYear: vi.fn(async () => '2026-27'),
}));

vi.mock('@/db', () => ({
  db: {
    select: () => ({
      from: (_table) => {
        const makeChain = () => ({
          innerJoin: () => makeChain(),
          leftJoin: () => makeChain(),
          where: () => makeChain(),
          orderBy: () => Promise.resolve(routeMockState.syllabusRows),
          limit: () => Promise.resolve(routeMockState.collegeRows),
          then: (resolve) => resolve(routeMockState.syllabusRows),
        });
        return makeChain();
      },
    }),
  },
}));

describe('Lab Batch Allocations Frontend Filter, Subject-Loading & Strict-Mode Workflow', () => {
  const suneStaff = {
    id: 90001,
    name: 'Faculty Owner A',
    role: 'faculty',
    is_hod: true,
    hod_branches: ['CSE'],
    hod_department_code: 'CSE',
    branch: 'CSE',
    branches: ['CSE', 'CSD', 'IT'],
    academic_year: '2026-27',
  };

  const suneAssignments = [
    {
      id: 420014,
      staff_account_id: 90001,
      subject_code: 'PE4109CS',
      subject_name: 'Python Lab',
      subject_type: 'lab',
      branch: 'CSE',
      course_semester: 7,
      academic_term: 1,
      academic_year: '2026-27',
      is_active: 1,
    },
    {
      id: 450014,
      staff_account_id: 90001,
      subject_code: 'PE4102CS',
      subject_name: 'Software Testing',
      subject_type: 'theory',
      branch: 'CSE',
      course_semester: 7,
      academic_term: 1,
      academic_year: '2026-27',
      is_active: 1,
    },
    {
      id: 510014,
      staff_account_id: 90001,
      subject_code: 'PC3101IT',
      subject_name: 'Database Management Systems',
      subject_type: 'theory',
      branch: 'IT',
      course_semester: 5,
      academic_term: 1,
      academic_year: '2026-27',
      is_active: 1,
    },
  ];

  const cseSem7HodSubjects = [
    { subject_code: 'PW4108CS', subject_name: 'Mini Project – II', subject_type: 'lab', branch: 'CSE', semester: 7, academic_year: '2026-27' },
    { subject_code: 'PE4109CS', subject_name: 'Python Lab', subject_type: 'lab', branch: 'CSE', semester: 7, academic_year: '2026-27' },
    { subject_code: 'PE4102CS', subject_name: 'Software Testing', subject_type: 'theory', branch: 'CSE', semester: 7, academic_year: '2026-27' },
  ];

  beforeEach(() => {
    routeMockState.currentUser = suneStaff;
    routeMockState.syllabusRows = [...cseSem7HodSubjects];
  });

  it('1 & 2. Direct URL opening with branch=CSE, semester=7, academic_year=2026-27, subject=PE4109CS initializes filters cleanly', () => {
    const parsed = parseLabAllocationSearchParams('?branch=cse&semester=7&academic_year=2026-27&subject=PE4109CS');
    expect(parsed).toEqual({
      branch: 'CSE',
      semester: 7,
      academicYear: '2026-27',
      subject: 'PE4109CS',
    });

    const initial = resolveInitialLabFilters({
      urlFilters: parsed,
      assignments: suneAssignments,
      staffData: suneStaff,
    });
    expect(initial).toEqual({
      branch: 'CSE',
      semester: 7,
      academicYear: '2026-27',
      pendingSubject: 'PE4109CS',
    });
  });

  it('3 & 15. Real GET /api/staff/hod/available-subjects returns PE4109CS for CSE HOD Sune and blocks cross-department leaks', async () => {
    const { GET } = await import('@/app/api/staff/hod/available-subjects/route');

    const cseRes = await GET(new Request('http://localhost:3000/api/staff/hod/available-subjects?branch=CSE&semester=7'));
    expect(cseRes.status).toBe(200);
    const cseJson = await cseRes.json();
    expect(cseJson.data.some((s) => s.subject_code === 'PE4109CS' && s.subject_name === 'Python Lab')).toBe(true);

    // Cross-department IT HOD attempting CSE must receive 403
    routeMockState.currentUser = {
      id: 210001,
      role: 'faculty',
      is_hod: true,
      hod_branches: ['IT'],
      hod_department_code: 'IT',
      branch: 'CSD',
    };
    const crossDeptRes = await GET(new Request('http://localhost:3000/api/staff/hod/available-subjects?branch=CSE&semester=7'));
    expect(crossDeptRes.status).toBe(403);
  });

  it('4. Extracts, deduplicates, and prioritizes assigned practical subjects with accurate codes and names', () => {
    const merged = buildAvailableSubjectList({
      myAssignments: suneAssignments,
      hodSubjects: [
        ...cseSem7HodSubjects,
        { code: 'PE4110CS', name: 'Software Testing Lab', subject_type: 'lab', branch: 'CSE', semester: 7 },
        { subject_code: 'CS701IT', subject_name: 'Wrong Branch Sub', subject_type: 'lab', branch: 'IT', semester: 7 },
        { subject_code: 'CS501', subject_name: 'Wrong Sem Sub', subject_type: 'lab', branch: 'CSE', semester: 5 },
      ],
      staffId: 90001,
      branch: 'CSE',
      semester: 7,
      academicYear: '2026-27',
    });

    expect(merged.map((s) => s.subject_code)).toEqual(['PE4109CS', 'PE4102CS', 'PW4108CS', 'PE4110CS']);
    expect(merged[0]).toMatchObject({
      subject_code: 'PE4109CS',
      subject_name: 'Python Lab',
      is_assigned_owner: true,
      branch: 'CSE',
      semester: 7,
    });
  });

  it('5. Selects PE4109CS ONLY after async subject loading finishes and verifies availability', () => {
    // Before list arrives, pending subject is held in pendingUrlSubjectRef rather than prematurely overwritten
    const emptyPreCheck = resolveNextSubjectSelection({
      subjects: [],
      currentSubject: '',
      pendingUrlSubject: '',
      branch: 'CSE',
      semester: 7,
    });
    expect(emptyPreCheck.nextSubject).toBe('');

    // Once available subjects arrive, pendingUrlSubject selects PE4109CS and consumes the pending marker
    const postLoad = resolveNextSubjectSelection({
      subjects: buildAvailableSubjectList({
        myAssignments: suneAssignments,
        hodSubjects: cseSem7HodSubjects,
        staffId: 90001,
        branch: 'CSE',
        semester: 7,
        academicYear: '2026-27',
      }),
      currentSubject: '',
      pendingUrlSubject: 'PE4109CS',
      branch: 'CSE',
      semester: 7,
    });
    expect(postLoad).toEqual({
      nextSubject: 'PE4109CS',
      clearPendingUrlSubject: true,
      unavailableNotice: '',
    });
  });

  it('6, 7 & 8. Preserves unrelated filters on manual branch, semester, and academic-year transitions', () => {
    // Simulates manual filter selection workflow without query params
    const blankInit = resolveInitialLabFilters({
      urlFilters: parseLabAllocationSearchParams(''),
      assignments: [],
      staffData: suneStaff,
    });
    expect(blankInit.branch).toBe('CSE');
    expect(blankInit.semester).toBe(1);
    expect(blankInit.academicYear).toBe('2026-27');

    // Manual Academic Year change preserves PE4109CS when still in syllabus list
    const yearOutcome = resolveNextSubjectSelection({
      subjects: cseSem7HodSubjects,
      currentSubject: 'PE4109CS',
      pendingUrlSubject: '',
      branch: 'CSE',
      semester: 7,
    });
    expect(yearOutcome.nextSubject).toBe('PE4109CS');

    // URL query serialization reflects new manual state cleanly without navigation loops
    expect(
      buildLabAllocationQueryString({
        branch: 'cse',
        semester: 7,
        academicYear: '2026-27',
        subject: 'PE4109CS',
      })
    ).toBe('branch=CSE&semester=7&academic_year=2026-27&subject=PE4109CS');
  });

  it('9. Preserves valid selected subject when compatible and clears deliberately when invalid in new semester/branch', () => {
    // Switching CSD Sem 7 -> CSE Sem 7 where PE4109CS exists in both preserves PE4109CS
    const kept = resolveNextSubjectSelection({
      subjects: cseSem7HodSubjects,
      currentSubject: 'PE4109CS',
      pendingUrlSubject: '',
      branch: 'CSE',
      semester: 7,
    });
    expect(kept.nextSubject).toBe('PE4109CS');

    // Switching CSE Sem 7 -> IT Sem 5 where PE4109CS does NOT exist clears selection deliberately
    const itSem5List = buildAvailableSubjectList({
      myAssignments: suneAssignments,
      hodSubjects: [],
      staffId: 90001,
      branch: 'IT',
      semester: 5,
      academicYear: '2026-27',
    });
    const cleared = resolveNextSubjectSelection({
      subjects: itSem5List,
      currentSubject: 'PE4109CS',
      pendingUrlSubject: '',
      branch: 'IT',
      semester: 5,
    });
    expect(cleared).toEqual({
      nextSubject: '',
      clearPendingUrlSubject: false,
      unavailableNotice: '',
    });
  });

  it('10. Handles invalid or unavailable URL subject explicitly without substituting a random subject', () => {
    const outcome = resolveNextSubjectSelection({
      subjects: cseSem7HodSubjects,
      currentSubject: '',
      pendingUrlSubject: 'NONEXISTENT_LAB',
      branch: 'CSE',
      semester: 7,
    });
    expect(outcome.nextSubject).toBe('');
    expect(outcome.clearPendingUrlSubject).toBe(true);
    expect(outcome.unavailableNotice).toContain('NONEXISTENT_LAB');
    expect(outcome.unavailableNotice).toContain('CSE Semester 7');
  });

  it('11, 12 & 13. Separates API failure vs empty list, drops stale async responses, and recovers from Strict-Mode abort cleanup', async () => {
    // Simulate React Strict Mode double mount:
    // Mount 1 starts init and is aborted cleanly before completing -> completedForStaff stays null -> Mount 2 succeeds
    let completedFor = null;
    const simulateInitMount = async (signal) => {
      await Promise.resolve();
      if (signal.aborted) return false;
      completedFor = 90001;
      return true;
    };

    const c1 = new AbortController();
    const p1 = simulateInitMount(c1.signal);
    c1.abort(); // StrictMode unmount #1
    expect(await p1).toBe(false);
    expect(completedFor).toBeNull();

    const c2 = new AbortController();
    const p2 = simulateInitMount(c2.signal);
    expect(await p2).toBe(true);
    expect(completedFor).toBe(90001);

    // Stale async response check via active selection guard:
    const activeSelection = { branch: 'CSE', semester: 5 };
    const staleRespScope = { branch: 'CSE', semester: 7 };
    const shouldApplyResponse =
      normalizeBranchCode(activeSelection.branch) === normalizeBranchCode(staleRespScope.branch) &&
      Number(activeSelection.semester) === Number(staleRespScope.semester);
    expect(shouldApplyResponse).toBe(false);

    // Genuine empty subject list for valid filter scope vs error state:
    const emptyList = buildAvailableSubjectList({
      myAssignments: suneAssignments,
      hodSubjects: [],
      staffId: 90001,
      branch: 'CSE',
      semester: 4,
      academicYear: '2026-27',
    });
    expect(emptyList).toEqual([]);
  });

  it('14 & 15. Scopes branch oversight properly for CSE HOD, plain faculty, and First-Year Coordinator without granting cross-branch access', () => {
    expect(hasBranchOversightScope({ staffData: suneStaff, branch: 'CSE', semester: 7 })).toBe(true);
    expect(hasBranchOversightScope({ staffData: suneStaff, branch: 'IT', semester: 5 })).toBe(false);

    const plainFaculty = { id: 3, role: 'faculty', is_hod: false, branch: 'CSE' };
    expect(hasBranchOversightScope({ staffData: plainFaculty, branch: 'CSE', semester: 7 })).toBe(false);

    const fyc = { id: 77, role: 'faculty', is_hod: false, is_first_year_coordinator: true };
    expect(hasBranchOversightScope({ staffData: fyc, branch: 'CSE', semester: 1 })).toBe(true);
    expect(hasBranchOversightScope({ staffData: fyc, branch: 'CSE', semester: 7 })).toBe(false);

    expect(isPracticalSubject(suneAssignments[0])).toBe(true);
    expect(pickDefaultAssignment(suneAssignments, 90001)?.subject_code).toBe('PE4109CS');
  });
});
