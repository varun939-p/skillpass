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

### Step 2 — workflow service (DONE)
- Data (Drizzle + real migration): users (seeded; role centre | district_officer | state), courses, rule_versions (UNIQUE(courseId, version), never updated: a change inserts n+1), batches (draft | submitted | district_approved | approved | rejected | returned; ruleVersionId frozen at submit), candidates (qualified + reason, override by/why), approvals (UNIQUE per batch/officer/level). Outbox rows are kept after publishing.
- Auth: `POST /auth/demo-login {userId}` → JWT (secret from env). Role middleware; district officers act only in their own district.
- Endpoints: `PUT/GET /courses/:id/rules`, `POST /batches`, `POST /batches/:id/candidates` (CSV text, every row validated with zod first; any error → 400 list of {row, field, message} and nothing saved; else replace candidates in one transaction), `POST /batches/:id/submit`, `GET /batches/:id`, `GET /queue`, `POST /batches/:id/decision` (2 different district officers via REQUIRED_DISTRICT_APPROVALS, then state; one transaction with SELECT … FOR UPDATE), `POST /batches/:id/candidates/:cid/override` (state).
- Events (outbox, same transaction): rule.changed, batch.submitted, batch.returned, batch.rejected, batch.approved (batchId, courseId, ruleVersionId, approvedBy, qualifying candidates).
- Seed on startup (idempotent): 2 courses with rule v1 (75%, 40 marks), centre-hyd-1, officer-hyd-1, officer-hyd-2, officer-wgl-1, state-1.
- Tests (vitest, real Postgres, `workflow_test` DB): bad CSV saves nothing; rule v2 vs frozen v1; concurrent approvals move forward once; same officer twice → 409; other district → 403.

### Step 3 — certificate service + verification service (DONE)
- Certificate (4002): certificates (certNo "SP-" + 10 random base32; UNIQUE per batch+candidate; partial UNIQUE (courseId, phone) WHERE valid; phone = person identity), corrections. Consumer of batch.approved: one small transaction per candidate, INSERT … ON CONFLICT DO NOTHING + certificate.issued only when really inserted. Cancel (state) → certificate.revoked. Corrections: holder asks with token = HMAC(certNo); state approves → old replaced + new valid + certificate.replaced {oldCertNo, newCertNo} + certificate.issued, one transaction. Download page with QR to the verify URL; wrong token → 403.
- Verification (4004): depends ONLY on its own Postgres (+ optional Redis cache). Read model `verifications` (no phone), `event_log` (raw events, same transaction), partners (sha256 API keys, seeded 2), partner_checks, webhook_deliveries. Consumer of certificate.issued/revoked/replaced (cancelled/replaced are final). `GET /verify/:certNo` (Redis 60s, Postgres fallback), `POST /partner/verify` (x-api-key, ≤1000, one query, per-key limit in Redis → 429 + Retry-After). Webhook worker: FOR UPDATE SKIP LOCKED, signed X-SkillPass-* headers, backoff up to 24h. `npm run rebuild` replays event_log. mock-providers: signed partner webhook receiver, switchable offline.

### Step 4 — notification service + realistic fake providers + verification circuit breaker (DONE)
- mock-providers: `POST /whatsapp/send`, `POST /sms/send` {to, text, idempotencyKey} with env fail/timeout rates and delays; same key → same providerMessageId, nothing re-sent; late receipt (1-10s) to notification `POST /webhooks/delivery` with a shared-secret header; `POST /admin/whatsapp|sms/offline`; `GET /admin/sent`.
- Notification (4003): messages (certNo UNIQUE, channel, status pending|sent|delivered|failed, attempts per channel, nextAttemptAt, providerMessageId, traceId) and message_attempts (full history). Consumer of certificate.issued only inserts a job. Delivery worker (FOR UPDATE SKIP LOCKED): WhatsApp with 3s timeout and key certNo:whatsapp, exponential backoff, after 3 WhatsApp failures → SMS (certNo:sms), after 5 SMS failures → failed ("stuck"). accepted → sent; receipt delivered → delivered; undelivered (WhatsApp) or no receipt in 60s → SMS. `GET /messages?certNo=`, `GET /messages/stuck` (state).
- Verification: Redis circuit breaker (skip Redis 30s after an error).

## Conventions decided in Step 4

