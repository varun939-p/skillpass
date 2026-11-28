// Turns certificate.* events into the `verifications` table (the read model that /verify answers from).
// applyEvent() is the ONLY code that writes that table; the consumer uses it, and the rebuild replays it.
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { AfterCommit, Db, EventHandlers, Tx } from '@skillpass/shared';
import { eventLog, partnerChecks, verifications, webhookDeliveries, type CertificateEvent } from '../db/schema';
import { forgetCachedAnswer } from './cache';

/** Update the read model for one event. Safe to repeat and safe in any order:
 *  cancelled and replaced are FINAL, so a late "issued" can never turn them back into valid. */
export async function applyEvent(tx: Db | Tx, event: CertificateEvent): Promise<void> {
  switch (event.type) {
    case 'certificate.issued': {
      const { certNo, holderName, courseName } = event.data;
      const issuedAt = new Date(event.data.issuedAt);
      await tx
        .insert(verifications)
        .values({ certNo, holderName, courseName, issuedAt, status: 'valid' })
        // Row already there (maybe cancelled first)? Fill in the details, but NEVER touch the status.
        .onConflictDoUpdate({ target: verifications.certNo, set: { holderName, courseName, issuedAt } });
      return;
    }
    case 'certificate.revoked':
      await tx
        .insert(verifications)
        .values({ certNo: event.data.certNo, status: 'cancelled' })
        .onConflictDoUpdate({
          target: verifications.certNo,
          set: { status: 'cancelled' },
          setWhere: eq(verifications.status, 'valid'), // only a valid certificate can still change
        });
      return;
    case 'certificate.replaced':
      await tx
        .insert(verifications)
        .values({ certNo: event.data.oldCertNo, status: 'replaced', replacedBy: event.data.newCertNo })
        .onConflictDoUpdate({
          target: verifications.certNo,
          set: { status: 'replaced', replacedBy: event.data.newCertNo },
          setWhere: eq(verifications.status, 'valid'),
        });
  }
}

/** The consumer's handlers: log the event, update the read model, queue partner webhooks, all in ONE
 *  transaction; then, only after commit, drop the cached answer (so nobody can re-cache the old one). */
export function createVerificationHandlers(redis: Redis): EventHandlers {
  async function handle(event: CertificateEvent, tx: Tx): Promise<AfterCommit> {
    await tx
      .insert(eventLog)
      .values({ eventId: event.eventId, type: event.type, event: withoutPersonalData(event) })
      .onConflictDoNothing();
    await applyEvent(tx, event);
    if (event.type !== 'certificate.issued') await queueWebhooks(tx, event);

    const certNo = event.type === 'certificate.replaced' ? event.data.oldCertNo : event.data.certNo;
    return () => forgetCachedAnswer(redis, certNo);
  }
  return { 'certificate.issued': handle, 'certificate.revoked': handle, 'certificate.replaced': handle };
}

/** The events that end a certificate's validity (cancelled or replaced). */
type FinalEvent = Exclude<CertificateEvent, { type: 'certificate.issued' }>;

/** One webhook row for every partner that ever checked this certificate. The unique (partner, event) key
 *  means a repeated event never queues a second webhook. */
async function queueWebhooks(tx: Tx, event: FinalEvent): Promise<void> {
  const certNo = event.type === 'certificate.replaced' ? event.data.oldCertNo : event.data.certNo;
  const checkers = await tx.select({ partnerId: partnerChecks.partnerId }).from(partnerChecks).where(eq(partnerChecks.certNo, certNo));
  if (checkers.length === 0) return;

  const payload = {
    eventId: event.eventId,
    type: event.type,
    certNo,
    status: event.type === 'certificate.replaced' ? ('replaced' as const) : ('cancelled' as const),
    replacedBy: event.type === 'certificate.replaced' ? event.data.newCertNo : null,
    occurredAt: event.occurredAt,
  };
  await tx
    .insert(webhookDeliveries)
    .values(checkers.map(({ partnerId }) => ({ partnerId, eventId: event.eventId, payload })))
    .onConflictDoNothing();
}

/** We never keep the holder's phone or personal download link, not even in the event log. */
function withoutPersonalData(event: CertificateEvent): CertificateEvent {
  if (event.type !== 'certificate.issued') return event;
  const { phone: _phone, downloadUrl: _downloadUrl, ...data } = event.data;
  return { ...event, data: data as typeof event.data };
}
