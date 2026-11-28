# What every folder and file does

One line per item, in plain words. Update this file whenever you add, move or delete something.

## Root

- `README.md` — requirements and decisions, architecture, technical choices, coverage of the required moments, AI usage, known limitations.
- `SETUP.md` — how to run it, demo users and keys, tests, a copy-paste curl demo, failure experiments.
- `DEPLOYMENT.md` — the plan for production load (hosting, scaling, failure handling, monitoring, cost estimate).
- `CLAUDE.md` — the full project plan, coding rules and decisions; read this first.
- `package.json` — makes the repo an npm workspace (shared package + 5 services) and holds the dev tools (TypeScript, tsx, drizzle-kit, vitest, type definitions).
- `package-lock.json` — exact versions of every installed package, so Docker installs the same ones.
- `tsconfig.base.json` — TypeScript settings every workspace inherits (strict, ESM, type-check only).
- `docker-compose.yml` — starts Postgres, Redis and the 5 services with one command: `docker compose up --build`.
- `.env.example` — the settings services read (port, database URL, Redis URL, log level, JWT secret, approvals needed), for running a service outside Docker.
- `.gitignore` — keeps `node_modules`, `.env` and build output out of git.
- `.dockerignore` — keeps host `node_modules`, `.env` and git history out of Docker images.
- `.gitattributes` — keeps LF line endings on every machine, since the files run inside Linux containers.

## docker/

- `docker/postgres/init.sql` — creates the 4 service databases the first time Postgres starts (reset with `docker compose down -v`).

## docs/

- `docs/EXPLAIN.md` — this file.
- `docs/events.md` — the event catalogue: every event, who sends it, who listens, and what is inside.
- `docs/openapi.yaml` — OpenAPI 3.1 description of every HTTP endpoint and both webhooks, with examples.

## packages/shared/ — code every service imports as `@skillpass/shared`

- `package.json` — declares the shared package and its libraries (drizzle-orm, ioredis, pino, zod).
- `tsconfig.json` — type-check settings for the shared package.
- `src/index.ts` — re-exports everything below, so services import from one place.
- `src/context.ts` — remembers the current traceId while a request or event is being handled (AsyncLocalStorage).
- `src/logger.ts` — creates the pino JSON logger; every line gets the service name and the current traceId.
- `src/events.ts` — the event contract: envelope shape, every event type and its data, and `createEvent()`.
- `src/tables.ts` — the `outbox` and `processed_events` tables every event-using service has in its own database.
- `src/db.ts` — the `Db`/`Tx` types, so the helpers work with any service's Drizzle database or transaction.
- `src/outbox.ts` — `addToOutbox()` saves an event in the business transaction; the relay publishes saved events to Redis (rows are kept).
- `src/consumer.ts` — `processEvent()` handles one event exactly once (processed_events + handler in one transaction, optional after-commit step); `startConsumer()` reads the stream with a consumer group, ACKs only after success, reclaims stuck messages.
- `src/http.ts` — Express middleware: CORS for the browser frontend, traceId per request + access log, 404 for unknown routes, one JSON error handler.
- `src/auth.ts` — demo-login JWTs: `createAuth(secret)` gives `signToken`/`requireRole`; every service uses the same secret, so one token works everywhere.
- `src/webhook.ts` — signs partner webhooks (HMAC-SHA256 of timestamp + "." + body) and checks such a signature.
- `src/testing.ts` — test-only (`@skillpass/shared/testing`): drops and re-creates a test database.

## services/ — one folder per service, all with the same basic layout

Each service folder contains:

- `package.json` — the service's name, scripts (`dev`, `start`, `typecheck`, and `test`/`db:generate` where used) and libraries.
- `tsconfig.json` — type-check settings for the service.
- `Dockerfile` — builds the service image on node:20-alpine and runs `src/index.ts` with tsx.
- `src/index.ts` — starts the service.
- `src/logger.ts` — the service's logger (shared logger with the service name filled in).
- `src/routes/` — HTTP endpoints. `src/services/` — business logic. `src/db/` — Drizzle schema and migrations.

The services:

