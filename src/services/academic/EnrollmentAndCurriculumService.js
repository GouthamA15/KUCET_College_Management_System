import { db } from '@/db';
import {
  academicRegulations,
  curriculumCourseCredits,
  studentSemesterEnrollments,
  studentSemesterResults,
  students as studentsTable,
  auditLogs,
} from '@/db/schema';
import { eq, and, asc, desc } from 'drizzle-orm';
import { validateRollNo } from '@/lib/rollNumber';

export class EnrollmentAndCurriculumService {
  static async listRegulations() {
    return await db
      .select()
      .from(academicRegulations)
      .orderBy(desc(academicRegulations.effective_from_year), desc(academicRegulations.id));
  }

  static async getRegulationById(regulationId, tx = db) {
    return await tx.query.academicRegulations.findFirst({
      where: eq(academicRegulations.id, Number(regulationId)),
    });
  }

  static async upsertRegulation(data, adminUser = {}) {
    const code = String(data.regulation_code || '').trim().toUpperCase();
    if (!code) {
      const err = new Error('regulation_code is required');
      err.status = 400;
      throw err;
    }

    const existing = await db.query.academicRegulations.findFirst({
      where: eq(academicRegulations.regulation_code, code),
    });

    const payload = {
      regulation_code: code,
      name: String(data.name || code).trim(),
      effective_from_year: Number(data.effective_from_year),
      min_attendance_percent: String(data.min_attendance_percent ?? '75.00'),
      condonation_min_percent: String(data.condonation_min_percent ?? '65.00'),
      max_duration_regular_years: data.max_duration_regular_years ?? null,
      max_duration_lateral_years: data.max_duration_lateral_years ?? null,
      require_fee_clearance: Boolean(data.require_fee_clearance),
      grade_scale: data.grade_scale ?? null,
      pass_rules: data.pass_rules ?? null,
      promotion_rules: data.promotion_rules ?? null,
      source_reference: data.source_reference ? String(data.source_reference).trim() : null,
      // Always reset verification if rule content is edited unless explicitly verified via verifyRegulation()
      is_verified: false,
      is_active: false,
    };

    let regId;
    if (existing) {
      const publishedRef = await db.query.studentSemesterResults?.findFirst?.({
        where: eq(studentSemesterResults.regulation_id, existing.id),
      });
      if (publishedRef) {
        const err = new Error(
          `Regulation "${code}" already has published semester results. Create a new regulation revision code instead of mutating historical rules.`
        );
        err.status = 409;
        err.code = 'REGULATION_LOCKED_BY_RESULTS';
        throw err;
      }
      await db.update(academicRegulations).set(payload).where(eq(academicRegulations.id, existing.id));
      regId = existing.id;
    } else {
      const [res] = await db.insert(academicRegulations).values(payload);
      regId = res?.insertId;
    }

    await db.insert(auditLogs).values({
      user_id: adminUser.id || null,
      user_type: 'admin',
      action: existing ? 'UPDATE_ACADEMIC_REGULATION' : 'CREATE_ACADEMIC_REGULATION',
      target_id: String(regId),
      target_type: 'academic_regulation',
      payload_before: existing || null,
      payload_after: payload,
    });

    return await this.getRegulationById(regId);
  }

  static async verifyAndActivateRegulation({ regulationId, activate = true, adminUser = {} }) {
    const reg = await this.getRegulationById(regulationId);
    if (!reg) {
      const err = new Error('Academic regulation not found');
      err.status = 404;
      throw err;
    }

    if (!Array.isArray(reg.grade_scale) || reg.grade_scale.length === 0 || !reg.pass_rules) {
      const err = new Error('Cannot verify regulation without configured grade_scale and pass_rules.');
      err.status = 400;
      throw err;
    }

    const now = new Date();
    await db
      .update(academicRegulations)
      .set({
        is_verified: true,
        is_active: Boolean(activate),
        verified_by_admin_id: adminUser.id || null,
        verified_at: now,
      })
      .where(eq(academicRegulations.id, reg.id));

    await db.insert(auditLogs).values({
      user_id: adminUser.id || null,
      user_type: 'admin',
      action: 'VERIFY_ACADEMIC_REGULATION',
      target_id: String(reg.id),
      target_type: 'academic_regulation',
      payload_after: { regulation_code: reg.regulation_code, is_verified: true, is_active: Boolean(activate) },
    });

    return await this.getRegulationById(reg.id);
  }

  static async upsertCurriculumCredits({ regulationId, branch, semester, courses = [] }) {
    const regId = Number(regulationId);
    const normBranch = String(branch || '').trim().toUpperCase();
    const sem = Number(semester);
    if (!regId || !normBranch || !Number.isInteger(sem) || sem < 1 || sem > 8) {
      const err = new Error('Valid regulationId, branch, and semester (1-8) are required.');
      err.status = 400;
      throw err;
    }

    await db.transaction(async (tx) => {
      for (const c of courses) {
        const subjectCode = String(c.subject_code || '').trim();
        if (!subjectCode) continue;

        const existing = await tx.query.curriculumCourseCredits.findFirst({
          where: and(
            eq(curriculumCourseCredits.regulation_id, regId),
            eq(curriculumCourseCredits.branch, normBranch),
            eq(curriculumCourseCredits.semester, sem),
            eq(curriculumCourseCredits.subject_code, subjectCode)
          ),
        });

        const rowData = {
          regulation_id: regId,
          branch: normBranch,
          semester: sem,
          subject_code: subjectCode,
          credits: String(Number(c.credits ?? 0).toFixed(2)),
          is_mandatory_non_credit: Boolean(c.is_mandatory_non_credit),
          max_cie_marks: String(Number(c.max_cie_marks ?? 30).toFixed(2)),
          max_see_marks: String(Number(c.max_see_marks ?? 70).toFixed(2)),
          is_lateral_exempted: Boolean(c.is_lateral_exempted) || sem <= 2,
        };

        if (existing) {
          await tx
            .update(curriculumCourseCredits)
            .set(rowData)
            .where(eq(curriculumCourseCredits.id, existing.id));
        } else {
          await tx.insert(curriculumCourseCredits).values(rowData);
        }
      }
    });

    return await db
      .select()
      .from(curriculumCourseCredits)
      .where(
        and(
          eq(curriculumCourseCredits.regulation_id, regId),
          eq(curriculumCourseCredits.branch, normBranch),
          eq(curriculumCourseCredits.semester, sem)
        )
      )
      .orderBy(asc(curriculumCourseCredits.subject_code));
  }

