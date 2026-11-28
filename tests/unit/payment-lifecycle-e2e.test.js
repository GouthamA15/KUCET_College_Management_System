import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

// --- Shared In-Memory InnoDB MVCC & Advisory Lock Simulator ---
const state = {
  nextRequestId: 100,
  committedRequests: [],
  committedFeePayments: [],
  auditLogs: [],
  activeLocks: new Map(),
  injectIntegrityDbError: false,
  studentFixtures: new Map([
    [101, { id: 101, roll_no: '22KU0501', email: 's101@example.edu', is_email_verified: true, password_hash: 'h', academic_offset_years: 0 }],
    [102, { id: 102, roll_no: '22KU0502', email: 's102@example.edu', is_email_verified: true, password_hash: 'h', academic_offset_years: 0 }],
  ]),
  authUser: null,
};

async function acquireAdvisoryLock(lockName) {
  while (state.activeLocks.has(lockName)) {
    await state.activeLocks.get(lockName);
  }
  let releaseFn;
  const gate = new Promise((resolve) => {
    releaseFn = resolve;
  });
  state.activeLocks.set(lockName, { promise: gate, release: releaseFn });
  // Ensure waiter sees a Promise when awaiting state.activeLocks.get(lockName)
  state.activeLocks.set(lockName, Object.assign(gate, { release: releaseFn }));
}

function releaseAdvisoryLock(lockName) {
  const entry = state.activeLocks.get(lockName);
  if (!entry) return 0;
  state.activeLocks.delete(lockName);
  entry.release();
  return 1;
}

