import { db } from '@/db';
import {
  curriculumCourseCredits,
  studentSemesterEnrollments,
  examSessions,
  examRegistrations,
  examRegistrationSubjects,
  studentCourseAttempts,
  studentSemesterResults,
  promotionDecisions,
  students as studentsTable,
  auditLogs,
} from '@/db/schema';
import { eq, and, inArray, asc, desc } from 'drizzle-orm';
import { validateRollNo } from '@/lib/rollNumber';
import {
  assertVerifiedRegulation,
  evaluateCourseAttempt,
  calculateSGPA,
  calculateCGPA,
  evaluatePromotionEligibility,
} from '@/lib/grading-engine';
import EnrollmentAndCurriculumService from './EnrollmentAndCurriculumService';
import ExaminationService from './ExaminationService';

export class ResultsAndProgressionService {
  /**
   * Records marks & evaluates grade for an exam session + subject without overwriting
   * previous sessions' failed attempts.
   */
  static async recordCourseAttemptMarks({ examSessionId, subjectCode, entries = [], staffUser = {} }) {
    const session = await db.query.examSessions.findFirst({
      where: eq(examSessions.id, Number(examSessionId)),
    });
    if (!session) {
      const err = new Error('Exam session not found');
      err.status = 404;
      throw err;
    }

    const regulation = await EnrollmentAndCurriculumService.getRegulationById(session.regulation_id);
    assertVerifiedRegulation(regulation);

    const code = String(subjectCode || '').trim();
    if (!code || !Array.isArray(entries) || entries.length === 0) {
      const err = new Error('subjectCode and non-empty entries array are required.');
      err.status = 400;
      throw err;
    }

    const savedAttempts = [];

    await db.transaction(async (tx) => {
      for (const entry of entries) {
        const studentId = Number(entry.studentId);
        const reg = await tx.query.examRegistrations.findFirst({
          where: and(
            eq(examRegistrations.exam_session_id, session.id),
            eq(examRegistrations.student_id, studentId)
          ),
        });
        if (!reg || !['APPROVED', 'LOCKED'].includes(reg.status)) {
          const err = new Error(`Student ${studentId} does not have an approved/locked registration for session ${session.session_code}.`);
          err.status = 400;
          throw err;
        }

        const regSub = await tx.query.examRegistrationSubjects.findFirst({
          where: and(
            eq(examRegistrationSubjects.registration_id, reg.id),
            eq(examRegistrationSubjects.subject_code, code)
          ),
        });
        if (!regSub) {
          const err = new Error(`Subject "${code}" is not registered for student ${studentId} in session ${session.session_code}.`);
          err.status = 400;
          throw err;
        }

        const courseMeta = await tx.query.curriculumCourseCredits.findFirst({
          where: and(
            eq(curriculumCourseCredits.regulation_id, regulation.id),
            eq(curriculumCourseCredits.branch, reg.branch),
            eq(curriculumCourseCredits.semester, regSub.subject_semester),
            eq(curriculumCourseCredits.subject_code, code)
          ),
        });

        const credits = Number(courseMeta?.credits ?? entry.credits ?? 0);
        const isMc = Boolean(courseMeta?.is_mandatory_non_credit ?? entry.isMandatoryNonCredit);
        const maxCie = Number(courseMeta?.max_cie_marks ?? entry.maxCie ?? 30);
        const maxSee = Number(courseMeta?.max_see_marks ?? entry.maxSee ?? 70);

        const evaluated = evaluateCourseAttempt({
          cieMarks: entry.cieMarks ?? 0,
          seeMarks: entry.seeMarks ?? 0,
          practicalMarks: entry.practicalMarks ?? 0,
          projectMarks: entry.projectMarks ?? 0,
          maxCie,
          maxSee,
          isAbsent: Boolean(entry.isAbsent),
          isExempted: Boolean(regSub.is_exempted),
          isMandatoryNonCredit: isMc,
          credits,
          regulation,
        });

        const existingAttempt = await tx.query.studentCourseAttempts.findFirst({
          where: and(
            eq(studentCourseAttempts.student_id, studentId),
            eq(studentCourseAttempts.exam_session_id, session.id),
            eq(studentCourseAttempts.subject_code, code)
          ),
        });

        const attemptPayload = {
          student_id: studentId,
          exam_session_id: session.id,
          registration_id: reg.id,
          subject_code: code,
          branch: reg.branch,
          subject_semester: regSub.subject_semester,
          academic_year: session.academic_year,
          attempt_type: regSub.attempt_type,
          attempt_number: regSub.attempt_number,
          cie_marks: String(Number(entry.cieMarks ?? 0).toFixed(2)),
          see_marks: String(Number(entry.seeMarks ?? 0).toFixed(2)),
          practical_marks: entry.practicalMarks !== undefined && entry.practicalMarks !== null ? String(Number(entry.practicalMarks).toFixed(2)) : null,
          project_marks: entry.projectMarks !== undefined && entry.projectMarks !== null ? String(Number(entry.projectMarks).toFixed(2)) : null,
          total_marks: evaluated.totalMarks.toFixed(2),
          max_marks: evaluated.maxMarks.toFixed(2),
          credits: credits.toFixed(2),
          is_mandatory_non_credit: isMc,
          letter_grade: evaluated.letterGrade,
          grade_points: evaluated.gradePoints.toFixed(2),
          result_status: evaluated.resultStatus,
          is_backlog_cleared: regSub.attempt_type === 'BACKLOG' && evaluated.resultStatus === 'PASS',
          created_by_staff_id: staffUser.id || staffUser.staffId || null,
        };

        if (existingAttempt) {
          await tx
            .update(studentCourseAttempts)
            .set(attemptPayload)
            .where(eq(studentCourseAttempts.id, existingAttempt.id));
        } else {
          await tx.insert(studentCourseAttempts).values(attemptPayload);
        }

        // Preserve historical FAIL/ABSENT rows, updating clearance status consistently
        if (evaluated.resultStatus === 'PASS') {
          await tx
            .update(studentCourseAttempts)
            .set({ is_backlog_cleared: true })
            .where(
              and(
                eq(studentCourseAttempts.student_id, studentId),
                eq(studentCourseAttempts.subject_code, code),
                inArray(studentCourseAttempts.result_status, ['FAIL', 'ABSENT'])
              )
            );
        } else if (['FAIL', 'ABSENT'].includes(evaluated.resultStatus)) {
          const otherPass = await tx.query.studentCourseAttempts.findFirst({
            where: and(
              eq(studentCourseAttempts.student_id, studentId),
              eq(studentCourseAttempts.subject_code, code),
              eq(studentCourseAttempts.result_status, 'PASS')
            ),
          });
          if (!otherPass) {
            await tx
              .update(studentCourseAttempts)
              .set({ is_backlog_cleared: false })
              .where(
                and(
                  eq(studentCourseAttempts.student_id, studentId),
                  eq(studentCourseAttempts.subject_code, code),
                  inArray(studentCourseAttempts.result_status, ['FAIL', 'ABSENT'])
                )
              );
          }
        }

        savedAttempts.push({ studentId, subjectCode: code, ...evaluated });
      }

      await tx.insert(auditLogs).values({
        user_id: staffUser.id || staffUser.staffId || null,
        user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
        action: 'RECORD_EXAM_ATTEMPT_MARKS',
        target_id: `${session.id}:${code}`,
        target_type: 'exam_marks',
        payload_after: { count: savedAttempts.length },
      });
    });

    return savedAttempts;
  }

