import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { GET } from '@/app/api/student/timetable/route';
import { getAuthUser } from '@/lib/api-utils';
import { verifyJwt } from '@/lib/auth';
import { db } from '@/db';
import { cookies, headers } from 'next/headers';

let capturedWhereArg = null;

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
  headers: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyJwt: vi.fn(),
}));

vi.mock('@/lib/academic-utils', () => ({
  calculateYearAndSemesterAsync: vi.fn().mockResolvedValue({ year: 1, semester: 1 }),
}));

vi.mock('@/services/FacultyService', () => ({
  FacultyService: {
    getCurrentAcademicYear: vi.fn().mockResolvedValue('2026-27'),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    runWithContext: vi.fn((ctx, fn) => fn()),
  },
}));

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn().mockReturnValue({
        innerJoin: vi.fn().mockReturnValue({
          leftJoin: vi.fn().mockReturnValue({
            leftJoin: vi.fn().mockReturnValue({
              where: vi.fn(async (whereClause) => {
                capturedWhereArg = whereClause;
                return [
                  {
                    day_of_week: 'MON',
                    period_number: 1,
                    batch_number: 0,
                    subject_code: 'CE101',
                    room_no: '101',
                    display_name: 'Engineering Mechanics',
                    faculty_name: 'Dr. Rao',
                  },
                ];
              }),
            }),
          }),
        }),
      }),
    })),
    query: {
      students: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
      },
    },
  },
}));

function inspectSqlChunks(node, values = []) {
  if (!node || typeof node !== 'object') return values;
  if (Array.isArray(node.queryChunks)) {
    for (const chunk of node.queryChunks) {
      if (chunk && typeof chunk === 'object' && 'queryChunks' in chunk) {
        inspectSqlChunks(chunk, values);
      } else if (chunk === undefined || typeof chunk === 'number') {
        values.push(chunk);
      }
    }
  }
  return values;
}

describe('GET /api/student/timetable (KUCET-APP-02 Regression)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedWhereArg = null;
    process.env.JWT_SECRET = 'test_secret_at_least_32_characters_long_for_unit_tests';

    cookies.mockResolvedValue({
      get: vi.fn((name) => (name === 'student_auth' ? { value: 'student-jwt' } : undefined)),
    });
    headers.mockResolvedValue({
      get: vi.fn(() => null),
    });
  });

  it('normalizes student_id -> id in getAuthUser without overwriting student_id or setting staffId', async () => {
    verifyJwt.mockResolvedValue({
      student_id: 211803,
      roll_no: '26567T0901',
      role: 'student',
    });

    const user = await getAuthUser('student');
    expect(user).not.toBeNull();
    expect(user.student_id).toBe(211803);
    expect(user.id).toBe(211803);
    expect(user.staffId).toBeUndefined();
  });

  it('keeps legacy student JWTs containing id (without student_id) compatible without setting staffId', async () => {
    verifyJwt.mockResolvedValue({
      id: 445566,
      roll_no: '26567T0901',
      role: 'student',
    });

    const user = await getAuthUser('student');
    expect(user.id).toBe(445566);
    expect(user.staffId).toBeUndefined();

    const req = new Request('http://localhost/api/student/timetable');
    const res = await GET(req);
    expect(res.status).toBe(200);
    const compiled = new MySqlDialect().sqlToQuery(capturedWhereArg);
    expect(compiled.sql).toContain('lbs.student_id = ?');
    expect(compiled.params).toContain(445566);
  });

  it('resolves student_id from student JWT (without id property) and never interpolates undefined into SQL', async () => {
    verifyJwt.mockResolvedValue({
      student_id: 211803,
      roll_no: '26567T0901',
      role: 'student',
    });

    const req = new Request('http://localhost/api/student/timetable');
    const res = await GET(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data).toHaveLength(1);
    expect(json.meta.rollNo).toBe('26567T0901');
    expect(capturedWhereArg).not.toBeNull();

    const compiled = new MySqlDialect().sqlToQuery(capturedWhereArg);
    expect(compiled.sql).toContain('lbs.student_id = ?');
    expect(compiled.params).toContain(211803);
    expect(compiled.params).not.toContain(undefined);
    expect(inspectSqlChunks(capturedWhereArg)).not.toContain(undefined);
  });

  it('rejects conflicting student_id and id claims with 401', async () => {
    verifyJwt.mockResolvedValue({
      student_id: 211803,
      id: 999999,
      roll_no: '26567T0901',
      role: 'student',
    });

    const req = new Request('http://localhost/api/student/timetable?student_id=999999');
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(db.select).not.toHaveBeenCalled();
  });

  it.each([
    'abc',
    '-5',
    '0',
    '1.5',
    '211803; DROP TABLE students',
    0,
    -10,
    1.25,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
  ])('rejects malformed student_id (%p) with 401 without falling back to roll_no lookup', async (badId) => {
    verifyJwt.mockResolvedValue({
      student_id: badId,
      roll_no: '26567T0901',
      role: 'student',
    });

    const req = new Request('http://localhost/api/student/timetable');
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(db.query.students.findMany).not.toHaveBeenCalled();
    expect(db.select).not.toHaveBeenCalled();
  });

  it('falls back to students table lookup by roll_no when student_id and id are absent from token', async () => {
    verifyJwt.mockResolvedValue({
      roll_no: '26567T0901',
      role: 'student',
    });
    db.query.students.findMany.mockResolvedValueOnce([{ id: 998877, roll_no: '26567T0901' }]);

    const req = new Request('http://localhost/api/student/timetable');
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(db.query.students.findMany).toHaveBeenCalledTimes(1);
    const compiled = new MySqlDialect().sqlToQuery(capturedWhereArg);
    expect(compiled.sql).toContain('lbs.student_id = ?');
    expect(compiled.params).toContain(998877);
  });

  it('rejects ambiguous multi-row roll_no fallback matches with 401', async () => {
    verifyJwt.mockResolvedValue({
      roll_no: '26567T0901',
      role: 'student',
    });
    db.query.students.findMany.mockResolvedValueOnce([
      { id: 101, roll_no: '26567T0901' },
      { id: 102, roll_no: '26567T0901' },
    ]);

    const req = new Request('http://localhost/api/student/timetable');
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('rejects mismatched roll_no returned by DB fallback with 403', async () => {
    verifyJwt.mockResolvedValue({
      roll_no: '26567T0901',
      role: 'student',
    });
    db.query.students.findMany.mockResolvedValueOnce([{ id: 101, roll_no: '26567T0999' }]);

    const req = new Request('http://localhost/api/student/timetable');
    const res = await GET(req);
    expect(res.status).toBe(403);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('returns 401 and skips DB timetable query when student ID cannot be resolved', async () => {
    verifyJwt.mockResolvedValue({
      roll_no: '26567T0901',
      role: 'student',
    });
    db.query.students.findMany.mockResolvedValueOnce([]);

    const req = new Request('http://localhost/api/student/timetable');
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(db.select).not.toHaveBeenCalled();
  });
});
