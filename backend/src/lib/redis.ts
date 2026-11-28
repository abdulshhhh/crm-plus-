import type { ConnectionOptions } from 'bullmq';
import { env } from '../config/env';

/**
 * Builds BullMQ-compatible Redis connection options from environment variables.
 * Avoids eagerly opening network connections at module import time.
 */
export function getRedisConnectionOptions(): ConnectionOptions {
  if (env.REDIS_URL) {
    const parsedUrl = new URL(env.REDIS_URL);
    return {
      host: parsedUrl.hostname,
      port: Number(parsedUrl.port || 6379),
      username: parsedUrl.username || undefined,
      password: parsedUrl.password || env.REDIS_PASSWORD || undefined,
      maxRetriesPerRequest: null,
    };
  }

  return {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
  };
}
