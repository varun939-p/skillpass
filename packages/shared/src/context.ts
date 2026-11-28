// Remembers the traceId of the work running right now (one HTTP request or one event).
// Node's AsyncLocalStorage carries it through every await, so we never pass traceId by hand.
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage<{ traceId: string }>();

/** Run `fn` with `traceId` as the current trace. Everything `fn` calls or awaits sees it. */
export function runWithTrace<T>(traceId: string, fn: () => T): T {
  return storage.run({ traceId }, fn);
}

/** The current traceId, or undefined when we are not inside a request or event. */
export function getTraceId(): string | undefined {
  return storage.getStore()?.traceId;
}
