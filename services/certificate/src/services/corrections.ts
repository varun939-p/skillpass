// Name corrections: the holder asks (proving ownership with the token from their link), a state user decides.
// Approving swaps the certificate in ONE transaction: old → replaced, new valid copy with the corrected name.
import { eq } from 'drizzle-orm';
import { addToOutbox, createEvent, HttpError, type AuthUser } from '@skillpass/shared';
import { db } from '../db/client';
import { certificates, corrections } from '../db/schema';
import { logger } from '../logger';
import { newCertNo } from './cert-no';
import { findCertificate, issuedEventData, lockCertificate } from './certificates';
import { isValidCertificateToken } from './links';

export interface CorrectionRequest {
  certNo: string;
  requestedName: string;
  reason: string;
  token: string;
}

export async function requestCorrection(input: CorrectionRequest) {
  if (!isValidCertificateToken(input.certNo, input.token)) throw new HttpError(403, 'Invalid token for this certificate');
  const cert = await findCertificate(input.certNo);
  if (cert.status !== 'valid') throw new HttpError(409, `Certificate is ${cert.status}`);
  if (cert.holderName === input.requestedName) throw new HttpError(400, 'The requested name is the same as the current one');

  const [correction] = await db
    .insert(corrections)
    .values({ certNo: input.certNo, requestedName: input.requestedName, reason: input.reason })
    .returning();
  logger.info({ correctionId: correction.id, certNo: input.certNo }, 'name correction requested');
  return { id: correction.id, status: correction.status };
}

/** Pending requests with the current name next to the requested one, for the state user's screen. */
export async function listPendingCorrections() {
  return db
    .select({
      id: corrections.id,
      certNo: corrections.certNo,
      currentName: certificates.holderName,
      requestedName: corrections.requestedName,
      reason: corrections.reason,
      createdAt: corrections.createdAt,
    })
    .from(corrections)
    .innerJoin(certificates, eq(certificates.certNo, corrections.certNo))
    .where(eq(corrections.status, 'pending'));
}

export async function decideCorrection(user: AuthUser, correctionId: string, decision: 'approve' | 'reject', reason?: string) {
  const result = await db.transaction(async (tx) => {
    const [correction] = await tx.select().from(corrections).where(eq(corrections.id, correctionId)).for('update');
    if (!correction) throw new HttpError(404, 'Correction not found');
    if (correction.status !== 'pending') throw new HttpError(409, `Correction is already ${correction.status}`);
    const decided = { decidedBy: user.id, decidedAt: new Date(), decisionReason: reason ?? null };

    if (decision === 'reject') {
      await tx.update(corrections).set({ status: 'rejected', ...decided }).where(eq(corrections.id, correctionId));
      return { correctionId, status: 'rejected' as const };
    }

    const old = await lockCertificate(tx, correction.certNo);
    if (old.status !== 'valid') throw new HttpError(409, `Certificate is ${old.status}`);
    const certNo = newCertNo();

    // 1. Retire the old certificate FIRST: the database allows only one valid certificate per course + phone.
    await tx.update(certificates).set({ status: 'replaced', replacedBy: certNo }).where(eq(certificates.id, old.id));
    // 2. The new certificate: same person, course and batch, corrected name, next edition.
    const [created] = await tx
      .insert(certificates)
      .values({
        certNo,
        batchId: old.batchId,
        candidateId: old.candidateId,
        edition: old.edition + 1,
        courseId: old.courseId,
        courseName: old.courseName,
        holderName: correction.requestedName,
        phone: old.phone,
        ruleVersionId: old.ruleVersionId,
      })
      .returning();
    await tx.update(corrections).set({ status: 'approved', ...decided }).where(eq(corrections.id, correctionId));

    // 3. Both events in the same transaction.
    await addToOutbox(tx, createEvent('certificate.replaced', old.id, {
      oldCertNo: old.certNo,
      newCertNo: certNo,
      reason: correction.reason,
      replacedAt: new Date().toISOString(),
    }));
    await addToOutbox(tx, createEvent('certificate.issued', created.id, issuedEventData(created)));
    return { correctionId, status: 'approved' as const, oldCertNo: old.certNo, newCertNo: certNo };
  });

  logger.info({ ...result, decidedBy: user.id }, 'name correction decided');
  return result;
}
