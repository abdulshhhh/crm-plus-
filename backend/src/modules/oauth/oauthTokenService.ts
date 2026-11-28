import crypto from 'node:crypto';
import { OAuthConnectionStatus, OAuthProvider, type OAuthConnection } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage } from '../../lib/redaction';
import { AppError } from '../../middleware/errorHandler';
import {
  createSignedOAuthState,
  getMissingProviderConfigKeys,
  getProviderOAuthConfig,
  verifySignedOAuthState,
  type OAuthEnvSource,
} from './oauthConfig';
import { decryptToken, encryptToken } from './tokenCrypto';
import {
  createZohoOAuthClient,
  ZohoOAuthHttpError,
  type ZohoOAuthClient,
} from './zohoOAuthClient';

export interface SanitizedOAuthConnectionStatus {
  provider: OAuthProvider;
  configured: boolean;
  missingConfigKeys: string[];
  region: string;
  configuredOrganizationId: string | null;
  connected: boolean;
  connection: {
    id: string;
    accountId: string;
    accountName: string | null;
    organizationId: string | null;
    region: string;
    scopes: string | null;
    status: OAuthConnectionStatus;
    tokenExpiresAt: string;
    isExpiredOrExpiringSoon: boolean;
    lastRefreshedAt: string | null;
    lastError: string | null;
    updatedAt: string;
  } | null;
}

export interface ValidAccessTokenResult {
  connectionId: string;
  provider: OAuthProvider;
  accessToken: string;
  organizationId: string | null;
  region: string;
  apiBaseUrl: string;
  tokenExpiresAt: Date;
  refreshed: boolean;
}

export interface OAuthConnectionRepository {
  findByProvider(provider: OAuthProvider, organizationId?: string): Promise<OAuthConnection | null>;
  findAll(): Promise<OAuthConnection[]>;
  upsertConnection(data: {
    provider: OAuthProvider;
    accountId: string;
    organizationId: string | null;
    region: string;
    scopes: string;
    accessTokenCiphertext: string;
    refreshTokenCiphertext: string;
    encryptionKeyVersion: string;
    tokenExpiresAt: Date;
    lastRefreshedAt: Date;
  }): Promise<OAuthConnection>;
  updateTokens(
    id: string,
    data: {
      accessTokenCiphertext: string;
      refreshTokenCiphertext?: string;
      encryptionKeyVersion: string;
      tokenExpiresAt: Date;
      lastRefreshedAt: Date;
      status: OAuthConnectionStatus;
      lastError: string | null;
    }
  ): Promise<OAuthConnection>;
  markFailure(
    id: string,
    status: OAuthConnectionStatus,
    lastError: string
  ): Promise<OAuthConnection>;
  markRevoked(id: string): Promise<OAuthConnection>;
}

export const prismaOAuthConnectionRepository: OAuthConnectionRepository = {
  async findByProvider(provider, organizationId) {
    if (provider === OAuthProvider.ZOHO_BOOKS && organizationId) {
      const exact = await prisma.oAuthConnection.findFirst({
        where: { provider, organizationId },
        orderBy: { updatedAt: 'desc' },
      });
      if (exact) {
        return exact;
      }
    }

    return prisma.oAuthConnection.findFirst({
      where: { provider },
      orderBy: { updatedAt: 'desc' },
    });
  },

  findAll() {
    return prisma.oAuthConnection.findMany({
      orderBy: [{ provider: 'asc' }, { updatedAt: 'desc' }],
    });
  },

  upsertConnection(data) {
    return prisma.oAuthConnection.upsert({
      where: {
        provider_accountId: {
          provider: data.provider,
          accountId: data.accountId,
        },
      },
      create: {
        provider: data.provider,
        accountId: data.accountId,
        organizationId: data.organizationId,
        region: data.region,
        scopes: data.scopes,
        status: OAuthConnectionStatus.ACTIVE,
        accessTokenCiphertext: data.accessTokenCiphertext,
        refreshTokenCiphertext: data.refreshTokenCiphertext,
        encryptionKeyVersion: data.encryptionKeyVersion,
        tokenExpiresAt: data.tokenExpiresAt,
        lastRefreshedAt: data.lastRefreshedAt,
      },
      update: {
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
      },
    });
  },

  updateTokens(id, data) {
    return prisma.oAuthConnection.update({
      where: { id },
      data: {
        accessTokenCiphertext: data.accessTokenCiphertext,
        ...(data.refreshTokenCiphertext
          ? { refreshTokenCiphertext: data.refreshTokenCiphertext }
          : {}),
        encryptionKeyVersion: data.encryptionKeyVersion,
        tokenExpiresAt: data.tokenExpiresAt,
        lastRefreshedAt: data.lastRefreshedAt,
        status: data.status,
        lastError: data.lastError,
      },
    });
  },

  markFailure(id, status, lastError) {
    return prisma.oAuthConnection.update({
      where: { id },
      data: { status, lastError },
    });
  },

  markRevoked(id) {
    return prisma.oAuthConnection.update({
      where: { id },
      data: { status: OAuthConnectionStatus.REVOKED },
    });
  },
};

