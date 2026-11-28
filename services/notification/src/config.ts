// Reads and checks the notification service's settings from environment variables, once, at startup.
// The timing values have production defaults; the tests make them much shorter.
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().default(4003),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'), // same secret as workflow
  PROVIDERS_URL: z.url().default('http://localhost:4005'), // the (mock) WhatsApp/SMS providers
  PROVIDER_WEBHOOK_SECRET: z.string().min(16), // providers send it with every delivery receipt
  PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1).default(3000), // give up on a provider answer after 3s
  RECEIPT_TIMEOUT_MS: z.coerce.number().int().min(1).default(60_000), // no receipt in 60s = treat as failed
  BACKOFF_BASE_MS: z.coerce.number().int().min(1).default(1000), // retry waits: 1s, 2s, 4s, ...
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(4), // delivery loops running side by side
});

export const config = envSchema.parse(process.env);
