import { db } from '@/db';
import {
  students as studentsTable,
  facultySubjectAssignments,
  syllabusSubjects,
  attendanceSessions,
  studentAttendance,
  labBatchAllocations,
  labBatchStudents,
  academicDepartments,
} from '@/db/schema';
import { eq, and, asc, desc, inArray, sql } from 'drizzle-orm';
import { getCurrentCalendarSession } from '@/lib/academic-utils';
import { branchCodes } from '@/lib/rollNumber';
import { buildBranchRollCondition, buildStudyYearCondition } from '@/lib/cohort-sql';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 25;
export const LOW_ATTENDANCE_THRESHOLD = 75;
export const ATTENDED_STATUSES = new Set(['PRESENT', 'NCC', 'MEDICAL']);

/**
 * Pure helper to calculate percentage rounded to 1 decimal place.
 * Returns null when conducted === 0 so UI displays "—" or "N/A".
 */
export function computePercentage(attended, conducted) {
  if (!conducted || conducted <= 0) return null;
  return Math.round((attended / conducted) * 1000) / 10;
}

/**
 * Resolves canonical assignment IDs for a set of faculty_subject_assignments rows.
 * Groups by (subject_code, branch, course_semester, academic_year) and picks the
 * earliest created_at (tie-broken by smallest id) as canonical — matching the rest
 * of the KUCET attendance subsystem so co-teaching never double-counts sessions.
 */
export function resolveCanonicalAssignments(assignmentRows) {
  const groups = new Map();
  for (const row of assignmentRows || []) {
    const key = `${row.branch}__${row.course_semester}__${row.academic_year}__${row.subject_code}`;
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(row);
  }

  const canonicalByKey = new Map();
  const assignmentToCanonicalId = new Map();
  const canonicalMetaById = new Map();

  for (const [key, rows] of groups.entries()) {
    rows.sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (ta !== tb) return ta - tb;
      return Number(a.id) - Number(b.id);
    });

    const canonical = rows[0];
    const canonicalId = Number(canonical.id);
    canonicalByKey.set(key, canonical);
    canonicalMetaById.set(canonicalId, canonical);

    for (const r of rows) {
      assignmentToCanonicalId.set(Number(r.id), canonicalId);
    }
  }

  return { canonicalByKey, assignmentToCanonicalId, canonicalMetaById };
}

/**
 * Pure, testable attendance aggregator used by the Public Notice Board.
 *
 * Rules enforced:
 * 1. Only finalized sessions (`submitted_at IS NOT NULL`) are counted.
 * 2. Sessions are deduplicated by canonical `(canonicalAssignmentId, date, session_number, batch_number)`.
 * 3. `syllabus_subjects.subject_type` ('theory' | 'lab') is the canonical classifier.
 * 4. Attended statuses: `PRESENT`, `NCC`, `MEDICAL`.
 * 5. Eligible finalized sessions with NO student attendance row count in the
 *    denominator and NOT in the numerator (treated as absent).
 * 6. Batch eligibility:
 *    - `batch_number === 0`: Whole Class (all roster students eligible).
 *    - `batch_number === 1 | 2`: only students allocated to that exact batch in the
 *      session's `allocation_id` (or latest PUBLISHED allocation for that cohort+subject).
 * 7. Overall warning triggers strictly when `overall_percentage !== null && overall_percentage < 75`.
 *    (Exactly `75.0` does NOT trigger the warning.)
 */
