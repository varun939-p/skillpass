// Workflow service tests against a real Postgres (the workflow_test database, see vitest.config.ts).
// They drive the HTTP API exactly like a client would: log in, upload CSV, submit, decide.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BatchApprovedData } from '@skillpass/shared';
import { createApp } from '../src/app';
import { db, pool } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { courses, outbox, ruleVersions, users } from '../src/db/schema';
import { seedDemoData } from '../src/db/seed';

const HEADER = 'name,phone,attendancePct,marks,practicalPassed';
// Under rule v1 (75% attendance, 40 marks): Asha and Meena qualify, Ravi does not (attendance 62%).
const GOOD_CSV = [
  HEADER,
  'Asha Rani,9876543210,90,72,yes',
  'Ravi Kumar,9876543211,62,55,yes',
  'Meena Devi,9876543212,80,45,no',
].join('\n');

const CENTRE = 'centre-hyd-1';
const HYD_1 = 'officer-hyd-1';
const HYD_2 = 'officer-hyd-2';
const WARANGAL = 'officer-wgl-1';
const STATE = 'state-1';

let server: Server;
let baseUrl = '';
const tokens: Record<string, string> = {};
let weldingId = '';
let electricianId = '';

/** Call the API as a demo user. `body` is whatever JSON came back. */
async function api(method: string, path: string, opts: { as?: string; json?: unknown; csv?: string } = {}) {
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (opts.as) headers.authorization = `Bearer ${tokens[opts.as]}`;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  if (opts.csv !== undefined) {
    headers['content-type'] = 'text/csv';
    body = opts.csv;
  }
  const res = await fetch(baseUrl + path, { method, headers, body });
  return { status: res.status, body: (await res.json()) as any }; // tests read the JSON freely
}

async function createBatch(courseId: string): Promise<string> {
  const res = await api('POST', '/batches', { as: CENTRE, json: { courseId } });
  expect(res.status).toBe(201);
  return res.body.id;
}

async function submittedBatch(courseId: string, csv = GOOD_CSV): Promise<string> {
  const batchId = await createBatch(courseId);
  expect((await api('POST', `/batches/${batchId}/candidates`, { as: CENTRE, csv })).status).toBe(200);
  expect((await api('POST', `/batches/${batchId}/submit`, { as: CENTRE })).status).toBe(200);
  return batchId;
}

function decide(batchId: string, as: string, json: { decision: string; reason?: string }) {
  return api('POST', `/batches/${batchId}/decision`, { as, json });
}

function eventsFor(type: string, batchId: string) {
  return db
    .select()
    .from(outbox)
    .where(and(eq(outbox.type, type), sql`${outbox.event}->>'aggregateId' = ${batchId}`));
}

beforeAll(async () => {
  await runMigrations();
  await seedDemoData();

  server = createApp().listen(0); // port 0 = any free port
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const userId of [CENTRE, HYD_1, HYD_2, WARANGAL, STATE]) {
    const res = await api('POST', '/auth/demo-login', { json: { userId } });
    tokens[userId] = res.body.token;
  }
  const all = await db.select().from(courses);
  weldingId = all.find((c) => c.code === 'WELD-101')!.id;
  electricianId = all.find((c) => c.code === 'ELEC-101')!.id;
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await pool.end();
});

describe('seed', () => {
  it('is safe to run twice', async () => {
    await seedDemoData(); // second run (the first ran in beforeAll)
    expect(await db.$count(users)).toBe(5);
    expect(await db.$count(courses)).toBe(2);
    expect(await db.$count(ruleVersions)).toBe(2); // v1 for each course, not duplicated
  });
});

