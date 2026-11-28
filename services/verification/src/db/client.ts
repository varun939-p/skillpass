// The verification service's single database connection pool and Drizzle client.
// This is the service's ONLY hard dependency: with Postgres up, /verify always answers.
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { config } from '../config';
import * as schema from './schema';

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
export const db = drizzle(pool, { schema });
