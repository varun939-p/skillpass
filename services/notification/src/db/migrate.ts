// Applies any SQL migrations in ./migrations that this database has not run yet.
// Called at startup, so `docker compose up` always brings the database schema up to date.
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db } from './client';

export async function runMigrations(): Promise<void> {
  const migrationsFolder = fileURLToPath(new URL('./migrations', import.meta.url));
  await migrate(db, { migrationsFolder });
}
