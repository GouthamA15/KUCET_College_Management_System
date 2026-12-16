import crypto from 'crypto';
import { db } from '@/db';
import {
  curriculumCourseCredits,
  studentSemesterEnrollments,
  examSessions,
  examRegistrations,
  examRegistrationSubjects,
  hallTickets,
  studentCourseAttempts,
  students as studentsTable,
  syllabusStructure,
  syllabusSubjects,
  studentAttendance,
  facultySubjectAssignments,
  studentFeePayments,
  scholarshipSanctions,
  auditLogs,
} from '@/db/schema';
import { eq, and, inArray, asc, desc, sql } from 'drizzle-orm';
import { validateRollNo } from '@/lib/rollNumber';
import { calculateYearAndSemesterAsync } from '@/lib/academic-utils';
import { assertVerifiedRegulation, roundHalfUp2 } from '@/lib/grading-engine';
import { calculateFinancialSummary } from '@/lib/financial-utils';
import EnrollmentAndCurriculumService from './EnrollmentAndCurriculumService';

export class ExaminationService {
  static async createExamSession(data, staffUser = {}) {
    const reg = await EnrollmentAndCurriculumService.getRegulationById(data.regulation_id);
    assertVerifiedRegulation(reg);

    const sessionCode = String(data.session_code || '').trim().toUpperCase();
    if (!sessionCode || !data.title || !data.academic_year || !data.semester) {
      const err = new Error('session_code, title, academic_year, semester, and regulation_id are required.');
      err.status = 400;
      throw err;
    }

    const sem = Number(data.semester);
    if (!Number.isInteger(sem) || sem < 1 || sem > 8) {
      const err = new Error('Semester must be between 1 and 8.');
      err.status = 400;
      throw err;
    }

    const [insertRes] = await db.insert(examSessions).values({
      session_code: sessionCode,
      title: String(data.title).trim(),
      academic_year: String(data.academic_year).trim(),
      semester: sem,
      session_type: data.session_type || 'REGULAR_AND_SUPPLEMENTARY',
      regulation_id: reg.id,
      registration_start: data.registration_start ? new Date(data.registration_start) : null,
      registration_end: data.registration_end ? new Date(data.registration_end) : null,
      exam_fee_regular: String(Number(data.exam_fee_regular ?? 0).toFixed(2)),
      exam_fee_supplementary_per_subject: String(Number(data.exam_fee_supplementary_per_subject ?? 0).toFixed(2)),
      status: data.status || 'DRAFT',
      created_by_staff_id: staffUser.id || staffUser.staffId || null,
    });

    await db.insert(auditLogs).values({
      user_id: staffUser.id || staffUser.staffId || null,
      user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
      action: 'CREATE_EXAM_SESSION',
      target_id: String(insertRes?.insertId),
      target_type: 'exam_session',
      payload_after: { session_code: sessionCode, academic_year: data.academic_year, semester: sem },
    });

    return await db.query.examSessions.findFirst({
      where: eq(examSessions.id, insertRes?.insertId),
    });
  }

  static async listExamSessions({ academicYear = null, semester = null, status = null } = {}) {
    const conds = [];
    if (academicYear) conds.push(eq(examSessions.academic_year, String(academicYear)));
    if (semester) conds.push(eq(examSessions.semester, Number(semester)));
    if (status) conds.push(eq(examSessions.status, String(status)));

    const query = db.select().from(examSessions);
    return conds.length > 0
      ? await query.where(and(...conds)).orderBy(desc(examSessions.created_at))
      : await query.orderBy(desc(examSessions.created_at));
  }

  static async updateExamSessionStatus({ examSessionId, status, staffUser = {} }) {
    const allowed = new Set(['DRAFT', 'OPEN', 'CLOSED', 'LOCKED', 'RESULTS_PUBLISHED']);
    if (!allowed.has(status)) {
      const err = new Error(`Invalid exam session status: ${status}`);
      err.status = 400;
      throw err;
    }

    const session = await db.query.examSessions.findFirst({
      where: eq(examSessions.id, Number(examSessionId)),
    });
    if (!session) {
      const err = new Error('Exam session not found');
      err.status = 404;
      throw err;
    }

    await db.update(examSessions).set({ status }).where(eq(examSessions.id, session.id));

    if (status === 'LOCKED') {
      await db
        .update(examRegistrations)
        .set({ status: 'LOCKED', locked_at: new Date() })
        .where(
          and(
            eq(examRegistrations.exam_session_id, session.id),
            eq(examRegistrations.status, 'APPROVED')
          )
        );
    }

    await db.insert(auditLogs).values({
      user_id: staffUser.id || staffUser.staffId || null,
      user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
      action: 'UPDATE_EXAM_SESSION_STATUS',
      target_id: String(session.id),
      target_type: 'exam_session',
      payload_before: { status: session.status },
      payload_after: { status },
    });

    return await db.query.examSessions.findFirst({ where: eq(examSessions.id, session.id) });
  }

