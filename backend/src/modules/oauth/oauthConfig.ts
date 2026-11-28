import crypto from 'node:crypto';
import { OAuthProvider } from '@prisma/client';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';
import { parseEncryptionKey } from './tokenCrypto';

export type OAuthProviderSlug = 'crm' | 'zoho-books';

export interface ProviderOAuthConfig {
  provider: OAuthProvider;
  slug: OAuthProviderSlug;
  region: string;
  accountsUrl: string;
  apiBaseUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  accountId: string;
  organizationId: string | null;
}

export interface OAuthEnvSource {
  ZOHO_REGION: string;
  ZOHO_ACCOUNTS_URL: string;
  ZOHO_CRM_API_URL: string;
  ZOHO_BOOKS_API_URL: string;
  ZOHO_CRM_CLIENT_ID?: string;
  ZOHO_CRM_CLIENT_SECRET?: string;
  ZOHO_CRM_REDIRECT_URI?: string;
  ZOHO_CRM_SCOPES: string;
  ZOHO_CRM_ACCOUNT_ID: string;
  ZOHO_BOOKS_CLIENT_ID?: string;
  ZOHO_BOOKS_CLIENT_SECRET?: string;
  ZOHO_BOOKS_REDIRECT_URI?: string;
  ZOHO_BOOKS_SCOPES: string;
  ZOHO_BOOKS_ORGANIZATION_ID?: string;
  OAUTH_ENCRYPTION_KEY?: string;
}

interface ProviderDescriptor {
  provider: OAuthProvider;
  slug: OAuthProviderSlug;
  requiredFields: Array<{
    key: keyof OAuthEnvSource;
    value: (source: OAuthEnvSource) => string | undefined;
  }>;
  build: (source: OAuthEnvSource) => ProviderOAuthConfig;
}

const PROVIDER_DESCRIPTORS: Record<OAuthProvider, ProviderDescriptor> = {
  [OAuthProvider.CRM]: {
    provider: OAuthProvider.CRM,
    slug: 'crm',
    requiredFields: [
      { key: 'ZOHO_CRM_CLIENT_ID', value: (s) => s.ZOHO_CRM_CLIENT_ID },
      { key: 'ZOHO_CRM_CLIENT_SECRET', value: (s) => s.ZOHO_CRM_CLIENT_SECRET },
      { key: 'ZOHO_CRM_REDIRECT_URI', value: (s) => s.ZOHO_CRM_REDIRECT_URI },
      { key: 'OAUTH_ENCRYPTION_KEY', value: (s) => s.OAUTH_ENCRYPTION_KEY },
    ],
    build: (s) => ({
      provider: OAuthProvider.CRM,
      slug: 'crm',
      region: s.ZOHO_REGION,
      accountsUrl: s.ZOHO_ACCOUNTS_URL.replace(/\/+$/, ''),
      apiBaseUrl: s.ZOHO_CRM_API_URL.replace(/\/+$/, ''),
      clientId: s.ZOHO_CRM_CLIENT_ID!,
      clientSecret: s.ZOHO_CRM_CLIENT_SECRET!,
      redirectUri: s.ZOHO_CRM_REDIRECT_URI!,
      scopes: s.ZOHO_CRM_SCOPES,
      accountId: s.ZOHO_CRM_ACCOUNT_ID,
      organizationId: null,
    }),
  },
  [OAuthProvider.ZOHO_BOOKS]: {
    provider: OAuthProvider.ZOHO_BOOKS,
    slug: 'zoho-books',
    requiredFields: [
      { key: 'ZOHO_BOOKS_CLIENT_ID', value: (s) => s.ZOHO_BOOKS_CLIENT_ID },
      { key: 'ZOHO_BOOKS_CLIENT_SECRET', value: (s) => s.ZOHO_BOOKS_CLIENT_SECRET },
      { key: 'ZOHO_BOOKS_REDIRECT_URI', value: (s) => s.ZOHO_BOOKS_REDIRECT_URI },
      { key: 'ZOHO_BOOKS_ORGANIZATION_ID', value: (s) => s.ZOHO_BOOKS_ORGANIZATION_ID },
      { key: 'OAUTH_ENCRYPTION_KEY', value: (s) => s.OAUTH_ENCRYPTION_KEY },
    ],
    build: (s) => ({
      provider: OAuthProvider.ZOHO_BOOKS,
      slug: 'zoho-books',
      region: s.ZOHO_REGION,
      accountsUrl: s.ZOHO_ACCOUNTS_URL.replace(/\/+$/, ''),
      apiBaseUrl: s.ZOHO_BOOKS_API_URL.replace(/\/+$/, ''),
      clientId: s.ZOHO_BOOKS_CLIENT_ID!,
      clientSecret: s.ZOHO_BOOKS_CLIENT_SECRET!,
      redirectUri: s.ZOHO_BOOKS_REDIRECT_URI!,
      scopes: s.ZOHO_BOOKS_SCOPES,
      accountId: s.ZOHO_BOOKS_ORGANIZATION_ID!,
      organizationId: s.ZOHO_BOOKS_ORGANIZATION_ID!,
    }),
  },
};

