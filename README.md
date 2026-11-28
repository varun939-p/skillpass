# SkillPass

Certificate issuance and verification platform, built in a 3-hour hackathon. Training centres upload
candidates, district and state officers approve batches, certificates are issued, holders are told by
WhatsApp (SMS fallback), and anyone, including partner portals in bulk, can verify a certificate.

- Setup and a copy-paste demo: [SETUP.md](SETUP.md)
- Production plan for the stated load: [DEPLOYMENT.md](DEPLOYMENT.md)
- API reference: [docs/openapi.yaml](docs/openapi.yaml) · Event catalogue: [docs/events.md](docs/events.md)
- What every file does: [docs/EXPLAIN.md](docs/EXPLAIN.md)

## 1. Requirements (the brief, made precise) and my decisions

| Area | Requirement as built | Decision where the brief was unclear |
|---|---|---|
| Rules | Each course has qualifying rules (min attendance %, min marks, practical required). | Rules are **versioned and never edited**: a change inserts version n+1. A batch **freezes the current version at submit**, so a later change never alters a submitted batch. |
| Upload | A centre uploads candidates as CSV. | **All-or-nothing**: every row is validated first; any error → 400 with `{row, field, message}` for every problem and nothing saved. `row` = line number in the file (header = line 1). Empty numbers are errors, never 0. |
| Approval | Batches need district then state approval. | **2 different district officers** (configurable `REQUIRED_DISTRICT_APPROVALS`) of the batch's own district, then **1 state** approval. Return (back to centre) and reject (final) need a reason. After a return, the batch gets a new **round** and needs fresh approvals. The state may qualify a failing candidate by hand, with a reason. |
| Issuance | One certificate per qualifying candidate. | Certificate numbers are `SP-` + 10 random base32 characters (unguessable). **Phone number = person identity** (no national ID in the data): a person can never hold two *valid* certificates for the same course. |
| Corrections | A holder can ask for a name correction. | The holder **proves ownership with the HMAC token** that is in their personal link (`token = HMAC(certNo)`). An approved correction makes the old certificate `replaced` and issues a new valid one. |
| Notification | Holders are told by WhatsApp, SMS as fallback. | **"Exactly one message"** = the phone gets the certificate message once, even with provider failures, timeouts, retries, duplicate events and worker crashes. **Known trade-off:** if WhatsApp delivers but its receipt is lost, after 60s we send an SMS too (2 messages), so nobody is left without their certificate. |
| Verification | Public lookup + partner bulk API + partner webhooks. | Verification keeps its **own copy** of certificate data and must answer even when every other service is down. Partners are notified (signed webhook) only for certificates they checked. |

## 2. What I built first, and why

Depth over breadth, following the evaluation order: the **core path issuance → delivery → verification and its
failure cases** first, each step tested against a real Postgres before the next one started:

1. Skeleton + shared event bus (outbox, idempotent consumer, traceId logging).
2. Workflow: versioned rules, all-or-nothing CSV, concurrency-safe approvals.
3. Certificate (crash-safe, idempotent issuance, corrections) and verification (read model, cache, partners, rebuild).
4. Notification with unreliable fake providers, plus a verification circuit breaker.
5. Docs, then a deliberately small frontend.

Not built: see section 9.

## 3. Architecture

```mermaid
flowchart LR
  subgraph clients[Clients]
    UI[frontend :5173]
    P[partner portals]
  end
  subgraph services[Services - Node 20, Express, TypeScript]
    W[workflow :4001]
    C[certificate :4002]
    N[notification :4003]
    V[verification :4004]
    M[mock-providers :4005<br/>fake WhatsApp, SMS, partner]
  end
  subgraph pg[Postgres 16 - one database per service]
    WDB[(workflow)]
    CDB[(certificate)]
    NDB[(notification)]
    VDB[(verification)]
  end
  R{{Redis Streams<br/>skillpass:events}}
  RC[(Redis cache +<br/>rate-limit counters)]

  UI --> W & C & V
  P -- POST /partner/verify --> V
  W --- WDB
  C --- CDB
  N --- NDB
  V --- VDB
  V --- RC
  W -- batch.* rule.changed via outbox --> R
  R -- batch.approved --> C
  C -- certificate.* via outbox --> R
  R -- certificate.issued --> N
  R -- certificate.issued/revoked/replaced --> V
  N -- send + idempotencyKey --> M
  M -- delivery receipt --> N
  V -- HMAC-signed webhook --> M
```

