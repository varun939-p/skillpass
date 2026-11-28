// A fake partner system that receives SkillPass webhooks: it checks the HMAC signature, logs and keeps what it
// received, and can be switched offline (answers 503) to show that the verification service retries later.
import express, { Router } from 'express';
import { z } from 'zod';
import { isValidWebhookSignature, WEBHOOK_HEADERS } from '@skillpass/shared';
import { logger } from '../logger';
import type { MockSettings } from '../settings';

interface ReceivedWebhook {
  partnerId: string;
  eventId: string;
  payload: unknown;
  receivedAt: string;
}

export function partnerWebhookRouter(settings: MockSettings): Router {
  const router = Router();
  const received: ReceivedWebhook[] = []; // in memory: this is a demo receiver

  // Read the body as plain TEXT: the signature is computed over the exact bytes that were sent.
  router.post('/partner-webhook/:partnerId', express.text({ type: 'application/json' }), (req, res) => {
    const { partnerId } = req.params;
    if (!settings.partnerOnline) {
      res.status(503).json({ error: 'Partner offline (simulated)' });
      return;
    }
    const secret = settings.partnerSecrets[partnerId];
    if (!secret) {
      res.status(404).json({ error: 'Unknown partner' });
      return;
    }

    const body = typeof req.body === 'string' ? req.body : '';
    const signatureOk = isValidWebhookSignature(
      secret,
      req.header(WEBHOOK_HEADERS.timestamp),
      body,
      req.header(WEBHOOK_HEADERS.signature),
    );
    if (!signatureOk) {
      logger.warn({ partnerId }, 'partner webhook REJECTED: bad signature');
      res.status(401).json({ error: 'Bad signature' });
      return;
    }

    const webhook = {
      partnerId,
      eventId: req.header(WEBHOOK_HEADERS.eventId) ?? '',
      payload: JSON.parse(body),
      receivedAt: new Date().toISOString(),
    };
    received.push(webhook);
    logger.info(webhook, 'partner webhook received (signature OK)');
    res.json({ ok: true });
  });

  // Switch the fake partner on/off: PUT /partner-webhook/online {"online": false}
  router.put('/partner-webhook/online', express.json(), (req, res) => {
    settings.partnerOnline = z.object({ online: z.boolean() }).parse(req.body).online;
    logger.info({ online: settings.partnerOnline }, 'partner webhook receiver switched');
    res.json({ online: settings.partnerOnline });
  });

  // What has arrived so far (for demos and the end-to-end check).
  router.get('/partner-webhook/received', (_req, res) => {
    res.json({ online: settings.partnerOnline, received });
  });

  return router;
}
