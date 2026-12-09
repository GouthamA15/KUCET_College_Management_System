import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildCspHeader } from '@/lib/csp';
import { isTimeMachineEnabled, Clock } from '@/lib/clock';
import { canUserAccessAsset, isUserActive } from '@/lib/asset-auth';
import { checkRateLimit, _testInternals as rlInternals } from '@/lib/rate-limit';
import { FinanceService } from '@/services/finance/FinanceService';
import { ArchiveService } from '@/services/archive/ArchiveService';

// Mock DB + logger + ioredis so this single suite verifies cross-workflow normal & security contracts
const mockState = vi.hoisted(() => ({
  authUser: null,
  staffRow: null,
  studentRow: null,
  requestRow: null,
  requestImageRow: null,
  selectLimitRows: [],
  proxyLogs: [],
  attendanceMap: new Map(),
  auditEntries: [],
  committedCertRequests: [],
  rlFindFirst: vi.fn(),
  rlInsertValues: vi.fn(),
  rlUpdateWhere: vi.fn(),
  ioRedisEval: vi.fn(),
}));

vi.mock('ioredis', () => ({
  default: vi.fn(function () {
    return { eval: mockState.ioRedisEval, on: vi.fn() };
  }),
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(async () => mockState.selectLimitRows),
          })),
          where: vi.fn(() => ({
            limit: vi.fn(async () => mockState.selectLimitRows),
          })),
        })),
        where: vi.fn(() => {
          const p = Promise.resolve([{ count: 10 }]);
          p.limit = vi.fn(async () => mockState.selectLimitRows);
          return p;
        }),
        orderBy: vi.fn(() => ({
          limit: vi.fn(async () => []),
        })),
        then: (resolve) => resolve([{ count: 10, totalJobs: 2, totalSize: 4096, totalAffectedRecords: 50, totalAffectedMedia: 5 }]),
      })),
    })),
    execute: vi.fn(async (q) => {
      const s = q?.queryChunks ? JSON.stringify(q.queryChunks) : '';
      if (s.includes('union_archived_students')) return [[{ count: 12 }]];
      if (s.includes('union_archived_attendance')) return [[{ count: 120 }]];
      return [[{ count: 0 }]];
    }),
    query: {
      principal: { findFirst: vi.fn(async () => ({ id: 1 })) },
      staffAccounts: { findFirst: vi.fn(async () => mockState.staffRow) },
      students: { findFirst: vi.fn(async () => mockState.studentRow) },
      studentImages: { findFirst: vi.fn(async () => null) },
      studentSignatures: { findFirst: vi.fn(async () => null) },
      studentProfileRequests: { findFirst: vi.fn(async () => null) },
      studentFeePayments: { findFirst: vi.fn(async () => null) },
      studentRequests: {
        findFirst: vi.fn(async () => mockState.requestRow),
      },
      studentRequestImages: {
        findFirst: vi.fn(async () => mockState.requestImageRow),
      },
      rateLimits: { findFirst: (...args) => mockState.rlFindFirst(...args) },
      bugReports: { findMany: vi.fn(async () => []) },
    },
    insert: vi.fn(() => ({ values: (...args) => mockState.rlInsertValues(...args) })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: (...args) => mockState.rlUpdateWhere(...args),
      })),
    })),
    delete: vi.fn(() => ({ where: vi.fn(() => ({ execute: vi.fn(async () => {}) })) })),
  },
}));

vi.mock('@/lib/api-utils', async () => {
  const { NextResponse } = await import('next/server');
  return {
    apiResponse: (data, status = 200) => NextResponse.json({ success: true, data }, { status }),
    apiError: (error, status = 400) => NextResponse.json({ success: false, error }, { status }),
    getAuthUser: vi.fn(async () => mockState.authUser),
    logAudit: vi.fn(async (_req, entry) => mockState.auditEntries.push(entry)),
  };
});

vi.mock('@/lib/server-assets', async () => {
  const { NextResponse } = await import('next/server');
  return {
    serveAssetResponse: vi.fn(async () => new NextResponse(Buffer.from('ok'), { status: 200 })),
  };
});

import { GET as getRequestImage } from '@/app/api/student/requests/image/[request_id]/route';

