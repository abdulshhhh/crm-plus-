import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';

/**
 * Logs completed HTTP requests with method, path, status code, and latency.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  if (env.isTest) {
    next();
    return;
  }

  const startedAt = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const timestamp = new Date().toISOString();
    console.info(
      `[${timestamp}] ${req.method} ${req.originalUrl} ${res.statusCode} ${durationMs.toFixed(1)}ms`
    );
  });

  next();
}
