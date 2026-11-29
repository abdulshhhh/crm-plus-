import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { OAuthProvider } from '@prisma/client';
import { env } from '../config/env';
import { prismaApiLogWriter, type ApiLogWriter } from './apiLogWriter';
import { redactErrorMessage, redactHeaders, redactSensitiveData } from './redaction';
import { AppError } from '../middleware/errorHandler';
import type { ValidAccessTokenResult } from '../modules/oauth/oauthTokenService';
import {
  createZohoQuotaGuard,
  zohoQuotaGuard,
  type ZohoQuotaGuard,
} from './zohoQuotaGuard';

export interface ZohoLogContext {
  dealId?: string;
  crmDealId?: string;
}

const zohoLogContextStorage = new AsyncLocalStorage<ZohoLogContext>();

export function runWithZohoLogContext<T>(
  context: ZohoLogContext,
  fn: () => Promise<T>
): Promise<T> {
  const parent = zohoLogContextStorage.getStore();
  return zohoLogContextStorage.run(
    {
      dealId: context.dealId ?? parent?.dealId,
      crmDealId: context.crmDealId ?? parent?.crmDealId,
    },
    fn
  );
}

export interface TokenProvider {
  getValidAccessToken(
    provider: OAuthProvider,
    options?: { forceRefresh?: boolean; correlationId?: string }
  ): Promise<ValidAccessTokenResult>;
}

export interface ZohoRequestOptions<T> {
  provider: OAuthProvider;
  method?: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  requestLogSummary?: Record<string, unknown>;
  correlationId?: string;
  idempotencyKey?: string;
  dealId?: string;
  crmDealId?: string;
  timeoutMs?: number;
  retryTransient?: boolean;
  maxTransientRetries?: number;
  validateAndSummarize: (
    httpStatus: number,
    payload: unknown
  ) => {
    data: T;
    recordCount: number;
    hasMorePage?: boolean;
    logSummary: Record<string, unknown>;
  };
}

export type ZohoGetRequestOptions<T> = Omit<ZohoRequestOptions<T>, 'method' | 'body'>;

export interface ZohoGetResponse<T> {
  provider: OAuthProvider;
  endpoint: string;
  httpStatus: number;
  durationMs: number;
  retryCount: number;
  tokenRefreshed: boolean;
  organizationId: string | null;
  recordCount: number;
  hasMorePage?: boolean;
  data: T;
}

export class ZohoApiRequestError extends AppError {
  public readonly httpStatus: number | null;
  public readonly endpoint: string;
  public readonly durationMs: number;
  public readonly retryCount: number;
  public readonly isTimeout: boolean;
  public readonly isUncertainOutcome: boolean;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    details: {
      httpStatus: number | null;
      endpoint: string;
      durationMs: number;
      retryCount: number;
      isTimeout?: boolean;
      isUncertainOutcome?: boolean;
    }
  ) {
    super(message, statusCode, code);
    this.httpStatus = details.httpStatus;
    this.endpoint = details.endpoint;
    this.durationMs = details.durationMs;
    this.retryCount = details.retryCount;
    this.isTimeout = Boolean(details.isTimeout);
    this.isUncertainOutcome =
      details.isUncertainOutcome !== undefined
        ? details.isUncertainOutcome
        : details.httpStatus === null;
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const TRANSIENT_STATUS_CODES = new Set([429, 502, 503, 504]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null, attempt: number): number {
  if (headerValue) {
    const seconds = Number(headerValue);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 10_000);
    }
  }
  return Math.min(250 * 2 ** attempt, 2000);
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'AbortError' || error.name === 'TimeoutError';
}

