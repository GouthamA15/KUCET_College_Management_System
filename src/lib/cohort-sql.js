import { like, or, sql } from 'drizzle-orm';

/**
 * Shared SQL predicates for cohort branch and study-year classification.
 * Enforces the exact 10-character KUCET roll formats:
 * - Regular: YY567TBBSS
 * - Lateral: YY567BBSSL (no 'T')
 */
export function buildBranchRollCondition(studentsTable, branchCode) {
  return or(
    like(studentsTable.roll_no, `__567T${branchCode}__`),
    like(studentsTable.roll_no, `__567${branchCode}__L`)
  );
}

export function buildStudyYearExpression(studentsTable, startYear) {
  return sql`CASE
    WHEN ${studentsTable.roll_no} LIKE '__567____L' AND ${studentsTable.roll_no} NOT LIKE '%T%' THEN
      (${startYear} - CAST(CONCAT('20', SUBSTRING(${studentsTable.roll_no}, 1, 2)) AS SIGNED) + 2) - COALESCE(${studentsTable.academic_offset_years}, 0)
    WHEN ${studentsTable.roll_no} LIKE '__567T____' THEN
      (${startYear} - CAST(CONCAT('20', SUBSTRING(${studentsTable.roll_no}, 1, 2)) AS SIGNED) + 1) - COALESCE(${studentsTable.academic_offset_years}, 0)
    ELSE 0
  END`;
}

export function buildStudyYearCondition(studentsTable, startYear, studyingYear) {
  return sql`(${buildStudyYearExpression(studentsTable, startYear)}) = ${studyingYear}`;
}
