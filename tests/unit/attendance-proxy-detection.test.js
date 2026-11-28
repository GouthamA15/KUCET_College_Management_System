import { describe, it, expect, vi, beforeEach } from 'vitest';
import { POST } from '@/app/api/student/attendance/verify/route';
import { getAuthUser } from '@/lib/api-utils';
import { db } from '@/db';
import { broadcastUpdate } from '@/lib/sse';

vi.mock('@/lib/api-utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getAuthUser: vi.fn(),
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

describe('SEC-05: Proxy Attendance Detection Safety Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('flags attempting student as SUSPICIOUS_PROXY and denies access without mutating original student record to ABSENT', async () => {
    // Attempting student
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

    // Mock select sequence in verify/route.js:
    // 1. assignmentRows
    // 2. existingSuccessLogs
    // 3. existingAttendance
    // 4. existingLogs (PIN failed_count / is_locked)
    // 5. idLogs (device fingerprint check -> returns original student 101)
    let selectIndex = 0;
    db.select = vi.fn().mockImplementation(() => ({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockImplementation(() => {
            selectIndex++;
            if (selectIndex === 1) return Promise.resolve([mockAssignment]); // assignmentRows
            if (selectIndex === 2) return Promise.resolve([]); // existingSuccessLogs
            if (selectIndex === 3) return Promise.resolve([]); // existingAttendance
            return Promise.resolve([]);
          }),
          then: (resolve) => resolve([{ failed_count: 0, is_locked: 0 }]), // PIN lockout check
        }),
        innerJoin: vi.fn().mockReturnValue({
          where: vi.fn().mockImplementation(() => {
            // idLogs query: device hash match with a different student (101)
            return Promise.resolve([
              {
                student_id: 101,
                roll_no: '24567T0101',
              },
            ]);
          }),
        }),
      }),
    }));

    db.insert = vi.fn().mockReturnValue({
      values: vi.fn().mockResolvedValue({}),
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

    const res = await POST(req);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain('Proxy blocked');

    // CRITICAL SECURITY ASSERTION: db.transaction must NOT have been executed to alter attendance
    expect(db.transaction).not.toHaveBeenCalled();

    // Verify insert of SUSPICIOUS_PROXY in logs
    expect(db.insert).toHaveBeenCalled();

    // Verify SSE alert was broadcast
    expect(broadcastUpdate).toHaveBeenCalledWith('PROXY_ATTEMPTED', expect.objectContaining({
      attempting_roll_no: '24567T0102',
      original_roll_no: '24567T0101',
    }));
  });
});
