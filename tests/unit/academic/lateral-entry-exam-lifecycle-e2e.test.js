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
}));

let insertSeq = 100;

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
      systemConfigs: { findFirst: vi.fn().mockResolvedValue(null) },
    },
    select: (...args) => mockDbSelect(...args),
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
    calculateYearAndSemesterAsync: vi.fn().mockResolvedValue({
      yearOfStudy: 2,
      semester: 3,
      academicYear: '2025-26',
      status: 'ACTIVE',
    }),
  };
});

import EnrollmentAndCurriculumService from '@/services/academic/EnrollmentAndCurriculumService';
import ExaminationService from '@/services/academic/ExaminationService';
import ResultsAndProgressionService from '@/services/academic/ResultsAndProgressionService';
import { StudentService } from '@/services/identity/StudentService';
import { AdmissionFinalizationService } from '@/services/AdmissionFinalizationService';

const VERIFIED_REG = {
  id: 1,
  regulation_code: 'SYNTH-KU-2025',
  is_verified: true,
  is_active: true,
  min_attendance_percent: '75.00',
  condonation_min_percent: '65.00',
  max_duration_regular_years: 8,
  max_duration_lateral_years: 6,
  require_fee_clearance: false,
  grade_scale: [
    { grade: 'O', min_percent: 90, grade_points: 10, is_pass: true },
    { grade: 'A', min_percent: 70, grade_points: 8, is_pass: true },
    { grade: 'C', min_percent: 40, grade_points: 5, is_pass: true },
    { grade: 'F', min_percent: 0, grade_points: 0, is_pass: false },
  ],
  pass_rules: {
    min_see_percent: 35,
    min_total_percent: 40,
    include_failed_in_sgpa_denominator: true,
    cgpa_uses_cleared_only: false,
    cgpa_attempt_policy: 'BEST',
    exclude_mandatory_non_credit: true,
  },
  promotion_rules: {
    '2_to_3': { min_credit_percent: 50, max_backlogs: 4 },
  },
};

function mockSelectChain(result) {
  const chain = {
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(result),
    then: (resolve) => resolve(result),
  };
  return chain;
}

