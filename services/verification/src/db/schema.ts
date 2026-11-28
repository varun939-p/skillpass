// All tables of the verification database (drizzle-kit generates ./migrations from this).
// The read model is built ONLY from certificate.* events, so this service never needs to call another service.
import {
  bigserial, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uuid,
} from 'drizzle-orm/pg-core';
import type { EventEnvelope } from '@skillpass/shared';

export { processedEvents } from '@skillpass/shared';

/** The certificate events this service consumes, as a union TypeScript can narrow by `type`. */
export type CertificateEvent =
  | EventEnvelope<'certificate.issued'>
  | EventEnvelope<'certificate.revoked'>
  | EventEnvelope<'certificate.replaced'>;

/** What a partner's webhook receives. */
export interface WebhookPayload {
  eventId: string;
  type: CertificateEvent['type'];
  certNo: string;
  status: 'cancelled' | 'replaced';
  replacedBy: string | null;
  occurredAt: string;
}

export const verificationStatusEnum = pgEnum('verification_status', ['valid', 'cancelled', 'replaced']);
export const deliveryStatusEnum = pgEnum('delivery_status', ['pending', 'delivered', 'failed']);

/** The read model: one row per certificate, exactly what /verify answers. Never holds a phone number. */
export const verifications = pgTable('verifications', {
  certNo: text('cert_no').primaryKey(),
  holderName: text('holder_name'), // null while only a revoke/replace has arrived (events can come out of order)
  courseName: text('course_name'),
  status: verificationStatusEnum('status').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }),
  replacedBy: text('replaced_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

/** Every consumed certificate event, in arrival order (position). The record a rebuild replays. */
export const eventLog = pgTable('event_log', {
  position: bigserial('position', { mode: 'number' }).primaryKey(),
  eventId: uuid('event_id').notNull().unique(),
  type: text('type').notNull(),
  event: jsonb('event').$type<CertificateEvent>().notNull(), // as received, minus phone and download link
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Companies that verify certificates in bulk. Only a sha256 hash of their API key is stored. */
export const partners = pgTable('partners', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  apiKeyHash: text('api_key_hash').notNull().unique(),
  webhookUrl: text('webhook_url').notNull(),
  webhookSecret: text('webhook_secret').notNull(), // used to sign the webhooks we send them
  limitPerMinute: integer('limit_per_minute').notNull(), // certificate numbers per minute
});

/** Which partner checked which certificate: they get a webhook if it is later cancelled or replaced. */
export const partnerChecks = pgTable(
  'partner_checks',
  {
    partnerId: text('partner_id').notNull().references(() => partners.id),
    certNo: text('cert_no').notNull(),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.partnerId, t.certNo] }), index('partner_checks_cert_no_idx').on(t.certNo)],
);

/** Webhooks waiting to be sent (or sent). The worker retries a pending one until nextAttemptAt. */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: text('partner_id').notNull().references(() => partners.id),
    eventId: uuid('event_id').notNull(),
    payload: jsonb('payload').$type<WebhookPayload>().notNull(),
    status: deliveryStatusEnum('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => [
    unique('webhook_deliveries_partner_event_unique').on(t.partnerId, t.eventId), // one per partner per event
    index('webhook_deliveries_due_idx').on(t.status, t.nextAttemptAt),
  ],
);

export type Partner = typeof partners.$inferSelect;
export type Verification = typeof verifications.$inferSelect;
