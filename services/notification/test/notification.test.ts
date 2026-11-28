// Notification tests: real Postgres (notification_test) + the REAL fake providers (the mock-providers app),
// started inside this test with failure rates chosen per test. Events go through processEvent(), like the consumer.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth, createEvent, processEvent } from '@skillpass/shared';
import { createProvidersApp, type MockSettings } from '@skillpass/mock-providers/app';
import { createApp } from '../src/app';
import { db, pool } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { messageAttempts, messages } from '../src/db/schema';
import { logger } from '../src/logger';
import { processNextMessage, startDeliveryWorker } from '../src/services/delivery';
import { handleCertificateIssued } from '../src/services/messages';

// The "crash" switch: the provider accepts the message, then we die before saving that fact (N times).
const crash = vi.hoisted(() => ({ afterAcceptedTimes: 0 }));
vi.mock('../src/services/providers', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/services/providers')>();
  return {
    ...real,
    sendToProvider: async (...args: Parameters<typeof real.sendToProvider>) => {
      const result = await real.sendToProvider(...args);
      if (result.outcome === 'accepted' && crash.afterAcceptedTimes > 0) {
        crash.afterAcceptedTimes -= 1;
        throw new Error('simulated crash: the provider accepted, but we died before saving it');
      }
      return result;
    },
  };
});

const STATE_TOKEN = createAuth(process.env.JWT_SECRET!).signToken({
  id: 'state-1', name: 'State Admin', role: 'state', district: null, centreId: null,
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let appServer: Server;
let providersServer: Server;
let appUrl = '';
let providersUrl = '';
let receiptUrl = '';

/** Healthy, fast providers. Each test starts from this and makes them as unreliable as it needs. */
function healthyProviders(): MockSettings {
  return {
    whatsapp: { failRate: 0, undeliveredRate: 0, offline: false },
    sms: { failRate: 0, undeliveredRate: 0, offline: false },
    timeoutRate: 0,
    hangMs: 700, // longer than PROVIDER_TIMEOUT_MS (300) in vitest.config.ts
    delayMinMs: 5,
    delayMaxMs: 25,
    receiptDelayMinMs: 30,
    receiptDelayMaxMs: 120,
    receiptRetryMs: 100,
    receiptUrl,
    receiptSecret: process.env.PROVIDER_WEBHOOK_SECRET!,
    partnerSecrets: {},
    partnerOnline: true,
  };
}
const providers = {} as MockSettings; // the live settings object the fake providers read on every request

function newCertNo(): string {
  const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return 'SP-' + Array.from(randomBytes(10), (byte) => base32[byte % 32]).join('');
}
let phoneCounter = 0;

function issued(certNo = newCertNo()) {
  return createEvent('certificate.issued', randomUUID(), {
    certificateId: randomUUID(), certNo, holderName: 'Asha Rani', phone: `98${String(++phoneCounter).padStart(8, '0')}`,
    candidateId: randomUUID(), courseId: randomUUID(), courseName: 'Welding Technician', batchId: randomUUID(),
    issuedAt: new Date().toISOString(), downloadUrl: `http://localhost:4002/certificates/${certNo}/download?token=t`,
  });
}

const deliverEvent = (event: ReturnType<typeof issued>) =>
  processEvent(db, event, { 'certificate.issued': handleCertificateIssued }, logger);

/** Queue `n` message jobs (one certificate.issued each). Returns their certificate numbers. */
async function queue(n: number): Promise<string[]> {
  const certNos: string[] = [];
  for (let i = 0; i < n; i++) {
    const event = issued();
    await deliverEvent(event);
    certNos.push(event.data.certNo);
  }
  return certNos;
}

async function waitUntilSettled(certNos: string[], timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await db.select().from(messages).where(inArray(messages.certNo, certNos));
    if (rows.every((row) => row.status === 'delivered' || row.status === 'failed')) return rows;
    await sleep(50);
  }
  throw new Error('messages did not settle in time');
}

/** Run a delivery worker until every message is delivered or failed, then stop it. */
async function deliverAll(certNos: string[], concurrency = 5) {
  const stop = startDeliveryWorker({ providersUrl, concurrency, idleMs: 20 });
  try {
    return await waitUntilSettled(certNos);
  } finally {
    await stop();
  }
}

/** What really reached the phones, according to the fake providers. */
async function sentToPhones(certNos: string[]) {
  await sleep(400); // give any (wrong) extra message time to show up before we count
  const sent = (await (await fetch(`${providersUrl}/admin/sent`)).json()) as {
    idempotencyKey: string; channel: string; providerMessageId: string;
  }[];
  return sent.filter((message) => certNos.includes(message.idempotencyKey.split(':')[0]));
}

/** Certificates that did NOT get exactly one message on the phone (should always be empty). */
async function notExactlyOne(certNos: string[]) {
  const sent = await sentToPhones(certNos);
  return certNos
    .map((certNo) => ({ certNo, count: sent.filter((m) => m.idempotencyKey.startsWith(`${certNo}:`)).length }))
    .filter(({ count }) => count !== 1);
}

async function attemptsOf(certNo: string) {
  const [message] = await db.select().from(messages).where(eq(messages.certNo, certNo));
  return db.select().from(messageAttempts).where(eq(messageAttempts.messageId, message.id)).orderBy(asc(messageAttempts.createdAt));
}

async function listen(app: { listen: (port: number) => Server }) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

beforeAll(async () => {
  await runMigrations();
  ({ server: appServer, url: appUrl } = await listen(createApp()));
  receiptUrl = `${appUrl}/webhooks/delivery`;
  Object.assign(providers, healthyProviders());
  ({ server: providersServer, url: providersUrl } = await listen(createProvidersApp(providers)));
});

beforeEach(() => {
  Object.assign(providers, healthyProviders());
  crash.afterAcceptedTimes = 0;
});

afterAll(async () => {
  for (const server of [appServer, providersServer]) {
    server.closeAllConnections();
    server.close();
  }
  await pool.end();
});

describe('Moment 4: unreliable WhatsApp', () => {
  it('75 certificates, WhatsApp failing 50% plus random timeouts: every phone gets exactly ONE message', async () => {
    providers.whatsapp.failRate = 0.5;
    providers.timeoutRate = 0.15;
    const certNos = await queue(75);

    const rows = await deliverAll(certNos);

    expect(rows.filter((row) => row.status !== 'delivered')).toEqual([]);
    expect(await notExactlyOne(certNos)).toEqual([]);
    expect(rows.some((row) => row.channel === 'sms')).toBe(true); // some needed the SMS fallback
    const timeouts = await db
      .select()
      .from(messageAttempts)
      .innerJoin(messages, eq(messages.id, messageAttempts.messageId))
      .where(and(inArray(messages.certNo, certNos), eq(messageAttempts.result, 'timeout')));
    expect(timeouts.length).toBeGreaterThan(0); // the timeouts really happened
  });

  it('WhatsApp fully offline: every message is delivered by SMS', async () => {
    await fetch(`${providersUrl}/admin/whatsapp/offline`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ offline: true }),
    });
    const certNos = await queue(5);

    const rows = await deliverAll(certNos);

    for (const row of rows) expect(row).toMatchObject({ status: 'delivered', channel: 'sms', whatsappAttempts: 3, smsAttempts: 1 });
    expect(await notExactlyOne(certNos)).toEqual([]);
    expect((await sentToPhones(certNos)).every((m) => m.channel === 'sms')).toBe(true);
  });
});

