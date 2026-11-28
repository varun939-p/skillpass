// Entry point of the workflow service: courses, versioned qualifying rules, batches, candidates and approvals.
// Startup order: migrate the database, seed demo data, start the outbox relay, then accept HTTP requests.
import { Redis } from 'ioredis';
import { startOutboxRelay } from '@skillpass/shared';
import { createApp } from './app';
import { config } from './config';
import { db } from './db/client';
import { runMigrations } from './db/migrate';
import { seedDemoData } from './db/seed';
import { logger } from './logger';

await runMigrations();
await seedDemoData();

// The relay copies events from the outbox table to the Redis Stream (rows are kept, never deleted).
const redis = new Redis(config.REDIS_URL);
redis.on('error', (err) => logger.error({ err }, 'redis connection error'));
startOutboxRelay({ db, redis, logger });

createApp().listen(config.PORT, (err) => {
  if (err) {
    logger.fatal({ err }, 'could not start HTTP server');
    process.exit(1);
  }
  logger.info({ port: config.PORT }, 'workflow service listening');
});
