# Event catalogue

Every event travels on one Redis Stream, `skillpass:events`. Producers never publish directly. They write the
event to their `outbox` table in the same database transaction as the change, and a relay publishes it.
Each consuming service reads the stream with its own consumer group, skips eventIds it has already processed,
and ACKs only after success. The TypeScript source of truth is `packages/shared/src/events.ts`.

## Envelope (every event)

| Field | Meaning |
|---|---|
| `eventId` | uuid; consumers use it to ignore duplicates |
| `type` | one of the names below |
| `occurredAt` | ISO timestamp |
| `traceId` | same traceId as the HTTP request that caused it (`x-trace-id`) |
| `aggregateId` | the id the event is about (batchId, courseId, certificateId) |
| `data` | the payload described below |

## Events

| Event | Producer | Consumers | aggregateId |
|---|---|---|---|
| `rule.changed` | workflow | none yet (audit trail) | courseId |
| `batch.submitted` | workflow | none yet (audit trail) | batchId |
| `batch.returned` | workflow | none yet (audit trail) | batchId |
| `batch.rejected` | workflow | none yet (audit trail) | batchId |
| `batch.approved` | workflow | certificate | batchId |
| `certificate.issued` | certificate | verification, notification | certificateId |
| `certificate.revoked` | certificate | verification | certificateId |
| `certificate.replaced` | certificate | verification | certificateId of the OLD certificate |

## Payloads (`data`)

### rule.changed
A state user saved a new rule version. Rules are never edited, only versioned.
```json
{ "courseId": "uuid", "ruleVersionId": "uuid", "version": 2,
  "minAttendancePct": 75, "minMarks": 50, "requiresPractical": false, "changedBy": "state-1" }
```

### batch.submitted
A centre submitted a batch. `round` is 1 for the first submit and grows after each return.
```json
{ "batchId": "uuid", "courseId": "uuid", "centreId": "HYD-C01", "district": "Hyderabad",
  "ruleVersionId": "uuid", "round": 1, "candidateCount": 3, "qualifiedCount": 2 }
```

### batch.returned / batch.rejected
An officer sent the batch back for fixes (returned) or refused it for good (rejected). Same shape for both.
```json
{ "batchId": "uuid", "level": "district", "decidedBy": "officer-hyd-2", "reason": "Fix phone numbers" }
```

### batch.approved
Final state approval. Contains everything the certificate service needs, so it never calls the workflow service.
`qualifiedCandidates` includes candidates the state qualified by override.
```json
{ "batchId": "uuid", "courseId": "uuid", "courseName": "Welding Technician", "ruleVersionId": "uuid",
  "approvedBy": "state-1",
  "qualifiedCandidates": [ { "candidateId": "uuid", "name": "Asha Rani", "phone": "9876543210" } ] }
```

### certificate.issued
A certificate now exists and is valid: once per qualified candidate (only when the row was really inserted),
and again for the new copy after an approved name correction.
`phone` and `downloadUrl` are for the notification service only. The verification service never stores them.
```json
{ "certificateId": "uuid", "certNo": "SP-7KQ2M6XA4B", "holderName": "Asha Rani", "phone": "9876543210",
  "candidateId": "uuid", "courseId": "uuid", "courseName": "Welding Technician", "batchId": "uuid",
  "issuedAt": "ISO date",
  "downloadUrl": "http://localhost:4002/certificates/SP-7KQ2M6XA4B/download?token=…" }
```

### certificate.revoked
A state user cancelled the certificate. Final: it never becomes valid again.
```json
{ "certificateId": "uuid", "certNo": "SP-7KQ2M6XA4B", "reason": "Fraud found", "revokedAt": "ISO date" }
```

### certificate.replaced
An approved name correction replaced the old certificate. Final for the old one.
The new certificate is announced by its own `certificate.issued` in the same transaction.
```json
{ "oldCertNo": "SP-7KQ2M6XA4B", "newCertNo": "SP-Q4ZJ2N7WBE", "reason": "Surname missing", "replacedAt": "ISO date" }
```

## How notification handles certificate.issued

- Writes one message job per certificate (`messages.cert_no` is UNIQUE, `ON CONFLICT DO NOTHING`) with the event's
  traceId, and nothing else. The delivery worker does the sending later, so providers never slow down the stream.

## Provider calls and delivery receipts (outside the stream)

The notification service calls the (fake) providers; they answer, and later send a receipt back.

`POST /whatsapp/send` or `POST /sms/send` (header `x-trace-id` = the message's traceId)
```json
{ "to": "9876543210", "text": "Hello Asha Rani, your SkillPass certificate …", "idempotencyKey": "SP-7KQ2M6XA4B:whatsapp" }
```
Answer `200 { "providerMessageId": "wa_3f9c…", "status": "accepted" }`; 500 = refused; 503 = provider offline;
no answer within 3s = timeout (maybe accepted). A repeated `idempotencyKey` returns the ORIGINAL message and its
current status (`accepted` / `delivered` / `undelivered`) and sends nothing new.

Delivery receipt, 1–10 s later: `POST /webhooks/delivery` on notification (header `x-provider-secret`)
```json
{ "providerMessageId": "wa_3f9c…", "status": "delivered" }
```
`200` = taken; `404` = unknown (yet), so the provider retries; `401` = wrong secret.

## How verification handles certificate events

- **Order does not matter.** `cancelled` and `replaced` are final: a late or repeated `certificate.issued` only fills in the
  name/course/date and never makes the certificate valid again.
- **Stored raw.** Every event goes into `event_log` (eventId UNIQUE) in the same transaction as the read-model update,
  minus `phone` and `downloadUrl`. `npm run rebuild` replays this log.
- **Cache.** After the transaction commits, the cached `/verify` answer for that number is deleted.

## Partner webhooks (outside the stream)

Sent by the verification service to every partner that checked a certificate before it was revoked or replaced.
`POST <partner webhookUrl>` with these headers:

| Header | Value |
|---|---|
| `X-SkillPass-Event-Id` | the eventId (use it to ignore duplicates) |
| `X-SkillPass-Timestamp` | unix seconds when this attempt was sent |
| `X-SkillPass-Signature` | hex HMAC-SHA256(partner secret, timestamp + "." + raw body) |

```json
{ "eventId": "uuid", "type": "certificate.revoked", "certNo": "SP-7KQ2M6XA4B",
  "status": "cancelled", "replacedBy": null, "occurredAt": "ISO date" }
```
Any 2xx = delivered. Otherwise retried with backoff (2s, 4s, 8s, … max 15 min) for up to 24 hours.
