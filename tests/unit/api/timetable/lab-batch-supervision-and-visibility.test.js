import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

const mocks = vi.hoisted(() => ({
  mockUser: null,
  dbSelectQueue: [],
  dbInsertCalls: [],
  dbUpdateCalls: [],
  dbDeleteCalls: [],
  lastStudentTimetableWhere: null,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockReturnValue({
    get: vi.fn().mockReturnValue(null),
    getAll: vi.fn().mockReturnValue([]),
  }),
  headers: vi.fn().mockReturnValue({ get: vi.fn() }),
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    runWithContext: vi.fn((ctx, fn) => fn()),
  },
}));

vi.mock('@/lib/academic-utils', () => ({
  calculateYearAndSemesterAsync: vi.fn().mockResolvedValue({ year: 1, semester: 1 }),
}));

vi.mock('@/services/FacultyService', () => ({
  FacultyService: {
    getCurrentAcademicYear: vi.fn().mockResolvedValue('2026-27'),
  },
}));

vi.mock('@/lib/api-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getAuthUser: vi.fn(async () => mocks.mockUser),
    wrapHandler: (optionsOrHandler) => {
      const opts = typeof optionsOrHandler === 'object' ? optionsOrHandler : {};
      const handler = opts.handler || optionsOrHandler;
      return async (req, context = {}) => {
        const user = mocks.mockUser;
        if (!user) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }
        const result = await handler(req, { user, context });
        if (result instanceof Response) return result;
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };
    },
  };
});

function makeSelectChain(resultPromise) {
  const p = Promise.resolve(resultPromise);
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: (arg) => {
      mocks.lastStudentTimetableWhere = arg;
      return chain;
    },
    limit: () => p,
    then: (res, rej) => p.then(res, rej),
  };
  return chain;
}

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(() => makeSelectChain(mocks.dbSelectQueue.shift() ?? [])),
    insert: vi.fn((table) => ({
      values: vi.fn((vals) => {
        mocks.dbInsertCalls.push({ table: table?.[Symbol.for('drizzle:Name')], vals });
        return Promise.resolve([{ insertId: 901 }]);
      }),
    })),
    update: vi.fn((table) => ({
      set: vi.fn((vals) => ({
        where: vi.fn(() => {
          mocks.dbUpdateCalls.push({ table: table?.[Symbol.for('drizzle:Name')], vals });
          return Promise.resolve([{ affectedRows: 1 }]);
        }),
      })),
    })),
    delete: vi.fn((table) => ({
      where: vi.fn(() => {
        mocks.dbDeleteCalls.push({ table: table?.[Symbol.for('drizzle:Name')] });
        return Promise.resolve([{ affectedRows: 1 }]);
      }),
    })),
    query: {
      syllabusSubjects: { findFirst: vi.fn().mockResolvedValue({ subject_type: 'lab' }) },
      students: { findMany: vi.fn().mockResolvedValue([]) },
    },
  },
}));

import { POST as postTimetableEntry } from '@/app/api/staff/hod/timetable-instances/[id]/entries/route';
import { GET as getStudentTimetable } from '@/app/api/student/timetable/route';

