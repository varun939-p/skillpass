// The small set of status changes a message can go through, shared by the delivery worker and the receipt webhook.
// Every function runs inside the caller's transaction, on a message row the caller has locked.
import { eq } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { messageAttempts, messages, type AttemptResult, type Message } from '../db/schema';
import { logger } from '../logger';

type MessageChanges = Partial<typeof messages.$inferInsert>;

/** Write one line of history: a try (accepted / failed / timeout) or a receipt (delivered / undelivered). */
export async function recordAttempt(
  tx: Tx,
  message: Message,
  result: AttemptResult,
  details: { providerMessageId?: string | null; error?: string } = {},
): Promise<void> {
  await tx.insert(messageAttempts).values({
    messageId: message.id,
    channel: message.channel,
    result,
    providerMessageId: details.providerMessageId ?? null,
    error: details.error ?? null,
  });
}

export async function updateMessage(tx: Tx, messageId: string, changes: MessageChanges): Promise<void> {
  await tx.update(messages).set(changes).where(eq(messages.id, messageId));
}

/** WhatsApp gave up: send it by SMS instead, starting right away with a fresh idempotency key (certNo:sms). */
export async function switchToSms(tx: Tx, message: Message, reason: string, changes: MessageChanges = {}) {
  await updateMessage(tx, message.id, {
    ...changes,
    channel: 'sms',
    status: 'pending',
    providerMessageId: null,
    lastError: reason,
    nextAttemptAt: new Date(),
  });
  logger.warn({ certNo: message.certNo, reason }, 'falling back to SMS');
}

/** Nothing more we can do automatically: the state office sees it at GET /messages/stuck. */
export async function markFailed(tx: Tx, message: Message, reason: string, changes: MessageChanges = {}) {
  await updateMessage(tx, message.id, { ...changes, status: 'failed', lastError: reason });
  logger.error({ certNo: message.certNo, reason }, 'message stuck (failed on every channel)');
}

/** A delivery result for the send we are waiting on: delivered = done; undelivered = WhatsApp falls back to SMS,
 *  SMS fails (a resend under the same key would only return the same undelivered message). */
export async function applyDeliveryResult(
  tx: Tx,
  message: Message,
  result: 'delivered' | 'undelivered',
  providerMessageId: string,
): Promise<void> {
  await recordAttempt(tx, message, result, { providerMessageId });
  if (result === 'delivered') {
    await updateMessage(tx, message.id, { status: 'delivered', lastError: null });
    logger.info({ certNo: message.certNo, channel: message.channel }, 'message delivered to the phone');
  } else if (message.channel === 'whatsapp') {
    await switchToSms(tx, message, 'WhatsApp could not deliver the message');
  } else {
    await markFailed(tx, message, 'SMS could not be delivered');
  }
}
