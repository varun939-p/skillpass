// The workflow service's single database connection pool and Drizzle client.
// Everything imports `db` from here; `Tx` is the type of the `tx` inside db.transaction(async (tx) => ...).
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { config } from '../config';
import * as schema from './schema';

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
export const db = drizzle(pool, { schema });

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = typeof db | Tx;