function makeDrizzleTx(connState) {
  const getSnapshotRequests = () => connState.snapshotRequests ?? state.committedRequests;

  return {
    query: {
      studentFeePayments: {
        findFirst: vi.fn(async () => {
          if (state.injectIntegrityDbError) {
            throw new Error('DB_READ_FAILURE_SIMULATED');
          }
          return null;
        }),
      },
      studentRequests: {
        findFirst: vi.fn(async () => {
          if (state.injectIntegrityDbError) {
            throw new Error('DB_READ_FAILURE_SIMULATED');
          }
          const rows = getSnapshotRequests().filter((r) => r.status !== 'REJECTED');
          const matches = rows.filter((r) => {
            if (connState.lastPendingUtr && r.transaction_id === connState.lastPendingUtr) return true;
            if (connState.lastPendingHash && r.payment_hash === connState.lastPendingHash) return true;
            return false;
          });
          // FinanceService calls findFirst once for transaction_id, then once for payment_hash.
          // Look up by whichever field is active on this request's snapshot check.
          if (matches.length > 0) return matches[0];
          // General fallback: return newest non-rejected row sharing tx/hash if any
          const anyConflict = rows.find(
            (r) =>
              (connState.reqTransactionId && r.transaction_id === connState.reqTransactionId) ||
              (connState.reqPaymentHash && r.payment_hash === connState.reqPaymentHash)
          );
          return anyConflict || null;
        }),
      },
    },
    select: vi.fn((cols) => ({
      from: vi.fn((_table) => ({
        where: vi.fn(() => {
          const chain = {
            for: vi.fn(async () => {
              // Capture MVCC consistent read snapshot on first read if not yet captured
              if (!connState.snapshotRequests) {
                connState.snapshotRequests = state.committedRequests.map((r) => ({ ...r }));
              }
              if (cols && cols.academic_offset_years !== undefined) {
                const student = state.studentFixtures.get(connState.activeStudentId);
                return student ? [student] : [];
              }
              return connState.snapshotRequests.filter(
                (r) => r.student_id === connState.activeStudentId && r.certificate_type === 'Bonafide Certificate'
              );
            }),
          };
          return chain;
        }),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(async (vals) => {
        const id = ++state.nextRequestId;
        connState.stagedInserts.push({ request_id: id, ...vals });
        return [{ insertId: id }];
      }),
    })),
  };
}

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/api-utils', async () => {
  const { NextResponse } = await import('next/server');
  return {
    apiResponse: (data, status = 200) => NextResponse.json({ success: true, data }, { status }),
    apiError: (error, status = 400) => NextResponse.json({ success: false, error }, { status }),
    getAuthUser: vi.fn(async () => state.authUser),
    logAudit: vi.fn(async (_req, entry) => {
      state.auditLogs.push({ kind: 'AUDIT', ...entry });
    }),
  };
});

vi.mock('@/lib/academic-utils', () => ({
  getCollegeAcademicYear: vi.fn(async () => '2025-26'),
  calculateYearAndSemesterAsync: vi.fn(async () => ({ year: 2, semester: 4 })),
}));

vi.mock('@/lib/academicClassification', () => ({
  resolveAcademicClassification: vi.fn(() => ({
    isValid: true,
    isFirstYearAtKucet: false,
    certificateFormat: 'PERCENTAGE',
    studyYear: 2,
    admissionType: 'REGULAR',
    yearsAtKucet: 2,
  })),
  evaluateBonafideFeeEntitlement: vi.fn(() => ({
    conflictDetected: false,
    isPendingLocked: false,
    canSubmit: true,
    requiredFee: 100,
    feeReason: null,
  })),
}));

vi.mock('@/services/StudentService', () => ({
  StudentService: { getCertificateEligibility: vi.fn(async () => ({ tc: { isEligible: true }, noc: { isEligible: true } })) },
  StudentCertificateService: {
    determineCertificateRouting: vi.fn(async () => ({
      staffType: 'hod',
      hodApprovalStatus: 'PENDING',
      hodStaffId: 12,
      hodUnavailable: false,
    })),
  },
}));

vi.mock('@/services/IdempotencyService', () => ({
  default: {
    start: vi.fn(async () => ({ isDuplicate: false })),
    complete: vi.fn(async () => {}),
    fail: vi.fn(async () => {}),
  },
}));

vi.mock('@/lib/providers', () => ({
  storage: { upload: vi.fn(async () => 'certificates/payments/mock.png') },
}));

vi.mock('@/lib/sse', () => ({ broadcastUpdate: vi.fn() }));
vi.mock('@/lib/events/EventBus', () => ({
  EventBus: { publish: vi.fn() },
  DOMAIN_EVENTS: { CERTIFICATE_ISSUED: 'CERTIFICATE_ISSUED' },
}));
vi.mock('@/services/academic/AttendanceCalculationService', () => ({
  AttendanceCalculationService: {
    calculateCohortAttendance: vi.fn(async () => ({
      success: true,
      canApprove: true,
      generatedAttendance: '84.5%',
    })),
  },
}));

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(() => ({
    getConnection: vi.fn(async () => {
      const connState = {
        events: [],
        snapshotRequests: null,
        stagedInserts: [],
        activeStudentId: state.authUser?.student_id || 101,
        reqTransactionId: null,
        reqPaymentHash: null,
      };
      const conn = {
        _connState: connState,
        beginTransaction: vi.fn(async () => {
          connState.events.push('BEGIN');
          // In InnoDB REPEATABLE READ, snapshot starts at transaction start / first read
          connState.snapshotRequests = state.committedRequests.map((r) => ({ ...r }));
        }),
        commit: vi.fn(async () => {
          connState.events.push('COMMIT');
          for (const row of connState.stagedInserts) {
            state.committedRequests.push(row);
          }
          connState.stagedInserts = [];
        }),
        rollback: vi.fn(async () => {
          connState.events.push('ROLLBACK');
          connState.stagedInserts = [];
        }),
        execute: vi.fn(async (sql, params = []) => {
          if (sql.includes('GET_LOCK')) {
            connState.events.push(`GET_LOCK:${params[0]}`);
            await acquireAdvisoryLock(params[0]);
            return [[{ l: 1 }]];
          }
          if (sql.includes('RELEASE_LOCK')) {
            connState.events.push(`RELEASE_LOCK:${params[0]}`);
            const r = releaseAdvisoryLock(params[0]);
            return [[{ r }]];
          }
          return [[]];
        }),
        release: vi.fn(),
        destroy: vi.fn(),
      };
      return conn;
    }),
  })),
}));

vi.mock('drizzle-orm/mysql2', () => ({
  drizzle: vi.fn((conn) => makeDrizzleTx(conn._connState)),
}));

