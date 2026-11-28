// Reads and checks the verification service's settings from environment variables, once, at startup.
// Note what is NOT here: no URL of any other SkillPass service. Verification depends only on its own DB (+ Redis).
import { z } from 'zod';

const secret = (name: string) => z.string().min(16, `${name} must be at least 16 characters`);

const envSchema = z.object({
  PORT: z.coerce.number().int().default(4004),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  MOCK_PROVIDERS_URL: z.url().default('http://localhost:4005'), // where the demo partners receive webhooks
  ACME_API_KEY: secret('ACME_API_KEY'),
  ACME_WEBHOOK_SECRET: secret('ACME_WEBHOOK_SECRET'),
  GLOBEX_API_KEY: secret('GLOBEX_API_KEY'),
  GLOBEX_WEBHOOK_SECRET: secret('GLOBEX_WEBHOOK_SECRET'),
});

export const config = envSchema.parse(process.env);
