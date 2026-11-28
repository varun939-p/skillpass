// Message jobs: the certificate.issued handler only QUEUES a job (no provider call, so slow providers never hold
// up the event flow); the delivery worker sends it later. Also the read queries for tracing a message end to end.
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type { CertificateIssuedData, EventEnvelope, Tx } from '@skillpass/shared';
import { db } from '../db/client';
import { messageAttempts, messages } from '../db/schema';
import { logger } from '../logger';

export function messageText(data: CertificateIssuedData): string {
  return `Hello ${data.holderName}, your SkillPass certificate ${data.certNo} for ${data.courseName} is ready. Download it here: ${data.downloadUrl}`;
}

/** Consumer handler: one job per certificate. ON CONFLICT (certNo) DO NOTHING makes a repeated event harmless. */
export async function handleCertificateIssued(event: EventEnvelope<'certificate.issued'>, tx: Tx): Promise<void> {
  const inserted = await tx
    .insert(messages)
    .values({ certNo: event.data.certNo, phone: event.data.phone, text: messageText(event.data), traceId: event.traceId })
    .onConflictDoNothing({ target: messages.certNo })
    .returning({ id: messages.id });
  if (inserted.length > 0) logger.info({ certNo: event.data.certNo }, 'message queued');
}

/** One certificate's message with every attempt and receipt (oldest first); or the 50 newest messages. */
export async function findMessages(certNo?: string) {
  if (!certNo) return db.select().from(messages).orderBy(desc(messages.createdAt)).limit(50);

  const found = await db.select().from(messages).where(eq(messages.certNo, certNo));
  const attempts = await db
    .select()
    .from(messageAttempts)
    .where(inArray(messageAttempts.messageId, found.map((message) => message.id)))
    .orderBy(asc(messageAttempts.createdAt));
  return found.map((message) => ({ ...message, attempts: attempts.filter((a) => a.messageId === message.id) }));
}

/** Messages that could not be delivered by WhatsApp nor SMS: the state office follows these up by hand. */
export async function listStuckMessages() {
  return db.select().from(messages).where(eq(messages.status, 'failed')).orderBy(asc(messages.updatedAt));
}
