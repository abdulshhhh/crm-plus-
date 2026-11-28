import type { ConnectionOptions } from 'bullmq';
import { env } from '../config/env';

/**
 * Builds BullMQ-compatible Redis connection options from environment variables.
 * Enables TLS automatically when `REDIS_URL` uses the `rediss://` scheme.
 * Avoids eagerly opening network connections at module import time.
 */
export function buildRedisConnectionOptions(config: {
  redisUrl?: string;
  redisHost: string;
  redisPort: number;
  redisPassword?: string;
}): ConnectionOptions {
  if (config.redisUrl) {
    const parsedUrl = new URL(config.redisUrl);
    const useTls = parsedUrl.protocol === 'rediss:';
    return {
      host: parsedUrl.hostname,
      port: Number(parsedUrl.port || 6379),
      username: parsedUrl.username ? decodeURIComponent(parsedUrl.username) : undefined,
      password: parsedUrl.password
        ? decodeURIComponent(parsedUrl.password)
        : config.redisPassword || undefined,
      ...(useTls ? { tls: {} } : {}),
      maxRetriesPerRequest: null,
    };
  }

  return {
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword || undefined,
    maxRetriesPerRequest: null,
  };
}

export function getRedisConnectionOptions(): ConnectionOptions {
  return buildRedisConnectionOptions({
    redisUrl: env.REDIS_URL,
    redisHost: env.REDIS_HOST,
    redisPort: env.REDIS_PORT,
    redisPassword: env.REDIS_PASSWORD,
  });
}
