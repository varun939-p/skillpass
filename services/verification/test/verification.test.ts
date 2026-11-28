// Verification service tests against a real Postgres (verification_test) and Redis (database 14).
// Events are delivered with the same processEvent() the Redis consumer uses; a local HTTP server plays the partner.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createEvent, isValidWebhookSignature, processEvent, WEBHOOK_HEADERS, type AnyEvent, type EventHandlers,
} from '@skillpass/shared';
import { createApp } from '../src/app';
import { db, pool } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { eventLog, partners, verifications, webhookDeliveries } from '../src/db/schema';
import { seedPartners } from '../src/db/seed';
import { logger } from '../src/logger';
import {
  BREAKER_OPEN_MS, clearAllCachedAnswers, createCacheClient, forgetCachedAnswer, readCachedAnswer,
} from '../src/services/cache';
import { createVerificationHandlers } from '../src/services/read-model';
import { rebuildReadModel } from '../src/services/rebuild';
import { deliverNextWebhook } from '../src/services/webhooks';
import { TEST_REDIS_URL } from './test-db';

const ACME_KEY = process.env.ACME_API_KEY!;
const GLOBEX_KEY = process.env.GLOBEX_API_KEY!;
const SECRETS: Record<string, string> = {
  'partner-acme': process.env.ACME_WEBHOOK_SECRET!,
  'partner-globex': process.env.GLOBEX_WEBHOOK_SECRET!,
};

let redis: Redis;
let handlers: EventHandlers;
let server: Server;
let baseUrl = '';
const deliveredCertNos = new Set<string>(); // every number that got an event, for the rebuild comparison

/** A fake partner: records every webhook (and whether its signature checks out); can be switched offline. */
const partner = {
  online: true,
  received: [] as { partnerId: string; eventId: string; payload: any; signatureOk: boolean }[],
  server: undefined as Server | undefined,
};

function newCertNo(): string {
  const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return 'SP-' + Array.from(randomBytes(10), (byte) => base32[byte % 32]).join('');
}

const issued = (certNo: string, holderName = 'Asha Rani') =>
  createEvent('certificate.issued', randomUUID(), {
    certificateId: randomUUID(), certNo, holderName, phone: '9876543210', candidateId: randomUUID(),
    courseId: randomUUID(), courseName: 'Welding Technician', batchId: randomUUID(),
    issuedAt: '2026-11-28T10:00:00.000Z', downloadUrl: 'http://localhost:4002/certificates/x/download?token=secret',
  });
const revoked = (certNo: string) =>
  createEvent('certificate.revoked', randomUUID(), { certificateId: randomUUID(), certNo, reason: 'Fraud', revokedAt: new Date().toISOString() });
const replaced = (oldCertNo: string, newCertNo: string) =>
  createEvent('certificate.replaced', randomUUID(), { oldCertNo, newCertNo, reason: 'Name fix', replacedAt: new Date().toISOString() });

function deliver(event: AnyEvent) {
  if (event.type === 'certificate.replaced') deliveredCertNos.add(event.data.oldCertNo);
  else if ('certNo' in event.data) deliveredCertNos.add(event.data.certNo);
  return processEvent(db, event, handlers, logger);
}

async function verify(certNo: string, url = baseUrl) {
  return (await fetch(`${url}/verify/${certNo}`)).json() as Promise<any>;
}

async function partnerVerify(apiKey: string | undefined, certNos: string[]) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (apiKey) headers['x-api-key'] = apiKey;
  const res = await fetch(`${baseUrl}/partner/verify`, { method: 'POST', headers, body: JSON.stringify({ certNos }) });
  return { status: res.status, retryAfter: res.headers.get('retry-after'), body: (await res.json()) as any };
}