describe('Phase 13.3 — Practical Timetable Concurrent Batch Supervision & Student Visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbSelectQueue.length = 0;
    mocks.dbInsertCalls.length = 0;
    mocks.dbUpdateCalls.length = 0;
    mocks.dbDeleteCalls.length = 0;
    mocks.lastStudentTimetableWhere = null;
  });

  const eceInstance = {
    id: 10,
    branch: 'ECE',
    semester: 1,
    academic_year: '2026-27',
    status: 'DRAFT',
  };

  it('Same faculty + same lab room supervising Batch 1 and Batch 2 concurrently in the same period is ALLOWED', async () => {
    mocks.mockUser = { id: 1, role: 'faculty', is_hod: true, branch: 'ECE', hod_department_code: 'ECE' };

    // When saving Batch 2 concurrently with existing Batch 1 (same faculty_id 10, same LAB-A, same ESC103L),
    // the route filters out same-cohort otherBatch rows rather than throwing Faculty/Room Conflict.
    mocks.dbSelectQueue.push(
      [eceInstance], // timetableInstances lookup
      [{ id: 10 }],   // activeFaculty check
      [],             // existingSlot lookup for (day, period, batch 2)
      [
        {
          id: 500,
          subject_code: 'ESC103L',
          subject_name: 'PPS Lab',
          branch: 'ECE',
          semester: 1,
          academic_year: '2026-27',
          batch_number: 1,
        },
      ], // faculty conflict query returns only same-cohort Batch 1 -> allowed
      [
        {
          id: 500,
          subject_code: 'ESC103L',
          branch: 'ECE',
          semester: 1,
          academic_year: '2026-27',
          batch_number: 1,
        },
      ]  // room conflict query returns only same-cohort Batch 1 -> allowed
    );

    const req = new Request('http://localhost:3000/api/staff/hod/timetable-instances/10/entries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        day_of_week: 'MON',
        period_number: 1,
        batch_number: 2,
        subject_code: 'ESC103L',
        faculty_id: 10,
        room_no: 'LAB-A',
      }),
    });

    const res = await postTimetableEntry(req, { params: Promise.resolve({ id: '10' }) });
    expect(res.status).toBe(200);
    expect(mocks.dbInsertCalls.some((c) => c.table === 'branch_timetable' && c.vals.batch_number === 2)).toBe(true);
  });

  it('Same faculty supervising an unrelated subject or different class in the same period is REJECTED (400)', async () => {
    mocks.mockUser = { id: 1, role: 'faculty', is_hod: true, branch: 'ECE', hod_department_code: 'ECE' };

    mocks.dbSelectQueue.push(
      [eceInstance],
      [{ id: 10 }],
      [],
      [
        {
          id: 600,
          subject_code: 'CS102L',
          subject_name: 'Data Structures Lab',
          branch: 'CSE',
          semester: 1,
          academic_year: '2026-27',
          batch_number: 1,
        },
      ]
    );

    const req = new Request('http://localhost:3000/api/staff/hod/timetable-instances/10/entries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        day_of_week: 'MON',
        period_number: 1,
        batch_number: 2,
        subject_code: 'ESC103L',
        faculty_id: 10,
        room_no: 'LAB-A',
      }),
    });

    const res = await postTimetableEntry(req, { params: Promise.resolve({ id: '10' }) });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('Faculty Conflict');
  });

  it('Same lab room booked by another subject or Whole Class in the same period is REJECTED (400)', async () => {
    mocks.mockUser = { id: 1, role: 'faculty', is_hod: true, branch: 'ECE', hod_department_code: 'ECE' };

    mocks.dbSelectQueue.push(
      [eceInstance],
      [{ id: 11 }],
      [],
      [], // no faculty conflict for faculty 11
      [
        {
          id: 700,
          subject_code: 'EC109L',
          branch: 'ECE',
          semester: 1,
          academic_year: '2026-27',
          batch_number: 1,
        },
      ] // different subject booked in LAB-A
    );

    const req = new Request('http://localhost:3000/api/staff/hod/timetable-instances/10/entries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        day_of_week: 'MON',
        period_number: 1,
        batch_number: 2,
        subject_code: 'ESC103L',
        faculty_id: 11,
        room_no: 'LAB-A',
      }),
    });

    const res = await postTimetableEntry(req, { params: Promise.resolve({ id: '10' }) });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('Room Conflict');
  });

  it('Separate faculties for Batch 1 and Batch 2 are ALLOWED cleanly', async () => {
    mocks.mockUser = { id: 1, role: 'faculty', is_hod: true, branch: 'ECE', hod_department_code: 'ECE' };

    mocks.dbSelectQueue.push(
      [eceInstance],
      [{ id: 12 }],
      [],
      [],
      []
    );

    const req = new Request('http://localhost:3000/api/staff/hod/timetable-instances/10/entries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        day_of_week: 'TUE',
        period_number: 3,
        batch_number: 2,
        subject_code: 'ESC103L',
        faculty_id: 12,
        room_no: 'LAB-B',
      }),
    });

    const res = await postTimetableEntry(req, { params: Promise.resolve({ id: '10' }) });
    expect(res.status).toBe(200);
    expect(mocks.dbInsertCalls.some((c) => c.table === 'branch_timetable' && c.vals.faculty_id === 12)).toBe(true);
  });

  it('Student timetable scopes EXISTS batch lookup strictly to active academic_year, branch, semester, subject_code and PUBLISHED status', async () => {
    mocks.mockUser = { id: 101, student_id: 101, role: 'student', roll_no: '26567T1501' };

    mocks.dbSelectQueue.push([
      {
        day_of_week: 'MON',
        period_number: 1,
        batch_number: 1,
        subject_code: 'ESC103L',
        room_no: 'LAB-A',
        display_name: 'PPS Lab (Batch 1)',
        faculty_name: 'Dr. Lab',
      },
    ]);

    const res = await getStudentTimetable(new Request('http://localhost:3000/api/student/timetable'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toHaveLength(1);
    expect(json.data[0].batch_number).toBe(1);

    const dialect = new MySqlDialect();
    const compiled = dialect.sqlToQuery(mocks.lastStudentTimetableWhere);
    expect(compiled.sql).toContain('lba.academic_year =');
    expect(compiled.sql).toContain('lba.branch =');
    expect(compiled.sql).toContain('lba.semester =');
    expect(compiled.sql).toContain('lba.subject_code =');
    expect(compiled.sql).toContain("lba.status = 'PUBLISHED'");
    expect(compiled.params).toContain(101);
    expect(compiled.params).toContain('2026-27');
    expect(compiled.params).toContain('ECE');
    expect(compiled.params).toContain(1);
  });
});
