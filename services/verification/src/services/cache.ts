// Redis cache for /verify answers (60s). Redis is OPTIONAL here: every function catches Redis errors,
// so when Redis is down, callers simply get "not cached" and answer from Postgres. A request never fails because of it.
import { Redis } from 'ioredis';
import { logger } from '../logger';
import type { VerifyAnswer } from './lookup';

export const CACHE_TTL_SECONDS = 60;
const cacheKey = (certNo: string) => `verify:${certNo}`;

/** A client that fails FAST when Redis is down (no queueing, one try, short timeout) instead of making callers wait. */
export function createCacheClient(url: string): Redis {
  const redis = new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 500 });
  redis.on('error', () => {}); // reconnect errors are expected while Redis is down; reported once by noteCacheState
  return redis;
}

// Log only when the cache goes down or comes back, not on every request.
let cacheDown = false;
function noteCacheState(ok: boolean, err?: unknown) {
  if (!ok && !cacheDown) logger.warn({ err }, 'redis cache unavailable, answering from Postgres');
  if (ok && cacheDown) logger.info('redis cache available again');
  cacheDown = !ok;
}

export async function readCachedAnswer(redis: Redis, certNo: string): Promise<VerifyAnswer | null> {
  try {
    const cached = await redis.get(cacheKey(certNo));
    noteCacheState(true);
    return cached ? (JSON.parse(cached) as VerifyAnswer) : null;
  } catch (err) {
    noteCacheState(false, err);
    return null;
  }
}

export async function cacheAnswer(redis: Redis, answer: VerifyAnswer): Promise<void> {
  try {
    await redis.set(cacheKey(answer.certNo), JSON.stringify(answer), 'EX', CACHE_TTL_SECONDS);
  } catch (err) {
    noteCacheState(false, err);
  }
}

/** Remove one cached answer. Called AFTER the read-model change is committed (see read-model.ts). */
export async function forgetCachedAnswer(redis: Redis, certNo: string): Promise<void> {
  try {
    await redis.del(cacheKey(certNo));
  } catch (err) {
    noteCacheState(false, err);
  }
}

/** Remove every cached answer (used by the rebuild). Returns how many keys were deleted. */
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