async function listen(app: { listen: (port: number) => Server }): Promise<{ server: Server; url: string }> {
  const s = app.listen(0);
  await new Promise((resolve) => s.once('listening', resolve));
  return { server: s, url: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}

beforeAll(async () => {
  await runMigrations();
  await seedPartners();

  redis = createCacheClient(TEST_REDIS_URL);
  if (redis.status !== 'ready') await new Promise((resolve) => redis.once('ready', resolve));
  await redis.flushdb();
  handlers = createVerificationHandlers(redis);
  ({ server, url: baseUrl } = await listen(createApp({ redis })));

  // The fake partner, and both demo partners pointed at it.
  const receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!partner.online) return void res.writeHead(503).end();
      const partnerId = req.url!.split('/').pop()!;
      const header = (name: string) => req.headers[name] as string | undefined;
      partner.received.push({
        partnerId,
        eventId: header(WEBHOOK_HEADERS.eventId)!,
        payload: JSON.parse(body),
        signatureOk: isValidWebhookSignature(SECRETS[partnerId], header(WEBHOOK_HEADERS.timestamp), body, header(WEBHOOK_HEADERS.signature)),
      });
      res.writeHead(200).end('{}');
    });
  });
  const { url: receiverUrl } = await listen({ listen: (port) => receiver.listen(port) });
  partner.server = receiver;
  for (const id of Object.keys(SECRETS)) {
    await db.update(partners).set({ webhookUrl: `${receiverUrl}/partner-webhook/${id}` }).where(eq(partners.id, id));
  }
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  partner.server?.close();
  redis.disconnect();
  await pool.end();
});

describe('read model: cancelled and replaced are final', () => {
  it('issued then revoked: verify says cancelled (the cached "valid" answer is dropped)', async () => {
    const certNo = newCertNo();
    await deliver(issued(certNo));
    expect((await verify(certNo)).status).toBe('valid'); // now cached

    await deliver(revoked(certNo));
    expect(await verify(certNo)).toMatchObject({ certNo, status: 'cancelled', holderName: 'Asha Rani' });
  });

  it('revoked arriving BEFORE issued: still cancelled, with the details filled in', async () => {
    const certNo = newCertNo();
    await deliver(revoked(certNo));
    await deliver(issued(certNo));

    expect(await verify(certNo)).toEqual({
      certNo, status: 'cancelled', holderName: 'Asha Rani', courseName: 'Welding Technician',
      issuedAt: '2026-11-28T10:00:00.000Z', replacedBy: null,
    });
  });

  it('replaced points to the new certificate, and a late "issued" for the old one changes nothing', async () => {
    const oldNo = newCertNo();
    const newNo = newCertNo();
    await deliver(issued(oldNo));
    await deliver(replaced(oldNo, newNo));
    await deliver(issued(newNo, 'Asha Rani Kumar'));
    await deliver(issued(oldNo)); // late / repeated issued (new eventId)

    expect(await verify(oldNo)).toMatchObject({ status: 'replaced', replacedBy: newNo });
    expect(await verify(newNo)).toMatchObject({ status: 'valid', holderName: 'Asha Rani Kumar' });
  });

  it('every event is logged raw, without phone or download link; a redelivery changes nothing', async () => {
    const event = issued(newCertNo());
    expect(await deliver(event)).toBe('processed');
    expect(await deliver(event)).toBe('duplicate');

    const rows = await db.select().from(eventLog).where(eq(eventLog.eventId, event.eventId));
    expect(rows).toHaveLength(1);
    expect(rows[0].event.data).not.toHaveProperty('phone');
    expect(rows[0].event.data).not.toHaveProperty('downloadUrl');
    expect(rows[0].event.data).toMatchObject({ certNo: event.data.certNo, holderName: 'Asha Rani' });
  });
});