describe('Moment 1: all-or-nothing CSV upload', () => {
  it('a CSV with 2 bad rows returns the exact error list and saves 0 candidates', async () => {
    const batchId = await createBatch(weldingId);
    const badCsv = [
      HEADER,
      'Asha Rani,9876543210,90,72,yes', // line 2: fine
      'Ravi Kumar,12345,62,55,yes', // line 3: phone too short
      'Meena Devi,9876543212,abc,45,maybe', // line 4: attendance not a number, practical not yes/no
    ].join('\n');

    const res = await api('POST', `/batches/${batchId}/candidates`, { as: CENTRE, csv: badCsv });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      { row: 3, field: 'phone', message: 'Must be 10-15 digits, optional leading +' },
      { row: 4, field: 'attendancePct', message: 'Must be a number' },
      { row: 4, field: 'practicalPassed', message: 'Must be yes or no' },
    ]);
    const batch = await api('GET', `/batches/${batchId}`, { as: CENTRE });
    expect(batch.body.candidates).toEqual([]);
  });

  it('a bad re-upload leaves the previously saved candidates untouched', async () => {
    const batchId = await createBatch(weldingId);
    await api('POST', `/batches/${batchId}/candidates`, { as: CENTRE, csv: GOOD_CSV });

    const res = await api('POST', `/batches/${batchId}/candidates`, { as: CENTRE, csv: `${HEADER}\nOnly One,123,1,1,yes` });

    expect(res.status).toBe(400);
    const batch = await api('GET', `/batches/${batchId}`, { as: CENTRE });
    expect(batch.body.candidates.map((c: { name: string }) => c.name)).toEqual(['Asha Rani', 'Meena Devi', 'Ravi Kumar']);
  });
});

describe('Moment 2: versioned rules', () => {
  it('raising the pass mark creates v2; a submitted batch keeps v1, a new batch uses v2', async () => {
    const oldBatchId = await submittedBatch(electricianId);

    const ruleRes = await api('PUT', `/courses/${electricianId}/rules`, {
      as: STATE,
      json: { minAttendancePct: 75, minMarks: 50, requiresPractical: false },
    });
    expect(ruleRes.status).toBe(201);
    expect(ruleRes.body.version).toBe(2);

    const newBatchId = await submittedBatch(electricianId);
    const oldBatch = (await api('GET', `/batches/${oldBatchId}`, { as: STATE })).body;
    const newBatch = (await api('GET', `/batches/${newBatchId}`, { as: STATE })).body;

    expect(oldBatch.ruleVersion).toMatchObject({ version: 1, minMarks: 40 });
    expect(newBatch.ruleVersion).toMatchObject({ version: 2, minMarks: 50 });

    // Meena has 45 marks: she passes under v1 but not under v2.
    const meena = (batch: { candidates: { name: string }[] }) => batch.candidates.find((c) => c.name === 'Meena Devi');
    expect(meena(oldBatch)).toMatchObject({ qualified: true, reason: null });
    expect(meena(newBatch)).toMatchObject({ qualified: false, reason: 'marks 45 < 50' });

    const history = await api('GET', `/courses/${electricianId}/rules`, { as: CENTRE });
    expect(history.body.map((r: { version: number; minMarks: number }) => [r.version, r.minMarks])).toEqual([[1, 40], [2, 50]]);
    const ruleEvents = await db.select().from(outbox).where(eq(outbox.type, 'rule.changed'));
    expect(ruleEvents).toHaveLength(1);
  });
});