export interface OAuthTokenServiceDeps {
  repository?: OAuthConnectionRepository;
  oauthClient?: ZohoOAuthClient;
  envSource?: OAuthEnvSource & {
    OAUTH_ENCRYPTION_KEY_VERSION: string;
    OAUTH_TOKEN_REFRESH_BUFFER_SECONDS: number;
  };
  now?: () => Date;
}

const REVOCATION_ERROR_CODES = new Set(['invalid_grant', 'invalid_token', 'access_denied']);

export function isTokenExpiredOrExpiringSoon(
  tokenExpiresAt: Date,
  bufferSeconds: number = env.OAUTH_TOKEN_REFRESH_BUFFER_SECONDS,
  now: Date = new Date()
): boolean {
  return tokenExpiresAt.getTime() <= now.getTime() + bufferSeconds * 1000;
}

export function createOAuthTokenService(deps: OAuthTokenServiceDeps = {}) {
  const repository = deps.repository ?? prismaOAuthConnectionRepository;
  const oauthClient = deps.oauthClient ?? createZohoOAuthClient();
  const envSource = deps.envSource ?? env;
  const now = deps.now ?? (() => new Date());

  // Deduplicate concurrent token refreshes per connection ID
  const inFlightRefreshes = new Map<string, Promise<ValidAccessTokenResult>>();

  function toSanitizedStatus(
    provider: OAuthProvider,
    connection: OAuthConnection | null
  ): SanitizedOAuthConnectionStatus {
    const missingConfigKeys = getMissingProviderConfigKeys(provider, envSource);
    const configuredOrgId =
      provider === OAuthProvider.ZOHO_BOOKS
        ? envSource.ZOHO_BOOKS_ORGANIZATION_ID ?? null
        : null;

    return {
      provider,
      configured: missingConfigKeys.length === 0,
      missingConfigKeys,
      region: envSource.ZOHO_REGION,
      configuredOrganizationId: configuredOrgId,
      connected: Boolean(connection && connection.status === OAuthConnectionStatus.ACTIVE),
      connection: connection
        ? {
            id: connection.id,
            accountId: connection.accountId,
            accountName: connection.accountName,
            organizationId: connection.organizationId,
            region: connection.region,
            scopes: connection.scopes,
            status: connection.status,
            tokenExpiresAt: connection.tokenExpiresAt.toISOString(),
            isExpiredOrExpiringSoon: isTokenExpiredOrExpiringSoon(
              connection.tokenExpiresAt,
              envSource.OAUTH_TOKEN_REFRESH_BUFFER_SECONDS,
              now()
            ),
            lastRefreshedAt: connection.lastRefreshedAt
              ? connection.lastRefreshedAt.toISOString()
              : null,
            lastError: redactErrorMessage(connection.lastError) ?? null,
            updatedAt: connection.updatedAt.toISOString(),
          }
        : null,
    };
  }

  async function performRefresh(
    connection: OAuthConnection,
    correlationId: string
  ): Promise<ValidAccessTokenResult> {
    const config = getProviderOAuthConfig(connection.provider, envSource);
    const decryptedRefreshToken = decryptToken(
      connection.refreshTokenCiphertext,
      envSource.OAUTH_ENCRYPTION_KEY
    );

    try {
      const refreshed = await oauthClient.refreshAccessToken(
        config,
        decryptedRefreshToken,
        correlationId
      );

      const currentTime = now();
      const nextExpiry = new Date(currentTime.getTime() + refreshed.expiresInSeconds * 1000);
      const encryptedAccess = encryptToken(
        refreshed.accessToken,
        envSource.OAUTH_ENCRYPTION_KEY,
        envSource.OAUTH_ENCRYPTION_KEY_VERSION
      );
      const encryptedRefresh = refreshed.refreshToken
        ? encryptToken(
            refreshed.refreshToken,
            envSource.OAUTH_ENCRYPTION_KEY,
            envSource.OAUTH_ENCRYPTION_KEY_VERSION
          )
        : undefined;

      const updated = await repository.updateTokens(connection.id, {
        accessTokenCiphertext: encryptedAccess,
        refreshTokenCiphertext: encryptedRefresh,
        encryptionKeyVersion: envSource.OAUTH_ENCRYPTION_KEY_VERSION,
        tokenExpiresAt: nextExpiry,
        lastRefreshedAt: currentTime,
        status: OAuthConnectionStatus.ACTIVE,
        lastError: null,
      });

      return {
        connectionId: updated.id,
        provider: updated.provider,
        accessToken: refreshed.accessToken,
        organizationId: updated.organizationId ?? config.organizationId,
        region: updated.region,
        apiBaseUrl: config.apiBaseUrl,
        tokenExpiresAt: updated.tokenExpiresAt,
        refreshed: true,
      };
    } catch (error) {
      const zohoErrorCode = error instanceof ZohoOAuthHttpError ? error.zohoErrorCode : undefined;
      const nextStatus =
        zohoErrorCode && REVOCATION_ERROR_CODES.has(zohoErrorCode)
          ? OAuthConnectionStatus.REVOKED
          : OAuthConnectionStatus.ERROR;
      const safeError =
        redactErrorMessage(error instanceof Error ? error : 'OAuth refresh failed') ??
        'OAuth refresh failed';

      await repository.markFailure(connection.id, nextStatus, safeError);

      throw new AppError(
        `Failed to refresh ${connection.provider} OAuth token: ${safeError}`,
        error instanceof AppError ? error.statusCode : 502,
        'OAUTH_REFRESH_FAILED'
      );
    }
  }

  return {
    getAuthorizationUrl(provider: OAuthProvider) {
      const config = getProviderOAuthConfig(provider, envSource);
      const state = createSignedOAuthState(provider, envSource.OAUTH_ENCRYPTION_KEY, now().getTime());
      const authorizationUrl = oauthClient.buildAuthorizationUrl(config, state);

      return {
        provider,
        region: config.region,
        organizationId: config.organizationId,
        authorizationUrl,
      };
    },

    async handleCallback(input: {
      provider: OAuthProvider;
      code?: string;
      state?: string;
      error?: string;
      errorDescription?: string;
      correlationId?: string;
    }) {
      if (input.error) {
        const safeDesc = redactErrorMessage(input.errorDescription ?? input.error) ?? input.error;
        throw new AppError(
          `Zoho authorization failed for ${input.provider}: ${safeDesc}`,
          400,
          'ZOHO_OAUTH_DENIED'
        );
      }

      const config = getProviderOAuthConfig(input.provider, envSource);
      verifySignedOAuthState(
        input.state,
        input.provider,
        envSource.OAUTH_ENCRYPTION_KEY,
        now().getTime()
      );

      if (!input.code || input.code.trim() === '') {
        throw new AppError('Missing authorization code in OAuth callback', 400, 'MISSING_AUTH_CODE');
      }

      const correlationId = input.correlationId ?? crypto.randomUUID();
      const tokenResponse = await oauthClient.exchangeAuthorizationCode(
        config,
        input.code.trim(),
        correlationId
      );

      const existing = await repository.findByProvider(
        input.provider,
        config.organizationId ?? undefined
      );

      const encryptedAccess = encryptToken(
        tokenResponse.accessToken,
        envSource.OAUTH_ENCRYPTION_KEY,
        envSource.OAUTH_ENCRYPTION_KEY_VERSION
      );

      let encryptedRefresh: string;
      if (tokenResponse.refreshToken) {
        encryptedRefresh = encryptToken(
          tokenResponse.refreshToken,
          envSource.OAUTH_ENCRYPTION_KEY,
          envSource.OAUTH_ENCRYPTION_KEY_VERSION
        );
      } else if (existing?.refreshTokenCiphertext) {
        encryptedRefresh = existing.refreshTokenCiphertext;
      } else {
        throw new AppError(
          'Zoho OAuth response did not include a refresh_token; re-consent with access_type=offline and prompt=consent',
          502,
          'MISSING_REFRESH_TOKEN'
        );
      }

      const currentTime = now();
      const tokenExpiresAt = new Date(
        currentTime.getTime() + tokenResponse.expiresInSeconds * 1000
      );

      const saved = await repository.upsertConnection({
        provider: input.provider,
        accountId: config.accountId,
        organizationId: config.organizationId,
        region: config.region,
        scopes: tokenResponse.scope ?? config.scopes,
        accessTokenCiphertext: encryptedAccess,
        refreshTokenCiphertext: encryptedRefresh,
        encryptionKeyVersion: envSource.OAUTH_ENCRYPTION_KEY_VERSION,
        tokenExpiresAt,
        lastRefreshedAt: currentTime,
      });

      return toSanitizedStatus(input.provider, saved);
    },

    async getValidAccessToken(
      provider: OAuthProvider,
      options: { forceRefresh?: boolean; correlationId?: string } = {}
    ): Promise<ValidAccessTokenResult> {
      const config = getProviderOAuthConfig(provider, envSource);
      const connection = await repository.findByProvider(
        provider,
        config.organizationId ?? undefined
      );

      if (!connection) {
        throw new AppError(
          `No OAuth connection found for ${provider}`,
          404,
          'OAUTH_CONNECTION_NOT_FOUND'
        );
      }

      if (connection.status === OAuthConnectionStatus.REVOKED) {
        throw new AppError(
          `OAuth connection for ${provider} has been revoked and requires re-authorization`,
          409,
          'OAUTH_CONNECTION_REVOKED'
        );
      }

      const needsRefresh =
        Boolean(options.forceRefresh) ||
        connection.status === OAuthConnectionStatus.EXPIRED ||
        isTokenExpiredOrExpiringSoon(
          connection.tokenExpiresAt,
          envSource.OAUTH_TOKEN_REFRESH_BUFFER_SECONDS,
          now()
        );

      if (!needsRefresh) {
        const accessToken = decryptToken(
          connection.accessTokenCiphertext,
          envSource.OAUTH_ENCRYPTION_KEY
        );
        return {
          connectionId: connection.id,
          provider: connection.provider,
          accessToken,
          organizationId: connection.organizationId ?? config.organizationId,
          region: connection.region,
          apiBaseUrl: config.apiBaseUrl,
          tokenExpiresAt: connection.tokenExpiresAt,
          refreshed: false,
        };
      }

      const existingPromise = inFlightRefreshes.get(connection.id);
      if (existingPromise) {
        return existingPromise;
      }

      const refreshPromise = performRefresh(
        connection,
        options.correlationId ?? crypto.randomUUID()
      ).finally(() => {
        inFlightRefreshes.delete(connection.id);
      });

      inFlightRefreshes.set(connection.id, refreshPromise);
      return refreshPromise;
    },

    async getConnectionStatus(provider: OAuthProvider): Promise<SanitizedOAuthConnectionStatus> {
      const configuredOrgId =
        provider === OAuthProvider.ZOHO_BOOKS ? envSource.ZOHO_BOOKS_ORGANIZATION_ID : undefined;
      const connection = await repository.findByProvider(provider, configuredOrgId);
      return toSanitizedStatus(provider, connection);
    },

    async getAllConnectionStatuses(): Promise<SanitizedOAuthConnectionStatus[]> {
      const [crm, books] = await Promise.all([
        this.getConnectionStatus(OAuthProvider.CRM),
        this.getConnectionStatus(OAuthProvider.ZOHO_BOOKS),
      ]);
      return [crm, books];
    },

    async refreshConnection(provider: OAuthProvider): Promise<SanitizedOAuthConnectionStatus> {
      await this.getValidAccessToken(provider, { forceRefresh: true });
      return this.getConnectionStatus(provider);
    },

    async revokeConnection(provider: OAuthProvider): Promise<SanitizedOAuthConnectionStatus> {
      const configuredOrgId =
        provider === OAuthProvider.ZOHO_BOOKS ? envSource.ZOHO_BOOKS_ORGANIZATION_ID : undefined;
      const connection = await repository.findByProvider(provider, configuredOrgId);
      if (!connection) {
        throw new AppError(
          `No OAuth connection found for ${provider}`,
          404,
          'OAUTH_CONNECTION_NOT_FOUND'
        );
      }
      const updated = await repository.markRevoked(connection.id);
      return toSanitizedStatus(provider, updated);
    },
  };
}

export const oauthTokenService = createOAuthTokenService();