  /**
   * Computes attendance snapshot for a student in a specific branch, semester, and academic year.
   */
  static async getAttendanceSnapshot({ studentId, branch, semester, academicYear }) {
    const rows = await db
      .select({
        total_classes: sql`COUNT(DISTINCT ${studentAttendance.id})`,
        attended_classes: sql`COUNT(DISTINCT CASE WHEN ${studentAttendance.status} IN ('PRESENT', 'NCC', 'MEDICAL') THEN ${studentAttendance.id} END)`,
      })
      .from(studentAttendance)
      .innerJoin(facultySubjectAssignments, eq(studentAttendance.assignment_id, facultySubjectAssignments.id))
      .where(
        and(
          eq(studentAttendance.student_id, Number(studentId)),
          eq(facultySubjectAssignments.branch, String(branch).toUpperCase()),
          eq(facultySubjectAssignments.course_semester, Number(semester)),
          eq(facultySubjectAssignments.academic_year, String(academicYear)),
          eq(studentAttendance.is_archived, false)
        )
      );

    const total = Number(rows?.[0]?.total_classes || 0);
    const attended = Number(rows?.[0]?.attended_classes || 0);
    const percent = total > 0 ? roundHalfUp2((attended * 100) / total) : null;
    return { total, attended, percent };
  }

