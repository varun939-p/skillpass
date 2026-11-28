// Test-only helper (imported as '@skillpass/shared/testing'): drops and re-creates a test database,
// so each service's test run starts from an empty database in the docker Postgres.
import pg from 'pg';

export async function recreateDatabase(databaseUrl: string): Promise<void> {
  const url = new URL(databaseUrl);
  const name = url.pathname.slice(1);
  url.pathname = '/postgres'; // connect to the default database to drop/create the test one

  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
}