export function aggregateStudentAttendanceBoard({
  rosterStudents,
  assignments,
  subjectTypeByCode,
  sessions,
  attendanceRows,
  batchByAllocationStudent,
  batchBySubjectStudent,
}) {
  const { assignmentToCanonicalId, canonicalMetaById } = resolveCanonicalAssignments(assignments);

  // Deduplicate finalized sessions by (canonicalAssignmentId, date, session_number, batch_number)
  const dedupedSessionsMap = new Map();
  const rawSessionToCanonicalKey = new Map();

  for (const s of sessions || []) {
    if (!s || !s.submitted_at) continue;
    const canonicalId = assignmentToCanonicalId.get(Number(s.assignment_id)) || Number(s.assignment_id);
    const dateStr = s.attendance_date instanceof Date
      ? s.attendance_date.toISOString().slice(0, 10)
      : String(s.attendance_date || '').slice(0, 10);
    const sessionNum = Number(s.session_number || 1);
    const batchNum = Number(s.batch_number || 0);
    const dedupeKey = `${canonicalId}__${dateStr}__S${sessionNum}__B${batchNum}`;

    rawSessionToCanonicalKey.set(Number(s.id), dedupeKey);

    if (!dedupedSessionsMap.has(dedupeKey)) {
      const meta = canonicalMetaById.get(canonicalId);
      const subjectCode = meta?.subject_code || null;
      const rawType = subjectCode ? subjectTypeByCode.get(subjectCode) : null;
      const subjectType = rawType === 'lab' ? 'lab' : rawType === 'theory' ? 'theory' : null;

      dedupedSessionsMap.set(dedupeKey, {
        key: dedupeKey,
        id: Number(s.id),
        canonicalAssignmentId: canonicalId,
        subjectCode,
        subjectType,
        batchNumber: batchNum,
        allocationId: s.allocation_id ? Number(s.allocation_id) : null,
      });
    }
  }

  const dedupedSessions = Array.from(dedupedSessionsMap.values());

  // Build attendance lookup: `${studentId}__${dedupeKey}` -> status
  // Prefer attended status only if exact same session appears twice (defensive dedupe)
  const attendanceByStudentSession = new Map();
  for (const r of attendanceRows || []) {
    const sid = Number(r.student_id);
    const rawSessId = r.session_id ? Number(r.session_id) : null;
    let dedupeKey = rawSessId ? rawSessionToCanonicalKey.get(rawSessId) : null;

    if (!dedupeKey) {
      const canonicalId = assignmentToCanonicalId.get(Number(r.assignment_id)) || Number(r.assignment_id);
      const dateStr = r.date instanceof Date
        ? r.date.toISOString().slice(0, 10)
        : String(r.date || '').slice(0, 10);
      const sessionNum = Number(r.session || 1);
      // Match whole class or any batch matching key
      const wholeKey = `${canonicalId}__${dateStr}__S${sessionNum}__B0`;
      if (dedupedSessionsMap.has(wholeKey)) {
        dedupeKey = wholeKey;
      } else {
        for (const b of [1, 2]) {
          const bk = `${canonicalId}__${dateStr}__S${sessionNum}__B${b}`;
          if (dedupedSessionsMap.has(bk)) {
            dedupeKey = bk;
            break;
          }
        }
      }
    }

    if (!dedupeKey || !dedupedSessionsMap.has(dedupeKey)) continue;
    const mapKey = `${sid}__${dedupeKey}`;
    attendanceByStudentSession.set(mapKey, String(r.status || '').toUpperCase());
  }

  const rows = (rosterStudents || []).map((student) => {
    const studentId = Number(student.id);
    let theoryConducted = 0;
    let theoryAttended = 0;
    let labConducted = 0;
    let labAttended = 0;

    for (const sess of dedupedSessions) {
      if (!sess.subjectType) continue; // Ignore subjects without canonical theory/lab type

      // Batch eligibility check
      if (sess.batchNumber > 0) {
        let studentBatch = null;
        if (sess.allocationId && batchByAllocationStudent) {
          studentBatch = batchByAllocationStudent.get(`${sess.allocationId}__${studentId}`) ?? null;
        }
        if (studentBatch === null && sess.subjectCode && batchBySubjectStudent) {
          studentBatch = batchBySubjectStudent.get(`${sess.subjectCode}__${studentId}`) ?? null;
        }
        if (studentBatch !== sess.batchNumber) {
          // Student is NOT allocated to this lab batch — exclude from denominator & numerator
          continue;
        }
      }

      const status = attendanceByStudentSession.get(`${studentId}__${sess.key}`) || null;
      const isAttended = Boolean(status && ATTENDED_STATUSES.has(status));

      if (sess.subjectType === 'lab') {
        labConducted += 1;
        if (isAttended) labAttended += 1;
      } else {
        theoryConducted += 1;
        if (isAttended) theoryAttended += 1;
      }
    }

    const overallConducted = theoryConducted + labConducted;
    const overallAttended = theoryAttended + labAttended;
    const totalAbsent = Math.max(0, overallConducted - overallAttended);

    const theoryPercentage = computePercentage(theoryAttended, theoryConducted);
    const labPercentage = computePercentage(labAttended, labConducted);
    const overallPercentage = computePercentage(overallAttended, overallConducted);

    return {
      // PII-minimized output: NO database ID, email, mobile, DOB, address, APAAR, admission_no, etc.
      roll_no: student.roll_no,
      name: student.name || '',
      branch: student.branch || null,
      theory_conducted: theoryConducted,
      theory_attended: theoryAttended,
      theory_percentage: theoryPercentage,
      lab_conducted: labConducted,
      lab_attended: labAttended,
      lab_percentage: labPercentage,
      overall_attended: overallAttended,
      overall_conducted: overallConducted,
      overall_percentage: overallPercentage,
      total_absent: totalAbsent,
      low_attendance_warning: overallPercentage !== null && overallPercentage < LOW_ATTENDANCE_THRESHOLD,
    };
  });

  // Sort by branch then roll_no ascending
  rows.sort((a, b) => {
    const ba = String(a.branch || '');
    const bb = String(b.branch || '');
    if (ba !== bb) return ba.localeCompare(bb);
    return String(a.roll_no || '').localeCompare(String(b.roll_no || ''));
  });

  return rows;
}

