// Batch endpoints: create, upload CSV, submit, read, officer queue, decisions and overrides.
// Routes only check input (zod) and roles; the logic lives in services/batches.ts and services/decisions.ts.
import express, { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '@skillpass/shared';
import { ANY_ROLE, currentUser, requireRole } from '../auth';
import { createBatch, getBatchDetails, listQueue, replaceCandidates, submitBatch } from '../services/batches';
import { decide, overrideCandidate } from '../services/decisions';

export const batchesRouter = Router();

const batchParams = z.object({ id: z.uuid('Invalid batch id') });
const candidateParams = batchParams.extend({ cid: z.uuid('Invalid candidate id') });

const decisionBody = z
  .object({
    decision: z.enum(['approve', 'reject', 'return']),
    reason: z.string().trim().min(1).optional(),
  })
  .refine((body) => body.decision === 'approve' || body.reason, {
    message: 'A reason is required to reject or return a batch',
    path: ['reason'],
  });

batchesRouter.post('/batches', requireRole('centre'), async (req, res) => {
  const { courseId } = z.object({ courseId: z.uuid('Invalid course id') }).parse(req.body);
  res.status(201).json(await createBatch(currentUser(req), courseId));
});

// The body is the raw CSV text, so this route reads text/csv instead of JSON.
batchesRouter.post(
  '/batches/:id/candidates',
  requireRole('centre'),
  express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }),
  async (req, res) => {
    const { id } = batchParams.parse(req.params);
    if (typeof req.body !== 'string') throw new HttpError(400, 'Send the CSV as the body with Content-Type: text/csv');

    const result = await replaceCandidates(currentUser(req), id, req.body);
    if (!result.ok) {
      res.status(400).json({ error: 'CSV has errors. Nothing was saved.', errors: result.errors });
      return;
    }
    res.json({ saved: result.rows.length });
  },
);

batchesRouter.post('/batches/:id/submit', requireRole('centre'), async (req, res) => {
  const { id } = batchParams.parse(req.params);
  res.json(await submitBatch(currentUser(req), id));
});

batchesRouter.get('/batches/:id', requireRole(...ANY_ROLE), async (req, res) => {
  const { id } = batchParams.parse(req.params);
  res.json(await getBatchDetails(currentUser(req), id));
});

batchesRouter.get('/queue', requireRole('district_officer', 'state'), async (req, res) => {
  res.json(await listQueue(currentUser(req)));
});

batchesRouter.post('/batches/:id/decision', requireRole('district_officer', 'state'), async (req, res) => {
  const { id } = batchParams.parse(req.params);
  const { decision, reason } = decisionBody.parse(req.body);
  res.json(await decide(currentUser(req), id, decision, reason));
});

batchesRouter.post('/batches/:id/candidates/:cid/override', requireRole('state'), async (req, res) => {
  const { id, cid } = candidateParams.parse(req.params);
  const { reason } = z.object({ reason: z.string().trim().min(1, 'A reason is required') }).parse(req.body);
  res.json(await overrideCandidate(currentUser(req), id, cid, reason));
});
