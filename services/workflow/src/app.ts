// Builds the workflow Express app (middleware + routes) without starting it.
// index.ts starts it for real; the tests start it on a random port against the test database.
import express from 'express';
import { corsMiddleware, errorHandler, notFoundHandler, traceMiddleware } from '@skillpass/shared';
import { logger } from './logger';
import { authRouter } from './routes/auth';
import { batchesRouter } from './routes/batches';
import { coursesRouter } from './routes/courses';

export function createApp() {
  const app = express();
  app.use(corsMiddleware(process.env.CORS_ORIGIN ?? 'http://localhost:5173')); // the browser frontend
  app.use(traceMiddleware(logger)); // early, so even body-parsing errors get a traceId
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'workflow' });
  });
  app.use(authRouter);
  app.use(coursesRouter);
  app.use(batchesRouter);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
