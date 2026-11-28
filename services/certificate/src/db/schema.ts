// All tables of the certificate database, written with Drizzle (drizzle-kit generates ./migrations from this).
// The shared outbox (events we publish) and processed_events (events we consumed) are re-exported here too.
import { sql } from 'drizzle-orm';
import { integer, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export { outbox, processedEvents } from '@skillpass/shared';

export const certificateStatusEnum = pgEnum('certificate_status', ['valid', 'cancelled', 'replaced']);
export const correctionStatusEnum = pgEnum('correction_status', ['pending', 'approved', 'rejected']);

export const certificates = pgTable(
  'certificates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    certNo: text('cert_no').notNull().unique(), // "SP-" + 10 random base32 characters
    batchId: uuid('batch_id').notNull(),
    candidateId: uuid('candidate_id').notNull(),
    edition: integer('edition').notNull().default(1), // 1 = issued from the batch; +1 for each name correction
    courseId: uuid('course_id').notNull(),
    courseName: text('course_name').notNull(),
    holderName: text('holder_name').notNull(),
    phone: text('phone').notNull(), // our identity for a person (see docs/EXPLAIN.md)
    ruleVersionId: uuid('rule_version_id').notNull(),
    status: certificateStatusEnum('status').notNull().default('valid'),
    replacedBy: text('replaced_by'), // certNo of the newer certificate that replaced this one
    cancelReason: text('cancel_reason'),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One certificate per candidate per batch (per edition), so a redelivered batch.approved creates nothing new.
    unique('certificates_batch_candidate_edition_unique').on(t.batchId, t.candidateId, t.edition),
    // A person can never hold two VALID certificates for the same course: the database itself refuses it.
    uniqueIndex('certificates_one_valid_per_course_phone').on(t.courseId, t.phone).where(sql`status = 'valid'`),
  ],
);

/** Name-correction requests from holders. Approving one replaces the certificate with a corrected copy. */
export const corrections = pgTable('corrections', {
  id: uuid('id').primaryKey().defaultRandom(),
  certNo: text('cert_no').notNull().references(() => certificates.certNo),
  requestedName: text('requested_name').notNull(),
  reason: text('reason').notNull(),
  status: correctionStatusEnum('status').notNull().default('pending'),
  decidedBy: text('decided_by'),
  decisionReason: text('decision_reason'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Certificate = typeof certificates.$inferSelect;
