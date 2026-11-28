import crypto from 'node:crypto';
import { OAuthProvider } from '@prisma/client';
import { redactErrorMessage } from '../../lib/redaction';
import { ZohoApiRequestError, type ZohoGetResponse } from '../../lib/zohoHttpClient';
import { booksClient } from '../books/booksClient';
import { crmClient } from '../crm/crmClient';

export interface ConnectivityCheckResult {
  provider: OAuthProvider;
  endpoint: string;
  httpStatus: number | null;
  success: boolean;
  recordCount: number;
  durationMs: number;
  tokenRefreshed: boolean;
  error?: string;
}

export interface ConnectivityVerificationReport {
  overallSuccess: boolean;
  checkedAt: string;
  correlationId: string;
  results: ConnectivityCheckResult[];
}

export interface ConnectivityClients {
  crm: Pick<typeof crmClient, 'listDealsSample'>;
  books: Pick<typeof booksClient, 'listContactsSample' | 'listItemsSample'>;
}

async function runSingleCheck<T>(
  provider: OAuthProvider,
  fallbackEndpoint: string,
  fn: () => Promise<ZohoGetResponse<T>>
): Promise<ConnectivityCheckResult> {
  const startedAt = Date.now();
  try {
    const res = await fn();
    return {
      provider: res.provider,
      endpoint: res.endpoint,
      httpStatus: res.httpStatus,
      success: true,
      recordCount: res.recordCount,
      durationMs: res.durationMs,
      tokenRefreshed: res.tokenRefreshed,
    };
  } catch (error) {
    const durationMs =
      error instanceof ZohoApiRequestError ? error.durationMs : Date.now() - startedAt;
    const httpStatus = error instanceof ZohoApiRequestError ? error.httpStatus : null;
    const endpoint = error instanceof ZohoApiRequestError ? error.endpoint : fallbackEndpoint;
    const safeError =
      redactErrorMessage(error instanceof Error ? error : 'Connectivity check failed') ??
      'Connectivity check failed';

    return {
      provider,
      endpoint,
      httpStatus,
      success: false,
      recordCount: 0,
      durationMs,
      tokenRefreshed: false,
      error: safeError,
    };
  }
}

export function createConnectivityService(
  clients: ConnectivityClients = { crm: crmClient, books: booksClient }
) {
  return {
    async verifyZohoConnectivity(
      correlationId: string = crypto.randomUUID()
    ): Promise<ConnectivityVerificationReport> {
      const results = await Promise.all([
        runSingleCheck(OAuthProvider.CRM, '/crm/v7/Deals?per_page=5', () =>
          clients.crm.listDealsSample({ perPage: 5, correlationId })
        ),
        runSingleCheck(OAuthProvider.ZOHO_BOOKS, '/books/v3/contacts?per_page=5', () =>
          clients.books.listContactsSample({ perPage: 5, correlationId })
        ),
        runSingleCheck(OAuthProvider.ZOHO_BOOKS, '/books/v3/items?per_page=5', () =>
          clients.books.listItemsSample({ perPage: 5, correlationId })
        ),
      ]);

      return {
        overallSuccess: results.every((r) => r.success),
        checkedAt: new Date().toISOString(),
        correlationId,
        results,
      };
    },
  };
}

export const connectivityService = createConnectivityService();