- `services/workflow/` (port 4001, DB `workflow`) — courses, versioned rules, batches, candidates, approvals. **Built in Step 2**, see below.
- `services/certificate/` (port 4002, DB `certificate`) — issues exactly one certificate per qualified candidate from `batch.approved`; cancel; name corrections. **Built in Step 3**, see below.
- `services/notification/` (port 4003, DB `notification`) — tells each certificate holder by WhatsApp, with retries and SMS fallback, and records every attempt. **Built in Step 4**, see below.
- `services/verification/` (port 4004, DB `verification`) — its own copy of certificates for public and partner verification, signed partner webhooks, rebuild. **Built in Step 3**, see below.
- `services/mock-providers/` (port 4005, no DB) — fakes outside systems: unreliable WhatsApp and SMS providers with late delivery receipts, and a partner webhook receiver. Has no `src/db/`.

## services/workflow/ in detail

- `drizzle.config.ts` — tells drizzle-kit where the schema is and where to write migrations (`npm run db:generate -w services/workflow`).
- `vitest.config.ts` — test settings: real docker Postgres, separate `workflow_test` database, test-only env values.
- `src/index.ts` — startup: run migrations, seed demo data, start the outbox relay, listen on port 4001.
- `src/app.ts` — builds the Express app (middleware + routes) without starting it, so tests can start it too.
- `src/config.ts` — reads and checks env vars with zod (port, DB, Redis, JWT secret, approvals needed); stops at startup if one is wrong.
- `src/auth.ts` — the shared JWT helpers bound to workflow's secret, plus the rule "centre → own centre, district officer → own district, state → all".
- `src/db/schema.ts` — the tables: users, courses, rule_versions, batches, candidates, approvals (+ the shared outbox).
- `src/db/client.ts` — the Postgres connection pool and the Drizzle `db` object everything uses.
- `src/db/migrate.ts` — applies new SQL migrations at startup.
- `src/db/migrations/` — SQL generated by drizzle-kit from schema.ts (`0000_init.sql`) plus drizzle-kit's bookkeeping in `meta/`. Never edit one after it has run.
- `src/db/seed.ts` — inserts the demo users, 2 courses and rule v1; safe to run twice; prints the demo user ids.
- `src/routes/auth.ts` — `POST /auth/demo-login`: pick a demo user, get a JWT.
- `src/routes/courses.ts` — `GET /courses`, `GET /courses/:id/rules`, `PUT /courses/:id/rules` (state; saves a new version).
- `src/routes/batches.ts` — create batch, upload CSV, submit, read batch, officer queue, decisions, candidate override.
- `src/services/csv.ts` — parses the candidates CSV and validates every row with zod; returns all rows or all errors `{row, field, message}`.
- `src/services/rules.ts` — add/list rule versions, find the current one, judge a candidate ("attendance 62% < 75%").
- `src/services/batches.ts` — `lockBatch()` (SELECT … FOR UPDATE), create, replace candidates, submit, batch details, queue.
- `src/services/decisions.ts` — approve/reject/return in one locked transaction, the 2-officer rule, the state override.
- `test/test-db.ts` — the address of the test database.
- `test/global-setup.ts` — drops and re-creates the test database before each test run.
- `test/workflow.test.ts` — the tests: bad CSV saves nothing, versioned rules, concurrent approvals, access rules, return, override.

## services/certificate/ in detail

- `drizzle.config.ts` — tells drizzle-kit where the schema is and where to write migrations.
- `vitest.config.ts` — test settings: real docker Postgres, separate `certificate_test` database.
- `src/index.ts` — startup: run migrations, start the outbox relay and the `batch.approved` consumer, listen on port 4002.
- `src/app.ts` — builds the Express app (middleware + routes) without starting it.
- `src/config.ts` — reads and checks env vars (DB, Redis, JWT secret, link secret, public URLs).
- `src/auth.ts` — the shared JWT check bound to our JWT_SECRET (the same secret as workflow).
- `src/db/schema.ts` — tables: certificates (with the "one valid per course + phone" index) and corrections, plus the shared outbox and processed_events.
- `src/db/client.ts` — the Postgres pool and the Drizzle `db` object. `src/db/migrate.ts` — applies migrations at startup.
- `src/db/migrations/` — SQL generated by drizzle-kit. Never edit one after it has run.
- `src/routes/certificates.ts` — `GET /certificates` and cancel (state), and the holder's download page (needs the link token).
- `src/routes/corrections.ts` — request a name correction (holder, with token), list and decide them (state).
- `src/services/issuance.ts` — the `batch.approved` handler: one small transaction per candidate, so a crash can be resumed safely.
- `src/services/certificates.ts` — read, list and cancel certificates; builds the `certificate.issued` payload.
- `src/services/corrections.ts` — request, list and decide corrections; approving swaps old → replaced and a new valid copy in one transaction.
- `src/services/cert-no.ts` — makes unguessable certificate numbers: "SP-" + 10 random base32 characters.
- `src/services/links.ts` — the holder's token (HMAC of the certNo), the download link, and the verify link.
- `src/services/render.ts` — the printable HTML certificate with a QR code; escapes every name.
- `test/test-db.ts`, `test/global-setup.ts` — the test database's address, re-created before each run.
- `test/certificate.test.ts` — crash after 30 of 75 then redelivery, the "one valid per person" rule, corrections, download tokens, cancel.

