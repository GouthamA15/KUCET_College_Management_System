import fs from 'fs';
import path from 'path';
import React from 'react';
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
  syllabusSubjects,
  labBatchAllocations,
  labBatchStudents
} from '@/db/schema';
import { eq, and, asc, desc, inArray, sql } from 'drizzle-orm';
import { branchCodes } from '@/lib/rollNumber';
import { buildBranchRollCondition, buildStudyYearCondition } from '@/lib/cohort-sql';
import { formatDate, formatDateTime } from '@/lib/date';
import { Clock } from '@/lib/clock';
import { pdf } from '@react-pdf/renderer';
import FullAttendanceExportPDF from '@/pdf/templates/FullAttendanceExportPDF';
import FullAttendanceSessionPDF from '@/pdf/templates/FullAttendanceSessionPDF';
import logger from '@/lib/logger';
import { z } from 'zod';

let cachedLogoDataUrl = null;
function getCachedLogoDataUrl() {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  const candidateLogoPaths = [
    path.join(process.cwd(), 'public/assets/ku-college-logo.png'),
    path.join(process.cwd(), 'public/assets/ku-logo.png')
  ];
  for (const logoPath of candidateLogoPaths) {
    if (fs.existsSync(/*turbopackIgnore: true*/ logoPath)) {
      const logoBuf = fs.readFileSync(/*turbopackIgnore: true*/ logoPath);
      cachedLogoDataUrl = `data:image/png;base64,${logoBuf.toString('base64')}`;
      break;
    }
  }
  return cachedLogoDataUrl;
}

