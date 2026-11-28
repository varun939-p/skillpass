// drizzle-kit settings: read the schema and write SQL migrations to src/db/migrations.
// Create a new migration after changing schema.ts with: npm run db:generate -w services/notification
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
});
