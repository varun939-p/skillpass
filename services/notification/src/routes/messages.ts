// Tracing endpoints for the state office: GET /messages?certNo=… (one message with its full history)
// and GET /messages/stuck (messages that failed on WhatsApp and SMS and need a human).
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth';
import { findMessages, listStuckMessages } from '../services/messages';

export const messagesRouter = Router();

messagesRouter.get('/messages', requireRole('state'), async (req, res) => {
  const { certNo } = z.object({ certNo: z.string().trim().min(1).optional() }).parse(req.query);
  res.json(await findMessages(certNo));
});

messagesRouter.get('/messages/stuck', requireRole('state'), async (_req, res) => {
  res.json(await listStuckMessages());
});
