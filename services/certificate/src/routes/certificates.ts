// Certificate endpoints: list and cancel (state user), and the holder's download page (needs the link token).
// Routes only check input (zod) and roles; the logic lives in src/services/.
import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '@skillpass/shared';
import { currentUser, requireRole } from '../auth';
import { CERT_NO_PATTERN } from '../services/cert-no';
import { cancelCertificate, findCertificate, listCertificates } from '../services/certificates';
import { isValidCertificateToken } from '../services/links';
import { renderCertificateHtml } from '../services/render';

export const certificatesRouter = Router();

const certNoParams = z.object({ certNo: z.string().regex(CERT_NO_PATTERN, 'Invalid certificate number') });

certificatesRouter.get('/certificates', requireRole('state'), async (req, res) => {
  const { batchId } = z.object({ batchId: z.uuid('Invalid batch id').optional() }).parse(req.query);
  res.json(await listCertificates(batchId));
});

certificatesRouter.post('/certificates/:certNo/cancel', requireRole('state'), async (req, res) => {
  const { certNo } = certNoParams.parse(req.params);
  const { reason } = z.object({ reason: z.string().trim().min(1, 'A reason is required') }).parse(req.body);
  res.json(await cancelCertificate(currentUser(req), certNo, reason));
});

// Public, but only with the token from the holder's link. The token is checked BEFORE looking anything up,
// so a wrong token reveals nothing (not even whether the certificate exists).
certificatesRouter.get('/certificates/:certNo/download', async (req, res) => {
  const { certNo } = certNoParams.parse(req.params);
  const { token } = z.object({ token: z.string().optional() }).parse(req.query);
  if (!isValidCertificateToken(certNo, token)) throw new HttpError(403, 'Invalid or missing download token');

  const cert = await findCertificate(certNo);
  res.type('html').send(await renderCertificateHtml(cert));
});
