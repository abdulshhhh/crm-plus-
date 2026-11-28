import { OAuthProvider } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import {
  createBooksClient,
  isSimulatedNonTaxLineItem,
} from '../backend/src/modules/books/booksClient';
import {
  REDACTED_VALUE,
  redactErrorMessage,
  redactHeaders,
  redactSensitiveData,
  sanitizeApiLogEntry,
} from '../backend/src/lib/redaction';

describe('API log redaction security', () => {
  it('redacts Authorization and token-bearing headers case-insensitively', () => {
    const redacted = redactHeaders({
      Authorization: 'Bearer super-secret-access-token',
      'Zoho-oauthtoken': '1000.abcdef.12345',
      'X-API-Key': 'crm-api-key-value',
      'Content-Type': 'application/json',
      'X-Correlation-Id': 'corr-123',
    });

    expect(redacted).toEqual({
      Authorization: REDACTED_VALUE,
      'Zoho-oauthtoken': REDACTED_VALUE,
      'X-API-Key': REDACTED_VALUE,
      'Content-Type': 'application/json',
      'X-Correlation-Id': 'corr-123',
    });
  });

  it('redacts access tokens, refresh tokens, client secrets, and nested payloads without altering safe metadata', () => {
    const payload = {
      organization_id: 'org_12345',
      grant_type: 'refresh_token',
      client_id: '1000.CLIENTID',
      client_secret: 'raw-client-secret',
      refresh_token: '1000.refresh.secret',
      accessToken: '1000.access.secret',
      nested: {
        webhookSecret: 'whsec_test_123',
        items: [{ id: 'item_1', secret: 'hidden-secret' }],
      },
      expires_in: 3600,
    };

    const sanitized = redactSensitiveData(payload);

    expect(sanitized).toEqual({
      organization_id: 'org_12345',
      grant_type: 'refresh_token',
      client_id: '1000.CLIENTID',
      client_secret: REDACTED_VALUE,
      refresh_token: REDACTED_VALUE,
      accessToken: REDACTED_VALUE,
      nested: {
        webhookSecret: REDACTED_VALUE,
        items: [{ id: 'item_1', secret: REDACTED_VALUE }],
      },
      expires_in: 3600,
    });
  });

  it('scrubs raw OAuth credentials from error messages and full ApiLog entries', () => {
    const rawError = new Error(
      'Zoho OAuth request failed: POST https://user:pass@accounts.zoho.com/oauth/v2/token?client_secret=sec123&refresh_token=ref456 with header Authorization: Bearer tok789'
    );

    const safeEntry = sanitizeApiLogEntry({
      requestHeaders: {
        authorization: 'Zoho-oauthtoken raw-token-abc',
        accept: 'application/json',
      },
      requestBody: {
        client_secret: 'sec123',
        refresh_token: 'ref456',
      },
      responseBody: {
        access_token: 'acc999',
        error: 'invalid_client',
      },
      errorMessage: rawError,
    });

    expect(safeEntry.requestHeaders).toEqual({
      authorization: REDACTED_VALUE,
      accept: 'application/json',
    });
    expect(safeEntry.requestBody).toEqual({
      client_secret: REDACTED_VALUE,
      refresh_token: REDACTED_VALUE,
    });
    expect(safeEntry.responseBody).toEqual({
      access_token: REDACTED_VALUE,
      error: 'invalid_client',
    });
    expect(safeEntry.errorMessage).not.toContain('sec123');
    expect(safeEntry.errorMessage).not.toContain('ref456');
    expect(safeEntry.errorMessage).not.toContain('tok789');
    expect(safeEntry.errorMessage).not.toContain('user:pass');
    expect(redactErrorMessage(rawError)).toContain(`Bearer ${REDACTED_VALUE}`);
  });

  it('redacts authorization code keys in all case variations while preserving ordinary business code fields', () => {
    const payload = {
      code: '1000.raw-oauth-code',
      CODE: '1000.upper-oauth-code',
      auth_code: '1000.snake-auth-code',
      authCode: '1000.camel-auth-code',
      authorization_code: '1000.full-snake-auth-code',
      authorizationCode: '1000.full-camel-auth-code',
      'Authorization-Code': '1000.kebab-auth-code',
      currency_code: 'AED',
      country_code: 'AE',
      postal_code: '00000',
      item_code: 'COMP-SUB-01',
      tax_code: 'VAT5',
      status_code: 200,
      error_code: 'NONE',
      amount: '126000.00',
    };

    const sanitized = redactSensitiveData(payload);

    expect(sanitized).toEqual({
      code: REDACTED_VALUE,
      CODE: REDACTED_VALUE,
      auth_code: REDACTED_VALUE,
      authCode: REDACTED_VALUE,
      authorization_code: REDACTED_VALUE,
      authorizationCode: REDACTED_VALUE,
      'Authorization-Code': REDACTED_VALUE,
      currency_code: 'AED',
      country_code: 'AE',
      postal_code: '00000',
      item_code: 'COMP-SUB-01',
      tax_code: 'VAT5',
      status_code: 200,
      error_code: 'NONE',
      amount: '126000.00',
    });
  });
});