describe('Synthetic Lateral-Entry Lifecycle & Cohort Integration Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    AdmissionFinalizationService.invalidateCache();
    mockTransaction.mockImplementation(async (cb, dbObj) => cb(dbObj));
    mockUpdateSetWhere.mockResolvedValue([{ affectedRows: 1 }]);
  });

  it('StudentService.getStudentsByYearAndBranch selects correct cohort across 2025-26 and 1999-00', async () => {
    const capturedPatterns = [];
    mockDbSelect.mockImplementation(() => ({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockImplementation((cond) => {
          capturedPatterns.push(cond);
          return Promise.resolve([]);
        }),
      }),
    }));

    await StudentService.getStudentsByYearAndBranch('2025-26', '09');
    await StudentService.getStudentsByYearAndBranch('1999-00', 'CSE');
    expect(capturedPatterns.length).toBe(2);
  });

  it('AdmissionFinalizationService isolates TG ECET and TG EAPCET draft statuses', async () => {
    mockDbSelect
      .mockReturnValueOnce(mockSelectChain([])) // system_configs
      .mockReturnValueOnce(mockSelectChain([{ status: 'FINALIZED' }])) // TG ECET finalized
      .mockReturnValueOnce(mockSelectChain([])) // system_configs
      .mockReturnValueOnce(mockSelectChain([{ status: 'DRAFT' }])); // TG EAPCET pending

    const ecetStatus = await AdmissionFinalizationService.getBranchFinalizationStatus({
      branch: 'CSE',
      admissionYear: 2025,
      entranceExam: 'TG ECET',
    });
    const eapcetStatus = await AdmissionFinalizationService.getBranchFinalizationStatus({
      branch: 'CSE',
      admissionYear: 2025,
      entranceExam: 'TG EAPCET',
    });

    expect(ecetStatus.status).toBe('FINALIZED');
    expect(eapcetStatus.status).toBe('NOT_STARTED');
  });

  it('places Lateral Student B (255670901L) at Year 2 Sem 3 and rejects Sem 1-2 enrollment', async () => {
    mockEnrollmentFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 101,
        student_id: 9001,
        academic_year: '2025-26',
        semester: 3,
        year_of_study: 2,
        branch: 'CSE',
        entry_type: 'LATERAL',
        enrollment_status: 'ACTIVE',
        is_lateral_entry_point: true,
      });

    const lateralEnrollment = await EnrollmentAndCurriculumService.ensureInitialEnrollment({
      studentId: 9001,
      rollNo: '255670901L',
      academicYear: '2025-26',
      regulationId: 1,
    });

    expect(lateralEnrollment.semester).toBe(3);
    expect(lateralEnrollment.year_of_study).toBe(2);
    expect(lateralEnrollment.entry_type).toBe('LATERAL');
    expect(lateralEnrollment.is_lateral_entry_point).toBe(true);

    mockStudentFindFirst.mockResolvedValueOnce({ id: 9001, roll_no: '255670901L' });
    await expect(
      EnrollmentAndCurriculumService.upsertSemesterEnrollment({
        studentId: 9001,
        academicYear: '2025-26',
        semester: 1,
        regulationId: 1,
      })
    ).rejects.toThrow(/cannot be enrolled in Semester 1 or 2/i);
  });

  it('denies hall ticket for unapproved or attendance-ineligible student and issues for eligible lateral student', async () => {
    mockExamRegFindFirst.mockResolvedValueOnce({
      id: 50,
      exam_session_id: 10,
      student_id: 9001,
      status: 'SUBMITTED',
      attendance_eligible: true,
    });
    await expect(
      ExaminationService.issueHallTicket({ registrationId: 50 })
    ).rejects.toThrow(/must be APPROVED or LOCKED/i);

    mockExamRegFindFirst.mockResolvedValueOnce({
      id: 51,
      exam_session_id: 10,
      student_id: 9002,
      status: 'APPROVED',
      attendance_eligible: false,
    });
    mockExamSessionFindFirst.mockResolvedValueOnce({ id: 10, regulation_id: 1 });
    mockRegulationFindFirst.mockResolvedValueOnce(VERIFIED_REG);
    mockStudentFindFirst.mockResolvedValueOnce({
      id: 9002,
      roll_no: '255673002L',
      student_status: 'ACTIVE',
      academic_status: 'ACTIVE',
    });
    await expect(
      ExaminationService.issueHallTicket({ registrationId: 51 })
    ).rejects.toThrow(/minimum attendance eligibility/i);

    // Eligible Lateral Student B
    mockExamRegFindFirst.mockResolvedValueOnce({
      id: 52,
      exam_session_id: 10,
      student_id: 9001,
      branch: 'CSE',
      semester: 3,
      status: 'APPROVED',
      attendance_eligible: true,
      fee_clearance_status: 'NOT_REQUIRED',
    });
    mockExamSessionFindFirst.mockResolvedValueOnce({
      id: 10,
      academic_year: '2025-26',
      semester: 3,
      regulation_id: 1,
    });
    mockRegulationFindFirst.mockResolvedValueOnce(VERIFIED_REG);
    mockStudentFindFirst.mockResolvedValueOnce({
      id: 9001,
      roll_no: '255670901L',
      name: 'Synthetic Lateral Student',
      student_status: 'ACTIVE',
      academic_status: 'ACTIVE',
    });
    mockHallTicketFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 77,
        hall_ticket_number: 'HT-2025-S3-255670901L-ABCDEF',
        status: 'ISSUED',
        student_id: 9001,
      });
    mockDbSelect.mockReturnValueOnce(
      mockSelectChain([{ subject_code: 'PCS301', subject_semester: 3, attempt_type: 'REGULAR' }])
    );

    const ht = await ExaminationService.issueHallTicket({ registrationId: 52 });
    expect(ht.status).toBe('ISSUED');
    expect(ht.hall_ticket_number).toContain('255670901L');
  });

  it('enforces idempotency on repeated semester promotion decisions', async () => {
    mockRegulationFindFirst.mockResolvedValueOnce(VERIFIED_REG);
    mockStudentFindFirst.mockResolvedValueOnce({ id: 9001, roll_no: '255670901L' });
    mockPromoFindFirst.mockResolvedValueOnce({
      id: 88,
      student_id: 9001,
      decision: 'ELIGIBLE',
      source_semester: 3,
      target_semester: 4,
      applied_to_enrollment_id: 102,
    });

    const res = await ResultsAndProgressionService.evaluateAndApplyPromotion({
      studentId: 9001,
      sourceAcademicYear: '2025-26',
      sourceSemester: 3,
      targetAcademicYear: '2025-26',
      targetSemester: 4,
      regulationId: 1,
      applyPromotion: true,
    });

    expect(res.idempotentHit).toBe(true);
    expect(res.decisionRecord.id).toBe(88);
    expect(mockInsertValues).not.toHaveBeenCalled();
  });
});
