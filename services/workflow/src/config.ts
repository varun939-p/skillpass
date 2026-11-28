// Reads and checks the workflow service's settings from environment variables, once, at startup.
// A missing or wrong value stops the service immediately with a clear zod error instead of failing later.
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().default(4001),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  REQUIRED_DISTRICT_APPROVALS: z.coerce.number().int().min(1).default(2),
});

export const config = envSchema.parse(process.env);
