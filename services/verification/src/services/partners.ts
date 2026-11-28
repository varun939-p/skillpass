// Partner API keys and "who checked what". We store only a sha256 hash of each key, so a database leak
// does not leak usable keys. Recorded checks decide who gets a webhook when a certificate changes later.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { CERT_NO_PATTERN } from '@skillpass/shared';
import { db } from '../db/client';
import { partnerChecks, partners, type Partner } from '../db/schema';

export function hashApiKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

export async function findPartnerByApiKey(apiKey: string | undefined): Promise<Partner | null> {
  if (!apiKey) return null;
  const [partner] = await db.select().from(partners).where(eq(partners.apiKeyHash, hashApiKey(apiKey)));
  return partner ?? null;
}

/** Remember (or refresh) that this partner checked these numbers. One INSERT for the whole list. */
export async function recordChecks(partnerId: string, certNos: string[]): Promise<void> {
  // Unique + well-formed only: one statement may not touch the same (partner, certNo) row twice.
  const unique = [...new Set(certNos)].filter((certNo) => CERT_NO_PATTERN.test(certNo));
  if (unique.length === 0) return;
  await db
    .insert(partnerChecks)
    .values(unique.map((certNo) => ({ partnerId, certNo })))
    .onConflictDoUpdate({ target: [partnerChecks.partnerId, partnerChecks.certNo], set: { lastCheckedAt: new Date() } });
}
