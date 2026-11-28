// Reading and cancelling certificates, plus the certificate.issued payload (shared by issuance and corrections).
// Cancelling locks the certificate row first, so it can never race with a name correction.
import { asc, eq } from 'drizzle-orm';
import { addToOutbox, createEvent, HttpError, type AuthUser, type CertificateIssuedData } from '@skillpass/shared';
import { db, type Tx } from '../db/client';
import { certificates, type Certificate } from '../db/schema';
import { logger } from '../logger';
import { downloadUrl } from './links';

export function issuedEventData(cert: Certificate): CertificateIssuedData {
  return {
    certificateId: cert.id,
    certNo: cert.certNo,
    holderName: cert.holderName,
    phone: cert.phone,
    candidateId: cert.candidateId,
    courseId: cert.courseId,
    courseName: cert.courseName,
    batchId: cert.batchId,
    issuedAt: cert.issuedAt.toISOString(),
    downloadUrl: downloadUrl(cert.certNo),
  };
}

/** Read the certificate with SELECT ... FOR UPDATE: other writers to it wait until we commit. */
export async function lockCertificate(tx: Tx, certNo: string): Promise<Certificate> {
  const [cert] = await tx.select().from(certificates).where(eq(certificates.certNo, certNo)).for('update');
  if (!cert) throw new HttpError(404, 'Certificate not found');
  return cert;
}

export async function findCertificate(certNo: string): Promise<Certificate> {
  const [cert] = await db.select().from(certificates).where(eq(certificates.certNo, certNo));
  if (!cert) throw new HttpError(404, 'Certificate not found');
  return cert;
}

/** All certificates, or only one batch's, without phone numbers (the list is for the state's screen). */
export async function listCertificates(batchId?: string) {
  return db
    .select({
      certNo: certificates.certNo,
      holderName: certificates.holderName,
      courseName: certificates.courseName,
      batchId: certificates.batchId,
      status: certificates.status,
      replacedBy: certificates.replacedBy,
      issuedAt: certificates.issuedAt,
    })
    .from(certificates)
    .where(batchId ? eq(certificates.batchId, batchId) : undefined)
    .orderBy(asc(certificates.holderName));
}

/** Cancel a valid certificate for good and announce it with certificate.revoked (same transaction). */
export async function cancelCertificate(user: AuthUser, certNo: string, reason: string) {
  const result = await db.transaction(async (tx) => {
    const cert = await lockCertificate(tx, certNo);
    if (cert.status !== 'valid') throw new HttpError(409, `Certificate is already ${cert.status}`);

    await tx.update(certificates).set({ status: 'cancelled', cancelReason: reason }).where(eq(certificates.id, cert.id));
    await addToOutbox(tx, createEvent('certificate.revoked', cert.id, {
      certificateId: cert.id,
      certNo,
      reason,
      revokedAt: new Date().toISOString(),
    }));
    return { certNo, status: 'cancelled' as const };
  });
  logger.info({ certNo, cancelledBy: user.id }, 'certificate cancelled');
  return result;
}
