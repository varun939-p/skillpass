// Database tables every event-using service needs: `outbox` (events waiting to be published) and
// `processed_events` (events already handled, so a redelivered event is skipped).
// Each service re-exports these from its own Drizzle schema so drizzle-kit creates them in its DB.
import { bigserial, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AnyEvent } from './events';

export const outbox = pgTable('outbox', {
  eventId: uuid('event_id').primaryKey(),
  position: bigserial('position', { mode: 'number' }).notNull(), // insertion order = publish order
  type: text('type').notNull(),
  event: jsonb('event').$type<AnyEvent>().notNull(), // the full envelope, published as-is
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp('published_at', { withTimezone: true }), // null = not published yet
});

export const processedEvents = pgTable('processed_events', {
  eventId: uuid('event_id').primaryKey(), // primary key = the same event can only be stored once
  type: text('type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
});
