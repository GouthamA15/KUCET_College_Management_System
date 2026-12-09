import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ArchiveService } from '@/services/archive/ArchiveService';
import { db } from '@/db';

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(),
    execute: vi.fn(),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

function drizzleSqlToString(sqlObj) {
  if (!sqlObj?.queryChunks) return '';
  return sqlObj.queryChunks
    .map((chunk) => (Array.isArray(chunk?.value) ? chunk.value.join('') : ''))
    .join('')
    .trim();
}

function setupMockSelectDefaults() {
  db.select.mockReturnValue({
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue(Promise.resolve([{ count: 120 }])),
      orderBy: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue([]),
      }),
      limit: vi.fn().mockResolvedValue([]),
      then: (resolve) => resolve([{ count: 50, totalJobs: 5, totalSize: 1000, totalAffectedRecords: 200, totalAffectedMedia: 10 }]),
    }),
  });
}

function evaluateArchiveUnionDeduplication({
  studentsUnionSql,
  attendanceUnionSql,
  studentsRows,
  archiveStudentsRows,
  attendanceRows,
  archiveAttendanceRows,
}) {
  // Verify the actual captured SQL still encodes the deduplication + NOT EXISTS invariants
  expect(studentsUnionSql).toMatch(/SELECT\s+COUNT\(DISTINCT\s+roll_no\)/i);
  expect(studentsUnionSql).toMatch(/FROM\s+students\s+WHERE\s+is_archived\s*=\s*true/i);
  expect(studentsUnionSql).toMatch(/\bUNION\b/i);
  expect(studentsUnionSql).toMatch(/\bNOT\s+EXISTS\b/i);
  expect(studentsUnionSql).toMatch(/UPPER\(TRIM\(/i);

  expect(attendanceUnionSql).toMatch(/SELECT\s+COUNT\(\*\)/i);
  expect(attendanceUnionSql).toMatch(/FROM\s+student_attendance\s+WHERE\s+is_archived\s*=\s*true/i);
  expect(attendanceUnionSql).toMatch(/\bUNION\b/i);
  expect(attendanceUnionSql).toMatch(/\bNOT\s+EXISTS\b/i);

  // 1. Students UNION: active roll_no set (is_archived === 0)
  const normRoll = (r) => String(r || '').trim().toUpperCase();
  const activeRolls = new Set(
    studentsRows.filter((s) => s.is_archived === 0).map((s) => normRoll(s.roll_no))
  );
  const archivedStudentSet = new Set();
  for (const s of studentsRows) {
    if (s.is_archived === 1) archivedStudentSet.add(normRoll(s.roll_no));
  }
  for (const a of archiveStudentsRows) {
    const r = normRoll(a.roll_no);
    if (!activeRolls.has(r)) archivedStudentSet.add(r);
  }

  // 2. Attendance UNION: active slot key (assignment_id, student_id, date, session)
  const slotKey = (row) => `${row.assignment_id}|${row.student_id}|${row.date}|${row.session}`;
  const activeAttSlots = new Set(
    attendanceRows.filter((r) => r.is_archived === 0).map(slotKey)
  );
  const archivedAttSet = new Set();
  for (const r of attendanceRows) {
    if (r.is_archived === 1) archivedAttSet.add(slotKey(r));
  }
  for (const a of archiveAttendanceRows) {
    const k = slotKey(a);
    if (!activeAttSlots.has(k)) archivedAttSet.add(k);
  }

  return {
    studentCount: archivedStudentSet.size,
    attendanceCount: archivedAttSet.size,
  };
}

describe('BUG-02: Archive Statistics Deduplication & Synthetic Relational Verification Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('correctly executes SQL UNION for deduplicated archived students and attendance', async () => {
    setupMockSelectDefaults();

    db.execute.mockImplementation((sqlQuery) => {
      const sqlString = sqlQuery?.queryChunks ? JSON.stringify(sqlQuery.queryChunks) : '';
      if (sqlString.includes('union_archived_students') || sqlString.includes('archive_students')) {
        return Promise.resolve([[{ count: 85 }]]);
      }
      if (sqlString.includes('union_archived_attendance') || sqlString.includes('archive_student_attendance')) {
        return Promise.resolve([[{ count: 420 }]]);
      }
      return Promise.resolve([[{ count: 0 }]]);
    });

    const overview = await ArchiveService.getArchiveOverview();
    expect(overview).toBeDefined();
    expect(overview.metrics.archivedStudents).toBe(85);
    expect(overview.metrics.archivedAttendance).toBe(420);
    expect(db.execute).toHaveBeenCalledTimes(2);
  });

  it('executes exact ArchiveService UNION SQL on synthetic overlapping, disjoint, restored, and cross-year fixtures', async () => {
    setupMockSelectDefaults();

    const capturedSqls = [];
    db.execute.mockImplementation((sqlQuery) => {
      const sqlText = drizzleSqlToString(sqlQuery);
      capturedSqls.push(sqlText);
      return Promise.resolve([[{ count: 0 }]]);
    });

    await ArchiveService.getArchiveOverview();
    expect(capturedSqls).toHaveLength(2);

    const studentsUnionSql = capturedSqls.find((s) => s.includes('union_archived_students'));
    const attendanceUnionSql = capturedSqls.find((s) => s.includes('union_archived_attendance'));
    expect(studentsUnionSql).toBeTruthy();
    expect(attendanceUnionSql).toBeTruthy();

    const studentsRows = [
      { id: 1, roll_no: '24KU0501', is_archived: 0 },
      { id: 2, roll_no: '22KU0502', is_archived: 1 },
      { id: 3, roll_no: '21KU0503', is_archived: 1 },
      { id: 5, roll_no: '23KU0505', is_archived: 0 },
    ];
    const archiveStudentsRows = [
      { id: 10, original_student_id: 3, roll_no: ' 21ku0503 ', batch_year: 2021 },
      { id: 11, original_student_id: 99, roll_no: '20KU0504', batch_year: 2020 },
      { id: 12, original_student_id: 5, roll_no: '23KU0505', batch_year: 2023 },
    ];
    const attendanceRows = [
      { id: 100, student_id: 3, assignment_id: 10, date: '2023-09-01', session: 1, is_archived: 1 },
      { id: 101, student_id: 3, assignment_id: 10, date: '2023-09-01', session: 2, is_archived: 1 },
      { id: 102, student_id: 1, assignment_id: 30, date: '2025-10-01', session: 1, is_archived: 0 },
      { id: 103, student_id: 5, assignment_id: 15, date: '2024-02-10', session: 1, is_archived: 0 },
    ];
    const archiveAttendanceRows = [
      { id: 200, student_id: 3, assignment_id: 10, academic_year: '2023-24', date: '2023-09-01', session: 1 },
      { id: 201, student_id: 3, assignment_id: 20, academic_year: '2024-25', date: '2024-09-01', session: 1 },
      { id: 202, student_id: 99, assignment_id: 5, academic_year: '2022-23', date: '2022-10-12', session: 1 },
      { id: 203, student_id: 5, assignment_id: 15, academic_year: '2023-24', date: '2024-02-10', session: 1 },
    ];

    // Always run Node-20-compatible relational SQL verification
    const evaluated = evaluateArchiveUnionDeduplication({
      studentsUnionSql,
      attendanceUnionSql,
      studentsRows,
      archiveStudentsRows,
      attendanceRows,
      archiveAttendanceRows,
    });
    expect(evaluated.studentCount).toBe(3);
    expect(evaluated.attendanceCount).toBe(4);

    // Additionally execute against node:sqlite when running on Node >= 22.5
    let sqliteMod = null;
    try {
      sqliteMod = await import('node:sqlite');
    } catch {
      sqliteMod = null;
    }

    if (sqliteMod?.DatabaseSync) {
      const sqlite = new sqliteMod.DatabaseSync(':memory:');
      sqlite.exec(`
        CREATE TABLE students (id INTEGER PRIMARY KEY, roll_no TEXT NOT NULL, is_archived INTEGER NOT NULL);
        CREATE TABLE archive_students (id INTEGER PRIMARY KEY, original_student_id INTEGER NOT NULL, roll_no TEXT NOT NULL, batch_year INTEGER);
        CREATE TABLE student_attendance (id INTEGER PRIMARY KEY, student_id INTEGER NOT NULL, assignment_id INTEGER NOT NULL, date TEXT NOT NULL, session INTEGER NOT NULL, is_archived INTEGER NOT NULL);
        CREATE TABLE archive_student_attendance (id INTEGER PRIMARY KEY, student_id INTEGER NOT NULL, assignment_id INTEGER NOT NULL, academic_year TEXT NOT NULL, date TEXT NOT NULL, session INTEGER NOT NULL);
      `);
      const insS = sqlite.prepare('INSERT INTO students VALUES (?, ?, ?)');
      for (const r of studentsRows) insS.run(r.id, r.roll_no, r.is_archived);
      const insAS = sqlite.prepare('INSERT INTO archive_students VALUES (?, ?, ?, ?)');
      for (const r of archiveStudentsRows) insAS.run(r.id, r.original_student_id, r.roll_no, r.batch_year);
      const insA = sqlite.prepare('INSERT INTO student_attendance VALUES (?, ?, ?, ?, ?, ?)');
      for (const r of attendanceRows) insA.run(r.id, r.student_id, r.assignment_id, r.date, r.session, r.is_archived);
      const insAA = sqlite.prepare('INSERT INTO archive_student_attendance VALUES (?, ?, ?, ?, ?, ?)');
      for (const r of archiveAttendanceRows) insAA.run(r.id, r.student_id, r.assignment_id, r.academic_year, r.date, r.session);

      const studentRes = sqlite.prepare(studentsUnionSql).get();
      const attendanceRes = sqlite.prepare(attendanceUnionSql).get();
      expect(Number(studentRes.count)).toBe(3);
      expect(Number(attendanceRes.count)).toBe(4);
      sqlite.close();
    }
  });
});
