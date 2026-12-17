import { 
  facultySubjectAssignments, 
  students as studentsTable, 
  studentMarks,
  facultySubstitutions,
  studentImages,
  collegeInfo as _collegeInfoTable
} from '@/db/schema';
import { db } from '@/db';
import { eq, and, asc, sql, or, like } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';
import { branchCodes } from '@/lib/rollNumber';
import { buildBranchRollCondition, buildStudyYearCondition } from '@/lib/cohort-sql';
import { LabBatchAllocationService } from '@/services/academic/LabBatchAllocationService';
import logger from '@/lib/logger';
import { getAssetUrl } from '@/lib/assets';

export async function GET(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) return apiError('Unauthorized', 401);

    const { searchParams } = new URL(request.url);
    const assignment_id = searchParams.get('assignment_id') ? parseInt(searchParams.get('assignment_id')) : null;
    const batchRaw = searchParams.get('batch');
    const batch = batchRaw !== null && batchRaw !== '' ? parseInt(batchRaw, 10) : null;

    if (!assignment_id) return apiError('Assignment ID is required', 400);
    if (batch !== null && (isNaN(batch) || batch < 0 || batch > 2)) {
      return apiError('Invalid batch parameter. Allowed values are 0 (Whole Class), 1 (Batch 1), or 2 (Batch 2).', 400);
    }

    // 1. Verify assignment existence
    const assignments = await db.select({
      id: facultySubjectAssignments.id,
      subject_code: facultySubjectAssignments.subject_code,
      branch: facultySubjectAssignments.branch,
      course_semester: facultySubjectAssignments.course_semester,
      academic_year: facultySubjectAssignments.academic_year,
      faculty_id: facultySubjectAssignments.staff_account_id
    })
    .from(facultySubjectAssignments)
    .where(eq(facultySubjectAssignments.id, assignment_id))
    .limit(1);

    if (assignments.length === 0) return apiError('Assignment not found', 404);

    const assignment = assignments[0];
    const { subject_code, branch, course_semester, academic_year } = assignment;

    // 2. Authorization logic (Primary Faculty, HOD, or Substitute)
    let isAuthorized = false;

    if (assignment.faculty_id === user.id) {
      isAuthorized = true;
    } else if (user.is_hod && user.branch === assignment.branch) {
      isAuthorized = true;
    } else {
      // Check for active substitution (any date for the list view is fine)
      const substitution = await db.select()
        .from(facultySubstitutions)
        .where(and(
          eq(facultySubstitutions.original_assignment_id, assignment_id),
          eq(facultySubstitutions.substitute_faculty_id, user.id)
        ))
        .limit(1);
      
      if (substitution.length > 0) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return apiError('You are not authorized to view students for this assignment', 403);
    }

    // 3. Shared Data Logic: Canonical ID
    const canonicalRows = await db.select({ id: facultySubjectAssignments.id })
      .from(facultySubjectAssignments)
      .where(and(
        eq(facultySubjectAssignments.subject_code, subject_code),
        eq(facultySubjectAssignments.branch, branch),
        eq(facultySubjectAssignments.course_semester, course_semester),
        eq(facultySubjectAssignments.academic_year, academic_year)
      ))
      .orderBy(asc(facultySubjectAssignments.created_at))
      .limit(1);
    
    const targetAssignmentId = canonicalRows[0]?.id || assignment_id;

    // 4. Calculate expected entry years for the cohort
    const startYear = parseInt(academic_year.split('-')[0]);
    const studyingYear = Math.ceil(course_semester / 2);

    const branchCode = Object.keys(branchCodes).find(key => branchCodes[key] === branch);
    if (!branchCode) return apiError('Invalid branch in assignment', 400);

    // 4b. When batch 1 or 2 is requested, resolve authoritative PUBLISHED allocation metadata
    let batchMeta = { batch_configured: true, allocation_id: null, batch_number: batch || 0 };
    if (batch === 1 || batch === 2) {
      const pubAlloc = await LabBatchAllocationService.getPublishedAllocationRecord({
        academicYear: academic_year,
        branch,
        semester: course_semester,
        subjectCode: subject_code
      });

      if (!pubAlloc) {
        return apiResponse({
          data: [],
          sessions: [],
          meta: {
            batch_configured: false,
            allocation_id: null,
            batch_number: batch,
            message: `No published Batch ${batch} allocation exists for ${subject_code} (${branch} Sem ${course_semester}, ${academic_year}).`
          }
        });
      }

      batchMeta = {
        batch_configured: true,
        allocation_id: pubAlloc.id,
        batch_number: batch,
        batch_1_name: pubAlloc.batch_1_name,
        batch_2_name: pubAlloc.batch_2_name
      };
    }

    /**
     * Cohort Logic with Detentions:
     * A student is in studyingYear if: (EffectiveYear - EntryYear + 1) - Offset = studyingYear
     * EntryYear = EffectiveYear + 1 - Offset - studyingYear
     * 
     * Since we only care about students in the current branch, we can filter by branch and the calculated studying year.
     */
    
    const students = await db.select({
      id: studentsTable.id,
      roll_no: studentsTable.roll_no,
      name: studentsTable.name,
      academic_offset_years: studentsTable.academic_offset_years,
      has_pfp: studentImages.pfp,
      mid1_marks: studentMarks.mid1_marks,
      mid2_marks: studentMarks.mid2_marks,
      assignment_marks: studentMarks.assignment_marks
    })
    .from(studentsTable)
    .leftJoin(studentImages, eq(studentsTable.id, studentImages.student_id))
    .leftJoin(studentMarks, and(
      eq(studentsTable.id, studentMarks.student_id),
      eq(studentMarks.assignment_id, targetAssignmentId)
    ))
    .where(and(
      eq(studentsTable.student_status, 'ACTIVE'),
      buildBranchRollCondition(studentsTable, branchCode),
      buildStudyYearCondition(studentsTable, startYear, studyingYear),
      batch && (batch === 1 || batch === 2)
        ? sql`EXISTS (
            SELECT 1 FROM lab_batch_students lbs
            JOIN lab_batch_allocations lba ON lbs.allocation_id = lba.id
            WHERE lbs.student_id = ${studentsTable.id}
              AND lbs.batch_number = ${batch}
              AND lba.academic_year = ${academic_year}
              AND lba.branch = ${branch}
              AND lba.semester = ${course_semester}
              AND lba.subject_code = ${subject_code}
              AND lba.status = 'PUBLISHED'
          )`
        : sql`1=1`
    ))
    .orderBy(asc(studentsTable.roll_no));

    const formattedStudents = students.map(s => ({
      ...s,
      pfp: s.has_pfp ? getAssetUrl(s.has_pfp) : null
    }));

    return apiResponse({ data: formattedStudents, sessions: [], meta: batchMeta });
  } catch (error) {
    logger.error('Students Fetch Error:', error);
    return apiError('Internal Server Error', 500);
  }
}
