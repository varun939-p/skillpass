// The holder's personal links. token = HMAC-SHA256(CERT_LINK_SECRET, certNo): only we can make it, and it is
// in the link the holder receives, so having it proves the certificate is theirs (download, name correction).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config';

export function certificateToken(certNo: string): string {
  return createHmac('sha256', config.CERT_LINK_SECRET).update(certNo).digest('base64url');
}

export function isValidCertificateToken(certNo: string, token: string | undefined): boolean {
  if (!token) return false;
  const expected = Buffer.from(certificateToken(certNo));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected); // constant-time compare
}

export function downloadUrl(certNo: string): string {
  return `${config.PUBLIC_CERTIFICATE_URL}/certificates/${certNo}/download?token=${certificateToken(certNo)}`;
}

/** The public verify link printed in the QR code. */
export function verifyUrl(certNo: string): string {
  return `${config.PUBLIC_VERIFY_URL}/verify/${certNo}`;
}