  /**
   * Discovers regular and pending-backlog subjects eligible for a student in an exam session.
   * Strictly prevents lateral-entry students from being assigned Semester 1 or 2 subjects.
   */
  static async getEligibleSubjectsForStudent({ studentId, examSessionId }) {
    const student = await db.query.students.findFirst({
      where: eq(studentsTable.id, Number(studentId)),
    });
    if (!student) {
      const err = new Error('Student not found');
      err.status = 404;
      throw err;
    }

    const parsedRoll = validateRollNo(student.roll_no);
    if (!parsedRoll.isValid) {
      const err = new Error('Invalid student roll number');
      err.status = 400;
      throw err;
    }

    const session = await db.query.examSessions.findFirst({
      where: eq(examSessions.id, Number(examSessionId)),
    });
    if (!session) {
      const err = new Error('Exam session not found');
      err.status = 404;
      throw err;
    }

    const reg = await EnrollmentAndCurriculumService.getRegulationById(session.regulation_id);
    assertVerifiedRegulation(reg);

    const entryType = parsedRoll.admissionType === 'Lateral' ? 'LATERAL' : 'REGULAR';
    const branch = parsedRoll.branch;

    // Resolve persisted enrollment or derive safely without ever assigning Sem 1-2 to Lateral
    let enrollment = await db.query.studentSemesterEnrollments.findFirst({
      where: and(
        eq(studentSemesterEnrollments.student_id, student.id),
        eq(studentSemesterEnrollments.academic_year, session.academic_year),
        eq(studentSemesterEnrollments.semester, session.semester)
      ),
    });

    if (!enrollment) {
      const placement = await calculateYearAndSemesterAsync(student.roll_no, student.academic_offset_years || 0);
      const effectiveSem = placement?.semester;
      if (effectiveSem && effectiveSem === session.semester && !(entryType === 'LATERAL' && effectiveSem < 3)) {
        enrollment = {
          id: null,
          student_id: student.id,
          academic_year: session.academic_year,
          semester: effectiveSem,
          year_of_study: Math.ceil(effectiveSem / 2),
          branch,
          entry_type: entryType,
          enrollment_status: 'ACTIVE',
        };
      }
    }

    const regularSubjects = [];
    if (
      enrollment &&
      enrollment.enrollment_status !== 'DETAINED' &&
      session.session_type !== 'SUPPLEMENTARY' &&
      !(entryType === 'LATERAL' && session.semester < 3)
    ) {
      // Prefer explicit curriculum_course_credits; fall back to syllabus_structure joined with syllabus_subjects
      const creditRows = await db
        .select({
          subject_code: curriculumCourseCredits.subject_code,
          subject_name: syllabusSubjects.subject_name,
          credits: curriculumCourseCredits.credits,
          is_mandatory_non_credit: curriculumCourseCredits.is_mandatory_non_credit,
          is_lateral_exempted: curriculumCourseCredits.is_lateral_exempted,
        })
        .from(curriculumCourseCredits)
        .leftJoin(syllabusSubjects, eq(curriculumCourseCredits.subject_code, syllabusSubjects.subject_code))
        .where(
          and(
            eq(curriculumCourseCredits.regulation_id, reg.id),
            eq(curriculumCourseCredits.branch, branch),
            eq(curriculumCourseCredits.semester, session.semester)
          )
        )
        .orderBy(asc(curriculumCourseCredits.subject_code));

      if (creditRows.length > 0) {
        for (const r of creditRows) {
          if (entryType === 'LATERAL' && r.is_lateral_exempted) continue;
          regularSubjects.push({
            subject_code: r.subject_code,
            subject_name: r.subject_name || r.subject_code,
            subject_semester: session.semester,
            attempt_type: 'REGULAR',
            attempt_number: 1,
            credits: Number(r.credits),
            is_mandatory_non_credit: r.is_mandatory_non_credit,
          });
        }
      } else {
        const structRows = await db
          .select({
            subject_code: syllabusStructure.subject_code,
            subject_name: syllabusSubjects.subject_name,
            is_group: syllabusStructure.is_group,
          })
          .from(syllabusStructure)
          .innerJoin(syllabusSubjects, eq(syllabusStructure.subject_code, syllabusSubjects.subject_code))
          .where(
            and(
              eq(syllabusStructure.branch, branch),
              eq(syllabusStructure.semester, session.semester)
            )
          )
          .orderBy(asc(syllabusStructure.subject_code));

        for (const r of structRows) {
          if (r.is_group) continue;
          regularSubjects.push({
            subject_code: r.subject_code,
            subject_name: r.subject_name,
            subject_semester: session.semester,
            attempt_type: 'REGULAR',
            attempt_number: 1,
            credits: 0,
            is_mandatory_non_credit: false,
          });
        }
      }
    }

    // Pending backlog subjects from prior attempts (excluding Sem 1-2 for lateral students
    // and excluding any subject the student has already passed/exempted)
    const [backlogRows, passedRows] = await Promise.all([
      db
        .select()
        .from(studentCourseAttempts)
        .where(
          and(
            eq(studentCourseAttempts.student_id, student.id),
            inArray(studentCourseAttempts.result_status, ['FAIL', 'ABSENT']),
            eq(studentCourseAttempts.is_backlog_cleared, false)
          )
        )
        .orderBy(asc(studentCourseAttempts.subject_semester), asc(studentCourseAttempts.subject_code)),
      db
        .select({
          subject_code: studentCourseAttempts.subject_code,
          subject_semester: studentCourseAttempts.subject_semester,
        })
        .from(studentCourseAttempts)
        .where(
          and(
            eq(studentCourseAttempts.student_id, student.id),
            inArray(studentCourseAttempts.result_status, ['PASS', 'EXEMPTED'])
          )
        ),
    ]);

    const passedSubjectKeys = new Set(
      (passedRows || []).map((p) => `${p.subject_semester}:${p.subject_code}`)
    );

    const backlogMap = new Map();
    for (const row of backlogRows) {
      if (entryType === 'LATERAL' && Number(row.subject_semester) < 3) continue;
      const key = `${row.subject_semester}:${row.subject_code}`;
      if (passedSubjectKeys.has(key)) continue;
      const existing = backlogMap.get(key);
      const nextAttemptNum = Number(row.attempt_number || 1) + 1;
      if (!existing || nextAttemptNum > existing.attempt_number) {
        backlogMap.set(key, {
          subject_code: row.subject_code,
          subject_name: row.subject_code,
          subject_semester: row.subject_semester,
          attempt_type: 'BACKLOG',
          attempt_number: nextAttemptNum,
          credits: Number(row.credits || 0),
          is_mandatory_non_credit: Boolean(row.is_mandatory_non_credit),
        });
      }
    }

    const backlogSubjects = session.session_type === 'REGULAR' ? [] : Array.from(backlogMap.values());
    if (backlogSubjects.length > 0) {
      const backlogCodes = Array.from(new Set(backlogSubjects.map((b) => b.subject_code)));
      const subNameRows = await db
        .select({
          subject_code: syllabusSubjects.subject_code,
          subject_name: syllabusSubjects.subject_name,
        })
        .from(syllabusSubjects)
        .where(inArray(syllabusSubjects.subject_code, backlogCodes))
        .catch(() => []);
      const nameMap = new Map((subNameRows || []).map((s) => [s.subject_code, s.subject_name]));
      for (const b of backlogSubjects) {
        b.subject_name = nameMap.get(b.subject_code) || b.subject_code;
      }
    }

    // Attendance eligibility snapshot
    const attendance = await this.getAttendanceSnapshot({
      studentId: student.id,
      branch,
      semester: session.semester,
      academicYear: session.academic_year,
    });

    const minAtt = Number(reg.min_attendance_percent ?? 75);
    const condMin = Number(reg.condonation_min_percent ?? 65);
    const attendanceEligible =
      attendance.percent === null
        ? Boolean(backlogSubjects.length > 0 && regularSubjects.length === 0) // Supplementary-only doesn't require current-sem class attendance
        : attendance.percent >= condMin;

    // Fee clearance check if required by regulation
    let feeClearanceSatisfied = true;
    let pendingTuitionBalance = 0;
    if (reg.require_fee_clearance) {
      const [fees, scholarships] = await Promise.all([
        db.select().from(studentFeePayments).where(and(eq(studentFeePayments.student_id, student.id), eq(studentFeePayments.academic_year, session.academic_year))),
        db.select().from(scholarshipSanctions).where(and(eq(scholarshipSanctions.student_id, student.id), eq(scholarshipSanctions.academic_year, session.academic_year))),
      ]);
      const summary = calculateFinancialSummary({ fees, scholarship: scholarships }, branch, student);
      pendingTuitionBalance = summary.pending_fee;
      feeClearanceSatisfied = pendingTuitionBalance <= 0;
    }

    return {
      student: {
        id: student.id,
        roll_no: student.roll_no,
        name: student.name,
        branch,
        entryType,
        student_status: student.student_status,
        academic_status: student.academic_status,
      },
      session,
      regulation: reg,
      enrollment,
      regularSubjects,
      backlogSubjects,
      attendance: {
        ...attendance,
        minAttendancePercent: minAtt,
        condonationMinPercent: condMin,
        eligible: attendanceEligible,
        requiresCondonation: attendance.percent !== null && attendance.percent >= condMin && attendance.percent < minAtt,
      },
      feeClearance: {
        required: Boolean(reg.require_fee_clearance),
        satisfied: feeClearanceSatisfied,
        pendingTuitionBalance,
      },
    };
  }

