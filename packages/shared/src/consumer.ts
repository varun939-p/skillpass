// Redis Streams consumer used by every service that reacts to events.
// One consumer group per service; each event is handled once (processed_events table); XACK happens only
// after the handler's DB transaction commits; messages stuck un-ACKed (crash or error) are reclaimed with XAUTOCLAIM.
import type { Redis } from 'ioredis';
import { runWithTrace } from './context';
import type { Db, Tx } from './db';
import { EVENTS_STREAM, type AnyEvent, type EventEnvelope, type EventType } from './events';
import type { Logger } from './logger';
import { processedEvents } from './tables';

/** One handler per event type the service cares about. It runs inside the DB transaction `tx`. */
export type EventHandlers = {
  [T in EventType]?: (event: EventEnvelope<T>, tx: Tx) => Promise<void>;
};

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

/** Start consuming in the background. Returns a function that stops the consumer. */
export async function startConsumer(opts: ConsumerOptions): Promise<() => Promise<void>> {
  const { db, group, consumer, handlers, logger } = opts;
  const redis = opts.redis.duplicate();
  let running = true;

  await createGroup();
  const loop = runLoop();
  logger.info({ group, consumer }, 'event consumer started');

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
  }

  async function runLoop() {
    let lastReclaim = 0; // 0 = reclaim immediately on startup (messages left over from a crash)
    while (running) {
      try {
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

    // The cast is needed because TypeScript can't link `event.type` to the matching handler's type.
    const handler = handlers[event.type] as ((event: AnyEvent, tx: Tx) => Promise<void>) | undefined;
    if (!handler) {
      await redis.xack(EVENTS_STREAM, group, id); // not an event this service cares about
      return;
    }

    await runWithTrace(event.traceId, async () => {
      try {
        const isNew = await db.transaction(async (tx) => {
          // Record the eventId first. If it is already there, we handled this event before: skip.
          const inserted = await tx
            .insert(processedEvents)
            .values({ eventId: event.eventId, type: event.type })
            .onConflictDoNothing()
            .returning();
          if (inserted.length === 0) return false;
          await handler(event, tx); // same transaction: handler's writes and the eventId commit together
          return true;
        });
        await redis.xack(EVENTS_STREAM, group, id);
        logger.info({ eventId: event.eventId, type: event.type }, isNew ? 'event processed' : 'duplicate event skipped');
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
