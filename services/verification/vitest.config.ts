// vitest settings: tests run against the real docker Postgres (verification_test) and Redis (database 14).
// Start them first (docker compose up -d postgres redis), then: npm test -w services/verification
import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/test-db';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      ACME_API_KEY: 'test-acme-api-key-0001',
      ACME_WEBHOOK_SECRET: 'test-acme-webhook-secret',
      GLOBEX_API_KEY: 'test-globex-api-key-0001',
      GLOBEX_WEBHOOK_SECRET: 'test-globex-webhook-secret',
      LOG_LEVEL: 'silent',
    },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
