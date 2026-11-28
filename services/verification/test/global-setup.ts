// Runs once before all tests: drops and re-creates the empty test database, so every run starts clean.
// The tests themselves then run the real migrations and partner seed on it (see beforeAll in verification.test.ts).
import { recreateDatabase } from '@skillpass/shared/testing';
import { TEST_DATABASE_URL } from './test-db';

export default async function setup(): Promise<void> {
  await recreateDatabase(TEST_DATABASE_URL);
}
