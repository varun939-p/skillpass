// Redis Streams consumer used by every service that reacts to events.
// One consumer group per service; each event is handled once (processed_events table); XACK happens only
// after the handler's DB transaction commits; messages stuck un-ACKed (crash or error) are reclaimed with XAUTOCLAIM.
import type { Redis } from 'ioredis';
import { runWithTrace } from './context';
import type { Db, Tx } from './db';
import { EVENTS_STREAM, type AnyEvent, type EventEnvelope, type EventType } from './events';
import type { Logger } from './logger';
import { processedEvents } from './tables';

/** Work to do only AFTER the transaction is committed (e.g. clearing a cache), returned by a handler. */
export type AfterCommit = () => Promise<void>;

/** One handler per event type the service cares about. It runs inside the DB transaction `tx`. */
export type EventHandlers = {
  [T in EventType]?: (event: EventEnvelope<T>, tx: Tx) => Promise<AfterCommit | void>;
};

export type ProcessResult = 'processed' | 'duplicate' | 'ignored';

/** Handle one event exactly once: record its eventId and run the handler in ONE transaction.
 *  Used by the consumer loop below, and by tests to deliver (or redeliver) an event directly. */
export async function processEvent(
  db: Db,
  event: AnyEvent,
  handlers: EventHandlers,
  logger: Logger,
): Promise<ProcessResult> {
  // The cast is needed because TypeScript can't link `event.type` to the matching handler's type.
  const handler = handlers[event.type] as ((event: AnyEvent, tx: Tx) => Promise<AfterCommit | void>) | undefined;
  if (!handler) return 'ignored'; // not an event this service cares about

  const outcome = await db.transaction(async (tx) => {
    // Record the eventId first. If it is already there, we handled this event before: skip.
    const inserted = await tx
      .insert(processedEvents)
      .values({ eventId: event.eventId, type: event.type })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 0) return { isNew: false as const };
    const afterCommit = await handler(event, tx); // same transaction: handler's writes and the eventId commit together
    return { isNew: true as const, afterCommit };
  });

  if (!outcome.isNew) return 'duplicate';
  if (outcome.afterCommit) {
    try {
      await outcome.afterCommit();
    } catch (err) {
      // The data is already saved, so we still count the event as processed.
      logger.warn({ err, eventId: event.eventId }, 'after-commit step failed');
    }
  }
  return 'processed';
}

export interface ConsumerOptions {
  redis: Redis; // copied internally: a blocking read needs its own connection
  db: Db;
  group: string; // consumer group = service name, e.g. "certificate"
  consumer: string; // name of this instance inside the group, e.g. the hostname
  handlers: EventHandlers;
  logger: Logger;
}

const READ_COUNT = 10; // messages per read
const BLOCK_MS = 5_000; // XREADGROUP waits up to 5s for new messages
const RECLAIM_IDLE_MS = 30_000; // a message un-ACKed for 30s counts as stuck
const RECLAIM_EVERY_MS = 15_000; // how often we look for stuck messages

type StreamEntry = [id: string, fields: string[]];

/** Start consuming in the background (never blocks startup, even if Redis is down). Returns a stop function. */
export function startConsumer(opts: ConsumerOptions): () => Promise<void> {
  const { db, group, consumer, handlers, logger } = opts;
  const redis = opts.redis.duplicate();
  let running = true;
  const loop = runLoop();

  return async () => {
    running = false;
    await loop; // finishes within BLOCK_MS
    redis.disconnect();
  };

  async function createGroup() {
    try {
      // "0" = a new group starts at the beginning of the stream, so no past event is missed.
      await redis.xgroup('CREATE', EVENTS_STREAM, group, '0', 'MKSTREAM');
    } catch (err) {
      if (!String(err).includes('BUSYGROUP')) throw err; // BUSYGROUP = group already exists: fine
    }
    logger.info({ group, consumer }, 'event consumer started');
  }

  async function runLoop() {
    let groupReady = false;
    let lastReclaim = 0; // 0 = reclaim immediately on startup (messages left over from a crash)
    while (running) {
      try {
        if (!groupReady) {
          await createGroup(); // inside the loop, so it is retried until Redis is reachable
          groupReady = true;
        }
        if (Date.now() - lastReclaim > RECLAIM_EVERY_MS) {
          await reclaimStuck();
          lastReclaim = Date.now();
        }
        // ">" = only messages never delivered to anyone in this group.
        const result = (await redis.xreadgroup(
          'GROUP', group, consumer,
          'COUNT', READ_COUNT,
          'BLOCK', BLOCK_MS,
          'STREAMS', EVENTS_STREAM, '>',
        )) as [stream: string, entries: StreamEntry[]][] | null;

        for (const [, entries] of result ?? []) {
          for (const entry of entries) await handleEntry(entry);
        }
      } catch (err) {
        logger.error({ err }, 'consumer loop error, retrying in 1s');
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  /** Take over messages that were delivered but not ACKed for RECLAIM_IDLE_MS, and process them again. */
  async function reclaimStuck() {
    let cursor = '0-0';
    do {
      const [next, entries] = (await redis.xautoclaim(
        EVENTS_STREAM, group, consumer, RECLAIM_IDLE_MS, cursor, 'COUNT', 50,
      )) as [next: string, entries: StreamEntry[], deleted: string[]];
      if (entries.length > 0) logger.warn({ count: entries.length }, 'reclaimed stuck messages');
      for (const entry of entries) await handleEntry(entry);
      cursor = next;
    } while (cursor !== '0-0' && running);
  }

  async function handleEntry([id, fields]: StreamEntry) {
    const event = parseEvent(fields);
    if (!event) {
      logger.error({ messageId: id }, 'malformed message, acknowledging to drop it');
      await redis.xack(EVENTS_STREAM, group, id);
      return;
    }

    await runWithTrace(event.traceId, async () => {
      try {
        const result = await processEvent(db, event, handlers, logger);
        await redis.xack(EVENTS_STREAM, group, id);
        if (result !== 'ignored') logger.info({ eventId: event.eventId, type: event.type, result }, 'event handled');
      } catch (err) {
        // No XACK: the message stays pending and reclaimStuck() retries it after RECLAIM_IDLE_MS.
        logger.error({ err, eventId: event.eventId, type: event.type }, 'event handler failed, will retry');
      }
    });
  }
}

/** Stream fields arrive as a flat list [name, value, name, value...]; we store the event under "event". */
function parseEvent(fields: string[]): AnyEvent | null {
  const index = fields.indexOf('event');
  if (index === -1) return null;
  try {
    return JSON.parse(fields[index + 1]) as AnyEvent;
  } catch {
    return null;
  }
}
