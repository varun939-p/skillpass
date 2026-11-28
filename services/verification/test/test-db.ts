// Where the tests' own data lives: Postgres database "verification_test" (docker, host port 5433) and
// Redis logical database 14 (wiped at the start). Kept apart from the real data. Override with env vars.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://skillpass:skillpass@localhost:5433/verification_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/14';
