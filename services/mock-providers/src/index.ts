// Entry point of the mock-providers service: fake WhatsApp, SMS and partner webhook receiver with configurable failure rate and delay.
// Step 1 skeleton: shared middleware + GET /health. Routes are added in later steps.
import express from 'express';
import { errorHandler, notFoundHandler, traceMiddleware } from '@skillpass/shared';
import { logger } from './logger';

const PORT = Number(process.env.PORT ?? 4005);

const app = express();
app.use(traceMiddleware(logger)); // first, so even body-parsing errors get a traceId
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'mock-providers' });
});

app.use(notFoundHandler);
app.use(errorHandler(logger));

app.listen(PORT, (err) => {
  if (err) {
    logger.fatal({ err }, 'could not start HTTP server');
    process.exit(1);
  }
  logger.info({ port: PORT }, 'mock-providers service listening');
});
