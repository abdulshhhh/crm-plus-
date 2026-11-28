import { OAuthConnectionStatus, OAuthProvider, type OAuthConnection } from '@prisma/client';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import { errorHandler, notFoundHandler } from '../backend/src/middleware/errorHandler';
import {
  createSignedOAuthState,
  getProviderOAuthConfig,
  verifySignedOAuthState,
  type OAuthEnvSource,
} from '../backend/src/modules/oauth/oauthConfig';
import { createOAuthRouter } from '../backend/src/modules/oauth/oauth.routes';
import {
  createOAuthTokenService,
  isTokenExpiredOrExpiringSoon,
  type OAuthConnectionRepository,
} from '../backend/src/modules/oauth/oauthTokenService';
import { decryptToken, encryptToken } from '../backend/src/modules/oauth/tokenCrypto';
import { createZohoOAuthClient, type ApiLogWriter } from '../backend/src/modules/oauth/zohoOAuthClient';

const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ALT_ENCRYPTION_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function makeTestEnv(
  overrides: Partial<
    OAuthEnvSource & {
      OAUTH_ENCRYPTION_KEY_VERSION: string;
      OAUTH_TOKEN_REFRESH_BUFFER_SECONDS: number;
    }
  > = {}
) {
  return {
    ZOHO_REGION: 'ae',
    ZOHO_ACCOUNTS_URL: 'https://accounts.zoho.ae',
    ZOHO_CRM_API_URL: 'https://www.zohoapis.ae/crm/v7',
    ZOHO_BOOKS_API_URL: 'https://www.zohoapis.ae/books/v3',
    ZOHO_CRM_CLIENT_ID: 'crm-client-id-test',
    ZOHO_CRM_CLIENT_SECRET: 'crm-client-secret-test',
    ZOHO_CRM_REDIRECT_URI: 'http://localhost:4000/api/oauth/crm/callback',
    ZOHO_CRM_SCOPES: 'ZohoCRM.modules.ALL',
    ZOHO_CRM_ACCOUNT_ID: 'crm-primary',
    ZOHO_BOOKS_CLIENT_ID: 'books-client-id-test',
    ZOHO_BOOKS_CLIENT_SECRET: 'books-client-secret-test',
    ZOHO_BOOKS_REDIRECT_URI: 'http://localhost:4000/api/oauth/zoho-books/callback',
    ZOHO_BOOKS_SCOPES: 'ZohoBooks.fullaccess.all',
    ZOHO_BOOKS_ORGANIZATION_ID: 'org-uae-789',
    OAUTH_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    OAUTH_ENCRYPTION_KEY_VERSION: 'v1',
    OAUTH_TOKEN_REFRESH_BUFFER_SECONDS: 300,
    ...overrides,
  };
}

