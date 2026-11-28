# SkillPass — deployment plan for production load

> This is a **plan**. What runs today is the Docker Compose setup in [SETUP.md](SETUP.md). Items marked
> *(planned)* do not exist in the code yet (for example PDF files: today the certificate is an HTML page).

## 1. The load, in numbers

| Given | Per second (rough) | What it means |
|---|---|---|
| 200k users, 20k daily active | < 10 API req/s on average | centres, officers, state office: light |
| Peak 800 batches/hour = 60k certificates/hour | ~17 certificates/s | 17 issuances + 17 PDFs + 17 messages per second, sustained for the peak hour |
| 2M verification lookups/day, in bursts | ~23/s average; plan for ~500/s bursts | public QR scans + 50 partner portals (a bulk call counts up to 1000 numbers) |

The heavy, bursty part is **verification** (reads); the sustained part is **issuance → PDF → message** at peak.

## 2. Architecture (example on AWS, region ap-south-1)

```mermaid
flowchart LR
  U[Users / QR scans] --> CF[CloudFront + WAF]
  PP[50 partner portals] --> CF
  CF --> ALB[Load balancer]
  ALB --> W[workflow x2]
  ALB --> C[certificate API x2]
  ALB --> V[verification x2..10<br/>autoscaled]
  ALB --> N[notification API x2]
  subgraph workers[Workers - scale on stream lag]
    CW[certificate consumers]
    PW[PDF renderers - planned]
    NW[delivery workers]
    VW[verification consumers + webhook worker]
  end
  RS{{Redis for streams<br/>Multi-AZ, AOF, noeviction}}
  RCache[(Redis for cache + rate limits<br/>allkeys-lru)]
  DB1[(RDS Postgres Multi-AZ<br/>workflow, certificate, notification)]
  DB2[(RDS Postgres Multi-AZ<br/>verification + read replica)]
  S3[(S3 private bucket<br/>certificate PDFs - planned)]
  W --- DB1
  C --- DB1
  N --- DB1
  V --- DB2
  V --- RCache
  W & C --> RS
  RS --> CW & PW & NW & VW
  PW --> S3
  NW --> WA[WhatsApp Business API]
  NW --> SMS[SMS gateway]
  VW --> PP
```

## 3. Where each part runs, and why

| Component | Hosting | Why |
|---|---|---|
| The 4 services (API + workers) | Containers on ECS Fargate (or Kubernetes), compiled JS instead of `tsx` | Stateless; scale each part on its own metric; no servers to patch |
| Event stream | **Separate** managed Redis (ElastiCache) for streams: Multi-AZ, AOF, `noeviction` | Streams must never be evicted; the cache can be. Today one Redis does both. |
| Cache + rate limits | Managed Redis with `allkeys-lru` | Losing it is harmless (verification falls back to Postgres) |
| workflow / certificate / notification DBs | One RDS Postgres Multi-AZ instance, separate databases | Low volume, strong consistency; one instance keeps cost down |
| verification DB | Its own RDS Postgres Multi-AZ + 1 read replica | Read-heavy and must stay up when the rest is in trouble |
| Certificate PDFs *(planned)* | S3 private bucket, server-side encryption | Cheap, durable; no public access |
| Public verify page + frontend | Static files on S3 + CloudFront | Absorbs QR-scan bursts at the edge |
| Secrets | AWS Secrets Manager | JWT, link, provider and partner secrets out of the code |

## 4. Scaling at peak

- **Scales horizontally:** every API (stateless); certificate consumers, delivery workers and webhook workers
  (each Redis consumer group spreads messages across instances; workers use `FOR UPDATE SKIP LOCKED`);
  verification API (cache + its own DB + read replica).
- **Limits at peak:**
  1. **Message providers.** WhatsApp business numbers have messaging tier limits per 24h, and SMS gateways have
     per-second limits. At ~17 messages/s we must check our provider tier and pre-register templates
     (and DLT registration for SMS in India).
  2. **PDF rendering** *(planned)*: CPU-heavy, ~17/s. Run it as its own autoscaled worker pool.
  3. **Postgres write rate** on the shared instance: 17 certificates/s, each with a small transaction and outbox
     row. Comfortable for one instance; the monitoring below shows when to split.
  4. **Verification bursts:** cached answers (60s), the partner API uses one SQL query per request (`= ANY($1)`),
     plus the read replica.
- **Clearing the backlog:** events wait safely in the stream (and unpublished ones in each outbox). Autoscale the
  consumers on consumer-group lag (`XINFO GROUPS`) and the delivery workers on due messages. Everything is
  idempotent, so adding workers can never create duplicates. Peak work finishes once the peak ends, in order.

## 5. Failure handling (what happens today, and what to add)

