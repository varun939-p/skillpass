// The state of the fake WhatsApp/SMS providers: accepted messages, idempotency keys, and late delivery receipts.
// Like a real provider, a repeated idempotencyKey gets the ORIGINAL message back (and its current status),
// so a caller that timed out can safely ask again without the phone getting a second message.
import { randomBytes } from 'node:crypto';
import { runWithTrace } from '@skillpass/shared';
import { logger } from '../logger';
import type { MockSettings } from '../settings';

export type Channel = 'whatsapp' | 'sms';

export interface FakeMessage {
  providerMessageId: string;
  channel: Channel;
  to: string;
  text: string;
  idempotencyKey: string;
  traceId: string;
  acceptedAt: string;
  status: 'accepted' | 'delivered' | 'undelivered'; // changes when the receipt is decided
  deliveredAt: string | null; // when it "reached the phone"
}

export const randomBetween = (min: number, max: number) => min + Math.random() * (max - min);
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createFakeMessaging(settings: MockSettings) {
  const byKey = new Map<string, FakeMessage>(); // "channel:idempotencyKey" -> message

  function findByKey(channel: Channel, idempotencyKey: string): FakeMessage | undefined {
    return byKey.get(`${channel}:${idempotencyKey}`);
  }

  /** Accept a message: remember it under its idempotency key and schedule the late delivery receipt. */
  function accept(channel: Channel, input: { to: string; text: string; idempotencyKey: string }, traceId: string): FakeMessage {
    const message: FakeMessage = {
      providerMessageId: `${channel === 'whatsapp' ? 'wa' : 'sms'}_${randomBytes(6).toString('hex')}`,
      channel,
      ...input,
      traceId,
      acceptedAt: new Date().toISOString(),
      status: 'accepted',
      deliveredAt: null,
    };
    byKey.set(`${channel}:${input.idempotencyKey}`, message);
    logger.info({ providerMessageId: message.providerMessageId, channel, to: input.to }, 'message accepted');

    const delay = randomBetween(settings.receiptDelayMinMs, settings.receiptDelayMaxMs);
    setTimeout(() => void sendReceipt(message), delay).unref(); // unref: a pending receipt never keeps the process alive
    return message;
  }

  /** Decide whether the message reached the phone, then tell the notification service (retrying until it says OK). */
  async function sendReceipt(message: FakeMessage): Promise<void> {
    const delivered = Math.random() >= settings[message.channel].undeliveredRate;
    message.status = delivered ? 'delivered' : 'undelivered';
    message.deliveredAt = delivered ? new Date().toISOString() : null;

    await runWithTrace(message.traceId, async () => {
      for (let attempt = 1; attempt <= 10; attempt++) {
        try {
          const res = await fetch(settings.receiptUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-provider-secret': settings.receiptSecret,
              'x-trace-id': message.traceId, // so the receipt is logged under the original traceId too
            },
            body: JSON.stringify({ providerMessageId: message.providerMessageId, status: message.status }),
            signal: AbortSignal.timeout(3000),
          });
          if (res.ok) {
            logger.info({ providerMessageId: message.providerMessageId, status: message.status }, 'delivery receipt sent');
            return;
          }
        } catch {
          // notification service unreachable: try again below
        }
        await sleep(settings.receiptRetryMs);
      }
      logger.warn({ providerMessageId: message.providerMessageId }, 'delivery receipt gave up after 10 tries');
    });
  }

  /** Every message that reached a phone (for counting messages per certificate). */
  function deliveredMessages(): FakeMessage[] {
    return [...byKey.values()].filter((message) => message.status === 'delivered');
  }

  return { findByKey, accept, deliveredMessages };
}
