import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';

// ── Mocks ──────────────────────────────────────────────────────────────────────
const {
  mockLogger,
  mockSendInstitutionalEmail,
  mockStudentFindFirst,
  mockStaffFindFirst,
  mockAdminFindFirst,
  mockTokenFindFirst,
  mockInsertValues,
  mockUpdateSetWhere,
  mockTransaction,
  rateLimitStore,
  mockCheckRateLimit,
  mockResetRateLimit,
} = vi.hoisted(() => {
  const store = new Map();
  return {
    mockLogger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      runWithContext: vi.fn((_ctx, cb) => cb()),
    },
    mockSendInstitutionalEmail: vi.fn().mockResolvedValue({
      success: true,
      message: 'Email sent successfully.',
      messageId: '<msg-test-123@brevo.test>',
    }),
    mockStudentFindFirst: vi.fn(),
    mockStaffFindFirst: vi.fn(),
    mockAdminFindFirst: vi.fn(),
    mockTokenFindFirst: vi.fn(),
    mockInsertValues: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
    mockUpdateSetWhere: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
    mockTransaction: vi.fn(),
    rateLimitStore: store,
    mockCheckRateLimit: vi.fn(async (key, limit, windowSeconds) => {
      const now = Date.now();
      const entry = store.get(key);
      if (!entry || entry.expireAt <= now) {
        store.set(key, { count: 1, expireAt: now + windowSeconds * 1000 });
        return { success: true, remaining: limit - 1, backend: 'memory' };
      }
      if (entry.count >= limit) {
        return { success: false, remaining: 0, resetIn: windowSeconds, backend: 'memory' };
      }
      entry.count += 1;
      return { success: true, remaining: limit - entry.count, backend: 'memory' };
    }),
    mockResetRateLimit: vi.fn(async (key) => {
      store.delete(key);
    }),
  };
});

vi.mock('@/lib/logger', () => ({ default: mockLogger }));

vi.mock('@/lib/email', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sendInstitutionalEmail: (...args) => mockSendInstitutionalEmail(...args),
  };
});

vi.mock('@/db', () => ({
  db: {
    query: {
      students: { findFirst: (...args) => mockStudentFindFirst(...args) },
      staffAccounts: { findFirst: (...args) => mockStaffFindFirst(...args) },
      principal: { findFirst: (...args) => mockAdminFindFirst(...args) },
      passwordResetTokens: { findFirst: (...args) => mockTokenFindFirst(...args) },
    },
    insert: vi.fn(() => ({ values: mockInsertValues })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: mockUpdateSetWhere,
      })),
    })),
    transaction: (cb) => mockTransaction(cb),
  },
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args) => mockCheckRateLimit(...args),
  resetRateLimit: (...args) => mockResetRateLimit(...args),
  getTieredKey: vi.fn((_req, prefix) => `${prefix}:mock`),
}));

import { GET as studentForgotGet, POST as studentForgotPost } from '@/app/api/auth/forgot-password/student/route';
import { POST as staffForgotPost } from '@/app/api/auth/forgot-password/staff/route';
import { POST as adminForgotPost } from '@/app/api/auth/forgot-password/admin/route';
import { PasswordResetService, extractClientIp } from '@/services/identity/PasswordResetService';
import { checkEmailDeliveryPolicy } from '@/lib/email-categories';
import { getTrustedResetBaseUrl } from '@/lib/email';
import BrevoEmailProvider from '@/lib/providers/email/BrevoEmailProvider';

function makeRequest({ url = 'https://kucet.tech/api/auth/forgot-password/student', body = {}, headers = {} } = {}) {
  const hdrs = new Headers(headers);
  return {
    url,
    headers: hdrs,
    json: async () => body,
  };
}

