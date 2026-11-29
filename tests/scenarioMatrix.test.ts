import {
  CustomerMatchStatus,
  DealIntegrationStatus,
  InvoiceStatus,
  MilestoneInvoiceStatus,
  MilestoneTriggerStatus,
  MilestoneType,
  OAuthProvider,
  PaymentStatus,
  Prisma,
  SalesOrderStatus,
  TaxMode,
  type Customer,
  type Deal,
  type Invoice,
  type Milestone,
  type Payment,
  type PaymentAllocation,
  type SalesOrder,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  DEMO_CUSTOMERS_V2,
  DEMO_DATASET_V2_MARKER,
  DEMO_DEALS_V2,
  DEMO_PRODUCTS_V2,
  PRESERVED_DUAL_INVOICE_DEMO_RECORDS,
  PRESERVED_LIVE_DEMO_RECORDS,
  createDemoDatasetV2Seeder,
} from '../backend/src/modules/demo/demoDatasetV2';
import {
  assertNotPreservedProductionAccountId,
  assertNotPreservedProductionContactId,
  assertNotPreservedProductionDealId,
  createDemoDatasetV2Workflow,
  type ProductMappingRepository,
} from '../backend/src/modules/demo/demoDatasetV2Workflow';
import { parseSyncDatasetV2CliArgs } from '../backend/src/scripts/syncDemoDatasetV2';
import {
  buildFinanceOverview,
  computeCollectionsAging,
  type DealGraphInput,
} from '../backend/src/modules/finance/dashboardService';
import {
  calculateMilestoneSchedule,
  roundCurrency,
} from '../backend/src/modules/finance/financialCalculator';
import { computeDealFinancialMetrics } from '../backend/src/modules/payments/paymentSyncService';
import { parseDemoDatasetV2CliArgs } from '../backend/src/scripts/seedDemoDatasetV2';