**Assumption: the phone number identifies a person.** We have no national ID, so two candidates with the same phone are treated as the same person. That is why the database refuses a second *valid* certificate for the same course and phone. If that happens during issuance, that one candidate is skipped (with a warning in the logs) and the rest of the batch is still issued.

## services/verification/ in detail

- `drizzle.config.ts` — tells drizzle-kit where the schema is and where to write migrations.
- `vitest.config.ts` — test settings: real docker Postgres (`verification_test`) and Redis (database 14).
- `src/index.ts` — startup: migrate, seed partners, accept HTTP first, then start the event consumer and the webhook worker.
- `src/app.ts` — builds the Express app; the Redis client is passed in (tests pass a dead one to prove the fallback).
- `src/config.ts` — reads and checks env vars. It has no address of any other SkillPass service, on purpose.
- `src/db/schema.ts` — tables: verifications (the read model, no phone), event_log, partners, partner_checks, webhook_deliveries, plus the shared processed_events.
- `src/db/client.ts` — the Postgres pool and the Drizzle `db` object: the service's only hard dependency.
- `src/db/migrate.ts` — applies migrations at startup. `src/db/migrations/` — SQL generated by drizzle-kit.
- `src/db/seed.ts` — creates/refreshes the 2 demo partners from env settings and prints their API keys.
- `src/routes/verify.ts` — `GET /verify/:certNo`: public, no login, always an answer.
- `src/routes/partner.ts` — `POST /partner/verify`: API key, up to 1000 numbers, rate limit, 401/400/429.
- `src/services/read-model.ts` — `applyEvent()` turns certificate events into the read model (cancelled/replaced are final); the consumer handlers also log the event, queue partner webhooks, and clear the cache after commit.
- `src/services/lookup.ts` — answers one number (cache, then Postgres) or many (one SQL query); not_found included.
- `src/services/cache.ts` — the Redis cache (60s). Every function swallows Redis errors, so Redis being down never fails a request. A circuit breaker skips Redis for 30s after an error; deletes are always tried, and after Redis recovers all cached answers are cleared once.
- `src/services/partners.ts` — API-key hashing (sha256) and recording who checked which number.
- `src/services/rate-limit.ts` — per-partner limit: certificate numbers per minute, counted in Redis.
- `src/services/webhooks.ts` — the worker that sends signed webhooks, one locked row at a time, retrying with backoff for 24h.
- `src/services/rebuild.ts` — wipe the read model and the cache, replay event_log through `applyEvent()`.
- `src/scripts/rebuild.ts` — the `npm run rebuild` command (inside docker: `docker compose exec verification npm run rebuild`).
- `test/test-db.ts`, `test/global-setup.ts` — the test database/Redis addresses; the database is re-created before each run.
- `test/verification.test.ts` — out-of-order events, cache + Redis down, 1000-number bulk check, 401/400/429, signed webhooks with a partner offline for an hour, rebuild.

## services/mock-providers/ in detail

- `src/index.ts` — starts the fake providers with settings from env.
- `src/app.ts` — builds the app from a settings object (the notification tests start their own copy); the partner webhook router is mounted before the JSON parser (it needs the raw body).
- `src/settings.ts` — the knobs: fail rates, timeout rate, delays, receipt delays, offline switches, secrets.
- `src/config.ts` — reads those knobs from env (WHATSAPP_FAIL_RATE, SMS_FAIL_RATE, TIMEOUT_RATE, ...) and the shared secrets.
- `src/routes/messaging.ts` — `POST /whatsapp/send`, `POST /sms/send` (may fail, be slow, or accept but answer too late), `POST /admin/whatsapp|sms/offline`, `GET /admin/sent` (what reached phones).
- `src/services/fake-messaging.ts` — the fake providers' memory: idempotency keys (a repeated key returns the ORIGINAL message and its status), and the late delivery receipt sent to notification 1-10s later (retried until notification answers 2xx).
- `src/routes/partner-webhook.ts` — the fake partner: checks the signature, logs and keeps received webhooks (`GET /partner-webhook/received`), can be switched offline (`PUT /partner-webhook/online {"online": false}`).

