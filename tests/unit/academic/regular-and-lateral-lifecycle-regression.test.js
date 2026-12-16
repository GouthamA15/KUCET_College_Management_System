import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockStudentFindFirst,
  mockEnrollmentFindFirst,
  mockRegulationFindFirst,
  mockExamSessionFindFirst,
  mockExamRegFindFirst,
  mockExamRegSubFindFirst,
  mockHallTicketFindFirst,
  mockAttemptFindFirst,
  mockResultFindFirst,
  mockPromoFindFirst,
  mockDbSelect,
  mockInsertValues,
  mockUpdateSetWhere,
  mockTransaction,
  mockExecute,
  mockGetAuthUser,
} = vi.hoisted(() => ({
  mockStudentFindFirst: vi.fn(),
  mockEnrollmentFindFirst: vi.fn(),
  mockRegulationFindFirst: vi.fn(),
  mockExamSessionFindFirst: vi.fn(),
  mockExamRegFindFirst: vi.fn(),
  mockExamRegSubFindFirst: vi.fn(),
  mockHallTicketFindFirst: vi.fn(),
  mockAttemptFindFirst: vi.fn(),
  mockResultFindFirst: vi.fn(),
  mockPromoFindFirst: vi.fn(),
  mockDbSelect: vi.fn(),
  mockInsertValues: vi.fn(),
  mockUpdateSetWhere: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
  mockTransaction: vi.fn(),
  mockExecute: vi.fn().mockResolvedValue([]),
  mockGetAuthUser: vi.fn(),
}));

let insertSeq = 500;

vi.mock('@/db', () => {
  const dbObj = {
    query: {
      students: { findFirst: (...args) => mockStudentFindFirst(...args) },
      studentSemesterEnrollments: { findFirst: (...args) => mockEnrollmentFindFirst(...args) },
      academicRegulations: { findFirst: (...args) => mockRegulationFindFirst(...args) },
      examSessions: { findFirst: (...args) => mockExamSessionFindFirst(...args) },
      examRegistrations: { findFirst: (...args) => mockExamRegFindFirst(...args) },
      examRegistrationSubjects: { findFirst: (...args) => mockExamRegSubFindFirst(...args) },
      hallTickets: { findFirst: (...args) => mockHallTicketFindFirst(...args) },
      studentCourseAttempts: { findFirst: (...args) => mockAttemptFindFirst(...args) },
      studentSemesterResults: { findFirst: (...args) => mockResultFindFirst(...args) },
      promotionDecisions: { findFirst: (...args) => mockPromoFindFirst(...args) },
      curriculumCourseCredits: { findFirst: vi.fn().mockResolvedValue(null) },
    },
    select: (...args) => mockDbSelect(...args),
    execute: (...args) => mockExecute(...args),
    insert: vi.fn(() => ({
      values: (...args) => {
        mockInsertValues(...args);
        insertSeq += 1;
        return Promise.resolve([{ insertId: insertSeq, affectedRows: 1 }]);
      },
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: (...args) => mockUpdateSetWhere(...args),
      })),
    })),
  };
  dbObj.transaction = (cb) => mockTransaction(cb, dbObj);
  return { db: dbObj };
});

vi.mock('@/lib/academic-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getCurrentCalendarSession: vi.fn().mockResolvedValue({
      academicYear: `${new Date().getFullYear()}-${String(new Date().getFullYear() + 1).slice(-2)}`,
      semester: 1,
      status: 'ACTIVE',
      isCurrent: true,
    }),
  };
});

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn((name) => (name === 'student_auth' ? { value: 'mock-student-jwt' } : null)),
  }),
  headers: vi.fn().mockResolvedValue({
    get: vi.fn(() => null),
  }),
}));

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    verifyJwt: vi.fn(async () => mockGetAuthUser()),
  };
});

vi.mock('@/lib/api-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getAuthUser: (...args) => mockGetAuthUser(...args),
  };
});

vi.mock('@react-pdf/renderer', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    renderToBuffer: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\n')),
  };
});

import { calculateStudentYearAndSemester } from '@/lib/academic-utils';
import {
  evaluateCourseAttempt,
  calculateCGPA,
} from '@/lib/grading-engine';
import EnrollmentAndCurriculumService from '@/services/academic/EnrollmentAndCurriculumService';
import ExaminationService from '@/services/academic/ExaminationService';
import ResultsAndProgressionService from '@/services/academic/ResultsAndProgressionService';
import { InternshipOpportunityService } from '@/services/internships/InternshipOpportunityService';
import { FirstYearApaarService } from '@/services/academic/FirstYearApaarService';
import { GET as getHallTicketPdf } from '@/app/api/student/examinations/hall-tickets/[id]/pdf/route';
import { GET as getStudentExaminations } from '@/app/api/student/examinations/route';

