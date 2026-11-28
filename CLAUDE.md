# SkillPass — project plan and rules for Claude

SkillPass is a certificate issuance and verification platform, built in a 3-hour hackathon.
This file is the source of truth for the plan. Work through the steps in order; do only the step asked for.

## Goal

Simple, readable code the author can explain line by line. Depth over breadth. Nothing may be left broken.

## Architecture

- npm workspaces monorepo, Node 20, Express, TypeScript.
- **services/workflow** (port 4001, own DB `workflow`): courses, versioned qualifying rules, batches, candidates, approvals.
- **services/certificate** (4002, DB `certificate`): consumes `batch.approved`, creates exactly one certificate per qualifying candidate (idempotent), cancel, replace (name correction).
- **services/notification** (4003, DB `notification`): consumes `certificate.issued`, sends WhatsApp via mock with retry + backoff, falls back to SMS, records every attempt.
- **services/verification** (4004, DB `verification`): consumes `certificate.*` events into its OWN read model + Redis cache. Public `GET /verify/:certNo`, partner `POST /partner/verify` (API key, up to 1000 numbers, per-key rate limit in Redis), HMAC-signed webhooks to partners with retries. Must keep working when other services are down.
- **services/mock-providers** (4005): fake WhatsApp, SMS and partner webhook receiver with configurable failure rate and delay.
- **frontend**: Vite + React, minimal (later step).
- **Messaging**: Redis Streams, one stream `skillpass:events`, one consumer group per service. Transactional outbox in every producing service (event row saved in the same DB transaction as the change; a relay publishes it). Consumers store processed eventIds (idempotent), XACK only after success, reclaim stuck messages on restart (XAUTOCLAIM).
- **DB**: one Postgres 16 container with one database per service (init script). Drizzle ORM + drizzle-kit migrations per service.
- **Event shape**: `{ eventId (uuid), type, occurredAt, traceId, aggregateId, data }`.
- **Logging**: pino JSON logs, traceId on every line, passed via `x-trace-id` header and inside events.

## Coding rules

- Minimal and readable, small files, no unnecessary libraries. zod for input validation.
- Every file starts with a 2-3 line comment: what it does and why. (JSON files can't hold comments, so `package.json` uses its `description` field instead.)
- Keep `docs/EXPLAIN.md` updated: one line per folder/file explaining its job in simple words.

## Steps

### Step 1 — skeleton (DONE)
1. Root: package.json (workspaces), tsconfig.base.json, .gitignore (node_modules, .env, dist), .env.example, docker-compose.yml with postgres (init script creates the 4 databases, healthcheck), redis (appendonly yes, healthcheck), and all 5 services (each with a Dockerfile on node:20-alpine, run with tsx, depends_on postgres/redis healthy). `docker compose up --build` must start everything with one command.
2. packages/shared: event type definitions, outbox relay helper, Redis Streams consumer helper (consumer group, idempotency check, XACK after success, XAUTOCLAIM), pino logger with traceId, Express middleware for traceId and error handling.
3. Each service: minimal Express app with GET /health and empty folders routes/, services/, db/.
4. docs/EXPLAIN.md as described.
5. Verify: `docker compose up --build -d`, GET /health on ports 4001-4005 all OK. Then git init, commit, push to https://github.com/varun939-p/skillpass.git (main).

No business logic in Step 1.

## Conventions decided in Step 1

- All packages are ESM (`"type": "module"`); TypeScript runs directly through `tsx`, `tsc` is only used for type checking (`npm run typecheck`).
- Containers run `node --import tsx src/index.ts` (one process, clean shutdown) with `init: true` in compose.
- Every service Dockerfile has the same first steps (copy repo, `npm ci`) so Docker builds that layer once for all services.
- Postgres is exposed on host port **5433** (5432 is taken by a local Postgres on the dev machine); Redis on 6379.
- The init script only runs on an empty volume. To recreate the databases: `docker compose down -v`.
- `mock-providers` has no database, so it has no `db/` folder and does not wait for Postgres/Redis.
- traceId lives in an AsyncLocalStorage context (`packages/shared/src/context.ts`); the logger adds it to every line automatically (`"system"` outside a request/event).
- Shared tables `outbox` and `processed_events` are defined in `packages/shared/src/tables.ts`; each service re-exports them from its own Drizzle schema so drizzle-kit creates them in that service's database.
- Event handlers run inside the same DB transaction that records the eventId in `processed_events`, so "handled" and "marked as handled" commit together. A failed handler is not ACKed and is retried via XAUTOCLAIM after 30s idle.
