import { OAuthProvider } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import { sanitizeApiLogEntry } from '../backend/src/lib/redaction';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  createDiscoveryService,
  renderDiscoveryMarkdown,
} from '../backend/src/modules/discovery/discoveryService';

describe('CRM and Zoho Books data discovery (mocked HTTP)', () => {
  it('discovers field metadata first, queries records using metadata API names, matches entities, and redacts PII/secrets', async () => {
    const tokenProvider: TokenProvider = {
      async getValidAccessToken(provider) {
        return {
          connectionId: `conn_${provider.toLowerCase()}`,
          provider,
          accessToken:
            provider === OAuthProvider.CRM ? 'crm-live-token-secret' : 'books-live-token-secret',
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

    const recordedRequests: string[] = [];
    const apiLogEntries: unknown[] = [];
    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        apiLogEntries.push(
          sanitizeApiLogEntry({
            requestHeaders: entry.requestHeaders,
            requestBody: entry.requestBody,
            responseBody: entry.responseBody,
            errorMessage: entry.errorMessage,
          })
        );
      },
    };

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      recordedRequests.push(target);
      expect(init?.method).toBe('GET');

      if (target.endsWith('/crm/v7/settings/fields?module=Deals')) {
        return new Response(
          JSON.stringify({
            fields: [
              { api_name: 'Deal_Name', field_label: 'Deal Name', data_type: 'text', custom_field: false, system_mandatory: true },
              {
                api_name: 'Stage',
                field_label: 'Stage',
                data_type: 'picklist',
                custom_field: false,
                system_mandatory: true,
                pick_list_values: [
                  { display_value: 'Closed Won', actual_value: 'Closed Won' },
                  { display_value: 'Proposal', actual_value: 'Proposal' },
                ],
              },
              { api_name: 'Amount', field_label: 'Amount', data_type: 'currency', custom_field: false },
              { api_name: 'Go_Live_Date_Custom', field_label: 'Go-live Date', data_type: 'date', custom_field: true },
              { api_name: 'Books_Sync_Status', field_label: 'Books Sync Status', data_type: 'text', custom_field: true },
              { api_name: 'Contact_Email_Private', field_label: 'Email', data_type: 'email', custom_field: true },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith('/crm/v7/settings/fields?module=Accounts')) {
        return new Response(
          JSON.stringify({
            fields: [
              { api_name: 'Account_Name', field_label: 'Account Name', data_type: 'text', custom_field: false },
              { api_name: 'TRN_Number', field_label: 'VAT TRN', data_type: 'text', custom_field: true },
              { api_name: 'Phone', field_label: 'Phone', data_type: 'phone', custom_field: false },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith('/crm/v7/settings/fields?module=Contacts')) {
        return new Response(
          JSON.stringify({
            fields: [
              { api_name: 'Full_Name', field_label: 'Full Name', data_type: 'text', custom_field: false },
              { api_name: 'Account_Name', field_label: 'Account Name', data_type: 'lookup', custom_field: false },
              { api_name: 'Email', field_label: 'Email', data_type: 'email', custom_field: false },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith('/crm/v7/settings/fields?module=Products')) {
        return new Response(
          JSON.stringify({
            fields: [
              { api_name: 'Product_Name', field_label: 'Product Name', data_type: 'text', custom_field: false },
              { api_name: 'Product_Code', field_label: 'Product Code', data_type: 'text', custom_field: false },
              { api_name: 'Unit_Price', field_label: 'Unit Price', data_type: 'currency', custom_field: false },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.includes('/crm/v7/Deals?')) {
        // Must include exact metadata API name Go_Live_Date_Custom and exclude PII Email field
        if (target.includes('per_page=10')) {
          expect(target).toContain('Go_Live_Date_Custom');
          expect(target).not.toContain('Contact_Email_Private');
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'crm_deal_1',
                Deal_Name: 'Complyance Enterprise Deal',
                Stage: 'Closed Won',
                Amount: 120000,
                Go_Live_Date_Custom: '2026-12-15',
                Books_Sync_Status: 'Pending',
              },
            ],
            info: { count: 1, more_records: false },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/crm/v7/Accounts?')) {
        expect(target).toContain('TRN_Number');
        expect(target).not.toContain('Phone');
        return new Response(
          JSON.stringify({
            data: [{ id: 'crm_acc_1', Account_Name: 'Acme Gulf Trading LLC', TRN_Number: '100999888' }],
            info: { more_records: false },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/crm/v7/Contacts?')) {
        expect(target).not.toContain('Email');
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'crm_cnt_1',
                Full_Name: 'Sara Al Mansoori',
                Account_Name: { id: 'crm_acc_1', name: 'Acme Gulf Trading LLC' },
              },
            ],
            info: { more_records: false },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/crm/v7/Products?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'crm_prod_1',
                Product_Name: 'Complyance VAT Suite',
                Product_Code: 'COMP-VAT-01',
                Unit_Price: 120000,
              },
            ],
            info: { more_records: false },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/books/v3/contacts?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            contacts: [
              {
                contact_id: 'books_cnt_1',
                contact_name: 'Acme Gulf Trading LLC',
                company_name: 'Acme Gulf Trading LLC',
                contact_type: 'customer',
                status: 'active',
                currency_code: 'AED',
                email: 'private-billing@acmegulf.ae',
                phone: '+971501234567',
              },
            ],
            page_context: { has_more_page: false },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/books/v3/items?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            items: [
              {
                item_id: 'books_item_1',
                name: 'Complyance VAT Suite',
                sku: 'COMP-VAT-01',
                item_type: 'sales',
                product_type: 'service',
                rate: 120000,
                tax_name: 'UAE VAT 5%',
                tax_percentage: 5,
                status: 'active',
              },
            ],
            page_context: { has_more_page: false },
          }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected URL: ${target}`);
    });

    const discovery = createDiscoveryService({
      crm: createCrmClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter }),
    });

    const report = await discovery.runDiscovery('corr-disc-1');
    const markdown = renderDiscoveryMarkdown(report);

    expect(report.organizationId).toBe('170000552713');
    expect(report.dealCounts.totalScanned).toBe(1);
    expect(report.dealCounts.byStage).toEqual({ 'Closed Won': 1 });
    expect(report.customerMatchCandidates).toHaveLength(1);
    expect(report.customerMatchCandidates[0]).toMatchObject({
      crmModule: 'Accounts',
      crmId: 'crm_acc_1',
      booksContactId: 'books_cnt_1',
      matchBasis: 'exact_name',
    });
    expect(report.productMatchCandidates).toHaveLength(1);
    expect(report.productMatchCandidates[0]).toMatchObject({
      crmProductId: 'crm_prod_1',
      booksItemId: 'books_item_1',
      matchBasis: 'exact_sku',
    });

    expect(markdown).toContain('Go_Live_Date_Custom');
    expect(markdown).toContain('Books_Sync_Status');
    expect(markdown).toContain('Acme Gulf Trading LLC');
    expect(markdown).toContain('Complyance VAT Suite');

    // Ensure no tokens or private contact PII appear in markdown or ApiLog entries
    const logsSerialized = JSON.stringify(apiLogEntries);
    for (const forbidden of [
      'crm-live-token-secret',
      'books-live-token-secret',
      'private-billing@acmegulf.ae',
      '+971501234567',
    ]) {
      expect(markdown).not.toContain(forbidden);
      expect(logsSerialized).not.toContain(forbidden);
    }

    expect(recordedRequests.length).toBeGreaterThanOrEqual(10);
  });
});
