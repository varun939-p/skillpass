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
| `certificate.issued` | certificate (planned) | notification, verification | certificateId |
| `certificate.cancelled` | certificate (planned) | verification | certificateId |
| `certificate.replaced` | certificate (planned) | verification | certificateId |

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

### certificate.issued (planned, Step 3)
```json
{ "certificateId": "uuid", "certNo": "…", "candidateId": "uuid", "candidateName": "Asha Rani", "phone": "9876543210",
  "courseId": "uuid", "courseName": "Welding Technician", "batchId": "uuid", "issuedAt": "ISO date" }
```

### certificate.cancelled (planned)
```json
{ "certificateId": "uuid", "certNo": "…", "reason": "…", "cancelledAt": "ISO date" }
```

### certificate.replaced (planned)
The old certificate is replaced (e.g. name correction). The new one gets its own `certificate.issued`.
```json
{ "certificateId": "uuid", "certNo": "…", "replacedByCertificateId": "uuid", "replacedByCertNo": "…",
  "reason": "…", "replacedAt": "ISO date" }
```
