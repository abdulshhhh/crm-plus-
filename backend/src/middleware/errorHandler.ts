import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { redactErrorMessage, redactSensitiveString } from '../lib/redaction';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 500, code = 'INTERNAL_ERROR') {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  const safeUrl = redactSensitiveString(req.originalUrl);
  next(new AppError(`Route not found: ${req.method} ${safeUrl}`, 404, 'NOT_FOUND'));
}

export function errorHandler(
  err: Error & { status?: number; type?: string },
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  const isAppError = err instanceof AppError;
  const isMalformedJson =
    err instanceof SyntaxError && (err.status === 400 || err.type === 'entity.parse.failed');
  const statusCode = isAppError ? err.statusCode : isMalformedJson ? 400 : 500;
  const code = isAppError ? err.code : isMalformedJson ? 'INVALID_JSON_PAYLOAD' : 'INTERNAL_ERROR';
  const safeMessage = redactErrorMessage(err) ?? 'An unexpected error occurred';
  const message =
    isAppError || isMalformedJson || !env.isProduction
      ? safeMessage
      : 'An unexpected error occurred';

  if (statusCode >= 500 && !env.isTest) {
    console.error(`[error] ${code}: ${safeMessage}`);
  }

  res.status(statusCode).json({
    error: {
      code,
      message,
    },
  });
}
