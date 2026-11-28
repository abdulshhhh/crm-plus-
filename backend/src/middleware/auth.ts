import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { AppError } from './errorHandler';

function timingSafeEquals(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Protects internal/frontend management endpoints using INTERNAL_API_KEY
 * via `Authorization: Bearer <key>` or `x-api-key: <key>`.
 */
export function createApiAuthMiddleware(getExpectedKey: () => string | undefined = () => env.INTERNAL_API_KEY) {
  return function requireApiAuth(req: Request, _res: Response, next: NextFunction): void {
    const expectedKey = getExpectedKey();
    if (!expectedKey) {
      next(
        new AppError(
          'Internal API authentication key (INTERNAL_API_KEY) is not configured',
          503,
          'AUTH_NOT_CONFIGURED'
        )
      );
      return;
    }

    const authHeader = req.header('authorization');
    const apiKeyHeader = req.header('x-api-key');

    let providedKey: string | undefined;
    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      providedKey = authHeader.replace(/^Bearer\s+/i, '').trim();
    } else if (apiKeyHeader) {
      providedKey = apiKeyHeader.trim();
    }

    if (!providedKey || !timingSafeEquals(expectedKey, providedKey)) {
      next(new AppError('Authentication required', 401, 'UNAUTHORIZED'));
      return;
    }

    next();
  };
}

export const requireApiAuth = createApiAuthMiddleware();
