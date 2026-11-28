// Transactional outbox. A service saves its event in the SAME DB transaction as the change (addToOutbox),
// and the relay later copies unpublished rows to the Redis Stream. So a change is never saved without
// its event, and an event is never lost if Redis is down — the relay just retries.
import { asc, inArray, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { runWithTrace } from './context';
import type { Db, Tx } from './db';
import { EVENTS_STREAM, type AnyEvent } from './events';
import type { Logger } from './logger';
import { outbox } from './tables';

const BATCH_SIZE = 100;

/** Save an event inside the caller's transaction. The relay publishes it shortly after commit. */
export async function addToOutbox(tx: Db | Tx, event: AnyEvent): Promise<void> {
  await tx.insert(outbox).values({ eventId: event.eventId, type: event.type, event });
}

/** Publish up to BATCH_SIZE unpublished events, oldest first. Returns how many were published. */
export async function publishPendingEvents(db: Db, redis: Redis, logger: Logger): Promise<number> {
  return db.transaction(async (tx) => {
    // FOR UPDATE SKIP LOCKED: if two relays run at once, they never pick the same rows.
    const rows = await tx
      .select()
      .from(outbox)
      .where(isNull(outbox.publishedAt))
      .orderBy(asc(outbox.position))
      .limit(BATCH_SIZE)
      .for('update', { skipLocked: true });

    for (const row of rows) {
      await redis.xadd(EVENTS_STREAM, '*', 'event', JSON.stringify(row.event));
      runWithTrace(row.event.traceId, () =>
        logger.info({ eventId: row.eventId, type: row.type }, 'event published'),
      );
    }

    // If this update fails after XADD, the events are published again later.
    // That is safe: consumers skip eventIds they have already processed.
    if (rows.length > 0) {
      const ids = rows.map((row) => row.eventId);
      await tx.update(outbox).set({ publishedAt: new Date() }).where(inArray(outbox.eventId, ids));
    }
    return rows.length;
  });
}

/** Start publishing the outbox every `intervalMs` in the background. Returns a stop function. */
export function startOutboxRelay(opts: { db: Db; redis: Redis; logger: Logger; intervalMs?: number }): () => void {
  const { db, redis, logger, intervalMs = 1000 } = opts;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  async function tick() {
    try {
      // A full batch means there may be more waiting, so keep going until the outbox is drained.
      let published: number;
      do {
        published = await publishPendingEvents(db, redis, logger);
      } while (published === BATCH_SIZE && !stopped);
    } catch (err) {
      logger.error({ err }, 'outbox relay failed, retrying next tick');
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  }

  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
