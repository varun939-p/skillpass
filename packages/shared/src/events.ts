// The event contract between services: the envelope every event has, each event type and its data.
// Producers build events with createEvent(); consumers get typed handlers from the same types.
import { randomUUID } from 'node:crypto';
import { getTraceId } from './context';

/** The one Redis Stream that carries every SkillPass event. */
export const EVENTS_STREAM = 'skillpass:events';

// ---- Produced by the workflow service ----

/** A state user saved a new rule version for a course (rules are never edited, only versioned). */
export interface RuleChangedData {
  courseId: string;
  ruleVersionId: string;
  version: number;
  minAttendancePct: number;
  minMarks: number;
  requiresPractical: boolean;
  changedBy: string;
}

/** A centre submitted a batch; every candidate was evaluated against the rule version frozen here. */
export interface BatchSubmittedData {
  batchId: string;
  courseId: string;
  centreId: string;
  district: string;
  ruleVersionId: string;
  round: number; // 1 for the first submit, 2 after one return, ...
  candidateCount: number;
  qualifiedCount: number;
}

/** An officer returned (send back for fixes) or rejected (final) a batch. Used by both events. */
export interface BatchDecisionData {
  batchId: string;
  level: 'district' | 'state';
  decidedBy: string;
  reason: string;
}

export interface QualifiedCandidate {
  candidateId: string;
  name: string;
  phone: string;
}

/** Workflow → certificate: final state approval; issue one certificate per qualified candidate. */
export interface BatchApprovedData {
  batchId: string;
  courseId: string;
  courseName: string; // so the certificate service never has to call the workflow service
  ruleVersionId: string;
  approvedBy: string;
  qualifiedCandidates: QualifiedCandidate[];
}

// ---- Produced by the certificate service ----

/** Every certificate number looks like "SP-7KQ2M6XA4B": "SP-" + 10 base32 characters (A-Z, 2-7). */
export const CERT_NO_PATTERN = /^SP-[A-Z2-7]{10}$/;

/** Certificate → notification + verification: a certificate now exists and is valid. */
export interface CertificateIssuedData {
  certificateId: string;
  certNo: string;
  holderName: string;
  phone: string; // for the notification service only; verification never stores it
  candidateId: string;
  courseId: string;
  courseName: string;
  batchId: string;
  issuedAt: string;
  downloadUrl: string; // the holder's personal link (contains their token); verification never stores it
}

/** Certificate → verification: a state user cancelled a certificate. Final: it never becomes valid again. */
export interface CertificateRevokedData {
  certificateId: string;
  certNo: string;
  reason: string;
  revokedAt: string;
}

/** Certificate → verification: an old certificate was replaced (name correction). Final for the old one.
 *  The new certificate is announced with its own certificate.issued event. */
export interface CertificateReplacedData {
  oldCertNo: string;
  newCertNo: string;
  reason: string;
  replacedAt: string;
}

/** Every event type and the shape of its `data`. Add new events here. */
export interface EventDataMap {
  'rule.changed': RuleChangedData;
  'batch.submitted': BatchSubmittedData;
  'batch.returned': BatchDecisionData;
  'batch.rejected': BatchDecisionData;
  'batch.approved': BatchApprovedData;
  'certificate.issued': CertificateIssuedData;
  'certificate.revoked': CertificateRevokedData;
  'certificate.replaced': CertificateReplacedData;
}

export type EventType = keyof EventDataMap;

export interface EventEnvelope<T extends EventType = EventType> {
  eventId: string; // uuid, used by consumers to skip duplicates
  type: T;
  occurredAt: string; // ISO date
  traceId: string; // same traceId as the HTTP request that caused the event
  aggregateId: string; // id of the thing the event is about (batchId, certificateId, ...)
  data: EventDataMap[T];
}

/** Any event, as a union TypeScript can narrow by checking `event.type`. */
export type AnyEvent = { [T in EventType]: EventEnvelope<T> }[EventType];

/** Build a new event. The traceId comes from the current request, or a new one is made. */
export function createEvent<T extends EventType>(
  type: T,
  aggregateId: string,
  data: EventDataMap[T],
): EventEnvelope<T> {
  return {
    eventId: randomUUID(),
    type,
    occurredAt: new Date().toISOString(),
    traceId: getTraceId() ?? randomUUID(),
    aggregateId,
    data,
  };
}