## 4. Service boundaries

| Service | Owns (its own database) | Why this boundary |
|---|---|---|
| workflow | users (demo), courses, rule_versions, batches, candidates, approvals, outbox | Everything a human decides before a certificate exists. Strong consistency needs (row locks on batches) stay in one database. |
| certificate | certificates, corrections, outbox, processed_events | The legal record of issued certificates. It must never create duplicates, so it owns the uniqueness rules. |
| notification | messages, message_attempts, processed_events | Slow, unreliable outside providers. Isolated so a WhatsApp outage never slows issuance or verification. |
| verification | verifications (read model, no phone), event_log, partners, partner_checks, webhook_deliveries, processed_events | The public, high-traffic side. It only reads its own copy, so it keeps answering when every other service is down. |
| mock-providers | nothing (in memory) | Stands in for WhatsApp, SMS and a partner system, with configurable failures. |

## 5. Events

All events travel on one Redis Stream, `skillpass:events`, with one consumer group per service.
Full payloads: [docs/events.md](docs/events.md).

| Event | Producer | Consumers |
|---|---|---|
| `rule.changed`, `batch.submitted`, `batch.returned`, `batch.rejected` | workflow | none yet (audit trail) |
| `batch.approved` (with the qualified candidates) | workflow | certificate |
| `certificate.issued` | certificate | notification, verification |
| `certificate.revoked`, `certificate.replaced` | certificate | verification |

## 6. Key technical decisions

- **Redis Streams as the broker.** Consumer groups, acknowledgements (XACK), pending lists and reclaiming
  (XAUTOCLAIM) give at-least-once delivery with one small piece of infrastructure we already need for caching.
  At our volume (tens of events per second at peak) it is enough. Trade-offs vs RabbitMQ/Kafka: no built-in
  dead-letter queue or per-message retry delays (we retry by reclaiming after 30s idle), retention is bounded
  by Redis memory, durability relies on AOF (`appendonly yes`). Kafka would give long retention and replay;
  RabbitMQ richer routing and DLQs. Both cost more to run.
- **Transactional outbox** (`packages/shared/src/outbox.ts`). An event row is written in the same transaction as
  the change; a relay publishes it (`FOR UPDATE SKIP LOCKED`). A change is never saved without its event, and
  Redis being down only delays events. Rows are kept after publishing as a permanent record.
- **Idempotent consumers** (`packages/shared/src/consumer.ts`). The eventId goes into `processed_events` in the
  same transaction as the handler's writes; XACK only after commit. On top, every handler is idempotent on its
  own: `ON CONFLICT DO NOTHING` on certificates (batch, candidate, edition) and on messages (certNo).
- **SELECT … FOR UPDATE for approvals.** Every decision locks the batch row first, then checks status, inserts
  the approval and moves the status. Two officers clicking at once are serialized: the batch moves forward once.
- **FOR UPDATE SKIP LOCKED workers.** Outbox relay, webhook worker and delivery worker can run as several
  instances without handling the same row twice.
- **Verification read model + event_log rebuild.** Built only from `certificate.*` events. `cancelled` and
  `replaced` are final, so events can arrive in any order. Every event is stored (minus phone and personal
  link); `npm run rebuild` replays it and gives identical answers.
- **Cache delete after commit.** The cached `/verify` answer is deleted only after the transaction commits,
  so nobody can re-cache the old "valid" answer in between.
- **Circuit breaker on the cache.** After a Redis error, Redis is skipped for 30s. Deletes are always tried,
  and after Redis recovers all cached answers are cleared once (a delete may have been missed).
