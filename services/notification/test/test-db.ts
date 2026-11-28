// Where the tests' own database lives: "notification_test" in the docker Postgres (host port 5433).
// Kept separate from the real "notification" database so tests can wipe it freely. Override with TEST_DATABASE_URL.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://skillpass:skillpass@localhost:5433/notification_test';