  /**
   * Computes deterministic SGPA and CGPA for an exam session and persists semester result snapshots.
   */
  static async calculateAndPublishSemesterResults({ examSessionId, studentIds = null, publish = false, staffUser = {} }) {
    const session = await db.query.examSessions.findFirst({
      where: eq(examSessions.id, Number(examSessionId)),
    });
    if (!session) {
      const err = new Error('Exam session not found');
      err.status = 404;
      throw err;
    }

    const regulation = await EnrollmentAndCurriculumService.getRegulationById(session.regulation_id);
    assertVerifiedRegulation(regulation);

    const regQuery = studentIds && studentIds.length > 0
      ? and(eq(examRegistrations.exam_session_id, session.id), inArray(examRegistrations.student_id, studentIds.map(Number)))
      : eq(examRegistrations.exam_session_id, session.id);

    const regs = await db.select().from(examRegistrations).where(regQuery);
    const now = new Date();
    const computedResults = [];

    await db.transaction(async (tx) => {
      for (const reg of regs) {
        if (!['APPROVED', 'LOCKED'].includes(reg.status)) continue;

        const student = await tx.query.students.findFirst({
          where: eq(studentsTable.id, reg.student_id),
          columns: { id: true, roll_no: true },
        });
        const parsedRoll = validateRollNo(student?.roll_no);
        const entryType = parsedRoll.isValid && parsedRoll.admissionType === 'Lateral' ? 'LATERAL' : 'REGULAR';

        const sessionAttempts = await tx
          .select()
          .from(studentCourseAttempts)
          .where(
            and(
              eq(studentCourseAttempts.student_id, reg.student_id),
              eq(studentCourseAttempts.exam_session_id, session.id)
            )
          );

        if (sessionAttempts.length === 0) continue;

        if (publish && sessionAttempts.length > 0) {
          await tx
            .update(studentCourseAttempts)
            .set({ is_published: true, published_at: now })
            .where(
              and(
                eq(studentCourseAttempts.student_id, reg.student_id),
                eq(studentCourseAttempts.exam_session_id, session.id)
              )
            );
        }

        const allAttempts = await tx
          .select()
          .from(studentCourseAttempts)
          .where(eq(studentCourseAttempts.student_id, reg.student_id));

        const sgpaSummary = calculateSGPA(sessionAttempts, regulation);
        const cgpaSummary = calculateCGPA(allAttempts, regulation, { entryType });

        const existingResult = await tx.query.studentSemesterResults.findFirst({
          where: and(
            eq(studentSemesterResults.student_id, reg.student_id),
            eq(studentSemesterResults.exam_session_id, session.id)
          ),
        });

        const resultPayload = {
          student_id: reg.student_id,
          exam_session_id: session.id,
          academic_year: session.academic_year,
          semester: session.semester,
          regulation_id: regulation.id,
          registered_credits: sgpaSummary.registeredCredits.toFixed(2),
          earned_credits: sgpaSummary.earnedCredits.toFixed(2),
          sgpa: sgpaSummary.sgpa.toFixed(2),
          cgpa: cgpaSummary.cgpa.toFixed(2),
          total_backlogs: cgpaSummary.totalBacklogs,
          pending_backlogs: cgpaSummary.pendingBacklogs,
          is_published: Boolean(publish),
          published_at: publish ? now : existingResult?.published_at || null,
        };

        if (existingResult) {
          await tx
            .update(studentSemesterResults)
            .set(resultPayload)
            .where(eq(studentSemesterResults.id, existingResult.id));
        } else {
          await tx.insert(studentSemesterResults).values(resultPayload);
        }

        computedResults.push({
          student_id: reg.student_id,
          roll_no: student?.roll_no,
          entryType,
          ...sgpaSummary,
          cgpa: cgpaSummary.cgpa,
          pendingBacklogs: cgpaSummary.pendingBacklogs,
          is_published: Boolean(publish),
        });
      }

      if (publish && (!studentIds || studentIds.length === 0) && computedResults.length > 0) {
        await tx
          .update(examSessions)
          .set({ status: 'RESULTS_PUBLISHED' })
          .where(eq(examSessions.id, session.id));
      }

      await tx.insert(auditLogs).values({
        user_id: staffUser.id || staffUser.staffId || null,
        user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
        action: publish ? 'PUBLISH_SEMESTER_RESULTS' : 'CALCULATE_SEMESTER_RESULTS',
        target_id: String(session.id),
        target_type: 'exam_session',
        payload_after: { count: computedResults.length, publish: Boolean(publish) },
      });
    });

    return computedResults;
  }

