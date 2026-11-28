// Calls the WhatsApp/SMS provider over HTTP with a hard timeout, and never throws: every outcome is returned
// as data so the worker can record it. "timeout" means we do NOT know if the provider accepted the message —
// that is why every send carries an idempotency key.
import { z } from 'zod';
import { getTraceId } from '@skillpass/shared';
import { config } from '../config';
import type { Channel } from '../db/schema';

export type SendResult =
  | { outcome: 'accepted'; providerMessageId: string; status: 'accepted' | 'delivered' | 'undelivered' }
  | { outcome: 'failed' | 'timeout'; error: string };

const providerAnswer = z.object({
  providerMessageId: z.string().min(1),
  // A repeated idempotency key comes back with the message's current status (it may be delivered already).
  status: z.enum(['accepted', 'delivered', 'undelivered']).default('accepted'),
});

export async function sendToProvider(
  providersUrl: string,
  channel: Channel,
  body: { to: string; text: string; idempotencyKey: string },
): Promise<SendResult> {
  try {
    const res = await fetch(`${providersUrl}/${channel}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-trace-id': getTraceId() ?? '' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.PROVIDER_TIMEOUT_MS), // an AbortController that fires after the timeout
    });
    if (!res.ok) return { outcome: 'failed', error: `HTTP ${res.status}` };

    const answer = providerAnswer.safeParse(await res.json());
    if (!answer.success) return { outcome: 'failed', error: 'unexpected answer from provider' };
    return { outcome: 'accepted', ...answer.data };
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { outcome: 'timeout', error: `no answer within ${config.PROVIDER_TIMEOUT_MS} ms` };
    }
    return { outcome: 'failed', error: (err as Error).message };
  }
}
