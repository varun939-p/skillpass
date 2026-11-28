// GET /verify/:certNo — public, no login: anyone (an employer, the QR code on a certificate) can check a number.
// Always answers 200 with a status: valid | cancelled | replaced | not_found.
import { Router } from 'express';
import type { Redis } from 'ioredis';
import { verifyOne } from '../services/lookup';

export function verifyRouter(redis: Redis): Router {
  const router = Router();
  router.get('/verify/:certNo', async (req, res) => {
    res.json(await verifyOne(redis, req.params.certNo));
  });
  return router;
}