describe('Moment 3: concurrent-safe approvals', () => {
  it('two officers approving at the same moment move the batch forward exactly once', async () => {
    const batchId = await submittedBatch(weldingId);

    const both = await Promise.all([
      decide(batchId, HYD_1, { decision: 'approve' }),
      decide(batchId, HYD_2, { decision: 'approve' }),
    ]);

    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const batch = (await api('GET', `/batches/${batchId}`, { as: STATE })).body;
    expect(batch.status).toBe('district_approved');
    expect(batch.approvals).toHaveLength(2);

    // The state user double-clicks "approve": exactly one wins, exactly one batch.approved event.
    const twice = await Promise.all([
      decide(batchId, STATE, { decision: 'approve' }),
      decide(batchId, STATE, { decision: 'approve' }),
    ]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);

    const events = await eventsFor('batch.approved', batchId);
    expect(events).toHaveLength(1);
    const data = events[0].event.data as BatchApprovedData;
    expect(data).toMatchObject({ batchId, courseId: weldingId, courseName: 'Welding Technician', approvedBy: STATE });
    expect(data.qualifiedCandidates.map((c) => c.name).sort()).toEqual(['Asha Rani', 'Meena Devi']);
  });

  it('the same officer approving twice is rejected', async () => {
    const batchId = await submittedBatch(weldingId);

    expect((await decide(batchId, HYD_1, { decision: 'approve' })).status).toBe(200);
    const again = await decide(batchId, HYD_1, { decision: 'approve' });

    expect(again.status).toBe(409);
    expect(again.body.error).toBe('You have already decided on this batch');
  });

  it('an officer from another district gets 403', async () => {
    const batchId = await submittedBatch(weldingId);

    const res = await decide(batchId, WARANGAL, { decision: 'approve' });

    expect(res.status).toBe(403);
    expect((await api('GET', `/batches/${batchId}`, { as: WARANGAL })).status).toBe(403);
  });
});

describe('queue, return and override', () => {
  it('the queue shows each officer only the batches waiting for them', async () => {
    const batchId = await submittedBatch(weldingId);
    const inQueue = async (userId: string) =>
      (await api('GET', '/queue', { as: userId })).body.some((b: { id: string }) => b.id === batchId);

    expect(await inQueue(HYD_1)).toBe(true);
    expect(await inQueue(WARANGAL)).toBe(false);
    await decide(batchId, HYD_1, { decision: 'approve' });
    expect(await inQueue(HYD_1)).toBe(false); // already decided
    expect(await inQueue(HYD_2)).toBe(true);
    await decide(batchId, HYD_2, { decision: 'approve' });
    expect(await inQueue(STATE)).toBe(true);
  });

  it('a returned batch can be fixed, resubmitted and needs fresh approvals (new round)', async () => {
    const batchId = await submittedBatch(weldingId);

    expect((await decide(batchId, HYD_1, { decision: 'return' })).status).toBe(400); // reason missing
    expect((await decide(batchId, HYD_1, { decision: 'approve' })).status).toBe(200);
    const returned = await decide(batchId, HYD_2, { decision: 'return', reason: 'Fix phone numbers' });
    expect(returned.body.status).toBe('returned');
    expect(await eventsFor('batch.returned', batchId)).toHaveLength(1);

    await api('POST', `/batches/${batchId}/candidates`, { as: CENTRE, csv: GOOD_CSV });
    const resubmit = await api('POST', `/batches/${batchId}/submit`, { as: CENTRE });
    expect(resubmit.body.round).toBe(2);

    // HYD_1's approval from round 1 no longer counts, and HYD_1 may decide again in round 2.
    expect((await decide(batchId, HYD_1, { decision: 'approve' })).body.status).toBe('submitted');
    expect((await decide(batchId, HYD_2, { decision: 'approve' })).body.status).toBe('district_approved');
  });

  it('the state can qualify a failing candidate with a reason; they are then in batch.approved', async () => {
    const batchId = await submittedBatch(weldingId);
    await decide(batchId, HYD_1, { decision: 'approve' });
    await decide(batchId, HYD_2, { decision: 'approve' });
    const batch = (await api('GET', `/batches/${batchId}`, { as: STATE })).body;
    const ravi = batch.candidates.find((c: { name: string }) => c.name === 'Ravi Kumar');
    const overridePath = `/batches/${batchId}/candidates/${ravi.id}/override`;

    expect((await api('POST', overridePath, { as: HYD_1, json: { reason: 'x' } })).status).toBe(403);
    const res = await api('POST', overridePath, { as: STATE, json: { reason: 'Medical leave, verified' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ qualified: true, overrideBy: STATE, overrideReason: 'Medical leave, verified' });

    await decide(batchId, STATE, { decision: 'approve' });
    const [event] = await eventsFor('batch.approved', batchId);
    expect((event.event.data as BatchApprovedData).qualifiedCandidates).toHaveLength(3);
  });
});
