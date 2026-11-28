// Signing for partner webhooks: signature = HMAC-SHA256(secret, timestamp + "." + body), hex.
// The verification service signs; a partner (our mock) recomputes it to prove the call came from us, unchanged.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_HEADERS = {
  eventId: 'x-skillpass-event-id',
  timestamp: 'x-skillpass-timestamp', // unix seconds, signed together with the body
  signature: 'x-skillpass-signature',
};

export function signWebhook(secret: string, timestamp: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** True if the signature matches and the timestamp is recent (stops someone replaying an old call). */
export function isValidWebhookSignature(
  secret: string,
  timestamp: string | undefined,
  body: string,
  signature: string | undefined,
  maxAgeSeconds = 300,
): boolean {
  if (!timestamp || !signature) return false;
  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(ageSeconds <= maxAgeSeconds)) return false; // also false when timestamp is not a number

  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected); // constant-time compare
}