describe('Phase II Combined Normal-Use & Security Regression Matrix', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rlInternals.clearMemoryCache();
    rlInternals.resetClients();
    delete process.env.REDIS_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.RATE_LIMIT_MULTI_INSTANCE;
    mockState.authUser = null;
    mockState.staffRow = { id: 25, account_status: 'ACTIVE', signature: 'staff/signatures/sig25.png' };
    mockState.studentRow = { id: 88, roll_no: '22567T0901', pfp: 'students/pfp/stu88.webp', student_status: 'ACTIVE', academic_status: 'ACTIVE' };
    mockState.requestRow = { request_id: 105, student_id: 88, status: 'PENDING', transaction_id: 'UTR105' };
    mockState.requestImageRow = { request_id: 105, payment_screenshot: 'certificates/payments/pay105.png' };
    mockState.selectLimitRows = [];
  });

  it('1. CSP Normal vs Security: dev retains HMR eval while prod strictly locks script-src with nonces', () => {
    const devCsp = buildCspHeader({ nonce: 'abc123', isDev: true });
    expect(devCsp).toContain("'unsafe-eval'");
    expect(devCsp).toContain('localhost:4000');

    const prodCsp = buildCspHeader({ nonce: 'prodNonce==', isDev: false });
    const scriptDirective = prodCsp.split(';').find((d) => d.trim().startsWith('script-src'));
    expect(scriptDirective).toContain("'nonce-prodNonce=='");
    expect(scriptDirective).not.toContain("'unsafe-inline'");
    expect(scriptDirective).not.toContain("'unsafe-eval'");
    expect(prodCsp).not.toContain('localhost:4000');
  });

  it('2. Time Machine Normal vs Security: works in dev/testing and unconditionally locks in production', () => {
    const origEnv = process.env.NODE_ENV;
    const origTm = process.env.ENABLE_TIME_MACHINE;
    const origWorking = process.env.NEXT_PUBLIC_WORKING_ENV;

    try {
      process.env.NODE_ENV = 'development';
      process.env.ENABLE_TIME_MACHINE = 'true';
      expect(isTimeMachineEnabled()).toBe(true);
      const mockCtx = new Request('http://localhost/', {
        headers: { 'x-app-mock-date': '2026-08-15T10:00:00Z' },
      });
      expect(Clock.isTimeTraveling(mockCtx)).toBe(true);
      expect(Clock.today(mockCtx)).toBe('2026-08-15');

      process.env.NODE_ENV = 'production';
      process.env.NEXT_PUBLIC_WORKING_ENV = 'testing';
      process.env.ENABLE_TIME_MACHINE = 'true';
      expect(isTimeMachineEnabled()).toBe(false);
      expect(Clock.isTimeTraveling(mockCtx)).toBe(false);
      expect(Clock.now(mockCtx).getFullYear()).toBeGreaterThanOrEqual(2026);
    } finally {
      process.env.NODE_ENV = origEnv;
      process.env.ENABLE_TIME_MACHINE = origTm;
      process.env.NEXT_PUBLIC_WORKING_ENV = origWorking;
    }
  });

  it('3. Asset & Request Image Normal-Use + Cross-Branch + Inactive Account Regression', async () => {
    // Normal: active CSE student accesses own profile photo & own request screenshot
    expect(await isUserActive({ role: 'student', student_id: 88, roll_no: '22567T0901' })).toBe(true);
    expect(await canUserAccessAsset({ role: 'student', student_id: 88, roll_no: '22567T0901' }, 'students/pfp/stu88.webp')).toBe(true);

    mockState.authUser = { role: 'student', student_id: 88, roll_no: '22567T0901' };
    const ownImgRes = await getRequestImage(new Request('http://localhost/api/student/requests/image/105'), { params: Promise.resolve({ request_id: '105' }) });
    expect(ownImgRes.status).toBe(200);

    // Normal: CSE HOD accesses CSE student photo and CSE request screenshot
    expect(await canUserAccessAsset({ role: 'hod', id: 25, is_hod: true, branch: 'CSE', authorized_branches: ['CSE'] }, 'students/pfp/stu88.webp')).toBe(true);
    mockState.authUser = { role: 'hod', id: 25, is_hod: true, branch: 'CSE', authorized_branches: ['CSE'] };
    mockState.selectLimitRows = [{ student_id: 88, roll_no: '22567T0901' }];
    const hodSameBranchRes = await getRequestImage(new Request('http://localhost/api/student/requests/image/105'), { params: Promise.resolve({ request_id: '105' }) });
    expect(hodSameBranchRes.status).toBe(200);

    // Security: Cross-branch ECE HOD blocked from CSE request screenshot & CSE student photo
    expect(await canUserAccessAsset({ role: 'hod', id: 26, is_hod: true, branch: 'ECE', authorized_branches: ['ECE'] }, 'students/pfp/stu88.webp')).toBe(false);
    mockState.authUser = { role: 'hod', id: 26, is_hod: true, branch: 'ECE', authorized_branches: ['ECE'] };
    const hodCrossBranchRes = await getRequestImage(new Request('http://localhost/api/student/requests/image/105'), { params: Promise.resolve({ request_id: '105' }) });
    expect(hodCrossBranchRes.status).toBe(403);

    // Security: Inactive/discontinued student & inactive staff blocked
    mockState.studentRow = { id: 88, roll_no: '22567T0901', student_status: 'DISCONTINUED', academic_status: 'ACTIVE' };
    expect(await isUserActive({ role: 'student', student_id: 88, roll_no: '22567T0901' })).toBe(false);
    mockState.staffRow = { id: 25, account_status: 'PENDING_ACTIVATION' };
    expect(await isUserActive({ role: 'faculty', id: 25 })).toBe(false);

    // Security: Path traversal always blocked even for active users
    expect(await canUserAccessAsset({ role: 'admin', id: 1 }, 'kucet/%252e%252e/etc/passwd')).toBe(false);
  });

  it('4. Rate-Limiter Normal Failover vs Multi-Instance Fail-Closed', async () => {
    // Normal: VPS Docker Redis (REDIS_URL) handles normal login below limit
    process.env.REDIS_URL = 'redis://redis:6379';
    mockState.ioRedisEval.mockResolvedValueOnce(1);
    const normalRedis = await checkRateLimit('normal-user-1', 5, 900, { failClosed: true });
    expect(normalRedis).toEqual({ success: true, remaining: 4, backend: 'redis-tcp' });

    // Normal fallback: TCP Redis down, MySQL healthy -> normal user succeeds on MySQL Tier 2
    mockState.ioRedisEval.mockRejectedValueOnce(new Error('Redis restarting'));
    mockState.rlFindFirst.mockResolvedValueOnce(null);
    mockState.rlInsertValues.mockResolvedValueOnce({});
    const mysqlFailover = await checkRateLimit('normal-user-2', 5, 900, { failClosed: true });
    expect(mysqlFailover).toEqual({ success: true, remaining: 4, backend: 'mysql' });

    // Security: Both Redis & MySQL down in multi-instance mode -> failClosed denies sensitive request
    process.env.RATE_LIMIT_MULTI_INSTANCE = 'true';
    mockState.rlFindFirst.mockRejectedValueOnce(new Error('MySQL unreachable'));
    const blocked = await checkRateLimit('attacker-otp', 5, 600, { failClosed: true });
    expect(blocked.success).toBe(false);
    expect(blocked.reason).toBe('DISTRIBUTED_STORE_UNAVAILABLE');
  });

  it('5. Payment Integrity Preserves Legitimate Unique & Rejected-Request Resubmissions While Blocking Duplicates', async () => {
    // Normal: New unique UTR (or previous REJECTED request excluded by WHERE status <> REJECTED -> query returns null) passes cleanly
    mockState.requestRow = null;
    const clean = await FinanceService.verifyTransactionIntegrity({
      transactionId: 'UTR_LEGIT_NEW',
      paymentHash: 'b'.repeat(64),
      studentId: 88,
    });
    expect(clean.isFlagged).toBe(false);

    // Security: Active UTR conflict flagged even for same student
    mockState.requestRow = { request_id: 105, student_id: 88, status: 'PENDING' };
    const dup = await FinanceService.verifyTransactionIntegrity({
      transactionId: 'UTR105',
      studentId: 88,
    });
    expect(dup.isFlagged).toBe(true);
    expect(dup.flagDetails.type).toBe('UTR_CONFLICT_REQUEST');
  });

  it('6. Archive Overview API Preserves Existing Contract & Metrics', async () => {
    const overview = await ArchiveService.getArchiveOverview();
    expect(overview.metrics).toMatchObject({
      activeStudents: 10,
      archivedStudents: 12,
      activeAttendance: 10,
      archivedAttendance: 120,
      totalCompletedJobs: 2,
      totalStorageSizeBytes: 4096,
    });
  });
});
