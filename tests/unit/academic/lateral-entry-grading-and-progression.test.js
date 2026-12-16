import { describe, it, expect } from 'vitest';
import {
  assertVerifiedRegulation,
  evaluateCourseAttempt,
  calculateSGPA,
  calculateCGPA,
  evaluatePromotionEligibility,
} from '@/lib/grading-engine';

const VERIFIED_SYNTHETIC_REGULATION = {
  id: 1,
  regulation_code: 'SYNTH-KU-TEST',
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
    { grade: 'B+', min_percent: 60, grade_points: 7, is_pass: true },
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
    '2_to_3': { min_credit_percent: 50, max_backlogs: 4 },
    '3_to_4': { min_credit_percent: 60, max_backlogs: 3 },
  },
};

describe('Deterministic Grading, SGPA/CGPA & Promotion Engine', () => {
  it('blocks calculations when regulation is not verified by owner/admin', () => {
    expect(() =>
      assertVerifiedRegulation({ ...VERIFIED_SYNTHETIC_REGULATION, is_verified: false })
    ).toThrow(/not been verified/i);
  });

  it('evaluates course attempt pass/fail/absent with decimal-safe precision', () => {
    const passRes = evaluateCourseAttempt({
      cieMarks: 26,
      seeMarks: 56,
      maxCie: 30,
      maxSee: 70,
      credits: 3,
      regulation: VERIFIED_SYNTHETIC_REGULATION,
    });
    expect(passRes.totalMarks).toBe(82);
    expect(passRes.letterGrade).toBe('A+');
    expect(passRes.gradePoints).toBe(9);
    expect(passRes.resultStatus).toBe('PASS');
    expect(passRes.earnedCredits).toBe(3);

    // High CIE (28) + low SEE (20/70 = 28.57% < 35%) => FAIL
    const failSeeRes = evaluateCourseAttempt({
      cieMarks: 28,
      seeMarks: 20,
      maxCie: 30,
      maxSee: 70,
      credits: 4,
      regulation: VERIFIED_SYNTHETIC_REGULATION,
    });
    expect(failSeeRes.resultStatus).toBe('FAIL');
    expect(failSeeRes.letterGrade).toBe('F');
    expect(failSeeRes.earnedCredits).toBe(0);

    const absentRes = evaluateCourseAttempt({
      cieMarks: 20,
      seeMarks: 0,
      isAbsent: true,
      credits: 3,
      regulation: VERIFIED_SYNTHETIC_REGULATION,
    });
    expect(absentRes.resultStatus).toBe('ABSENT');
    expect(absentRes.letterGrade).toBe('AB');
    expect(absentRes.gradePoints).toBe(0);
  });

  it('calculates SGPA deterministically and excludes mandatory non-credit courses', () => {
    // (3*9 + 4*8 + 1.5*10 + 3*0) / (3 + 4 + 1.5 + 3) = (27 + 32 + 15 + 0) / 11.5 = 74 / 11.5 = 6.4347... -> 6.43
    const attempts = [
      { credits: 3, grade_points: 9, result_status: 'PASS', is_mandatory_non_credit: false },
      { credits: 4, grade_points: 8, result_status: 'PASS', is_mandatory_non_credit: false },
      { credits: 1.5, grade_points: 10, result_status: 'PASS', is_mandatory_non_credit: false },
      { credits: 3, grade_points: 0, result_status: 'FAIL', is_mandatory_non_credit: false },
      { credits: 2, grade_points: 10, result_status: 'PASS', is_mandatory_non_credit: true }, // excluded MC
    ];
    const res = calculateSGPA(attempts, VERIFIED_SYNTHETIC_REGULATION);
    expect(res.registeredCredits).toBe(11.5);
    expect(res.earnedCredits).toBe(8.5);
    expect(res.sgpa).toBe(6.43);
    expect(res.passedCount).toBe(3);
    expect(res.failedCount).toBe(1);
  });

  it('computes lateral-entry CGPA excluding Sem 1-2 and resolving cleared supplementary backlogs', () => {
    const attempts = [
      // Hypothetical stray Sem 1 record must be ignored for LATERAL
      { subject_code: 'BSC101', subject_semester: 1, attempt_number: 1, attempt_type: 'REGULAR', credits: 4, grade_points: 5, result_status: 'PASS' },
      // Sem 3: 1 pass (4*8=32), 1 fail (3*0=0)
      { subject_code: 'PCS301', subject_semester: 3, attempt_number: 1, attempt_type: 'REGULAR', credits: 4, grade_points: 8, result_status: 'PASS' },
      { subject_code: 'PCS302', subject_semester: 3, attempt_number: 1, attempt_type: 'REGULAR', credits: 3, grade_points: 0, result_status: 'FAIL' },
      // Supplementary attempt clears PCS302 with Grade B (6)
      { subject_code: 'PCS302', subject_semester: 3, attempt_number: 2, attempt_type: 'BACKLOG', credits: 3, grade_points: 6, result_status: 'PASS' },
    ];

    // Expected CGPA = (4*8 + 3*6) / (4 + 3) = 50 / 7 = 7.1428 -> 7.14
    const cgpaRes = calculateCGPA(attempts, VERIFIED_SYNTHETIC_REGULATION, { entryType: 'LATERAL' });
    expect(cgpaRes.totalRegisteredCredits).toBe(7);
    expect(cgpaRes.totalEarnedCredits).toBe(7);
    expect(cgpaRes.cgpa).toBe(7.14);
    expect(cgpaRes.pendingBacklogs).toBe(0);
    expect(cgpaRes.clearedBacklogs).toBe(1);
  });

  it('evaluates promotion eligibility rules and enforces lateral Sem >= 3 guard', () => {
    expect(
      evaluatePromotionEligibility({
        entryType: 'LATERAL',
        sourceYear: 1,
        sourceSemester: 1,
        targetYear: 1,
        targetSemester: 2,
        cumulativeRegisteredCredits: 20,
        cumulativeEarnedCredits: 20,
        attendancePercent: 90,
        regulation: VERIFIED_SYNTHETIC_REGULATION,
      }).decision
    ).toBe('NOT_ELIGIBLE');

    expect(
      evaluatePromotionEligibility({
        entryType: 'LATERAL',
        sourceYear: 2,
        sourceSemester: 4,
        targetYear: 3,
        targetSemester: 5,
        cumulativeRegisteredCredits: 44,
        cumulativeEarnedCredits: 30, // 68.18% >= 50%
        attendancePercent: 82,
        pendingBacklogs: 2,
        yearsElapsed: 1,
        regulation: VERIFIED_SYNTHETIC_REGULATION,
      }).decision
    ).toBe('ELIGIBLE');

    expect(
      evaluatePromotionEligibility({
        entryType: 'LATERAL',
        sourceYear: 2,
        sourceSemester: 4,
        targetYear: 3,
        targetSemester: 5,
        cumulativeRegisteredCredits: 44,
        cumulativeEarnedCredits: 18, // 40.91% < 50%
        attendancePercent: 85,
        pendingBacklogs: 5,
        yearsElapsed: 1,
        regulation: VERIFIED_SYNTHETIC_REGULATION,
      }).decision
    ).toBe('NOT_ELIGIBLE');

    expect(
      evaluatePromotionEligibility({
        entryType: 'LATERAL',
        sourceYear: 2,
        sourceSemester: 3,
        targetYear: 2,
        targetSemester: 4,
        cumulativeRegisteredCredits: 22,
        cumulativeEarnedCredits: 22,
        attendancePercent: 60, // < 65%
        regulation: VERIFIED_SYNTHETIC_REGULATION,
      }).decision
    ).toBe('DETAINED');
  });
});