describe('cache', () => {
  it('answers are cached for 60s, and the key is deleted after a change is committed', async () => {
    const certNo = newCertNo();
    await deliver(issued(certNo));
    await verify(certNo);
    const ttl = await redis.ttl(`verify:${certNo}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);

    await deliver(revoked(certNo));
    expect(await redis.exists(`verify:${certNo}`)).toBe(0);
  });

  it('Redis down: /verify still answers correctly (and quickly) from Postgres', async () => {
    const certNo = newCertNo();
    await deliver(issued(certNo));
    await deliver(revoked(certNo));
    const deadRedis = createCacheClient('redis://127.0.0.1:6399'); // nothing listens there
    const { server: deadServer, url } = await listen(createApp({ redis: deadRedis }));

    const started = Date.now();
    const answer = await verify(certNo, url);
    const unknown = await verify(newCertNo(), url);

    expect(answer).toMatchObject({ certNo, status: 'cancelled', holderName: 'Asha Rani' });
    expect(unknown.status).toBe('not_found');
    expect(Date.now() - started).toBeLessThan(1000);
    deadServer.closeAllConnections();
    deadServer.close();
    deadRedis.disconnect();
  });

  it('circuit breaker: after a Redis error, Redis is skipped for 30s, then tried again (and stale answers cleared)', async () => {
    // A fake Redis client that counts calls; it fails while `up` is false.
    let up = false;
    const calls = { get: 0, del: 0, scan: 0 };
    const fakeRedis = {
      get: async () => { calls.get++; if (!up) throw new Error('connect ECONNREFUSED'); return null; },
      del: async () => { calls.del++; if (!up) throw new Error('connect ECONNREFUSED'); return 0; },
      scan: async () => { calls.scan++; return ['0', []]; },
    } as unknown as Redis;
    vi.useFakeTimers({ toFake: ['Date'] }); // move the clock without really waiting 30s
    try {
      expect(await readCachedAnswer(fakeRedis, 'SP-AAAAAAAAAA')).toBeNull(); // error: the breaker opens
      for (let i = 0; i < 5; i++) await readCachedAnswer(fakeRedis, 'SP-AAAAAAAAAA');
      expect(calls.get).toBe(1); // the next 5 requests did not even try Redis

      await forgetCachedAnswer(fakeRedis, 'SP-AAAAAAAAAA'); // deletes are always tried (and fail here)
      expect(calls.del).toBe(1);

      vi.setSystemTime(Date.now() + BREAKER_OPEN_MS - 1000);
      await readCachedAnswer(fakeRedis, 'SP-AAAAAAAAAA');
      expect(calls.get).toBe(1); // still within 30s: still skipped

      up = true;
      vi.setSystemTime(Date.now() + 2000);
      await readCachedAnswer(fakeRedis, 'SP-AAAAAAAAAA');
      expect(calls.get).toBe(2); // 30s passed: Redis is tried again, and it works
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(calls.scan).toBe(1); // recovery clears all cached answers once (a delete was missed)
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('partner bulk API', () => {
  it('1000 numbers in one request get 1000 answers, in order, not_found included', async () => {
    const real = [newCertNo(), newCertNo(), newCertNo()];
    for (const certNo of real) await deliver(issued(certNo));
    const unknown = Array.from({ length: 997 }, () => newCertNo());

    const res = await partnerVerify(ACME_KEY, [...real, ...unknown]);

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1000);
    expect(res.body.results.slice(0, 3).map((r: any) => r.status)).toEqual(['valid', 'valid', 'valid']);
    expect(res.body.results.slice(3).every((r: any) => r.status === 'not_found')).toBe(true);
    expect(res.body.results.map((r: any) => r.certNo)).toEqual([...real, ...unknown]);
  });

  it('bad key → 401, more than 1000 numbers → 400, over the per-minute limit → 429 with Retry-After', async () => {
    expect((await partnerVerify(undefined, ['SP-AAAAAAAAAA'])).status).toBe(401);
    expect((await partnerVerify('wrong-key', ['SP-AAAAAAAAAA'])).status).toBe(401);
    expect((await partnerVerify(ACME_KEY, Array.from({ length: 1001 }, () => 'SP-AAAAAAAAAA'))).status).toBe(400);
    expect((await partnerVerify(ACME_KEY, [])).status).toBe(400);

    // Globex may check 100 numbers per minute. Avoid starting right before a minute boundary (new window).
    const msLeftInMinute = 60_000 - (Date.now() % 60_000);
    if (msLeftInMinute < 3000) await new Promise((resolve) => setTimeout(resolve, msLeftInMinute + 100));
    const numbers = (n: number) => Array.from({ length: n }, () => newCertNo());
    expect((await partnerVerify(GLOBEX_KEY, numbers(60))).status).toBe(200);
    const over = await partnerVerify(GLOBEX_KEY, numbers(60)); // 120 > 100

    expect(over.status).toBe(429);
    expect(Number(over.retryAfter)).toBeGreaterThanOrEqual(1);
    expect(Number(over.retryAfter)).toBeLessThanOrEqual(60);
    expect((await partnerVerify(GLOBEX_KEY, numbers(40))).status).toBe(200); // the refused 60 did not use up quota
  });
});

describe('partner webhooks', () => {
  it('signed; a partner offline for an hour gets the webhook once it is back, exactly once', async () => {
    const certNo = newCertNo();
    await deliver(issued(certNo));
    await partnerVerify(ACME_KEY, [certNo]); // only Acme checked this certificate

    partner.online = false;
    await deliver(revoked(certNo));
    const rows = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.partnerId, 'partner-acme'));
    expect(rows.filter((r) => r.payload.certNo === certNo)).toHaveLength(1);

    // One hour passes while the partner is offline: the worker keeps trying, with growing gaps.
    let clock = Date.now();
    const anHourLater = clock + 60 * 60 * 1000;
    while (clock < anHourLater) {
      await deliverNextWebhook(new Date(clock));
      clock += 60_000;
    }
    const [failing] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.eventId, rows[0].eventId));
    expect(failing).toMatchObject({ status: 'pending', lastError: 'HTTP 503' });
    expect(failing.attempts).toBeGreaterThanOrEqual(5);
    expect(partner.received).toHaveLength(0);

    // The partner comes back: the next due attempt delivers it, and nothing is sent twice.
    partner.online = true;
    expect(await deliverNextWebhook(new Date(clock + 15 * 60 * 1000))).toBe(true);
    expect(await deliverNextWebhook(new Date(clock + 60 * 60 * 1000))).toBe(false);

    expect(partner.received).toHaveLength(1);
    expect(partner.received[0]).toMatchObject({
      partnerId: 'partner-acme',
      signatureOk: true,
      payload: { certNo, status: 'cancelled', type: 'certificate.revoked' },
    });
    const [done] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.eventId, rows[0].eventId));
    expect(done.status).toBe('delivered');
  });

  it('the signature only matches with the right secret and the exact body', () => {
    const body = '{"certNo":"SP-AAAAAAAAAA"}';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const secret = SECRETS['partner-acme'];
    // Recompute the signature the way a partner would, independently of our helper.
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

    expect(isValidWebhookSignature(secret, timestamp, body, signature)).toBe(true);
    expect(isValidWebhookSignature(secret, timestamp, body + ' ', signature)).toBe(false); // body changed
    expect(isValidWebhookSignature('another-secret-1234', timestamp, body, signature)).toBe(false);
    expect(isValidWebhookSignature(secret, String(Number(timestamp) - 3600), body, signature)).toBe(false); // old
  });
});

describe('Moment 11: rebuild', () => {
  it('wipe the read model, rebuild from event_log: every answer is identical', async () => {
    const certNos = [...deliveredCertNos, newCertNo()]; // every number with events, plus one unknown
    const answersNow = async () => {
      const answers = [];
      for (const certNo of certNos) answers.push(await verify(certNo));
      return answers;
    };
    const before = await answersNow();
    expect(new Set(before.map((a) => a.status))).toEqual(new Set(['valid', 'cancelled', 'replaced', 'not_found']));

    await db.delete(verifications); // the read model is gone...
    await clearAllCachedAnswers(redis);
    expect((await verify(certNos[0])).status).toBe('not_found');

    const replayed = await rebuildReadModel(redis); // ...and rebuilt from the event log
    expect(replayed).toBe(await db.$count(eventLog));

    expect(await answersNow()).toEqual(before);
  });
});
