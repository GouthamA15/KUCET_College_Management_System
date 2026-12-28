import { db } from '@/db';
import {
  students,
  studentSemesterEnrollments,
  studentSemesterResults,
  studentCourseAttempts,
  promotionDecisions,
} from '@/db/schema';
import { eq, and, inArray, asc } from 'drizzle-orm';
import { wrapHandler, apiError } from '@/lib/api-utils';
import { validateRollNo } from '@/lib/rollNumber';
import { buildBranchRollCondition } from '@/lib/cohort-sql';
import { branchCodes } from '@/lib/rollNumber';

export const GET = wrapHandler({
  auth: ['staff', 'admin'],
  handler: async (req, { user }) => {
    if (user.role !== 'admin' && !user.is_hod && !user.is_principal) {
      return apiError('Forbidden: HOD or Admin access required', 403);
    }

    const { searchParams } = new URL(req.url);
    const requestedBranch = String(searchParams.get('branch') || user.branch || '').trim().toUpperCase();
    const entryTypeFilter = String(searchParams.get('entryType') || 'ALL').trim().toUpperCase();

    if (!requestedBranch) {
      return apiError('Branch parameter is required', 400);
    }

    if (user.role !== 'admin' && !user.is_principal && user.branch && requestedBranch !== String(user.branch).toUpperCase()) {
      return apiError('Forbidden: cannot access another department cohort', 403);
    }

    const branchCode = Object.keys(branchCodes).find((k) => branchCodes[k] === requestedBranch);
    if (!branchCode) {
      return apiError(`Invalid branch: ${requestedBranch}`, 400);
    }

    const cohortStudents = await db
      .select({
        id: students.id,
        roll_no: students.roll_no,
        name: students.name,
        student_status: students.student_status,
        academic_status: students.academic_status,
        academic_offset_years: students.academic_offset_years,
      })
      .from(students)
      .where(buildBranchRollCondition(students, branchCode))
      .orderBy(asc(students.roll_no))
      .limit(300);

    const filtered = cohortStudents.filter((s) => {
      const parsed = validateRollNo(s.roll_no);
      if (!parsed.isValid) return false;
      const eType = parsed.admissionType === 'Lateral' ? 'LATERAL' : 'REGULAR';
      if (entryTypeFilter !== 'ALL' && eType !== entryTypeFilter) return false;
      return true;
    });

    const studentIds = filtered.map((s) => s.id);
    let enrollments = [];
    let results = [];
    let backlogs = [];
    let promotions = [];

    if (studentIds.length > 0) {
      [enrollments, results, backlogs, promotions] = await Promise.all([
        db.select().from(studentSemesterEnrollments).where(inArray(studentSemesterEnrollments.student_id, studentIds)),
        db.select().from(studentSemesterResults).where(inArray(studentSemesterResults.student_id, studentIds)),
        db.select().from(studentCourseAttempts).where(and(inArray(studentCourseAttempts.student_id, studentIds), inArray(studentCourseAttempts.result_status, ['FAIL', 'ABSENT']), eq(studentCourseAttempts.is_backlog_cleared, false))),
        db.select().from(promotionDecisions).where(inArray(promotionDecisions.student_id, studentIds)),
      ]);
    }

    const enrichMap = (rows) => {
      const m = new Map();
      for (const r of rows) {
        const list = m.get(r.student_id) || [];
        list.push(r);
        m.set(r.student_id, list);
      }
      return m;
    };

    const enrMap = enrichMap(enrollments);
    const resMap = enrichMap(results);
    const blMap = enrichMap(backlogs);
    const promoMap = enrichMap(promotions);

    return {
      branch: requestedBranch,
      totalCount: filtered.length,
      students: filtered.map((s) => {
        const parsed = validateRollNo(s.roll_no);
        const sResults = resMap.get(s.id) || [];
        const latestRes = sResults.length > 0 ? sResults[sResults.length - 1] : null;
        return {
          ...s,
          entryType: parsed.admissionType === 'Lateral' ? 'LATERAL' : 'REGULAR',
          entryYear: parsed.entryYear,
          enrollments: enrMap.get(s.id) || [],
          latestCgpa: latestRes?.cgpa || null,
          pendingBacklogCount: (blMap.get(s.id) || []).length,
          latestPromotion: (promoMap.get(s.id) || []).slice(-1)[0] || null,
        };
      }),
    };
  },
});
