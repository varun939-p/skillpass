// Delivery receipts from the providers (POST /webhooks/delivery), matched to a message by providerMessageId.
// A receipt we cannot match YET (the worker has not saved that send) is answered 404, so the provider retries it,
// just as real providers retry webhooks. Receipts for older sends we gave up on are kept in the history only.
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { messageAttempts, messages } from '../db/schema';
import { logger } from '../logger';
import { applyDeliveryResult, recordAttempt } from './message-status';

export type ReceiptOutcome = 'applied' | 'ignored' | 'unknown';

export async function handleDeliveryReceipt(
  providerMessageId: string,
  status: 'delivered' | 'undelivered',
): Promise<ReceiptOutcome> {
  return db.transaction(async (tx) => {
    // Lock the message: the worker and this receipt never change the same message at the same time.
    const [message] = await tx.select().from(messages).where(eq(messages.providerMessageId, providerMessageId)).for('update');
    if (message) {
      if (message.status !== 'sent') {
        await recordAttempt(tx, message, status, { providerMessageId, error: 'repeated receipt, ignored' });
        return 'ignored';
      }
      await applyDeliveryResult(tx, message, status, providerMessageId);
      return 'applied';
    }

    // Not the send we are waiting for. An older send we already gave up on? Then only add it to the history.
    const [earlier] = await tx
      .select()
      .from(messageAttempts)
      .where(and(eq(messageAttempts.providerMessageId, providerMessageId), eq(messageAttempts.result, 'accepted')))
      .limit(1);
    if (!earlier) return 'unknown';

    await tx.insert(messageAttempts).values({
      messageId: earlier.messageId,
      channel: earlier.channel,
      result: status,
      providerMessageId,
      error: 'late receipt for an earlier send, ignored',
    });
    logger.warn({ providerMessageId, status }, 'late delivery receipt ignored');
    return 'ignored';
  });
}
