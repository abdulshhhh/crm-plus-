import { describe, expect, it } from 'vitest';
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
