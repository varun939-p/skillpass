// All tables of the workflow database, written with Drizzle. drizzle-kit reads this file to generate
// the SQL migrations in ./migrations. The shared `outbox` table is re-exported so it is created here too.
import {
  boolean, doublePrecision, index, integer, pgEnum, pgTable, text, timestamp, unique, uuid,
} from 'drizzle-orm/pg-core';

export { outbox } from '@skillpass/shared';

export const roleEnum = pgEnum('role', ['centre', 'district_officer', 'state']);
export const batchStatusEnum = pgEnum('batch_status', [
  'draft', 'submitted', 'district_approved', 'approved', 'rejected', 'returned',
]);
export const approvalLevelEnum = pgEnum('approval_level', ['district', 'state']);
export const decisionEnum = pgEnum('decision', ['approve', 'reject', 'return']);

/** Demo users (seeded). Readable text ids like "officer-hyd-1" so they are easy to log in with. */
export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  role: roleEnum('role').notNull(),
  district: text('district'), // centre users and district officers belong to a district
  centreId: text('centre_id'), // only centre users
});

export const courses = pgTable('courses', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
});

/** Qualifying rules. Rows are NEVER updated: a change inserts version n+1, so old batches keep their rule. */
export const ruleVersions = pgTable(
  'rule_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    courseId: uuid('course_id').notNull().references(() => courses.id),
    version: integer('version').notNull(),
    minAttendancePct: integer('min_attendance_pct').notNull(),
    minMarks: integer('min_marks').notNull(),
    requiresPractical: boolean('requires_practical').notNull(),
    createdBy: text('created_by').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('rule_versions_course_version_unique').on(t.courseId, t.version)],
);

export const batches = pgTable('batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  courseId: uuid('course_id').notNull().references(() => courses.id),
  centreId: text('centre_id').notNull(),
  district: text('district').notNull(),
  status: batchStatusEnum('status').notNull().default('draft'),
  round: integer('round').notNull().default(0), // +1 on every submit; approvals belong to one round
  ruleVersionId: uuid('rule_version_id').references(() => ruleVersions.id), // frozen at submit
  returnReason: text('return_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const candidates = pgTable(
  'candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id').notNull().references(() => batches.id),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    attendancePct: doublePrecision('attendance_pct').notNull(),
    marks: doublePrecision('marks').notNull(),
    practicalPassed: boolean('practical_passed').notNull(),
    qualified: boolean('qualified'), // null until the batch is submitted
    reason: text('reason'), // why the candidate does not qualify, e.g. "attendance 62% < 75%"
    overrideBy: text('override_by').references(() => users.id), // state user who qualified them anyway
    overrideReason: text('override_reason'),
  },
  (t) => [index('candidates_batch_id_idx').on(t.batchId)],
);

/** Every officer decision. The unique key stops one officer deciding twice in the same round and level. */
export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id').notNull().references(() => batches.id),
    round: integer('round').notNull(),
    officerId: text('officer_id').notNull().references(() => users.id),
    level: approvalLevelEnum('level').notNull(),
    decision: decisionEnum('decision').notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('approvals_batch_round_officer_level_unique').on(t.batchId, t.round, t.officerId, t.level)],
);

export type Role = (typeof roleEnum.enumValues)[number];
export type Batch = typeof batches.$inferSelect;
export type RuleVersion = typeof ruleVersions.$inferSelect;
