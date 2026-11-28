// POST /webhooks/delivery — delivery receipts from the WhatsApp/SMS providers.
// Only callers that know the shared secret (x-provider-secret header) are accepted.
import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '@skillpass/shared';
import { config } from '../config';
import { handleDeliveryReceipt } from '../services/receipts';

export const webhooksRouter = Router();

const receiptBody = z.object({
  providerMessageId: z.string().min(1),
  status: z.enum(['delivered', 'undelivered']),
});

/** Constant-time comparison, so the response time does not reveal how much of the secret was right. */
function isProviderSecret(given: string | undefined): boolean {
  const expected = Buffer.from(config.PROVIDER_WEBHOOK_SECRET);
  const actual = Buffer.from(given ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

webhooksRouter.post('/webhooks/delivery', async (req, res) => {
  if (!isProviderSecret(req.header('x-provider-secret'))) throw new HttpError(401, 'Invalid provider secret');
  const { providerMessageId, status } = receiptBody.parse(req.body);

  const outcome = await handleDeliveryReceipt(providerMessageId, status);
  if (outcome === 'unknown') {
    res.status(404).json({ error: 'Unknown providerMessageId (not saved yet); please retry' });
    return;
  }
  res.json({ outcome });
});
