import { describe, it, expect } from 'vitest';
import {
  aggregateStudentAttendanceBoard,
  computePercentage,
  resolveCanonicalAssignments,
} from '@/services/attendance/PublicAttendanceBoardService';

describe('PublicAttendanceBoardService aggregation', () => {
  it('computes percentages rounded to 1 decimal and returns null for 0 conducted', () => {
    expect(computePercentage(0, 0)).toBeNull();
    expect(computePercentage(3, 4)).toBe(75);
    expect(computePercentage(2, 3)).toBe(66.7);
  });

  it('deduplicates co-teaching assignments using earliest created_at as canonical', () => {
    const assignments = [
      { id: 2, subject_code: 'CS101', branch: 'CSE', course_semester: 3, academic_year: '2026-2027', created_at: '2026-07-05T00:00:00Z' },
      { id: 1, subject_code: 'CS101', branch: 'CSE', course_semester: 3, academic_year: '2026-2027', created_at: '2026-07-01T00:00:00Z' },
    ];
    const { assignmentToCanonicalId } = resolveCanonicalAssignments(assignments);
    expect(assignmentToCanonicalId.get(1)).toBe(1);
    expect(assignmentToCanonicalId.get(2)).toBe(1);
  });

  it('enforces finalized sessions only, theory/lab split, missing rows in denominator, NCC/MEDICAL attended, batch eligibility, and strict <75% warning', () => {
    const rosterStudents = [
      { id: 1, roll_no: '24567T0901', name: 'Alice', branch: 'CSE' },
      { id: 2, roll_no: '24567T0902', name: 'Bob', branch: 'CSE' },
    ];

    const assignments = [
      { id: 10, subject_code: 'CS301', branch: 'CSE', course_semester: 3, academic_year: '2026-2027', created_at: '2026-07-01' },
      { id: 11, subject_code: 'CS301', branch: 'CSE', course_semester: 3, academic_year: '2026-2027', created_at: '2026-07-02' }, // co-teacher duplicate
      { id: 20, subject_code: 'CS301L', branch: 'CSE', course_semester: 3, academic_year: '2026-2027', created_at: '2026-07-01' },
    ];

    const subjectTypeByCode = new Map([
      ['CS301', 'theory'],
      ['CS301L', 'lab'],
    ]);

    const sessions = [
      // Finalized theory sessions (3 unique; s102 duplicates s101 via co-teacher assignment 11)
      { id: 101, assignment_id: 10, attendance_date: '2026-08-01', session_number: 1, batch_number: 0, submitted_at: '2026-08-01T10:00:00Z' },
      { id: 102, assignment_id: 11, attendance_date: '2026-08-01', session_number: 1, batch_number: 0, submitted_at: '2026-08-01T10:05:00Z' },
      { id: 103, assignment_id: 10, attendance_date: '2026-08-02', session_number: 1, batch_number: 0, submitted_at: '2026-08-02T10:00:00Z' },
      { id: 104, assignment_id: 10, attendance_date: '2026-08-03', session_number: 1, batch_number: 0, submitted_at: '2026-08-03T10:00:00Z' },
      // Unsubmitted theory session — MUST be ignored
      { id: 105, assignment_id: 10, attendance_date: '2026-08-04', session_number: 1, batch_number: 0, submitted_at: null },
      // Lab Batch 1 session (only Alice) & Batch 2 session (only Bob)
      { id: 201, assignment_id: 20, attendance_date: '2026-08-01', session_number: 2, batch_number: 1, allocation_id: 50, submitted_at: '2026-08-01T14:00:00Z' },
      { id: 202, assignment_id: 20, attendance_date: '2026-08-02', session_number: 2, batch_number: 2, allocation_id: 50, submitted_at: '2026-08-02T14:00:00Z' },
    ];

    const batchByAllocationStudent = new Map([
      ['50__1', 1], // Alice -> Batch 1
      ['50__2', 2], // Bob -> Batch 2
    ]);

    const attendanceRows = [
      // Alice: PRESENT, NCC, (missing row for s104 -> counted in denominator!), Lab Batch 1 MEDICAL
      // => Theory 2/3, Lab 1/1 => Overall 3/4 = 75.0% (NO warning!)
      { student_id: 1, session_id: 101, assignment_id: 10, date: '2026-08-01', session: 1, status: 'PRESENT' },
      { student_id: 1, session_id: 103, assignment_id: 10, date: '2026-08-02', session: 1, status: 'NCC' },
      { student_id: 1, session_id: 201, assignment_id: 20, date: '2026-08-01', session: 2, status: 'MEDICAL' },

      // Bob: PRESENT, ABSENT, ABSENT, Lab Batch 2 PRESENT
      // => Theory 1/3, Lab 1/1 => Overall 2/4 = 50.0% (WARNING!)
      { student_id: 2, session_id: 101, assignment_id: 10, date: '2026-08-01', session: 1, status: 'PRESENT' },
      { student_id: 2, session_id: 103, assignment_id: 10, date: '2026-08-02', session: 1, status: 'ABSENT' },
      { student_id: 2, session_id: 104, assignment_id: 10, date: '2026-08-03', session: 1, status: 'ABSENT' },
      { student_id: 2, session_id: 202, assignment_id: 20, date: '2026-08-02', session: 2, status: 'PRESENT' },
    ];

    const result = aggregateStudentAttendanceBoard({
      rosterStudents,
      assignments,
      subjectTypeByCode,
      sessions,
      attendanceRows,
      batchByAllocationStudent,
      batchBySubjectStudent: new Map(),
    });

    expect(result).toHaveLength(2);

    const alice = result[0];
    expect(alice.roll_no).toBe('24567T0901');
    expect(alice.theory_conducted).toBe(3);
    expect(alice.theory_attended).toBe(2);
    expect(alice.lab_conducted).toBe(1);
    expect(alice.lab_attended).toBe(1);
    expect(alice.overall_conducted).toBe(4);
    expect(alice.overall_attended).toBe(3);
    expect(alice.overall_percentage).toBe(75);
    expect(alice.total_absent).toBe(1);
    expect(alice.low_attendance_warning).toBe(false); // Exactly 75% MUST NOT warn

    // PII minimization: no internal id
    expect(alice.id).toBeUndefined();
    expect(alice.email).toBeUndefined();
    expect(alice.mobile).toBeUndefined();

    const bob = result[1];
    expect(bob.roll_no).toBe('24567T0902');
    expect(bob.theory_conducted).toBe(3);
    expect(bob.theory_attended).toBe(1);
    expect(bob.lab_conducted).toBe(1);
    expect(bob.lab_attended).toBe(1);
    expect(bob.overall_conducted).toBe(4);
    expect(bob.overall_attended).toBe(2);
    expect(bob.overall_percentage).toBe(50);
    expect(bob.total_absent).toBe(2);
    expect(bob.low_attendance_warning).toBe(true); // Below 75% warns
  });
});
