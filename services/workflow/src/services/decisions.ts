// Officer decisions (approve / reject / return) and the state override of a single candidate.
// Each runs in ONE transaction that first locks the batch row, so two officers clicking at the same
// moment are handled one after the other: the batch moves forward exactly once.
import { and, eq } from 'drizzle-orm';
import { addToOutbox, createEvent, HttpError } from '@skillpass/shared';
import { assertCanAccessBatch, type AuthUser } from '../auth';
import { config } from '../config';
import { db, type Tx } from '../db/client';
import { approvals, batches, candidates, courses, type Batch } from '../db/schema';
import { logger } from '../logger';
import { lockBatch } from './batches';

export type Decision = 'approve' | 'reject' | 'return';
type Level = 'district' | 'state';
type Status = Batch['status'];

export async function decide(user: AuthUser, batchId: string, decision: Decision, reason: string | undefined) {
  const level: Level = user.role === 'state' ? 'state' : 'district';

  const outcome = await db.transaction(async (tx) => {
    // 1. Lock the batch. A second decision on this batch waits HERE until we commit,
    //    and then sees our approval row and our new status.
    const batch = await lockBatch(tx, batchId);
    assertCanAccessBatch(user, batch);

    // 2. Is the batch waiting for a decision at this officer's level?
    const waitingStatus: Status = level === 'district' ? 'submitted' : 'district_approved';
    if (batch.status !== waitingStatus) {
      throw new HttpError(409, `Batch is "${batch.status}", not waiting for a ${level} decision`);
    }

    // 3. One decision per officer per level per round (the unique key in the DB is the safety net).
    const [already] = await tx
      .select({ id: approvals.id })
      .from(approvals)
      .where(and(
        eq(approvals.batchId, batchId),
        eq(approvals.round, batch.round),
        eq(approvals.officerId, user.id),
        eq(approvals.level, level),
      ));
    if (already) throw new HttpError(409, 'You have already decided on this batch');

    // 4. Record the decision, then 5. move the batch to its next status.
    await tx.insert(approvals).values({ batchId, round: batch.round, officerId: user.id, level, decision, reason });
    const status = await nextStatus(tx, batch, level, decision);
    await tx
      .update(batches)
      .set({ status, returnReason: decision === 'return' ? reason : batch.returnReason })
      .where(eq(batches.id, batchId));

    // 6. Events go to the outbox inside this same transaction.
    if (decision === 'reject' || decision === 'return') {
      const type = decision === 'reject' ? 'batch.rejected' : 'batch.returned';
      await addToOutbox(tx, createEvent(type, batchId, { batchId, level, decidedBy: user.id, reason: reason ?? '' }));
    }
    if (status === 'approved') {
      await addToOutbox(tx, await batchApprovedEvent(tx, batch, user.id));
    }
    return { batchId, decision, level, status };
  });

  logger.info({ ...outcome, officerId: user.id }, 'decision recorded');
  return outcome;
}

/** reject → rejected, return → returned, state approve → approved,
 *  district approve → district_approved only once REQUIRED_DISTRICT_APPROVALS different officers approved. */
async function nextStatus(tx: Tx, batch: Batch, level: Level, decision: Decision): Promise<Status> {
  if (decision === 'reject') return 'rejected';
  if (decision === 'return') return 'returned';
  if (level === 'state') return 'approved';

  const districtApprovals = await tx.$count(approvals, and(
    eq(approvals.batchId, batch.id),
    eq(approvals.round, batch.round),
    eq(approvals.level, 'district'),
    eq(approvals.decision, 'approve'),
  ));
  return districtApprovals >= config.REQUIRED_DISTRICT_APPROVALS ? 'district_approved' : 'submitted';
}

/** batch.approved carries everything the certificate service needs, so it never calls us back. */
async function batchApprovedEvent(tx: Tx, batch: Batch, approvedBy: string) {
  const [course] = await tx.select().from(courses).where(eq(courses.id, batch.courseId));
  const qualified = await tx
    .select({ candidateId: candidates.id, name: candidates.name, phone: candidates.phone })
    .from(candidates)
    .where(and(eq(candidates.batchId, batch.id), eq(candidates.qualified, true)));

  return createEvent('batch.approved', batch.id, {
    batchId: batch.id,
    courseId: batch.courseId,
    courseName: course.name,
    ruleVersionId: batch.ruleVersionId ?? '', // always set: a batch gets its rule version at submit
    approvedBy,
    qualifiedCandidates: qualified,
  });
}

/** State user marks a non-qualifying candidate as qualified, recording who did it and why. */
export async function overrideCandidate(user: AuthUser, batchId: string, candidateId: string, reason: string) {
  const updated = await db.transaction(async (tx) => {
    // Same lock as decide(): an override can never slip in while the final approval is being written.
    const batch = await lockBatch(tx, batchId);
    if (batch.status !== 'submitted' && batch.status !== 'district_approved') {
      throw new HttpError(409, `Batch is "${batch.status}"; overrides are only possible while it is under review`);
    }

    const [candidate] = await tx
      .select()
      .from(candidates)
      .where(and(eq(candidates.id, candidateId), eq(candidates.batchId, batchId)));
    if (!candidate) throw new HttpError(404, 'Candidate not found in this batch');
    if (candidate.qualified) throw new HttpError(409, 'Candidate already qualifies');

    const [row] = await tx
      .update(candidates)
      .set({ qualified: true, overrideBy: user.id, overrideReason: reason })
      .where(eq(candidates.id, candidateId))
      .returning();
    return row;
  });

  logger.info({ batchId, candidateId, overrideBy: user.id }, 'candidate overridden to qualified');
  return updated;
}
