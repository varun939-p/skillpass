// Certificate service tests against a real Postgres (certificate_test database, see vitest.config.ts).
// Events are delivered with the same processEvent() the Redis consumer uses, so "redeliver" means what it does in production.
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, count, countDistinct, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAuth, createEvent, processEvent, type CertificateReplacedData } from '@skillpass/shared';
import { createApp } from '../src/app';
import { db, pool } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { certificates, outbox } from '../src/db/schema';
import { logger } from '../src/logger';
import { handleBatchApproved } from '../src/services/issuance';
import { certificateToken } from '../src/services/links';

// The "crash" switch: newCertNo() throws once it has been called more than `afterCalls` times.
const crash = vi.hoisted(() => ({ afterCalls: Number.POSITIVE_INFINITY, calls: 0 }));
vi.mock('../src/services/cert-no', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/cert-no')>();
  return {
    ...real,
    newCertNo: () => {
      crash.calls += 1;
      if (crash.calls > crash.afterCalls) throw new Error('simulated crash');
      return real.newCertNo();
    },
  };
});

const auth = createAuth(process.env.JWT_SECRET!);
const STATE_TOKEN = auth.signToken({ id: 'state-1', name: 'State Admin', role: 'state', district: null, centreId: null });
const CENTRE_TOKEN = auth.signToken({ id: 'centre-hyd-1', name: 'Centre', role: 'centre', district: 'Hyderabad', centreId: 'HYD-C01' });

let server: Server;
let baseUrl = '';

/** Deliver an event exactly like the consumer does (processed_events check + handler). */
function deliver(event: ReturnType<typeof batchApproved>) {
  return processEvent(db, event, { 'batch.approved': handleBatchApproved }, logger);
}

/** A batch.approved event with `count` qualified candidates, each with a different phone. */
function batchApproved(count: number, opts: { courseId?: string; names?: string[] } = {}) {
  const batchId = randomUUID();
  return createEvent('batch.approved', batchId, {
    batchId,
    courseId: opts.courseId ?? randomUUID(),
    courseName: 'Welding Technician',
    ruleVersionId: randomUUID(),
    approvedBy: 'state-1',
    qualifiedCandidates: Array.from({ length: count }, (_, i) => ({
      candidateId: randomUUID(),
      name: opts.names?.[i] ?? `Candidate ${i + 1}`,
      phone: `9${String(i).padStart(9, '0')}`,
    })),
  });
}

async function countsFor(batchId: string) {
  const [row] = await db
    .select({ certificates: count(), uniqueCertNos: countDistinct(certificates.certNo) })
    .from(certificates)
    .where(eq(certificates.batchId, batchId));
  const issuedEvents = await db.$count(outbox, and(
    eq(outbox.type, 'certificate.issued'),
    sql`${outbox.event}->'data'->>'batchId' = ${batchId}`,
  ));
  return { ...row, issuedEvents };
}

