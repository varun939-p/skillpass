// Express middleware every service uses: a traceId for each request (plus one access-log line),
// a 404 for unknown routes, and one error handler that turns errors into clean JSON responses.
import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { getTraceId, runWithTrace } from './context';
import type { Logger } from './logger';

/** Throw from a route to answer with a specific status, e.g. `throw new HttpError(404, 'Course not found')`. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Reuse the caller's x-trace-id (or make one), echo it back, and run the rest of the request inside it. */
export function traceMiddleware(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const incoming = req.header('x-trace-id');
    const traceId = incoming && incoming.length <= 100 ? incoming : randomUUID();
    const startedAt = Date.now();

    res.setHeader('x-trace-id', traceId);
    res.on('finish', () => {
      logger.info(
        { traceId, method: req.method, path: req.originalUrl, status: res.statusCode, ms: Date.now() - startedAt },
        'request finished',
      );
    });
    runWithTrace(traceId, next);
  };
}

/** Lets the browser frontend (served from another origin, e.g. http://localhost:5173) call this service. */
export function corsMiddleware(allowedOrigin: string): RequestHandler {
  return (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-trace-id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'x-trace-id');
    if (req.method === 'OPTIONS') {
      res.status(204).end(); // the browser's "may I?" pre-flight request: yes
      return;
    }
    next();
  };
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}`, traceId: getTraceId() });
};

/** Last middleware: zod errors → 400, errors with a 4xx `status` → that status, anything else → logged 500. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, _req, res, _next) => {
    const traceId = getTraceId();

    if (err instanceof ZodError) {
      res.status(400).json({ error: 'Invalid input', issues: err.issues, traceId });
      return;
    }

    // HttpError and Express's own errors (bad JSON, body too large) carry a `status`.
    const status = typeof err?.status === 'number' ? err.status : 500;
    if (status < 500) {
      res.status(status).json({ error: err.message, traceId });
      return;
    }

    logger.error({ err }, 'unhandled error');
    res.status(500).json({ error: 'Internal server error', traceId });
  };
}