| Case | What happens (built) | Add in production |
|---|---|---|
| A service crashes | Its un-ACKed events are reclaimed after 30s (XAUTOCLAIM); outbox rows are published by the next relay; idempotency stops duplicates; container restarts | Health-check based restarts; alert on restart loops |
| Broker (Redis streams) outage | Producers keep committing changes and outbox rows; relays and consumers retry; verification keeps answering from Postgres | Multi-AZ Redis with automatic failover; alert on outbox age |
| Redis restart | AOF reloads the stream and consumer groups; the cache client's circuit breaker skips Redis for 30s and clears the cache once it is back | `appendfsync everysec` (≤1s of loss; outbox rows can be re-published) |
| WhatsApp outage | 3 clear refusals → SMS for that message; timeouts are retried with the same idempotency key | Alert when the WhatsApp failure rate rises; optionally switch everyone to SMS for a while |
| SMS outage | 5 tries with backoff → message marked failed, listed at `GET /messages/stuck` | Alert on stuck count; a "retry stuck messages" endpoint *(planned)* |
| Partner webhook down for a day | Retries with backoff (max 15 min apart) for up to 24h, then `failed`; partners can still use the bulk API | Raise the window to 72h, a replay endpoint for partners *(planned)* |
| Slow database | Requests slow down but nothing is lost: events wait, workers retry; verification serves cached answers | `statement_timeout`, pool limits, read replica for verification, alert on p95 latency |

## 6. Protecting the partner API

Built: API keys stored only as sha256 hashes; per-key limit on certificate numbers per minute (429 +
`Retry-After`); at most 1000 numbers per request; request body size limit; HMAC-signed webhooks with timestamps.
Add: WAF rules and IP allow-lists per partner, key rotation (two active keys per partner), a fail-closed rate
limit option when Redis is down (today it fails open), and usage reports per partner.

## 7. Certificate files and access control *(planned)*

PDFs stored in a private S3 bucket under `certificates/{certNo}/edition-{n}.pdf`, encrypted at rest. The
download endpoint checks the holder's HMAC token first (as today), then redirects to a **pre-signed URL valid for
a few minutes**. No public bucket, no listing. A cancelled or replaced certificate still downloads, but is
watermarked, matching today's HTML banner.

## 8. Monitoring and alerting

Logs are already JSON with a `traceId` on every line, carried through HTTP headers and events. Ship them to
CloudWatch (or Loki) and search one traceId across all services. Metrics to add *(planned)*:

| Metric | Alert when |
|---|---|
| Consumer-group lag per service | growing for > 5 min |
| Oldest unpublished outbox row | older than 1 min |
| Messages: success rate per channel, stuck count | WhatsApp failures > 20% for 10 min; any new stuck message |
| Webhook deliveries pending / failed | failed > 0; pending older than 1h |
| `/verify` p95 / p99 latency, 5xx rate, 429 rate | p95 > 300 ms; 5xx > 1% |
| Postgres CPU / connections, Redis memory | > 80% |

Add OpenTelemetry tracing (the traceId is already there).

## 9. Rough monthly cost — **ESTIMATE ONLY**

Order-of-magnitude figures, not a quote. They assume AWS ap-south-1 on-demand prices and small-to-medium
instance sizes. Check the AWS pricing calculator before relying on them.

| Item | Assumption | USD / month (rough) |
|---|---|---|
| ECS Fargate | ~12 small tasks (0.5 vCPU / 1 GB) running all month, more at peak | 200–350 |
| RDS Postgres | 1 × medium Multi-AZ (shared) + 1 × small Multi-AZ + replica (verification) | 400–700 |
| ElastiCache Redis | 2 small clusters with replicas (streams, cache) | 150–250 |
| Load balancer, CloudFront, WAF | | 80–150 |
| S3 + transfer | some hundreds of GB of PDFs | 10–50 |
| Logs + monitoring | | 50–150 |
| **Infrastructure total** | | **~900–1,650** |
| WhatsApp / SMS | depends on the provider contract; at 1M messages/month and an assumed $0.002–0.01 each | 2,000–10,000 |

Messaging will probably be the biggest cost. Each message the SMS fallback avoids saves money, and so does the
fact that the system never sends a duplicate.

## 10. Trade-offs

- **Redis Streams instead of Kafka/RabbitMQ:** cheaper and simpler at ~20 events/s, but no built-in
  dead-letter queue and retention bounded by memory. Revisit if volume grows 10× or long replay is needed.
- **Shared Postgres instance for three services:** lower cost; separate databases keep the boundaries, so
  splitting later is only a configuration change.
- **Fail-open partner rate limit:** keeps partners working during a Redis outage, at the risk of overload.
- **Fall back to SMS after a missing receipt:** nobody waits forever, but a lost receipt can mean 2 messages.