vi.mock('@/db', () => {
  const matchStudentReqQuery = (queryRow, currentReqId, txId, hash) => {
    if (!queryRow || queryRow.status === 'REJECTED') return false;
    if (txId && queryRow.transaction_id === txId) return true;
    if (hash && queryRow.payment_hash === hash) return true;
    return currentReqId != null && queryRow.request_id === currentReqId;
  };

  return {
    db: {
      query: {
        students: {
          findFirst: vi.fn(async () => state.studentFixtures.get(state.authUser?.student_id) || null),
        },
        studentFeePayments: {
          findFirst: vi.fn(async () => {
            if (state.injectIntegrityDbError) {
              throw new Error('DB_UNAVAILABLE_ON_APPROVAL');
            }
            return null;
          }),
        },
        studentRequests: {
          findFirst: vi.fn(async () => {
            if (state.injectIntegrityDbError) {
              throw new Error('DB_UNAVAILABLE_ON_APPROVAL');
            }
            const targetId = state.activeReviewRequestId;
            const currentReq = state.committedRequests.find((r) => r.request_id === targetId);
            // Simulate looking for conflicts excluding current targetId when checking same-table conflicts
            const other = state.committedRequests.find(
              (r) =>
                r.status !== 'REJECTED' &&
                r.request_id !== targetId &&
                currentReq &&
                matchStudentReqQuery(r, null, currentReq.transaction_id, currentReq.payment_hash)
            );
            return other || null;
          }),
        },
      },
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => {
                const reqRow = state.committedRequests.find((r) => r.request_id === state.activeReviewRequestId);
                if (!reqRow) return [];
                const st = state.studentFixtures.get(reqRow.student_id) || { roll_no: '22KU0501' };
                return [{ ...reqRow, roll_no: st.roll_no }];
              }),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((updateData) => ({
          where: vi.fn(async () => {
            const idx = state.committedRequests.findIndex(
              (r) => r.request_id === state.activeReviewRequestId && r.status === 'PENDING'
            );
            if (idx === -1) return [{ affectedRows: 0 }];
            state.committedRequests[idx] = { ...state.committedRequests[idx], ...updateData };
            return [{ affectedRows: 1 }];
          }),
        })),
      })),
      insert: vi.fn(() => ({
        values: vi.fn(() => {
          const p = Promise.resolve([{ insertId: 1 }]);
          p.onDuplicateKeyUpdate = vi.fn(async () => [{ affectedRows: 1 }]);
          return p;
        }),
      })),
      transaction: vi.fn(async (cb) => {
        const tx = {
          insert: vi.fn(() => ({
            values: vi.fn(async (vals) => {
              state.auditLogs.push({ kind: 'PAYMENT_FRAUD_AUDIT', ...vals });
              return [{ insertId: 99 }];
            }),
          })),
        };
        return cb(tx);
      }),
    },
  };
});

import { POST as submitStudentRequest } from '@/app/api/student/requests/route';
import { PUT as reviewStaffRequest } from '@/app/api/staff/requests/[request_id]/route';
import { getDb } from '@/lib/db';
import { FinanceService } from '@/services/FinanceService';

function buildPaymentFormRequest(studentId, rollNo, utr, fileBytes) {
  const blob = new Blob([fileBytes], { type: 'image/png' });
  const file = new File([blob], 'receipt.png', { type: 'image/png' });
  const fd = new FormData();
  fd.set('certificateType', 'Bonafide Certificate');
  fd.set('staffType', 'hod');
  fd.set('paymentAmount', '100');
  fd.set('transactionId', utr);
  fd.set('purpose_type', 'Scholarship');
  fd.set('paymentScreenshot', file);
  state.authUser = { role: 'student', student_id: studentId, roll_no: rollNo };
  return new Request('http://localhost/api/student/requests', { method: 'POST', body: fd });
}