describe('Books API log summary simulated non-tax line detection', () => {
  it('detects only genuine simulated non-tax service lines without misclassifying zero-tax lines', () => {
    expect(
      isSimulatedNonTaxLineItem({
        name: 'Demo-only VAT simulation (not a tax)',
        product_type: 'service',
      })
    ).toBe(true);

    expect(
      isSimulatedNonTaxLineItem({
        name: '  demo-only vat simulation (not a tax)  ',
        product_type: 'service',
      })
    ).toBe(true);

    expect(
      isSimulatedNonTaxLineItem({
        item_id: '12406000000006149',
        name: 'ERP Implementation Services',
      })
    ).toBe(false);

    expect(
      isSimulatedNonTaxLineItem({
        name: 'Advisory Workshop (Zero-Rated)',
        product_type: 'service',
      })
    ).toBe(false);

    expect(
      isSimulatedNonTaxLineItem({
        item_id: '12406000000009999',
        name: 'Demo-only VAT simulation (not a tax)',
        product_type: 'service',
      })
    ).toBe(false);

    expect(
      isSimulatedNonTaxLineItem({
        name: 'Demo-only VAT simulation (not a tax)',
        product_type: 'service',
        tax_id: '12406000000000100',
      })
    ).toBe(false);

    expect(
      isSimulatedNonTaxLineItem({
        name: 'Demo-only VAT simulation (not a tax)',
        product_type: 'goods',
      })
    ).toBe(false);
  });

  it('logs containsSimulatedNonTaxLine accurately on Sales Order and Invoice requests while preserving redaction', async () => {
    const tokenProvider: TokenProvider = {
      async getValidAccessToken() {
        return {
          connectionId: 'conn_books',
          provider: OAuthProvider.ZOHO_BOOKS,
          accessToken: 'super-secret-books-token',
          organizationId: '170000552713',
          region: 'ae',
          apiBaseUrl: 'https://www.zohoapis.ae/books/v3',
          tokenExpiresAt: new Date(Date.now() + 3600_000),
          refreshTokenPresent: true,
          refreshed: false,
        };
      },
    };

    const loggedEntries: Array<ReturnType<typeof sanitizeApiLogEntry>> = [];
    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        loggedEntries.push(sanitizeApiLogEntry(entry));
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (init?.method === 'POST' && url.includes('/books/v3/salesorders')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            salesorder: {
              salesorder_id: '12406000000006171',
              salesorder_number: 'SO-00001',
              customer_id: '12406000000009002',
              line_items: [],
            },
          }),
          { status: 201 }
        );
      }
      if (init?.method === 'POST' && url.includes('/books/v3/invoices')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              customer_id: '12406000000009002',
              line_items: [],
              payments: [],
            },
          }),
          { status: 201 }
        );
      }
      throw new Error(`Unexpected request: ${init?.method} ${url}`);
    });

    const books = createBooksClient({
      tokenProvider,
      fetchImpl: fetchMock as unknown as typeof fetch,
      apiLogWriter,
    });

    await books.createSalesOrder({
      customer_id: '12406000000009002',
      line_items: [
        { item_id: '12406000000006149', name: 'ERP Implementation Services', rate: 120000, quantity: 1 },
        { name: 'Demo-only VAT simulation (not a tax)', product_type: 'service', rate: 6000, quantity: 1 },
      ],
    });

    await books.createSalesOrder({
      customer_id: '12406000000009002',
      line_items: [
        { item_id: '12406000000006149', name: 'Zero-Tax Service', rate: 50000, quantity: 1 },
        { name: 'Custom Zero-Tax Advisory Fee', product_type: 'service', rate: 1000, quantity: 1 },
      ],
    });

    await books.createInvoice({
      customer_id: '12406000000009002',
      salesorder_id: '12406000000006171',
      line_items: [
        { salesorder_item_id: 'so_li_1', name: 'ERP Implementation Services', rate: 120000, quantity: 0.5 },
        {
          salesorder_item_id: 'so_li_2',
          name: 'Demo-only VAT simulation (not a tax)',
          product_type: 'service',
          rate: 6000,
          quantity: 0.5,
        },
      ],
    });

    await books.createInvoice({
      customer_id: '12406000000009002',
      line_items: [
        { item_id: '12406000000006149', name: 'Taxed Line', rate: 10000, quantity: 1, tax_id: 'tax_5' },
      ],
    });

    expect(loggedEntries).toHaveLength(4);
    expect(loggedEntries[0]?.requestHeaders).toEqual({
      Accept: 'application/json',
      Authorization: REDACTED_VALUE,
      'Content-Type': 'application/json',
    });
    expect(loggedEntries[0]?.requestBody).toMatchObject({
      resource: 'salesorders',
      hasTaxIds: false,
      containsSimulatedNonTaxLine: true,
    });
    expect(loggedEntries[1]?.requestBody).toMatchObject({
      resource: 'salesorders',
      hasTaxIds: false,
      containsSimulatedNonTaxLine: false,
    });
    expect(loggedEntries[2]?.requestBody).toMatchObject({
      resource: 'invoices',
      hasTaxIds: false,
      containsSimulatedNonTaxLine: true,
    });
    expect(loggedEntries[3]?.requestBody).toMatchObject({
      resource: 'invoices',
      hasTaxIds: true,
      containsSimulatedNonTaxLine: false,
    });
  });
});