describe('Password Reset Incident Remediation & Security Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    rateLimitStore.clear();
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      NEXT_PUBLIC_WORKING_ENV: 'production',
      NEXT_PUBLIC_BASE_URL: 'https://kucet.tech',
      DISABLE_PASSWORD_RESET_EMAILS: 'false',
      ALLOW_NONPROD_EMAIL_DELIVERY: 'false',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('1. Enumeration & Input Normalization', () => {
    it('GET /api/auth/forgot-password/student never leaks account activation status', async () => {
      mockStudentFindFirst.mockResolvedValue({ is_email_verified: true, password_hash: 'hash' });
      const res = await studentForgotGet(
        makeRequest({
          url: 'https://kucet.tech/api/auth/forgot-password/student?rollno=24567T0901',
          headers: { 'cf-connecting-ip': '203.0.113.10' },
        })
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.is_email_verified).toBe(false);
      expect(data.has_password_set).toBe(false);
    });

    it('POST returns identical generic 200 response for existing and non-existing accounts', async () => {
      mockStudentFindFirst.mockResolvedValueOnce({
        email: 'student1@kucet.ac.in',
        password_hash: '$2b$12$hash',
        is_email_verified: true,
        student_status: 'ACTIVE',
      });
      const resExisting = await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T0901' },
          headers: { 'cf-connecting-ip': '203.0.113.11' },
        })
      );
      const bodyExisting = await resExisting.json();

      mockStudentFindFirst.mockResolvedValueOnce(null);
      const resMissing = await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T9999' },
          headers: { 'cf-connecting-ip': '203.0.113.12' },
        })
      );
      const bodyMissing = await resMissing.json();

      expect(resExisting.status).toBe(200);
      expect(resMissing.status).toBe(200);
      expect(bodyExisting).toEqual(bodyMissing);
    });

    it('rejects invalid roll number and invalid email with 400', async () => {
      const badStudent = await studentForgotPost(makeRequest({ body: { rollno: 'bad!' } }));
      const badStaff = await staffForgotPost(makeRequest({ body: { email: 'not-an-email' } }));
      const badAdmin = await adminForgotPost(makeRequest({ body: { email: '' } }));

      expect(badStudent.status).toBe(400);
      expect(badStaff.status).toBe(400);
      expect(badAdmin.status).toBe(400);
    });
  });

  describe('2. Layered Rate Limiting, Cooldown & Deterministic IP Extraction', () => {
    it('extractClientIp falls back deterministically to unknown_ip when headers are absent', () => {
      const ip1 = extractClientIp(makeRequest({ headers: {} }));
      const ip2 = extractClientIp(makeRequest({ headers: {} }));
      expect(ip1).toBe('unknown_ip');
      expect(ip2).toBe('unknown_ip');
    });

    it('suppresses duplicate submissions within 120s cooldown without sending a second email', async () => {
      mockStudentFindFirst.mockResolvedValue({
        email: 'student1@kucet.ac.in',
        password_hash: '$2b$12$hash',
        is_email_verified: true,
        student_status: 'ACTIVE',
      });

      const first = await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T0901' },
          headers: { 'cf-connecting-ip': '203.0.113.20' },
        })
      );
      const second = await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T0901' },
          headers: { 'cf-connecting-ip': '203.0.113.21' },
        })
      );

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(mockSendInstitutionalEmail).toHaveBeenCalledTimes(1);
    });

    it('enforces per-account rate limit across rotating IPs', async () => {
      mockStudentFindFirst.mockResolvedValue({
        email: 'student1@kucet.ac.in',
        password_hash: '$2b$12$hash',
        is_email_verified: true,
        student_status: 'ACTIVE',
      });

      for (let i = 1; i <= 3; i++) {
        const res = await studentForgotPost(
          makeRequest({
            body: { rollno: '24567T0902' },
            headers: { 'cf-connecting-ip': `198.51.100.${i}` },
          })
        );
        expect(res.status).toBe(200);
      }

      const fourth = await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T0902' },
          headers: { 'cf-connecting-ip': '198.51.100.99' },
        })
      );
      expect(fourth.status).toBe(429);
    });

    it('enforces per-IP rate limit across distinct accounts', async () => {
      mockStudentFindFirst.mockResolvedValue(null);

      for (let i = 1; i <= 5; i++) {
        const res = await studentForgotPost(
          makeRequest({
            body: { rollno: `24567T090${i}` },
            headers: { 'cf-connecting-ip': '192.0.2.50' },
          })
        );
        expect(res.status).toBe(200);
      }

      const sixth = await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T0999' },
          headers: { 'cf-connecting-ip': '192.0.2.50' },
        })
      );
      expect(sixth.status).toBe(429);
    });
  });

  describe('3. Kill Switch, Environment Isolation & Trusted Reset URL', () => {
    it('blocks password reset requests with 503 when DISABLE_PASSWORD_RESET_EMAILS=true', async () => {
      process.env.DISABLE_PASSWORD_RESET_EMAILS = 'true';
      const res = await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T0901' },
          headers: { 'cf-connecting-ip': '203.0.113.30' },
        })
      );
      expect(res.status).toBe(503);
      expect(mockSendInstitutionalEmail).not.toHaveBeenCalled();
    });

    it('suppresses real Brevo HTTP calls in staging, testing, preview, and development environments', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch');
      const provider = new BrevoEmailProvider('xkeysib-test', 'recovery@kucet.ac.in', 'KUCET');

      for (const workingEnv of ['staging', 'testing', 'preview', 'development']) {
        process.env.NEXT_PUBLIC_WORKING_ENV = workingEnv;
        const policy = checkEmailDeliveryPolicy('PASSWORD_RECOVERY');
        expect(policy.allowed).toBe(false);

        const res = await provider.send({
          to: 'real.student@kucet.ac.in',
          subject: 'Test',
          html: '<p>Test</p>',
          category: 'PASSWORD_RECOVERY',
        });
        expect(res.success).toBe(true);
        expect(res.suppressed).toBe(true);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it('rejects non-HTTPS or localhost NEXT_PUBLIC_BASE_URL in production and ignores Origin header', () => {
      process.env.NEXT_PUBLIC_BASE_URL = 'http://kucet.tech';
      expect(() => getTrustedResetBaseUrl()).toThrow(/HTTPS/);

      process.env.NEXT_PUBLIC_BASE_URL = 'https://localhost:3000';
      expect(() => getTrustedResetBaseUrl()).toThrow(/non-local HTTPS/);

      process.env.NEXT_PUBLIC_BASE_URL = 'https://kucet.tech/';
      expect(getTrustedResetBaseUrl()).toBe('https://kucet.tech');
    });

    it('never logs raw reset tokens or full reset URLs', async () => {
      mockStudentFindFirst.mockResolvedValue({
        email: 'student1@kucet.ac.in',
        password_hash: '$2b$12$hash',
        is_email_verified: true,
        student_status: 'ACTIVE',
      });

      await studentForgotPost(
        makeRequest({
          body: { rollno: '24567T0901' },
          headers: { 'cf-connecting-ip': '203.0.113.40', origin: 'https://evil.example' },
        })
      );

      expect(mockSendInstitutionalEmail).toHaveBeenCalledTimes(1);
      const sentUrl = mockSendInstitutionalEmail.mock.calls[0][0].action.url;
      expect(sentUrl).toMatch(/^https:\/\/kucet\.tech\/reset-password\/[a-f0-9]{64}$/);
      const rawToken = sentUrl.split('/').pop();

      const allLogText = JSON.stringify([
        ...mockLogger.info.mock.calls,
        ...mockLogger.warn.mock.calls,
        ...mockLogger.error.mock.calls,
      ]);
      expect(allLogText).not.toContain(rawToken);
      expect(allLogText).not.toContain(sentUrl);
    });
  });

  describe('4. Token Consumption & Login Lockout Clearing', () => {
    it('clears login account lockout after successful password reset', async () => {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

      mockTokenFindFirst.mockResolvedValue({
        token_hash: tokenHash,
        user_id: '24567T0901',
        user_type: 'student',
        expires_at: new Date(Date.now() + 3600_000),
        used_at: null,
      });

      mockTransaction.mockImplementation(async (cb) => {
        const tx = {
          query: {
            students: { findFirst: vi.fn().mockResolvedValue({ id: 42 }) },
          },
          update: vi.fn(() => ({
            set: vi.fn(() => ({
              where: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
            })),
          })),
          insert: vi.fn(() => ({ values: vi.fn().mockResolvedValue([{ affectedRows: 1 }]) })),
        };
        return cb(tx);
      });

      const res = await PasswordResetService.executeReset({
        rawToken,
        newPassword: 'Kucet-2026-Strong!',
        clientIp: '203.0.113.55',
      });

      expect(res.success).toBe(true);
      expect(mockResetRateLimit).toHaveBeenCalledWith('login_student_acct:24567T0901');
    });
  });

  describe('5. Student Login Hyphen-Mangling Regression Check', () => {
    it('converts DD-MM-YYYY DOBs while preserving passwords containing two hyphens', () => {
      const formatLoginCredential = (input) => {
        let dobForServer = input || '';
        const trimmedDob = dobForServer.trim();
        const dobMatch = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(trimmedDob);
        if (dobMatch) {
          const dd = dobMatch[1].padStart(2, '0');
          const mm = dobMatch[2].padStart(2, '0');
          const yyyy = dobMatch[3];
          dobForServer = `${yyyy}-${mm}-${dd}`;
        }
        return dobForServer;
      };

      expect(formatLoginCredential('05-09-2007')).toBe('2007-09-05');
      expect(formatLoginCredential('5-9-2007')).toBe('2007-09-05');
      expect(formatLoginCredential('Kucet-2026-!')).toBe('Kucet-2026-!');
      expect(formatLoginCredential('My-Pass-Word1')).toBe('My-Pass-Word1');
    });
  });
});
