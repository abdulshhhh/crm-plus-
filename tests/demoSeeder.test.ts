import { OAuthProvider } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  createDemoSeeder,
  DEMO_ACCOUNT_NAME,
  DEMO_CONTACT_EMAIL,
  DEMO_DEAL_CLOSING_DATE,
  DEMO_DEAL_GO_LIVE_DATE,
  DEMO_DEAL_NAME,
  DEMO_PRODUCT_CODE,
  DEMO_SEED_MARKER,
} from '../backend/src/modules/demo/demoSeeder';
import { parseSeedCliArgs } from '../backend/src/scripts/seedDemoCrm';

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

function makeMetadataResponse(moduleName: string) {
  const byModule: Record<string, unknown[]> = {
    Accounts: [
      { api_name: 'Account_Name', field_label: 'Account Name', data_type: 'text', custom_field: false, system_mandatory: true },
      { api_name: 'Billing_City', field_label: 'Billing City', data_type: 'text', custom_field: false },
      { api_name: 'Billing_Country', field_label: 'Billing Country', data_type: 'text', custom_field: false },
      { api_name: 'Description', field_label: 'Description', data_type: 'textarea', custom_field: false },
    ],
    Contacts: [
      { api_name: 'First_Name', field_label: 'First Name', data_type: 'text', custom_field: false },
      { api_name: 'Last_Name', field_label: 'Last Name', data_type: 'text', custom_field: false, system_mandatory: true },
      { api_name: 'Email', field_label: 'Email', data_type: 'email', custom_field: false },
      { api_name: 'Phone', field_label: 'Phone', data_type: 'phone', custom_field: false },
      { api_name: 'Account_Name', field_label: 'Account Name', data_type: 'lookup', custom_field: false },
      { api_name: 'Description', field_label: 'Description', data_type: 'textarea', custom_field: false },
    ],
    Products: [
      { api_name: 'Product_Name', field_label: 'Product Name', data_type: 'text', custom_field: false, system_mandatory: true },
      { api_name: 'Product_Code', field_label: 'Product Code', data_type: 'text', custom_field: false },
      { api_name: 'Unit_Price', field_label: 'Unit Price', data_type: 'currency', custom_field: false },
      { api_name: 'Product_Active', field_label: 'Product Active', data_type: 'boolean', custom_field: false },
      {
        api_name: 'Product_Category',
        field_label: 'Product Category',
        data_type: 'picklist',
        custom_field: false,
        pick_list_values: [
          { display_value: '-None-', actual_value: '-None-' },
          { display_value: 'Services', actual_value: 'Services' },
        ],
      },
      { api_name: 'Description', field_label: 'Description', data_type: 'textarea', custom_field: false },
    ],
    Deals: [
      { api_name: 'Deal_Name', field_label: 'Deal Name', data_type: 'text', custom_field: false, system_mandatory: true },
      {
        api_name: 'Stage',
        field_label: 'Stage',
        data_type: 'picklist',
        custom_field: false,
        system_mandatory: true,
        pick_list_values: [{ display_value: 'Closed Won', actual_value: 'Closed Won' }],
      },
      { api_name: 'Amount', field_label: 'Amount', data_type: 'currency', custom_field: false },
      { api_name: 'Closing_Date', field_label: 'Closing Date', data_type: 'date', custom_field: false },
      { api_name: 'Go_live_date', field_label: 'Go-live date', data_type: 'datetime', custom_field: true },
      {
        api_name: 'Integration_Status',
        field_label: 'Integration Status',
        data_type: 'picklist',
        custom_field: true,
        pick_list_values: [
          { display_value: 'Pending', actual_value: 'Pending' },
          { display_value: 'Synced', actual_value: 'Synced' },
        ],
      },
      { api_name: 'Account_Name', field_label: 'Account Name', data_type: 'lookup', custom_field: false },
      { api_name: 'Contact_Name', field_label: 'Contact Name', data_type: 'lookup', custom_field: false },
      { api_name: 'Description', field_label: 'Description', data_type: 'textarea', custom_field: false },
    ],
  };

  return new Response(JSON.stringify({ fields: byModule[moduleName] }), { status: 200 });
}

