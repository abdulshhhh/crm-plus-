import { OAuthProvider } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  createFirstDealAssessmentService,
  renderFirstDealAssessmentMarkdown,
} from '../backend/src/modules/discovery/firstDealAssessmentService';

describe('Closed Won deal qualification & mapping assessment (mocked HTTP)', () => {
  it('qualifies Closed Won deals, evaluates Books item 12406000000006149, and omits PII/secrets', async () => {
    const tokenProvider: TokenProvider = {
      async getValidAccessToken(provider) {
        return {
          connectionId: `conn_${provider.toLowerCase()}`,
          provider,
          accessToken: 'mock-access-token-secret',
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

    const apiLogWriter: ApiLogWriter = { async write() {} };

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      expect(init?.method).toBe('GET');

      if (target.includes('/crm/v7/Deals/search')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'deal_cw_1', Deal_Name: 'Morlong Associates', Stage: 'Closed Won' }],
            info: { more_records: false },
          }),
          { status: 200 }
        );
      }

      if (target.endsWith('/crm/v7/Deals/deal_cw_1')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'deal_cw_1',
                Deal_Name: 'Morlong Associates',
                Stage: 'Closed Won',
                Amount: 35000,
                Closing_Date: '2026-12-01',
                Account_Name: { id: 'acc_1', name: 'Morlong Associates (Sample)' },
                Contact_Name: { id: 'cnt_1', name: 'Mitsue Tollner (Sample)' },
                Go_live_date: null,
                Integration_Status: null,
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith('/crm/v7/Accounts/acc_1')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'acc_1',
                Account_Name: 'Morlong Associates (Sample)',
                Phone: '+1-555-0199',
                Billing_City: 'Dubai',
                Billing_Country: 'United Arab Emirates',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith('/crm/v7/Contacts/cnt_1')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'cnt_1',
                Full_Name: 'Mitsue Tollner (Sample)',
                Email: 'mitsue.private@example.com',
                Phone: '+1-555-0122',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.includes('/crm/v7/Deals/deal_cw_1/Products')) {
        return new Response(null, { status: 204 });
      }

      if (target.includes('/books/v3/items/12406000000006149')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            item: {
              item_id: '12406000000006149',
              name: 'ERP Implementation Services',
              item_type: 'sales_and_purchases',
              product_type: 'service',
              rate: 120000,
              status: 'active',
            },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/books/v3/contacts?')) {
        return new Response(
          JSON.stringify({ code: 0, message: 'success', contacts: [] }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected URL: ${target}`);
    });

    const service = createFirstDealAssessmentService({
      crm: createCrmClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter }),
    });

    const report = await service.assessFirstDeal('corr-assess-1');
    const markdown = renderFirstDealAssessmentMarkdown(report);

    expect(report.closedWonDeals).toHaveLength(1);
    expect(report.recommendedCandidate?.dealId).toBe('deal_cw_1');
    expect(report.recommendedCandidate?.canCreateBooksCustomer).toBe(true);
    expect(report.booksItemSuitability.suitable).toBe(true);
    expect(report.useExistingDealOrCreateDemo).toBe('CREATE_DEDICATED_DEMO_DEAL');

    expect(markdown).toContain('Morlong Associates');
    expect(markdown).toContain('12406000000006149');
    expect(markdown).toContain('ERP Implementation Services');
    expect(markdown).toContain('Create a dedicated fictional demo deal');

    // Ensure raw PII (personal email/phone) and tokens are not in markdown
    expect(markdown).not.toContain('mitsue.private@example.com');
    expect(markdown).not.toContain('+1-555-0199');
    expect(markdown).not.toContain('+1-555-0122');
    expect(markdown).not.toContain('mock-access-token-secret');
  });
});
