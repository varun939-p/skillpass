// Database types used by the shared helpers, so they accept any service's Drizzle database.
// The schema is `any` on purpose: the helpers only touch the shared tables from tables.ts.
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

export type Db = NodePgDatabase<any>;

/** The `tx` object Drizzle passes to the callback of db.transaction(async (tx) => ...). */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