async function api(method: string, path: string, opts: { token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(baseUrl + path, { method, headers, body: opts.json === undefined ? undefined : JSON.stringify(opts.json) });
  const text = await res.text();
  const body = res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
  return { status: res.status, body: body as any, text }; // tests read the body freely
}

/** Postgres error details; Drizzle wraps the driver error in `cause`. */
function pgError(err: unknown) {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  return { code: e.cause?.code ?? e.code, constraint: e.cause?.constraint ?? e.constraint };
}

beforeAll(async () => {
  await runMigrations();
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await pool.end();
});

describe('Moment 5: crash-safe, idempotent issuance', () => {
  it('a crash after 30 of 75 certificates, then redelivery, gives exactly 75 certificates and 75 events', async () => {
    const event = batchApproved(75);
    const { batchId } = event.data;

    // 1st delivery crashes after 30 certificates. processEvent throws, so the consumer would NOT ack.
    crash.calls = 0;
    crash.afterCalls = 30;
    await expect(deliver(event)).rejects.toThrow('simulated crash');
    expect(await countsFor(batchId)).toEqual({ certificates: 30, uniqueCertNos: 30, issuedEvents: 30 });

    // 2nd delivery (the redelivery): the 30 are skipped, the other 45 are made.
    crash.afterCalls = Number.POSITIVE_INFINITY;
    expect(await deliver(event)).toBe('processed');
    expect(await countsFor(batchId)).toEqual({ certificates: 75, uniqueCertNos: 75, issuedEvents: 75 });

    // 3rd delivery changes nothing, and even running the handler again directly creates nothing new.
    expect(await deliver(event)).toBe('duplicate');
    await handleBatchApproved(event);
    expect(await countsFor(batchId)).toEqual({ certificates: 75, uniqueCertNos: 75, issuedEvents: 75 });
  });
});

describe('never two valid certificates for the same course + phone', () => {
  it('the database itself rejects a second valid certificate', async () => {
    const same = {
      courseId: randomUUID(), courseName: 'Welding Technician', holderName: 'Asha', phone: '9876543210',
      ruleVersionId: randomUUID(), candidateId: randomUUID(),
    };
    await db.insert(certificates).values({ ...same, certNo: 'SP-AAAAAAAAAA', batchId: randomUUID() });

    const error = await db
      .insert(certificates)
      .values({ ...same, certNo: 'SP-BBBBBBBBBB', batchId: randomUUID() })
      .then(() => null, (err: unknown) => err);

    expect(pgError(error)).toEqual({ code: '23505', constraint: 'certificates_one_valid_per_course_phone' });
  });

  it('issuance skips a person who already holds one, and still issues the rest of the batch', async () => {
    const courseId = randomUUID();
    await deliver(batchApproved(2, { courseId })); // phones 9000000000 and 9000000001
    const second = batchApproved(3, { courseId }); // same two phones + one new phone

    expect(await deliver(second)).toBe('processed');
    expect((await countsFor(second.data.batchId)).certificates).toBe(1);
  });
});

describe('Moment 8: name correction', () => {
  it('approving a correction replaces the old certificate with a valid corrected one, with both events', async () => {
    const event = batchApproved(1, { names: ['Asha Rani'] });
    await deliver(event);
    const [old] = await db.select().from(certificates).where(eq(certificates.batchId, event.data.batchId));
    const request = { certNo: old.certNo, requestedName: 'Asha Rani Kumar', reason: 'Surname missing' };

    expect((await api('POST', '/corrections', { json: { ...request, token: 'wrong-token' } })).status).toBe(403);
    const created = await api('POST', '/corrections', { json: { ...request, token: certificateToken(old.certNo) } });
    expect(created.status).toBe(201);

    const decided = await api('POST', `/corrections/${created.body.id}/decision`, {
      token: STATE_TOKEN,
      json: { decision: 'approve' },
    });
    expect(decided.status).toBe(200);
    const { newCertNo } = decided.body;

    const [oldNow] = await db.select().from(certificates).where(eq(certificates.certNo, old.certNo));
    const [fresh] = await db.select().from(certificates).where(eq(certificates.certNo, newCertNo));
    expect(oldNow).toMatchObject({ status: 'replaced', replacedBy: newCertNo });
    expect(fresh).toMatchObject({ status: 'valid', holderName: 'Asha Rani Kumar', edition: 2, phone: old.phone });

    const [replaced] = await db.select().from(outbox).where(and(
      eq(outbox.type, 'certificate.replaced'),
      sql`${outbox.event}->'data'->>'oldCertNo' = ${old.certNo}`,
    ));
    expect(replaced.event.data as CertificateReplacedData).toMatchObject({ oldCertNo: old.certNo, newCertNo });
    const issuedForNew = await db.$count(outbox, and(
      eq(outbox.type, 'certificate.issued'),
      sql`${outbox.event}->'data'->>'certNo' = ${newCertNo}`,
    ));
    expect(issuedForNew).toBe(1);

    // Deciding the same correction again is refused.
    const again = await api('POST', `/corrections/${created.body.id}/decision`, { token: STATE_TOKEN, json: { decision: 'approve' } });
    expect(again.status).toBe(409);
  });
});

describe('download and cancel', () => {
  it('download with a wrong or missing token gives 403; the right token gives the HTML with a QR code', async () => {
    const event = batchApproved(1, { names: ['Ravi <b>Kumar</b>'] });
    await deliver(event);
    const [cert] = await db.select().from(certificates).where(eq(certificates.batchId, event.data.batchId));
    const path = `/certificates/${cert.certNo}/download`;

    expect((await api('GET', `${path}?token=wrong`)).status).toBe(403);
    expect((await api('GET', path)).status).toBe(403);

    const page = await api('GET', `${path}?token=${certificateToken(cert.certNo)}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain(cert.certNo);
    expect(page.text).toContain('Ravi &lt;b&gt;Kumar&lt;/b&gt;'); // escaped, never raw HTML
    expect(page.text).toContain('src="data:image/png;base64,'); // the QR code
  });

  it('a state user can cancel a valid certificate once; it emits certificate.revoked', async () => {
    const event = batchApproved(1);
    await deliver(event);
    const [cert] = await db.select().from(certificates).where(eq(certificates.batchId, event.data.batchId));
    const path = `/certificates/${cert.certNo}/cancel`;

    expect((await api('POST', path, { token: CENTRE_TOKEN, json: { reason: 'x' } })).status).toBe(403);
    expect((await api('POST', path, { token: STATE_TOKEN, json: { reason: 'Fraud found' } })).status).toBe(200);
    expect((await api('POST', path, { token: STATE_TOKEN, json: { reason: 'again' } })).status).toBe(409);

    const revoked = await db.$count(outbox, and(
      eq(outbox.type, 'certificate.revoked'),
      sql`${outbox.event}->'data'->>'certNo' = ${cert.certNo}`,
    ));
    expect(revoked).toBe(1);
  });
});
