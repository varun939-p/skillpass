// vitest settings: real docker Postgres (notification_test) and the REAL fake providers, started inside the test.
// Timings are shortened (provider timeout 300ms, backoff 20ms...) so retries and fallbacks happen in seconds.
import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/test-db';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      JWT_SECRET: 'test-secret-at-least-16-chars',
      PROVIDER_WEBHOOK_SECRET: 'test-provider-webhook-secret',
      PROVIDER_TIMEOUT_MS: '300',
      RECEIPT_TIMEOUT_MS: '5000',
      BACKOFF_BASE_MS: '20',
      LOG_LEVEL: 'silent',
    },
    testTimeout: 90_000,
    hookTimeout: 30_000,
  },
});
