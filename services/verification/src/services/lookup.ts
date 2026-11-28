// Answers "is this certificate real?" from our own read model. One number: Redis cache first, then Postgres.
// Many numbers (partners): ONE SQL query for all of them. Every number gets an answer, not_found included.
import { eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CERT_NO_PATTERN } from '@skillpass/shared';
import { db } from '../db/client';
import { verifications, type Verification } from '../db/schema';
import { cacheAnswer, readCachedAnswer } from './cache';

export interface VerifyAnswer {
  certNo: string;
  status: 'valid' | 'cancelled' | 'replaced' | 'not_found';
  holderName: string | null;
  courseName: string | null;
  issuedAt: string | null;
  replacedBy: string | null;
}

/** People type numbers in lowercase or with spaces; "sp-7kq2m6xa4b " means "SP-7KQ2M6XA4B". */
export function normalizeCertNo(certNo: string): string {
  return certNo.trim().toUpperCase();
}

function toAnswer(certNo: string, row: Verification | undefined): VerifyAnswer {
  if (!row) return { certNo, status: 'not_found', holderName: null, courseName: null, issuedAt: null, replacedBy: null };
  return {
    certNo,
    status: row.status,
    holderName: row.holderName,
    courseName: row.courseName,
    issuedAt: row.issuedAt?.toISOString() ?? null,
    replacedBy: row.replacedBy,
  };
}

export async function verifyOne(redis: Redis, rawCertNo: string): Promise<VerifyAnswer> {
  const certNo = normalizeCertNo(rawCertNo);
  if (!CERT_NO_PATTERN.test(certNo)) return toAnswer(certNo, undefined); // not even the right format

  const cached = await readCachedAnswer(redis, certNo); // null when missing OR when Redis is down
  if (cached) return cached;

  const [row] = await db.select().from(verifications).where(eq(verifications.certNo, certNo));
  const answer = toAnswer(certNo, row);
  await cacheAnswer(redis, answer);
  return answer;
}

export async function verifyMany(rawCertNos: string[]): Promise<VerifyAnswer[]> {
  const certNos = rawCertNos.map(normalizeCertNo);
  // sql.param() sends the whole list as ONE array parameter: WHERE cert_no = ANY($1::text[])
  const rows = await db
    .select()
    .from(verifications)
    .where(sql`${verifications.certNo} = ANY(${sql.param(certNos)}::text[])`);

  const byCertNo = new Map(rows.map((row) => [row.certNo, row]));
  return certNos.map((certNo) => toAnswer(certNo, byCertNo.get(certNo)));
}