export class PublicAttendanceBoardService {
  /**
   * Lists valid branches and available semesters (current semester first,
   * followed by historical semesters that have finalized attendance records).
   */
  static async getBoardMetadata() {
    const currentSession = await getCurrentCalendarSession();

    // Active branches from academic_departments, falling back to canonical rollNumber branches
    let branches = [];
    try {
      const deptRows = await db
        .select({
          code: academicDepartments.department_code,
          name: academicDepartments.department_name,
        })
        .from(academicDepartments)
        .where(eq(academicDepartments.is_active, true))
        .orderBy(asc(academicDepartments.department_code));
      branches = (deptRows || []).filter((d) => d.code);
    } catch {
      branches = [];
    }

    if (branches.length === 0) {
      branches = Object.values(branchCodes).map((code) => ({ code, name: code }));
    }

    // Distinct (academic_year, course_semester) pairs that have finalized attendance sessions
    const historicalRows = await db
      .selectDistinct({
        academic_year: facultySubjectAssignments.academic_year,
        semester: facultySubjectAssignments.course_semester,
      })
      .from(attendanceSessions)
      .innerJoin(
        facultySubjectAssignments,
        eq(attendanceSessions.assignment_id, facultySubjectAssignments.id)
      )
      .where(sql`${attendanceSessions.submitted_at} IS NOT NULL`)
      .orderBy(
        desc(facultySubjectAssignments.academic_year),
        desc(facultySubjectAssignments.course_semester)
      );

    const semestersMap = new Map();

    // Add current calendar semester cohort terms (odd/even term -> semesters 1,3,5,7 or 2,4,6,8)
    if (currentSession?.academicYear && currentSession?.semester) {
      const termMod = Number(currentSession.semester) % 2; // 1 for odd, 0 for even
      const activeSemNumbers = termMod === 1 ? [1, 3, 5, 7] : [2, 4, 6, 8];
      for (const semNum of activeSemNumbers) {
        const key = `${currentSession.academicYear}__${semNum}`;
        semestersMap.set(key, {
          academic_year: currentSession.academicYear,
          semester: semNum,
          label: `Sem ${semNum} (${currentSession.academicYear})`,
          is_current: true,
        });
      }
    }

    // Add historical semesters with finalized attendance
    for (const row of historicalRows || []) {
      const semNum = Number(row.semester);
      const ay = String(row.academic_year || '').trim();
      if (!ay || !Number.isInteger(semNum) || semNum < 1 || semNum > 8) continue;
      const key = `${ay}__${semNum}`;
      if (!semestersMap.has(key)) {
        semestersMap.set(key, {
          academic_year: ay,
          semester: semNum,
          label: `Sem ${semNum} (${ay})`,
          is_current: false,
        });
      }
    }

    const allSemesters = Array.from(semestersMap.values()).sort((a, b) => {
      if (a.is_current !== b.is_current) return a.is_current ? -1 : 1;
      if (a.academic_year !== b.academic_year) return b.academic_year.localeCompare(a.academic_year);
      return a.semester - b.semester;
    });

    const defaultSemester = currentSession?.academicYear
      ? allSemesters.find((s) => s.is_current) || allSemesters[0] || null
      : allSemesters[0] || null;

    return {
      branches,
      semesters: allSemesters,
      current_session: currentSession
        ? {
            academic_year: currentSession.academicYear,
            calendar_semester: currentSession.semester,
            status: currentSession.status,
          }
        : null,
      default_semester: defaultSemester,
      default_branch: branches[0]?.code || null,
    };
  }

