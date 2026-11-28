// POST /partner/verify — bulk check for partners: x-api-key header, up to 1000 numbers per request,
// rate-limited per key. Bad key → 401, bad input → 400, over the limit → 429 with Retry-After.
import { Router } from 'express';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { HttpError } from '@skillpass/shared';
import { verifyMany } from '../services/lookup';
import { findPartnerByApiKey, recordChecks } from '../services/partners';
import { checkRateLimit } from '../services/rate-limit';

const MAX_NUMBERS = 1000;

const body = z.object({
  certNos: z
    .array(z.string().trim().min(1).max(64))
    .min(1, 'Send at least one certificate number')
    .max(MAX_NUMBERS, `At most ${MAX_NUMBERS} certificate numbers per request`),
});

export function partnerRouter(redis: Redis): Router {
  const router = Router();
  router.post('/partner/verify', async (req, res) => {
    const partner = await findPartnerByApiKey(req.header('x-api-key'));
    if (!partner) throw new HttpError(401, 'Missing or invalid x-api-key');
    const { certNos } = body.parse(req.body);

    const limit = await checkRateLimit(redis, partner, certNos.length);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpError(429, `Rate limit is ${partner.limitPerMinute} certificate numbers per minute`);
    }

    const results = await verifyMany(certNos); // one SQL query for the whole list
    await recordChecks(partner.id, results.map((answer) => answer.certNo));
    res.json({ results });
  });
  return router;
}