function makeTokenProvider(): TokenProvider {
  return {
    async getValidAccessToken(provider) {
      return {
        connectionId: `conn_${provider.toLowerCase()}`,
        provider,
        accessToken: 'test-token-redacted',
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
}

describe('Task 017 — Demo dataset V2, 20-scenario coverage & Prisma.Decimal financial validation', () => {
  it('1. defines >= 15 fictional customers and 20 scenario deals, preserves live demo records, and avoids duplicate creates on re-run', async () => {
    expect(DEMO_CUSTOMERS_V2.length).toBeGreaterThanOrEqual(15);
    expect(DEMO_DEALS_V2.length).toBe(20);
    expect(DEMO_CUSTOMERS_V2.some((c) => c.accountName === PRESERVED_LIVE_DEMO_RECORDS.customerName)).toBe(false);
    expect(DEMO_CUSTOMERS_V2.every((c) => c.contactEmail.endsWith('.invalid'))).toBe(true);

    const scenarioNums = new Set(DEMO_DEALS_V2.map((d) => d.scenarioNumber));
    expect(scenarioNums.size).toBe(20);

    // Offline CLI dry-run check
    expect(parseDemoDatasetV2CliArgs([], {})).toEqual({ execute: false, offline: false });
    expect(parseDemoDatasetV2CliArgs(['--offline'], {})).toEqual({ execute: false, offline: true });
    expect(parseDemoDatasetV2CliArgs(['--execute', '--dry-run'], {})).toEqual({
      execute: false,
      offline: false,
    });

    // Simulate in-memory CRM state across dry-run -> execute -> idempotent re-run
    const crmAccounts = new Map<string, Record<string, unknown>>();
    const crmContacts = new Map<string, Record<string, unknown>>();
    const crmProducts = new Map<string, Record<string, unknown>>();
    const crmDeals = new Map<string, Record<string, unknown>>();
    const crmDealProducts = new Map<string, Array<Record<string, unknown>>>();
    const apiLogs: Array<Record<string, unknown>> = [];
    let seq = 1;

    const crmFetch = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/crm/v7/settings/fields?module=')) {
        const mod = target.split('module=')[1].split('&')[0];
        const fieldsByMod: Record<string, string[]> = {
          Accounts: ['Account_Name', 'Billing_City', 'Billing_Country', 'Description'],
          Contacts: ['First_Name', 'Last_Name', 'Email', 'Phone', 'Account_Name', 'Description'],
          Products: ['Product_Name', 'Product_Code', 'Unit_Price', 'Product_Active', 'Description'],
          Deals: [
            'Deal_Name',
            'Stage',
            'Amount',
            'Closing_Date',
            'Go_live_date',
            'Integration_Status',
            'Account_Name',
            'Contact_Name',
            'Description',
          ],
        };
        return new Response(
          JSON.stringify({
            fields: (fieldsByMod[mod] ?? []).map((api_name) => ({
              api_name,
              field_label: api_name,
              data_type: 'text',
              read_only: false,
              pick_list_values:
                api_name === 'Stage' ? [{ actual_value: 'Closed Won', display_value: 'Closed Won' }] : [],
            })),
          }),
          { status: 200 }
        );
      }

      if (target.includes('/crm/v7/') && target.includes('/search?criteria=')) {
        const parsed = new URL(target);
        const mod = parsed.pathname.split('/')[3];
        const criteria = parsed.searchParams.get('criteria') ?? '';
        const matchVal = criteria.split(':equals:')[1]?.replace(/\)$/, '') ?? '';
        const store =
          mod === 'Accounts'
            ? crmAccounts
            : mod === 'Contacts'
              ? crmContacts
              : mod === 'Products'
                ? crmProducts
                : crmDeals;
        const field =
          mod === 'Accounts'
            ? 'Account_Name'
            : mod === 'Contacts'
              ? 'Email'
              : mod === 'Products'
                ? 'Product_Code'
                : 'Deal_Name';
        const matched = Array.from(store.values()).filter((r) => r[field] === matchVal);
        return matched.length > 0
          ? new Response(JSON.stringify({ data: matched, info: { more_records: false } }), {
              status: 200,
            })
          : new Response(null, { status: 204 });
      }

      if (init?.method === 'GET' && target.includes('/Products?')) {
        const dealId = target.split('/Deals/')[1].split('/Products')[0];
        const rows = crmDealProducts.get(dealId) ?? [];
        return rows.length > 0
          ? new Response(JSON.stringify({ data: rows }), { status: 200 })
          : new Response(null, { status: 204 });
      }

      if (init?.method === 'PUT' && target.includes('/Products')) {
        const dealId = target.split('/Deals/')[1].split('/Products')[0];
        const body = JSON.parse(String(init.body)) as { data: Array<{ id: string }> };
        const arr = crmDealProducts.get(dealId) ?? [];
        arr.push({ id: body.data[0].id, Product_Name: 'Mapped Product', Product_Code: 'X' });
        crmDealProducts.set(dealId, arr);
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: dealId } }] }),
          { status: 200 }
        );
      }

      if (init?.method === 'POST' && target.includes('/crm/v7/')) {
        const mod = target.split('/crm/v7/')[1].split('?')[0];
        const body = JSON.parse(String(init.body)) as { data: Array<Record<string, unknown>> };
        const id = `${mod.toLowerCase()}_${seq++}`;
        const rec = { id, ...body.data[0] };
        const store =
          mod === 'Accounts'
            ? crmAccounts
            : mod === 'Contacts'
              ? crmContacts
              : mod === 'Products'
                ? crmProducts
                : crmDeals;
        store.set(id, rec);
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id } }] }),
          { status: 201 }
        );
      }

      throw new Error(`Unexpected URL: ${target}`);
    });

    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        apiLogs.push(entry as unknown as Record<string, unknown>);
      },
    };
    const crm = createCrmClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: crmFetch,
      apiLogWriter,
    });
    const seeder = createDemoDatasetV2Seeder(crm);

    // Dry-run performs 0 CRM POST writes
    const dryReport = await seeder.generateReport({ execute: false });
    expect(dryReport.mode).toBe('DRY_RUN');
    expect(dryReport.marker).toBe(DEMO_DATASET_V2_MARKER);
    expect(dryReport.counts).toMatchObject({
      preservedCustomers: 2,
      v2FictionalCustomers: 15,
      totalCustomersRepresented: 17,
      v2Products: DEMO_PRODUCTS_V2.length,
      preservedDeals: 2,
      v2Deals: 20,
      totalDealsRepresented: 22,
      scenariosCovered: 20,
      eligibleForBooksSalesOrder: 17,
      intentionallyBlockedScenarios: 2,
    });
    expect(dryReport.scenarios.every((s) => s.isSimulatedLocalScenario === false)).toBe(true);
    expect(
      dryReport.operations.some((op) => (op.action as string) === 'SIMULATED_ONLY_PLAN')
    ).toBe(false);
    // Every deal must match its product SKU unitPrice exactly without guessing or price alteration
    const productByKey = new Map(DEMO_PRODUCTS_V2.map((p) => [p.key, p]));
    for (const deal of DEMO_DEALS_V2) {
      const prod = productByKey.get(deal.productKey);
      expect(prod).toBeDefined();
      expect(prod!.unitPrice).toBe(deal.amountSubtotalAed);
    }
    expect(crmAccounts.size).toBe(0);
    expect(crmDeals.size).toBe(0);

    // Execute populates 15 accounts, 15 contacts, 2 products, 20 deals, 20 product associations
    const execReport = await seeder.generateReport({ execute: true });
    expect(execReport.mode).toBe('EXECUTED');
    expect(crmAccounts.size).toBe(DEMO_CUSTOMERS_V2.length);
    expect(crmContacts.size).toBe(DEMO_CUSTOMERS_V2.length);
    expect(crmProducts.size).toBe(DEMO_PRODUCTS_V2.length);
    expect(crmDeals.size).toBe(DEMO_DEALS_V2.length);
    expect(apiLogs.length).toBeGreaterThan(0);

    // Re-run is 100% idempotent (0 new CRM records created)
    const rerunReport = await seeder.generateReport({ execute: true });
    expect(crmAccounts.size).toBe(DEMO_CUSTOMERS_V2.length);
    expect(crmDeals.size).toBe(DEMO_DEALS_V2.length);
    expect(
      rerunReport.operations.some((op) => op.entityKind === 'Deal' && op.action === 'CREATE')
    ).toBe(false);
  });

  it('2. validates Prisma.Decimal math, cross-deal single-payment allocation, void/delete exclusion, rounding, and customer aging buckets', () => {
    const asOf = new Date('2026-11-28T12:00:00.000Z');
    const customer: Customer = {
      id: 'cust_shared',
      name: 'Crescent Dune Logistics LLC',
      email: 'billing@fictional-comply-demo.invalid',
      phone: null,
      companyName: 'Crescent Dune Logistics LLC',
      crmCustomerId: '8626000000500001',
      zohoContactId: '12406000000050001',
      taxId: null,
      currency: 'AED',
      matchingStatus: CustomerMatchStatus.MATCHED,
      matchedAt: asOf,
      matchFailureReason: null,
      createdAt: asOf,
      updatedAt: asOf,
    };

    const deal1: Deal = {
      id: 'd1',
      crmDealId: '8626000000501001',
      customerId: customer.id,
      title: 'Deal One ERP',
      dealValue: new Prisma.Decimal('100000.00'),
      vatRate: new Prisma.Decimal('0.00'),
      vatAmount: new Prisma.Decimal('0.00'),
      simulatedVatAmount: new Prisma.Decimal('5000.00'),
      totalAmount: new Prisma.Decimal('105000.00'),
      taxMode: TaxMode.DEMO_SIMULATED_VAT,
      currency: 'AED',
      stage: 'Closed Won',
      goLiveDate: new Date('2026-12-15T00:00:00.000Z'),
      closedWonAt: asOf,
      integrationStatus: DealIntegrationStatus.SYNCED,
      idempotencyKey: 'deal:d1',
      lastError: null,
      createdAt: asOf,
      updatedAt: asOf,
    };
    const deal2: Deal = {
      ...deal1,
      id: 'd2',
      crmDealId: '8626000000501002',
      title: 'Deal Two Cloud',
      dealValue: new Prisma.Decimal('80000.00'),
      simulatedVatAmount: new Prisma.Decimal('4000.00'),
      totalAmount: new Prisma.Decimal('84000.00'),
      idempotencyKey: 'deal:d2',
    };

    const so1: SalesOrder = {
      id: 'so1',
      zohoSalesOrderId: 'z_so1',
      zohoSalesOrderNumber: 'SO-101',
      dealId: deal1.id,
      subtotalAmount: deal1.dealValue,
      taxAmount: new Prisma.Decimal('0.00'),
      simulatedVatAmount: deal1.simulatedVatAmount,
      totalAmount: deal1.totalAmount,
      taxMode: TaxMode.DEMO_SIMULATED_VAT,
      currency: 'AED',
      status: SalesOrderStatus.OPEN,
      idempotencyKey: 'so:101',
      lastError: null,
      syncedAt: asOf,
      createdAt: asOf,
      updatedAt: asOf,
    };
    const so2: SalesOrder = {
      ...so1,
      id: 'so2',
      zohoSalesOrderId: 'z_so2',
      zohoSalesOrderNumber: 'SO-102',
      dealId: deal2.id,
      subtotalAmount: deal2.dealValue,
      simulatedVatAmount: deal2.simulatedVatAmount,
      totalAmount: deal2.totalAmount,
      idempotencyKey: 'so:102',
    };

    const ms1: Milestone = {
      id: 'ms1',
      dealId: deal1.id,
      milestoneType: MilestoneType.SIGNING,
      label: 'Signing',
      sequenceOrder: 1,
      percentage: new Prisma.Decimal('50.00'),
      subtotalAmount: new Prisma.Decimal('50000.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      simulatedVatAmount: new Prisma.Decimal('2500.00'),
      amount: new Prisma.Decimal('52500.00'),
      taxMode: TaxMode.DEMO_SIMULATED_VAT,
      currency: 'AED',
      dueDaysAfterGoLive: null,
      dueDate: new Date('2026-10-15T00:00:00.000Z'), // 44 days overdue -> 31-60 bucket
      triggerStatus: MilestoneTriggerStatus.TRIGGERED,
      triggeredAt: asOf,
      invoiceStatus: MilestoneInvoiceStatus.PARTIALLY_PAID,
      idempotencyKey: 'ms:101',
      lastError: null,
      createdAt: asOf,
      updatedAt: asOf,
    };
    const ms2: Milestone = {
      ...ms1,
      id: 'ms2',
      dealId: deal2.id,
      amount: new Prisma.Decimal('42000.00'),
      dueDate: new Date('2026-08-01T00:00:00.000Z'), // 119 days overdue -> 90+ bucket
      idempotencyKey: 'ms:102',
    };

    // Single payment of AED 50,000 split: 30,000 to Deal 1 INV-101, 20,000 to Deal 2 INV-102
    const sharedPayment: Payment = {
      id: 'pay_shared',
      zohoPaymentId: 'z_pay_shared',
      zohoPaymentNumber: 'PAY-SHARED',
      customerId: customer.id,
      amount: new Prisma.Decimal('50000.00'),
      unallocatedAmount: new Prisma.Decimal('0.00'),
      currency: 'AED',
      paymentDate: asOf,
      paymentMode: 'banktransfer',
      referenceNumber: 'SHARED-MULTI-DEAL',
      status: PaymentStatus.ALLOCATED,
      idempotencyKey: 'pay:shared',
      voidedAt: null,
      lastError: null,
      createdAt: asOf,
      updatedAt: asOf,
    };

    const alloc1: PaymentAllocation & { payment: Payment } = {
      id: 'alloc_d1',
      paymentId: sharedPayment.id,
      invoiceId: 'inv_d1',
      allocatedAmount: new Prisma.Decimal('30000.00'),
      currency: 'AED',
      allocatedAt: asOf,
      idempotencyKey: 'alloc:d1',
      createdAt: asOf,
      updatedAt: asOf,
      payment: sharedPayment,
    };
    const alloc2: PaymentAllocation & { payment: Payment } = {
      ...alloc1,
      id: 'alloc_d2',
      invoiceId: 'inv_d2',
      allocatedAmount: new Prisma.Decimal('20000.00'),
      idempotencyKey: 'alloc:d2',
    };

    const inv1: Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> } = {
      id: 'inv_d1',
      zohoInvoiceId: 'z_inv_d1',
      zohoInvoiceNumber: 'INV-101',
      salesOrderId: so1.id,
      milestoneId: ms1.id,
      subtotalAmount: new Prisma.Decimal('50000.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      simulatedVatAmount: new Prisma.Decimal('2500.00'),
      amount: new Prisma.Decimal('52500.00'),
      balanceDue: new Prisma.Decimal('22500.00'),
      taxMode: TaxMode.DEMO_SIMULATED_VAT,
      currency: 'AED',
      issuedAt: new Date('2026-10-15T00:00:00.000Z'),
      dueDate: new Date('2026-10-15T00:00:00.000Z'),
      status: InvoiceStatus.PARTIALLY_PAID,
      voidedAt: null,
      voidReason: null,
      deletedAt: null,
      deletedReason: null,
      idempotencyKey: 'inv:d1',
      lastError: null,
      createdAt: asOf,
      updatedAt: asOf,
      paymentAllocations: [alloc1],
    };

    const inv2: Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> } = {
      ...inv1,
      id: 'inv_d2',
      zohoInvoiceId: 'z_inv_d2',
      zohoInvoiceNumber: 'INV-102',
      salesOrderId: so2.id,
      milestoneId: ms2.id,
      subtotalAmount: new Prisma.Decimal('40000.00'),
      simulatedVatAmount: new Prisma.Decimal('2000.00'),
      amount: new Prisma.Decimal('42000.00'),
      balanceDue: new Prisma.Decimal('22000.00'),
      issuedAt: new Date('2026-08-01T00:00:00.000Z'),
      dueDate: new Date('2026-08-01T00:00:00.000Z'),
      idempotencyKey: 'inv:d2',
      paymentAllocations: [alloc2],
    };

    // Voided and Deleted invoices must NEVER be counted in totals or aging
    const invVoided = {
      ...inv1,
      id: 'inv_void',
      zohoInvoiceId: 'z_inv_void',
      status: InvoiceStatus.VOID,
      balanceDue: new Prisma.Decimal('0.00'),
      paymentAllocations: [],
    };
    const invDeleted = {
      ...inv1,
      id: 'inv_deleted',
      zohoInvoiceId: 'z_inv_del',
      status: InvoiceStatus.DELETED,
      balanceDue: new Prisma.Decimal('0.00'),
      paymentAllocations: [],
    };

    const graph1: DealGraphInput = {
      deal: { ...deal1, customer, salesOrders: [so1], milestones: [ms1] },
      invoices: [inv1, invVoided, invDeleted],
    };
    const graph2: DealGraphInput = {
      deal: { ...deal2, customer, salesOrders: [so2], milestones: [ms2] },
      invoices: [inv2],
    };

    // Deal 1 counts only 30,000 collected (never full 50,000)
    const m1 = computeDealFinancialMetrics({ graph: graph1, now: asOf });
    expect(m1.totalInvoiced).toBe('52500.00');
    expect(m1.totalCollected).toBe('30000.00');
    expect(m1.unpaidInvoicedAmount).toBe('22500.00');
    expect(m1.uninvoicedAmount).toBe('52500.00');
    expect(m1.overdueAmount).toBe('22500.00');
    expect(m1.collectedPercentage).toBe('28.57');

    // Deal 2 counts only 20,000 collected (never full 50,000)
    const m2 = computeDealFinancialMetrics({ graph: graph2, now: asOf });
    expect(m2.totalInvoiced).toBe('42000.00');
    expect(m2.totalCollected).toBe('20000.00');
    expect(m2.unpaidInvoicedAmount).toBe('22000.00');
    expect(m2.uninvoicedAmount).toBe('42000.00');
    expect(m2.overdueAmount).toBe('22000.00');

    // Combined overview sums to 50,000 collected without double-counting shared payment
    const overview = buildFinanceOverview({
      graphs: [graph1, graph2],
      payments: [sharedPayment],
      asOf,
      configuredTaxMode: 'DEMO_SIMULATED_VAT',
    });
    expect(overview.metrics.totalSalesOrderValue).toBe('189000.00');
    expect(overview.metrics.totalInvoiced).toBe('94500.00');
    expect(overview.metrics.totalCollected).toBe('50000.00');
    expect(overview.metrics.unpaidInvoicedAmount).toBe('44500.00');
    expect(overview.metrics.uninvoicedAmount).toBe('94500.00');
    expect(overview.metrics.overdueAmount).toBe('44500.00');

    // Collections aging puts 22,500 in 31-60d and 22,000 in 90+d (unpaid balances only)
    const aging = computeCollectionsAging({ graphs: [graph1, graph2], asOf });
    expect(aging.totals).toEqual({
      current: '0.00',
      days1To30: '0.00',
      days31To60: '22500.00',
      days61To90: '0.00',
      days90Plus: '22000.00',
      totalOutstanding: '44500.00',
      totalOverdue: '44500.00',
    });

    // Rounding validation: 33.33 / 33.33 / 33.34 always reconciles to exact total
    const oddSchedule = calculateMilestoneSchedule({
      subtotalAmount: '100.01',
      vatRate: '5.00',
      taxMode: 'DEMO_SIMULATED_VAT',
      milestones: [
        { milestoneType: 'SIGNING', percentage: '33.33' },
        { milestoneType: 'GO_LIVE', percentage: '33.33' },
        { milestoneType: 'FINAL', percentage: '33.34' },
      ],
    });
    const sumAmounts = oddSchedule.milestones.reduce(
      (acc, ms) => acc.add(ms.amount),
      new Prisma.Decimal('0.00')
    );
    expect(roundCurrency(sumAmounts).equals(oddSchedule.contract.totalAmount)).toBe(true);
  });

  it('3. syncs V2 product mappings matching exact unit prices, enforces per-deal controls, preserves S13/S14 blocks and production deals, and is idempotent', async () => {
    expect(() => parseSyncDatasetV2CliArgs([], {})).toThrow(
      'Specify an explicit action'
    );
    expect(() =>
      parseSyncDatasetV2CliArgs(['--sync-customers', '--issue-signing'], {})
    ).toThrow('--issue-signing and --process-due require explicit');
    expect(parseSyncDatasetV2CliArgs(['--deal-key=deal-v2-05', '--issue-signing'], {})).toEqual({
      execute: false,
      syncMappings: false,
      syncCustomers: false,
      dealKey: 'deal-v2-05',
      issueSigning: true,
      processDueForDeal: false,
      taxMode: 'DEMO_SIMULATED_VAT',
    });

    expect(() => assertNotPreservedProductionDealId(PRESERVED_LIVE_DEMO_RECORDS.crmDealId)).toThrow(
      'Safety block'
    );
    expect(() =>
      assertNotPreservedProductionDealId(PRESERVED_DUAL_INVOICE_DEMO_RECORDS.crmDealId)
    ).toThrow('Safety block');

    const booksItems = new Map<string, { item_id: string; name: string; sku?: string; rate: number }>([
      [
        '12406000000006149',
        {
          item_id: '12406000000006149',
          name: 'ERP Implementation Services',
          sku: 'COMPLY-DEMO-ERP-001',
          rate: 120000,
        },
      ],
    ]);
    let itemSeq = 1;
    let createItemCount = 0;

    const booksFetch = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';
      if (method === 'GET' && target.includes('/books/v3/items?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            items: Array.from(booksItems.values()).map((it) => ({
              ...it,
              status: 'active',
              product_type: 'service',
              item_type: 'sales',
            })),
          }),
          { status: 200 }
        );
      }
      if (method === 'POST' && target.includes('/books/v3/items?')) {
        createItemCount += 1;
        const body = JSON.parse(String(init?.body)) as { name: string; sku: string; rate: number };
        const id = `books_v2_item_${itemSeq++}`;
        booksItems.set(id, { item_id: id, name: body.name, sku: body.sku, rate: body.rate });
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            item: { item_id: id, name: body.name, sku: body.sku, rate: body.rate, status: 'active' },
          }),
          { status: 201 }
        );
      }
      throw new Error(`Unexpected Books call: ${method} ${target}`);
    });

    const mappings = new Map<string, { id: string; crmProductId: string; crmProductName: string | null; zohoItemId: string; zohoItemName: string | null; defaultUnitPrice: Prisma.Decimal | null; currency: string; isActive: boolean; createdAt: Date; updatedAt: Date }>();
    const mappingRepo: ProductMappingRepository = {
      async findByCrmProductId(crmProductId) {
        return mappings.get(crmProductId) ?? null;
      },
      async upsertMapping(data) {
        const existing = mappings.get(data.crmProductId);
        const row = {
          id: existing?.id ?? `pm_${mappings.size + 1}`,
          crmProductId: data.crmProductId,
          crmProductName: data.crmProductName,
          zohoItemId: data.zohoItemId,
          zohoItemName: data.zohoItemName,
          defaultUnitPrice: data.defaultUnitPrice,
          currency: data.currency,
          isActive: true,
          createdAt: existing?.createdAt ?? new Date(),
          updatedAt: new Date(),
        };
        mappings.set(data.crmProductId, row);
        return row;
      },
    };

    const scheduleCalls: Array<{ crmDealId: string; deferPastDueAutoDispatch?: boolean }> = [];
    const salesOrderCalls: string[] = [];

    const workflow = createDemoDatasetV2Workflow({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: booksFetch,
        apiLogWriter: { async write() {} },
      }),
      crm: {
        async searchModuleRecords(_mod, criteria) {
          if (criteria.includes('[S05]')) {
            return {
              provider: OAuthProvider.CRM,
              endpoint: '/Deals/search',
              httpStatus: 200,
              durationMs: 1,
              retryCount: 0,
              tokenRefreshed: false,
              organizationId: null,
              recordCount: 1,
              data: { records: [{ id: 'crm_deal_s05', Deal_Name: 'Falcon Crest Billing Modernization [S05]' }], moreRecords: false },
            };
          }
          if (criteria.includes('[S13]')) {
            return {
              provider: OAuthProvider.CRM,
              endpoint: '/Deals/search',
              httpStatus: 200,
              durationMs: 1,
              retryCount: 0,
              tokenRefreshed: false,
              organizationId: null,
              recordCount: 1,
              data: { records: [{ id: 'crm_deal_s13', Deal_Name: 'Emerald Energy Duplicate Name Check [S13]' }], moreRecords: false },
            };
          }
          return {
            provider: OAuthProvider.CRM,
            endpoint: '/Deals/search',
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: null,
            recordCount: 1,
            data: { records: [{ id: 'crm_deal_s14', Deal_Name: 'Gulf Meridian Legacy Migration [S14]' }], moreRecords: false },
          };
        },
        async getRecordById(_mod, id) {
          return {
            provider: OAuthProvider.CRM,
            endpoint: `/Deals/${id}`,
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: null,
            recordCount: 1,
            data: {
              id,
              Deal_Name: 'Mock Deal',
              Account_Name: { id: `acc_${id}` },
              Contact_Name: { id: `con_${id}` },
            },
          };
        },
      },
      mappingRepo,
      customerSync: {
        async syncCustomer(input) {
          return {
            outcome: input.crmAccountId.includes('s13') ? 'AMBIGUOUS' : 'CREATED',
          } as never;
        },
      },
      salesOrderSync: {
        async syncSalesOrder(input) {
          salesOrderCalls.push(input.crmDealId);
          return {
            outcome: input.crmDealId.includes('s14') ? 'BLOCKED_PRODUCT_MAPPING' : 'CREATED',
            blockerReason: input.crmDealId.includes('s14')
              ? 'COMPLY-UNMAPPED-V2-014 has no mapping'
              : undefined,
          } as never;
        },
      },
      milestoneInvoice: {
        async scheduleMilestonesOnly(input) {
          scheduleCalls.push({
            crmDealId: input.crmDealId,
            deferPastDueAutoDispatch: input.deferPastDueAutoDispatch,
          });
          return { outcome: 'SCHEDULED' } as never;
        },
        async issueMilestoneInvoice() {
          return { outcome: 'CREATED' } as never;
        },
        async processDueScheduledInvoices() {
          return { evaluatedAt: '', dueCount: 0, results: [] };
        },
      },
    });

    // Dry-run mapping creates 0 items/mappings
    const dryMaps = await workflow.syncProductMappings({ execute: false });
    expect(createItemCount).toBe(0);
    expect(mappings.size).toBe(0);
    expect(dryMaps.operations.find((o) => o.productCode === 'COMPLY-UNMAPPED-V2-014')?.action).toBe(
      'INTENTIONALLY_UNMAPPED'
    );

    // Execute creates only the 16 non-preserved mapped V2 SKU items + persists 17 total ProductMappings (skipping S14)
    const execMaps1 = await workflow.syncProductMappings({ execute: true });
    expect(createItemCount).toBe(16);
    expect(mappings.size).toBe(17);
    expect(mappings.has('COMPLY-UNMAPPED-V2-014')).toBe(false);
    expect(execMaps1.operations.find((o) => o.productCode === 'COMPLY-UNMAPPED-V2-014')?.action).toBe(
      'INTENTIONALLY_UNMAPPED'
    );

    // Idempotent retry creates 0 additional Books Items
    const execMaps2 = await workflow.syncProductMappings({ execute: true });
    expect(createItemCount).toBe(16);
    expect(
      execMaps2.operations.filter((o) => o.action === 'REUSE_EXISTING').length
    ).toBe(17);

    // S13 blocks without calling salesOrderSync
    const s13 = await workflow.runPerDeal({ dealKey: 'deal-v2-13', execute: true });
    expect(s13.salesOrderOutcome).toBe('SKIPPED_BY_SCENARIO_DESIGN');
    expect(s13.customerSyncOutcome).toBe('AMBIGUOUS');

    // S14 preserves BLOCKED_PRODUCT_MAPPING without scheduling milestones
    const s14 = await workflow.runPerDeal({ dealKey: 'deal-v2-14', execute: true });
    expect(s14.salesOrderOutcome).toBe('BLOCKED_PRODUCT_MAPPING');

    // S05 schedules with deferPastDueAutoDispatch: true so past-due milestones are protected from worker auto-issue
    const s05 = await workflow.runPerDeal({ dealKey: 'deal-v2-05', execute: true });
    expect(s05.scheduleOutcome).toBe('SCHEDULED');
    expect(scheduleCalls).toEqual([
      { crmDealId: 'crm_deal_s05', deferPastDueAutoDispatch: true },
    ]);
  });

  it('4. preserves exact original and dual-invoice production IDs across guards and blocks S13 live auto-create without Books candidates', async () => {
    expect(PRESERVED_LIVE_DEMO_RECORDS).toMatchObject({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      crmDealId: '8626000000268001',
      zohoContactId: '12406000000009002',
      zohoSalesOrderId: '12406000000006171',
      zohoSigningInvoiceId: '12406000000006180',
      zohoPaymentId: '12406000000006195',
    });

    expect(PRESERVED_DUAL_INVOICE_DEMO_RECORDS).toMatchObject({
      crmAccountId: '8626000000264008',
      crmContactId: '8626000000268011',
      crmDealId: '8626000000271003',
      zohoContactId: '12406000000006216',
      zohoSalesOrderId: '12406000000009030',
      zohoSigningInvoiceId: '12406000000006227',
      zohoGoLiveInvoiceId: '12406000000009047',
      zohoPaymentId: '12406000000006252',
    });

    expect(() => assertNotPreservedProductionDealId('8626000000268001')).toThrow('Safety block');
    expect(() => assertNotPreservedProductionDealId('8626000000271003')).toThrow('Safety block');
    expect(() => assertNotPreservedProductionAccountId('8626000000266001')).toThrow('Safety block');
    expect(() => assertNotPreservedProductionAccountId('8626000000264008')).toThrow('Safety block');
    expect(() => assertNotPreservedProductionContactId('8626000000267001')).toThrow('Safety block');
    expect(() => assertNotPreservedProductionContactId('8626000000268011')).toThrow('Safety block');

    const syncCalls: Array<{ crmAccountId: string; dryRun?: boolean }> = [];
    const blockedWorkflow = createDemoDatasetV2Workflow({
      crm: {
        async searchModuleRecords(mod, criteria) {
          if (mod === 'Accounts') {
            return {
              provider: OAuthProvider.CRM,
              endpoint: '/Accounts/search',
              httpStatus: 200,
              durationMs: 1,
              retryCount: 0,
              tokenRefreshed: false,
              organizationId: null,
              recordCount: 1,
              data: {
                records: [{ id: criteria.includes('Emerald') ? 'crm_acc_s13' : 'crm_acc_other', Account_Name: criteria.split(':equals:')[1].replace(')', '') }],
                moreRecords: false,
              },
            };
          }
          if (mod === 'Contacts') {
            return {
              provider: OAuthProvider.CRM,
              endpoint: '/Contacts/search',
              httpStatus: 200,
              durationMs: 1,
              retryCount: 0,
              tokenRefreshed: false,
              organizationId: null,
              recordCount: 1,
              data: { records: [{ id: 'crm_con_1', Email: criteria.split(':equals:')[1].replace(')', '') }], moreRecords: false },
            };
          }
          return {
            provider: OAuthProvider.CRM,
            endpoint: '/Deals/search',
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: null,
            recordCount: 1,
            data: { records: [{ id: 'crm_deal_s13', Deal_Name: 'Emerald Energy Duplicate Name Check [S13]' }], moreRecords: false },
          };
        },
        async getRecordById(_mod, id) {
          return {
            provider: OAuthProvider.CRM,
            endpoint: `/Deals/${id}`,
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: null,
            recordCount: 1,
            data: {
              id,
              Deal_Name: 'Emerald Energy Duplicate Name Check [S13]',
              Account_Name: { id: 'crm_acc_s13' },
              Contact_Name: { id: 'crm_con_s13' },
            },
          };
        },
      },
      customerSync: {
        async syncCustomer(input) {
          syncCalls.push({ crmAccountId: input.crmAccountId, dryRun: input.dryRun });
          if (input.crmAccountId === 'crm_acc_s13') {
            return {
              outcome: 'DRY_RUN_CREATE_PLANNED',
            } as never;
          }
          return { outcome: input.dryRun ? 'DRY_RUN_CREATE_PLANNED' : 'CREATED' } as never;
        },
      },
    });

    const bulkCust = await blockedWorkflow.syncAllEligibleCustomers({ execute: true });
    expect(bulkCust.results.find((r) => r.customerKey === 'cust-v2-13')?.outcome).toBe(
      'BLOCKED_REQUIRES_AMBIGUOUS_BOOKS_CANDIDATES'
    );
    expect(syncCalls.filter((c) => c.crmAccountId === 'crm_acc_s13').every((c) => c.dryRun === true)).toBe(
      true
    );

    const perDealS13 = await blockedWorkflow.runPerDeal({ dealKey: 'deal-v2-13', execute: true });
    expect(perDealS13.customerSyncOutcome).toBe('BLOCKED_REQUIRES_AMBIGUOUS_BOOKS_CANDIDATES');
    expect(perDealS13.salesOrderOutcome).toBe('SKIPPED_BY_SCENARIO_DESIGN');
  });

  it('5. executes read-only batch audit across all 20 scenarios (--audit-all --dry-run) with zero mutations, outcome totals, and preserved S13/S14/past-due safeguards', async () => {
    expect(parseSyncDatasetV2CliArgs(['--audit-all', '--dry-run'], {})).toEqual({
      execute: false,
      auditAll: true,
      syncMappings: false,
      syncCustomers: false,
      issueSigning: false,
      processDueForDeal: false,
      taxMode: 'DEMO_SIMULATED_VAT',
    });
    expect(parseSyncDatasetV2CliArgs(['--audit-all'], {})).toEqual({
      execute: false,
      auditAll: true,
      syncMappings: false,
      syncCustomers: false,
      issueSigning: false,
      processDueForDeal: false,
      taxMode: 'DEMO_SIMULATED_VAT',
    });
    expect(() => parseSyncDatasetV2CliArgs(['--audit-all', '--execute'], {})).toThrow(
      '--audit-all is strictly read-only'
    );

    const createItemSpy = vi.fn(async () => {
      throw new Error('Audit mode must never create Books items');
    });
    const upsertMappingSpy = vi.fn(async () => {
      throw new Error('Audit mode must never upsert ProductMapping');
    });
    const scheduleSpy = vi.fn(async () => {
      throw new Error('Audit mode must never write scheduled milestones or outbox jobs');
    });

    const customerSyncCalls: Array<{ crmAccountId: string; dryRun?: boolean }> = [];
    const salesOrderSyncCalls: Array<{ crmDealId: string; dryRun?: boolean }> = [];
    const issueInvoiceCalls: Array<{ crmDealId: string; dryRun?: boolean }> = [];
    const processDueCalls: Array<{ crmDealId?: string; dryRun?: boolean }> = [];

    const dealByName = new Map(DEMO_DEALS_V2.map((d) => [d.dealName, d]));

    const auditWorkflow = createDemoDatasetV2Workflow({
      now: () => new Date('2026-11-29T01:00:00.000Z'),
      books: {
        async listItemsForDiscovery() {
          return {
            provider: OAuthProvider.ZOHO_BOOKS,
            endpoint: '/items',
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: '170000552713',
            recordCount: 1,
            data: [
              {
                itemId: PRESERVED_LIVE_DEMO_RECORDS.zohoItemId,
                name: 'ERP Implementation Services',
                sku: 'COMPLY-DEMO-ERP-001',
                itemType: 'sales',
                productType: 'service',
                rate: 120000,
                taxName: null,
                taxPercentage: null,
                status: 'active',
              },
            ],
          };
        },
        createItem: createItemSpy as never,
      },
      crm: {
        async searchModuleRecords(mod, criteria) {
          if (mod === 'Deals') {
            const nameMatch = criteria.match(/^\(Deal_Name:equals:(.+)\)$/)?.[1] ?? '';
            const matched = dealByName.get(nameMatch);
            return {
              provider: OAuthProvider.CRM,
              endpoint: '/Deals/search',
              httpStatus: 200,
              durationMs: 1,
              retryCount: 0,
              tokenRefreshed: false,
              organizationId: null,
              recordCount: matched ? 1 : 0,
              data: {
                records: matched
                  ? [{ id: `crm_${matched.dealKey}`, Deal_Name: matched.dealName }]
                  : [],
                moreRecords: false,
              },
            };
          }
          return {
            provider: OAuthProvider.CRM,
            endpoint: `/${mod}/search`,
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: null,
            recordCount: 0,
            data: { records: [], moreRecords: false },
          };
        },
        async getRecordById(_mod, id) {
          const dealKey = id.replace(/^crm_/, '');
          const matched = DEMO_DEALS_V2.find((d) => d.dealKey === dealKey);
          return {
            provider: OAuthProvider.CRM,
            endpoint: `/Deals/${id}`,
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: null,
            recordCount: 1,
            data: {
              id,
              Deal_Name: matched?.dealName ?? '',
              Account_Name: { id: `crm_${matched?.customerKey ?? 'unknown'}` },
              Contact_Name: { id: `crm_con_${matched?.customerKey ?? 'unknown'}` },
            },
          };
        },
      },
      mappingRepo: {
        async findByCrmProductId(crmProductId) {
          if (crmProductId === 'COMPLY-DEMO-ERP-001') {
            return {
              id: 'pm_demo_1',
              crmProductId,
              crmProductName: 'ERP Implementation Services',
              zohoItemId: PRESERVED_LIVE_DEMO_RECORDS.zohoItemId,
              zohoItemName: 'ERP Implementation Services',
              defaultUnitPrice: new Prisma.Decimal('120000.00'),
              currency: 'AED',
              isActive: true,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          }
          return null;
        },
        upsertMapping: upsertMappingSpy as never,
      },
      customerSync: {
        async syncCustomer(input) {
          customerSyncCalls.push({ crmAccountId: input.crmAccountId, dryRun: input.dryRun });
          if (input.crmAccountId === 'crm_cust-v2-13') {
            return {
              outcome: 'AMBIGUOUS_MANUAL_RESOLUTION',
              matchingStatus: CustomerMatchStatus.AMBIGUOUS,
              candidates: [
                {
                  candidateZohoContactId: 'b_cand_1',
                  candidateName: 'Emerald Energy Engineering - Branch A',
                  matchScore: '85.00',
                  matchReason: 'multiple_normalized_company_name_candidates',
                },
                {
                  candidateZohoContactId: 'b_cand_2',
                  candidateName: 'Emerald Energy Engineering - Branch B',
                  matchScore: '85.00',
                  matchReason: 'multiple_normalized_company_name_candidates',
                },
              ],
            } as never;
          }
          return {
            outcome: 'DRY_RUN_CREATE_PLANNED',
            matchingStatus: CustomerMatchStatus.UNMATCHED,
            candidates: [],
          } as never;
        },
      },
      salesOrderSync: {
        async syncSalesOrder(input) {
          salesOrderSyncCalls.push({ crmDealId: input.crmDealId, dryRun: input.dryRun });
          if (input.crmDealId === 'crm_deal-v2-14') {
            return {
              outcome: 'BLOCKED_PRODUCT_MAPPING',
              blockerReason: 'No explicit ProductMapping found for COMPLY-UNMAPPED-V2-014.',
            } as never;
          }
          if (input.crmDealId === 'crm_deal-v2-08') {
            return {
              outcome: 'EXISTING_MAPPING',
              zohoSalesOrderId: 'so_v2_08',
            } as never;
          }
          return {
            outcome: 'DRY_RUN_CREATE_PLANNED',
          } as never;
        },
      },
      milestoneInvoice: {
        scheduleMilestonesOnly: scheduleSpy as never,
        async issueMilestoneInvoice(input) {
          issueInvoiceCalls.push({ crmDealId: input.crmDealId, dryRun: input.dryRun });
          return {
            outcome: 'DRY_RUN_CREATE_PLANNED',
          } as never;
        },
        async processDueScheduledInvoices(input) {
          processDueCalls.push({ crmDealId: input?.crmDealId, dryRun: input?.dryRun });
          return {
            evaluatedAt: '2026-11-29T01:00:00.000Z',
            dueCount: 1,
            results: [
              {
                milestoneType: 'GO_LIVE',
                outcome: 'DRY_RUN_CREATE_PLANNED',
              } as never,
            ],
          };
        },
      },
    });

    const report = await auditWorkflow.auditAllScenarios({
      taxMode: 'DEMO_SIMULATED_VAT',
    });

    // Strictly read-only: zero mutations across every service/repository
    expect(report.mode).toBe('DRY_RUN_AUDIT');
    expect(report.strictDryRun).toBe(true);
    expect(report.mutationsPerformed).toBe(0);
    expect(createItemSpy).not.toHaveBeenCalled();
    expect(upsertMappingSpy).not.toHaveBeenCalled();
    expect(scheduleSpy).not.toHaveBeenCalled();
    expect(customerSyncCalls.length).toBe(20);
    expect(customerSyncCalls.every((c) => c.dryRun === true)).toBe(true);
    expect(salesOrderSyncCalls.length).toBe(18);
    expect(salesOrderSyncCalls.every((c) => c.dryRun === true)).toBe(true);
    expect(issueInvoiceCalls).toEqual([{ crmDealId: 'crm_deal-v2-08', dryRun: true }]);
    expect(processDueCalls).toEqual([{ crmDealId: 'crm_deal-v2-08', dryRun: true }]);

    // All 20 scenarios covered with required fields
    expect(report.scenarios.length).toBe(20);
    expect(report.totals.totalScenarios).toBe(20);
    expect(report.totals.scenariosWithErrorsCount).toBe(0);

    for (const s of report.scenarios) {
      expect(s.scenarioCode).toMatch(/^S\d{2}_/);
      expect(s.dealKey).toMatch(/^deal-v2-\d{2}$/);
      expect(s.crmDealId).toBe(`crm_${s.dealKey}`);
      expect(s.disposition).toBeTruthy();
      expect(s.customerMappingOutcome).toBeTruthy();
      expect(s.productMappingOutcome).toBeTruthy();
      expect(s.salesOrderOutcome).toBeTruthy();
      expect(s.milestoneScheduleOutcome).toBeTruthy();
      expect(Array.isArray(s.blockers)).toBe(true);
      expect(Array.isArray(s.errors)).toBe(true);
    }

    // S01, S13, S14 safeguards
    const s01 = report.scenarios.find((s) => s.dealKey === 'deal-v2-01')!;
    expect(s01.disposition).toBe('PENDING_NO_SO');
    expect(s01.salesOrderOutcome).toBe('SKIPPED_BY_SCENARIO_DESIGN');
    expect(s01.milestoneScheduleOutcome).toBe('SKIPPED_NO_SALES_ORDER');

    const s13 = report.scenarios.find((s) => s.dealKey === 'deal-v2-13')!;
    expect(s13.disposition).toBe('INTENTIONALLY_BLOCKED_AMBIGUOUS_CUSTOMER');
    expect(s13.customerMappingOutcome).toBe('AMBIGUOUS_MANUAL_RESOLUTION');
    expect(s13.salesOrderOutcome).toBe('SKIPPED_BY_SCENARIO_DESIGN');
    expect(s13.requiresManualAction).toBe(true);
    expect(s13.errors).toEqual([]);

    const s14 = report.scenarios.find((s) => s.dealKey === 'deal-v2-14')!;
    expect(s14.disposition).toBe('INTENTIONALLY_BLOCKED_UNMAPPED_PRODUCT');
    expect(s14.productMappingOutcome).toBe('INTENTIONALLY_UNMAPPED');
    expect(s14.salesOrderOutcome).toBe('BLOCKED_PRODUCT_MAPPING');
    expect(s14.requiresManualAction).toBe(true);
    expect(s14.errors).toEqual([]);

    // Past-due & manual-action scenarios clearly identified
    expect(report.totals.pastDueScenarioCount).toBe(4);
    expect(report.totals.pastDueScenarioCodes).toEqual([
      'S05_FULLY_INVOICED_DEAL',
      'S08_MULTIPLE_INVOICES_ONE_DEAL',
      'S09_OVERDUE_INVOICE',
      'S20_HEALTHY_FULLY_SYNCHRONIZED_DEAL',
    ]);
    expect(report.totals.manualActionScenarioCodes).toEqual(
      expect.arrayContaining([
        'S05_FULLY_INVOICED_DEAL',
        'S08_MULTIPLE_INVOICES_ONE_DEAL',
        'S09_OVERDUE_INVOICE',
        'S13_AMBIGUOUS_CUSTOMER_MATCH',
        'S14_UNMAPPED_PRODUCT',
        'S15_FAILED_SYNC_MANUAL_RETRY',
        'S20_HEALTHY_FULLY_SYNCHRONIZED_DEAL',
      ])
    );

    // Consolidated totals match exact counts across dispositions & outcomes
    expect(report.totals.byDisposition).toEqual({
      PENDING_NO_SO: 1,
      CREATE_BOOKS_SO: 17,
      INTENTIONALLY_BLOCKED_AMBIGUOUS_CUSTOMER: 1,
      INTENTIONALLY_BLOCKED_UNMAPPED_PRODUCT: 1,
    });
    expect(report.totals.byCustomerMappingOutcome).toEqual({
      DRY_RUN_CREATE_PLANNED: 19,
      AMBIGUOUS_MANUAL_RESOLUTION: 1,
    });
    expect(report.totals.bySalesOrderOutcome).toEqual({
      SKIPPED_BY_SCENARIO_DESIGN: 2,
      BLOCKED_PRODUCT_MAPPING: 1,
      EXISTING_MAPPING: 1,
      DRY_RUN_CREATE_PLANNED: 16,
    });
    expect(report.totals.byProductMappingOutcome).toEqual({
      DRY_RUN_CREATE_ITEM_AND_MAPPING: 17,
      REUSE_EXISTING: 2,
      INTENTIONALLY_UNMAPPED: 1,
    });
  });
});
