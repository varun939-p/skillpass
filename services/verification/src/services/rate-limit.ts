// Per-partner rate limit: how many certificate NUMBERS a partner may check per minute (fixed 1-minute window).
// The counter lives in Redis so it is shared by every verification instance.
import type { Redis } from 'ioredis';
import { logger } from '../logger';
import type { Partner } from '../db/schema';

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export async function checkRateLimit(redis: Redis, partner: Partner, count: number): Promise<RateLimitResult> {
  const now = Date.now();
  const key = `ratelimit:${partner.id}:${Math.floor(now / 60_000)}`; // one counter per partner per minute
  try {
    const used = await redis.incrby(key, count);
    if (used === count) await redis.expire(key, 61); // first request this minute: the key dies with the window
    if (used > partner.limitPerMinute) {
      await redis.decrby(key, count); // a refused request does not use up the quota
      return { allowed: false, retryAfterSeconds: 60 - Math.floor((now % 60_000) / 1000) };
    }
    return { allowed: true };
  } catch (err) {
    // Redis down: answering partners matters more than counting them, so we let the request through.
    logger.warn({ err, partnerId: partner.id }, 'rate limit unavailable (redis down), request allowed');
    return { allowed: true };
  }
}
