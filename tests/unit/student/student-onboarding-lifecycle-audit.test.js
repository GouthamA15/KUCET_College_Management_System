import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';
import { SignJWT } from 'jose';

import {
  STUDENT_LIFECYCLE_STATES,
  resolveStudentLifecycleState,
  isStudentOnboardingComplete,
  normalizeStudentEmail,
  hashStudentEmailOtp,
} from '@/lib/student-lifecycle';

const {
  mockStudentFindFirst,
  mockOtpFindFirst,
  mockSelectFromWhereLimit,
  mockUpdateSetWhere,
  mockDeleteWhere,
  mockInsertValues,
  mockSendInstitutionalEmail,
  mockCheckRateLimit,
} = vi.hoisted(() => ({
  mockStudentFindFirst: vi.fn(),
  mockOtpFindFirst: vi.fn(),
  mockSelectFromWhereLimit: vi.fn(),
  mockUpdateSetWhere: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
  mockDeleteWhere: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
  mockInsertValues: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
  mockSendInstitutionalEmail: vi.fn().mockResolvedValue({ success: true, messageId: 'mock-id' }),
  mockCheckRateLimit: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/db', () => ({
  db: {
    query: {
      students: { findFirst: (...args) => mockStudentFindFirst(...args) },
      otpCodes: { findFirst: (...args) => mockOtpFindFirst(...args) },
    },
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: (...args) => mockSelectFromWhereLimit(...args),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: (...args) => mockUpdateSetWhere(...args),
      })),
    })),
    delete: vi.fn(() => ({
      where: (...args) => mockDeleteWhere(...args),
    })),
    insert: vi.fn(() => ({
      values: (...args) => mockInsertValues(...args),
    })),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    runWithContext: vi.fn((_ctx, fn) => fn()),
  },
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args) => mockCheckRateLimit(...args),
  resetRateLimit: vi.fn().mockResolvedValue(true),
  getTieredKey: vi.fn((_req, prefix) => `${prefix}:test`),
}));

vi.mock('@/lib/email', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sendInstitutionalEmail: (...args) => mockSendInstitutionalEmail(...args),
  };
});

