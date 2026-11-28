// Builds the verification Express app without starting it. The Redis client is passed in, so tests can
// give it a working Redis or a dead one (to prove /verify still answers from Postgres).
import express from 'express';
import type { Redis } from 'ioredis';
import { errorHandler, notFoundHandler, traceMiddleware } from '@skillpass/shared';
import { logger } from './logger';
import { partnerRouter } from './routes/partner';
import { verifyRouter } from './routes/verify';

export function createApp(deps: { redis: Redis }) {
  const app = express();
  app.use(traceMiddleware(logger)); // first, so even body-parsing errors get a traceId
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'verification' });
  });
  app.use(verifyRouter(deps.redis));
  app.use(partnerRouter(deps.redis));

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
