import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checkRateLimit, _testInternals } from '@/lib/rate-limit';

const { mockRedisLimit, mockIoRedisEval } = vi.hoisted(() => ({
  mockRedisLimit: vi.fn(),
  mockIoRedisEval: vi.fn(),
}));

vi.mock('ioredis', () => ({
  default: vi.fn(function () {
    return {
      eval: mockIoRedisEval,
      on: vi.fn(),
    };
  }),
}));

vi.mock('@upstash/redis', () => ({
  Redis: vi.fn(function () { return {}; }),
}));

vi.mock('@upstash/ratelimit', () => {
  const RatelimitMock = vi.fn(function () {
    return { limit: mockRedisLimit };
  });
  RatelimitMock.slidingWindow = vi.fn();
  return { Ratelimit: RatelimitMock };
});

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

describe('SEC-03: Robust 3-Tier Rate Limiter & Fail-Closed Protection Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _testInternals.clearMemoryCache();
    _testInternals.resetClients();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.REDIS_URL;
    delete process.env.RATE_LIMIT_MULTI_INSTANCE;
  });

  it('1. Redis Failure Fallback: cleanly falls back to MySQL when Upstash Redis throws', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://mock-redis.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'mock-token';
    mockRedisLimit.mockRejectedValueOnce(new Error('ETIMEDOUT Redis Socket Timeout'));

    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockResolvedValueOnce(null);
    db.insert.mockReturnValueOnce({ values: vi.fn().mockResolvedValueOnce({}) });

    const res = await checkRateLimit('redis-fail-key', 5, 60, { failClosed: true });
    expect(res.success).toBe(true);
    expect(res.backend).toBe('mysql');
    expect(res.remaining).toBe(4);
  });

  it('2. Database Failure Fallback: falls back to bounded in-memory limiter and enforces limits', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValue(new Error('Connection terminated'));

    const testKey = 'test-fallback-key-1';

    const res1 = await checkRateLimit(testKey, 3, 60, { failClosed: true });
    expect(res1).toMatchObject({ success: true, remaining: 2, backend: 'memory' });

    const res2 = await checkRateLimit(testKey, 3, 60, { failClosed: true });
    expect(res2).toMatchObject({ success: true, remaining: 1, backend: 'memory' });

    const res3 = await checkRateLimit(testKey, 3, 60, { failClosed: true });
    expect(res3).toMatchObject({ success: true, remaining: 0, backend: 'memory' });

    // 4th attempt - exceeded
    const res4 = await checkRateLimit(testKey, 3, 60, { failClosed: true });
    expect(res4).toMatchObject({ success: false, remaining: 0, backend: 'memory' });
  });

  it('3. Multi-Instance Protection: fails closed immediately if distributed stores fail while RATE_LIMIT_MULTI_INSTANCE=true', async () => {
    process.env.RATE_LIMIT_MULTI_INSTANCE = 'true';
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValueOnce(new Error('MySQL unreachable'));

    const res = await checkRateLimit('multi-instance-otp', 5, 600, { failClosed: true });
    expect(res.success).toBe(false);
    expect(res.remaining).toBe(0);
    expect(res.reason).toBe('DISTRIBUTED_STORE_UNAVAILABLE');
  });

  it('4. Fallback Cache Exhaustion: fails closed instead of evicting active lockouts when failClosed=true', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValue(new Error('DB Offline'));

    const futureExpiry = Date.now() + 60_000;
    // Fill fallback memory cache up to MEMORY_CACHE_MAX_ENTRIES (5000)
    for (let i = 0; i < _testInternals.MEMORY_CACHE_MAX_ENTRIES; i++) {
      _testInternals.seedMemoryEntry(`attacker_flood_${i}`, 1, futureExpiry);
    }
    expect(_testInternals.getMemoryCacheSize()).toBe(_testInternals.MEMORY_CACHE_MAX_ENTRIES);

    // Unseen key under failClosed=true must be rejected cleanly with FALLBACK_EXHAUSTED
    const res = await checkRateLimit('legit_or_new_key', 5, 60, { failClosed: true });
    expect(res.success).toBe(false);
    expect(res.remaining).toBe(0);
    expect(res.reason).toBe('FALLBACK_EXHAUSTED');
    // Existing entries were NOT evicted
    expect(_testInternals.getMemoryCacheSize()).toBe(_testInternals.MEMORY_CACHE_MAX_ENTRIES);
  });

  it('5. Simultaneous Requests: enforces linearizable limits under parallel load without bypassing', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValue(new Error('DB Offline'));

    const key = 'concurrent-burst-key';
    const results = await Promise.all(
      Array.from({ length: 10 }, () => checkRateLimit(key, 4, 60, { failClosed: true }))
    );

    const allowed = results.filter((r) => r.success);
    const blocked = results.filter((r) => !r.success);
    expect(allowed.length).toBe(4);
    expect(blocked.length).toBe(6);
  });

  it('6. MySQL Insert Race Handling (ER_DUP_ENTRY): simultaneous insert race increments existing key instead of failing', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst
      .mockResolvedValueOnce(null) // First read returns null
      .mockResolvedValueOnce({ key_name: 'race-key', points: 1, expire_at: new Date(Date.now() + 60_000) });

    const dupError = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
    db.insert.mockReturnValueOnce({
      values: vi.fn().mockRejectedValueOnce(dupError),
    });
    db.update.mockReturnValueOnce({
      set: vi.fn().mockReturnValueOnce({
        where: vi.fn().mockResolvedValueOnce([{ affectedRows: 1 }]),
      }),
    });

    const res = await checkRateLimit('race-key', 5, 60, { failClosed: true });
    expect(res.success).toBe(true);
    expect(res.backend).toBe('mysql');
    expect(res.remaining).toBe(3);
  });

  it('7. Resets memory counter cleanly after window expires', async () => {
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockRejectedValue(new Error('DB Offline'));

    const testKey = 'test-expire-key';
    const res1 = await checkRateLimit(testKey, 1, 0.01, { failClosed: true });
    expect(res1.success).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 30));

    const res2 = await checkRateLimit(testKey, 1, 0.01, { failClosed: true });
    expect(res2.success).toBe(true);
  });

  it('8. Self-Hosted TCP Redis (REDIS_URL): uses Docker/VPS Redis Tier 1b and falls back cleanly on error', async () => {
    process.env.REDIS_URL = 'redis://redis:6379';
    mockIoRedisEval.mockResolvedValueOnce(1).mockResolvedValueOnce(4);

    const allowed = await checkRateLimit('vps-login-key', 3, 900, { failClosed: true });
    expect(allowed).toEqual({ success: true, remaining: 2, backend: 'redis-tcp' });

    const blocked = await checkRateLimit('vps-login-key', 3, 900, { failClosed: true });
    expect(blocked).toEqual({ success: false, remaining: 0, backend: 'redis-tcp' });

    // If TCP Redis disconnects, fail over to MySQL Tier 2
    mockIoRedisEval.mockRejectedValueOnce(new Error('ECONNREFUSED redis:6379'));
    const { db } = await import('@/db');
    db.query.rateLimits.findFirst.mockResolvedValueOnce(null);
    db.insert.mockReturnValueOnce({ values: vi.fn().mockResolvedValueOnce({}) });

    const failover = await checkRateLimit('vps-login-key-2', 3, 900, { failClosed: true });
    expect(failover).toEqual({ success: true, remaining: 2, backend: 'mysql' });
  });

  it('9. Self-Hosted TCP Redis OOM & Lua Script Error: falls back to MySQL, and fails closed when MySQL also fails in multi-instance mode', async () => {
    process.env.REDIS_URL = 'redis://redis:6379';
    const { db } = await import('@/db');

    // A. Redis OOM error -> must NOT silently allow; falls over to MySQL
    mockIoRedisEval.mockRejectedValueOnce(new Error("OOM command not allowed when used memory > 'maxmemory'."));
    db.query.rateLimits.findFirst.mockResolvedValueOnce(null);
    db.insert.mockReturnValueOnce({ values: vi.fn().mockResolvedValueOnce({}) });

    const oomFailover = await checkRateLimit('oom-key-1', 5, 300, { failClosed: true });
    expect(oomFailover).toEqual({ success: true, remaining: 4, backend: 'mysql' });

    // B. Reset cooldown, simulate Lua script error / unexpected null -> falls over to MySQL
    _testInternals.resetClients();
    mockIoRedisEval.mockResolvedValueOnce(null);
    db.query.rateLimits.findFirst.mockResolvedValueOnce({
      key_name: 'script-key-1',
      points: 5,
      expire_at: new Date(Date.now() + 60_000),
    });

    const scriptFailover = await checkRateLimit('script-key-1', 5, 300, { failClosed: true });
    expect(scriptFailover).toEqual({ success: false, remaining: 0, backend: 'mysql' });

    // C. Redis OOM + MySQL down + RATE_LIMIT_MULTI_INSTANCE=true -> failClosed rejects request
    _testInternals.resetClients();
    process.env.RATE_LIMIT_MULTI_INSTANCE = 'true';
    mockIoRedisEval.mockRejectedValueOnce(new Error("OOM command not allowed when used memory > 'maxmemory'."));
    db.query.rateLimits.findFirst.mockRejectedValueOnce(new Error('MySQL down'));

    const failClosedRes = await checkRateLimit('oom-multi-key', 5, 300, { failClosed: true });
    expect(failClosedRes.success).toBe(false);
    expect(failClosedRes.remaining).toBe(0);
    expect(failClosedRes.reason).toBe('DISTRIBUTED_STORE_UNAVAILABLE');
  });
});
