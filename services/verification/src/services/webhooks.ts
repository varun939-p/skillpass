// Sends queued partner webhooks, signed, with retries. A delivery is locked (FOR UPDATE SKIP LOCKED) while it
// is being sent, so several verification instances never send the same one. On failure we back off
// exponentially (capped at 15 min) and keep trying for 24h, so a partner that was offline for an hour still gets it.
import { and, asc, eq, lte } from 'drizzle-orm';
import { signWebhook, WEBHOOK_HEADERS } from '@skillpass/shared';
import { db } from '../db/client';
import { partners, webhookDeliveries, type Partner } from '../db/schema';
import { logger } from '../logger';

const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
const MAX_BACKOFF_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;

/** Wait before the next try: 2s, 4s, 8s, ... up to 15 minutes. */
export function backoffMs(attempts: number): number {
  return Math.min(2 ** attempts * 1000, MAX_BACKOFF_MS);
}

/** Send the oldest due delivery, if any. Returns false when nothing is due.
 *  `now` is a parameter only so tests can move the clock forward. */
export async function deliverNextWebhook(now = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [delivery] = await tx
      .select()
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.status, 'pending'), lte(webhookDeliveries.nextAttemptAt, now)))
      .orderBy(asc(webhookDeliveries.nextAttemptAt))
      .limit(1)
      .for('update', { skipLocked: true }); // another instance skips this row instead of sending it too
    if (!delivery) return false;

    const [partner] = await tx.select().from(partners).where(eq(partners.id, delivery.partnerId));
    const error = await postWebhook(partner, delivery.eventId, JSON.stringify(delivery.payload));
    const attempts = delivery.attempts + 1;

    if (!error) {
      await tx
        .update(webhookDeliveries)
        .set({ status: 'delivered', attempts, deliveredAt: now, lastError: null })
        .where(eq(webhookDeliveries.id, delivery.id));
      logger.info({ partnerId: partner.id, eventId: delivery.eventId, attempts }, 'webhook delivered');
    } else {
      const giveUp = now.getTime() - delivery.createdAt.getTime() >= GIVE_UP_AFTER_MS;
      await tx
        .update(webhookDeliveries)
        .set({
          status: giveUp ? 'failed' : 'pending',
          attempts,
          lastError: error,
          nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)),
        })
        .where(eq(webhookDeliveries.id, delivery.id));
      logger.warn({ partnerId: partner.id, eventId: delivery.eventId, attempts, error, giveUp }, 'webhook failed');
    }
    return true;
  });
}

/** POST the body, signed. Returns null on success (any 2xx), otherwise a short error text. */
async function postWebhook(partner: Partner, eventId: string, body: string): Promise<string | null> {
  const timestamp = String(Math.floor(Date.now() / 1000)); // signed fresh on every attempt
  try {
    const res = await fetch(partner.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [WEBHOOK_HEADERS.eventId]: eventId,
        [WEBHOOK_HEADERS.timestamp]: timestamp,
        [WEBHOOK_HEADERS.signature]: signWebhook(partner.webhookSecret, timestamp, body),
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return res.ok ? null : `HTTP ${res.status}`;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Background loop: send everything that is due, then check again every `intervalMs`. Returns a stop function. */
export function startWebhookWorker(intervalMs = 1000): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  async function tick() {
    try {
      while (!stopped && (await deliverNextWebhook())) {
        // keep going while there is something due
      }
    } catch (err) {
      logger.error({ err }, 'webhook worker failed, retrying next tick');
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  }

  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
