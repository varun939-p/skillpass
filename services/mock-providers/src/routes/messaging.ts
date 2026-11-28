// Fake WhatsApp and SMS send APIs plus admin switches. A send can be refused (500), be slow, or be ACCEPTED but
// answered too late (the caller times out); a repeated idempotencyKey is answered at once with the original message.
import { Router } from 'express';
import { z } from 'zod';
import { getTraceId } from '@skillpass/shared';
import { createFakeMessaging, randomBetween, sleep, type Channel } from '../services/fake-messaging';
import type { MockSettings } from '../settings';

const sendBody = z.object({
  to: z.string().min(1),
  text: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

export function messagingRouter(settings: MockSettings): Router {
  const router = Router();
  const messaging = createFakeMessaging(settings);

  const channels: Channel[] = ['whatsapp', 'sms'];
  for (const channel of channels) {
    router.post(`/${channel}/send`, async (req, res) => {
      const input = sendBody.parse(req.body);
      if (settings[channel].offline) {
        res.status(503).json({ error: `${channel} provider is offline (simulated)` });
        return;
      }

      // Same key again: the ORIGINAL message id and its current status, and nothing is sent again.
      const existing = messaging.findByKey(channel, input.idempotencyKey);
      if (existing) {
        res.json({ providerMessageId: existing.providerMessageId, status: existing.status, duplicate: true });
        return;
      }

      await sleep(randomBetween(settings.delayMinMs, settings.delayMaxMs));
      if (Math.random() < settings[channel].failRate) {
        res.status(500).json({ error: `${channel} provider error (simulated)` });
        return;
      }

      const message = messaging.accept(channel, input, getTraceId() ?? 'none');
      if (Math.random() < settings.timeoutRate) await sleep(settings.hangMs); // accepted, but the answer comes too late
      res.json({ providerMessageId: message.providerMessageId, status: message.status });
    });

    // Switch a provider off completely: POST /admin/whatsapp/offline {"offline": true}
    router.post(`/admin/${channel}/offline`, (req, res) => {
      settings[channel].offline = z.object({ offline: z.boolean() }).parse(req.body).offline;
      res.json({ channel, offline: settings[channel].offline });
    });
  }

  // Everything that reached a phone, so we can count messages per certificate.
  router.get('/admin/sent', (_req, res) => {
    res.json(messaging.deliveredMessages());
  });

  return router;
}
