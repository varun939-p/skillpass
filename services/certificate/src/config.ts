// Reads and checks the certificate service's settings from environment variables, once, at startup.
// A missing or wrong value stops the service immediately with a clear zod error instead of failing later.
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().default(4002),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'), // same secret as workflow
  CERT_LINK_SECRET: z.string().min(16, 'CERT_LINK_SECRET must be at least 16 characters'), // signs holder links
  PUBLIC_CERTIFICATE_URL: z.url().default('http://localhost:4002'), // base of the download links we send out
  PUBLIC_VERIFY_URL: z.url().default('http://localhost:5173'), // the frontend's verify page, linked from the QR code
});

export const config = envSchema.parse(process.env);