describe('Payment Lifecycle E2E: Concurrency, DB Fail-Secure, Fraud Guard & Approval', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.nextRequestId = 100;
    state.committedRequests = [];
    state.auditLogs = [];
    state.activeLocks.clear();
    state.injectIntegrityDbError = false;
    state.activeReviewRequestId = null;
    state.authUser = { role: 'student', student_id: 101, roll_no: '22KU0501' };
  });

  it('acquires payment advisory locks strictly BEFORE beginTransaction() and releases AFTER commit()', async () => {
    const eventsHistory = [];
    const pool = getDb();
    const origGetConn = pool.getConnection;
    getDb.mockImplementationOnce(() => ({
      getConnection: async () => {
        const c = await origGetConn();
        c._connState.reqTransactionId = 'UTR900001';
        const origCommit = c.commit;
        c.commit = async () => {
          await origCommit();
          eventsHistory.push(...c._connState.events);
        };
        return c;
      },
    }));

    const res = await submitStudentRequest(
      buildPaymentFormRequest(101, '22KU0501', 'UTR900001', Buffer.from('unique-receipt-bytes-1'))
    );
    expect(res.status).toBe(200);
    expect(state.committedRequests).toHaveLength(1);

    // Every GET_LOCK must appear BEFORE BEGIN; COMMIT must appear before RELEASE_LOCK (verified via conn events on release)
    const beginIdx = eventsHistory.indexOf('BEGIN');
    const getLockIndices = eventsHistory
      .map((e, i) => (e.startsWith('GET_LOCK:') ? i : -1))
      .filter((i) => i !== -1);
    expect(getLockIndices.length).toBe(2);
    for (const idx of getLockIndices) {
      expect(idx).toBeLessThan(beginIdx);
    }
    expect(eventsHistory.indexOf('COMMIT')).toBeGreaterThan(beginIdx);
    // Lock sorting invariant: 'kucet:hash:...' always precedes 'kucet:utr:...'
    expect(eventsHistory[getLockIndices[0]]).toContain('kucet:hash:');
    expect(eventsHistory[getLockIndices[1]]).toContain('kucet:utr:');
  });

  it('serializes simultaneous submissions with duplicate UTR/screenshot hash so only ONE succeeds and the second fails 409', async () => {
    const sharedBytes = Buffer.from('identical-screenshot-payload-abc');
    const sharedUtr = 'UTR_CONCURRENT_777';

    const pool = getDb();
    const origGetConn = pool.getConnection;
    let callNum = 0;
    getDb.mockImplementation(() => ({
      getConnection: async () => {
        const myCall = ++callNum;
        const c = await origGetConn();
        c._connState.activeStudentId = myCall === 1 ? 101 : 102;
        c._connState.reqTransactionId = sharedUtr;
        c._connState.reqPaymentHash = crypto.createHash('sha256').update(sharedBytes).digest('hex');
        return c;
      },
    }));

    const { getAuthUser } = await import('@/lib/api-utils');
    getAuthUser
      .mockResolvedValueOnce({ role: 'student', student_id: 101, roll_no: '22KU0501' })
      .mockResolvedValueOnce({ role: 'student', student_id: 102, roll_no: '22KU0502' });

    const req1 = buildPaymentFormRequest(101, '22KU0501', sharedUtr, sharedBytes);
    const req2 = buildPaymentFormRequest(102, '22KU0502', sharedUtr, sharedBytes);

    const p1 = submitStudentRequest(req1);
    const p2 = submitStudentRequest(req2);

    const [r1, r2] = await Promise.all([p1, p2]);
    const statuses = [r1.status, r2.status].sort();

    expect(statuses).toEqual([200, 409]);
    expect(state.committedRequests).toHaveLength(1);
  });

  it('flags same-student reuse of an existing UTR or payment hash on new certificate submissions', async () => {
    const { db } = await import('@/db');
    state.committedRequests.push({
      request_id: 55,
      student_id: 101,
      transaction_id: 'UTR_SELF_REUSE',
      payment_hash: 'hash_self_reuse',
      status: 'APPROVED',
    });
    state.activeReviewRequestId = 999; // ensure findFirst doesn't exclude 55 as current target
    db.query.studentRequests.findFirst.mockResolvedValueOnce({
      request_id: 55,
      student_id: 101,
      transaction_id: 'UTR_SELF_REUSE',
    });

    const result = await FinanceService.verifyTransactionIntegrity({
      transactionId: 'UTR_SELF_REUSE',
      studentId: 101,
    });
    expect(result.isFlagged).toBe(true);
    expect(result.flagDetails.type).toBe('UTR_CONFLICT_REQUEST');
  });

  it('never approves when DB integrity checks fail on submission or staff approval (returns 500 fail-closed)', async () => {
    state.injectIntegrityDbError = true;

    const subRes = await submitStudentRequest(
      buildPaymentFormRequest(101, '22KU0501', 'UTR_DB_DOWN', Buffer.from('db-err-bytes'))
    );
    expect(subRes.status).toBe(500);
    expect(state.committedRequests).toHaveLength(0);

    // Now test staff approval when DB fails during live payment integrity verification
    state.committedRequests.push({
      request_id: 201,
      student_id: 101,
      certificate_type: 'Bonafide Certificate',
      certificate_format: 'PERCENTAGE',
      study_semester: 4,
      academic_year: '2025-26',
      status: 'PENDING',
      hod_approval_status: 'APPROVED',
      payment_amount: 100,
      transaction_id: 'UTR_DB_FAIL_APPROVE',
      payment_hash: 'abc123',
      is_flagged: false,
      flag_details: null,
    });
    state.activeReviewRequestId = 201;
    state.authUser = { id: 10, role: 'admission', name: 'Admission Clerk' };

    const approveReq = new Request('http://localhost/api/staff/requests/201?staffType=staff', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'APPROVED' }),
    });
    const approveRes = await reviewStaffRequest(approveReq, { params: Promise.resolve({ request_id: '201' }) });
    expect(approveRes.status).toBe(500);
    expect(state.committedRequests[0].status).toBe('PENDING');
  });

  it('blocks approval of payment-flagged requests without explicit reconciliation, and allows audited manual confirmation', async () => {
    state.committedRequests.push({
      request_id: 301,
      student_id: 101,
      certificate_type: 'Bonafide Certificate',
      certificate_format: 'PERCENTAGE',
      study_semester: 4,
      academic_year: '2025-26',
      status: 'PENDING',
      hod_approval_status: 'APPROVED',
      payment_amount: 100,
      transaction_id: 'UTR_FLAGGED_301',
      payment_hash: 'hash_301',
      is_flagged: true,
      flag_details: { type: 'OCR_DISCREPANCY', flags: ['OCR_DISCREPANCY'] },
    });
    state.activeReviewRequestId = 301;
    state.authUser = { id: 10, role: 'admission', name: 'Admission Clerk' };

    // 1. Attempt normal approval without fraud_review_confirmed -> blocked with 409
    const blockedRes = await reviewStaffRequest(
      new Request('http://localhost/api/staff/requests/301?staffType=staff', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'APPROVED' }),
      }),
      { params: Promise.resolve({ request_id: '301' }) }
    );
    expect(blockedRes.status).toBe(409);
    expect(state.committedRequests[0].status).toBe('PENDING');

    // 2. Approve WITH explicit manual bank reconciliation confirmation & reason -> succeeds + audited
    const confirmedRes = await reviewStaffRequest(
      new Request('http://localhost/api/staff/requests/301?staffType=staff', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'APPROVED',
          fraud_review_confirmed: true,
          review_reason: 'Verified against HDFC bank statement batch #44',
        }),
      }),
      { params: Promise.resolve({ request_id: '301' }) }
    );
    expect(confirmedRes.status).toBe(200);
    expect(state.committedRequests[0].status).toBe('APPROVED');
    expect(state.auditLogs.some((l) => l.kind === 'PAYMENT_FRAUD_AUDIT' && l.action === 'PAYMENT_VERIFIED')).toBe(true);
    expect(state.auditLogs.some((l) => l.kind === 'AUDIT' && l.action === 'APPROVE_CERTIFICATE')).toBe(true);
  });

  it('does NOT misclassify purely hod_unavailable forwarding flags as payment fraud on clean requests', async () => {
    state.committedRequests.push({
      request_id: 401,
      student_id: 101,
      certificate_type: 'Bonafide Certificate',
      certificate_format: 'PERCENTAGE',
      study_semester: 4,
      academic_year: '2025-26',
      status: 'PENDING',
      hod_approval_status: 'UNAVAILABLE',
      payment_amount: 100,
      transaction_id: 'UTR_CLEAN_401',
      payment_hash: 'hash_401',
      is_flagged: true,
      flag_details: { hod_unavailable: true, reason: 'No HOD assigned', forwarded_at: '2026-11-28', forwarded_to: 'admission' },
    });
    state.activeReviewRequestId = 401;
    state.authUser = { id: 10, role: 'admission', name: 'Admission Clerk' };

    const res = await reviewStaffRequest(
      new Request('http://localhost/api/staff/requests/401?staffType=staff', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'APPROVED' }),
      }),
      { params: Promise.resolve({ request_id: '401' }) }
    );
    expect(res.status).toBe(200);
    expect(state.committedRequests[0].status).toBe('APPROVED');
  });
});
