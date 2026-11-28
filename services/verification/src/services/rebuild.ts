// Rebuilds the read model from scratch: wipe `verifications`, replay event_log in arrival order through
// applyEvent() (the same function the consumer uses), then clear the Redis cache. Same events in, same answers out.
import { asc, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { db } from '../db/client';
import { eventLog, verifications } from '../db/schema';
import { logger } from '../logger';
import { clearAllCachedAnswers } from './cache';
import { applyEvent } from './read-model';

/** Returns how many events were replayed. */
export async function rebuildReadModel(redis: Redis): Promise<number> {
  const replayed = await db.transaction(async (tx) => {
    // Pause the consumer's writes until we commit. Readers keep seeing the old rows meanwhile: no downtime.
    await tx.execute(sql`LOCK TABLE verifications IN EXCLUSIVE MODE`);
    await tx.delete(verifications);

    const events = await tx.select().from(eventLog).orderBy(asc(eventLog.position));
    for (const row of events) await applyEvent(tx, row.event);
    return events.length;
  });

  try {
    const cleared = await clearAllCachedAnswers(redis);
    logger.info({ replayed, clearedCacheKeys: cleared }, 'read model rebuilt');
  } catch (err) {
    // Redis down: nothing can be served from it anyway, and every cached answer expires within 60s.
    logger.warn({ err, replayed }, 'read model rebuilt, but the redis cache could not be cleared');
  }
  return replayed;
}
