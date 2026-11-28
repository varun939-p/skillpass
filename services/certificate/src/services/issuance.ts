// Turns batch.approved into certificates: one per qualified candidate, each in its OWN small transaction.
// Crash-safe: if we die halfway, the event is not ACKed and comes back; certificates already made are skipped
// and the rest are made. No gaps, no duplicates. (The consumer's `tx` is deliberately not used here.)
import { and, eq } from 'drizzle-orm';
import {
  addToOutbox, createEvent, type BatchApprovedData, type EventEnvelope, type QualifiedCandidate,
} from '@skillpass/shared';
import { db } from '../db/client';
import { certificates } from '../db/schema';
import { logger } from '../logger';
import { newCertNo } from './cert-no';
import { issuedEventData } from './certificates';

/** Consumer handler for batch.approved. The event only counts as processed after EVERY candidate is done. */
export async function handleBatchApproved(event: EventEnvelope<'batch.approved'>): Promise<void> {
  const { qualifiedCandidates, batchId } = event.data;
  let created = 0;
  for (const candidate of qualifiedCandidates) {
    if (await issueCertificate(event.data, candidate)) created++;
  }
  logger.info({ batchId, created, qualified: qualifiedCandidates.length }, 'certificates issued for batch');
}

/** True if a new certificate was made; false if it already existed or the person already holds one. */
async function issueCertificate(batch: BatchApprovedData, candidate: QualifiedCandidate): Promise<boolean> {
  return db.transaction(async (tx) => {
    // One VALID certificate per course per person (phone). The database enforces this with a partial unique
    // index; checking first lets us skip this one candidate instead of failing the whole batch.
    const [valid] = await tx
      .select()
      .from(certificates)
      .where(and(
        eq(certificates.courseId, batch.courseId),
        eq(certificates.phone, candidate.phone),
        eq(certificates.status, 'valid'),
      ));
    if (valid) {
      const isOurs = valid.batchId === batch.batchId && valid.candidateId === candidate.candidateId;
      if (!isOurs) {
        logger.warn({ candidateId: candidate.candidateId, existingCertNo: valid.certNo }, 'person already holds a valid certificate for this course; skipped');
      }
      return false;
    }

    const [created] = await tx
      .insert(certificates)
      .values({
        certNo: newCertNo(),
        batchId: batch.batchId,
        candidateId: candidate.candidateId,
        edition: 1,
        courseId: batch.courseId,
        courseName: batch.courseName,
        holderName: candidate.name,
        phone: candidate.phone,
        ruleVersionId: batch.ruleVersionId,
      })
      .onConflictDoNothing({ target: [certificates.batchId, certificates.candidateId, certificates.edition] })
      .returning();
    if (!created) return false; // made on an earlier delivery (and since cancelled or replaced): never re-issue

    // Only a really inserted row gets an event, in the same small transaction.
    await addToOutbox(tx, createEvent('certificate.issued', created.id, issuedEventData(created)));
    return true;
  });
}