describe('Idempotent Demo CRM Data Seeder (mocked HTTP)', () => {
  it('runs in dry-run mode without performing any POST or PUT writes', async () => {
    const writeCalls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        writeCalls.push(`${method} ${target}`);
      }

      if (target.includes('/settings/fields?module=')) {
        const mod = new URL(target).searchParams.get('module')!;
        return makeMetadataResponse(mod);
      }

      if (target.includes('/search?')) {
        return new Response(null, { status: 204 });
      }

      throw new Error(`Unexpected call in dry-run: ${method} ${target}`);
    });

    const apiLogWriter: ApiLogWriter = { async write() {} };
    const seeder = createDemoSeeder(
      createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter })
    );

    const report = await seeder.seedDemoRecords({ execute: false, correlationId: 'corr-dry-1' });

    expect(report.mode).toBe('DRY_RUN');
    expect(report.marker).toBe(DEMO_SEED_MARKER);
    expect(report.productAssociationStrategy).toBe('DEAL_PRODUCTS_RELATED_LIST');
    expect(report.selectedIntegrationStatus).toBe('Pending');
    expect(report.selectedProductCategory).toBe('Services');
    expect(writeCalls).toEqual([]);
    expect(report.operations.map((o) => `${o.module}:${o.action}`)).toEqual([
      'Accounts:CREATE',
      'Contacts:CREATE',
      'Products:CREATE',
      'Deals:CREATE',
      'Deals/Products:ASSOCIATE',
    ]);
  });

  it('creates all missing demo records and associates Product to Deal on --execute', async () => {
    const createdBodies: Record<string, unknown> = {};
    const apiLogEntries: unknown[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';

      if (target.includes('/settings/fields?module=')) {
        const mod = new URL(target).searchParams.get('module')!;
        return makeMetadataResponse(mod);
      }

      if (target.includes('/search?')) {
        return new Response(null, { status: 204 });
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Accounts')) {
        createdBodies.Accounts = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'acc_demo_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Contacts')) {
        createdBodies.Contacts = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'cnt_demo_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Products')) {
        createdBodies.Products = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'prod_demo_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Deals')) {
        createdBodies.Deals = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'deal_demo_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'GET' && target.includes('/crm/v7/Deals/deal_demo_1/Products')) {
        return new Response(null, { status: 204 });
      }

      if (method === 'PUT' && target.endsWith('/crm/v7/Deals/deal_demo_1/Products')) {
        createdBodies.DealProduct = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success' }] }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected call: ${method} ${target}`);
    });

    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        apiLogEntries.push(entry);
      },
    };

    const seeder = createDemoSeeder(
      createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter })
    );

    const report = await seeder.seedDemoRecords({ execute: true, correlationId: 'corr-exec-1' });

    expect(report.mode).toBe('EXECUTED');
    expect(report.records).toEqual({
      accountId: 'acc_demo_1',
      contactId: 'cnt_demo_1',
      productId: 'prod_demo_1',
      dealId: 'deal_demo_1',
      productAssociated: true,
    });

    const dealBody = (createdBodies.Deals as { data: Array<Record<string, unknown>> }).data[0];
    expect(dealBody.Deal_Name).toBe(DEMO_DEAL_NAME);
    expect(dealBody.Stage).toBe('Closed Won');
    expect(dealBody.Amount).toBe(120000);
    expect(dealBody.Integration_Status).toBe('Pending');
    expect(dealBody.Account_Name).toEqual({ id: 'acc_demo_1' });
    expect(dealBody.Contact_Name).toEqual({ id: 'cnt_demo_1' });
    expect(createdBodies.DealProduct).toEqual({ data: [{ id: 'prod_demo_1' }] });

    expect(JSON.stringify(apiLogEntries)).not.toContain('mock-crm-token-secret');
  });

  it('reuses existing records on partial rerun without duplicating records', async () => {
    const postCalls: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';

      if (target.includes('/settings/fields?module=')) {
        const mod = new URL(target).searchParams.get('module')!;
        return makeMetadataResponse(mod);
      }

      if (method === 'GET' && target.includes('/Accounts/search')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'acc_existing', Account_Name: DEMO_ACCOUNT_NAME, Description: DEMO_SEED_MARKER }],
          }),
          { status: 200 }
        );
      }

      if (method === 'GET' && target.includes('/Contacts/search')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'cnt_existing', Email: DEMO_CONTACT_EMAIL, Description: DEMO_SEED_MARKER }],
          }),
          { status: 200 }
        );
      }

      if (method === 'GET' && target.includes('/Products/search')) {
        return new Response(null, { status: 204 });
      }

      if (method === 'GET' && target.includes('/Deals/search')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'deal_existing', Deal_Name: DEMO_DEAL_NAME, Description: DEMO_SEED_MARKER }],
          }),
          { status: 200 }
        );
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Products')) {
        postCalls.push('Products');
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'prod_created' } }] }),
          { status: 201 }
        );
      }

      if (method === 'GET' && target.includes('/Deals/deal_existing/Products')) {
        return new Response(null, { status: 204 });
      }

      if (method === 'PUT' && target.endsWith('/Deals/deal_existing/Products')) {
        postCalls.push('Deals/Products');
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success' }] }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected call: ${method} ${target}`);
    });

    const seeder = createDemoSeeder(
      createCrmClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      })
    );

    const report = await seeder.seedDemoRecords({ execute: true, correlationId: 'corr-partial-1' });

    // Only Products was missing, plus Deals/Products association
    expect(postCalls).toEqual(['Products', 'Deals/Products']);
    expect(report.records).toEqual({
      accountId: 'acc_existing',
      contactId: 'cnt_existing',
      productId: 'prod_created',
      dealId: 'deal_existing',
      productAssociated: true,
    });
    expect(DEMO_PRODUCT_CODE).toBe('COMPLY-DEMO-ERP-001');
  });

  it('includes Product_Details line item (qty 1, list_price 120000) during deal creation when Deals metadata has Product_Details', async () => {
    let createdDealBody: Record<string, unknown> | undefined;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';

      if (target.includes('/settings/fields?module=Deals')) {
        return new Response(
          JSON.stringify({
            fields: [
              { api_name: 'Deal_Name', field_label: 'Deal Name', data_type: 'text', custom_field: false, system_mandatory: true },
              {
                api_name: 'Stage',
                field_label: 'Stage',
                data_type: 'picklist',
                custom_field: false,
                pick_list_values: [{ display_value: 'Closed Won', actual_value: 'Closed Won' }],
              },
              { api_name: 'Amount', field_label: 'Amount', data_type: 'currency', custom_field: false },
              { api_name: 'Closing_Date', field_label: 'Closing Date', data_type: 'date', custom_field: false },
              { api_name: 'Account_Name', field_label: 'Account Name', data_type: 'lookup', custom_field: false },
              { api_name: 'Contact_Name', field_label: 'Contact Name', data_type: 'lookup', custom_field: false },
              { api_name: 'Product_Details', field_label: 'Product Details', data_type: 'subform', custom_field: true },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.includes('/settings/fields?module=')) {
        const mod = new URL(target).searchParams.get('module')!;
        return makeMetadataResponse(mod);
      }

      if (target.includes('/search?')) {
        return new Response(null, { status: 204 });
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Accounts')) {
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'acc_sf_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Contacts')) {
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'cnt_sf_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Products')) {
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'prod_sf_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'POST' && target.endsWith('/crm/v7/Deals')) {
        const body = JSON.parse(String(init?.body)) as { data: Array<Record<string, unknown>> };
        createdDealBody = body.data[0];
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'deal_sf_1' } }] }),
          { status: 201 }
        );
      }

      if (method === 'GET' && target.includes('/Deals/deal_sf_1/Products')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'prod_sf_1', Product_Name: 'ERP Implementation Services' }] }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected call: ${method} ${target}`);
    });

    const seeder = createDemoSeeder(
      createCrmClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      })
    );

    const report = await seeder.seedDemoRecords({ execute: true, correlationId: 'corr-subform-1' });
    expect(report.productAssociationStrategy).toBe('DEAL_PRODUCT_DETAILS_SUBFORM');
    expect(createdDealBody?.Amount).toBe(120000);
    expect(createdDealBody?.Product_Details).toEqual([
      {
        product: { id: 'prod_sf_1' },
        quantity: 1,
        list_price: 120000,
      },
    ]);
  });

  it('defaults to DRY_RUN when no flag is supplied and parses --execute / dates cleanly', () => {
    expect(DEMO_DEAL_CLOSING_DATE).toBe('2026-11-28');
    expect(DEMO_DEAL_GO_LIVE_DATE).toBe('2026-12-15T09:00:00+04:00');
    expect(parseSeedCliArgs([], {})).toEqual({ execute: false });
    expect(parseSeedCliArgs(['--dry-run'], {})).toEqual({ execute: false });
    expect(parseSeedCliArgs(['--execute'], {})).toEqual({ execute: true });
    expect(parseSeedCliArgs([], { npm_config_execute: 'true' })).toEqual({ execute: true });
    expect(parseSeedCliArgs(['--dry-run'], { npm_config_execute: 'true' })).toEqual({
      execute: false,
    });
  });
});
