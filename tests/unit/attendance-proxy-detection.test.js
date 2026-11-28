import { describe, it, expect, vi, beforeEach } from 'vitest';
import { POST as verifyPOST } from '@/app/api/student/attendance/verify/route';
import { GET as proxyReviewsGET, POST as proxyReviewsPOST } from '@/app/api/staff/faculty/attendance/proxy-reviews/route';
import { getAuthUser, logAudit } from '@/lib/api-utils';
import { db } from '@/db';
import { broadcastUpdate } from '@/lib/sse';

vi.mock('@/lib/api-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getAuthUser: vi.fn(),
    logAudit: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('@/lib/clock', () => ({
  Clock: {
    now: vi.fn(() => new Date('2026-09-20T10:00:00Z')),
  },
}));

vi.mock('@/lib/sse', () => ({
  broadcastUpdate: vi.fn(),
}));

vi.mock('@/lib/rollNumber', () => ({
  getBranchFromRoll: vi.fn(() => 'CSE'),
}));

vi.mock('@/lib/academic-utils', () => ({
  calculateYearAndSemesterAsync: vi.fn(() => Promise.resolve({ semester: 5, year: 3 })),
}));

vi.mock('@/lib/geo', () => ({
  isWithinRange: vi.fn(() => true),
}));

vi.mock('@/services/attendance/UnifiedAttendanceRepository', () => ({
  UnifiedAttendanceRepository: {
    invalidateStreakSnapshots: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('SEC-05: Proxy Attendance Detection & Auditable Faculty Review Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. flags attempting student as SUSPICIOUS_PROXY with PENDING review_status and NEVER marks original student ABSENT', async () => {
    const attemptingUser = {
      id: 202,
      student_id: 202,
      roll_no: '24567T0102',
      branch: 'CSE',
      role: 'student',
    };
    getAuthUser.mockResolvedValue(attemptingUser);

    const mockSession = {
      id: 99,
      assignment_id: 10,
      is_active: true,
      created_at: new Date('2026-09-20T09:50:00Z'),
      expires_at: new Date('2026-09-20T10:30:00Z'),
      attendance_date: '2026-09-20',
      session_number: 1,
      session_pin: '1234',
      latitude: 17.98,
      longitude: 79.53,
    };

    const mockAssignment = {
      id: 10,
      branch: 'CSE',
      course_semester: 5,
      subject_code: 'CS501',
      academic_year: '2025-2026',
    };

    db.query = {
      attendanceSessions: {
        findFirst: vi.fn().mockResolvedValue(mockSession),
      },
    };

    let selectIndex = 0;
    db.select = vi.fn().mockImplementation(() => ({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockImplementation(() => {
            selectIndex++;
            if (selectIndex === 1) return Promise.resolve([mockAssignment]);
            return Promise.resolve([]);
          }),
          then: (resolve) => resolve([{ failed_count: 0, is_locked: 0 }]),
        }),
        innerJoin: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([{ student_id: 101, roll_no: '24567T0101' }]),
        }),
      }),
    }));

    const insertedValues = [];
    db.insert = vi.fn().mockReturnValue({
      values: vi.fn().mockImplementation((vals) => {
        insertedValues.push(vals);
        return Promise.resolve([{ insertId: 777 }]);
      }),
    });
    db.transaction = vi.fn();

    const req = new Request('http://localhost:3000/api/student/attendance/verify', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (Android; Mobile)',
        'x-forwarded-for': '10.0.0.1',
      },
      body: JSON.stringify({
        session_id: 99,
        pin: '1234',
        latitude: 17.98,
        longitude: 79.53,
        accuracy: 10,
        device_id: 'shared-device-uuid',
      }),
    });

    const res = await verifyPOST(req);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain('Proxy blocked');

    // CRITICAL: db.transaction must NOT have executed to alter original student's attendance
    expect(db.transaction).not.toHaveBeenCalled();

    // Logged with SUSPICIOUS_PROXY + PENDING + matched_student_id
    expect(insertedValues[0]).toMatchObject({
      session_id: 99,
      student_id: 202,
      matched_student_id: 101,
      status: 'SUSPICIOUS_PROXY',
      review_status: 'PENDING',
    });

    expect(broadcastUpdate).toHaveBeenCalledWith('PROXY_ATTEMPTED', expect.objectContaining({
      log_id: 777,
      attempting_roll_no: '24567T0102',
      original_roll_no: '24567T0101',
    }));
  });

  it('2. allows authorized faculty to fetch SUSPICIOUS_PROXY events and blocks unauthorized faculty with 403', async () => {
    const mockAssignment = {
      id: 10,
      branch: 'CSE',
      course_semester: 5,
      academic_year: '2025-26',
      subject_code: 'CS501',
      faculty_id: 50,
    };

    // Unauthorized faculty (id=999, branch ECE, not substitute)
    getAuthUser.mockResolvedValueOnce({ id: 999, role: 'faculty', branch: 'ECE' });
    let call = 0;
    db.select = vi.fn().mockImplementation(() => ({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockImplementation(() => {
            call++;
            if (call === 1) return Promise.resolve([mockAssignment]);
            return Promise.resolve([]); // No substitution
          }),
        }),
      }),
    }));

    const unauthRes = await proxyReviewsGET(
      new Request('http://localhost:3000/api/staff/faculty/attendance/proxy-reviews?assignment_id=10')
    );
    expect(unauthRes.status).toBe(403);

    // Authorized primary faculty (id=50)
    getAuthUser.mockResolvedValueOnce({ id: 50, role: 'faculty', branch: 'CSE' });
    const mockEvents = [
      {
        log_id: 777,
        session_id: 99,
        attempting_student_id: 202,
        matched_student_id: 101,
        review_status: 'PENDING',
        attempting_roll_no: '24567T0102',
      },
    ];
    db.select = vi.fn().mockImplementation(() => ({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockAssignment]),
        }),
        innerJoin: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            leftJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockReturnValue({
                orderBy: vi.fn().mockResolvedValue(mockEvents),
              }),
            }),
          }),
        }),
      }),
    }));

    const authRes = await proxyReviewsGET(
      new Request('http://localhost:3000/api/staff/faculty/attendance/proxy-reviews?assignment_id=10')
    );
    expect(authRes.status).toBe(200);
    const json = await authRes.json();
    expect(json.data).toHaveLength(1);
    expect(json.data[0].log_id).toBe(777);
  });

  it('3. resolves legitimate shared-device case -> marks attempting student PRESENT with audit log while preserving original student', async () => {
    getAuthUser.mockResolvedValueOnce({ id: 50, role: 'faculty', branch: 'CSE' });

    const mockLogEvent = {
      id: 777,
      session_id: 99,
      student_id: 202,
      matched_student_id: 101,
      status: 'SUSPICIOUS_PROXY',
      review_status: 'PENDING',
      assignment_id: 10,
      attendance_date: '2026-09-20',
      session_number: 1,
      branch: 'CSE',
      course_semester: 5,
      subject_code: 'CS501',
      academic_year: '2025-26',
      faculty_id: 50,
    };

    db.select = vi.fn().mockImplementation(() => ({
      from: vi.fn().mockReturnValue({
        innerJoin: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([mockLogEvent]),
            }),
          }),
        }),
        where: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ id: 10 }]),
          }),
        }),
      }),
    }));

    const txInserts = [];
    const txUpdates = [];
    db.transaction = vi.fn().mockImplementation(async (cb) => {
      const tx = {
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockImplementation((vals) => {
            txUpdates.push(vals);
            return { where: vi.fn().mockResolvedValue([{ affectedRows: 1 }]) };
          }),
        }),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([]),
            }),
          }),
        }),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((vals) => {
            txInserts.push(vals);
            return {
              onDuplicateKeyUpdate: vi.fn().mockResolvedValue([{}]),
            };
          }),
        }),
      };
      return await cb(tx);
    });

    const req = new Request('http://localhost:3000/api/staff/faculty/attendance/proxy-reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        log_id: 777,
        decision: 'LEGITIMATE_SHARED_DEVICE',
        review_notes: 'Student phone discharged; verified sitting in front row.',
      }),
    });

    const res = await proxyReviewsPOST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.decision).toBe('LEGITIMATE_SHARED_DEVICE');
    expect(json.final_attendance_status).toBe('PRESENT');
    expect(json.original_student_preserved).toBe(true);

    // Log updated to LEGITIMATE_SHARED_DEVICE
    expect(txUpdates[0].review_status).toBe('LEGITIMATE_SHARED_DEVICE');
    // Only attempting student (202) modified; original student (101) never modified
    expect(txInserts[0]).toMatchObject({ student_id: 202, status: 'PRESENT' });
    expect(txInserts.some((i) => i.student_id === 101)).toBe(false);
    // Audit log written
    expect(txInserts[1]).toMatchObject({
      student_id: 202,
      new_status: 'PRESENT',
      change_type: 'PROXY_REVIEW_LEGITIMATE',
    });
    expect(logAudit).toHaveBeenCalled();
  });

  it('4. confirms proxy violation -> marks attempting student ABSENT with audit log & blocks already-resolved review with 409', async () => {
    getAuthUser.mockResolvedValue({ id: 50, role: 'faculty', branch: 'CSE' });

    const mockLogEvent = {
      id: 778,
      session_id: 99,
      student_id: 203,
      matched_student_id: 101,
      status: 'SUSPICIOUS_PROXY',
      review_status: 'PENDING',
      assignment_id: 10,
      attendance_date: '2026-09-20',
      session_number: 1,
      branch: 'CSE',
      course_semester: 5,
      subject_code: 'CS501',
      academic_year: '2025-26',
      faculty_id: 50,
    };

    db.select = vi.fn().mockImplementation(() => ({
      from: vi.fn().mockReturnValue({
        innerJoin: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([mockLogEvent]),
            }),
          }),
        }),
        where: vi.fn().mockReturnValue({
          orderBy: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ id: 10 }]),
          }),
        }),
      }),
    }));

    const txInserts = [];
    db.transaction = vi.fn().mockImplementation(async (cb) => {
      const tx = {
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
          }),
        }),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([]),
            }),
          }),
        }),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((vals) => {
            txInserts.push(vals);
            return {
              onDuplicateKeyUpdate: vi.fn().mockResolvedValue([{}]),
            };
          }),
        }),
      };
      return await cb(tx);
    });

    const req = new Request('http://localhost:3000/api/staff/faculty/attendance/proxy-reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        log_id: 778,
        decision: 'CONFIRMED_PROXY',
        review_notes: 'Student not present during physical roll check.',
      }),
    });

    const res = await proxyReviewsPOST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.final_attendance_status).toBe('ABSENT');
    expect(txInserts[0]).toMatchObject({ student_id: 203, status: 'ABSENT' });
    expect(txInserts[1]).toMatchObject({ student_id: 203, new_status: 'ABSENT', change_type: 'PROXY_REVIEW_CONFIRMED' });

    // Re-submitting an already resolved event returns 409 Conflict
    mockLogEvent.review_status = 'CONFIRMED_PROXY';
    const dupRes = await proxyReviewsPOST(
      new Request('http://localhost:3000/api/staff/faculty/attendance/proxy-reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          log_id: 778,
          decision: 'LEGITIMATE_SHARED_DEVICE',
          review_notes: 'Attempt overwrite',
        }),
      })
    );
    expect(dupRes.status).toBe(409);
  });
});
