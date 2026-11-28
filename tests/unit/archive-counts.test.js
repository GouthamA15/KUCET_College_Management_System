import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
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

describe('BUG-02: Archive Statistics Deduplication & Synthetic SQLite Verification Suite', () => {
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

    // Seed an isolated in-memory SQLite relational database matching MySQL operational + archive identities
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE students (
        id INTEGER PRIMARY KEY,
        roll_no TEXT NOT NULL,
        is_archived INTEGER NOT NULL
      );
      CREATE TABLE archive_students (
        id INTEGER PRIMARY KEY,
        original_student_id INTEGER NOT NULL,
        roll_no TEXT NOT NULL,
        batch_year INTEGER
      );
      CREATE TABLE student_attendance (
        id INTEGER PRIMARY KEY,
        student_id INTEGER NOT NULL,
        assignment_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        session INTEGER NOT NULL,
        is_archived INTEGER NOT NULL
      );
      CREATE TABLE archive_student_attendance (
        id INTEGER PRIMARY KEY,
        student_id INTEGER NOT NULL,
        assignment_id INTEGER NOT NULL,
        academic_year TEXT NOT NULL,
        date TEXT NOT NULL,
        session INTEGER NOT NULL
      );

      -- STUDENTS FIXTURES:
      -- 1. Active student (not archived) -> excluded
      INSERT INTO students VALUES (1, '24KU0501', 0);
      -- 2. Disjoint logically archived student (only in students) -> +1
      INSERT INTO students VALUES (2, '22KU0502', 1);
      -- 3. Overlapping archived student (in BOTH students AND archive_students, different case/spaces) -> +1 (NOT +2)
      INSERT INTO students VALUES (3, '21KU0503', 1);
      INSERT INTO archive_students VALUES (10, 3, ' 21ku0503 ', 2021);
      -- 4. Disjoint legacy archived student across another batch (only in archive_students) -> +1
      INSERT INTO archive_students VALUES (11, 99, '20KU0504', 2020);
      -- 5. Restored student (active in students, orphan snapshot in archive_students) -> excluded from archived count!
      INSERT INTO students VALUES (5, '23KU0505', 0);
      INSERT INTO archive_students VALUES (12, 5, '23KU0505', 2023);

      -- ATTENDANCE FIXTURES (identity: assignment_id, student_id, date, session):
      -- A. Overlapping record (logical + legacy copy of exact same slot) -> +1 (NOT +2)
      INSERT INTO student_attendance VALUES (100, 3, 10, '2023-09-01', 1, 1);
      INSERT INTO archive_student_attendance VALUES (200, 3, 10, '2023-24', '2023-09-01', 1);
      -- B. Same student, same date, DIFFERENT session on same assignment -> +1 (distinct)
      INSERT INTO student_attendance VALUES (101, 3, 10, '2023-09-01', 2, 1);
      -- C. Cross-academic-year record for SAME student (2024-25 assignment_id=20) -> +1 (distinct)
      INSERT INTO archive_student_attendance VALUES (201, 3, 20, '2024-25', '2024-09-01', 1);
      -- D. Disjoint legacy-only record from 2022-23 -> +1
      INSERT INTO archive_student_attendance VALUES (202, 99, 5, '2022-23', '2022-10-12', 1);
      -- E. Active (non-archived) attendance record for active student -> excluded
      INSERT INTO student_attendance VALUES (102, 1, 30, '2025-10-01', 1, 0);
      -- F. Restored attendance record (active in operational table, orphan row in archive) -> excluded from archived count
      INSERT INTO student_attendance VALUES (103, 5, 15, '2024-02-10', 1, 0);
      INSERT INTO archive_student_attendance VALUES (203, 5, 15, '2023-24', '2024-02-10', 1);
    `);

    const studentRes = sqlite.prepare(studentsUnionSql).get();
    const attendanceRes = sqlite.prepare(attendanceUnionSql).get();

    // Expected distinct archived students: 22KU0502 (disjoint logical), 21KU0503 (overlapping collapsed to 1), 20KU0504 (disjoint legacy) = 3
    expect(Number(studentRes.count)).toBe(3);

    // Expected distinct archived attendance slots: A (collapsed to 1) + B + C + D = 4
    expect(Number(attendanceRes.count)).toBe(4);

    sqlite.close();
  });
});
