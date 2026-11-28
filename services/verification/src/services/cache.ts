// Redis cache for /verify answers (60s). Redis is OPTIONAL: on any Redis error callers get "not cached" and
// answer from Postgres. A simple circuit breaker then skips Redis for 30s, so requests stop trying a dead Redis.
import { Redis } from 'ioredis';
import { logger } from '../logger';
import type { VerifyAnswer } from './lookup';

export const CACHE_TTL_SECONDS = 60;
export const BREAKER_OPEN_MS = 30_000;
const cacheKey = (certNo: string) => `verify:${certNo}`;

/** A client that fails FAST when Redis is down (no queueing, one try, short timeout) instead of making callers wait. */
export function createCacheClient(url: string): Redis {
  const redis = new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 500 });
  redis.on('error', () => {}); // reconnect errors are expected while Redis is down; the breaker logs once
  return redis;
}

// One circuit breaker per Redis client (a WeakMap is a Map keyed by objects; it forgets clients nobody uses).
interface Breaker {
  skipUntil: number; // until this time, don't even try Redis
  tripped: boolean; // true from an error until the next successful Redis call
}
const breakers = new WeakMap<Redis, Breaker>();

/** Run one Redis call through the breaker. Returns `fallback` if Redis is skipped or fails; never throws.
 *  `evenIfOpen`: deletes are always tried, because a missed delete could leave a stale "valid" answer. */
async function useRedis<T>(redis: Redis, fallback: T, call: () => Promise<T>, evenIfOpen = false): Promise<T> {
  let breaker = breakers.get(redis);
  if (!breaker) {
    breaker = { skipUntil: 0, tripped: false };
    breakers.set(redis, breaker);
  }
  if (!evenIfOpen && Date.now() < breaker.skipUntil) return fallback; // breaker open: straight to Postgres

  try {
    const result = await call();
    if (breaker.tripped) {
      breaker.tripped = false;
      // A delete may have failed while Redis was unreachable, so drop every cached answer once.
      logger.info('redis cache is back; clearing cached answers that may be stale');
      clearAllCachedAnswers(redis).catch(() => {});
    }
    return result;
  } catch (err) {
    if (!breaker.tripped) logger.warn({ err }, `redis cache error: skipping redis for ${BREAKER_OPEN_MS / 1000}s`);
    breaker.tripped = true;
    breaker.skipUntil = Date.now() + BREAKER_OPEN_MS;
    return fallback;
  }
}

export async function readCachedAnswer(redis: Redis, certNo: string): Promise<VerifyAnswer | null> {
  const cached = await useRedis(redis, null, () => redis.get(cacheKey(certNo)));
  return cached ? (JSON.parse(cached) as VerifyAnswer) : null;
}

export async function cacheAnswer(redis: Redis, answer: VerifyAnswer): Promise<void> {
  await useRedis(redis, undefined, async () => {
    await redis.set(cacheKey(answer.certNo), JSON.stringify(answer), 'EX', CACHE_TTL_SECONDS);
  });
}

/** Remove one cached answer. Called AFTER the read-model change is committed (see read-model.ts). */
export async function forgetCachedAnswer(redis: Redis, certNo: string): Promise<void> {
  await useRedis(redis, undefined, async () => {
    await redis.del(cacheKey(certNo));
  }, true);
}

/** Remove every cached answer (used by the rebuild and after Redis recovers). Returns how many keys were deleted. */
export async function clearAllCachedAnswers(redis: Redis): Promise<number> {
  let deleted = 0;
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', cacheKey('*'), 'COUNT', 500);
    if (keys.length > 0) deleted += await redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');
  return deleted;
}
