// vitest settings: tests run against the real docker Postgres, in the separate certificate_test database.
// Start Postgres first (docker compose up -d postgres), then: npm test -w services/certificate
import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/test-db';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      JWT_SECRET: 'test-secret-at-least-16-chars',
      CERT_LINK_SECRET: 'test-link-secret-at-least-16',
      LOG_LEVEL: 'silent',
    },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