  /**
   * Ensures a student's initial persisted academic enrollment exists.
   * Lateral-entry students (YY567BBSSL) MUST enter at Year 2 / Semester 3.
   */
  static async ensureInitialEnrollment({
    studentId,
    rollNo,
    academicYear,
    regulationId = null,
    staffUser = {},
    tx = db,
  }) {
    const parsed = validateRollNo(rollNo);
    if (!parsed.isValid) {
      const err = new Error(`Invalid student roll number: ${rollNo}`);
      err.status = 400;
      throw err;
    }

    const isLateral = parsed.admissionType === 'Lateral';
    const entryType = isLateral ? 'LATERAL' : 'REGULAR';
    const initialYear = isLateral ? 2 : 1;
    const initialSemester = isLateral ? 3 : 1;

    const existing = await tx.query.studentSemesterEnrollments.findFirst({
      where: and(
        eq(studentSemesterEnrollments.student_id, Number(studentId)),
        eq(studentSemesterEnrollments.academic_year, String(academicYear)),
        eq(studentSemesterEnrollments.semester, initialSemester)
      ),
    });

    if (existing) {
      return existing;
    }

    const [insertRes] = await tx.insert(studentSemesterEnrollments).values({
      student_id: Number(studentId),
      academic_year: String(academicYear),
      semester: initialSemester,
      year_of_study: initialYear,
      branch: parsed.branch,
      regulation_id: regulationId ? Number(regulationId) : null,
      entry_type: entryType,
      enrollment_status: 'ACTIVE',
      is_lateral_entry_point: isLateral,
      created_by_staff_id: staffUser.id || staffUser.staffId || null,
    });

    return await tx.query.studentSemesterEnrollments.findFirst({
      where: eq(studentSemesterEnrollments.id, insertRes?.insertId),
    });
  }

  /**
   * Creates or updates a student's semester enrollment record with strict lateral-entry guards.
   */
  static async upsertSemesterEnrollment({
    studentId,
    academicYear,
    semester,
    regulationId = null,
    enrollmentStatus = 'ACTIVE',
    staffUser = {},
  }) {
    const student = await db.query.students.findFirst({
      where: eq(studentsTable.id, Number(studentId)),
      columns: { id: true, roll_no: true },
    });

    if (!student) {
      const err = new Error('Student not found');
      err.status = 404;
      throw err;
    }

    const parsed = validateRollNo(student.roll_no);
    if (!parsed.isValid) {
      const err = new Error('Student has invalid roll number format');
      err.status = 400;
      throw err;
    }

    const sem = Number(semester);
    if (!Number.isInteger(sem) || sem < 1 || sem > 8) {
      const err = new Error('Semester must be between 1 and 8');
      err.status = 400;
      throw err;
    }

    const isLateral = parsed.admissionType === 'Lateral';
    if (isLateral && sem < 3) {
      const err = new Error('Lateral-entry students cannot be enrolled in Semester 1 or 2.');
      err.status = 400;
      err.code = 'LATERAL_INVALID_SEMESTER';
      throw err;
    }

    const yearOfStudy = Math.ceil(sem / 2);
    const entryType = isLateral ? 'LATERAL' : 'REGULAR';

    const existing = await db.query.studentSemesterEnrollments.findFirst({
      where: and(
        eq(studentSemesterEnrollments.student_id, student.id),
        eq(studentSemesterEnrollments.academic_year, String(academicYear)),
        eq(studentSemesterEnrollments.semester, sem)
      ),
    });

    if (existing) {
      await db
        .update(studentSemesterEnrollments)
        .set({
          year_of_study: yearOfStudy,
          regulation_id: regulationId ? Number(regulationId) : existing.regulation_id,
          enrollment_status: enrollmentStatus,
        })
        .where(eq(studentSemesterEnrollments.id, existing.id));
      return await db.query.studentSemesterEnrollments.findFirst({
        where: eq(studentSemesterEnrollments.id, existing.id),
      });
    }

    const [res] = await db.insert(studentSemesterEnrollments).values({
      student_id: student.id,
      academic_year: String(academicYear),
      semester: sem,
      year_of_study: yearOfStudy,
      branch: parsed.branch,
      regulation_id: regulationId ? Number(regulationId) : null,
      entry_type: entryType,
      enrollment_status: enrollmentStatus,
      is_lateral_entry_point: isLateral && sem === 3,
      created_by_staff_id: staffUser.id || staffUser.staffId || null,
    });

    return await db.query.studentSemesterEnrollments.findFirst({
      where: eq(studentSemesterEnrollments.id, res?.insertId),
    });
  }

  static async getStudentEnrollments(studentId) {
    return await db
      .select()
      .from(studentSemesterEnrollments)
      .where(eq(studentSemesterEnrollments.student_id, Number(studentId)))
      .orderBy(asc(studentSemesterEnrollments.semester), asc(studentSemesterEnrollments.academic_year));
  }
}

export default EnrollmentAndCurriculumService;
