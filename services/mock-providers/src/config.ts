// Reads and checks the mock providers' settings from environment variables, once, at startup.
// The partner secrets must match the ones the verification service signs with (docker-compose.yml shares them).
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().default(4005),
  ACME_WEBHOOK_SECRET: z.string().min(16),
  GLOBEX_WEBHOOK_SECRET: z.string().min(16),
  // "true" starts the fake partner offline (answers 503), to show that webhooks are retried later.
  PARTNER_WEBHOOK_OFFLINE: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
});

export const config = envSchema.parse(process.env);

/** Webhook secret per demo partner id (the id is the last part of the webhook URL). */
export const partnerSecrets: Record<string, string> = {
  'partner-acme': config.ACME_WEBHOOK_SECRET,
  'partner-globex': config.GLOBEX_WEBHOOK_SECRET,
};