function buildTargetUrl(
  apiBaseUrl: string,
  path: string,
  query?: Record<string, string | number | undefined>
): { fullUrl: string; relativeEndpoint: string } {
  const base = apiBaseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${base}${normalizedPath}`);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }

  return {
    fullUrl: url.toString(),
    relativeEndpoint: `${url.pathname}${url.search}`,
  };
}

export function createZohoHttpClient(deps: {
  tokenProvider: TokenProvider;
  fetchImpl?: typeof fetch;
  apiLogWriter?: ApiLogWriter;
  sleep?: (ms: number) => Promise<void>;
  defaultTimeoutMs?: number;
  quotaGuard?: ZohoQuotaGuard;
}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const apiLogWriter = deps.apiLogWriter ?? prismaApiLogWriter;
  const sleep = deps.sleep ?? defaultSleep;
  const defaultTimeoutMs = deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const quotaGuard =
    deps.quotaGuard ?? (env.isTest ? createZohoQuotaGuard({ persistToStore: false }) : zohoQuotaGuard);

  async function request<T>(options: ZohoRequestOptions<T>): Promise<ZohoGetResponse<T>> {
    const method = options.method ?? 'GET';
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const overallStartedAt = Date.now();
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const activeLogCtx = zohoLogContextStorage.getStore();
    const effectiveDealId = options.dealId ?? activeLogCtx?.dealId;
    const effectiveCrmDealId = options.crmDealId ?? activeLogCtx?.crmDealId;
    // Never blindly retry mutating POST requests unless caller explicitly opts in
    const allowTransientRetry = options.retryTransient ?? method === 'GET';
    const maxTransientRetries = allowTransientRetry ? (options.maxTransientRetries ?? 2) : 0;

    const quotaState = await quotaGuard.getStatus(options.provider);
    if (quotaState.isPaused) {
      const pauseMsg =
        quotaState.reason ??
        `Zoho ${options.provider} quota exhausted; requests paused until ${quotaState.resetAt ?? 'reset'}`;
      await apiLogWriter.write({
        provider: options.provider,
        dealId: effectiveDealId,
        crmDealId: effectiveCrmDealId,
        correlationId,
        idempotencyKey: options.idempotencyKey,
        method,
        endpoint: options.path,
        requestBody: options.requestLogSummary
          ? redactSensitiveData(options.requestLogSummary)
          : undefined,
        responseStatus: 429,
        responseBody: {
          code: 'ZOHO_QUOTA_EXHAUSTED',
          resetAt: quotaState.resetAt,
        },
        durationMs: 0,
        retryCount: 0,
        isSuccess: false,
        errorMessage: pauseMsg,
      });

      throw new ZohoApiRequestError(pauseMsg, 429, 'ZOHO_QUOTA_EXHAUSTED', {
        httpStatus: 429,
        endpoint: options.path,
        durationMs: 0,
        retryCount: 0,
        isUncertainOutcome: false,
      });
    }

    let retryCount = 0;
    let transientRetriesUsed = 0;
    let refreshAttempted = false;
    let tokenRefreshed = false;

    let tokenResult = await deps.tokenProvider.getValidAccessToken(options.provider, {
      correlationId,
    });
    tokenRefreshed = tokenResult.refreshed;

    while (true) {
      const { fullUrl, relativeEndpoint } = buildTargetUrl(
        tokenResult.apiBaseUrl,
        options.path,
        options.query
      );
      const requestHeaders: Record<string, string> = {
        Authorization: `Zoho-oauthtoken ${tokenResult.accessToken}`,
        Accept: 'application/json',
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };
      const safeLogHeaders = redactHeaders(requestHeaders);
      const safeRequestBody = options.requestLogSummary
        ? redactSensitiveData(options.requestLogSummary)
        : undefined;
      const attemptStartedAt = Date.now();

      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetchImpl(fullUrl, {
          method,
          headers: requestHeaders,
          signal: controller.signal,
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        });
        const attemptDurationMs = Date.now() - attemptStartedAt;

        if (response.status === 401 && !refreshAttempted) {
          refreshAttempted = true;
          await apiLogWriter.write({
            provider: options.provider,
            dealId: effectiveDealId,
            crmDealId: effectiveCrmDealId,
            correlationId,
            idempotencyKey: options.idempotencyKey,
            method,
            endpoint: relativeEndpoint,
            requestHeaders: safeLogHeaders,
            requestBody: safeRequestBody,
            responseStatus: response.status,
            responseBody: { status: 'unauthorized_retrying_refresh' },
            durationMs: attemptDurationMs,
            retryCount,
            isSuccess: false,
            errorMessage: 'Access token rejected with HTTP 401; refreshing via oauthTokenService',
          });

          retryCount += 1;
          tokenResult = await deps.tokenProvider.getValidAccessToken(options.provider, {
            forceRefresh: true,
            correlationId,
          });
          tokenRefreshed = true;
          continue;
        }

        if (
          TRANSIENT_STATUS_CODES.has(response.status) &&
          transientRetriesUsed < maxTransientRetries
        ) {
          const waitMs = parseRetryAfterMs(
            response.headers.get('retry-after'),
            transientRetriesUsed
          );
          await apiLogWriter.write({
            provider: options.provider,
            dealId: effectiveDealId,
            crmDealId: effectiveCrmDealId,
            correlationId,
            idempotencyKey: options.idempotencyKey,
            method,
            endpoint: relativeEndpoint,
            requestHeaders: safeLogHeaders,
            requestBody: safeRequestBody,
            responseStatus: response.status,
            responseBody: { status: 'transient_retry_scheduled', waitMs },
            durationMs: attemptDurationMs,
            retryCount,
            isSuccess: false,
            errorMessage: `Transient HTTP ${response.status}; retrying after ${waitMs}ms`,
          });

          transientRetriesUsed += 1;
          retryCount += 1;
          await sleep(waitMs);
          continue;
        }

        let payload: unknown = null;
        if (response.status !== 204) {
          const rawText = await response.text();
          if (rawText.trim() !== '') {
            try {
              payload = JSON.parse(rawText) as unknown;
            } catch {
              throw new ZohoApiRequestError(
                `Non-JSON response received from Zoho API (${response.status})`,
                502,
                'ZOHO_INVALID_RESPONSE',
                {
                  httpStatus: response.status,
                  endpoint: relativeEndpoint,
                  durationMs: Date.now() - overallStartedAt,
                  retryCount,
                }
              );
            }
          }
        }

        if (!response.ok) {
          const providerErr =
            payload && typeof payload === 'object'
              ? (payload as { message?: string; code?: string | number }).message ??
                `HTTP ${response.status}`
              : `HTTP ${response.status}`;

          const safeError = redactErrorMessage(providerErr) ?? `HTTP ${response.status}`;
          if (
            response.status === 429 ||
            /\b(daily|day|24.?hour|quota exhausted|limit exceeded|maximum limit)\b/i.test(safeError)
          ) {
            await quotaGuard.recordRateLimit({
              provider: options.provider,
              retryAfterHeader: response.headers.get('retry-after'),
              errorMessage: safeError,
            });
          }

          await apiLogWriter.write({
            provider: options.provider,
            dealId: effectiveDealId,
            crmDealId: effectiveCrmDealId,
            correlationId,
            idempotencyKey: options.idempotencyKey,
            method,
            endpoint: relativeEndpoint,
            requestHeaders: safeLogHeaders,
            requestBody: safeRequestBody,
            responseStatus: response.status,
            responseBody: {
              providerCode:
                payload && typeof payload === 'object'
                  ? (payload as { code?: string | number }).code ?? null
                  : null,
              error: safeError,
            },
            durationMs: attemptDurationMs,
            retryCount,
            isSuccess: false,
            errorMessage: safeError,
          });

          throw new ZohoApiRequestError(
            `Zoho API request failed (${response.status}): ${safeError}`,
            response.status === 401 ? 401 : 502,
            response.status === 429 ? 'ZOHO_RATE_LIMITED' : 'ZOHO_API_ERROR',
            {
              httpStatus: response.status,
              endpoint: relativeEndpoint,
              durationMs: Date.now() - overallStartedAt,
              retryCount,
            }
          );
        }

        const validated = options.validateAndSummarize(response.status, payload);
        await quotaGuard.recordSuccess(options.provider);

        await apiLogWriter.write({
          provider: options.provider,
          dealId: effectiveDealId,
          crmDealId: effectiveCrmDealId,
          correlationId,
          idempotencyKey: options.idempotencyKey,
          method,
          endpoint: relativeEndpoint,
          requestHeaders: safeLogHeaders,
          requestBody: safeRequestBody,
          responseStatus: response.status,
          responseBody: validated.logSummary,
          durationMs: attemptDurationMs,
          retryCount,
          isSuccess: true,
        });

        return {
          provider: options.provider,
          endpoint: relativeEndpoint,
          httpStatus: response.status,
          durationMs: Date.now() - overallStartedAt,
          retryCount,
          tokenRefreshed,
          organizationId: tokenResult.organizationId,
          recordCount: validated.recordCount,
          ...(validated.hasMorePage !== undefined ? { hasMorePage: validated.hasMorePage } : {}),
          data: validated.data,
        };
      } catch (error) {
        if (error instanceof ZohoApiRequestError) {
          throw error;
        }

        const timedOut = isAbortOrTimeoutError(error);
        const attemptDurationMs = Date.now() - attemptStartedAt;

        if (timedOut && allowTransientRetry && transientRetriesUsed < maxTransientRetries) {
          const waitMs = parseRetryAfterMs(null, transientRetriesUsed);
          await apiLogWriter.write({
            provider: options.provider,
            dealId: effectiveDealId,
            crmDealId: effectiveCrmDealId,
            correlationId,
            idempotencyKey: options.idempotencyKey,
            method,
            endpoint: relativeEndpoint,
            requestHeaders: safeLogHeaders,
            requestBody: safeRequestBody,
            responseBody: { status: 'timeout_retry_scheduled', waitMs },
            durationMs: attemptDurationMs,
            retryCount,
            isSuccess: false,
            errorMessage: `Request timed out after ${timeoutMs}ms; retrying after ${waitMs}ms`,
          });

          transientRetriesUsed += 1;
          retryCount += 1;
          await sleep(waitMs);
          continue;
        }

        const durationMs = Date.now() - overallStartedAt;
        const safeError = timedOut
          ? `Zoho API request timed out after ${timeoutMs}ms`
          : redactErrorMessage(error instanceof Error ? error : 'Zoho API request failed') ??
            'Zoho API request failed';

        await apiLogWriter.write({
          provider: options.provider,
          dealId: effectiveDealId,
          crmDealId: effectiveCrmDealId,
          correlationId,
          idempotencyKey: options.idempotencyKey,
          method,
          endpoint: relativeEndpoint,
          requestHeaders: safeLogHeaders,
          requestBody: safeRequestBody,
          responseBody: { error: safeError, isTimeout: timedOut },
          durationMs: attemptDurationMs,
          retryCount,
          isSuccess: false,
          errorMessage: safeError,
        });

        throw new ZohoApiRequestError(
          safeError,
          timedOut ? 504 : 502,
          timedOut ? 'ZOHO_API_TIMEOUT' : 'ZOHO_API_REQUEST_FAILED',
          {
            httpStatus: null,
            endpoint: relativeEndpoint,
            durationMs,
            retryCount,
            isTimeout: timedOut,
            isUncertainOutcome: true,
          }
        );
      } finally {
        clearTimeout(timeoutHandle);
      }
    }
  }

  return {
    get<T>(options: ZohoGetRequestOptions<T>): Promise<ZohoGetResponse<T>> {
      return request({ ...options, method: 'GET' });
    },
    post<T>(options: Omit<ZohoRequestOptions<T>, 'method'>): Promise<ZohoGetResponse<T>> {
      return request({ ...options, method: 'POST', retryTransient: false });
    },
    put<T>(options: Omit<ZohoRequestOptions<T>, 'method'>): Promise<ZohoGetResponse<T>> {
      return request({ ...options, method: 'PUT', retryTransient: false });
    },
  };
}
