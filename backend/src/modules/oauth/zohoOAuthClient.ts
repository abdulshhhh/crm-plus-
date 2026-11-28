import crypto from 'node:crypto';
import { prismaApiLogWriter, type ApiLogWriter } from '../../lib/apiLogWriter';
import { REDACTED_VALUE, redactSensitiveData } from '../../lib/redaction';
import { AppError } from '../../middleware/errorHandler';
import type { ProviderOAuthConfig } from './oauthConfig';

export type { ApiLogWriter };

export interface ZohoTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds: number;
  apiDomain?: string;
  tokenType: string;
  scope?: string;
}

export interface ZohoOAuthClient {
  buildAuthorizationUrl(config: ProviderOAuthConfig, state: string): string;
  exchangeAuthorizationCode(
    config: ProviderOAuthConfig,
    code: string,
    correlationId?: string
  ): Promise<ZohoTokenResponse>;
  refreshAccessToken(
    config: ProviderOAuthConfig,
    refreshToken: string,
    correlationId?: string
  ): Promise<ZohoTokenResponse>;
}

interface ZohoRawTokenJson {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_in_sec?: number;
  api_domain?: string;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export class ZohoOAuthHttpError extends AppError {
  public readonly zohoErrorCode?: string;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    zohoErrorCode?: string
  ) {
    super(message, statusCode, code);
    this.zohoErrorCode = zohoErrorCode;
  }
}

const TOKEN_REQUEST_SECRET_FIELDS = new Set(['client_secret', 'code', 'refresh_token']);

function sanitizeTokenRequestParams(params: Record<string, string>): Record<string, string> {
  const safeParams: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    safeParams[key] = TOKEN_REQUEST_SECRET_FIELDS.has(key.toLowerCase()) ? REDACTED_VALUE : value;
  }
  return safeParams;
}

export function createZohoOAuthClient(
  fetchImpl: typeof fetch = fetch,
  apiLogWriter: ApiLogWriter = prismaApiLogWriter
): ZohoOAuthClient {
  async function postTokenEndpoint(
    config: ProviderOAuthConfig,
    params: Record<string, string>,
    correlationId: string
  ): Promise<ZohoTokenResponse> {
    const endpoint = `${config.accountsUrl}/oauth/v2/token`;
    const body = new URLSearchParams(params);
    const requestHeaders = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };
    const safeRequestBody = sanitizeTokenRequestParams(params);

    const startedAt = Date.now();
    let responseStatus: number | undefined;
    let rawPayload: ZohoRawTokenJson | undefined;

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: requestHeaders,
        body: body.toString(),
      });
      responseStatus = response.status;
      rawPayload = (await response.json()) as ZohoRawTokenJson;
      const safeResponseBody = redactSensitiveData(rawPayload);
      const durationMs = Date.now() - startedAt;

      if (!response.ok || rawPayload.error || !rawPayload.access_token) {
        const zohoError = rawPayload.error ?? `http_${response.status}`;
        const errMessage = `Zoho OAuth token request failed (${zohoError})`;

        await apiLogWriter.write({
          provider: config.provider,
          correlationId,
          method: 'POST',
          endpoint,
          requestHeaders,
          requestBody: safeRequestBody,
          responseStatus,
          responseBody: safeResponseBody,
          durationMs,
          isSuccess: false,
          errorMessage: errMessage,
        });

        throw new ZohoOAuthHttpError(
          errMessage,
          response.status >= 400 && response.status < 500 ? 401 : 502,
          'ZOHO_OAUTH_TOKEN_ERROR',
          rawPayload.error
        );
      }

      await apiLogWriter.write({
        provider: config.provider,
        correlationId,
        method: 'POST',
        endpoint,
        requestHeaders,
        requestBody: safeRequestBody,
        responseStatus,
        responseBody: safeResponseBody,
        durationMs,
        isSuccess: true,
      });

      const expiresIn = Number(rawPayload.expires_in ?? rawPayload.expires_in_sec ?? 3600);
      return {
        accessToken: rawPayload.access_token,
        refreshToken: rawPayload.refresh_token,
        expiresInSeconds: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600,
        apiDomain: rawPayload.api_domain,
        tokenType: rawPayload.token_type ?? 'Bearer',
        scope: rawPayload.scope,
      };
    } catch (error) {
      if (error instanceof ZohoOAuthHttpError) {
        throw error;
      }

      const durationMs = Date.now() - startedAt;
      const message = error instanceof Error ? error.message : 'Network error during Zoho OAuth request';

      await apiLogWriter.write({
        provider: config.provider,
        correlationId,
        method: 'POST',
        endpoint,
        requestHeaders,
        requestBody: safeRequestBody,
        responseStatus,
        responseBody: redactSensitiveData(rawPayload),
        durationMs,
        isSuccess: false,
        errorMessage: message,
      });

      throw new ZohoOAuthHttpError(
        'Unable to reach Zoho OAuth endpoint',
        502,
        'ZOHO_OAUTH_NETWORK_ERROR'
      );
    }
  }

  return {
    buildAuthorizationUrl(config, state) {
      const url = new URL(`${config.accountsUrl}/oauth/v2/auth`);
      url.searchParams.set('scope', config.scopes);
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('access_type', 'offline');
      url.searchParams.set('prompt', 'consent');
      url.searchParams.set('redirect_uri', config.redirectUri);
      url.searchParams.set('state', state);
      return url.toString();
    },

    exchangeAuthorizationCode(config, code, correlationId = crypto.randomUUID()) {
      return postTokenEndpoint(
        config,
        {
          grant_type: 'authorization_code',
          client_id: config.clientId,
          client_secret: config.clientSecret,
          redirect_uri: config.redirectUri,
          code,
        },
        correlationId
      );
    },

    refreshAccessToken(config, refreshToken, correlationId = crypto.randomUUID()) {
      return postTokenEndpoint(
        config,
        {
          grant_type: 'refresh_token',
          client_id: config.clientId,
          client_secret: config.clientSecret,
          refresh_token: refreshToken,
        },
        correlationId
      );
    },
  };
}