- A provider timeout means "maybe sent": a channel is never given up right after a timeout; the worker asks again with the same key (at most 3 extra tries). Only clear refusals count toward the 3 (WhatsApp) / 5 (SMS) limit.
- A repeated idempotency key returns the ORIGINAL message with its current status (accepted/delivered/undelivered), so the worker can finish a message whose receipt it missed.
- A receipt whose providerMessageId is not saved yet gets 404 (the provider retries). Receipts for older sends we gave up on are recorded in message_attempts ("late receipt … ignored") and change nothing.
- "No receipt in 60s → fall back" can mean two messages on one phone if the WhatsApp receipt was only lost. Accepted trade-off (documented in EXPLAIN.md).
- SMS "undelivered" → failed (a resend under the same key would return the same undelivered message).
- message_attempts.created_at uses `clock_timestamp()` so attempts written in one transaction keep their order.
- mock-providers exports `createProvidersApp(settings)` (`@skillpass/mock-providers/app`); notification tests run the real fake providers in-process with per-test settings.
- Verification circuit breaker is per Redis client (WeakMap); deletes are always tried; after recovery all cached answers are cleared once (a delete may have been missed).
- Provider fail rates in compose use `${NAME:-default}` so a demo can override them: `WHATSAPP_FAIL_RATE=0.5 docker compose up -d`.

## Conventions decided in Step 3

- Event name is `certificate.revoked` (not cancelled); the certificate status is `cancelled`.
- Certificates have an `edition` (1 = from the batch, +1 per name correction); the unique key is (batchId, candidateId, edition), because a correction creates a new certificate for the same candidate and batch.
- When replacing, the old certificate is set to `replaced` BEFORE inserting the new valid one (the partial unique index allows only one valid row per course + phone).
- `certificate.issued` carries `downloadUrl` (with the holder's token) so the notification service never needs the link secret.
- The batch.approved handler deliberately ignores the consumer's `tx` and uses one transaction per candidate; the eventId is only marked processed after all candidates are done.
- `processEvent()` (shared) is the single place that applies "exactly once"; tests call it directly to deliver/redeliver events. Handlers may return an after-commit function (e.g. clear a cache only after the data is saved).
- `startConsumer()` never blocks startup: it creates the consumer group inside its retry loop.
- JWT checking lives in `packages/shared/src/auth.ts` (`createAuth(secret)`); every service uses the same JWT_SECRET (compose anchor `*jwt-secret`).
- Test DBs are re-created with `recreateDatabase()` from `@skillpass/shared/testing`.
- Verification: `applyEvent()` is the only writer of `verifications`; the rebuild replays event_log through it (it does NOT re-log events or re-queue webhooks). The rebuild runs in one transaction with `LOCK TABLE verifications IN EXCLUSIVE MODE` (readers see old rows until commit).
- Verification uses two Redis clients: a fail-fast cache client (`createCacheClient`: no offline queue, 500ms timeout) and a normal one for the stream. HTTP starts before the consumer, so /verify works while Redis is down. The rate limit fails OPEN when Redis is down (logged).
- `event_log` stores events without `phone` and `downloadUrl`. Partner checks are recorded only for well-formed, de-duplicated numbers.
- Drizzle expands JS arrays in `sql` templates into a list; to send ONE array parameter use `${sql.param(list)}::text[]`.
- `CERT_NO_PATTERN` lives in the shared events contract (verification must not import from the certificate service).
- Webhook signature: hex HMAC-SHA256(secret, timestamp + "." + body), helpers in `packages/shared/src/webhook.ts`; receivers must read the RAW body (mount before `express.json()`).
- Open observation: while Redis is down in Docker, a /verify request occasionally takes up to ~1s (Step 3: 2.3–3.5s in 2 of 6 trials; Step 4 with the circuit breaker: one 0.91s request in 160). Answers are always correct. The 0.91s one happened while the breaker was open (no Redis call at all), so the remaining stall is NOT Redis; suspects: Postgres connection setup or blocked log writes. Next step if it matters: per-phase timing inside `verifyOne`.

## Conventions decided in Step 2

- Batches and approvals have a `round` (+1 on every submit). The approvals unique key is (batchId, round, officerId, level), so after a return the same officers can approve again, and old approvals do not count.
- Status checks and writes always happen after `lockBatch()` (SELECT … FOR UPDATE) inside the transaction. Never check status outside the lock.
- Routes are thin (zod + role check); logic lives in `src/services/`. Throw `HttpError(status, msg)` for 4xx.
- CSV `row` in errors = line number in the file (header is line 1). Empty numeric cells are errors, never 0.
- `batch.approved` also carries `courseName` so the certificate service never needs to call the workflow service.
- Extra endpoint `GET /courses` (any logged-in user) to find course ids; `GET /batches/:id` also returns the course and approvals.
- Tests need the docker Postgres running (`docker compose up -d postgres`); `npm test -w services/workflow`.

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
