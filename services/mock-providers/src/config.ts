// Reads the mock providers' settings from environment variables (with demo defaults) and checks them with zod.
// The secrets must match the ones the other services use; docker-compose.yml shares them with YAML anchors.
import { z } from 'zod';
import type { MockSettings } from './settings';

const rate = z.coerce.number().min(0).max(1);
const ms = z.coerce.number().int().min(0);
const flag = z.enum(['true', 'false']).default('false').transform((value) => value === 'true');

const envSchema = z.object({
  PORT: z.coerce.number().int().default(4005),
  WHATSAPP_FAIL_RATE: rate.default(0),
  SMS_FAIL_RATE: rate.default(0),
  WHATSAPP_UNDELIVERED_RATE: rate.default(0),
  SMS_UNDELIVERED_RATE: rate.default(0),
  WHATSAPP_OFFLINE: flag,
  SMS_OFFLINE: flag,
  TIMEOUT_RATE: rate.default(0),
  TIMEOUT_HANG_MS: ms.default(5000), // longer than notification's 3s timeout
  DELAY_MIN_MS: ms.default(50),
  DELAY_MAX_MS: ms.default(300),
  RECEIPT_DELAY_MIN_MS: ms.default(1000),
  RECEIPT_DELAY_MAX_MS: ms.default(10_000),
  NOTIFICATION_WEBHOOK_URL: z.url().default('http://localhost:4003/webhooks/delivery'),
  PROVIDER_WEBHOOK_SECRET: z.string().min(16),
  ACME_WEBHOOK_SECRET: z.string().min(16),
  GLOBEX_WEBHOOK_SECRET: z.string().min(16),
  PARTNER_WEBHOOK_OFFLINE: flag, // "true" starts the fake partner offline (answers 503)
});

export const config = envSchema.parse(process.env);

export function settingsFromEnv(): MockSettings {
  return {
    whatsapp: { failRate: config.WHATSAPP_FAIL_RATE, undeliveredRate: config.WHATSAPP_UNDELIVERED_RATE, offline: config.WHATSAPP_OFFLINE },
    sms: { failRate: config.SMS_FAIL_RATE, undeliveredRate: config.SMS_UNDELIVERED_RATE, offline: config.SMS_OFFLINE },
    timeoutRate: config.TIMEOUT_RATE,
    hangMs: config.TIMEOUT_HANG_MS,
    delayMinMs: config.DELAY_MIN_MS,
    delayMaxMs: config.DELAY_MAX_MS,
    receiptDelayMinMs: config.RECEIPT_DELAY_MIN_MS,
    receiptDelayMaxMs: config.RECEIPT_DELAY_MAX_MS,
    receiptRetryMs: 2000,
    receiptUrl: config.NOTIFICATION_WEBHOOK_URL,
    receiptSecret: config.PROVIDER_WEBHOOK_SECRET,
    partnerSecrets: { 'partner-acme': config.ACME_WEBHOOK_SECRET, 'partner-globex': config.GLOBEX_WEBHOOK_SECRET },
    partnerOnline: !config.PARTNER_WEBHOOK_OFFLINE,
  };
}
