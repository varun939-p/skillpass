// Entry point of the certificate service: issues certificates from batch.approved, cancel, name corrections.
// Startup order: migrate the database, start the outbox relay and the event consumer, then accept HTTP requests.
import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import { startConsumer, startOutboxRelay } from '@skillpass/shared';
import { createApp } from './app';
import { config } from './config';
import { db } from './db/client';
import { runMigrations } from './db/migrate';
import { logger } from './logger';
import { handleBatchApproved } from './services/issuance';

await runMigrations();

const redis = new Redis(config.REDIS_URL);
redis.on('error', (err) => logger.error({ err }, 'redis connection error'));

// Publishes certificate.* events from our outbox table (rows are kept, never deleted).
startOutboxRelay({ db, redis, logger });
// Reads batch.approved from the stream as consumer group "certificate".
startConsumer({
  redis,
  db,
  group: 'certificate',
  consumer: hostname(),
  logger,
  handlers: { 'batch.approved': handleBatchApproved },
});

createApp().listen(config.PORT, (err) => {
  if (err) {
    logger.fatal({ err }, 'could not start HTTP server');
    process.exit(1);
  }
  logger.info({ port: config.PORT }, 'certificate service listening');
});