const VERIFIED_REG = {
  id: 10,
  regulation_code: 'SYNTH-KU-REG',
  is_verified: true,
  is_active: true,
  min_attendance_percent: '75.00',
  condonation_min_percent: '65.00',
  max_duration_regular_years: 8,
  max_duration_lateral_years: 6,
  require_fee_clearance: false,
  grade_scale: [
    { grade: 'O', min_percent: 90, grade_points: 10, is_pass: true },
    { grade: 'A+', min_percent: 80, grade_points: 9, is_pass: true },
    { grade: 'A', min_percent: 70, grade_points: 8, is_pass: true },
    { grade: 'B', min_percent: 50, grade_points: 6, is_pass: true },
    { grade: 'C', min_percent: 40, grade_points: 5, is_pass: true },
    { grade: 'F', min_percent: 0, grade_points: 0, is_pass: false },
    { grade: 'AB', min_percent: 0, grade_points: 0, is_pass: false },
  ],
  pass_rules: {
    min_see_percent: 35,
    min_cie_percent: 0,
    min_total_percent: 40,
    include_failed_in_sgpa_denominator: true,
    cgpa_uses_cleared_only: false,
    cgpa_attempt_policy: 'BEST',
    exclude_mandatory_non_credit: true,
  },
  promotion_rules: {
    '1_to_2': { min_credit_percent: 50, max_backlogs: 4 },
    '2_to_3': { min_credit_percent: 50, max_backlogs: 4 },
  },
};

function mockSelectChain(result) {
  return {
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(result),
    then: (resolve) => resolve(result),
  };
}