  static async submitExamRegistration({ studentId, examSessionId, subjectCodes = [], paymentRef = null, actorUser = {} }) {
    const eligibility = await this.getEligibleSubjectsForStudent({ studentId, examSessionId });
    const { student, session, regulation, enrollment, regularSubjects, backlogSubjects, attendance } = eligibility;

    if (session.status !== 'OPEN') {
      const err = new Error(`Exam registration is not open (status: ${session.status}).`);
      err.status = 409;
      throw err;
    }

    const now = new Date();
    if (session.registration_start && now < new Date(session.registration_start)) {
      const err = new Error('Exam registration window has not started yet.');
      err.status = 409;
      throw err;
    }
    if (session.registration_end && now > new Date(session.registration_end)) {
      const err = new Error('Exam registration deadline has passed.');
      err.status = 409;
      throw err;
    }

    if (student.student_status !== 'ACTIVE' || ['SUSPENDED', 'DROPPED'].includes(student.academic_status)) {
      const err = new Error('Student account status is restricted from examination registration.');
      err.status = 403;
      throw err;
    }

    const uniqueCodes = Array.from(new Set((subjectCodes || []).map((c) => String(c || '').trim()).filter(Boolean)));
    if (uniqueCodes.length === 0) {
      const err = new Error('Select at least one eligible subject for examination registration.');
      err.status = 400;
      throw err;
    }

    const eligibleMap = new Map();
    for (const s of regularSubjects) eligibleMap.set(s.subject_code, s);
    for (const s of backlogSubjects) {
      if (!eligibleMap.has(s.subject_code)) eligibleMap.set(s.subject_code, s);
    }

    const selectedSubjects = [];
    let regularCount = 0;
    let backlogCount = 0;

    for (const code of uniqueCodes) {
      const item = eligibleMap.get(code);
      if (!item) {
        const err = new Error(`Subject "${code}" is not eligible for this student in session ${session.session_code}.`);
        err.status = 400;
        err.code = 'SUBJECT_NOT_ELIGIBLE';
        throw err;
      }
      if (student.entryType === 'LATERAL' && Number(item.subject_semester) < 3) {
        const err = new Error(`Lateral-entry student cannot register for Semester ${item.subject_semester} subject "${code}".`);
        err.status = 400;
        err.code = 'LATERAL_INVALID_SUBJECT';
        throw err;
      }
      if (item.attempt_type === 'REGULAR') regularCount += 1;
      else backlogCount += 1;
      selectedSubjects.push(item);
    }

    const registrationType =
      regularCount > 0 && backlogCount > 0 ? 'MIXED' : backlogCount > 0 ? 'SUPPLEMENTARY' : 'REGULAR';

    // Supplementary-only submissions (no regular subjects selected) remain attendance-eligible even if current-sem attendance is N/A
    const effectiveAttendanceEligible =
      registrationType === 'SUPPLEMENTARY' && attendance.percent === null
        ? true
        : Boolean(attendance.eligible);

    const regFee = regularCount > 0 ? Number(session.exam_fee_regular || 0) : 0;
    const suppFee = backlogCount * Number(session.exam_fee_supplementary_per_subject || 0);
    const totalFeeAmount = roundHalfUp2(regFee + suppFee);

    const feeStatus =
      totalFeeAmount === 0 && !regulation.require_fee_clearance
        ? 'NOT_REQUIRED'
        : paymentRef
        ? 'PAID'
        : 'PENDING';

    const registration = await db.transaction(async (tx) => {
      const existing = await tx.query.examRegistrations.findFirst({
        where: and(
          eq(examRegistrations.exam_session_id, session.id),
          eq(examRegistrations.student_id, student.id)
        ),
      });

      if (existing) {
        const err = new Error('Student is already registered for this examination session.');
        err.status = 409;
        err.code = 'DUPLICATE_EXAM_REGISTRATION';
        throw err;
      }

      const [insRes] = await tx.insert(examRegistrations).values({
        exam_session_id: session.id,
        student_id: student.id,
        enrollment_id: enrollment?.id || null,
        branch: student.branch,
        semester: session.semester,
        registration_type: registrationType,
        status: 'SUBMITTED',
        total_fee_amount: totalFeeAmount.toFixed(2),
        fee_clearance_status: feeStatus,
        payment_ref: paymentRef ? String(paymentRef).trim() : null,
        attendance_eligible: effectiveAttendanceEligible,
        attendance_percent_snapshot: attendance.percent !== null ? attendance.percent.toFixed(2) : null,
        submitted_at: now,
      });

      const registrationId = insRes?.insertId;

      for (const sub of selectedSubjects) {
        await tx.insert(examRegistrationSubjects).values({
          registration_id: registrationId,
          exam_session_id: session.id,
          student_id: student.id,
          subject_code: sub.subject_code,
          subject_semester: sub.subject_semester,
          attempt_type: sub.attempt_type,
          attempt_number: sub.attempt_number,
          is_exempted: false,
        });
      }

      await tx.insert(auditLogs).values({
        user_id: actorUser.id || actorUser.student_id || student.id,
        user_type: actorUser.role === 'admin' ? 'admin' : actorUser.role === 'student' ? 'student' : 'staff',
        action: 'SUBMIT_EXAM_REGISTRATION',
        target_id: String(registrationId),
        target_type: 'exam_registration',
        payload_after: {
          exam_session_id: session.id,
          roll_no: student.roll_no,
          registration_type: registrationType,
          subjects: selectedSubjects.map((s) => s.subject_code),
        },
      });

      return await tx.query.examRegistrations.findFirst({
        where: eq(examRegistrations.id, registrationId),
      });
    });

    return {
      registration,
      subjects: selectedSubjects,
    };
  }