- **HMAC-signed partner webhooks.** `X-SkillPass-Signature = HMAC-SHA256(secret, timestamp + "." + body)`,
  retried with backoff for up to 24h, one delivery row per partner per event.
- **Per-key rate limit.** Certificate *numbers* per minute per partner, counted in Redis (fixed window);
  429 + `Retry-After`. Fails open if Redis is down (logged).
- **Idempotency keys to providers** (`certNo:whatsapp`, `certNo:sms`). A retry after a timeout returns the
  original message instead of sending a second one.
- **"Timeout = maybe sent".** A channel is never abandoned right after a timeout; the worker asks again with
  the same key first. Only clear refusals count toward the 3 WhatsApp / 5 SMS limits.

## 7. Coverage

Test files: `services/workflow/test/workflow.test.ts` (10 tests), `services/certificate/test/certificate.test.ts` (6),
`services/verification/test/verification.test.ts` (12), `services/notification/test/notification.test.ts` (10).
All run against the real Postgres in Docker.

### The "moments that must work"

"Partly" means the behaviour exists but part of it was only checked by hand in Docker, not by an automated test.

| # | Moment | Status | Proof |
|---|---|---|---|
| 1 | CSV with bad rows → exact error list, nothing saved | Built | workflow.test.ts "Moment 1" (2 tests) |
| 2 | Rule changed to v2: submitted batch keeps v1, new batch uses v2 | Built | workflow.test.ts "Moment 2" |
| 3 | Two officers approve at the same moment → moves forward once | Built | workflow.test.ts "Moment 3" (also run with the lock removed: the test fails) |
| 4 | WhatsApp failing 50% + timeouts → exactly one message per certificate | Built | notification.test.ts "Moment 4" (75 certificates) |
| 5 | Crash after 30 of 75 certificates → redelivery gives exactly 75 | Built | certificate.test.ts "Moment 5" |
| 6 | Approvals service down for ten minutes: verification (page and API) keeps answering correctly; nothing approved just before the outage is lost | **Partly** | Verification reads only its own database: with workflow, certificate, notification and mock-providers stopped, `/verify` and `/partner/verify` answered correctly. That was **checked by hand in Docker, for under a minute, not ten**. Not losing approvals: `batch.approved` is written to the outbox in the approval's own transaction (workflow.test.ts "Moment 3" asserts exactly one); redelivery after a crash is covered by certificate.test.ts "Moment 5"; events waiting in Redis for a stopped consumer was checked by hand in Docker (notification stopped, batch approved, restarted, all delivered). |
| 7 | State cancels a fake certificate: an employer checking a minute later is told it is no longer valid; every partner portal that checked it is notified, even if offline for an hour | **Partly** | Cancel emits `certificate.revoked`: certificate.test.ts "a state user can cancel…". Verify says cancelled, and the cached "valid" answer is dropped after commit: verification.test.ts "issued then revoked…" and "answers are cached for 60s…". Partner offline for an hour gets the signed webhook exactly once: verification.test.ts "partner webhooks" (clock moved forward, one partner). The chain across services (cancel → Redis → verification → webhook) was **checked by hand in Docker**: cancelled after 0.66s, webhook received by the partner that checked it. |
| 8 | Name correction → old `replaced` pointing to new, both events | Built | certificate.test.ts "Moment 8" |
| 9 | Officer on leave: hand-over and deadline escalation | **Not built** | — |
| 10 | A portal sends 1,000 numbers in one request and gets an answer for each; a portal over its limit is slowed down and cannot slow the system for anyone else | **Partly** | 1,000 numbers → 1,000 answers in order, with not_found included, from one SQL query: verification.test.ts "1000 numbers in one request…". Over the limit → 429 with `Retry-After`, and a refused request does not use up the quota: verification.test.ts "bad key → 401, … over the per-minute limit → 429". Each key has its own counter, and refusal happens before the database query (`routes/partner.ts`). **Not proven: no load test shows other portals are unaffected.** The limit also fails open while Redis is down. |
| 11 | Wipe the read model, rebuild from event_log → identical answers | Built | verification.test.ts "Moment 11" |

