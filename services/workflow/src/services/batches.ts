// Batch life on the centre side: create a draft, upload candidates (all-or-nothing), submit for review.
// Also reading a batch and the officers' queue. Every write locks the batch row first (lockBatch).
import { and, asc, eq, notExists } from 'drizzle-orm';
import { addToOutbox, createEvent, HttpError } from '@skillpass/shared';
import { assertCanAccessBatch, type AuthUser } from '../auth';
import { db, type Tx } from '../db/client';
import { approvals, batches, candidates, courses, ruleVersions, type Batch } from '../db/schema';
import { logger } from '../logger';
import { parseCandidatesCsv, type CsvResult } from './csv';
import { currentRule, evaluateCandidate } from './rules';

/** Read the batch with SELECT ... FOR UPDATE: other writers to this batch wait until we commit. */
export async function lockBatch(tx: Tx, batchId: string): Promise<Batch> {
  const [batch] = await tx.select().from(batches).where(eq(batches.id, batchId)).for('update');
  if (!batch) throw new HttpError(404, 'Batch not found');
  return batch;
}

/** Candidates can only be (re)uploaded and submitted while the centre owns the batch. */
function assertEditable(batch: Batch): void {
  if (batch.status !== 'draft' && batch.status !== 'returned') {
    throw new HttpError(409, `Batch is "${batch.status}"; only draft or returned batches can be changed`);
  }
}

export async function createBatch(user: AuthUser, courseId: string): Promise<Batch> {
  if (!user.centreId || !user.district) throw new HttpError(403, 'Your account is not linked to a centre');
  const [course] = await db.select().from(courses).where(eq(courses.id, courseId));
  if (!course) throw new HttpError(404, 'Course not found');

  const [batch] = await db
    .insert(batches)
    .values({ courseId, centreId: user.centreId, district: user.district })
    .returning();
  logger.info({ batchId: batch.id }, 'batch created');
  return batch;
}

/** Validate the whole CSV first. Only if every row is valid, replace the candidates in ONE transaction. */
export async function replaceCandidates(user: AuthUser, batchId: string, csvText: string): Promise<CsvResult> {
  const result = parseCandidatesCsv(csvText);

  return db.transaction(async (tx) => {
    const batch = await lockBatch(tx, batchId);
    assertCanAccessBatch(user, batch);
    assertEditable(batch);
    if (!result.ok) return result; // nothing written

    await tx.delete(candidates).where(eq(candidates.batchId, batchId));
    await tx.insert(candidates).values(result.rows.map((row) => ({ batchId, ...row })));
    logger.info({ batchId, count: result.rows.length }, 'candidates replaced');
    return result;
  });
}

/** Judge every candidate against the course's CURRENT rule, freeze that rule on the batch, mark it submitted. */
export async function submitBatch(user: AuthUser, batchId: string) {
  const summary = await db.transaction(async (tx) => {
    const batch = await lockBatch(tx, batchId);
    assertCanAccessBatch(user, batch);
    assertEditable(batch);

    const rule = await currentRule(tx, batch.courseId);
    if (!rule) throw new HttpError(409, 'This course has no qualifying rule yet');
    const list = await tx.select().from(candidates).where(eq(candidates.batchId, batchId));
    if (list.length === 0) throw new HttpError(409, 'Upload candidates before submitting');

    let qualifiedCount = 0;
    for (const candidate of list) {
      const { qualified, reason } = evaluateCandidate(candidate, rule);
      if (qualified) qualifiedCount++;
      await tx
        .update(candidates)
        .set({ qualified, reason, overrideBy: null, overrideReason: null }) // a resubmit starts fresh
        .where(eq(candidates.id, candidate.id));
    }

    const round = batch.round + 1; // approvals from earlier rounds no longer count
    await tx
      .update(batches)
      .set({ status: 'submitted', ruleVersionId: rule.id, round, returnReason: null })
      .where(eq(batches.id, batchId));

    await addToOutbox(tx, createEvent('batch.submitted', batchId, {
      batchId,
      courseId: batch.courseId,
      centreId: batch.centreId,
      district: batch.district,
      ruleVersionId: rule.id,
      round,
      candidateCount: list.length,
      qualifiedCount,
    }));
    return { batchId, status: 'submitted' as const, round, ruleVersion: rule.version, candidateCount: list.length, qualifiedCount };
  });
  logger.info(summary, 'batch submitted');
  return summary;
}

/** The batch with its course, the rule version it was judged with (null before submit), candidates and approvals. */
export async function getBatchDetails(user: AuthUser, batchId: string) {
  const [batch] = await db.select().from(batches).where(eq(batches.id, batchId));
  if (!batch) throw new HttpError(404, 'Batch not found');
  assertCanAccessBatch(user, batch);

  const [course] = await db.select().from(courses).where(eq(courses.id, batch.courseId));
  const [ruleVersion] = batch.ruleVersionId
    ? await db.select().from(ruleVersions).where(eq(ruleVersions.id, batch.ruleVersionId))
    : [null];
  const candidateList = await db.select().from(candidates).where(eq(candidates.batchId, batchId)).orderBy(asc(candidates.name));
  const approvalList = await db.select().from(approvals).where(eq(approvals.batchId, batchId)).orderBy(asc(approvals.createdAt));

  return { ...batch, course, ruleVersion, candidates: candidateList, approvals: approvalList };
}

/** Batches waiting for this user. District officer: submitted, own district, not yet decided by them this round.
 *  State: everything district-approved. */
export async function listQueue(user: AuthUser) {
  const waiting =
    user.role === 'state'
      ? eq(batches.status, 'district_approved')
      : and(
          eq(batches.status, 'submitted'),
          eq(batches.district, user.district ?? ''),
          notExists(
            db.select().from(approvals).where(and(
              eq(approvals.batchId, batches.id),
              eq(approvals.round, batches.round),
              eq(approvals.officerId, user.id),
            )),
          ),
        );

  return db
    .select({
      id: batches.id,
      status: batches.status,
      round: batches.round,
      centreId: batches.centreId,
      district: batches.district,
      courseCode: courses.code,
      courseName: courses.name,
      updatedAt: batches.updatedAt,
    })
    .from(batches)
    .innerJoin(courses, eq(courses.id, batches.courseId))
    .where(waiting)
    .orderBy(asc(batches.updatedAt));
}