describe('exactly one message per certificate', () => {
  it('the same certificate.issued event delivered twice still gives one message job', async () => {
    const event = issued();
    expect(await deliverEvent(event)).toBe('processed');
    expect(await deliverEvent(event)).toBe('duplicate');
    await deliverEvent(issued(event.data.certNo)); // same certificate, different eventId: still no second job

    expect(await db.$count(messages, eq(messages.certNo, event.data.certNo))).toBe(1);
  });

  it('a timeout where the provider DID accept, then a retry: the idempotency key prevents a second message', async () => {
    providers.timeoutRate = 1; // every NEW send is accepted but answered too late; a repeated key is answered at once
    const [certNo] = await queue(1);

    const [row] = await deliverAll([certNo]);

    expect(row.status).toBe('delivered');
    const attempts = await attemptsOf(certNo);
    expect(attempts.slice(0, 2).map((a) => a.result)).toEqual(['timeout', 'accepted']);
    const onPhone = await sentToPhones([certNo]);
    expect(onPhone).toHaveLength(1);
    expect(onPhone[0].providerMessageId).toBe(attempts[1].providerMessageId); // the retry got the ORIGINAL message
  });
});

describe('worker crashes', () => {
  it('a worker stopped mid-batch, then a new one started: no duplicates and no gaps', async () => {
    providers.whatsapp.failRate = 0.3;
    providers.delayMinMs = 20;
    providers.delayMaxMs = 60;
    const certNos = await queue(30);
    const untouched = () => db.$count(messages, and(
      inArray(messages.certNo, certNos), eq(messages.whatsappAttempts, 0), eq(messages.smsAttempts, 0),
    ));

    const stopFirst = startDeliveryWorker({ providersUrl, concurrency: 2, idleMs: 20 });
    while ((await untouched()) > 20) await sleep(20); // let it get about a third of the way
    await stopFirst();
    expect(await untouched()).toBeGreaterThan(0); // it really stopped in the middle

    const rows = await deliverAll(certNos); // a brand-new worker finishes the job

    expect(rows.filter((row) => row.status !== 'delivered')).toEqual([]);
    expect(await notExactlyOne(certNos)).toEqual([]);
  });

  it('a crash right after the provider accepted (before we saved it) does not send twice', async () => {
    crash.afterAcceptedTimes = 5;
    const certNos = await queue(10);

    const rows = await deliverAll(certNos);

    expect(crash.afterAcceptedTimes).toBe(0); // the 5 crashes really happened
    expect(rows.filter((row) => row.status !== 'delivered')).toEqual([]);
    expect(await notExactlyOne(certNos)).toEqual([]);
  });
});

