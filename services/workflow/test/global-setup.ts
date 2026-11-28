// Runs once before all tests: drops and re-creates the empty test database, so every run starts clean.
// The tests themselves then run the real migrations and seed on it (see beforeAll in workflow.test.ts).
import pg from 'pg';
import { TEST_DATABASE_URL } from './test-db';

export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const testDbName = url.pathname.slice(1);
  url.pathname = '/postgres'; // connect to the default database to drop/create the test one

  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${testDbName}"`);
  await admin.end();
}
