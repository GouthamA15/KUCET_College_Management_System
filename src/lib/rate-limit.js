import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { db } from '@/db';
import { rateLimits } from '@/db/schema';
import { eq, sql, lt, and } from 'drizzle-orm';
import logger from '@/lib/logger';
import crypto from 'crypto';

// ── Singleton Redis + Ratelimit instances (initialized once at module load) ──────────────
let _redisClient = null;
let _ioRedisClient = null;
let _ioRedisUrl = null;
let _ioRedisCooldownUntil = 0;
const IOREDIS_COOLDOWN_MS = 30_000;

const TCP_RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return current
`;

function _getRedisClient() {
  if (_redisClient) return _redisClient;
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    _redisClient = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  }
  return _redisClient;
}

function _getRatelimit(limit, windowSeconds) {
  const redis = _getRedisClient();
  if (!redis) return null;
  return new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(limit, `${windowSeconds} s`),
    analytics: true,
    prefix: '@upstash/ratelimit/kucet',
  });
}

async function _getTcpRedisClient() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) return null;
  if (Date.now() < _ioRedisCooldownUntil) return null;

  if (_ioRedisClient && _ioRedisUrl === redisUrl) {
    return _ioRedisClient;
  }

  const { default: IoRedis } = await import('ioredis');
  const client = new IoRedis(redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 400,
    retryStrategy: () => null,
  });
  client.on('error', () => {
    // Prevent unhandled ioredis socket errors; failure handled per call
  });
  _ioRedisClient = client;
  _ioRedisUrl = redisUrl;
  return _ioRedisClient;
}

// ── Process-level Bounded In-Memory Fallback Cache (Per-Process) ─────────────────────────
// MULTI-INSTANCE LIMITATION: An in-memory Map only guards the current Node.js worker/process.
// Under horizontal scaling (N replicas without shared Redis or MySQL), effective capacity is
// bounded per replica (up to N * limit). For sensitive endpoints passing `failClosed: true`:
//   1. Expired entries are pruned first.
//   2. If capacity (MEMORY_CACHE_MAX_ENTRIES) remains full, active lockouts are NEVER evicted;
//      new unseen keys fail closed ({ success: false, remaining: 0, reason: 'FALLBACK_EXHAUSTED' }).
//   3. When RATE_LIMIT_MULTI_INSTANCE === 'true', failing both Redis & MySQL fails closed
//      immediately without permitting unshared per-process fallback bypasses.
const MEMORY_CACHE_MAX_ENTRIES = 5000;
const _memoryCache = new Map();

function _pruneExpiredMemoryCache(now) {
  for (const [k, v] of _memoryCache.entries()) {
    if (v.expireAt <= now) {
      _memoryCache.delete(k);
    }
  }
}

function _checkMemoryRateLimit(key, limit, windowSeconds, failClosed = false) {
  const now = Date.now();
  _pruneExpiredMemoryCache(now);

  const existing = _memoryCache.get(key);
  if (!existing || existing.expireAt <= now) {
    // Check fallback capacity exhaustion BEFORE admitting a new key
    if (_memoryCache.size >= MEMORY_CACHE_MAX_ENTRIES) {
      if (failClosed) {
        logger.error({ keyPrefix: String(key).slice(0, 24) }, '[RATE_LIMIT_FALLBACK_EXHAUSTED] Denying request (failClosed=true)');
        return { success: false, remaining: 0, backend: 'memory', reason: 'FALLBACK_EXHAUSTED' };
      }
      // Best-effort eviction for non-critical fail-open routes only
      const keysToDelete = Array.from(_memoryCache.keys()).slice(0, Math.floor(MEMORY_CACHE_MAX_ENTRIES * 0.2));
      for (const k of keysToDelete) {
        _memoryCache.delete(k);
      }
    }

    _memoryCache.set(key, {
      count: 1,
      expireAt: now + windowSeconds * 1000,
    });
    return { success: true, remaining: Math.max(0, limit - 1), backend: 'memory' };
  }

  if (existing.count >= limit) {
    return { success: false, remaining: 0, backend: 'memory' };
  }

  existing.count += 1;
  return { success: true, remaining: Math.max(0, limit - existing.count), backend: 'memory' };
}

function isDuplicateKeyError(err) {
  return Boolean(
    err &&
    (err.code === 'ER_DUP_ENTRY' ||
      err.errno === 1062 ||
      (typeof err.message === 'string' && err.message.includes('Duplicate entry')))
  );
}

function isLocalDevelopmentBypass() {
  return (
    process.env.NODE_ENV === 'development' &&
    process.env.NEXT_PUBLIC_WORKING_ENV !== 'staging' &&
    process.env.ENABLE_DEV_RATE_LIMIT_BYPASS === 'true'
  );
}

/**
 * Robust 3-Tier Rate Limiter:
 *   1. Upstash Redis (Primary - distributed)
 *   2. MySQL `rate_limits` table (Secondary - shared persistent DB with atomic race handling)
 *   3. Bounded In-Memory Cache (Tertiary - single-process degraded mode; fail-closed on exhaustion)
 *
 * @param {string} key - Unique key for the limit
 * @param {number} limit - Max allowed points
 * @param {number} windowSeconds - Time window in seconds
 * @param {object} [options] - Configuration options
 * @param {boolean} [options.failClosed=false] - Enforce fail-closed protection on fallback exhaustion or store failure
 * @returns {Promise<{success: boolean, remaining: number, backend?: string, reason?: string}>}
 */
export async function checkRateLimit(key, limit, windowSeconds, options = {}) {
  if (isLocalDevelopmentBypass()) {
    return { success: true, remaining: limit, backend: 'dev-bypass' };
  }

  const failClosed = Boolean(options?.failClosed);

  // 1. Try Upstash Redis first (Distributed REST - if configured)
  const rl = _getRatelimit(limit, windowSeconds);
  if (rl) {
    try {
      const { success, remaining } = await rl.limit(key);
      return { success, remaining, backend: 'redis' };
    } catch (redisError) {
      logger.error({ err: redisError?.message }, '[RATE_LIMIT_REDIS_FAILURE] Falling back to next tier');
    }
  }

  // 1b. Try Self-Hosted TCP Redis (VPS Docker REDIS_URL via ioredis)
  if (process.env.REDIS_URL) {
    try {
      const tcpRedis = await _getTcpRedisClient();
      if (tcpRedis) {
        const windowMs = Math.max(1000, Math.round(windowSeconds * 1000));
        const namespacedKey = `@kucet/ratelimit:${key}`;
        const count = Number(await tcpRedis.eval(TCP_RATE_LIMIT_LUA, 1, namespacedKey, String(windowMs)));
        if (Number.isFinite(count) && count > 0) {
          return {
            success: count <= limit,
            remaining: Math.max(0, limit - count),
            backend: 'redis-tcp',
          };
        }
      }
    } catch (tcpErr) {
      _ioRedisCooldownUntil = Date.now() + IOREDIS_COOLDOWN_MS;
      logger.error({ err: tcpErr?.message }, '[RATE_LIMIT_TCP_REDIS_FAILURE] Falling back to MySQL');
    }
  }

  // 2. Fallback to MySQL (Drizzle) - Shared across instances
  let dbFailed = false;
  try {
    const now = new Date();

    // Occasional cleanup (10% chance) — isolated so cleanup errors never trigger dbFailed
    if (Math.random() < 0.1 && db?.delete) {
      try {
        const cleanupPromise = db.delete(rateLimits)?.where?.(lt(rateLimits.expire_at, now))?.execute?.();
        if (cleanupPromise && typeof cleanupPromise.catch === 'function') {
          cleanupPromise.catch((e) => logger.error({ err: e?.message }, '[RATE_LIMIT_CLEANUP_ERROR]'));
        }
      } catch {
        // Ignore non-critical cleanup errors
      }
    }

    if (db?.query?.rateLimits) {
      const existing = await db.query.rateLimits.findFirst({
        where: eq(rateLimits.key_name, key)
      });

      if (!existing) {
        const expireAt = new Date(now.getTime() + windowSeconds * 1000);
        try {
          await db.insert(rateLimits).values({
            key_name: key,
            points: 1,
            expire_at: expireAt
          });
          return { success: true, remaining: Math.max(0, limit - 1), backend: 'mysql' };
        } catch (insertErr) {
          // Concurrent insert race on fresh key: re-read & increment atomically instead of bypassing
          if (isDuplicateKeyError(insertErr)) {
            const raced = await db.query.rateLimits.findFirst({
              where: eq(rateLimits.key_name, key)
            });
            if (raced) {
              if (raced.points >= limit && new Date(raced.expire_at) >= now) {
                return { success: false, remaining: 0, backend: 'mysql' };
              }
              await db.update(rateLimits)
                .set({ points: sql`${rateLimits.points} + 1` })
                .where(eq(rateLimits.key_name, key));
              return { success: true, remaining: Math.max(0, limit - (raced.points + 1)), backend: 'mysql' };
            }
          }
          throw insertErr;
        }
      }

      if (new Date(existing.expire_at) < now) {
        const newExpireAt = new Date(now.getTime() + windowSeconds * 1000);
        await db.update(rateLimits)
          .set({ points: 1, expire_at: newExpireAt })
          .where(eq(rateLimits.key_name, key));
        return { success: true, remaining: Math.max(0, limit - 1), backend: 'mysql' };
      }

      if (existing.points >= limit) {
        return { success: false, remaining: 0, backend: 'mysql' };
      }

      // Guard increment with current limit predicate so concurrent updates cannot over-admit
      const [updateResult] = await db.update(rateLimits)
        .set({ points: sql`${rateLimits.points} + 1` })
        .where(and(eq(rateLimits.key_name, key), lt(rateLimits.points, limit)));

      if (updateResult && updateResult.affectedRows === 0) {
        return { success: false, remaining: 0, backend: 'mysql' };
      }

      return { success: true, remaining: Math.max(0, limit - (existing.points + 1)), backend: 'mysql' };
    }
  } catch (dbError) {
    dbFailed = true;
    logger.error({ err: dbError?.message }, '[RATE_LIMIT_DB_ERROR] Persistent rate-limit store unavailable');
  }

  // If deployed in strict multi-instance mode and BOTH distributed stores failed, fail closed on sensitive endpoints
  if (failClosed && dbFailed && process.env.RATE_LIMIT_MULTI_INSTANCE === 'true') {
    logger.error({ keyPrefix: String(key).slice(0, 24) }, '[RATE_LIMIT_DISTRIBUTED_FAILURE] Denying request (multi-instance failClosed)');
    return { success: false, remaining: 0, backend: 'none', reason: 'DISTRIBUTED_STORE_UNAVAILABLE' };
  }

  // 3. Fallback to Bounded In-Memory Cache (single-instance safety net; fails closed on exhaustion)
  try {
    return _checkMemoryRateLimit(key, limit, windowSeconds, failClosed);
  } catch (memError) {
    logger.error({ err: memError?.message }, '[RATE_LIMIT_MEMORY_ERROR]');
    if (failClosed) {
      return { success: false, remaining: 0, backend: 'memory', reason: 'MEMORY_ERROR_FAIL_CLOSED' };
    }
    return { success: true, remaining: 1, backend: 'memory' };
  }
}

/**
 * Clears a rate-limit key across all configured stores (Redis, TCP Redis, MySQL, memory).
 * Used to clear account lockouts after a verified password reset.
 */
export async function resetRateLimit(key) {
  if (!key) return;
  const rlRedis = _getRedisClient();
  if (rlRedis) {
    try {
      await rlRedis.del(`@upstash/ratelimit/kucet:${key}`);
    } catch (err) {
      logger.warn({ err: err?.message }, '[RATE_LIMIT_RESET_REDIS_ERROR]');
    }
  }

  if (process.env.REDIS_URL) {
    try {
      const tcpRedis = await _getTcpRedisClient();
      if (tcpRedis) {
        await tcpRedis.del(`@kucet/ratelimit:${key}`);
      }
    } catch (err) {
      logger.warn({ err: err?.message }, '[RATE_LIMIT_RESET_TCP_REDIS_ERROR]');
    }
  }

  if (db?.delete) {
    try {
      await db.delete(rateLimits).where(eq(rateLimits.key_name, key));
    } catch (err) {
      logger.warn({ err: err?.message }, '[RATE_LIMIT_RESET_DB_ERROR]');
    }
  }

  _memoryCache.delete(key);
}

/**
 * Generates a Tiered Rate Limit Key combining IP, User-Agent, and optional discriminator (e.g. email).
 * Prevents locking out an entire campus sharing a single NAT IP.
 */
export function getTieredKey(req, prefix, discriminator = null) {
  let clientIp = 'unknown_ip';
  if (req.ip) {
    clientIp = req.ip;
  } else {
    const xForwardedFor = req.headers.get('x-forwarded-for');
    if (xForwardedFor) {
      clientIp = xForwardedFor.split(',')[0].trim();
    }
  }

  const userAgent = req.headers.get('user-agent') || 'unknown_ua';
  const rawIdentity = discriminator
    ? `${clientIp}-${userAgent}-${String(discriminator).trim().toLowerCase()}`
    : `${clientIp}-${userAgent}`;
  const deviceHash = crypto.createHash('md5').update(rawIdentity).digest('hex');

  return `${prefix}:${deviceHash}`;
}

// Export internals strictly for unit testing
export const _testInternals = {
  MEMORY_CACHE_MAX_ENTRIES,
  getMemoryCacheSize: () => _memoryCache.size,
  clearMemoryCache: () => _memoryCache.clear(),
  seedMemoryEntry: (key, count, expireAt) => _memoryCache.set(key, { count, expireAt }),
  checkMemoryRateLimit: _checkMemoryRateLimit,
  resetClients: () => {
    _redisClient = null;
    _ioRedisClient = null;
    _ioRedisUrl = null;
    _ioRedisCooldownUntil = 0;
  },
};
