import cors from 'cors';
import express, { type Express, type Request, type Router } from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { createRateLimiter } from './middleware/rateLimit';
import { requestLogger } from './middleware/requestLogger';
import { healthRouter } from './modules/health/health.routes';
import { connectivityRouter } from './modules/connectivity/connectivity.routes';
import { financeRouter as defaultFinanceRouter } from './modules/finance/finance.routes';
import { oauthRouter } from './modules/oauth/oauth.routes';
import { webhookRouter as defaultWebhookRouter } from './modules/reconciliation/webhook.routes';

export interface CreateAppOptions {
  financeRouter?: Router;
  webhookRouter?: Router;
}

/**
 * Creates and configures the Express application without binding a network port.
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const captureRawBody = (req: Request, _res: unknown, buf: Buffer): void => {
    (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
  };

  if (env.isProduction) {
    app.set('trust proxy', 1);
  }

  const allowedOrigins = env.corsOrigins.filter((o) => o !== '*');

  app.use(helmet());
  app.use(
    cors({
      origin: allowedOrigins.length > 0 ? allowedOrigins : false,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb', verify: captureRawBody }));
  app.use(express.urlencoded({ extended: false, limit: '1mb', verify: captureRawBody }));
  app.use(requestLogger);

  if (!env.isTest) {
    app.use(
      '/api/webhooks',
      createRateLimiter({ windowMs: 60_000, maxRequests: 120, keyPrefix: 'webhooks' })
    );
    app.use('/api', createRateLimiter({ windowMs: 60_000, maxRequests: 300, keyPrefix: 'api' }));
  }

  app.use('/health', healthRouter);
  app.use('/api/oauth', oauthRouter);
  app.use('/api/connectivity', connectivityRouter);
  app.use('/api/finance', options.financeRouter ?? defaultFinanceRouter);
  app.use('/api/webhooks', options.webhookRouter ?? defaultWebhookRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
