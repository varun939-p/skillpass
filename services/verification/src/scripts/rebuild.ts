// `npm run rebuild -w services/verification` (or inside docker: `docker compose exec verification npm run rebuild`).
// Wipes the read model and the Redis cache, then replays event_log in order (see src/services/rebuild.ts).
import { Redis } from 'ioredis';
import { config } from '../config';
import { pool } from '../db/client';
import { logger } from '../logger';
import { rebuildReadModel } from '../services/rebuild';

const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3 }); // patient client: a one-off script may wait
redis.on('error', (err) => logger.warn({ err }, 'redis connection error'));

await rebuildReadModel(redis); // logs "read model rebuilt" with the number of replayed events

redis.disconnect();
await pool.end();
