import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

const TEST_ENC_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENCRYPTION_KEY = TEST_ENC_KEY;

const mockSelect = vi.fn();
const mockUpdate = vi.fn();
const mockInsert = vi.fn();
const mockTransaction = vi.fn();
const mockSendInstitutionalEmail = vi.fn();
const mockEnqueueJob = vi.fn();

vi.mock('@/db', () => ({
  db: {
    select: (...args) => mockSelect(...args),
    update: (...args) => mockUpdate(...args),
    insert: (...args) => mockInsert(...args),
    transaction: (...args) => mockTransaction(...args),
  },
}));

vi.mock('@/lib/email', () => ({
  sendInstitutionalEmail: (...args) => mockSendInstitutionalEmail(...args),
  getTrustedResetBaseUrl: () => 'https://cms.kucet.ac.in',
  getBaseUrl: () => 'https://cms.kucet.ac.in',
}));

vi.mock('@/lib/queue', () => ({
  enqueueJob: (...args) => mockEnqueueJob(...args),
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  generateInitialPassword,
  encryptTemporaryPassword,
  computeBackoffSeconds,
  StaffOnboardingDeliveryService,
} from '@/services/identity/StaffOnboardingDeliveryService';
import { decrypt } from '@/lib/encryption';

describe('StaffOnboardingDeliveryService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ENCRYPTION_KEY = TEST_ENC_KEY;
    delete process.env.QSTASH_TOKEN;
    delete process.env.QSTASH_CURRENT_SIGNING_KEY;
  });

  it('generates cryptographically strong unique passwords meeting complexity rules', () => {
    const p1 = generateInitialPassword();
    const p2 = generateInitialPassword();
    expect(p1).not.toBe(p2);
    expect(p1.length).toBeGreaterThanOrEqual(16);
    expect(/[A-Z]/.test(p1)).toBe(true);
    expect(/[a-z]/.test(p1)).toBe(true);
    expect(/[0-9]/.test(p1)).toBe(true);
    expect(/[^A-Za-z0-9]/.test(p1)).toBe(true);
  });

  it('encrypts temporary passwords with AES-256-GCM (never plaintext)', () => {
    const raw = generateInitialPassword();
    const enc = encryptTemporaryPassword(raw);
    expect(enc).not.toBe(raw);
    expect(enc.includes(raw)).toBe(false);
    expect(enc.split(':').length).toBe(3);
    expect(decrypt(enc)).toBe(raw);
  });

  it('computes increasing exponential backoff delays', () => {
    expect(computeBackoffSeconds(1)).toBe(60);
    expect(computeBackoffSeconds(2)).toBe(300);
    expect(computeBackoffSeconds(3)).toBe(900);
    expect(computeBackoffSeconds(4)).toBe(3600);
    expect(computeBackoffSeconds(5)).toBe(14400);
  });

  it('is idempotent when job is already SENT', async () => {
    mockSelect.mockReturnValue({
      from: () => ({
        where: () => ({
          limit: async () => [{ id: 10, status: 'SENT', message_id: 'msg_123' }],
        }),
      }),
    });

    const res = await StaffOnboardingDeliveryService.attemptJobDelivery(10);
    expect(res.success).toBe(true);
    expect(res.alreadySent).toBe(true);
    expect(mockSendInstitutionalEmail).not.toHaveBeenCalled();
  });

  it('activates account and wipes encrypted_password ONLY after email provider confirms success', async () => {
    const tempPassword = generateInitialPassword();
    const encrypted = encryptTemporaryPassword(tempPassword);
    const updateCalls = [];
    const insertCalls = [];

    mockSelect.mockReturnValue({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 21,
              staff_account_id: 99,
              job_type: 'APPROVAL_CREDENTIALS',
              recipient_email: 'faculty@kucet.ac.in',
              recipient_name: 'Dr. Test',
              employee_id: 'KU-ABC123-9999',
              assigned_role: 'FACULTY',
              encrypted_password: encrypted,
              status: 'PENDING',
              attempt_count: 0,
              max_attempts: 5,
            },
          ],
        }),
      }),
    });

    mockUpdate.mockReturnValue({
      set: (vals) => ({
        where: async () => {
          updateCalls.push(vals);
          return [{ affectedRows: 1 }];
        },
      }),
    });

    mockSendInstitutionalEmail.mockResolvedValue({ success: true, messageId: 'brevo_1' });

    mockTransaction.mockImplementation(async (cb) => {
      const tx = {
        update: () => ({
          set: (vals) => ({
            where: async () => {
              updateCalls.push(vals);
              return [{ affectedRows: 1 }];
            },
          }),
        }),
        insert: () => ({
          values: async (vals) => {
            insertCalls.push(vals);
            return [{ insertId: 1 }];
          },
        }),
      };
      return cb(tx);
    });

    const res = await StaffOnboardingDeliveryService.attemptJobDelivery(21);
    expect(res.success).toBe(true);
    expect(res.status).toBe('SENT');
    expect(res.accountActivated).toBe(true);

    // Email includes warning that password was generated cryptographically
    const emailArg = mockSendInstitutionalEmail.mock.calls[0][0];
    expect(emailArg.bodyHtml).toContain('cryptographically generated');
    expect(emailArg.bodyText).toContain(tempPassword);
    expect(emailArg.bodyText).toContain('KU-ABC123-9999');
    expect(emailArg.infoRows.some((r) => r.label === 'Login ID / Employee ID' && r.value.includes('KU-ABC123-9999'))).toBe(true);
    expect(emailArg.infoRows.some((r) => r.label === 'Initial Password')).toBe(true);

    // encrypted_password wiped and account set to ACTIVE
    expect(updateCalls.some((u) => u.status === 'SENT' && u.encrypted_password === null)).toBe(true);
    expect(updateCalls.some((u) => u.account_status === 'ACTIVE')).toBe(true);

    // Audit log does NOT contain plaintext or encrypted password
    const auditJson = JSON.stringify(insertCalls);
    expect(auditJson.includes(tempPassword)).toBe(false);
    expect(auditJson.includes(encrypted)).toBe(false);
  });

  it('keeps account inactive and schedules retry when email provider returns { success: false }', async () => {
    const tempPassword = generateInitialPassword();
    const encrypted = encryptTemporaryPassword(tempPassword);
    const updateCalls = [];

    mockSelect.mockReturnValue({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 22,
              staff_account_id: 100,
              job_type: 'APPROVAL_CREDENTIALS',
              recipient_email: 'fail@kucet.ac.in',
              recipient_name: 'Prof. Fail',
              employee_id: 'KU-FAIL-0001',
              assigned_role: 'FACULTY',
              encrypted_password: encrypted,
              status: 'PENDING',
              attempt_count: 0,
              max_attempts: 5,
            },
          ],
        }),
      }),
    });

    mockUpdate.mockReturnValue({
      set: (vals) => ({
        where: async () => {
          updateCalls.push(vals);
          return [{ affectedRows: 1 }];
        },
      }),
    });

    mockSendInstitutionalEmail.mockResolvedValue({ success: false, message: 'Brevo 503 Unavailable' });

    const res = await StaffOnboardingDeliveryService.attemptJobDelivery(22);
    expect(res.success).toBe(false);
    expect(res.status).toBe('FAILED');
    expect(res.accountActivated).toBe(false);
    expect(res.nextRetryAt).toBeTruthy();
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(updateCalls.some((u) => u.account_status === 'ACTIVE')).toBe(false);
  });

  it('sends rejection notice containing the exact rejection reason', async () => {
    mockSelect.mockReturnValue({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 30,
              staff_account_id: null,
              job_type: 'REJECTION_NOTICE',
              recipient_email: 'rej@kucet.ac.in',
              recipient_name: 'Rejected Applicant',
              assigned_role: 'ADMISSION_STAFF',
              rejection_reason: 'Incomplete institutional verification documents',
              status: 'PENDING',
              attempt_count: 0,
              max_attempts: 5,
            },
          ],
        }),
      }),
    });

    mockUpdate.mockReturnValue({
      set: () => ({ where: async () => [{ affectedRows: 1 }] }),
    });

    mockSendInstitutionalEmail.mockResolvedValue({ success: true, messageId: 'rej_1' });
    mockTransaction.mockImplementation(async (cb) =>
      cb({
        update: () => ({ set: () => ({ where: async () => [{ affectedRows: 1 }] }) }),
        insert: () => ({ values: async () => [{ insertId: 1 }] }),
      })
    );

    const res = await StaffOnboardingDeliveryService.attemptJobDelivery(30);
    expect(res.success).toBe(true);
    const emailArg = mockSendInstitutionalEmail.mock.calls[0][0];
    expect(emailArg.bodyHtml).toContain('Incomplete institutional verification documents');
    expect(emailArg.bodyText).toContain('Incomplete institutional verification documents');
  });
});