  static async reviewExamRegistration({ registrationId, action, reason = null, feeClearanceStatus = null, staffUser = {} }) {
    const reg = await db.query.examRegistrations.findFirst({
      where: eq(examRegistrations.id, Number(registrationId)),
    });
    if (!reg) {
      const err = new Error('Exam registration not found');
      err.status = 404;
      throw err;
    }

    if (reg.status === 'LOCKED') {
      const err = new Error('Locked examination registrations cannot be modified.');
      err.status = 409;
      throw err;
    }

    const now = new Date();
    const staffId = staffUser.id || staffUser.staffId || null;
    const updates = {};

    switch (String(action).toUpperCase()) {
      case 'VERIFY':
        updates.status = 'VERIFIED';
        updates.verified_by_staff_id = staffId;
        updates.verified_at = now;
        break;
      case 'APPROVE':
        updates.status = 'APPROVED';
        updates.approved_by_staff_id = staffId;
        updates.approved_at = now;
        break;
      case 'REJECT':
        updates.status = 'REJECTED';
        updates.rejection_reason = reason || 'Rejected by administration';
        break;
      case 'CANCEL':
        updates.status = 'CANCELLED';
        updates.rejection_reason = reason || 'Cancelled';
        break;
      case 'LOCK':
        if (reg.status !== 'APPROVED') {
          const err = new Error('Only APPROVED registrations can be locked.');
          err.status = 400;
          throw err;
        }
        updates.status = 'LOCKED';
        updates.locked_at = now;
        break;
      default: {
        const err = new Error(`Unsupported registration action: ${action}`);
        err.status = 400;
        throw err;
      }
    }

    if (feeClearanceStatus) {
      updates.fee_clearance_status = feeClearanceStatus;
    }

    await db.update(examRegistrations).set(updates).where(eq(examRegistrations.id, reg.id));

    await db.insert(auditLogs).values({
      user_id: staffId,
      user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
      action: `EXAM_REGISTRATION_${String(action).toUpperCase()}`,
      target_id: String(reg.id),
      target_type: 'exam_registration',
      payload_before: { status: reg.status, fee_clearance_status: reg.fee_clearance_status },
      payload_after: updates,
    });

    return await db.query.examRegistrations.findFirst({ where: eq(examRegistrations.id, reg.id) });
  }

