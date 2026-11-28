# What every folder and file does

One line per item, in plain words. Update this file whenever you add, move or delete something.

## Root

- `CLAUDE.md` — the full project plan, coding rules and decisions; read this first.
- `package.json` — makes the repo an npm workspace (shared package + 5 services) and holds the dev tools (TypeScript, tsx, type definitions).
- `package-lock.json` — exact versions of every installed package, so Docker installs the same ones.
- `tsconfig.base.json` — TypeScript settings every workspace inherits (strict, ESM, type-check only).
- `docker-compose.yml` — starts Postgres, Redis and the 5 services with one command: `docker compose up --build`.
- `.env.example` — the settings each service reads (port, database URL, Redis URL, log level), for running a service outside Docker.
- `.gitignore` — keeps `node_modules`, `.env` and build output out of git.
- `.dockerignore` — keeps host `node_modules`, `.env` and git history out of Docker images.
- `.gitattributes` — keeps LF line endings on every machine, since the files run inside Linux containers.

## docker/

- `docker/postgres/init.sql` — creates the 4 service databases the first time Postgres starts (reset with `docker compose down -v`).

## docs/

- `docs/EXPLAIN.md` — this file.

## packages/shared/ — code every service imports as `@skillpass/shared`

- `package.json` — declares the shared package and its libraries (drizzle-orm, ioredis, pino, zod).
- `tsconfig.json` — type-check settings for the shared package.
- `src/index.ts` — re-exports everything below, so services import from one place.
- `src/context.ts` — remembers the current traceId while a request or event is being handled (AsyncLocalStorage).
- `src/logger.ts` — creates the pino JSON logger; every line gets the service name and the current traceId.
- `src/events.ts` — the event contract: envelope shape, the 4 event types and their data, and `createEvent()`.
- `src/tables.ts` — the `outbox` and `processed_events` tables every event-using service has in its own database.
- `src/db.ts` — the `Db`/`Tx` types, so the helpers work with any service's Drizzle database or transaction.
- `src/outbox.ts` — `addToOutbox()` saves an event in the business transaction; the relay publishes saved events to Redis.
- `src/consumer.ts` — reads the stream with a consumer group, skips already-processed events, ACKs only after success, reclaims stuck messages.
- `src/http.ts` — Express middleware: traceId per request + access log, 404 for unknown routes, one JSON error handler.

## services/ — one folder per service, all with the same layout

Each service folder contains:

- `package.json` — the service's name, scripts (`dev`, `start`, `typecheck`) and libraries.
- `tsconfig.json` — type-check settings for the service.
- `Dockerfile` — builds the service image on node:20-alpine and runs `src/index.ts` with tsx.
- `src/index.ts` — creates the Express app, adds the shared middleware and `GET /health`, starts listening.
- `src/logger.ts` — the service's logger (shared logger with the service name filled in).
- `src/routes/` — HTTP endpoints (empty for now).
- `src/services/` — business logic called by routes and event handlers (empty for now).
- `src/db/` — Drizzle schema and migrations for the service's own database (empty for now).

The services:

- `services/workflow/` (port 4001, DB `workflow`) — courses, versioned qualifying rules, batches, candidates, approvals; publishes `batch.approved`.
- `services/certificate/` (port 4002, DB `certificate`) — issues exactly one certificate per qualified candidate from `batch.approved`; cancel and replace.
- `services/notification/` (port 4003, DB `notification`) — sends WhatsApp for `certificate.issued` with retry + backoff, falls back to SMS, logs every attempt.
- `services/verification/` (port 4004, DB `verification`) — keeps its own copy of certificates from `certificate.*` events (+ Redis cache) for public and partner verification and signed partner webhooks.
- `services/mock-providers/` (port 4005, no DB) — fake WhatsApp, SMS and partner webhook receiver with configurable failure rate and delay; has no `src/db/`.