Other behaviours built and tested: verification answers while Redis is down (verification.test.ts);
partner bulk check of 1000 numbers, 401/400/429 (verification.test.ts); signed webhook delivered once after the
partner was offline for an hour (verification.test.ts); WhatsApp offline → all SMS, stuck messages visible
(notification.test.ts); verification keeps answering with workflow, certificate, notification and
mock-providers stopped (checked by hand in Docker, no automated test).
Not built: quality team review; live updates without refresh.

### "Must never happen"

| Rule | Status | Proof |
|---|---|---|
| Two valid certificates for the same course + phone | Built (database partial unique index) | certificate.test.ts "never two valid certificates…" |
| A second certificate for the same candidate in a batch (redelivery, crash) | Built | certificate.test.ts "Moment 5" |
| A batch moving forward twice / two `batch.approved` events | Built | workflow.test.ts "Moment 3" |
| The same officer approving twice; an officer acting outside their district | Built | workflow.test.ts (409, 403) |
| Part of a bad CSV being saved | Built | workflow.test.ts "Moment 1" |
| A rule change altering a submitted batch | Built | workflow.test.ts "Moment 2" |
| A cancelled or replaced certificate verifying as valid (events out of order) | Built | verification.test.ts "read model…" |
| More than one message on a phone per certificate | Built, **one documented exception** (lost WhatsApp receipt → SMS too) | notification.test.ts (Moment 4, crashes, timeout-but-accepted) |
| A partner getting the same webhook twice | Built | verification.test.ts "partner webhooks" |
| Verification storing phone numbers | Built | verification.test.ts (event_log without phone) |

## 8. How AI was used

- **Claude (chat)** for planning the steps and writing the prompts; **Claude Code** for writing the code.
- **How the output was checked:** automated tests against real Postgres/Redis; **deliberately breaking the code to confirm the tests fail**
  (removed the batch row lock, made "issued" overwrite status, gave every attempt a new idempotency key,
  removed the timeout rule); end-to-end runs over HTTP in Docker (including stopping services and Redis);
  reviewing every change and type-checking with unused-code checks.
- **Mistakes in the plan that were caught:**
  - `UNIQUE(batchId, officerId, level)` would block re-approval after a return → added a **round** column.
  - `UNIQUE(batchId, candidateId)` would block the corrected certificate → added an **edition** column.
  - Counting a timed-out WhatsApp try as a failure could send a second message by SMS → **"timeout = maybe sent"**.
  - Deleting the cache key inside the transaction could re-cache a stale "valid" → **delete after commit**.
  - Also found during the build: a delivery receipt can arrive before the "accepted" result is saved (fixed: 404 +
    provider retry); Drizzle expands arrays in `sql` templates (fixed with `sql.param`); the trace middleware ran
    after the JSON parser (bad-JSON errors had no traceId).

## 9. Known bugs, limitations and next steps

- **Not built:** officer leave hand-over and deadline escalation (moment 9); quality team review; live updates
  without refresh (the frontend must be refreshed).
- **Certificate is an HTML page with a QR code, not a PDF.** No file storage.
- **Demo login** (`POST /auth/demo-login` with a user id, no password) instead of real authentication.
- **A lost WhatsApp receipt can cause 2 messages** (WhatsApp + SMS), by design, see section 1.
- **Unexplained slow request:** with Redis down, one `/verify` took 0.91s out of 160 (it happened while the
  circuit breaker was open, so not a Redis call). Cause not found.
- **Services run TypeScript with `tsx` in the containers** (no compile step); the frontend runs the Vite dev server.
- No dead-letter queue: an event whose handler always fails is retried forever (every ~30s).
- The partner rate limit fails open while Redis is down.
- One Postgres container holds all four databases (separate databases, shared server).
- Mock providers keep their state in memory (lost on restart).
- No metrics or alerting are built (planned in DEPLOYMENT.md).