  /**
   * Issues a verifiable hall ticket only after enforcing admission, enrollment,
   * registration approval, attendance eligibility, verified regulation, and fee clearance.
   */
  static async issueHallTicket({ registrationId, examCentre = 'KUCET Campus, Warangal', staffUser = {} }) {
    const reg = await db.query.examRegistrations.findFirst({
      where: eq(examRegistrations.id, Number(registrationId)),
    });
    if (!reg) {
      const err = new Error('Examination registration not found');
      err.status = 404;
      throw err;
    }

    if (!['APPROVED', 'LOCKED'].includes(reg.status)) {
      const err = new Error(`Hall ticket denied: registration status is ${reg.status} (must be APPROVED or LOCKED).`);
      err.status = 403;
      err.code = 'REGISTRATION_NOT_APPROVED';
      throw err;
    }

    const session = await db.query.examSessions.findFirst({
      where: eq(examSessions.id, reg.exam_session_id),
    });
    if (!session) {
      const err = new Error('Exam session not found');
      err.status = 404;
      throw err;
    }

    const regulation = await EnrollmentAndCurriculumService.getRegulationById(session.regulation_id);
    assertVerifiedRegulation(regulation);

    const student = await db.query.students.findFirst({
      where: eq(studentsTable.id, reg.student_id),
    });
    if (!student || student.student_status !== 'ACTIVE' || ['SUSPENDED', 'DROPPED'].includes(student.academic_status)) {
      const err = new Error('Hall ticket denied: student account is inactive or restricted.');
      err.status = 403;
      err.code = 'STUDENT_RESTRICTED';
      throw err;
    }

    if (!reg.attendance_eligible) {
      const err = new Error('Hall ticket denied: student does not satisfy minimum attendance eligibility.');
      err.status = 403;
      err.code = 'ATTENDANCE_INELIGIBLE';
      throw err;
    }

    if (regulation.require_fee_clearance && !['PAID', 'EXEMPTED', 'NOT_REQUIRED'].includes(reg.fee_clearance_status)) {
      const err = new Error('Hall ticket denied: required examination/tuition fee clearance is pending.');
      err.status = 403;
      err.code = 'FEE_CLEARANCE_PENDING';
      throw err;
    }

    return await db.transaction(async (tx) => {
      if (typeof tx.execute === 'function') {
        await tx.execute(sql`SELECT id FROM exam_registrations WHERE id = ${reg.id} FOR UPDATE`);
      }

      // Check if an active (ISSUED) hall ticket already exists for this registration
      const existingActive = await tx.query.hallTickets.findFirst({
        where: and(
          eq(hallTickets.registration_id, reg.id),
          eq(hallTickets.status, 'ISSUED')
        ),
      });
      if (existingActive) {
        return existingActive;
      }

      const subjects = await tx
        .select()
        .from(examRegistrationSubjects)
        .where(eq(examRegistrationSubjects.registration_id, reg.id))
        .orderBy(asc(examRegistrationSubjects.subject_semester), asc(examRegistrationSubjects.subject_code));

      if (subjects.length === 0) {
        const err = new Error('Hall ticket denied: no registered subjects found.');
        err.status = 400;
        throw err;
      }

      const yearPrefix = String(session.academic_year).slice(0, 4);
      const shortRand = crypto.randomBytes(3).toString('hex').toUpperCase();
      const htNumber = `HT-${yearPrefix}-S${session.semester}-${student.roll_no}-${shortRand}`;
      const secret = process.env.CERTIFICATE_SECRET || 'kucet_ht_fallback_secret';
      const verificationHash = crypto
        .createHmac('sha256', secret)
        .update(`${htNumber}:${student.roll_no}:${session.id}:${reg.id}`)
        .digest('hex');

      const [insRes] = await tx.insert(hallTickets).values({
        hall_ticket_number: htNumber,
        exam_session_id: session.id,
        registration_id: reg.id,
        student_id: student.id,
        roll_no: student.roll_no,
        branch: reg.branch,
        semester: reg.semester,
        academic_year: session.academic_year,
        exam_centre: String(examCentre || 'KUCET Campus, Warangal').trim(),
        status: 'ISSUED',
        verification_hash: verificationHash,
        issued_by_staff_id: staffUser.id || staffUser.staffId || null,
        metadata: {
          student_name: student.name,
          subjects: subjects.map((s) => ({
            subject_code: s.subject_code,
            subject_semester: s.subject_semester,
            attempt_type: s.attempt_type,
          })),
        },
      });

      await tx.insert(auditLogs).values({
        user_id: staffUser.id || staffUser.staffId || null,
        user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
        action: 'ISSUE_HALL_TICKET',
        target_id: htNumber,
        target_type: 'hall_ticket',
        payload_after: { registration_id: reg.id, roll_no: student.roll_no, exam_session_id: session.id },
      });

      return await tx.query.hallTickets.findFirst({
        where: eq(hallTickets.id, insRes?.insertId),
      });
    });
  }

