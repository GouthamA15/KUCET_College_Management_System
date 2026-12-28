import { students as studentsTable, studentPersonalDetails } from '@/db/schema';
import { db } from '@/db';
import { eq, and, asc, like, or, sql } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';
import { branchCodes, validateRollNo } from '@/lib/rollNumber';
import { buildBranchRollCondition, buildStudyYearCondition, buildStudyYearExpression } from '@/lib/cohort-sql';
import logger from '@/lib/logger';
import { getCollegeAcademicYear } from '@/lib/academic-utils';
import { decrypt } from '@/lib/encryption';
import { formatDate } from '@/lib/date';
import { staffAcademicAffiliations, academicDepartments, academicPrograms } from '@/db/schema';

export async function GET(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const program = searchParams.get('program');
    const yearOfStudy = searchParams.get('yearOfStudy') ? parseInt(searchParams.get('yearOfStudy')) : null;
    
    const searchRoll = searchParams.get('roll_no');
    const searchName = searchParams.get('name');
    
    const isSearchMode = !!(searchRoll || searchName);

    if (!isSearchMode && (!program || !yearOfStudy || isNaN(yearOfStudy))) {
      return apiError('Program and yearOfStudy are required for class lookup', 400);
    }

    if (!isSearchMode && (yearOfStudy < 1 || yearOfStudy > 4)) {
      return apiError('Invalid year of study', 400);
    }

    // Server-side Authorization: Determine allowed programs & branch codes
    const affil = await db.select({ 
      dept_code: academicDepartments.department_code, 
      prog_code: academicPrograms.program_code 
    })
    .from(staffAcademicAffiliations)
    .innerJoin(academicDepartments, eq(staffAcademicAffiliations.department_id, academicDepartments.id))
    .leftJoin(academicPrograms, eq(staffAcademicAffiliations.program_id, academicPrograms.id))
    .where(eq(staffAcademicAffiliations.staff_account_id, user.id));
    
    // Base programs and branch codes for the faculty member
    const basePrograms = Array.from(new Set([
      ...affil.map(a => a.prog_code).filter(Boolean),
      ...affil.map(a => a.dept_code).filter(Boolean),
      ...(user.authorized_branches || (user.is_hod && user.branch ? [user.branch] : []))
    ]));
    const baseBranchCodes = Array.from(new Set(
      basePrograms.map(p => {
        if (branchCodes[p]) return p;
        const code = Object.keys(branchCodes).find(key => branchCodes[key] === p);
        return code || null;
      }).filter(Boolean)
    ));

    const isFirstYearCoord = Boolean(user.is_first_year_coordinator);
    const allBranchCodes = Object.keys(branchCodes);
    const allPrograms = Array.from(new Set([...Object.values(branchCodes), ...Object.keys(branchCodes)]));

    let allowedPrograms = [];
    let allowedBranchCodes = [];

    if (user.role === 'admin') {
      allowedBranchCodes = allBranchCodes;
      allowedPrograms = allPrograms;
    } else if (isFirstYearCoord && yearOfStudy === 1) {
      // First Year Coordinator has institutional authority across ALL branches for Year 1 (Category 01)
      allowedBranchCodes = allBranchCodes;
      allowedPrograms = allPrograms;
    } else {
      // Standard faculty / HOD, or coordinator accessing Year 2-4 (restricted to base department)
      allowedBranchCodes = baseBranchCodes;
      allowedPrograms = basePrograms;
    }

    if (!isSearchMode && allowedBranchCodes.length === 0) {
      return apiError('No teaching programs assigned to your profile for this year of study', 403);
    }

    // Determine active academic year
    const activeAY = await getCollegeAcademicYear();
    if (!activeAY) {
      return apiError('Academic calendar not configured', 500);
    }
    const currentStartYear = parseInt(activeAY.split('-')[0], 10);

    let conditions = [eq(studentsTable.student_status, 'ACTIVE')];

    if (isSearchMode) {
      // Search Mode: enforce department / coordinator constraints
      if (user.role === 'admin') {
        // Admin: no branch restriction
      } else if (isFirstYearCoord) {
        // Coordinator can search Year 1 across all branches, plus any year in their base branches
        const year1Condition = sql`(${buildStudyYearExpression(studentsTable, currentStartYear)}) = 1`;

        if (baseBranchCodes.length > 0) {
          const baseBranchConditions = baseBranchCodes.map(bc => buildBranchRollCondition(studentsTable, bc));
          conditions.push(or(
            year1Condition,
            ...baseBranchConditions
          ));
        } else {
          conditions.push(year1Condition);
        }
      } else {
        // Regular faculty: restrict to base branches
        if (baseBranchCodes.length === 0) {
          return apiError('No teaching programs assigned to your profile', 403);
        }
        const branchConditions = baseBranchCodes.map(bc => buildBranchRollCondition(studentsTable, bc));
        conditions.push(or(...branchConditions));
      }

      if (searchRoll) {
        conditions.push(like(studentsTable.roll_no, `%${searchRoll}%`));
      }
      if (searchName) {
        conditions.push(like(studentsTable.name, `%${searchName}%`));
      }
    } else {
      // Lookup Mode: enforce single program
      const branchCode = Object.keys(branchCodes).find(key => branchCodes[key] === program) || (branchCodes[program] ? program : null);
      if (!branchCode) return apiError('Invalid program code', 400);

      if (!allowedBranchCodes.includes(branchCode) && !allowedPrograms.includes(program)) {
        return apiError('You are not authorized to view students for this program', 403);
      }

      conditions.push(buildBranchRollCondition(studentsTable, branchCode));
      conditions.push(buildStudyYearCondition(studentsTable, currentStartYear, yearOfStudy));
    }

    const certificatesOnly = searchParams.get('certificatesOnly') === 'true';
    let certificatesCountSq = sql`0`.mapWith(Number);
    let activeAcademicYear = null;

    if (certificatesOnly) {
      const { getCollegeAcademicYear } = await import('@/lib/academic-utils');
      activeAcademicYear = await getCollegeAcademicYear();
      if (!activeAcademicYear) {
        return apiError('Active academic year not configured', 400);
      }
      const { studentAchievements } = await import('@/db/schema/registry');
      conditions.push(
        sql`EXISTS (
          SELECT 1 FROM ${studentAchievements} 
          WHERE ${studentAchievements.student_id} = ${studentsTable.id}
            AND ${studentAchievements.certificate_file_path} IS NOT NULL
            AND ${studentAchievements.certificate_file_path} != ''
        )`
      );
      certificatesCountSq = sql`(
        SELECT COUNT(id) FROM ${studentAchievements}
        WHERE ${studentAchievements.student_id} = ${studentsTable.id}
          AND ${studentAchievements.certificate_file_path} IS NOT NULL
          AND ${studentAchievements.certificate_file_path} != ''
      )`.mapWith(Number);
    }
    
    const students = await db.select({
      id: studentsTable.id,
      roll_no: studentsTable.roll_no,
      name: studentsTable.name,
      admission_no: studentsTable.admission_no,
      academic_offset_years: studentsTable.academic_offset_years,
      email: studentsTable.email,
      date_of_birth: studentsTable.date_of_birth,
      mobile: studentsTable.mobile,
      father_name: studentPersonalDetails.father_name,
      mother_name: studentPersonalDetails.mother_name,
      certificates_count: certificatesCountSq,
      curr_house_no: studentPersonalDetails.curr_house_no,
      curr_apartment: studentPersonalDetails.curr_apartment,
      curr_street: studentPersonalDetails.curr_street,
      curr_city: studentPersonalDetails.curr_city,
      curr_state: studentPersonalDetails.curr_state,
      curr_pincode: studentPersonalDetails.curr_pincode,
      curr_country: studentPersonalDetails.curr_country,
      perm_house_no: studentPersonalDetails.perm_house_no,
      perm_apartment: studentPersonalDetails.perm_apartment,
      perm_street: studentPersonalDetails.perm_street,
      perm_city: studentPersonalDetails.perm_city,
      perm_state: studentPersonalDetails.perm_state,
      perm_pincode: studentPersonalDetails.perm_pincode,
      perm_country: studentPersonalDetails.perm_country
    })
    .from(studentsTable)
    .leftJoin(studentPersonalDetails, eq(studentsTable.id, studentPersonalDetails.student_id))
    .where(and(...conditions))
    .orderBy(asc(studentsTable.roll_no))
    .limit(isSearchMode ? 50 : 200); // Limit search results

    const formattedStudents = students.map(s => {
      const parsedRoll = validateRollNo(s.roll_no);
      const branchName = parsedRoll.isValid ? parsedRoll.branch : 'Unknown';

      let current_year = 'Unknown';
      let batch_year = 'Unknown';
      if (parsedRoll.isValid) {
        const startYear = parseInt(parsedRoll.entryYear, 10);
        batch_year = startYear.toString();
        const isLateral = parsedRoll.admissionType === 'Lateral';
        const expectedYear = isLateral 
           ? (currentStartYear - startYear + 2) - (s.academic_offset_years || 0)
           : (currentStartYear - startYear + 1) - (s.academic_offset_years || 0);
        current_year = `Year ${Math.max(1, Math.min(4, expectedYear))}`;
      }

      return {
        id: s.id,
        certificates_count: s.certificates_count,
        roll_no: s.roll_no,
        name: s.name,
        admission_no: s.admission_no,
        branch: branchName,
        email: s.email || 'N/A',
        dob: s.date_of_birth ? formatDate(s.date_of_birth, 'N/A') : 'N/A',
        phone: decrypt(s.mobile) || 'N/A',
        father_name: s.father_name || 'N/A',
        mother_name: s.mother_name || 'N/A',
        address: (() => {
          let addrParts = [s.curr_house_no, s.curr_apartment, s.curr_street, s.curr_city, s.curr_state, s.curr_pincode].filter(Boolean);
          if (addrParts.length === 0) {
            addrParts = [s.perm_house_no, s.perm_apartment, s.perm_street, s.perm_city, s.perm_state, s.perm_pincode].filter(Boolean);
          }
          return addrParts.length > 0 ? addrParts.join(', ') : 'N/A';
        })(),
        batch_year,
        current_year
      };
    });

    return apiResponse({ 
      data: formattedStudents,
      meta: { activeAcademicYear: activeAY, isSearchMode }
    });
  } catch (error) {
    logger.error('Class Lookup Fetch Error:', error);
    return apiError('Internal Server Error', 500);
  }
}