  /**
   * Queries canonical, PII-minimized attendance board rows for a specific
   * `(branch, semester, academicYear)` with search and 25/page pagination.
   *
   * IMPORTANT: For historical semesters, includes graduated/discontinued students
   * who belonged to that cohort OR have recorded attendance in that semester's sessions.
   */
  static async getClassAttendanceBoard({
    branch,
    semester,
    academicYear,
    search = '',
    page = 1,
    pageSize = DEFAULT_PAGE_SIZE,
  }) {
    const metadata = await this.getBoardMetadata();
    const normBranch = String(branch || metadata.default_branch || '').trim().toUpperCase();
    const targetSemObj = metadata.semesters.find(
      (s) => s.semester === Number(semester) && (!academicYear || s.academic_year === academicYear)
    ) || metadata.default_semester;

    if (!normBranch || !targetSemObj) {
      return {
        metadata,
        selected: {
          branch: normBranch || null,
          semester: targetSemObj?.semester || null,
          academic_year: targetSemObj?.academic_year || null,
          is_current: Boolean(targetSemObj?.is_current),
        },
        students: [],
        pagination: { page: 1, page_size: DEFAULT_PAGE_SIZE, total_items: 0, total_pages: 0 },
      };
    }

    const semNum = Number(targetSemObj.semester);
    const ay = targetSemObj.academic_year;
    const isCurrent = Boolean(targetSemObj.is_current);

    // 1. Validate branch against known metadata branches (no arbitrary probing)
    const validBranchCodes = new Set(metadata.branches.map((b) => b.code.toUpperCase()));
    if (!validBranchCodes.has(normBranch)) {
      return {
        metadata,
        selected: { branch: null, semester: semNum, academic_year: ay, is_current: isCurrent },
        students: [],
        pagination: { page: 1, page_size: DEFAULT_PAGE_SIZE, total_items: 0, total_pages: 0 },
      };
    }

    // 2. Fetch all subject assignments for this (branch, sem, academic_year)
    const assignments = await db
      .select({
        id: facultySubjectAssignments.id,
        subject_code: facultySubjectAssignments.subject_code,
        branch: facultySubjectAssignments.branch,
        course_semester: facultySubjectAssignments.course_semester,
        academic_year: facultySubjectAssignments.academic_year,
        created_at: facultySubjectAssignments.created_at,
      })
      .from(facultySubjectAssignments)
      .where(
        and(
          eq(facultySubjectAssignments.branch, normBranch),
          eq(facultySubjectAssignments.course_semester, semNum),
          eq(facultySubjectAssignments.academic_year, ay)
        )
      );

    const assignmentIds = assignments.map((a) => Number(a.id));
    const subjectCodes = [...new Set(assignments.map((a) => a.subject_code).filter(Boolean))];

    // 3. Load canonical theory/lab classification from syllabus_subjects
    const subjectTypeByCode = new Map();
    if (subjectCodes.length > 0) {
      const subjRows = await db
        .select({
          subject_code: syllabusSubjects.subject_code,
          subject_type: syllabusSubjects.subject_type,
        })
        .from(syllabusSubjects)
        .where(inArray(syllabusSubjects.subject_code, subjectCodes));
      for (const s of subjRows || []) {
        subjectTypeByCode.set(s.subject_code, String(s.subject_type || '').toLowerCase());
      }
    }

    // 4. Load finalized attendance sessions (`submitted_at IS NOT NULL`)
    let sessions = [];
    if (assignmentIds.length > 0) {
      sessions = await db
        .select({
          id: attendanceSessions.id,
          assignment_id: attendanceSessions.assignment_id,
          attendance_date: attendanceSessions.attendance_date,
          session_number: attendanceSessions.session_number,
          batch_number: attendanceSessions.batch_number,
          allocation_id: attendanceSessions.allocation_id,
          submitted_at: attendanceSessions.submitted_at,
        })
        .from(attendanceSessions)
        .where(
          and(
            inArray(attendanceSessions.assignment_id, assignmentIds),
            sql`${attendanceSessions.submitted_at} IS NOT NULL`
          )
        );
    }

    const sessionIds = sessions.map((s) => Number(s.id));

    // 5. Load student attendance rows for finalized sessions
    let attendanceRows = [];
    if (sessionIds.length > 0) {
      attendanceRows = await db
        .select({
          student_id: studentAttendance.student_id,
          session_id: studentAttendance.session_id,
          assignment_id: studentAttendance.assignment_id,
          date: studentAttendance.date,
          session: studentAttendance.session,
          status: studentAttendance.status,
        })
        .from(studentAttendance)
        .where(inArray(studentAttendance.session_id, sessionIds));
    }

    // 6. Build canonical cohort roster:
    //    - Include students belonging to this cohort by roll number + study year
    //      (do NOT exclude graduated/discontinued students for historical semesters!)
    //    - Also include any student who has an attendance row in this semester's sessions
    const startYear = parseInt(String(ay).split('-')[0], 10);
    const studyingYear = Math.ceil(semNum / 2);
    const branchCode = Object.keys(branchCodes).find((k) => branchCodes[k] === normBranch);

    const rosterMap = new Map();

    if (branchCode && Number.isFinite(startYear)) {
      const cohortStudents = await db
        .select({
          id: studentsTable.id,
          roll_no: studentsTable.roll_no,
          name: studentsTable.name,
          student_status: studentsTable.student_status,
        })
        .from(studentsTable)
        .where(
          and(
            buildBranchRollCondition(studentsTable, branchCode),
            buildStudyYearCondition(studentsTable, startYear, studyingYear),
            // For current semester only, keep ACTIVE students unless they already have attendance rows
            ...(isCurrent ? [eq(studentsTable.student_status, 'ACTIVE')] : [])
          )
        )
        .orderBy(asc(studentsTable.roll_no));

      for (const st of cohortStudents || []) {
        rosterMap.set(Number(st.id), { ...st, branch: normBranch });
      }
    }

    const attStudentIds = [...new Set(attendanceRows.map((r) => Number(r.student_id)).filter((id) => !rosterMap.has(id)))];
    if (attStudentIds.length > 0) {
      const extraStudents = await db
        .select({
          id: studentsTable.id,
          roll_no: studentsTable.roll_no,
          name: studentsTable.name,
        })
        .from(studentsTable)
        .where(inArray(studentsTable.id, attStudentIds));

      for (const st of extraStudents || []) {
        rosterMap.set(Number(st.id), { ...st, branch: normBranch });
      }
    }

    const rosterStudents = Array.from(rosterMap.values());

    // 7. Load PUBLISHED lab batch allocations & exact membership for this cohort
    const batchByAllocationStudent = new Map();
    const batchBySubjectStudent = new Map();

    if (subjectCodes.length > 0) {
      const allocs = await db
        .select({
          id: labBatchAllocations.id,
          subject_code: labBatchAllocations.subject_code,
          version: labBatchAllocations.version,
        })
        .from(labBatchAllocations)
        .where(
          and(
            eq(labBatchAllocations.academic_year, ay),
            eq(labBatchAllocations.branch, normBranch),
            eq(labBatchAllocations.semester, semNum),
            eq(labBatchAllocations.status, 'PUBLISHED'),
            inArray(labBatchAllocations.subject_code, subjectCodes)
          )
        )
        .orderBy(desc(labBatchAllocations.version));

      const allocationIds = allocs.map((a) => Number(a.id));
      const latestAllocIdsBySubject = new Map();
      for (const a of allocs) {
        if (!latestAllocIdsBySubject.has(a.subject_code)) {
          latestAllocIdsBySubject.set(a.subject_code, Number(a.id));
        }
      }

      if (allocationIds.length > 0) {
        const allocById = new Map(allocs.map((a) => [Number(a.id), a]));
        const memberRows = await db
          .select({
            allocation_id: labBatchStudents.allocation_id,
            student_id: labBatchStudents.student_id,
            batch_number: labBatchStudents.batch_number,
          })
          .from(labBatchStudents)
          .where(inArray(labBatchStudents.allocation_id, allocationIds));

        for (const m of memberRows || []) {
          const aId = Number(m.allocation_id);
          const sId = Number(m.student_id);
          const bNum = Number(m.batch_number);
          batchByAllocationStudent.set(`${aId}__${sId}`, bNum);

          const allocMeta = allocById.get(aId);
          if (allocMeta && latestAllocIdsBySubject.get(allocMeta.subject_code) === aId) {
            batchBySubjectStudent.set(`${allocMeta.subject_code}__${sId}`, bNum);
          }
        }
      }
    }

    // 8. Aggregate
    let aggregated = aggregateStudentAttendanceBoard({
      rosterStudents,
      assignments,
      subjectTypeByCode,
      sessions,
      attendanceRows,
      batchByAllocationStudent,
      batchBySubjectStudent,
    });

    // 9. Search filter by roll number or full name
    const cleanSearch = String(search || '').trim().toLowerCase();
    if (cleanSearch) {
      aggregated = aggregated.filter(
        (row) =>
          String(row.roll_no || '').toLowerCase().includes(cleanSearch) ||
          String(row.name || '').toLowerCase().includes(cleanSearch)
      );
    }

    // 10. Paginate (strictly 25 per page)
    const safePageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Number(pageSize) || DEFAULT_PAGE_SIZE));
    const totalItems = aggregated.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
    const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1));
    const offset = (safePage - 1) * safePageSize;
    const pagedStudents = aggregated.slice(offset, offset + safePageSize);

    return {
      metadata,
      selected: {
        branch: normBranch,
        semester: semNum,
        academic_year: ay,
        is_current: isCurrent,
      },
      students: pagedStudents,
      pagination: {
        page: safePage,
        page_size: safePageSize,
        total_items: totalItems,
        total_pages: totalItems === 0 ? 0 : totalPages,
      },
    };
  }
}

export default PublicAttendanceBoardService;