  /**
   * Evaluates and optionally applies an idempotent, transactional semester promotion decision.
   */
  static async evaluateAndApplyPromotion({
    studentId,
    sourceAcademicYear,
    sourceSemester,
    targetAcademicYear,
    targetSemester,
    regulationId,
    applyPromotion = false,
    overrideDecision = null,
    reason = null,
    staffUser = {},
  }) {
    const regulation = await EnrollmentAndCurriculumService.getRegulationById(regulationId);
    assertVerifiedRegulation(regulation);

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

    const entryType = parsedRoll.admissionType === 'Lateral' ? 'LATERAL' : 'REGULAR';
    const srcSem = Number(sourceSemester);
    const tgtSem = Number(targetSemester);
    const srcYear = Math.ceil(srcSem / 2);
    const tgtYear = Math.ceil(tgtSem / 2);

    if (!Number.isInteger(srcSem) || !Number.isInteger(tgtSem) || srcSem < 1 || srcSem >= 8 || tgtSem < 2 || tgtSem > 8 || tgtSem <= srcSem) {
      const err = new Error('Invalid promotion transition: Semester 8 is the final semester and targetSemester must be > sourceSemester (max 8).');
      err.status = 400;
      err.code = 'INVALID_PROMOTION_TRANSITION';
      throw err;
    }

    if (entryType === 'LATERAL' && (srcSem < 3 || tgtSem < 3)) {
      const err = new Error('Lateral-entry students cannot participate in Semester 1–2 promotion transitions.');
      err.status = 400;
      err.code = 'LATERAL_INVALID_PROMOTION';
      throw err;
    }

    // Idempotency check: if already applied to target enrollment (or dry-run with no new apply/override request), return cached decision
    const existingDecision = await db.query.promotionDecisions.findFirst({
      where: and(
        eq(promotionDecisions.student_id, student.id),
        eq(promotionDecisions.source_academic_year, String(sourceAcademicYear)),
        eq(promotionDecisions.source_semester, srcSem),
        eq(promotionDecisions.target_semester, tgtSem)
      ),
    });

    if (existingDecision) {
      const alreadyApplied = existingDecision.applied_to_enrollment_id !== null && existingDecision.applied_to_enrollment_id !== undefined;
      if (alreadyApplied || (!applyPromotion && !overrideDecision)) {
        return {
          decisionRecord: existingDecision,
          idempotentHit: true,
        };
      }
    }

    const allAttempts = await db
      .select()
      .from(studentCourseAttempts)
      .where(eq(studentCourseAttempts.student_id, student.id));

    const cgpaSummary = calculateCGPA(allAttempts, regulation, { entryType });
    const attendance = await ExaminationService.getAttendanceSnapshot({
      studentId: student.id,
      branch: parsedRoll.branch,
      semester: srcSem,
      academicYear: sourceAcademicYear,
    });

    const targetStartYear = parseInt(String(targetAcademicYear).split('-')[0], 10);
    const entryYearNum = parseInt(parsedRoll.entryYear, 10);
    const yearsElapsed = Number.isFinite(targetStartYear) && Number.isFinite(entryYearNum)
      ? Math.max(1, targetStartYear - entryYearNum + 1)
      : 1;

    const evalResult = evaluatePromotionEligibility({
      entryType,
      sourceYear: srcYear,
      sourceSemester: srcSem,
      targetYear: tgtYear,
      targetSemester: tgtSem,
      cumulativeRegisteredCredits: cgpaSummary.totalRegisteredCredits,
      cumulativeEarnedCredits: cgpaSummary.totalEarnedCredits,
      attendancePercent: attendance.percent,
      pendingBacklogs: cgpaSummary.pendingBacklogs,
      yearsElapsed,
      regulation,
    });

    const finalDecision = overrideDecision || evalResult.decision;
    const finalReason = reason || evalResult.reason;

    const outcome = await db.transaction(async (tx) => {
      let targetEnrollmentId = null;

      if (applyPromotion && finalDecision === 'ELIGIBLE') {
        await tx
          .update(studentSemesterEnrollments)
          .set({ enrollment_status: 'PROMOTED' })
          .where(
            and(
              eq(studentSemesterEnrollments.student_id, student.id),
              eq(studentSemesterEnrollments.academic_year, String(sourceAcademicYear)),
              eq(studentSemesterEnrollments.semester, srcSem)
            )
          );

        const existingTarget = await tx.query.studentSemesterEnrollments.findFirst({
          where: and(
            eq(studentSemesterEnrollments.student_id, student.id),
            eq(studentSemesterEnrollments.academic_year, String(targetAcademicYear)),
            eq(studentSemesterEnrollments.semester, tgtSem)
          ),
        });

        if (existingTarget) {
          targetEnrollmentId = existingTarget.id;
        } else {
          const [enrRes] = await tx.insert(studentSemesterEnrollments).values({
            student_id: student.id,
            academic_year: String(targetAcademicYear),
            semester: tgtSem,
            year_of_study: tgtYear,
            branch: parsedRoll.branch,
            regulation_id: regulation.id,
            entry_type: entryType,
            enrollment_status: 'ACTIVE',
            is_lateral_entry_point: false,
            created_by_staff_id: staffUser.id || staffUser.staffId || null,
          });
          targetEnrollmentId = enrRes?.insertId || null;
        }
      } else if (applyPromotion && finalDecision === 'DETAINED') {
        await tx
          .update(studentSemesterEnrollments)
          .set({ enrollment_status: 'DETAINED' })
          .where(
            and(
              eq(studentSemesterEnrollments.student_id, student.id),
              eq(studentSemesterEnrollments.academic_year, String(sourceAcademicYear)),
              eq(studentSemesterEnrollments.semester, srcSem)
            )
          );
      }

      const decisionPayload = {
        student_id: student.id,
        source_academic_year: String(sourceAcademicYear),
        source_semester: srcSem,
        target_academic_year: String(targetAcademicYear),
        target_semester: tgtSem,
        regulation_id: regulation.id,
        entry_type: entryType,
        decision: finalDecision,
        credits_registered: cgpaSummary.totalRegisteredCredits.toFixed(2),
        credits_earned: cgpaSummary.totalEarnedCredits.toFixed(2),
        attendance_percent: attendance.percent !== null ? attendance.percent.toFixed(2) : null,
        pending_backlogs: cgpaSummary.pendingBacklogs,
        rule_summary: { ...(evalResult.ruleSummary || {}), manualOverride: Boolean(overrideDecision) },
        reason: finalReason,
        decided_by_staff_id: staffUser.id || staffUser.staffId || null,
        applied_to_enrollment_id: targetEnrollmentId,
      };

      let pdId = existingDecision?.id;
      if (existingDecision) {
        await tx
          .update(promotionDecisions)
          .set(decisionPayload)
          .where(eq(promotionDecisions.id, existingDecision.id));
      } else {
        const [pdRes] = await tx.insert(promotionDecisions).values(decisionPayload);
        pdId = pdRes?.insertId;
      }

      await tx.insert(auditLogs).values({
        user_id: staffUser.id || staffUser.staffId || null,
        user_type: staffUser.role === 'admin' ? 'admin' : 'staff',
        action: 'EVALUATE_PROMOTION_DECISION',
        target_id: `${student.roll_no}:${srcSem}->${tgtSem}`,
        target_type: 'promotion_decision',
        payload_after: {
          decision: finalDecision,
          applied: Boolean(applyPromotion),
          manualOverride: Boolean(overrideDecision),
          target_enrollment_id: targetEnrollmentId,
        },
      });

      return await tx.query.promotionDecisions.findFirst({
        where: eq(promotionDecisions.id, pdId),
      });
    });

    return {
      decisionRecord: outcome,
      idempotentHit: false,
    };
  }