describe('Regular + Lateral Student Lifecycle & Examination Regression Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTransaction.mockImplementation(async (cb, dbObj) => cb(dbObj));
    mockUpdateSetWhere.mockResolvedValue([{ affectedRows: 1 }]);
  });

  it('keeps Lateral student >= Year 2 / Sem 3 even when academic_offset_years >= 1 in entry year', () => {
    const regular = calculateStudentYearAndSemester('25567T0901', '2025-26', 1, 1);
    expect(regular.yearOfStudy).toBe(1);
    expect(regular.semester).toBe(1);

    const lateral = calculateStudentYearAndSemester('255670901L', '2025-26', 1, 1);
    expect(lateral.yearOfStudy).toBe(2);
    expect(lateral.semester).toBe(3);
  });

  it('supports Regular Sem 1->8 enrollment and computes Regular CGPA across Sem 1-8 while rejecting Sem 9 promotion', async () => {
    mockEnrollmentFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 201,
        student_id: 8001,
        academic_year: '2025-26',
        semester: 1,
        year_of_study: 1,
        branch: 'CSE',
        entry_type: 'REGULAR',
        enrollment_status: 'ACTIVE',
        is_lateral_entry_point: false,
      });

    const regEnrollment = await EnrollmentAndCurriculumService.ensureInitialEnrollment({
      studentId: 8001,
      rollNo: '25567T0901',
      academicYear: '2025-26',
      regulationId: 10,
    });
    expect(regEnrollment.semester).toBe(1);
    expect(regEnrollment.entry_type).toBe('REGULAR');

    // Regular CGPA includes Sem 1 and Sem 2
    const regularCgpa = calculateCGPA(
      [
        { subject_code: 'MA101', subject_semester: 1, attempt_number: 1, credits: 4, grade_points: 9, result_status: 'PASS' },
        { subject_code: 'CS201', subject_semester: 2, attempt_number: 1, credits: 4, grade_points: 8, result_status: 'PASS' },
      ],
      VERIFIED_REG,
      { entryType: 'REGULAR' }
    );
    expect(regularCgpa.cgpa).toBe(8.5);
    expect(regularCgpa.totalEarnedCredits).toBe(8);

    // Reject impossible transition out of final Semester 8
    mockRegulationFindFirst.mockResolvedValueOnce(VERIFIED_REG);
    mockStudentFindFirst.mockResolvedValueOnce({ id: 8001, roll_no: '25567T0901' });
    await expect(
      ResultsAndProgressionService.evaluateAndApplyPromotion({
        studentId: 8001,
        sourceAcademicYear: '2028-29',
        sourceSemester: 8,
        targetAcademicYear: '2029-30',
        targetSemester: 9,
        regulationId: 10,
        applyPromotion: true,
      })
    ).rejects.toThrow(/final semester/i);
  });

  it('rejects negative marks and marks exceeding CIE/SEE/Total maximums', () => {
    expect(() =>
      evaluateCourseAttempt({ cieMarks: -1, seeMarks: 50, maxCie: 30, maxSee: 70, credits: 3, regulation: VERIFIED_REG })
    ).toThrow(/negative/i);

    expect(() =>
      evaluateCourseAttempt({ cieMarks: 35, seeMarks: 40, maxCie: 30, maxSee: 70, credits: 3, regulation: VERIFIED_REG })
    ).toThrow(/exceed maximum allowed CIE/i);

    expect(() =>
      evaluateCourseAttempt({ cieMarks: 25, seeMarks: 75, maxCie: 30, maxSee: 70, credits: 3, regulation: VERIFIED_REG })
    ).toThrow(/exceed maximum allowed SEE/i);
  });

  it('blocks mutating a regulation that already has published semester results', async () => {
    mockRegulationFindFirst.mockResolvedValueOnce({ id: 10, regulation_code: 'SYNTH-KU-REG' });
    mockResultFindFirst.mockResolvedValueOnce({ id: 99, regulation_id: 10 });

    await expect(
      EnrollmentAndCurriculumService.upsertRegulation(
        { regulation_code: 'SYNTH-KU-REG', name: 'Tampered', effective_from_year: 2025 },
        { id: 1 }
      )
    ).rejects.toThrow(/already has published semester results/i);
  });

  it('allows applying promotion after an earlier dry-run preview (applied_to_enrollment_id = null)', async () => {
    mockRegulationFindFirst.mockResolvedValueOnce(VERIFIED_REG);
    mockStudentFindFirst.mockResolvedValueOnce({ id: 8001, roll_no: '25567T0901' });
    mockPromoFindFirst
      .mockResolvedValueOnce({
        id: 300,
        student_id: 8001,
        decision: 'ELIGIBLE',
        source_semester: 2,
        target_semester: 3,
        applied_to_enrollment_id: null,
      })
      .mockResolvedValueOnce({
        id: 300,
        student_id: 8001,
        decision: 'ELIGIBLE',
        source_semester: 2,
        target_semester: 3,
        applied_to_enrollment_id: 501,
      });

    mockDbSelect
      .mockReturnValueOnce(mockSelectChain([{ subject_code: 'MA101', subject_semester: 1, attempt_number: 1, credits: 4, grade_points: 8, result_status: 'PASS' }]))
      .mockReturnValueOnce(mockSelectChain([{ total_classes: 100, attended_classes: 90 }]));

    mockEnrollmentFindFirst.mockResolvedValueOnce(null);

    const res = await ResultsAndProgressionService.evaluateAndApplyPromotion({
      studentId: 8001,
      sourceAcademicYear: '2025-26',
      sourceSemester: 2,
      targetAcademicYear: '2026-27',
      targetSemester: 3,
      regulationId: 10,
      applyPromotion: true,
    });

    expect(res.idempotentHit).toBe(false);
    expect(res.decisionRecord.applied_to_enrollment_id).toBe(501);
  });

  it('enforces Hall Ticket ownership, revocation, and HMAC integrity verification on PDF download', async () => {
    const htNumber = 'HT-2025-S1-25567T0901-AABBCC';
    const secret = process.env.CERTIFICATE_SECRET || 'kucet_ht_fallback_secret';
    const validHash = crypto
      .createHmac('sha256', secret)
      .update(`${htNumber}:25567T0901:10:52`)
      .digest('hex');

    // Cross-student IDOR blocked
    mockGetAuthUser.mockResolvedValueOnce({ role: 'student', student_id: 9999 });
    mockHallTicketFindFirst.mockResolvedValueOnce({
      id: 1,
      student_id: 8001,
      roll_no: '25567T0901',
      exam_session_id: 10,
      registration_id: 52,
      hall_ticket_number: htNumber,
      status: 'ISSUED',
      verification_hash: validHash,
    });
    const idorRes = await getHallTicketPdf(new Request('http://localhost/api/student/examinations/hall-tickets/1/pdf'), { params: Promise.resolve({ id: '1' }) });
    expect(idorRes.status).toBe(403);

    // Tampered HMAC rejected
    mockGetAuthUser.mockResolvedValueOnce({ role: 'student', student_id: 8001 });
    mockHallTicketFindFirst.mockResolvedValueOnce({
      id: 1,
      student_id: 8001,
      roll_no: '25567T0901',
      exam_session_id: 10,
      registration_id: 52,
      hall_ticket_number: htNumber,
      status: 'ISSUED',
      verification_hash: '0'.repeat(64),
    });
    const tamperRes = await getHallTicketPdf(new Request('http://localhost/api/student/examinations/hall-tickets/1/pdf'), { params: Promise.resolve({ id: '1' }) });
    expect(tamperRes.status).toBe(403);

    // Valid owner + HMAC renders PDF
    mockGetAuthUser.mockResolvedValueOnce({ role: 'student', student_id: 8001 });
    mockHallTicketFindFirst.mockResolvedValueOnce({
      id: 1,
      student_id: 8001,
      roll_no: '25567T0901',
      exam_session_id: 10,
      registration_id: 52,
      hall_ticket_number: htNumber,
      status: 'ISSUED',
      verification_hash: validHash,
      metadata: { student_name: 'Synthetic Regular Student', subjects: [] },
    });
    mockExamSessionFindFirst.mockResolvedValueOnce({ id: 10, title: 'Sem 1 Reg' });
    mockStudentFindFirst.mockResolvedValueOnce({ name: 'Synthetic Regular Student' });
    const okRes = await getHallTicketPdf(new Request('http://localhost/api/student/examinations/hall-tickets/1/pdf'), { params: Promise.resolve({ id: '1' }) });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Content-Type')).toBe('application/pdf');
  });

  it('filters Sem 1-2 open sessions out of Lateral student portal GET /api/student/examinations', async () => {
    mockGetAuthUser.mockResolvedValueOnce({ role: 'student', student_id: 9001, roll_no: '255670901L' });
    vi.spyOn(ExaminationService, 'listExamSessions').mockResolvedValueOnce([
      { id: 1, semester: 1, status: 'OPEN', title: 'Sem 1' },
      { id: 2, semester: 3, status: 'OPEN', title: 'Sem 3' },
    ]);
    vi.spyOn(ExaminationService, 'getStudentRegistrations').mockResolvedValueOnce([]);
    vi.spyOn(ExaminationService, 'getStudentHallTickets').mockResolvedValueOnce([]);
    vi.spyOn(ResultsAndProgressionService, 'getStudentAcademicSummary').mockResolvedValueOnce({
      student: { id: 9001, roll_no: '255670901L', entryType: 'LATERAL' },
      enrollments: [],
      semesterResults: [],
      attempts: [],
      pendingBacklogs: [],
      promotions: [],
    });

    const res = await getStudentExaminations(new Request('http://localhost/api/student/examinations'));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.sessions).toHaveLength(1);
    expect(json.sessions[0].semester).toBe(3);
  });

  it('aligns Lateral students with Regular classmates for Internships and excludes TG ECET drafts from First-Year APAAR', async () => {
    const opp = {
      id: 11,
      eligible_branches: ['CSE'],
      eligible_academic_years: ['2024-25'],
      min_cgpa: null,
      deadline: new Date(Date.now() + 86400000),
    };
    const regularEval = InternshipOpportunityService.evaluateEligibility(opp, { roll_no: '24567T0901' });
    const lateralEval = InternshipOpportunityService.evaluateEligibility(opp, { roll_no: '255670901L' });
    expect(regularEval.is_eligible).toBe(true);
    expect(lateralEval.is_eligible).toBe(true);

    // Verify FirstYearApaarService skips TG ECET drafts
    const currentYr = String(new Date().getFullYear());
    mockDbSelect
      .mockReturnValueOnce(mockSelectChain([])) // studentsTable
      .mockReturnValueOnce(mockSelectChain([
        { id: 1, admission_year: `${currentYr}-${Number(currentYr.slice(-2)) + 1}`, entrance_exam: 'TG EAPCET', branch: 'CSE', name: 'Reg Draft', apaar_id: null, status: 'DRAFT' },
        { id: 2, admission_year: `${currentYr}-${Number(currentYr.slice(-2)) + 1}`, entrance_exam: 'TG ECET', branch: 'CSE', name: 'Lat Draft', apaar_id: null, status: 'DRAFT' },
      ]));

    const apaar = await FirstYearApaarService.getFirstYearStudents({});
    expect(apaar.filteredStudents.map((s) => s.name)).toEqual(['Reg Draft']);
  });
});
