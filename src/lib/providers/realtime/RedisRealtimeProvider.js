import RealtimeProvider from './RealtimeProvider';
import logger from '@/lib/logger';
import { getBreaker } from '@/lib/utils/CircuitBreaker';
import { resolveEventRooms, normalizeEventName } from '@/lib/events/realtime-events';

export default class RedisRealtimeProvider extends RealtimeProvider {
  constructor(url) {
    super();
    this.url = url;
    this.redis = null;
    const isDev = process.env.NODE_ENV === 'development';
    this.breaker = getBreaker('RedisRealtime', {
      failureThreshold: isDev ? 2 : 5,
      recoveryTimeout: isDev ? 60000 : 30000,
    });
  }

  async init() {
    if (this.redis) return;
    if (this.url) {
      try {
        const { default: Redis } = await import('ioredis');
        const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'testing';

        this.redis = new Redis(this.url, {
          maxRetriesPerRequest: isDev ? 1 : 3,
          enableOfflineQueue: false,
          connectTimeout: isDev ? 1000 : 10000,
          retryStrategy(times) {
            if (isDev && times > 3) return null;
            if (times > 10) return null;
            return Math.min(times * 500, 5000);
          },
        });
        this.redis.on('connect', () => logger.info('[REDIS_CONNECTED]'));
        this.redis.on('end', () => {
          // Allow future init() calls to re-establish a fresh client after recovery
          this.redis = null;
        });
        this.redis.on('error', (err) => {
          if (err.code === 'ECONNREFUSED') {
            logger.warn(`[REDIS_OFFLINE] Redis server at ${this.url} is unreachable.`);
          } else {
            logger.error({ code: err.code, message: err.message }, '[REDIS_CONNECTION_ERROR]');
          }
        });
      } catch (err) {
        logger.error(err, '[REDIS_INIT_FAILED]');
      }
    }
  }

  async broadcast(type, payload, options = {}) {
    return await this.breaker.execute(async () => {
      await this.init();
      if (!this.redis) {
        logger.warn({ type }, '[REDIS_BROADCAST_SKIPPED] Redis not configured');
        return;
      }

      try {
        const canonicalType = normalizeEventName(type);
        const rooms = resolveEventRooms(type, payload, options);
        const isPublic = Boolean(options.isPublic || options.broadcastAll);

        if (this.redis.status === 'connecting' || this.redis.status === 'connect') {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, process.env.NODE_ENV === 'development' ? 400 : 1500);
            this.redis?.once?.('ready', () => { clearTimeout(timer); resolve(); });
            this.redis?.once?.('error', () => { clearTimeout(timer); resolve(); });
          });
        }

        if (this.redis.status !== 'ready') {
          logger.warn(
            { type: canonicalType, status: this.redis.status, roomsCount: rooms.length },
            '[REDIS_BROADCAST_SKIPPED_OFFLINE]'
          );
          return;
        }
        const eventId = payload.eventId || `${canonicalType}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const data = {
          eventId,
          ...payload,
          event: canonicalType,
          type: canonicalType,
          rooms,
          isPublic,
          timestamp: Date.now(),
        };

        // 1. Publish to unified real-time channel
        await this.redis.publish('kucet:realtime:events', JSON.stringify(data));

        // 2. Publish to legacy attendance-sync channel for backward compatibility
        await this.redis.publish('attendance-sync', JSON.stringify(data));

        logger.info(
          {
            type: canonicalType,
            roomsCount: rooms.length,
            rooms,
            isPublic,
          },
          '[REDIS_BROADCAST_SUCCESS]'
        );
      } catch (err) {
        logger.error(err, '[REDIS_BROADCAST_EXCEPTION]');
        throw err;
      }
    });
  }
}
