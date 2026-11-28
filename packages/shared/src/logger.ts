// Creates the pino JSON logger that every service uses instead of console.log.
// Every line gets the service name and the current traceId ("system" for startup/background lines).
import { pino, type Logger } from 'pino';
import { getTraceId } from './context';

export type { Logger };

export function createLogger(service: string): Logger {
  return pino({
    base: { service },
    level: process.env.LOG_LEVEL ?? 'info',
    timestamp: pino.stdTimeFunctions.isoTime,
    // mixin runs for every log line, so the traceId is always the one of the current request/event.
    mixin: () => ({ traceId: getTraceId() ?? 'system' }),
  });
}