const SLUG_TO_PROVIDER: Record<OAuthProviderSlug, OAuthProvider> = {
  crm: OAuthProvider.CRM,
  'zoho-books': OAuthProvider.ZOHO_BOOKS,
};

export function parseProviderParam(rawProvider: string): OAuthProvider {
  const normalized = rawProvider.toLowerCase() as OAuthProviderSlug;
  const provider = SLUG_TO_PROVIDER[normalized];
  if (!provider) {
    throw new AppError(
      `Unsupported OAuth provider "${rawProvider}". Expected "crm" or "zoho-books".`,
      400,
      'INVALID_OAUTH_PROVIDER'
    );
  }
  return provider;
}

export function getMissingProviderConfigKeys(
  provider: OAuthProvider,
  source: OAuthEnvSource = env
): string[] {
  const descriptor = PROVIDER_DESCRIPTORS[provider];
  return descriptor.requiredFields
    .filter((field) => {
      const val = field.value(source);
      return !val || val.trim() === '';
    })
    .map((field) => String(field.key));
}

export function getProviderOAuthConfig(
  provider: OAuthProvider,
  source: OAuthEnvSource = env
): ProviderOAuthConfig {
  const missingKeys = getMissingProviderConfigKeys(provider, source);
  if (missingKeys.length > 0) {
    throw new AppError(
      `Missing required OAuth configuration for ${provider}: ${missingKeys.join(', ')}`,
      503,
      'OAUTH_CONFIG_MISSING'
    );
  }

  // Validate key format early before starting OAuth flow
  parseEncryptionKey(source.OAUTH_ENCRYPTION_KEY);

  return PROVIDER_DESCRIPTORS[provider].build(source);
}

const STATE_TTL_MS = 10 * 60 * 1000;

function deriveStateHmacKey(rawEncryptionKey: string | undefined): Buffer {
  const masterKey = parseEncryptionKey(rawEncryptionKey);
  return crypto.createHmac('sha256', masterKey).update('zoho-oauth-state-v1').digest();
}

/**
 * Generates an HMAC-signed, time-limited OAuth `state` parameter bound to a provider.
 */
export function createSignedOAuthState(
  provider: OAuthProvider,
  rawEncryptionKey: string | undefined,
  nowMs: number = Date.now()
): string {
  const payload = JSON.stringify({
    provider,
    issuedAt: nowMs,
    nonce: crypto.randomBytes(16).toString('hex'),
  });
  const encodedPayload = Buffer.from(payload, 'utf8').toString('base64url');
  const hmacKey = deriveStateHmacKey(rawEncryptionKey);
  const signature = crypto.createHmac('sha256', hmacKey).update(encodedPayload).digest('base64url');

  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies an OAuth `state` parameter's HMAC signature, provider binding, and TTL.
 */
export function verifySignedOAuthState(
  state: string | undefined,
  expectedProvider: OAuthProvider,
  rawEncryptionKey: string | undefined,
  nowMs: number = Date.now()
): void {
  if (!state || !state.includes('.')) {
    throw new AppError('Missing or malformed OAuth state parameter', 400, 'INVALID_OAUTH_STATE');
  }

  const parts = state.split('.');
  if (parts.length !== 2) {
    throw new AppError('Malformed OAuth state parameter', 400, 'INVALID_OAUTH_STATE');
  }

  const [encodedPayload, providedSignature] = parts;
  const hmacKey = deriveStateHmacKey(rawEncryptionKey);
  const expectedSignature = crypto
    .createHmac('sha256', hmacKey)
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSignature, 'utf8');
  const expectedBuf = Buffer.from(expectedSignature, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new AppError('Invalid OAuth state signature', 400, 'INVALID_OAUTH_STATE');
  }

  let parsed: { provider?: string; issuedAt?: number };
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      provider?: string;
      issuedAt?: number;
    };
  } catch {
    throw new AppError('Unreadable OAuth state payload', 400, 'INVALID_OAUTH_STATE');
  }

  if (parsed.provider !== expectedProvider) {
    throw new AppError('OAuth state provider mismatch', 400, 'INVALID_OAUTH_STATE');
  }

  if (
    typeof parsed.issuedAt !== 'number' ||
    !Number.isFinite(parsed.issuedAt) ||
    parsed.issuedAt > nowMs ||
    nowMs - parsed.issuedAt > STATE_TTL_MS
  ) {
    throw new AppError('OAuth state parameter has expired or has invalid timestamp', 400, 'EXPIRED_OAUTH_STATE');
  }
}
