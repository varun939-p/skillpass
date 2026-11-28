// vitest settings: tests run against the real docker Postgres, in the separate workflow_test database.
// Start Postgres first (docker compose up -d postgres), then: npm test -w services/workflow
import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/test-db';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      JWT_SECRET: 'test-secret-at-least-16-chars',
      REQUIRED_DISTRICT_APPROVALS: '2',
      LOG_LEVEL: 'silent',
    },
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