## services/notification/ in detail

- `drizzle.config.ts` — tells drizzle-kit where the schema is and where to write migrations.
- `vitest.config.ts` — test settings: real docker Postgres (`notification_test`), shortened timings (300ms provider timeout, 20ms backoff).
- `src/index.ts` — startup: migrate, accept HTTP (receipts), start the `certificate.issued` consumer and the delivery worker.
- `src/app.ts` — builds the Express app without starting it.
- `src/config.ts` — env vars: DB, Redis, JWT secret, providers URL, receipt secret, timeouts, backoff, worker concurrency.
- `src/auth.ts` — the shared JWT check bound to our JWT_SECRET (the state office's token).
- `src/db/schema.ts` — tables: messages (one job per certificate) and message_attempts (every try and receipt), plus processed_events.
- `src/db/client.ts`, `src/db/migrate.ts`, `src/db/migrations/` — database pool, migrations at startup, generated SQL.
- `src/services/messages.ts` — the `certificate.issued` handler (only QUEUES a job, never calls a provider) and the tracing queries.
- `src/services/delivery.ts` — the delivery worker: picks due messages (FOR UPDATE SKIP LOCKED), WhatsApp then SMS, backoff, "a timeout means maybe sent", gives up on missing receipts.
- `src/services/providers.ts` — calls a provider with a 3s timeout; returns accepted / failed / timeout as data, never throws.
- `src/services/message-status.ts` — the status changes shared by worker and receipts: record attempt, switch to SMS, mark failed, apply a delivery result.
- `src/services/receipts.ts` — matches a delivery receipt to its message; unknown-yet receipts get 404 so the provider retries.
- `src/routes/webhooks.ts` — `POST /webhooks/delivery` (provider receipts, shared-secret header).
- `src/routes/messages.ts` — `GET /messages?certNo=` (full history) and `GET /messages/stuck` (state office).
- `test/test-db.ts`, `test/global-setup.ts` — the test database's address, re-created before each run.
- `test/notification.test.ts` — 75 messages with 50% WhatsApp failures + timeouts, WhatsApp offline, duplicates, timeout-but-accepted, crashes, receipts, stuck messages.

## frontend/ — Vite + React (port 5173)

- `package.json` — React, Vite and the scripts (`dev`, `build`, `typecheck`). Part of the npm workspace.
- `Dockerfile` — runs the Vite dev server in a container (simple for a demo; production would serve built files).
- `index.html` — the one HTML page, with the small stylesheet.
- `vite.config.ts` — React support; unknown paths serve index.html, so `/verify/SP-…` (the QR code link) opens directly.
- `tsconfig.json` — browser type-check settings (DOM, JSX).
- `src/main.tsx` — starts React and picks the page from the URL (no router library for two pages).
- `src/api.ts` — the service addresses (localhost ports) and a fetch helper that sends the token and shows errors.
- `src/VerifyPage.tsx` — public page: enter a number, see valid / cancelled / replaced (link to the new one) / not found.
- `src/DemoConsole.tsx` — pick a demo user; centre: create batch + CSV + submit; officers/state: queue with Approve / Return; state: certificates with Cancel.

The certificate's QR code now points to the frontend's verify page (`PUBLIC_VERIFY_URL=http://localhost:5173`).

## How a message reaches the phone

1. **A certificate is issued.** The notification service reads `certificate.issued` from Redis and only writes a *job* row: one per certificate (the certificate number is unique), so a repeated event changes nothing. It never calls WhatsApp here, so a slow provider can never hold up other events.
2. **The delivery worker sends it.** A background loop picks jobs that are due. Each job is locked while it is handled, so several workers never send the same one. It calls WhatsApp and waits at most 3 seconds.
3. **Every send has an idempotency key** (`certNo:whatsapp`). If WhatsApp was slow and we gave up, we simply ask again with the same key: WhatsApp answers with the message it already has, instead of sending a second one.
4. **Retries, then SMS.** If WhatsApp refuses, we wait (1s, 2s, 4s, ...) and try again. After 3 clear refusals we switch to SMS (`certNo:sms`). A timeout is a "maybe", so we never switch right after one: we ask once more first. After 5 SMS refusals the message is marked failed and shows up for the state office at `GET /messages/stuck`.
5. **"Accepted" is not "delivered".** WhatsApp sends a delivery receipt a few seconds later to `POST /webhooks/delivery`. "Delivered" finishes the job. "Undelivered" on WhatsApp means: try SMS. No receipt within 60 seconds counts as a failure and also falls back to SMS. In that last case the phone may get the message twice, if the WhatsApp receipt was only lost or late. That is the price of not leaving anyone without their certificate.
6. **Everything is written down.** Every try and every receipt is a row in `message_attempts`, and every log line carries the traceId of the approval that created the certificate. `GET /messages?certNo=…` shows the whole story of one message.
7. **If the notification service is down,** the events simply wait in Redis. When it starts again, it picks them up and sends the messages.

## How a certificate flows

1. **Approved batch → certificates.** When the state approves a batch, the workflow service puts a `batch.approved` event (with the list of qualified candidates) on the Redis stream. The certificate service picks it up and makes one certificate per candidate. Each candidate gets its own small database step. If the service crashes halfway, the event comes back, the certificates already made are skipped, and the rest are made. Every new certificate gets an unguessable number like `SP-7KQ2M6XA4B` and a `certificate.issued` event.
2. **Certificates → verification.** The verification service keeps its *own* copy of every certificate (no phone numbers), built only from `certificate.*` events. That is why it keeps answering even when every other service is stopped.
3. **Anyone verifies.** `GET /verify/SP-…` answers valid / cancelled / replaced / not_found. Answers are cached in Redis for 60 seconds; if Redis is down, the answer comes straight from Postgres.
4. **Partners verify in bulk.** A partner sends up to 1000 numbers with its API key. We remember which numbers each partner checked.
5. **A certificate is cancelled or corrected.** A state user cancels it (`certificate.revoked`), or approves a name correction (`certificate.replaced` + a new `certificate.issued`). Verification marks the old one cancelled/replaced *for good*: a late or repeated "issued" event can never make it valid again. The cached answer is dropped right after the change is saved.
6. **Partners are told.** Every partner that had checked that number gets a webhook, signed with its own secret, so it can prove the message really came from us. If the partner is offline, we keep retrying (waiting longer each time) for up to 24 hours.
7. **Rebuild.** Every event verification ever received is kept in `event_log`. `npm run rebuild` throws the read model away and replays the log, giving exactly the same answers.

## How the workflow service works

1. **Log in.** Each demo user calls `POST /auth/demo-login` and gets a token. The token says who they are, their role, and their district or centre.
2. **Upload.** The centre creates a draft batch for a course, then uploads the candidates as a CSV. Every row is checked first. If even one row is wrong, the centre gets the full list of mistakes (line, column, message) and nothing is saved. If all rows are fine, the old candidate list is replaced by the new one in a single step.
3. **Submit.** The centre submits. Every candidate is checked against the course's current rule version (for example "75% attendance and 40 marks"). Each candidate is marked qualified or not, with a reason like "attendance 62% < 75%". The rule version is frozen on the batch, so a later rule change never changes an already-submitted batch.
4. **Two district approvals.** The batch appears in the queue of the officers of its district. Two *different* officers must approve before it moves on. Officers from another district get "403 Forbidden". Any officer can instead *return* the batch (the centre fixes it and resubmits, and approvals start again) or *reject* it (final). Both need a reason.
5. **State approval.** The state user sees district-approved batches in their queue. They may still qualify a failing candidate by hand, with a reason. Their approval makes the batch `approved`.
6. **`batch.approved` event.** In the same database transaction as the approval, an event with the list of qualified candidates is written to the outbox table. The relay then publishes it to Redis for the certificate service.

Why two officers clicking at the same moment is safe: every change first locks the batch row (`SELECT … FOR UPDATE`). The second click waits until the first is saved, then sees the updated batch. So the batch moves forward exactly once, and there is never a duplicate `batch.approved`.