  static async revokeHallTicket({ hallTicketId, reason, staffUser = {} }) {
    const ht = await db.query.hallTickets.findFirst({
      where: eq(hallTickets.id, Number(hallTicketId)),
    });
    if (!ht) {
      const err = new Error('Hall ticket not found');
      err.status = 404;
      throw err;
    }

    const now = new Date();
    await db
      .update(hallTickets)
      .set({
        status: 'REVOKED',
        revoked_by_staff_id: staffUser.id || staffUser.staffId || null,
        revoked_at: now,
        revoke_reason: reason || 'Revoked by administration',
      })
      .where(eq(hallTickets.id, ht.id));

    await db.insert(auditLogs).values({
      user_id: staffUser.id || staffUser.staffId || null,
      user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
      action: 'REVOKE_HALL_TICKET',
      target_id: ht.hall_ticket_number,
      target_type: 'hall_ticket',
      payload_after: { reason: reason || 'Revoked by administration' },
    });

    return await db.query.hallTickets.findFirst({ where: eq(hallTickets.id, ht.id) });
  }

  static async getStudentHallTickets({ studentId }) {
    return await db
      .select()
      .from(hallTickets)
      .where(eq(hallTickets.student_id, Number(studentId)))
      .orderBy(desc(hallTickets.issued_at));
  }

  static async getStudentRegistrations({ studentId }) {
    const regs = await db
      .select()
      .from(examRegistrations)
      .where(eq(examRegistrations.student_id, Number(studentId)))
      .orderBy(desc(examRegistrations.created_at));

    const results = [];
    for (const r of regs) {
      const subs = await db
        .select()
        .from(examRegistrationSubjects)
        .where(eq(examRegistrationSubjects.registration_id, r.id));
      results.push({ ...r, subjects: subs });
    }
    return results;
  }
}

export default ExaminationService;
