// All tables of the notification database (drizzle-kit generates ./migrations from this).
// messages = one delivery job per certificate; message_attempts = every try and receipt, for tracing.
import { sql } from 'drizzle-orm';
import { index, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export { processedEvents } from '@skillpass/shared';

export const channelEnum = pgEnum('channel', ['whatsapp', 'sms']);
export const messageStatusEnum = pgEnum('message_status', ['pending', 'sent', 'delivered', 'failed']);
export const attemptResultEnum = pgEnum('attempt_result', ['accepted', 'failed', 'timeout', 'delivered', 'undelivered']);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    certNo: text('cert_no').notNull().unique(), // exactly one message job per certificate
    phone: text('phone').notNull(),
    text: text('text').notNull(),
    channel: channelEnum('channel').notNull().default('whatsapp'), // switches to sms on fallback
    status: messageStatusEnum('status').notNull().default('pending'),
    whatsappAttempts: integer('whatsapp_attempts').notNull().default(0),
    smsAttempts: integer('sms_attempts').notNull().default(0),
    // pending: when to try next. sent: the deadline for the delivery receipt.
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    providerMessageId: text('provider_message_id'), // the send we are waiting on (or that was delivered)
    lastError: text('last_error'),
    traceId: text('trace_id').notNull(), // from the certificate.issued event, so logs link back to the approval
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    index('messages_due_idx').on(t.status, t.nextAttemptAt),
    index('messages_provider_message_id_idx').on(t.providerMessageId),
  ],
);

export const messageAttempts = pgTable(
  'message_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id').notNull().references(() => messages.id),
    channel: channelEnum('channel').notNull(),
    result: attemptResultEnum('result').notNull(),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    // clock_timestamp() = the real time of this insert (now() would give the transaction's start time,
    // so two attempts written in one transaction would get the same time and lose their order).
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    index('message_attempts_message_id_idx').on(t.messageId),
    index('message_attempts_provider_message_id_idx').on(t.providerMessageId),
  ],
);

export type Message = typeof messages.$inferSelect;
export type Channel = (typeof channelEnum.enumValues)[number];
export type AttemptResult = (typeof attemptResultEnum.enumValues)[number];
