import { NextResponse } from 'next/server';
import { apiError, getAuthUser } from '@/lib/api-utils';
import { db } from '@/db';
import { 
  facultySubjectAssignments, 
  studentAttendance, 
  attendanceSessions, 
  students as studentsTable,
  staffAccounts,
  facultySubstitutions,
  labBatchAllocations,
  labBatchStudents
} from '@/db/schema';
import { eq, and, asc, desc, inArray, sql } from 'drizzle-orm';
import { branchCodes } from '@/lib/rollNumber';
import { buildBranchRollCondition, buildStudyYearCondition } from '@/lib/cohort-sql';
import { formatDate } from '@/lib/date';
import logger from '@/lib/logger';
import { z } from 'zod';

const querySchema = z.object({
  assignment_id: z.preprocess(v => Number(v), z.number().int().positive()),
  batch: z.preprocess(v => v !== undefined && v !== null && v !== '' ? Number(v) : null, z.number().int().min(0).max(2).optional().nullable())
});

export async function GET(request) {
  try {
    const user = await getAuthUser('faculty');
    if (!user || (user.role !== 'faculty' && user.role !== 'admin')) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const parseResult = querySchema.safeParse({
      assignment_id: searchParams.get('assignment_id'),
      batch: searchParams.get('batch')
    });

    if (!parseResult.success) {
      return apiError(parseResult.error.errors?.[0]?.message || 'Invalid parameters', 400);
    }

    const { assignment_id, batch: batchFilter } = parseResult.data;

    // 1. Fetch assignment details
    const assignments = await db.select({
      id: facultySubjectAssignments.id,
      subject_name: facultySubjectAssignments.subject_name,
      subject_code: facultySubjectAssignments.subject_code,
      branch: facultySubjectAssignments.branch,
      course_semester: facultySubjectAssignments.course_semester,
      academic_year: facultySubjectAssignments.academic_year,
      faculty_id: facultySubjectAssignments.staff_account_id,
      faculty_name: staffAccounts.name
    })
    .from(facultySubjectAssignments)
    .leftJoin(staffAccounts, eq(facultySubjectAssignments.staff_account_id, staffAccounts.id))
    .where(eq(facultySubjectAssignments.id, assignment_id))
    .limit(1);

    if (assignments.length === 0) {
      return apiError('Assignment not found', 404);
    }

    const assignment = assignments[0];
    const { subject_code, branch, course_semester, academic_year } = assignment;

    // 2. Authorization check
    let isAuthorized = false;
    if (user.role === 'admin' || assignment.faculty_id === user.id) {
      isAuthorized = true;
    } else if (user.is_principal || user.is_hod) {
      const authorizedBranches = user.authorized_branches || (user.branch ? [user.branch] : []);
      if (authorizedBranches.includes(branch) || user.branch === branch) {
        isAuthorized = true;
      }
    } else if (user.is_first_year_coordinator && (course_semester === 1 || course_semester === 2)) {
      isAuthorized = true;
    } else {
      const sub = await db.select()
        .from(facultySubstitutions)
        .where(and(
          eq(facultySubstitutions.original_assignment_id, assignment_id),
          eq(facultySubstitutions.substitute_faculty_id, user.id)
        ))
        .limit(1);
      if (sub.length > 0) isAuthorized = true;
    }

    if (!isAuthorized) {
      return apiError('Forbidden: You do not have permission to export attendance for this assignment', 403);
    }

    // 3. Resolve canonical assignment ID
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

    // 4. Query committed attendance records
    const attendanceRecordsRaw = await db.select({
      student_id: studentAttendance.student_id,
      roll_no: studentsTable.roll_no,
      name: studentsTable.name,
      date: sql`DATE_FORMAT(${studentAttendance.date}, '%Y-%m-%d')`,
      session: studentAttendance.session,
      session_id: studentAttendance.session_id,
      status: studentAttendance.status
    })
    .from(studentAttendance)
    .innerJoin(studentsTable, eq(studentAttendance.student_id, studentsTable.id))
    .where(eq(studentAttendance.assignment_id, targetAssignmentId))
    .orderBy(asc(studentAttendance.date), asc(studentAttendance.session), asc(studentsTable.roll_no));

    if (attendanceRecordsRaw.length === 0) {
      return apiError('No submitted attendance records found for this subject assignment.', 404);
    }

    // 5. Query session metadata
    const sessionRows = await db.select({
      id: attendanceSessions.id,
      date: sql`DATE_FORMAT(${attendanceSessions.attendance_date}, '%Y-%m-%d')`,
      session: attendanceSessions.session_number,
      batch_number: attendanceSessions.batch_number,
      allocation_id: attendanceSessions.allocation_id,
      topic_covered: attendanceSessions.topic_covered
    })
    .from(attendanceSessions)
    .where(eq(attendanceSessions.assignment_id, targetAssignmentId));

    const sessionById = new Map();
    for (const s of sessionRows || []) {
      if (s?.id != null) sessionById.set(s.id, s);
    }

    const attendanceRecordsWithBatch = attendanceRecordsRaw.map(r => {
      const linked = r.session_id ? sessionById.get(r.session_id) : null;
      return {
        ...r,
        batch_number: Number(linked?.batch_number ?? r.batch_number ?? 0) || 0,
        allocation_id: r.allocation_id ?? linked?.allocation_id ?? null,
      };
    });

    const attendanceRecords = (batchFilter !== null && batchFilter !== undefined)
      ? attendanceRecordsWithBatch.filter(r => r.batch_number === batchFilter)
      : attendanceRecordsWithBatch;

    if (attendanceRecords.length === 0) {
      return apiError('No submitted attendance records found for this subject assignment.', 404);
    }

    // 6. Distinct sessions chronologically keyed by session_id or (date, session, batch_number)
    const sessionMap = new Map();
    for (const record of attendanceRecords) {
      const batchNum = Number(record.batch_number) || 0;
      const key = record.session_id
        ? `sid_${record.session_id}`
        : `${record.date}__${record.session}__B${batchNum}`;
      if (!sessionMap.has(key)) {
        const metadata = sessionRows.find(s =>
          (record.session_id && s.id === record.session_id) ||
          (s.date === record.date && s.session === record.session && (Number(s.batch_number) || 0) === batchNum)
        );
        const resolvedBatch = Number(metadata?.batch_number ?? batchNum) || 0;
        sessionMap.set(key, {
          key,
          id: record.session_id || metadata?.id || null,
          date: record.date,
          session: record.session,
          batch_number: resolvedBatch,
          allocation_id: record.allocation_id ?? metadata?.allocation_id ?? null,
          displayDate: formatDate(record.date),
          topic_covered: metadata?.topic_covered || null
        });
      }
    }

    const sessions = Array.from(sessionMap.values()).sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.session !== b.session) return a.session - b.session;
      return (a.batch_number || 0) - (b.batch_number || 0);
    });

    const totalConducted = sessions.length;

    // 7. Canonical student roster
    const startYear = parseInt(academic_year.split('-')[0]);
    const studyingYear = Math.ceil(course_semester / 2);
    const branchCode = Object.keys(branchCodes).find(key => branchCodes[key] === branch);

    const studentMap = new Map();

    if (branchCode && !isNaN(startYear) && !isNaN(studyingYear)) {
      try {
        const eligibleCohort = await db.select({
          id: studentsTable.id,
          roll_no: studentsTable.roll_no,
          name: studentsTable.name,
        })
        .from(studentsTable)
        .where(and(
          eq(studentsTable.student_status, 'ACTIVE'),
          buildBranchRollCondition(studentsTable, branchCode),
          buildStudyYearCondition(studentsTable, startYear, studyingYear)
        ))
        .orderBy(asc(studentsTable.roll_no));

        for (const st of eligibleCohort) {
          studentMap.set(st.id, {
            student_id: st.id,
            roll_no: st.roll_no,
            name: st.name
          });
        }
      } catch (cohortErr) {
        logger.warn({ err: cohortErr }, 'Full Attendance CSV Export: Error resolving cohort');
      }
    }

    for (const record of attendanceRecords) {
      if (!studentMap.has(record.student_id)) {
        studentMap.set(record.student_id, {
          student_id: record.student_id,
          roll_no: record.roll_no,
          name: record.name
        });
      }
    }

    const studentsAll = Array.from(studentMap.values()).sort((a, b) =>
      (a.roll_no || '').localeCompare(b.roll_no || '')
    );

    // Matrix lookup keyed strictly by student_id + session key
    const attendanceByStudentAndSession = new Map();
    for (const record of attendanceRecords) {
      const batchNum = Number(record.batch_number) || 0;
      const sKey = record.session_id
        ? `sid_${record.session_id}`
        : `${record.date}__${record.session}__B${batchNum}`;
      const cellKey = `${record.student_id}__${sKey}`;
      attendanceByStudentAndSession.set(cellKey, record.status);
    }

    // Resolve batch membership maps for allocation_ids used in sessions + current published allocation fallback
    const batchMapByAllocId = new Map();
    let fallbackPublishedAllocId = null;
    if (sessions.some(s => (s.batch_number || 0) > 0) && labBatchAllocations && labBatchStudents) {
      try {
        const pubRows = await db.select({ id: labBatchAllocations.id })
          .from(labBatchAllocations)
          .where(and(
            eq(labBatchAllocations.academic_year, academic_year),
            eq(labBatchAllocations.branch, branch),
            eq(labBatchAllocations.semester, course_semester),
            eq(labBatchAllocations.subject_code, subject_code),
            eq(labBatchAllocations.status, 'PUBLISHED')
          ))
          .orderBy(desc(labBatchAllocations.version))
          .limit(1);
        fallbackPublishedAllocId = pubRows[0]?.id || null;

        const allocIds = Array.from(new Set([
          ...sessions.map(s => s.allocation_id).filter(Boolean),
          ...(fallbackPublishedAllocId ? [fallbackPublishedAllocId] : [])
        ]));
        if (allocIds.length > 0) {
          const memberRows = await db.select({
            allocation_id: labBatchStudents.allocation_id,
            student_id: labBatchStudents.student_id,
            batch_number: labBatchStudents.batch_number
          })
          .from(labBatchStudents)
          .where(inArray(labBatchStudents.allocation_id, allocIds));

          for (const mr of memberRows || []) {
            if (!batchMapByAllocId.has(mr.allocation_id)) {
              batchMapByAllocId.set(mr.allocation_id, new Map());
            }
            batchMapByAllocId.get(mr.allocation_id).set(Number(mr.student_id), Number(mr.batch_number));
          }
        }
      } catch (_bErr) {
        // Non-fatal fallback
      }
    }

    const isStudentEligibleForSession = (studentId, s) => {
      const bNum = Number(s.batch_number) || 0;
      const cellKey = `${studentId}__${s.key}`;
      if (attendanceByStudentAndSession.has(cellKey)) return true;
      if (bNum === 0) return true;
      const allocMap = (s.allocation_id && batchMapByAllocId.get(s.allocation_id))
        || (fallbackPublishedAllocId ? batchMapByAllocId.get(fallbackPublishedAllocId) : null);
      if (allocMap && allocMap.get(Number(studentId)) === bNum) return true;
      return false;
    };

    const students = (batchFilter !== null && batchFilter !== undefined && batchFilter > 0)
      ? studentsAll.filter(st => sessions.some(s => isStudentEligibleForSession(st.student_id, s)))
      : studentsAll;

    // 8. Build CSV output
    const csvRows = [];

    // Header info rows
    csvRows.push(['KU COLLEGE OF ENGINEERING & TECHNOLOGY - ATTENDANCE REGISTER'].map(escapeCSV).join(','));
    csvRows.push([`Subject: ${assignment.subject_name} (${subject_code})`, `Branch: ${branch}`, `Semester: ${course_semester}`, `Academic Year: ${academic_year}`, ...(batchFilter ? [`Batch: Batch ${batchFilter}`] : [])].map(escapeCSV).join(','));
    csvRows.push([`Faculty: ${assignment.faculty_name || 'Course Faculty'}`, `Total Conducted Sessions: ${totalConducted}`].map(escapeCSV).join(','));
    csvRows.push([]); // blank line

    // Column Headers
    const headerCols = ['S.No', 'Roll Number', 'Student Name'];
    for (const s of sessions) {
      const batchTag = s.batch_number > 0 ? ` - B${s.batch_number}` : '';
      headerCols.push(`${s.displayDate} (S${s.session}${batchTag})`);
    }
    headerCols.push('Total Classes', 'Total Present', 'Total Absent', 'Attendance %');
    csvRows.push(headerCols.map(escapeCSV).join(','));

    // Student Data Rows
    const sessionPresentCounts = {};
    for (const s of sessions) {
      sessionPresentCounts[s.key] = 0;
    }

    students.forEach((st, idx) => {
      let stTotalConducted = 0;
      let totalPresent = 0;
      let totalAbsent = 0;
      let totalNcc = 0;
      let totalMedical = 0;
      const row = [String(idx + 1), st.roll_no || '', st.name || ''];

      for (const s of sessions) {
        if (!isStudentEligibleForSession(st.student_id, s)) {
          row.push('-');
          continue;
        }

        stTotalConducted += 1;
        const cellKey = `${st.student_id}__${s.key}`;
        const status = attendanceByStudentAndSession.get(cellKey) || 'ABSENT';

        if (status === 'PRESENT') {
          totalPresent += 1;
          sessionPresentCounts[s.key] += 1;
          row.push('P');
        } else if (status === 'NCC') {
          totalNcc += 1;
          sessionPresentCounts[s.key] += 1;
          row.push('NCC');
        } else if (status === 'MEDICAL') {
          totalMedical += 1;
          sessionPresentCounts[s.key] += 1;
          row.push('MED');
        } else if (status === 'ABSENT') {
          totalAbsent += 1;
          row.push('A');
        } else {
          row.push(status);
        }
      }

      // Institutional Policy: Present + NCC + Medical count towards attendance
      const totalAttended = totalPresent + totalNcc + totalMedical;
      const pct = stTotalConducted > 0 ? Math.round((totalAttended / stTotalConducted) * 100) : 0;
      row.push(String(stTotalConducted), String(totalPresent), String(totalAbsent), `${pct}%`);
      csvRows.push(row.map(escapeCSV).join(','));
    });

    // Summary row
    const summaryRow = ['', 'TOTAL PRESENT', ''];
    for (const s of sessions) {
      summaryRow.push(String(sessionPresentCounts[s.key] || 0));
    }
    summaryRow.push('', '', '', '');
    csvRows.push(summaryRow.map(escapeCSV).join(','));

    const csvContent = '\uFEFF' + csvRows.join('\r\n');
    const safeSubject = (subject_code || 'SUB').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `attendance_register_${safeSubject}_Sem${course_semester}.csv`;

    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      }
    });
  } catch (err) {
    const requestId = request.headers.get('x-request-id') || request.headers.get('x-correlation-id') || null;
    logger.error({ err, requestId, url: request.url }, 'Attendance Full Export CSV Error');
    return apiError('Failed to generate full attendance CSV export', 500);
  }
}

function escapeCSV(val) {
  if (val === null || val === undefined) return '""';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return `"${str}"`;
}
