// Entry point of the notification service: tells each certificate holder by WhatsApp (SMS as fallback).
// Startup: migrate, accept HTTP (delivery receipts), then start the event consumer and the delivery worker.
import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import { startConsumer } from '@skillpass/shared';
import { createApp } from './app';
import { config } from './config';
import { db } from './db/client';
import { runMigrations } from './db/migrate';
import { logger } from './logger';
import { startDeliveryWorker } from './services/delivery';
import { handleCertificateIssued } from './services/messages';

await runMigrations();

createApp().listen(config.PORT, (err) => {
  if (err) {
    logger.fatal({ err }, 'could not start HTTP server');
    process.exit(1);
  }
  logger.info({ port: config.PORT }, 'notification service listening');
});

const redis = new Redis(config.REDIS_URL);
redis.on('error', (err) => logger.error({ err }, 'redis connection error'));

// Reads certificate.issued as consumer group "notification" and only QUEUES a message job.
startConsumer({
  redis,
  db,
  group: 'notification',
  consumer: hostname(),
  logger,
  handlers: { 'certificate.issued': handleCertificateIssued },
});
// The slow part (calling providers, retries, fallback) runs here, separately from the event flow.
startDeliveryWorker({ providersUrl: config.PROVIDERS_URL, concurrency: config.WORKER_CONCURRENCY });
