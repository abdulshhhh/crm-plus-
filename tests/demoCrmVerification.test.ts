import { OAuthProvider } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  createDemoCrmVerificationService,
  KNOWN_DEMO_CRM_IDS,
  renderDemoCrmVerificationMarkdown,
} from '../backend/src/modules/demo/demoCrmVerificationService';

function makeTokenProvider(): TokenProvider {
  return {
    async getValidAccessToken(provider) {
      return {
        connectionId: 'conn_crm_1',
        provider,
        accessToken: 'mock-crm-token-secret',
        organizationId: null,
        region: 'ae',
        apiBaseUrl: 'https://www.zohoapis.ae/crm/v7',
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        refreshed: false,
      };
    },
  };
}

describe('Demo CRM records verification service (mocked HTTP)', () => {
  it('verifies all demo records, Deal-Product association, and generates sanitized Markdown report', async () => {
    const apiLogEntries: unknown[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      expect(init?.method).toBe('GET');

      if (target.endsWith(`/crm/v7/Accounts/${KNOWN_DEMO_CRM_IDS.accountId}`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: KNOWN_DEMO_CRM_IDS.accountId,
                Account_Name: 'Complyance Demo Technologies',
                Billing_City: 'Dubai',
                Billing_Country: 'United Arab Emirates',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith(`/crm/v7/Contacts/${KNOWN_DEMO_CRM_IDS.contactId}`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: KNOWN_DEMO_CRM_IDS.contactId,
                Full_Name: 'Alex Morgan',
                Email: 'alex.morgan.demo@complyance-demo.invalid',
                Phone: '+971-50-000-0199',
                Account_Name: { id: KNOWN_DEMO_CRM_IDS.accountId, name: 'Complyance Demo Technologies' },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith(`/crm/v7/Products/${KNOWN_DEMO_CRM_IDS.productId}`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: KNOWN_DEMO_CRM_IDS.productId,
                Product_Name: 'ERP Implementation Services',
                Product_Code: 'COMPLY-DEMO-ERP-001',
                Unit_Price: 120000,
                Product_Active: true,
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith(`/crm/v7/Deals/${KNOWN_DEMO_CRM_IDS.dealId}`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: KNOWN_DEMO_CRM_IDS.dealId,
                Deal_Name: 'Complyance ERP Implementation — Demo',
                Stage: 'Closed Won',
                Amount: 120000,
                $currency_symbol: 'AED',
                Closing_Date: '2026-11-28',
                Go_live_date: '2026-12-15T09:00:00+04:00',
                Integration_Status: 'pending',
                Zoho_sales_order_id: null,
                Account_Name: { id: KNOWN_DEMO_CRM_IDS.accountId, name: 'Complyance Demo Technologies' },
                Contact_Name: { id: KNOWN_DEMO_CRM_IDS.contactId, name: 'Alex Morgan' },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.includes(`/crm/v7/Deals/${KNOWN_DEMO_CRM_IDS.dealId}/Products`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: KNOWN_DEMO_CRM_IDS.productId,
                Product_Name: 'ERP Implementation Services',
                Product_Code: 'COMPLY-DEMO-ERP-001',
                Unit_Price: 120000,
                Product_Active: true,
              },
            ],
          }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected URL: ${target}`);
    });

    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        apiLogEntries.push(entry);
      },
    };

    const service = createDemoCrmVerificationService(
      createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter })
    );

    const report = await service.verifyDemoRecords(KNOWN_DEMO_CRM_IDS, 'corr-verify-1');
    const markdown = renderDemoCrmVerificationMarkdown(report);

    expect(report.overallPassed).toBe(true);
    expect(report.discrepancies).toEqual([]);
    expect(report.checks.every((c) => c.passed)).toBe(true);
    expect(report.relatedProducts).toHaveLength(1);

    expect(markdown).toContain('**PASS**');
    expect(markdown).toContain('Complyance ERP Implementation — Demo');
    expect(markdown).toContain('COMPLY-DEMO-ERP-001');
    expect(markdown).not.toContain('mock-crm-token-secret');
    expect(markdown).not.toContain('alex.morgan.demo@complyance-demo.invalid');
    expect(markdown).not.toContain('+971-50-000-0199');
    expect(JSON.stringify(apiLogEntries)).not.toContain('mock-crm-token-secret');
  });

  it('flags discrepancies when amount, stage, product link, or integration status fail checks', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const target = String(url);

      if (target.endsWith(`/crm/v7/Accounts/${KNOWN_DEMO_CRM_IDS.accountId}`)) {
        return new Response(
          JSON.stringify({ data: [{ id: KNOWN_DEMO_CRM_IDS.accountId, Account_Name: 'Complyance Demo Technologies' }] }),
          { status: 200 }
        );
      }
      if (target.endsWith(`/crm/v7/Contacts/${KNOWN_DEMO_CRM_IDS.contactId}`)) {
        return new Response(
          JSON.stringify({
            data: [{ id: KNOWN_DEMO_CRM_IDS.contactId, Full_Name: 'Alex Morgan', Account_Name: { id: KNOWN_DEMO_CRM_IDS.accountId } }],
          }),
          { status: 200 }
        );
      }
      if (target.endsWith(`/crm/v7/Products/${KNOWN_DEMO_CRM_IDS.productId}`)) {
        return new Response(
          JSON.stringify({
            data: [{ id: KNOWN_DEMO_CRM_IDS.productId, Product_Name: 'ERP Implementation Services', Product_Code: 'COMPLY-DEMO-ERP-001', Unit_Price: 120000, Product_Active: false }],
          }),
          { status: 200 }
        );
      }
      if (target.endsWith(`/crm/v7/Deals/${KNOWN_DEMO_CRM_IDS.dealId}`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: KNOWN_DEMO_CRM_IDS.dealId,
                Deal_Name: 'Complyance ERP Implementation — Demo',
                Stage: 'Negotiation',
                Amount: 50000,
                Closing_Date: '2026-12-01',
                Go_live_date: null,
                Integration_Status: 'Synced',
                Account_Name: { id: KNOWN_DEMO_CRM_IDS.accountId },
                Contact_Name: { id: KNOWN_DEMO_CRM_IDS.contactId },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (target.includes(`/crm/v7/Deals/${KNOWN_DEMO_CRM_IDS.dealId}/Products`)) {
        return new Response(null, { status: 204 });
      }

      throw new Error(`Unexpected URL: ${target}`);
    });

    const service = createDemoCrmVerificationService(
      createCrmClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      })
    );

    const report = await service.verifyDemoRecords(KNOWN_DEMO_CRM_IDS, 'corr-verify-fail');
    const markdown = renderDemoCrmVerificationMarkdown(report);

    expect(report.overallPassed).toBe(false);
    expect(report.discrepancies.length).toBeGreaterThanOrEqual(5);
    expect(markdown).toContain('FAIL');
    expect(markdown).toContain('Closed Won');
    expect(markdown).toContain('NOT associated');
  });
});
