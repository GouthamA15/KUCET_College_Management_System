import { wrapHandler, apiError } from '@/lib/api-utils';
import { getBranchFromRoll } from '@/lib/rollNumber';
import { calculateYearAndSemesterAsync } from '@/lib/academic-utils';
import { FacultyService } from '@/services/FacultyService';
import { db } from '@/db';
import { branchTimetable, timetableInstances, syllabusSubjects, staffAccounts, students } from '@/db/schema';
import { eq, and, sql, or } from 'drizzle-orm';

function parsePositiveSafeInt(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export const GET = wrapHandler({
  auth: 'student',
  handler: async (req, { user }) => {
    const rollNo = typeof user?.roll_no === 'string' ? user.roll_no.trim().toUpperCase() : '';
    const academicSession = await calculateYearAndSemesterAsync(rollNo, user.academic_offset_years || 0);
    const { semester } = academicSession;
    const branch = getBranchFromRoll(rollNo);
    const systemYear = await FacultyService.getCurrentAcademicYear();

    if (!rollNo || !semester || !branch) {
      return apiError('Unable to resolve academic session or branch from roll number', 400);
    }

    const hasStudentIdClaim = user.student_id !== undefined && user.student_id !== null;
    const hasIdClaim = user.id !== undefined && user.id !== null;

    let studentId = null;

    if (hasStudentIdClaim && hasIdClaim) {
      const sid = parsePositiveSafeInt(user.student_id);
      const uid = parsePositiveSafeInt(user.id);
      // Reject malformed or conflicting identity claims immediately (no fallback)
      if (!sid || !uid || sid !== uid) {
        return apiError('Invalid or inconsistent student identity claim', 401);
      }
      studentId = sid;
    } else if (hasStudentIdClaim || hasIdClaim) {
      const rawClaim = hasStudentIdClaim ? user.student_id : user.id;
      studentId = parsePositiveSafeInt(rawClaim);
      if (!studentId) {
        return apiError('Malformed student identity claim', 401);
      }
    } else {
      // Legacy roll-number-only token fallback: require an unambiguous unique match
      let matchedRows = [];
      if (db?.query?.students?.findMany) {
        matchedRows = await db.query.students.findMany({
          where: eq(students.roll_no, rollNo),
          columns: { id: true, roll_no: true },
          limit: 2,
        });
      } else if (db?.query?.students?.findFirst) {
        const single = await db.query.students.findFirst({
          where: eq(students.roll_no, rollNo),
          columns: { id: true, roll_no: true },
        });
        if (single) matchedRows = [single];
      }

      if (!Array.isArray(matchedRows) || matchedRows.length !== 1) {
        return apiError('Unable to uniquely resolve authenticated student identity', 401);
      }

      const matched = matchedRows[0];
      if (matched.roll_no && String(matched.roll_no).trim().toUpperCase() !== rollNo) {
        return apiError('Student identity mismatch', 403);
      }
      studentId = parsePositiveSafeInt(matched.id);
    }

    if (!studentId) {
      return apiError('Unable to resolve authenticated student identity', 401);
    }

    const timetable = await db.select({
      day_of_week: branchTimetable.day_of_week,
      period_number: branchTimetable.period_number,
      batch_number: branchTimetable.batch_number,
      subject_code: branchTimetable.subject_code,
      room_no: branchTimetable.room_no,
      display_name: sql`CASE
        WHEN ${branchTimetable.batch_number} = 1 THEN CONCAT(COALESCE(${syllabusSubjects.subject_name}, ${branchTimetable.subject_code}), ' (Batch 1)')
        WHEN ${branchTimetable.batch_number} = 2 THEN CONCAT(COALESCE(${syllabusSubjects.subject_name}, ${branchTimetable.subject_code}), ' (Batch 2)')
        ELSE COALESCE(${syllabusSubjects.subject_name}, ${branchTimetable.subject_code})
      END`,
      faculty_name: staffAccounts.name
    })
    .from(branchTimetable)
    .innerJoin(timetableInstances, eq(branchTimetable.timetable_instance_id, timetableInstances.id))
    .leftJoin(syllabusSubjects, eq(branchTimetable.subject_code, syllabusSubjects.subject_code))
    .leftJoin(staffAccounts, eq(branchTimetable.faculty_id, staffAccounts.id))
    .where(and(
      eq(timetableInstances.branch, branch),
      eq(timetableInstances.semester, semester),
      eq(timetableInstances.academic_year, systemYear),
      eq(timetableInstances.status, 'PUBLISHED'),
      or(
        eq(branchTimetable.batch_number, 0),
        sql`EXISTS (
          SELECT 1 FROM lab_batch_students lbs
          JOIN lab_batch_allocations lba ON lbs.allocation_id = lba.id
          WHERE lbs.student_id = ${studentId}
            AND lbs.batch_number = ${branchTimetable.batch_number}
            AND lba.academic_year = ${systemYear}
            AND lba.branch = ${branch}
            AND lba.semester = ${semester}
            AND lba.subject_code = ${branchTimetable.subject_code}
            AND lba.status = 'PUBLISHED'
        )`,
        sql`NOT EXISTS (
          SELECT 1 FROM lab_batch_allocations lba_check
          WHERE lba_check.academic_year = ${systemYear}
            AND lba_check.branch = ${branch}
            AND lba_check.semester = ${semester}
            AND lba_check.subject_code = ${branchTimetable.subject_code}
            AND lba_check.status = 'PUBLISHED'
        )`
      )
    ));

    return { data: timetable, meta: { branch, semester, systemYear, rollNo } };
  }
});
