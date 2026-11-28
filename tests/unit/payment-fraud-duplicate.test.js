import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PaymentFraudService, PAYMENT_VERIFICATION_STATUS, FRAUD_FLAGS } from '@/services/finance/PaymentFraudService';
import { db } from '@/db';

vi.mock('@/db', () => ({
  db: {
    query: {
      studentRequests: {
        findFirst: vi.fn(),
      },
      studentFeePayments: {
        findFirst: vi.fn(),
      },
    },
  },
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

describe('BUG-03: Payment Duplicate Check Fail-Secure Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fails secure with NEEDS_REVIEW and DATABASE_CHECK_FAILED flag when DB throws on UTR conflict check', async () => {
    db.query.studentFeePayments.findFirst.mockRejectedValue(new Error('Database Connection Terminated'));

    const result = await PaymentFraudService.verifyPaymentEvidence({
      transactionId: '123456789012',
      studentId: 101,
      expectedAmount: 500,
    });

    expect(result.status).toBe(PAYMENT_VERIFICATION_STATUS.NEEDS_REVIEW);
    expect(result.flags).toContain(FRAUD_FLAGS.DATABASE_CHECK_FAILED);
    expect(result.riskScore).toBe(100);
    expect(result.explanations.some(e => e.includes('Database integrity check'))).toBe(true);
  });

  it('fails secure with NEEDS_REVIEW and DATABASE_CHECK_FAILED flag when DB throws on SHA-256 conflict check', async () => {
    db.query.studentFeePayments.findFirst.mockResolvedValue(null);
    db.query.studentRequests.findFirst.mockRejectedValue(new Error('Database Read Timeout'));

    const result = await PaymentFraudService.verifyPaymentEvidence({
      transactionId: '123456789012',
      studentId: 101,
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      expectedAmount: 500,
    });

    expect(result.status).toBe(PAYMENT_VERIFICATION_STATUS.NEEDS_REVIEW);
    expect(result.flags).toContain(FRAUD_FLAGS.DATABASE_CHECK_FAILED);
    expect(result.riskScore).toBe(100);
  });
});