vi.mock('@/services/SecurityService', () => ({
  default: {
    updateLastLogin: vi.fn().mockResolvedValue(true),
    logSecurityEvent: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('@/lib/auth-utils', () => ({
  issueStudentAuthCookie: vi.fn().mockResolvedValue(true),
}));

import * as apiUtils from '@/lib/api-utils';
import { POST as verifyEmailOtp } from '@/app/api/student/verify-update-email-otp/route';
import { POST as setPassword } from '@/app/api/student/set-password/route';
import { POST as studentForgotPost } from '@/app/api/auth/forgot-password/student/route';
import proxy from '@/proxy';

function makeJsonReq(body, url = 'https://kucet.tech/api/test') {
  return {
    url,
    method: 'POST',
    json: async () => body,
    headers: new Headers({
      'x-forwarded-for': '203.0.113.50',
      'user-agent': 'Vitest/1.0',
    }),
  };
}

describe('Student Onboarding Lifecycle & Security Audit Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckRateLimit.mockResolvedValue({ success: true });
    mockUpdateSetWhere.mockResolvedValue([{ affectedRows: 1 }]);
    mockDeleteWhere.mockResolvedValue([{ affectedRows: 1 }]);
    mockSelectFromWhereLimit.mockResolvedValue([]);
    process.env.NEXT_PUBLIC_BASE_URL = 'https://kucet.tech';
    process.env.JWT_SECRET = 'temporary_secret_at_least_32_chars_long';
  });

  describe('1. Account Lifecycle State Machine', () => {
    it('classifies all 5 conceptual states deterministically', () => {
      expect(
        resolveStudentLifecycleState({
          is_email_verified: false,
          email: null,
          password_hash: null,
          student_status: 'ACTIVE',
          academic_status: 'ACTIVE',
        })
      ).toBe(STUDENT_LIFECYCLE_STATES.INITIAL_CREDENTIAL_PENDING);

      expect(
        resolveStudentLifecycleState({
          is_email_verified: false,
          email: 'pending@kucet.ac.in',
          password_hash: null,
          student_status: 'ACTIVE',
          academic_status: 'ACTIVE',
        })
      ).toBe(STUDENT_LIFECYCLE_STATES.EMAIL_VERIFICATION_PENDING);

      expect(
        resolveStudentLifecycleState({
          is_email_verified: true,
          email: 'verified@kucet.ac.in',
          password_hash: null,
          student_status: 'ACTIVE',
          academic_status: 'ACTIVE',
        })
      ).toBe(STUDENT_LIFECYCLE_STATES.PASSWORD_SETUP_PENDING);

      const active = {
        is_email_verified: true,
        email: 'active@kucet.ac.in',
        password_hash: '$2b$12$hash',
        student_status: 'ACTIVE',
        academic_status: 'REGULAR',
      };
      expect(resolveStudentLifecycleState(active)).toBe(STUDENT_LIFECYCLE_STATES.ACTIVE);
      expect(isStudentOnboardingComplete(active)).toBe(true);

      // Inconsistent / restricted states -> RECOVERY_REQUIRED
      expect(
        resolveStudentLifecycleState({
          is_email_verified: false,
          email: 'legacy@kucet.ac.in',
          password_hash: '$2b$12$hash',
          student_status: 'ACTIVE',
          academic_status: 'ACTIVE',
        })
      ).toBe(STUDENT_LIFECYCLE_STATES.RECOVERY_REQUIRED);

      expect(
        resolveStudentLifecycleState({
          is_email_verified: true,
          email: null,
          password_hash: null,
          student_status: 'ACTIVE',
          academic_status: 'ACTIVE',
        })
      ).toBe(STUDENT_LIFECYCLE_STATES.RECOVERY_REQUIRED);

      expect(
        resolveStudentLifecycleState({
          is_email_verified: true,
          email: 'suspended@kucet.ac.in',
          password_hash: '$2b$12$hash',
          student_status: 'DISCONTINUED',
          academic_status: 'ACTIVE',
        })
      ).toBe(STUDENT_LIFECYCLE_STATES.RECOVERY_REQUIRED);
    });
  });

  describe('2. Email-OTP Binding & Atomicity', () => {
    it('rejects OTP issued for email A when submitted with email B', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({
        roll_no: '24567T0942',
        role: 'student',
      });

      const otp = '654321';
      mockOtpFindFirst.mockResolvedValueOnce({
        id: 10,
        identifier: '24567T0942',
        otp_code: hashStudentEmailOtp(otp, 'legit@kucet.ac.in'),
        expires_at: new Date(Date.now() + 5 * 60 * 1000),
      });

      const res = await verifyEmailOtp(
        makeJsonReq({ otp, email: 'attacker@kucet.ac.in' })
      );
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toBe('Invalid or expired OTP.');
      expect(mockUpdateSetWhere).not.toHaveBeenCalled();
    });

    it('rejects duplicate email already claimed by another student at verify time', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({
        roll_no: '24567T0942',
        role: 'student',
      });

      mockSelectFromWhereLimit.mockResolvedValueOnce([{ roll_no: '24567T0999' }]);

      const res = await verifyEmailOtp(
        makeJsonReq({ otp: '123456', email: normalizeStudentEmail('taken@kucet.ac.in') })
      );
      expect(res.status).toBe(409);
    });

    it('prevents concurrent OTP reuse when atomic delete affects 0 rows', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({
        roll_no: '24567T0942',
        role: 'student',
      });

      const otp = '112233';
      const email = 'student@kucet.ac.in';
      mockOtpFindFirst.mockResolvedValueOnce({
        id: 11,
        identifier: '24567T0942',
        otp_code: hashStudentEmailOtp(otp, email),
        expires_at: new Date(Date.now() + 5 * 60 * 1000),
      });
      mockDeleteWhere.mockResolvedValueOnce([{ affectedRows: 0 }]);

      const res = await verifyEmailOtp(makeJsonReq({ otp, email }));
      expect(res.status).toBe(400);
      expect(mockUpdateSetWhere).not.toHaveBeenCalled();
    });
  });

  describe('3. Permanent Password Setup Hardening', () => {
    it('rejects weak passwords on /api/student/set-password', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({
        roll_no: '24567T0942',
        role: 'student',
      });

      const res = await setPassword(
        makeJsonReq({ rollno: '24567T0942', password: 'weak' })
      );
      expect(res.status).toBe(400);
      expect(mockStudentFindFirst).not.toHaveBeenCalled();
    });

    it('blocks restricted student accounts from setting a password', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({
        roll_no: '24567T0942',
        role: 'student',
      });
      mockStudentFindFirst.mockResolvedValueOnce({
        id: 42,
        password_hash: null,
        is_email_verified: true,
        student_status: 'DISCONTINUED',
        academic_status: 'ACTIVE',
      });

      const res = await setPassword(
        makeJsonReq({ rollno: '24567T0942', password: 'StrongPass@123' })
      );
      expect(res.status).toBe(403);
    });

    it('guards against concurrent initial password creation race (affectedRows === 0)', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({
        roll_no: '24567T0942',
        role: 'student',
      });
      mockStudentFindFirst.mockResolvedValueOnce({
        id: 42,
        password_hash: null,
        is_email_verified: true,
        student_status: 'ACTIVE',
        academic_status: 'ACTIVE',
      });
      mockUpdateSetWhere.mockResolvedValueOnce([{ affectedRows: 0 }]);

      const res = await setPassword(
        makeJsonReq({ rollno: '24567T0942', password: 'StrongPass@123' })
      );
      expect(res.status).toBe(409);
    });
  });

  describe('4. Verified-Email / No-Password Recovery via Forgot-Password Endpoint', () => {
    it('sends an Initial Password Setup email (not Password Reset) when is_email_verified=1 and password_hash=NULL', async () => {
      mockStudentFindFirst.mockResolvedValueOnce({
        email: 'verified.nopw@kucet.ac.in',
        password_hash: null,
        is_email_verified: true,
        student_status: 'ACTIVE',
      });

      const res = await studentForgotPost(
        makeJsonReq({ rollno: '24567T0942' }, 'https://kucet.tech/api/auth/forgot-password/student')
      );
      expect(res.status).toBe(200);
      expect(mockSendInstitutionalEmail).toHaveBeenCalledTimes(1);
      const emailArgs = mockSendInstitutionalEmail.mock.calls[0][0];
      expect(emailArgs.to).toBe('verified.nopw@kucet.ac.in');
      expect(emailArgs.subject).toContain('Complete Your KUCET Account Setup');
      expect(emailArgs.title).toBe('Initial Password Setup');
      expect(emailArgs.action.label).toBe('Set Permanent Password');
    });

    it('sends no email when is_email_verified=0 while returning generic 200', async () => {
      mockStudentFindFirst.mockResolvedValueOnce({
        email: 'unverified@kucet.ac.in',
        password_hash: null,
        is_email_verified: false,
        student_status: 'ACTIVE',
      });

      const res = await studentForgotPost(
        makeJsonReq({ rollno: '24567T0943' }, 'https://kucet.tech/api/auth/forgot-password/student')
      );
      expect(res.status).toBe(200);
      expect(mockSendInstitutionalEmail).not.toHaveBeenCalled();
    });
  });

  describe('5. Proxy Onboarding Enforcement on Protected Student APIs', () => {
    async function makeStudentCookieToken(claims) {
      const secret = new TextEncoder().encode('temporary_secret_at_least_32_chars_long');
      return new SignJWT({
        student_id: 42,
        roll_no: '24567T0942',
        name: 'Test Student',
        role: 'student',
        ...claims,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(secret);
    }

    function makeNextRequest(pathname, token) {
      const url = new URL(`https://kucet.tech${pathname}`);
      return {
        nextUrl: url,
        url: url.toString(),
        headers: new Headers({ host: 'kucet.tech' }),
        cookies: {
          get: (name) => (name === 'student_auth' && token ? { value: token } : undefined),
        },
      };
    }

    it('blocks protected /api/student/requests with 403 ONBOARDING_INCOMPLETE when password is not set', async () => {
      const token = await makeStudentCookieToken({
        is_email_verified: true,
        has_password_set: false,
      });
      const res = await proxy(makeNextRequest('/api/student/requests', token));
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.code).toBe('ONBOARDING_INCOMPLETE');
    });

    it('allows /api/student/set-password when email is verified and password is not yet set', async () => {
      const token = await makeStudentCookieToken({
        is_email_verified: true,
        has_password_set: false,
      });
      const res = await proxy(makeNextRequest('/api/student/set-password', token));
      expect(res.status).toBe(200);
    });
  });
});
