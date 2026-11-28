// Entry point of the mock-providers service: fakes outside systems so SkillPass can be demoed and tested.
// Now: a partner webhook receiver. WhatsApp and SMS fakes come with the notification service (next step).
import express from 'express';
import { errorHandler, notFoundHandler, traceMiddleware } from '@skillpass/shared';
import { config } from './config';
import { logger } from './logger';
import { partnerWebhookRouter } from './routes/partner-webhook';

const app = express();
app.use(traceMiddleware(logger)); // first, so even body-parsing errors get a traceId
// Mounted BEFORE express.json(): the webhook route needs the raw body text to check the signature.
app.use(partnerWebhookRouter);
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'mock-providers' });
});

app.use(notFoundHandler);
app.use(errorHandler(logger));

app.listen(config.PORT, (err) => {
  if (err) {
    logger.fatal({ err }, 'could not start HTTP server');
    process.exit(1);
  }
  logger.info({ port: config.PORT, partnerOnline: !config.PARTNER_WEBHOOK_OFFLINE }, 'mock-providers service listening');
});
