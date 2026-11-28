// Builds the mock-providers Express app from a settings object, without starting it.
// index.ts starts it from env settings; the notification tests start their own copy with settings they control.
import express from 'express';
import { errorHandler, notFoundHandler, traceMiddleware } from '@skillpass/shared';
import { logger } from './logger';
import { messagingRouter } from './routes/messaging';
import { partnerWebhookRouter } from './routes/partner-webhook';
import type { MockSettings } from './settings';

export type { MockSettings } from './settings';

export function createProvidersApp(settings: MockSettings) {
  const app = express();
  app.use(traceMiddleware(logger)); // first, so even body-parsing errors get a traceId
  // Mounted BEFORE express.json(): the partner webhook route needs the raw body text to check the signature.
  app.use(partnerWebhookRouter(settings));
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'mock-providers' });
  });
  app.use(messagingRouter(settings));

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
