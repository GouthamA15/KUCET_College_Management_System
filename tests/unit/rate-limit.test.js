import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checkRateLimit, _testInternals } from '@/lib/rate-limit';

vi.mock('@/db', () => ({
  db: {
    query: {
      rateLimits: {
        findFirst: vi.fn(),
      },
    },
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('Robust 3-Tier Rate Limiter Engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _testInternals.clearMemoryCache();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  it('falls back to in-memory cache when DB query fails and enforces limits', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValue(new Error('Connection terminated'));

    const testKey = 'test-fallback-key-1';

    // 1st attempt: limit 3
    const res1 = await checkRateLimit(testKey, 3, 60);
    expect(res1.success).toBe(true);
    expect(res1.remaining).toBe(2);

    // 2nd attempt
    const res2 = await checkRateLimit(testKey, 3, 60);
    expect(res2.success).toBe(true);
    expect(res2.remaining).toBe(1);

    // 3rd attempt
    const res3 = await checkRateLimit(testKey, 3, 60);
    expect(res3.success).toBe(true);
    expect(res3.remaining).toBe(0);

    // 4th attempt - should exceed limit
    const res4 = await checkRateLimit(testKey, 3, 60);
    expect(res4.success).toBe(false);
    expect(res4.remaining).toBe(0);
  });

  it('supports failClosed option when memory rate limit fails or is requested', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValue(new Error('DB Offline'));

    // Check that standard in-memory rate limiting works with failClosed
    const res = await checkRateLimit('failclosed-test', 1, 60, { failClosed: true });
    expect(res.success).toBe(true);
    expect(res.remaining).toBe(0);

    // Second call exceeds
    const res2 = await checkRateLimit('failclosed-test', 1, 60, { failClosed: true });
    expect(res2.success).toBe(false);
    expect(res2.remaining).toBe(0);
  });

  it('resets memory counter after window expires', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValue(new Error('DB Offline'));

    const testKey = 'test-expire-key';
    const res1 = await checkRateLimit(testKey, 1, 0.01); // 10ms window
    expect(res1.success).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 30));

    const res2 = await checkRateLimit(testKey, 1, 0.01);
    expect(res2.success).toBe(true);
  });
});