  static async getStudentAcademicSummary(studentId, { publishedOnly = true } = {}) {
    const student = await db.query.students.findFirst({
      where: eq(studentsTable.id, Number(studentId)),
      columns: { id: true, roll_no: true, name: true },
    });
    if (!student) return null;

    const parsedRoll = validateRollNo(student.roll_no);
    const entryType = parsedRoll.isValid && parsedRoll.admissionType === 'Lateral' ? 'LATERAL' : 'REGULAR';

    const enrollments = await EnrollmentAndCurriculumService.getStudentEnrollments(student.id);

    const resultsCond = publishedOnly
      ? and(eq(studentSemesterResults.student_id, student.id), eq(studentSemesterResults.is_published, true))
      : eq(studentSemesterResults.student_id, student.id);

    const semesterResults = await db
      .select()
      .from(studentSemesterResults)
      .where(resultsCond)
      .orderBy(asc(studentSemesterResults.semester));

    const attemptsCond = publishedOnly
      ? and(eq(studentCourseAttempts.student_id, student.id), eq(studentCourseAttempts.is_published, true))
      : eq(studentCourseAttempts.student_id, student.id);

    const attempts = await db
      .select()
      .from(studentCourseAttempts)
      .where(attemptsCond)
      .orderBy(asc(studentCourseAttempts.subject_semester), asc(studentCourseAttempts.subject_code), asc(studentCourseAttempts.attempt_number));

    const pendingBacklogs = attempts.filter(
      (a) => ['FAIL', 'ABSENT'].includes(a.result_status) && !a.is_backlog_cleared
    );

    const promotions = await db
      .select()
      .from(promotionDecisions)
      .where(eq(promotionDecisions.student_id, student.id))
      .orderBy(desc(promotionDecisions.decided_at));

    return {
      student: { ...student, entryType, branch: parsedRoll.isValid ? parsedRoll.branch : null },
      enrollments,
      semesterResults,
      attempts,
      pendingBacklogs,
      promotions,
    };
  }
}

export default ResultsAndProgressionService;
