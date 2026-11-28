import { env } from './config/env';
import { getRedisConnectionOptions } from './lib/redis';

/**
 * Worker entry point scaffold for future BullMQ background processors.
 * Job queues and processors will be registered here in subsequent tasks.
 */
function startWorker(): void {
  const redis = getRedisConnectionOptions();
  const target = 'host' in redis ? `${redis.host}:${redis.port}` : 'configured-redis';
  console.info(
    `Worker scaffold initialized (${env.NODE_ENV}); Redis target: ${target}. No job queues registered yet.`
  );
}

startWorker();
