import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load root .env when running from either repo root or backend workspace
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().optional()
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  INTERNAL_API_KEY: optionalString,
  DATABASE_URL: optionalString,
  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_PASSWORD: optionalString,
  REDIS_URL: optionalString,

  // OAuth encryption & token refresh
  OAUTH_ENCRYPTION_KEY: optionalString,
  OAUTH_ENCRYPTION_KEY_VERSION: z.string().default('v1'),
  OAUTH_TOKEN_REFRESH_BUFFER_SECONDS: z.coerce.number().int().nonnegative().default(300),

  // Zoho UAE data centre defaults (overridable via environment)
  ZOHO_REGION: z.string().default('ae'),
  ZOHO_ACCOUNTS_URL: z.string().url().default('https://accounts.zoho.ae'),
  ZOHO_CRM_API_URL: z.string().url().default('https://www.zohoapis.ae/crm/v7'),
  ZOHO_BOOKS_API_URL: z.string().url().default('https://www.zohoapis.ae/books/v3'),

  // Separate Zoho CRM OAuth client
  ZOHO_CRM_CLIENT_ID: optionalString,
  ZOHO_CRM_CLIENT_SECRET: optionalString,
  ZOHO_CRM_REDIRECT_URI: optionalString,
  ZOHO_CRM_SCOPES: z
    .string()
    .default('ZohoCRM.modules.ALL,ZohoCRM.settings.ALL,ZohoCRM.users.READ'),
  ZOHO_CRM_ACCOUNT_ID: z.string().default('crm-primary'),

  // Separate Zoho Books OAuth client + organization ID
  ZOHO_BOOKS_CLIENT_ID: optionalString,
  ZOHO_BOOKS_CLIENT_SECRET: optionalString,
  ZOHO_BOOKS_REDIRECT_URI: optionalString,
  ZOHO_BOOKS_SCOPES: z.string().default('ZohoBooks.fullaccess.all'),
  ZOHO_BOOKS_ORGANIZATION_ID: optionalString,
  ZOHO_BOOKS_WEBHOOK_SECRET: optionalString,
  CRM_WEBHOOK_SECRET: optionalString,
  BOOKS_RECONCILIATION_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  OUTBOX_RECOVERY_INTERVAL_MS: z.coerce.number().int().positive().default(120_000),
  API_LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  WORKER_MODE: z.enum(['bullmq', 'http-cron']).default('bullmq'),

  // Explicit tax representation mode (defaults safely to NATIVE_UAE_VAT; never silent-switches)
  DEMO_TAX_MODE: z
    .preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z
        .enum(['NATIVE', 'NATIVE_UAE_VAT', 'SIMULATED', 'DEMO_SIMULATED_VAT'])
        .default('NATIVE')
    )
    .transform((mode): 'NATIVE_UAE_VAT' | 'DEMO_SIMULATED_VAT' =>
      mode === 'SIMULATED' || mode === 'DEMO_SIMULATED_VAT'
        ? 'DEMO_SIMULATED_VAT'
        : 'NATIVE_UAE_VAT'
    ),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const data = parsed.data;

export function assertProductionEnvReadiness(config: typeof data): void {
  if (config.NODE_ENV !== 'production') return;

  const missing: string[] = [];
  if (!config.DATABASE_URL) missing.push('DATABASE_URL');
  if (!config.INTERNAL_API_KEY) missing.push('INTERNAL_API_KEY');
  if (!config.OAUTH_ENCRYPTION_KEY) missing.push('OAUTH_ENCRYPTION_KEY');
  if (!config.ZOHO_BOOKS_WEBHOOK_SECRET) missing.push('ZOHO_BOOKS_WEBHOOK_SECRET');

  if (missing.length > 0) {
    throw new Error(
      `Missing required production environment variables: ${missing.join(', ')}`
    );
  }
}

assertProductionEnvReadiness(data);

export const env = {
  ...data,
  isProduction: data.NODE_ENV === 'production',
  isTest: data.NODE_ENV === 'test',
  corsOrigins: data.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
} as const;
