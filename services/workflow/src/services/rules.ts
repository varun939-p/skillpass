// Qualifying rules: add a new version (rows are never edited), list versions, find the current one,
// and judge one candidate against a rule. Old batches keep the version frozen on them at submit.
import { asc, desc, eq } from 'drizzle-orm';
import { addToOutbox, createEvent, HttpError } from '@skillpass/shared';
import { db, type DbOrTx } from '../db/client';
import { courses, ruleVersions, type RuleVersion } from '../db/schema';
import { logger } from '../logger';

export interface RuleInput {
  minAttendancePct: number;
  minMarks: number;
  requiresPractical: boolean;
}

/** Save the rule as version n+1 and announce it with a rule.changed event (same transaction). */
export async function addRuleVersion(courseId: string, input: RuleInput, userId: string): Promise<RuleVersion> {
  const created = await db.transaction(async (tx) => {
    // Lock the course row: two rule changes at once get versions n+1 and n+2, never both n+1.
    const [course] = await tx.select().from(courses).where(eq(courses.id, courseId)).for('update');
    if (!course) throw new HttpError(404, 'Course not found');

    const current = await currentRule(tx, courseId);
    const [rule] = await tx
      .insert(ruleVersions)
      .values({ courseId, version: (current?.version ?? 0) + 1, ...input, createdBy: userId })
      .returning();

    await addToOutbox(tx, createEvent('rule.changed', courseId, {
      courseId,
      ruleVersionId: rule.id,
      version: rule.version,
      minAttendancePct: rule.minAttendancePct,
      minMarks: rule.minMarks,
      requiresPractical: rule.requiresPractical,
      changedBy: userId,
    }));
    return rule;
  });
  logger.info({ courseId, version: created.version }, 'rule version created');
  return created;
}

export async function listRules(courseId: string): Promise<RuleVersion[]> {
  const [course] = await db.select().from(courses).where(eq(courses.id, courseId));
  if (!course) throw new HttpError(404, 'Course not found');
  return db.select().from(ruleVersions).where(eq(ruleVersions.courseId, courseId)).orderBy(asc(ruleVersions.version));
}

/** The newest rule version of a course: the one a batch gets when it is submitted now. */
export async function currentRule(dbOrTx: DbOrTx, courseId: string): Promise<RuleVersion | undefined> {
  const [rule] = await dbOrTx
    .select()
    .from(ruleVersions)
    .where(eq(ruleVersions.courseId, courseId))
    .orderBy(desc(ruleVersions.version))
    .limit(1);
  return rule;
}

/** Does this candidate meet the rule? If not, `reason` says why, e.g. "attendance 62% < 75%". */
export function evaluateCandidate(
  candidate: { attendancePct: number; marks: number; practicalPassed: boolean },
  rule: RuleInput,
): { qualified: boolean; reason: string | null } {
  const problems: string[] = [];
  if (candidate.attendancePct < rule.minAttendancePct) {
    problems.push(`attendance ${candidate.attendancePct}% < ${rule.minAttendancePct}%`);
  }
  if (candidate.marks < rule.minMarks) {
    problems.push(`marks ${candidate.marks} < ${rule.minMarks}`);
  }
  if (rule.requiresPractical && !candidate.practicalPassed) {
    problems.push('practical not passed');
  }
  return { qualified: problems.length === 0, reason: problems.length > 0 ? problems.join('; ') : null };
}