function createInMemoryRepo(initial: OAuthConnection[] = []): OAuthConnectionRepository & {
  records: Map<string, OAuthConnection>;
} {
  const records = new Map<string, OAuthConnection>();
  for (const row of initial) {
    records.set(row.id, { ...row });
  }

  return {
    records,
    async findByProvider(provider, organizationId) {
      const all = Array.from(records.values()).filter((r) => r.provider === provider);
      if (provider === OAuthProvider.ZOHO_BOOKS && organizationId) {
        const match = all.find((r) => r.organizationId === organizationId);
        if (match) return match;
      }
      return all[0] ?? null;
    },
    async findAll() {
      return Array.from(records.values());
    },
    async upsertConnection(data) {
      const existing = Array.from(records.values()).find(
        (r) => r.provider === data.provider && r.accountId === data.accountId
      );
      const now = new Date();
      const row: OAuthConnection = {
        id: existing?.id ?? `conn_${data.provider.toLowerCase()}_1`,
        provider: data.provider,
        accountId: data.accountId,
        accountName: existing?.accountName ?? null,
        organizationId: data.organizationId,
        region: data.region,
        scopes: data.scopes,
        status: OAuthConnectionStatus.ACTIVE,
        accessTokenCiphertext: data.accessTokenCiphertext,
        refreshTokenCiphertext: data.refreshTokenCiphertext,
        encryptionKeyVersion: data.encryptionKeyVersion,
        tokenExpiresAt: data.tokenExpiresAt,
        lastRefreshedAt: data.lastRefreshedAt,
        lastError: null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      records.set(row.id, row);
      return row;
    },
    async updateTokens(id, data) {
      const existing = records.get(id);
      if (!existing) throw new Error('Connection not found');
      const updated: OAuthConnection = {
        ...existing,
        accessTokenCiphertext: data.accessTokenCiphertext,
        refreshTokenCiphertext: data.refreshTokenCiphertext ?? existing.refreshTokenCiphertext,
        encryptionKeyVersion: data.encryptionKeyVersion,
        tokenExpiresAt: data.tokenExpiresAt,
        lastRefreshedAt: data.lastRefreshedAt,
        status: data.status,
        lastError: data.lastError,
        updatedAt: new Date(),
      };
      records.set(id, updated);
      return updated;
    },
    async markFailure(id, status, lastError) {
      const existing = records.get(id);
      if (!existing) throw new Error('Connection not found');
      const updated: OAuthConnection = {
        ...existing,
        status,
        lastError,
        updatedAt: new Date(),
      };
      records.set(id, updated);
      return updated;
    },
    async markRevoked(id) {
      const existing = records.get(id);
      if (!existing) throw new Error('Connection not found');
      const updated: OAuthConnection = {
        ...existing,
        status: OAuthConnectionStatus.REVOKED,
        updatedAt: new Date(),
      };
      records.set(id, updated);
      return updated;
    },
  };
}

describe('OAuth token encryption & decryption', () => {
  it('encrypts with unique IVs and decrypts back to original plaintext', () => {
    const token = '1000.secret-access-token.xyz';
    const c1 = encryptToken(token, TEST_ENCRYPTION_KEY, 'v1');
    const c2 = encryptToken(token, TEST_ENCRYPTION_KEY, 'v1');

    expect(c1).not.toBe(token);
    expect(c1).not.toBe(c2);
    expect(c1.startsWith('v1:')).toBe(true);
    expect(decryptToken(c1, TEST_ENCRYPTION_KEY)).toBe(token);
    expect(decryptToken(c2, TEST_ENCRYPTION_KEY)).toBe(token);
  });

  it('rejects tampered ciphertext, wrong keys, and missing/invalid encryption keys', () => {
    const encrypted = encryptToken('1000.refresh-token', TEST_ENCRYPTION_KEY, 'v1');
    const parts = encrypted.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA`;

    expect(() => decryptToken(tampered, TEST_ENCRYPTION_KEY)).toThrow(/decrypt/i);
    expect(() => decryptToken(encrypted, ALT_ENCRYPTION_KEY)).toThrow(/decrypt/i);
    expect(() => encryptToken('abc', undefined)).toThrow(/OAUTH_ENCRYPTION_KEY/);
    expect(() => encryptToken('abc', '')).toThrow(/OAUTH_ENCRYPTION_KEY/);
    expect(() => encryptToken('abc', 'too-short')).toThrow(/32 bytes/);
  });
});

describe('OAuth configuration, UAE endpoints & signed state', () => {
  it('fails explicitly when required CRM, Books, or organization config is missing', () => {
    expect(() =>
      getProviderOAuthConfig(
        OAuthProvider.CRM,
        makeTestEnv({ ZOHO_CRM_CLIENT_ID: undefined, ZOHO_CRM_CLIENT_SECRET: undefined })
      )
    ).toThrow(/ZOHO_CRM_CLIENT_ID, ZOHO_CRM_CLIENT_SECRET/);

    expect(() =>
      getProviderOAuthConfig(
        OAuthProvider.ZOHO_BOOKS,
        makeTestEnv({ ZOHO_BOOKS_ORGANIZATION_ID: undefined })
      )
    ).toThrow(/ZOHO_BOOKS_ORGANIZATION_ID/);
  });

  it('verifies HMAC-signed state and rejects tampered, expired, or mismatched provider state', () => {
    const t0 = 1_700_000_000_000;
    const state = createSignedOAuthState(OAuthProvider.ZOHO_BOOKS, TEST_ENCRYPTION_KEY, t0);

    expect(() =>
      verifySignedOAuthState(state, OAuthProvider.ZOHO_BOOKS, TEST_ENCRYPTION_KEY, t0 + 5_000)
    ).not.toThrow();

    expect(() =>
      verifySignedOAuthState(state, OAuthProvider.CRM, TEST_ENCRYPTION_KEY, t0 + 5_000)
    ).toThrow(/mismatch/i);

    expect(() =>
      verifySignedOAuthState(state, OAuthProvider.ZOHO_BOOKS, TEST_ENCRYPTION_KEY, t0 + 11 * 60 * 1000)
    ).toThrow(/expired/i);

    expect(() =>
      verifySignedOAuthState(`${state}x`, OAuthProvider.ZOHO_BOOKS, TEST_ENCRYPTION_KEY, t0)
    ).toThrow(/signature/i);
  });

  it('rejects future-issued OAuth state timestamps', () => {
    const t0 = 1_700_000_000_000;
    const futureState = createSignedOAuthState(
      OAuthProvider.CRM,
      TEST_ENCRYPTION_KEY,
      t0 + 60_000
    );

    expect(() =>
      verifySignedOAuthState(futureState, OAuthProvider.CRM, TEST_ENCRYPTION_KEY, t0)
    ).toThrow(/expired|invalid timestamp/i);
  });
});

describe('OAuth token expiry, refresh lifecycle & ApiLog redaction', () => {
  it('detects expired and near-expiry tokens accurately', () => {
    const now = new Date('2026-11-28T10:00:00.000Z');
    expect(
      isTokenExpiredOrExpiringSoon(new Date('2026-11-28T09:59:00.000Z'), 300, now)
    ).toBe(true);
    expect(
      isTokenExpiredOrExpiringSoon(new Date('2026-11-28T10:04:59.000Z'), 300, now)
    ).toBe(true);
    expect(
      isTokenExpiredOrExpiringSoon(new Date('2026-11-28T10:15:00.000Z'), 300, now)
    ).toBe(false);
  });

  it('refreshes near-expiry token, persists encrypted ciphertext, and avoids redundant refresh calls', async () => {
    const now = new Date('2026-11-28T10:00:00.000Z');
    const repo = createInMemoryRepo([
      {
        id: 'conn_books_1',
        provider: OAuthProvider.ZOHO_BOOKS,
        accountId: 'org-uae-789',
        accountName: null,
        organizationId: 'org-uae-789',
        region: 'ae',
        scopes: 'ZohoBooks.fullaccess.all',
        status: OAuthConnectionStatus.ACTIVE,
        accessTokenCiphertext: encryptToken('old-access-token', TEST_ENCRYPTION_KEY, 'v1'),
        refreshTokenCiphertext: encryptToken('valid-refresh-token', TEST_ENCRYPTION_KEY, 'v1'),
        encryptionKeyVersion: 'v1',
        tokenExpiresAt: new Date('2026-11-28T10:02:00.000Z'), // within 300s buffer
        lastRefreshedAt: new Date('2026-11-28T09:00:00.000Z'),
        lastError: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const loggedEntries: unknown[] = [];
    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        loggedEntries.push(entry);
      },
    };

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: 'fresh-access-token-uae',
          expires_in: 3600,
          token_type: 'Bearer',
          api_domain: 'https://www.zohoapis.ae',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const service = createOAuthTokenService({
      repository: repo,
      oauthClient: createZohoOAuthClient(fetchMock, apiLogWriter),
      envSource: makeTestEnv(),
      now: () => now,
    });

    // Trigger two concurrent calls to verify single-flight refresh deduplication
    const [res1, res2] = await Promise.all([
      service.getValidAccessToken(OAuthProvider.ZOHO_BOOKS),
      service.getValidAccessToken(OAuthProvider.ZOHO_BOOKS),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://accounts.zoho.ae/oauth/v2/token');
    expect(res1.accessToken).toBe('fresh-access-token-uae');
    expect(res1.organizationId).toBe('org-uae-789');
    expect(res1.refreshed).toBe(true);
    expect(res2.accessToken).toBe('fresh-access-token-uae');

    const stored = repo.records.get('conn_books_1')!;
    expect(stored.accessTokenCiphertext).not.toContain('fresh-access-token-uae');
    expect(decryptToken(stored.accessTokenCiphertext, TEST_ENCRYPTION_KEY)).toBe(
      'fresh-access-token-uae'
    );

    // Subsequent call before expiry uses cached token without hitting Zoho
    const res3 = await service.getValidAccessToken(OAuthProvider.ZOHO_BOOKS);
    expect(res3.refreshed).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(loggedEntries).toHaveLength(1);
  });

  it('marks connection REVOKED on invalid_grant refresh failure and redacts credentials', async () => {
    const now = new Date('2026-11-28T10:00:00.000Z');
    const repo = createInMemoryRepo([
      {
        id: 'conn_crm_1',
        provider: OAuthProvider.CRM,
        accountId: 'crm-primary',
        accountName: null,
        organizationId: null,
        region: 'ae',
        scopes: 'ZohoCRM.modules.ALL',
        status: OAuthConnectionStatus.ACTIVE,
        accessTokenCiphertext: encryptToken('expired-access', TEST_ENCRYPTION_KEY, 'v1'),
        refreshTokenCiphertext: encryptToken('revoked-refresh-secret', TEST_ENCRYPTION_KEY, 'v1'),
        encryptionKeyVersion: 'v1',
        tokenExpiresAt: new Date('2026-11-28T09:00:00.000Z'),
        lastRefreshedAt: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const service = createOAuthTokenService({
      repository: repo,
      oauthClient: createZohoOAuthClient(fetchMock, { async write() {} }),
      envSource: makeTestEnv(),
      now: () => now,
    });

    await expect(service.getValidAccessToken(OAuthProvider.CRM)).rejects.toThrow(
      /Failed to refresh CRM OAuth token/
    );

    const updated = repo.records.get('conn_crm_1')!;
    expect(updated.status).toBe(OAuthConnectionStatus.REVOKED);
    expect(updated.lastError).toContain('invalid_grant');
    expect(updated.lastError).not.toContain('revoked-refresh-secret');
    expect(updated.lastError).not.toContain('crm-client-secret-test');
  });
});

describe('OAuth HTTP endpoints, callback exchange & authentication', () => {
  it('enforces authentication on status/authorize routes and completes OAuth callback without exposing secrets', async () => {
    const now = new Date('2026-11-28T10:00:00.000Z');
    const repo = createInMemoryRepo();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: 'cb-access-token-secret',
          refresh_token: 'cb-refresh-token-secret',
          expires_in: 3600,
          token_type: 'Bearer',
          scope: 'ZohoBooks.fullaccess.all',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const loggedApiEntries: unknown[] = [];
    const tokenService = createOAuthTokenService({
      repository: repo,
      oauthClient: createZohoOAuthClient(fetchMock, {
        async write(entry) {
          loggedApiEntries.push(entry);
        },
      }),
      envSource: makeTestEnv(),
      now: () => now,
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/oauth',
      createOAuthRouter({
        tokenService,
        authMiddleware: createApiAuthMiddleware(() => 'test-internal-api-key'),
      })
    );
    app.use(notFoundHandler);
    app.use(errorHandler);

    // 1. Unauthenticated connection status request must fail with 401
    const unauthRes = await request(app).get('/api/oauth/connections');
    expect(unauthRes.status).toBe(401);

    // 2. Authenticated authorize request generates UAE URL + signed state
    const authUrlRes = await request(app)
      .get('/api/oauth/zoho-books/authorize')
      .set('Authorization', 'Bearer test-internal-api-key');

    expect(authUrlRes.status).toBe(200);
    expect(authUrlRes.body.provider).toBe('ZOHO_BOOKS');
    expect(authUrlRes.body.organizationId).toBe('org-uae-789');
    const parsedAuthUrl = new URL(authUrlRes.body.authorizationUrl as string);
    expect(parsedAuthUrl.origin).toBe('https://accounts.zoho.ae');
    expect(parsedAuthUrl.searchParams.get('client_id')).toBe('books-client-id-test');
    const state = parsedAuthUrl.searchParams.get('state')!;
    expect(state).toBeTruthy();

    // 3. Callback exchanges authorization code and stores encrypted tokens
    const cbRes = await request(app)
      .get('/api/oauth/zoho-books/callback')
      .query({ code: 'raw-auth-code-123', state });

    expect(cbRes.status).toBe(200);
    expect(cbRes.body.status).toBe('connected');
    expect(JSON.stringify(cbRes.body)).not.toContain('cb-access-token-secret');
    expect(JSON.stringify(cbRes.body)).not.toContain('cb-refresh-token-secret');
    expect(JSON.stringify(cbRes.body)).not.toContain('raw-auth-code-123');

    // 4. Authenticated connection status reflects active Books connection without ciphertexts
    const statusRes = await request(app)
      .get('/api/oauth/connections')
      .set('x-api-key', 'test-internal-api-key');

    expect(statusRes.status).toBe(200);
    expect(statusRes.body.connections).toHaveLength(2);
    const booksStatus = statusRes.body.connections.find(
      (c: { provider: string }) => c.provider === 'ZOHO_BOOKS'
    );
    expect(booksStatus.connected).toBe(true);
    expect(booksStatus.connection.organizationId).toBe('org-uae-789');
    expect(booksStatus.connection.accessTokenCiphertext).toBeUndefined();
    expect(booksStatus.connection.refreshTokenCiphertext).toBeUndefined();

    // 5. Persisted ApiLog entries must never contain raw authorization code, secrets, or tokens
    expect(loggedApiEntries).toHaveLength(1);
    const serializedLogs = JSON.stringify(loggedApiEntries);
    expect(serializedLogs).not.toContain('raw-auth-code-123');
    expect(serializedLogs).not.toContain('books-client-secret-test');
    expect(serializedLogs).not.toContain('cb-access-token-secret');
    expect(serializedLogs).not.toContain('cb-refresh-token-secret');
  });

  it('never leaks raw authorization codes or client secrets in ApiLog when Zoho token exchange fails', async () => {
    const loggedApiEntries: unknown[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: 'invalid_code' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const client = createZohoOAuthClient(fetchMock, {
      async write(entry) {
        loggedApiEntries.push(entry);
      },
    });
    const config = getProviderOAuthConfig(OAuthProvider.CRM, makeTestEnv());

    await expect(
      client.exchangeAuthorizationCode(config, 'secret-auth-code-999', 'corr-fail-1')
    ).rejects.toThrow(/invalid_code/);

    expect(loggedApiEntries).toHaveLength(1);
    const serialized = JSON.stringify(loggedApiEntries);
    expect(serialized).not.toContain('secret-auth-code-999');
    expect(serialized).not.toContain('crm-client-secret-test');
  });
});
