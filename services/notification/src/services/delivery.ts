// The delivery worker: sends due messages (WhatsApp first, then SMS) and gives up waiting for missing receipts.
// Each message is locked with FOR UPDATE SKIP LOCKED while it is handled, so several workers (or instances)
// never handle the same message at the same time. If a worker dies mid-send, the transaction rolls back and
// the message is simply picked up again; its idempotency key stops the phone from getting it twice.
import { and, asc, inArray, lte } from 'drizzle-orm';
import { runWithTrace } from '@skillpass/shared';
import { config } from '../config';
import { db, type Tx } from '../db/client';
import { messages, type Message } from '../db/schema';
import { logger } from '../logger';
import { applyDeliveryResult, markFailed, recordAttempt, switchToSms, updateMessage } from './message-status';
import { sendToProvider } from './providers';

/** Failed tries before we give up on a channel: WhatsApp → switch to SMS, SMS → stuck. */
export const MAX_ATTEMPTS = { whatsapp: 3, sms: 5 } as const;
/** A timeout means "maybe sent". We never give up on a channel right after one: we ask again with the same key
 *  (which returns the original message if it was accepted), at most this many extra times. */
const EXTRA_TRIES_AFTER_TIMEOUT = 3;
const MAX_BACKOFF_MS = 5 * 60_000;

/** Wait before retry number `attempts + 1`: base, 2×base, 4×base, ... (at most 5 minutes). */
export function backoffMs(attempts: number): number {
  return Math.min(config.BACKOFF_BASE_MS * 2 ** (attempts - 1), MAX_BACKOFF_MS);
}

/** Handle the oldest due message, if any. Returns false when nothing is due.
 *  `now` is a parameter only so tests can move the clock forward. */
export async function processNextMessage(providersUrl: string, now = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [message] = await tx
      .select()
      .from(messages)
      .where(and(inArray(messages.status, ['pending', 'sent']), lte(messages.nextAttemptAt, now)))
      .orderBy(asc(messages.nextAttemptAt))
      .limit(1)
      .for('update', { skipLocked: true }); // a message another worker holds is skipped, not waited for
    if (!message) return false;

    // Every log line for this message carries the traceId of the approval that created the certificate.
    await runWithTrace(message.traceId, () =>
      message.status === 'sent' ? receiptMissing(tx, message) : sendOnce(tx, message, providersUrl, now),
    );
    return true;
  });
}

async function sendOnce(tx: Tx, message: Message, providersUrl: string, now: Date): Promise<void> {
  const { channel } = message;
  const attempts = (channel === 'whatsapp' ? message.whatsappAttempts : message.smsAttempts) + 1;
  const counter = channel === 'whatsapp' ? { whatsappAttempts: attempts } : { smsAttempts: attempts };

  // The SAME key for every retry on this channel: if an earlier try timed out but was accepted,
  // the provider answers with that message instead of sending a second one.
  const result = await sendToProvider(providersUrl, channel, {
    to: message.phone,
    text: message.text,
    idempotencyKey: `${message.certNo}:${channel}`,
  });

  if (result.outcome === 'accepted') {
    await recordAttempt(tx, message, 'accepted', { providerMessageId: result.providerMessageId });
    const sent = { ...counter, status: 'sent' as const, providerMessageId: result.providerMessageId, lastError: null };
    // Now wait for the delivery receipt; if none arrives by this deadline, the worker sees the message again.
    await updateMessage(tx, message.id, { ...sent, nextAttemptAt: new Date(now.getTime() + config.RECEIPT_TIMEOUT_MS) });
    logger.info({ certNo: message.certNo, channel, attempts, providerMessageId: result.providerMessageId }, 'message accepted by provider');
    // A repeated key can come back already delivered/undelivered (that receipt happened while we were not listening).
    if (result.status !== 'accepted') {
      await applyDeliveryResult(tx, { ...message, ...sent }, result.status, result.providerMessageId);
    }
    return;
  }

  await recordAttempt(tx, message, result.outcome, { error: result.error });
  logger.warn({ certNo: message.certNo, channel, attempts, error: result.error }, `${channel} send ${result.outcome}`);

  const limit = MAX_ATTEMPTS[channel];
  const giveUp =
    (attempts >= limit && result.outcome === 'failed') || // the provider clearly said no
    attempts >= limit + EXTRA_TRIES_AFTER_TIMEOUT; // still only timeouts: stop asking
  if (giveUp && channel === 'whatsapp') {
    await switchToSms(tx, message, `WhatsApp failed ${attempts} times (last: ${result.error})`, counter);
  } else if (giveUp) {
    await markFailed(tx, message, `SMS failed ${attempts} times (last: ${result.error})`, counter);
  } else {
    await updateMessage(tx, message.id, {
      ...counter,
      lastError: result.error,
      nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)),
    });
  }
}

/** The provider accepted the message, but no delivery receipt came in time: treat it as failed. */
async function receiptMissing(tx: Tx, message: Message): Promise<void> {
  const seconds = config.RECEIPT_TIMEOUT_MS / 1000;
  await recordAttempt(tx, message, 'timeout', { providerMessageId: message.providerMessageId, error: `no delivery receipt within ${seconds}s` });
  if (message.channel === 'whatsapp') {
    await switchToSms(tx, message, `no WhatsApp delivery receipt within ${seconds}s`);
  } else {
    await markFailed(tx, message, `no SMS delivery receipt within ${seconds}s`);
  }
}

/** Run `concurrency` delivery loops in the background. Returns a stop function that waits for them to finish. */
export function startDeliveryWorker(opts: { providersUrl: string; concurrency?: number; idleMs?: number }) {
  const { providersUrl, concurrency = 1, idleMs = 500 } = opts;
  let stopped = false;

  async function loop() {
    while (!stopped) {
      let handled = false;
      try {
        handled = await processNextMessage(providersUrl);
      } catch (err) {
        // The transaction rolled back, so the message is still due and will be picked up again.
        logger.error({ err }, 'delivery worker error, retrying');
      }
      if (!handled && !stopped) await new Promise((resolve) => setTimeout(resolve, idleMs)); // nothing due: rest
    }
  }

  const loops = Array.from({ length: concurrency }, () => loop());
  logger.info({ concurrency }, 'delivery worker started');
  return async () => {
    stopped = true;
    await Promise.all(loops);
  };
}
