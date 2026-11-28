// Builds the certificate Express app (middleware + routes) without starting it.
// index.ts starts it for real; the tests start it on a random port against the test database.
import express from 'express';
import { errorHandler, notFoundHandler, traceMiddleware } from '@skillpass/shared';
import { logger } from './logger';
import { certificatesRouter } from './routes/certificates';
import { correctionsRouter } from './routes/corrections';

export function createApp() {
  const app = express();
  app.use(traceMiddleware(logger)); // first, so even body-parsing errors get a traceId
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'certificate' });
  });
  app.use(certificatesRouter);
  app.use(correctionsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
