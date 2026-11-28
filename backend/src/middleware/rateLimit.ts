import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../middleware/errorHandler';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}

/**
 * Lightweight fixed-window IP rate limiter without external dependencies.
 * Prevents brute-force or flood traffic against webhook and management APIs.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const bucketKey = `${options.keyPrefix ?? 'rl'}:${clientIp}`;

    const existing = buckets.get(bucketKey);
    if (!existing || now >= existing.resetAt) {
      buckets.set(bucketKey, { count: 1, resetAt: now + options.windowMs });
      // Prune stale buckets periodically when map grows
      if (buckets.size > 1000) {
        for (const [k, v] of buckets.entries()) {
          if (now >= v.resetAt) buckets.delete(k);
        }
      }
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      next(
        new AppError(
          `Too many requests; retry after ${retryAfterSec}s`,
          429,
          'RATE_LIMIT_EXCEEDED'
        )
      );
      return;
    }

    next();
  };
}
