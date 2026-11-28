import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { db } from '@/db';
import { rateLimits } from '@/db/schema';
import { eq, sql, lt } from 'drizzle-orm';
import logger from '@/lib/logger';
import crypto from 'crypto';

// ── Singleton Redis + Ratelimit instances (initialized once at module load) ──────────────
let _redisClient = null;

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

// ── Process-level Bounded In-Memory Fallback Cache (LRU approximation with bounded size) ──
const MEMORY_CACHE_MAX_ENTRIES = 5000;
const _memoryCache = new Map();

/**
 * Clean up expired entries in memory cache and enforce max size limit
 */
function _pruneMemoryCache(now) {
  for (const [k, v] of _memoryCache.entries()) {
    if (v.expireAt <= now) {
      _memoryCache.delete(k);
    }
  }
  if (_memoryCache.size >= MEMORY_CACHE_MAX_ENTRIES) {
    // Evict oldest entries if capacity reached
    const keysToDelete = Array.from(_memoryCache.keys()).slice(0, Math.floor(MEMORY_CACHE_MAX_ENTRIES * 0.2));
    for (const k of keysToDelete) {
      _memoryCache.delete(k);
    }
  }
}

/**
 * Check rate limit using process memory cache
 */
function _checkMemoryRateLimit(key, limit, windowSeconds) {
  const now = Date.now();
  _pruneMemoryCache(now);

  const entry = _memoryCache.get(key);
  if (!entry || entry.expireAt <= now) {
    _memoryCache.set(key, {
      count: 1,
      expireAt: now + windowSeconds * 1000,
    });
    return { success: true, remaining: limit - 1 };
  }

  if (entry.count >= limit) {
    return { success: false, remaining: 0 };
  }

  entry.count += 1;
  return { success: true, remaining: limit - entry.count };
}

/**
 * Robust Rate Limiter with 3-tier fallback: Redis (Primary) -> MySQL (Secondary) -> In-Memory (Tertiary)
 * @param {string} key - Unique key for the limit
 * @param {number} limit - Max allowed points
 * @param {number} windowSeconds - Time window in seconds
 * @param {object} [options] - Configuration options
 * @param {boolean} [options.failClosed=false] - If true, denies request on complete failure instead of failing open
 * @returns {Promise<{success: boolean, remaining: number}>}
 */
export async function checkRateLimit(key, limit, windowSeconds, options = {}) {
  const failClosed = Boolean(options.failClosed);

  // 1. Try Upstash Redis first (Distributed & High Performance)
  const rl = _getRatelimit(limit, windowSeconds);
  if (rl) {
    try {
      const { success, remaining } = await rl.limit(key);
      return { success, remaining };
    } catch (redisError) {
      logger.error({ err: redisError?.message }, '[RATE_LIMIT_REDIS_FAILURE] Falling back to MySQL');
    }
  }

  // 2. Fallback to MySQL (Drizzle) - Persistent fallback across instances
  try {
    const now = new Date();
    
    // Occasional cleanup (10% chance)
    if (Math.random() < 0.1 && db?.delete) {
      db.delete(rateLimits)
        .where(lt(rateLimits.expire_at, now))
        .execute()
        .catch(e => logger.error({ err: e?.message }, '[RATE_LIMIT_CLEANUP_ERROR]'));
    }

    if (db?.query?.rateLimits) {
      const existing = await db.query.rateLimits.findFirst({
        where: eq(rateLimits.key_name, key)
      });

      if (!existing) {
        const expireAt = new Date(now.getTime() + windowSeconds * 1000);
        await db.insert(rateLimits).values({
          key_name: key,
          points: 1,
          expire_at: expireAt
        });
        return { success: true, remaining: limit - 1 };
      }

      if (new Date(existing.expire_at) < now) {
        const newExpireAt = new Date(now.getTime() + windowSeconds * 1000);
        await db.update(rateLimits)
          .set({ points: 1, expire_at: newExpireAt })
          .where(eq(rateLimits.key_name, key));
        return { success: true, remaining: limit - 1 };
      }

      if (existing.points >= limit) {
        return { success: false, remaining: 0 };
      }

      await db.update(rateLimits)
        .set({ points: sql`${rateLimits.points} + 1` })
        .where(eq(rateLimits.key_name, key));

      return { success: true, remaining: limit - (existing.points + 1) };
    }
  } catch (dbError) {
    logger.error({ err: dbError?.message }, '[RATE_LIMIT_DB_ERROR] Falling back to bounded in-memory rate limiting');
  }

  // 3. Fallback to Bounded In-Memory Cache (When Redis AND MySQL are unavailable)
  try {
    return _checkMemoryRateLimit(key, limit, windowSeconds);
  } catch (memError) {
    logger.error({ err: memError?.message }, '[RATE_LIMIT_MEMORY_ERROR]');
    if (failClosed) {
      return { success: false, remaining: 0 };
    }
    return { success: true, remaining: 1 }; // Fail open if failClosed is not enabled
  }
}

/**
 * Generates a Tiered Rate Limit Key combining IP and User-Agent.
 * Prevents locking out an entire campus sharing a single NAT IP.
 */
export function getTieredKey(req, prefix) {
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
  const deviceHash = crypto.createHash('md5').update(`${clientIp}-${userAgent}`).digest('hex');
  
  return `${prefix}:${deviceHash}`;
}

// Export for unit test verification
export const _testInternals = {
  getMemoryCacheSize: () => _memoryCache.size,
  clearMemoryCache: () => _memoryCache.clear(),
  checkMemoryRateLimit: _checkMemoryRateLimit,
};