describe('receipts and fallbacks', () => {
  it('a WhatsApp "undelivered" receipt falls back to SMS', async () => {
    providers.whatsapp.undeliveredRate = 1;
    const certNos = await queue(3);

    const rows = await deliverAll(certNos);

    for (const row of rows) expect(row).toMatchObject({ status: 'delivered', channel: 'sms' });
    expect(await notExactlyOne(certNos)).toEqual([]); // the WhatsApp ones never reached the phone
    const results = (await attemptsOf(certNos[0])).map((a) => `${a.channel}:${a.result}`);
    expect(results).toEqual(['whatsapp:accepted', 'whatsapp:undelivered', 'sms:accepted', 'sms:delivered']);
  });

  it('no receipt within the deadline: falls back to SMS; the late WhatsApp receipt is kept but changes nothing', async () => {
    providers.receiptUrl = 'http://127.0.0.1:9/receipts-get-lost'; // receipts cannot reach us for now
    providers.receiptRetryMs = 300; // the provider keeps retrying its receipt for ~3s
    const [certNo] = await queue(1);

    expect(await processNextMessage(providersUrl)).toBe(true); // WhatsApp accepted it
    expect(await processNextMessage(providersUrl)).toBe(false); // nothing due: waiting for the receipt
    const afterDeadline = new Date(Date.now() + Number(process.env.RECEIPT_TIMEOUT_MS) + 1000);
    expect(await processNextMessage(providersUrl, afterDeadline)).toBe(true); // gave up waiting

    providers.receiptUrl = receiptUrl; // receipts get through again (including the late WhatsApp one)
    const [row] = await deliverAll([certNo]);
    expect(row).toMatchObject({ status: 'delivered', channel: 'sms' });
    const results = (await attemptsOf(certNo)).map((a) => `${a.channel}:${a.result}`);
    expect(results.slice(0, 3)).toEqual(['whatsapp:accepted', 'whatsapp:timeout', 'sms:accepted']);

    // The late WhatsApp receipt arrives: recorded in the history, ignored, and the message stays delivered by SMS.
    // (Its phone got the message twice: the price of falling back when a receipt is lost — see EXPLAIN.md.)
    let late;
    for (let i = 0; i < 50 && !late; i++, await sleep(100)) {
      late = (await attemptsOf(certNo)).find((a) => a.channel === 'whatsapp' && a.result === 'delivered');
    }
    expect(late?.error).toBe('late receipt for an earlier send, ignored');
    const [after] = await db.select().from(messages).where(eq(messages.certNo, certNo));
    expect(after).toMatchObject({ status: 'delivered', channel: 'sms' });
  });

  it('both providers offline: failed after 3 WhatsApp + 5 SMS tries, visible as stuck, traceable', async () => {
    providers.whatsapp.offline = true;
    providers.sms.offline = true;
    const [certNo] = await queue(1);

    const [row] = await deliverAll([certNo]);

    expect(row).toMatchObject({ status: 'failed', channel: 'sms', whatsappAttempts: 3, smsAttempts: 5 });
    const headers = { authorization: `Bearer ${STATE_TOKEN}` };
    const stuck = (await (await fetch(`${appUrl}/messages/stuck`, { headers })).json()) as { certNo: string }[];
    expect(stuck.map((m) => m.certNo)).toContain(certNo);
    const [traced] = (await (await fetch(`${appUrl}/messages?certNo=${certNo}`, { headers })).json()) as any[];
    expect(traced.attempts.map((a: any) => `${a.channel}:${a.result}`)).toEqual([
      ...Array(3).fill('whatsapp:failed'),
      ...Array(5).fill('sms:failed'),
    ]);
    expect((await fetch(`${appUrl}/messages/stuck`)).status).toBe(401); // state office only
  });

  it('the receipt webhook needs the shared secret; an unknown message id gets 404 (so the provider retries)', async () => {
    const post = (secret: string) =>
      fetch(`${appUrl}/webhooks/delivery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-provider-secret': secret },
        body: JSON.stringify({ providerMessageId: 'wa_unknown', status: 'delivered' }),
      });

    expect((await post('wrong-secret')).status).toBe(401);
    expect((await post(process.env.PROVIDER_WEBHOOK_SECRET!)).status).toBe(404);
  });
});
