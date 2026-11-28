// Name-correction endpoints: the holder requests one (with the token from their link), the state user decides.
// Routes only check input (zod) and roles; the logic lives in src/services/corrections.ts.
import { Router } from 'express';
import { z } from 'zod';
import { currentUser, requireRole } from '../auth';
import { CERT_NO_PATTERN } from '../services/cert-no';
import { decideCorrection, listPendingCorrections, requestCorrection } from '../services/corrections';

export const correctionsRouter = Router();

const requestBody = z.object({
  certNo: z.string().regex(CERT_NO_PATTERN, 'Invalid certificate number'),
  requestedName: z.string().trim().min(2, 'Name is too short').max(100, 'Name is too long'),
  reason: z.string().trim().min(1, 'A reason is required'),
  token: z.string().min(1, 'Token is required'),
});

const decisionBody = z
  .object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().min(1).optional(),
  })
  .refine((body) => body.decision === 'approve' || body.reason, {
    message: 'A reason is required to reject a correction',
    path: ['reason'],
  });

// Public: the token in the body proves the caller owns the certificate.
correctionsRouter.post('/corrections', async (req, res) => {
  res.status(201).json(await requestCorrection(requestBody.parse(req.body)));
});

correctionsRouter.get('/corrections', requireRole('state'), async (_req, res) => {
  res.json(await listPendingCorrections());
});

correctionsRouter.post('/corrections/:id/decision', requireRole('state'), async (req, res) => {
  const { id } = z.object({ id: z.uuid('Invalid correction id') }).parse(req.params);
  const { decision, reason } = decisionBody.parse(req.body);
  res.json(await decideCorrection(currentUser(req), id, decision, reason));
});
