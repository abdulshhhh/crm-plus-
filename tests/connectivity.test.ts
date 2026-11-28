import { OAuthProvider } from '@prisma/client';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogEntryInput, ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import { sanitizeApiLogEntry } from '../backend/src/lib/redaction';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import { errorHandler, notFoundHandler } from '../backend/src/middleware/errorHandler';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createConnectivityRouter } from '../backend/src/modules/connectivity/connectivity.routes';
import { createConnectivityService } from '../backend/src/modules/connectivity/connectivityService';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';

function createMemoryApiLogWriter() {
  const entries: Array<ReturnType<typeof sanitizeApiLogEntry> & { raw: ApiLogEntryInput }> = [];
  const writer: ApiLogWriter = {
    async write(entry) {
      entries.push({
        ...sanitizeApiLogEntry({
          requestHeaders: entry.requestHeaders,
          requestBody: entry.requestBody,
          responseBody: entry.responseBody,
          errorMessage: entry.errorMessage,
        }),
        raw: entry,
      });
    },
  };
  return { entries, writer };
}

describe('Zoho API connectivity verification (mocked HTTP)', () => {
  it('calls UAE CRM and Books GET endpoints, logs sanitized ApiLogs, and omits secrets/customer PII', async () => {
    const tokenProvider: TokenProvider = {
      async getValidAccessToken(provider) {
        return {
          connectionId: `conn_${provider.toLowerCase()}`,
          provider,
          accessToken:
            provider === OAuthProvider.CRM ? 'crm-secret-token-123' : 'books-secret-token-456',
          organizationId: provider === OAuthProvider.ZOHO_BOOKS ? '170000552713' : null,
          region: 'ae',
          apiBaseUrl:
            provider === OAuthProvider.CRM
              ? 'https://www.zohoapis.ae/crm/v7'
              : 'https://www.zohoapis.ae/books/v3',
          tokenExpiresAt: new Date(Date.now() + 3600_000),
          refreshed: false,
        };
      },
    };

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      expect(init?.method).toBe('GET');

      if (target === 'https://www.zohoapis.ae/crm/v7/Deals?fields=id%2CStage&per_page=5') {
        expect((init?.headers as Record<string, string>).Authorization).toBe(
          'Zoho-oauthtoken crm-secret-token-123'
        );
        return new Response(
          JSON.stringify({
            data: [
              { id: 'deal_1', Stage: 'Closed Won', Deal_Name: 'Sensitive Customer Deal', Email: 'ceo@example.ae' },
              { id: 'deal_2', Stage: 'Negotiation', Deal_Name: 'Another Sensitive Deal' },
            ],
            info: { count: 2, more_records: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (target === 'https://www.zohoapis.ae/books/v3/contacts?organization_id=170000552713&per_page=5') {
        expect((init?.headers as Record<string, string>).Authorization).toBe(
          'Zoho-oauthtoken books-secret-token-456'
        );
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            contacts: [
              { contact_id: 'c_1', contact_name: 'Private Client LLC', email: 'finance@client.ae', phone: '+971500000000' },
            ],
            page_context: { has_more_page: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (target === 'https://www.zohoapis.ae/books/v3/items?organization_id=170000552713&per_page=5') {
        expect((init?.headers as Record<string, string>).Authorization).toBe(
          'Zoho-oauthtoken books-secret-token-456'
        );
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            items: [{ item_id: 'i_1' }, { item_id: 'i_2' }, { item_id: 'i_3' }],
            page_context: { has_more_page: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`Unexpected URL: ${target}`);
    });

    const { entries, writer } = createMemoryApiLogWriter();
    const service = createConnectivityService({
      crm: createCrmClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter: writer }),
      books: createBooksClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter: writer }),
    });

    const app = express();
    app.use(
      '/api/connectivity',
      createConnectivityRouter({
        service,
        authMiddleware: createApiAuthMiddleware(() => 'test-internal-key'),
      })
    );
    app.use(notFoundHandler);
    app.use(errorHandler);

    // Unauthenticated must be rejected
    const unauth = await request(app).get('/api/connectivity/zoho');
    expect(unauth.status).toBe(401);

    // Authenticated request succeeds with sanitized report
    const res = await request(app)
      .get('/api/connectivity/zoho')
      .set('Authorization', 'Bearer test-internal-key');

    expect(res.status).toBe(200);
    expect(res.body.overallSuccess).toBe(true);
    expect(res.body.results).toHaveLength(3);
    expect(res.body.results[0]).toMatchObject({
      provider: 'CRM',
      endpoint: '/crm/v7/Deals?fields=id%2CStage&per_page=5',
      httpStatus: 200,
      success: true,
      recordCount: 2,
    });
    expect(res.body.results[1]).toMatchObject({
      provider: 'ZOHO_BOOKS',
      endpoint: '/books/v3/contacts?organization_id=170000552713&per_page=5',
      httpStatus: 200,
      success: true,
      recordCount: 1,
    });
    expect(res.body.results[2]).toMatchObject({
      provider: 'ZOHO_BOOKS',
      endpoint: '/books/v3/items?organization_id=170000552713&per_page=5',
      httpStatus: 200,
      success: true,
      recordCount: 3,
    });

    // Verify neither response nor ApiLog entries contain tokens or customer PII
    const serializedRes = JSON.stringify(res.body);
    const serializedLogs = JSON.stringify(entries);
    for (const secretOrPii of [
      'crm-secret-token-123',
      'books-secret-token-456',
      'Sensitive Customer Deal',
      'ceo@example.ae',
      'Private Client LLC',
      'finance@client.ae',
      '+971500000000',
    ]) {
      expect(serializedRes).not.toContain(secretOrPii);
      expect(serializedLogs).not.toContain(secretOrPii);
    }

    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(entry.requestHeaders?.Authorization).toBe('[REDACTED]');
    }
  });

  it('handles expired 401 token by refreshing once through oauthTokenService and retrying', async () => {
    const getTokenCalls: Array<{ forceRefresh?: boolean }> = [];
    const tokenProvider: TokenProvider = {
      async getValidAccessToken(provider, options) {
        getTokenCalls.push({ forceRefresh: options?.forceRefresh });
        return {
          connectionId: 'conn_crm',
          provider,
          accessToken: options?.forceRefresh ? 'refreshed-crm-token' : 'stale-crm-token',
          organizationId: null,
          region: 'ae',
          apiBaseUrl: 'https://www.zohoapis.ae/crm/v7',
          tokenExpiresAt: new Date(Date.now() + 3600_000),
          refreshed: Boolean(options?.forceRefresh),
        };
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'INVALID_TOKEN', message: 'invalid oauth token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const { entries, writer } = createMemoryApiLogWriter();
    const crm = createCrmClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter: writer });

    const result = await crm.listDealsSample({ perPage: 5, correlationId: 'corr-retry-1' });

    expect(getTokenCalls).toEqual([{ forceRefresh: undefined }, { forceRefresh: true }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.httpStatus).toBe(204);
    expect(result.recordCount).toBe(0);
    expect(result.retryCount).toBe(1);
    expect(result.tokenRefreshed).toBe(true);
    expect(entries).toHaveLength(2);
    expect(JSON.stringify(entries)).not.toContain('stale-crm-token');
    expect(JSON.stringify(entries)).not.toContain('refreshed-crm-token');
  });

  it('detects Zoho Books provider error payloads even on HTTP 200', async () => {
    const tokenProvider: TokenProvider = {
      async getValidAccessToken(provider) {
        return {
          connectionId: `conn_${provider.toLowerCase()}`,
          provider,
          accessToken: 'valid-token',
          organizationId: provider === OAuthProvider.ZOHO_BOOKS ? '170000552713' : null,
          region: 'ae',
          apiBaseUrl:
            provider === OAuthProvider.CRM
              ? 'https://www.zohoapis.ae/crm/v7'
              : 'https://www.zohoapis.ae/books/v3',
          tokenExpiresAt: new Date(Date.now() + 3600_000),
          refreshed: false,
        };
      },
    };

    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const target = String(url);
      if (target.includes('/crm/')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (target.includes('/contacts')) {
        return new Response(JSON.stringify({ code: 57, message: 'You are not authorized' }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ code: 0, message: 'success', items: [] }), {
        status: 200,
      });
    });

    const { writer } = createMemoryApiLogWriter();
    const service = createConnectivityService({
      crm: createCrmClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter: writer }),
      books: createBooksClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter: writer }),
    });

    const report = await service.verifyZohoConnectivity('corr-err-1');
    expect(report.overallSuccess).toBe(false);
    expect(report.results[0].success).toBe(true);
    expect(report.results[1].success).toBe(false);
    expect(report.results[1].error).toContain('You are not authorized');
    expect(report.results[2].success).toBe(true);
  });
});