const querySchema = z.object({
  assignment_id: z.preprocess(v => Number(v), z.number().int().positive()),
  format: z.enum(['overall', 'full']).optional().default('overall'),
  download: z.enum(['0', '1', 'true', 'false']).optional(),
  batch: z.preprocess(v => v !== undefined && v !== null && v !== '' ? Number(v) : null, z.number().int().min(0).max(2).optional().nullable()),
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
      format: searchParams.get('format') || undefined,
      download: searchParams.get('download') || undefined,
      batch: searchParams.get('batch'),
    });

    if (!parseResult.success) {
      return apiError(parseResult.error.errors?.[0]?.message || 'Invalid parameters', 400);
    }

    const { assignment_id, format, download, batch: batchFilter } = parseResult.data;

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

    // Resolve canonical subject category (Theory vs Practical / Laboratory)
    let queriedSubjectType = assignment.canonical_subject_type || null;
    if (!queriedSubjectType && typeof db?.query?.syllabusSubjects?.findFirst === 'function' && syllabusSubjects) {
      try {
        const subRow = await db.query.syllabusSubjects.findFirst({
          where: eq(syllabusSubjects.subject_code, subject_code)
        });
        queriedSubjectType = subRow?.subject_type || null;
      } catch (_subErr) {
        // Non-fatal fallback
      }
    }
    const normType = queriedSubjectType ? String(queriedSubjectType).trim().toLowerCase() : null;
    const sName = (assignment.subject_name || '').toLowerCase();
    const sCode = (subject_code || '').toUpperCase();
    const isLab = normType === 'lab' || (!normType && (sName.includes('lab') || sName.includes('practical') || sName.includes('laboratory') || sCode.endsWith('L')));
    const subjectCategory = isLab ? 'Practical / Laboratory' : 'Theory';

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

    // 3. Resolve canonical assignment ID for shared classes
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

    // 4. Query all committed attendance records for this assignment
    const attendanceRecordsRaw = await db.select({
      student_id: studentAttendance.student_id,
      roll_no: studentsTable.roll_no,
      name: studentsTable.name,
      date: sql`DATE_FORMAT(${studentAttendance.date}, '%Y-%m-%d')`,
      session: studentAttendance.session,
      session_id: studentAttendance.session_id,
      status: studentAttendance.status,
      submitted_at: studentAttendance.submitted_at,
      created_at: studentAttendance.created_at
    })
    .from(studentAttendance)
    .innerJoin(studentsTable, eq(studentAttendance.student_id, studentsTable.id))
    .where(eq(studentAttendance.assignment_id, targetAssignmentId))
    .orderBy(asc(studentAttendance.date), asc(studentAttendance.session), asc(studentsTable.roll_no));

    if (attendanceRecordsRaw.length === 0) {
      return apiError('No submitted attendance records found for this subject assignment.', 404);
    }

    // 5. Query session metadata (topic covered, batch_number, allocation_id, submission timestamp)
    const sessionRows = await db.select({
      id: attendanceSessions.id,
      date: sql`DATE_FORMAT(${attendanceSessions.attendance_date}, '%Y-%m-%d')`,
      session: attendanceSessions.session_number,
      batch_number: attendanceSessions.batch_number,
      allocation_id: attendanceSessions.allocation_id,
      topic_covered: attendanceSessions.topic_covered,
      submitted_at: attendanceSessions.submitted_at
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

    // 6. Identify distinct submitted sessions chronologically (preserving batch separation)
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
          topic_covered: metadata?.topic_covered || null,
          submitted_at: metadata?.submitted_at || record.submitted_at || record.created_at || null
        });
      }
    }

    const sessions = Array.from(sessionMap.values()).sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.session !== b.session) return a.session - b.session;
      return (a.batch_number || 0) - (b.batch_number || 0);
    });

    const totalConducted = sessions.length;
    const earliestSession = sessions[0];
    const latestSession = sessions[sessions.length - 1];
    const distinctDates = new Set(sessions.map(s => s.date));
    const distinctDatesCount = distinctDates.size;

    let reportPeriod = 'No Sessions Conducted';
    if (totalConducted === 1) {
      reportPeriod = `${earliestSession.displayDate} (Session S${earliestSession.session})`;
    } else if (totalConducted > 1) {
      if (distinctDatesCount === 1) {
        reportPeriod = `${earliestSession.displayDate} (${totalConducted} Sessions Conducted)`;
      } else {
        reportPeriod = `${earliestSession.displayDate} to ${latestSession.displayDate} (${totalConducted} Sessions / ${distinctDatesCount} Teaching Days)`;
      }
    }

    // 7. Resolve canonical student roster
    // Cohort active students + any student who has attendance rows in this assignment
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
          academic_offset_years: studentsTable.academic_offset_years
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
        logger.warn({ err: cohortErr }, 'Full Attendance Export: Error resolving cohort students, falling back to recorded students');
      }
    }

    // Ensure all students who have attendance recorded are included
    for (const record of attendanceRecords) {
      if (!studentMap.has(record.student_id)) {
        studentMap.set(record.student_id, {
          student_id: record.student_id,
          roll_no: record.roll_no,
          name: record.name
        });
      }
    }

    // Sort all students canonically by roll_no
    const studentsAll = Array.from(studentMap.values()).sort((a, b) =>
      (a.roll_no || '').localeCompare(b.roll_no || '')
    );

    // 8. Build batch-aware attendance matrix & statistics
    const attendanceByStudentAndSession = new Map();
    for (const record of attendanceRecords) {
      const batchNum = Number(record.batch_number) || 0;
      const sKey = record.session_id
        ? `sid_${record.session_id}`
        : `${record.date}__${record.session}__B${batchNum}`;
      const cellKey = `${record.student_id}__${sKey}`;
      attendanceByStudentAndSession.set(cellKey, record.status);
    }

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

    const sessionStats = {};
    for (const s of sessions) {
      sessionStats[s.key] = {
        presentCount: 0,
        absentCount: 0,
        nccCount: 0,
        medicalCount: 0,
        eligibleCount: 0,
        percentage: 0
      };
    }

    let grandTotalPresents = 0;
    let grandTotalNcc = 0;
    let grandTotalMedical = 0;
    let _grandTotalAbsents = 0;
    let grandEligibleConducted = 0;

    const formattedStudents = students.map(st => {
      const records = {};
      let stTotalConducted = 0;
      let totalPresent = 0;
      let totalAbsent = 0;
      let totalNcc = 0;
      let totalMedical = 0;

      for (const s of sessions) {
        if (!isStudentEligibleForSession(st.student_id, s)) {
          records[s.key] = null;
          continue;
        }

        stTotalConducted += 1;
        grandEligibleConducted += 1;
        sessionStats[s.key].eligibleCount += 1;

        const cellKey = `${st.student_id}__${s.key}`;
        const status = attendanceByStudentAndSession.get(cellKey) || 'ABSENT';
        records[s.key] = status;

        if (status === 'PRESENT') {
          totalPresent += 1;
          sessionStats[s.key].presentCount = (sessionStats[s.key].presentCount || 0) + 1;
          grandTotalPresents += 1;
        } else if (status === 'NCC') {
          totalNcc += 1;
          sessionStats[s.key].nccCount = (sessionStats[s.key].nccCount || 0) + 1;
          grandTotalNcc += 1;
        } else if (status === 'MEDICAL') {
          totalMedical += 1;
          sessionStats[s.key].medicalCount = (sessionStats[s.key].medicalCount || 0) + 1;
          grandTotalMedical += 1;
        } else {
          totalAbsent += 1;
          sessionStats[s.key].absentCount = (sessionStats[s.key].absentCount || 0) + 1;
          _grandTotalAbsents += 1;
        }
      }

      // Institutional Policy: Present, NCC, and Medical receive attendance credit
      const totalAttended = totalPresent + totalNcc + totalMedical;
      const percentage = stTotalConducted > 0 ? Math.round((totalAttended / stTotalConducted) * 100) : 0;

      return {
        ...st,
        records,
        totalConducted: stTotalConducted,
        totalPresent,
        totalAbsent,
        totalNcc,
        totalMedical,
        totalAttended,
        percentage
      };
    });

    for (const s of sessions) {
      const totalInSession = sessionStats[s.key].eligibleCount || 0;
      const sessionAttended = (sessionStats[s.key].presentCount || 0) + 
                              (sessionStats[s.key].nccCount || 0) + 
                              (sessionStats[s.key].medicalCount || 0);
      sessionStats[s.key].percentage = totalInSession > 0
        ? Math.round((sessionAttended / totalInSession) * 100)
        : 0;
    }

    const grandTotalAttended = grandTotalPresents + grandTotalNcc + grandTotalMedical;
    const overallPercentage = grandEligibleConducted > 0
      ? Math.round((grandTotalAttended / grandEligibleConducted) * 100)
      : 0;

    const generationTimestamp = formatDateTime(Clock.now(request));

    // 9. Institutional Logo (In-Memory Cached Base64 data URI)
    const logoDataUrl = getCachedLogoDataUrl();

    // 10. Generate PDF (overall = portrait summary, full = session-wise horizontal S1..Sn)
    const TemplateComponent = format === 'full' ? FullAttendanceSessionPDF : FullAttendanceExportPDF;
    const pdfBuffer = await pdf(
      React.createElement(TemplateComponent, {
        logoUrl: logoDataUrl,
        collegeName: 'KU College of Engineering & Technology',
        universityName: 'Kakatiya University Campus, Warangal – 506009',
        branch,
        semester: course_semester,
        subjectCode: subject_code,
        subjectName: assignment.subject_name,
        academicYear: academic_year,
        facultyName: assignment.faculty_name || user.full_name || user.email || 'Course Faculty',
        generationTimestamp,
        reportPeriod,
        totalConducted,
        distinctDatesCount,
        overallPercentage,
        subjectCategory,
        isLab,
        sessions,
        students: formattedStudents,
        sessionStats
      })
    ).toBuffer();

    const safeSubject = (subject_code || 'SUB').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeBranch = (branch || 'BRANCH').replace(/[^a-zA-Z0-9_-]/g, '_');
    const prefix = format === 'full' ? 'full_attendance' : 'overall_attendance';
    const filename = `${prefix}_${safeSubject}_${safeBranch}_Sem${course_semester}.pdf`;
    const disposition = download === '1' || download === 'true' ? 'attachment' : 'inline';

    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${disposition}; filename="${filename}"`,
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      }
    });
  } catch (err) {
    const requestId = request.headers.get('x-request-id') || request.headers.get('x-correlation-id') || null;
    logger.error({ err, requestId, url: request.url }, 'Attendance Full Export PDF Error');
    return apiError('Failed to generate full attendance PDF export', 500);
  }
}
