// Entry point of the verification service: its own read model of certificates, public + partner verification,
// signed partner webhooks. It depends ONLY on its own Postgres (Redis is optional), so it keeps answering when
// every other service is stopped. Startup: migrate, seed partners, accept HTTP, then start the background work.
import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import { startConsumer } from '@skillpass/shared';
import { createApp } from './app';
import { config } from './config';
import { db } from './db/client';
import { runMigrations } from './db/migrate';
import { seedPartners } from './db/seed';
import { logger } from './logger';
import { createCacheClient } from './services/cache';
import { createVerificationHandlers } from './services/read-model';
import { startWebhookWorker } from './services/webhooks';

await runMigrations();
await seedPartners();

// Two Redis clients: a fail-fast one for the cache and rate limit (never makes a request wait),
// and a normal, patient one for reading the event stream.
const cache = createCacheClient(config.REDIS_URL);
const streamRedis = new Redis(config.REDIS_URL);
streamRedis.on('error', (err) => logger.error({ err }, 'redis connection error (event stream)'));

createApp({ redis: cache }).listen(config.PORT, (err) => {
  if (err) {
    logger.fatal({ err }, 'could not start HTTP server');
    process.exit(1);
  }
  logger.info({ port: config.PORT }, 'verification service listening');
});

startConsumer({
  redis: streamRedis,
  db,
  group: 'verification',
  consumer: hostname(),
  logger,
  handlers: createVerificationHandlers(cache),
});
startWebhookWorker();
