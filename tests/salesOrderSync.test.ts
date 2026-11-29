import {
  CustomerMatchStatus,
  DealIntegrationStatus,
  OAuthProvider,
  OutboxEventStatus,
  Prisma,
  SalesOrderStatus,
  TaxMode,
  type Customer,
  type Deal,
  type OutboxEvent,
  type ProductMapping,
  type SalesOrder,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  buildSalesOrderIdempotencyKey,
  createSalesOrderSyncService,
  EXPLICIT_DEMO_PRODUCT_MAPPING,
  parseSalesOrderOutboxPayload,
  type SalesOrderRepository,
} from '../backend/src/modules/salesOrders/salesOrderSyncService';
import { parseSalesOrderSyncCliArgs } from '../backend/src/scripts/syncDemoSalesOrder';

function makeTokenProvider(onRefresh?: () => void): TokenProvider {
  return {
    async getValidAccessToken(provider, options) {
      if (options?.forceRefresh && onRefresh) {
        onRefresh();
      }
      return {
        connectionId: `conn_${provider.toLowerCase()}`,
        provider,
        accessToken: options?.forceRefresh ? 'refreshed-secret-token' : 'initial-secret-token',
        organizationId: provider === OAuthProvider.ZOHO_BOOKS ? '170000552713' : null,
        region: 'ae',
        apiBaseUrl:
          provider === OAuthProvider.CRM
            ? 'https://www.zohoapis.ae/crm/v7'
            : 'https://www.zohoapis.ae/books/v3',
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        refreshed: Boolean(options?.forceRefresh),
      };
    },
  };
}

function createInMemorySalesOrderRepo(seed?: {
  customer?: Customer | null;
  productMappings?: ProductMapping[];
}): SalesOrderRepository & {
  customersByCrmId: Map<string, Customer>;
  productMappingsByKey: Map<string, ProductMapping>;
  dealsByCrmId: Map<string, Deal>;
  salesOrdersByKey: Map<string, SalesOrder>;
  outboxByKey: Map<string, OutboxEvent>;
} {
  const customersByCrmId = new Map<string, Customer>();
  const productMappingsByKey = new Map<string, ProductMapping>();
  const dealsByCrmId = new Map<string, Deal>();
  const salesOrdersByKey = new Map<string, SalesOrder>();
  const outboxByKey = new Map<string, OutboxEvent>();

  const defaultCustomer: Customer = seed?.customer ?? {
    id: 'cust_demo_1',
    name: 'Complyance Demo Technologies',
    email: null,
    phone: null,
    companyName: 'Complyance Demo Technologies',
    crmCustomerId: '8626000000266001',
    zohoContactId: '12406000000009002',
    taxId: null,
    currency: 'AED',
    matchingStatus: CustomerMatchStatus.MATCHED,
    matchedAt: new Date(),
    matchFailureReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  if (seed?.customer !== null) {
    customersByCrmId.set(defaultCustomer.crmCustomerId!, defaultCustomer);
  }

  for (const m of seed?.productMappings ?? []) {
    productMappingsByKey.set(m.crmProductId, m);
  }

  let seq = 1;

  return {
    customersByCrmId,
    productMappingsByKey,
    dealsByCrmId,
    salesOrdersByKey,
    outboxByKey,
    async findCustomerByCrmAccountId(crmCustomerId) {
      return customersByCrmId.get(crmCustomerId) ?? null;
    },
    async findProductMappingByKeys(keys) {
      for (const k of keys) {
        const hit = productMappingsByKey.get(k);
        if (hit) return hit;
      }
      return null;
    },
    async upsertExplicitProductMapping(data) {
      const existing = productMappingsByKey.get(data.crmProductId);
      const now = new Date();
      const row: ProductMapping = {
        id: existing?.id ?? `pm_${seq++}`,
        crmProductId: data.crmProductId,
        crmProductName: data.crmProductName,
        zohoItemId: data.zohoItemId,
        zohoItemName: data.zohoItemName,
        defaultUnitPrice: new Prisma.Decimal(data.defaultUnitPrice),
        currency: data.currency,
        isActive: data.isActive,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      productMappingsByKey.set(data.crmProductId, row);
      return row;
    },
    async findDealByCrmDealId(crmDealId) {
      return dealsByCrmId.get(crmDealId) ?? null;
    },
    async findSalesOrderByIdempotencyKey(idempotencyKey) {
      return salesOrdersByKey.get(idempotencyKey) ?? null;
    },
    async findOutboxByIdempotencyKey(idempotencyKey) {
      return outboxByKey.get(idempotencyKey) ?? null;
    },
    async acquireSyncLease(input) {
      const existingOutbox = outboxByKey.get(input.idempotencyKey) ?? null;
      const existingDeal = dealsByCrmId.get(input.crmDealId) ?? null;
      const existingSalesOrder = salesOrdersByKey.get(input.idempotencyKey) ?? null;

      const lockActive =
        existingOutbox?.status === OutboxEventStatus.PROCESSING &&
        existingOutbox.lockedBy !== null &&
        existingOutbox.lockedBy !== input.workerId &&
        existingOutbox.lockExpiresAt !== null &&
        existingOutbox.lockExpiresAt.getTime() > input.now.getTime();

      if (lockActive && existingOutbox) {
        return {
          acquired: false,
          holderWorkerId: existingOutbox.lockedBy,
          lockExpiresAt: existingOutbox.lockExpiresAt,
          outbox: existingOutbox,
          previousOutbox: existingOutbox,
          existingDeal,
          existingSalesOrder,
        };
      }

      const previousPayload = parseSalesOrderOutboxPayload(existingOutbox?.payload);
      const initialCorrelationId =
        previousPayload?.initialCorrelationId ??
        existingOutbox?.correlationId ??
        input.correlationId;

      const preservedOutcome =
        previousPayload?.outcome === 'UNKNOWN'
          ? 'UNKNOWN'
          : previousPayload?.outcome === 'COMPLETED'
            ? 'COMPLETED'
            : 'IN_PROGRESS';

      const nextPayload = {
        ...(previousPayload ?? {}),
        outcome: preservedOutcome,
        taxMode: previousPayload?.taxMode ?? input.taxMode,
        crmDealId: input.crmDealId,
        crmAccountId: previousPayload?.crmAccountId ?? null,
        zohoContactId: previousPayload?.zohoContactId ?? null,
        organizationId: input.organizationId,
        idempotencyKey: input.idempotencyKey,
        initialCorrelationId,
        lastCorrelationId: input.correlationId,
        referenceNumber: input.crmDealId,
      };

      const lockExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);
      const row: OutboxEvent = {
        id: existingOutbox?.id ?? `outbox_${seq++}`,
        aggregateType: 'SalesOrder',
        aggregateId: input.crmDealId,
        eventType: 'ZOHO_BOOKS_SALESORDER_CREATE',
        idempotencyKey: input.idempotencyKey,
        correlationId: initialCorrelationId,
        payload: nextPayload as unknown as Prisma.JsonValue,
        status: OutboxEventStatus.PROCESSING,
        attempts: existingOutbox?.attempts ?? 0,
        maxAttempts: input.maxAttempts,
        nextRetryAt: existingOutbox?.nextRetryAt ?? null,
        lockedAt: input.now,
        lockedBy: input.workerId,
        lockExpiresAt,
        processedAt: existingOutbox?.processedAt ?? null,
        lastError: existingOutbox?.lastError ?? null,
        createdAt: existingOutbox?.createdAt ?? input.now,
        updatedAt: input.now,
      };
      outboxByKey.set(input.idempotencyKey, row);

      return {
        acquired: true,
        holderWorkerId: input.workerId,
        lockExpiresAt,
        outbox: row,
        previousOutbox: existingOutbox,
        existingDeal,
        existingSalesOrder,
      };
    },
    async updateOutboxState(input) {
      const current = outboxByKey.get(input.idempotencyKey)!;
      if (current.lockedBy !== null && current.lockedBy !== input.workerId) {
        return current;
      }
      const releaseLock = input.releaseLock ?? input.status !== OutboxEventStatus.PROCESSING;
      const updated: OutboxEvent = {
        ...current,
        status: input.status,
        payload: input.payload as unknown as Prisma.JsonValue,
        attempts: input.attempts ?? current.attempts,
        nextRetryAt: input.nextRetryAt !== undefined ? input.nextRetryAt : current.nextRetryAt,
        processedAt: input.processedAt !== undefined ? input.processedAt : current.processedAt,
        lastError: input.lastError !== undefined ? input.lastError : current.lastError,
        lockedBy: releaseLock ? null : current.lockedBy,
        lockedAt: releaseLock ? null : current.lockedAt,
        lockExpiresAt: releaseLock ? null : current.lockExpiresAt,
        updatedAt: new Date(),
      };
      outboxByKey.set(input.idempotencyKey, updated);
      return updated;
    },
    async upsertDealAndProduct(data) {
      const existing = dealsByCrmId.get(data.crmDealId);
      const now = new Date();
      const deal: Deal = {
        id: existing?.id ?? `deal_${seq++}`,
        crmDealId: data.crmDealId,
        customerId: data.customerId,
        title: data.title,
        dealValue: data.subtotalAmount,
        vatRate: data.vatRate,
        vatAmount: data.vatAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        totalAmount: data.totalAmount,
        taxMode:
          data.taxMode === 'DEMO_SIMULATED_VAT'
            ? TaxMode.DEMO_SIMULATED_VAT
            : TaxMode.NATIVE_UAE_VAT,
        currency: data.currency,
        stage: data.stage,
        goLiveDate: data.goLiveDate,
        closedWonAt: data.closedWonAt,
        integrationStatus: data.integrationStatus,
        idempotencyKey: `deal:${data.crmDealId}`,
        lastError: data.lastError,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      dealsByCrmId.set(data.crmDealId, deal);
      return deal;
    },
    async upsertSalesOrder(data) {
      const existing = salesOrdersByKey.get(data.idempotencyKey);
      const now = new Date();
      const so: SalesOrder = {
        id: existing?.id ?? `so_${seq++}`,
        zohoSalesOrderId:
          data.zohoSalesOrderId !== undefined
            ? data.zohoSalesOrderId
            : existing?.zohoSalesOrderId ?? null,
        zohoSalesOrderNumber:
          data.zohoSalesOrderNumber !== undefined
            ? data.zohoSalesOrderNumber
            : existing?.zohoSalesOrderNumber ?? null,
        dealId: data.dealId,
        subtotalAmount: data.subtotalAmount,
        taxAmount: data.taxAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        totalAmount: data.totalAmount,
        taxMode:
          data.taxMode === 'DEMO_SIMULATED_VAT'
            ? TaxMode.DEMO_SIMULATED_VAT
            : TaxMode.NATIVE_UAE_VAT,
        currency: data.currency,
        status: data.status,
        idempotencyKey: data.idempotencyKey,
        lastError: data.lastError,
        syncedAt: data.syncedAt,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      salesOrdersByKey.set(data.idempotencyKey, so);
      return so;
    },
    async updateDealStatus(crmDealId, status, lastError) {
      const existing = dealsByCrmId.get(crmDealId);
      if (existing) {
        dealsByCrmId.set(crmDealId, {
          ...existing,
          integrationStatus: status,
          lastError,
          updatedAt: new Date(),
        });
      }
    },
  };
}

function makeStandardFetchMock(options: {
  crmProducts?: Array<Record<string, unknown>>;
  booksItemStatus?: string;
  isTaxEnabled?: boolean;
  taxes?: Array<Record<string, unknown>>;
  booksSalesOrderHandler?: (url: string, init?: RequestInit) => Promise<Response> | Response;
}) {
  const crmProducts = options.crmProducts ?? [
    {
      id: '8626000000264006',
      Product_Name: 'ERP Implementation Services',
      Product_Code: 'COMPLY-DEMO-ERP-001',
      Product_Active: true,
      Unit_Price: 120000,
    },
  ];
  const booksItemStatus = options.booksItemStatus ?? 'active';
  const isTaxEnabled = options.isTaxEnabled ?? true;
  const taxes = options.taxes ?? [
    {
      tax_id: '12406000000007001',
      tax_name: 'Standard Rate (5%)',
      tax_percentage: 5,
      tax_type: 'tax',
      status: 'active',
      is_value_added: true,
    },
  ];

  return vi.fn<typeof fetch>(async (url, init) => {
    const target = String(url);

    if (target.endsWith('/crm/v7/Deals/8626000000268001')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '8626000000268001',
              Deal_Name: 'Complyance ERP Implementation — Demo',
              Stage: 'Closed Won',
              Amount: 120000,
              Closing_Date: '2026-11-28',
              Go_live_date: '2026-12-15T09:00:00+04:00',
              Account_Name: { id: '8626000000266001', name: 'Complyance Demo Technologies' },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (target.includes('/crm/v7/Deals/8626000000268001/Products')) {
      return new Response(JSON.stringify({ data: crmProducts }), { status: 200 });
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
            status: booksItemStatus,
          },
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
              item_id: '12406000000006149',
              name: 'ERP Implementation Services',
              item_type: 'sales_and_purchases',
              product_type: 'service',
              rate: 120000,
              status: booksItemStatus,
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (target.includes('/books/v3/settings/taxes/preferences')) {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'success',
          tax_settings_preferences: {
            is_tax_enabled: isTaxEnabled,
            tax_reg_no: isTaxEnabled ? '100123456789012' : '',
          },
        }),
        { status: 200 }
      );
    }

    if (target.includes('/books/v3/settings/taxes?')) {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'success',
          taxes,
        }),
        { status: 200 }
      );
    }

    if (target.includes('/books/v3/settings/fields')) {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'success',
          fields: [],
        }),
        { status: 200 }
      );
    }

    if (options.booksSalesOrderHandler) {
      return options.booksSalesOrderHandler(target, init);
    }

    throw new Error(`Unexpected fetch URL: ${target}`);
  });
}

const noopLogWriter: ApiLogWriter = {
  async write() {},
};

describe('Zoho Books Sales Order Synchronization', () => {
  it('1. stops BEFORE any POST when Zoho Books UAE 5% VAT configuration is disabled or missing', async () => {
    const repo = createInMemorySalesOrderRepo();
    let postCount = 0;

    const fetchMock = makeStandardFetchMock({
      isTaxEnabled: false,
      taxes: [],
      booksSalesOrderHandler: (_url, init) => {
        if (init?.method === 'POST') postCount += 1;
        throw new Error('Must not call salesorders endpoint when tax config is blocked');
      },
    });

    const service = createSalesOrderSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter }),
      repository: repo,
      defaultTaxMode: 'NATIVE_UAE_VAT',
    });

    const result = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      dryRun: false,
    });

    expect(postCount).toBe(0);
    expect(result.outcome).toBe('BLOCKED_TAX_CONFIG');
    expect(result.taxVerification?.confirmed).toBe(false);
    expect(result.taxVerification?.isTaxEnabled).toBe(false);
    expect(result.blockerReason).toContain('is_tax_enabled=false');
    expect(result.financials?.totalAmount).toBe('126000.00');
  });

  it('2. rejects unmapped or inactive product mappings / Books items without guessing items', async () => {
    const repo = createInMemorySalesOrderRepo();
    let postCount = 0;

    const fetchMockUnmapped = makeStandardFetchMock({
      crmProducts: [
        {
          id: '999999999',
          Product_Name: 'ERP Implementation Services',
          Product_Code: 'UNMAPPED-CODE-999',
          Unit_Price: 120000,
        },
      ],
      booksSalesOrderHandler: (_url, init) => {
        if (init?.method === 'POST') postCount += 1;
        throw new Error('Must not POST for unmapped product');
      },
    });

    const serviceUnmapped = createSalesOrderSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMockUnmapped, apiLogWriter: noopLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMockUnmapped, apiLogWriter: noopLogWriter }),
      repository: repo,
    });

    const unmappedRes = await serviceUnmapped.syncSalesOrder({
      crmDealId: '8626000000268001',
      ensureDemoMapping: false,
    });
    expect(unmappedRes.outcome).toBe('BLOCKED_PRODUCT_MAPPING');
    expect(postCount).toBe(0);

    const fetchMockInactiveItem = makeStandardFetchMock({
      booksItemStatus: 'inactive',
    });

    const serviceInactive = createSalesOrderSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMockInactiveItem, apiLogWriter: noopLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMockInactiveItem, apiLogWriter: noopLogWriter }),
      repository: repo,
    });

    const inactiveRes = await serviceInactive.syncSalesOrder({
      crmDealId: '8626000000268001',
      dryRun: true,
    });
    expect(inactiveRes.outcome).toBe('BLOCKED_PRODUCT_MAPPING');
    expect(inactiveRes.blockerReason).toContain('not active');
  });

  it('3. computes AED 120,000 + 5% VAT (6,000) = AED 126,000 and creates + reads back Sales Order cleanly', async () => {
    const repo = createInMemorySalesOrderRepo();
    const apiLogs: unknown[] = [];
    let capturedCreateBody: Record<string, unknown> | undefined;
    let crmWriteCount = 0;

    const fetchMock = makeStandardFetchMock({
      booksSalesOrderHandler: (url, init) => {
        if (init?.method === 'POST' && url.includes('/books/v3/salesorders?')) {
          capturedCreateBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'Sales Order has been created.',
              salesorder: {
                salesorder_id: '12406000000010001',
                salesorder_number: 'SO-00001',
                reference_number: '8626000000268001',
                customer_id: '12406000000009002',
                status: 'draft',
                currency_code: 'AED',
                sub_total: 120000,
                tax_total: 6000,
                total: 126000,
                line_items: [
                  {
                    item_id: '12406000000006149',
                    name: 'ERP Implementation Services',
                    quantity: 1,
                    rate: 120000,
                    tax_id: '12406000000007001',
                    tax_percentage: 5,
                  },
                ],
              },
            }),
            { status: 201 }
          );
        }

        if (init?.method === 'GET' && url.includes('/books/v3/salesorders/12406000000010001')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              salesorder: {
                salesorder_id: '12406000000010001',
                salesorder_number: 'SO-00001',
                reference_number: '8626000000268001',
                customer_id: '12406000000009002',
                status: 'draft',
                currency_code: 'AED',
                sub_total: 120000,
                tax_total: 6000,
                total: 126000,
                line_items: [
                  {
                    item_id: '12406000000006149',
                    name: 'ERP Implementation Services',
                    quantity: 1,
                    rate: 120000,
                    tax_id: '12406000000007001',
                    tax_percentage: 5,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }

        if (url.includes('/crm/') && init?.method !== 'GET') {
          crmWriteCount += 1;
        }

        throw new Error(`Unexpected Books/CRM call: ${url}`);
      },
    });

    const service = createSalesOrderSyncService({
      crm: createCrmClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write(e) { apiLogs.push(e); } },
      }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write(e) { apiLogs.push(e); } },
      }),
      repository: repo,
      defaultTaxMode: 'NATIVE_UAE_VAT',
    });

    const dry = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      dryRun: true,
    });
    expect(dry.outcome).toBe('DRY_RUN_CREATE_PLANNED');
    expect(dry.financials).toEqual({
      taxMode: 'NATIVE_UAE_VAT',
      subtotalAmount: '120000.00',
      vatRate: '5.00',
      vatAmount: '6000.00',
      simulatedVatRate: '0.00',
      simulatedVatAmount: '0.00',
      totalAmount: '126000.00',
      currency: 'AED',
    });
    expect(dry.taxVerification?.selectedTaxId).toBe('12406000000007001');
    expect(repo.salesOrdersByKey.size).toBe(0);

    const live = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      correlationId: 'corr-so-live-1',
    });

    expect(crmWriteCount).toBe(0);
    expect(live.outcome).toBe('CREATED');
    expect(live.creationOutcome).toBe('CREATED');
    expect(live.zohoSalesOrderId).toBe('12406000000010001');
    expect(live.zohoSalesOrderNumber).toBe('SO-00001');
    expect(live.booksItemId).toBe('12406000000006149');
    expect(capturedCreateBody).toMatchObject({
      customer_id: '12406000000009002',
      reference_number: '8626000000268001',
      line_items: [
        {
          item_id: '12406000000006149',
          rate: 120000,
          quantity: 1,
          tax_id: '12406000000007001',
        },
      ],
    });

    const key = buildSalesOrderIdempotencyKey('170000552713', '8626000000268001');
    expect(repo.salesOrdersByKey.get(key)?.totalAmount.toFixed(2)).toBe('126000.00');
    expect(repo.dealsByCrmId.get('8626000000268001')?.integrationStatus).toBe(
      DealIntegrationStatus.SYNCED
    );
    expect(repo.outboxByKey.get(key)?.status).toBe(OutboxEventStatus.COMPLETED);
    expect(
      repo.productMappingsByKey.get(EXPLICIT_DEMO_PRODUCT_MAPPING.crmProductCode)?.zohoItemId
    ).toBe('12406000000006149');
    expect(JSON.stringify(apiLogs)).not.toContain('initial-secret-token');
  });

  it('4. retains UNKNOWN / PENDING on create timeout with 0 immediate matches, blocks re-POST, and reconciles cleanly when found', async () => {
    const repo = createInMemorySalesOrderRepo();
    let postCount = 0;
    let shouldAppear = false;

    const fetchMock = makeStandardFetchMock({
      booksSalesOrderHandler: (url, init) => {
        if (init?.method === 'POST') {
          postCount += 1;
          const err = new Error('Socket timeout');
          err.name = 'AbortError';
          throw err;
        }
        if (init?.method === 'GET' && url.includes('/books/v3/salesorders?')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              salesorders: shouldAppear
                ? [
                    {
                      salesorder_id: '12406000000010999',
                      salesorder_number: 'SO-00009',
                      reference_number: '8626000000268001',
                      customer_id: '12406000000009002',
                      status: 'open',
                      total: 126000,
                      line_items: [{ item_id: '12406000000006149' }],
                    },
                  ]
                : [],
            }),
            { status: 200 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/salesorders/12406000000010999')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              salesorder: {
                salesorder_id: '12406000000010999',
                salesorder_number: 'SO-00009',
                reference_number: '8626000000268001',
                customer_id: '12406000000009002',
                status: 'open',
                total: 126000,
                line_items: [{ item_id: '12406000000006149' }],
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const service = createSalesOrderSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter }),
      repository: repo,
      defaultTaxMode: 'NATIVE_UAE_VAT',
      reconciliationMaxAttempts: 2,
      reconciliationDelaysMs: [10],
      sleep: async () => {},
    });

    const first = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      correlationId: 'corr-so-timeout',
    });
    expect(postCount).toBe(1);
    expect(first.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(first.creationOutcome).toBe('UNKNOWN');

    const second = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      correlationId: 'corr-so-reconcile-still-missing',
    });
    expect(postCount).toBe(1);
    expect(second.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');

    shouldAppear = true;
    const third = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      correlationId: 'corr-so-reconcile-found',
    });
    expect(postCount).toBe(1);
    expect(third.outcome).toBe('RECONCILED_AFTER_TIMEOUT');
    expect(third.zohoSalesOrderId).toBe('12406000000010999');
  });

  it('5. prevents duplicate Sales Orders across competing worker instances and defaults CLI to dry-run', async () => {
    const repo = createInMemorySalesOrderRepo();
    let postCount = 0;

    const fetchMock = makeStandardFetchMock({
      booksSalesOrderHandler: async (url, init) => {
        // The service now performs a pre-create lookup. Return an immediate
        // empty result so this concurrency test isolates lease behavior.
        if (init?.method === 'GET' && url.includes('/books/v3/salesorders?')) {
          return new Response(
            JSON.stringify({ code: 0, message: 'success', salesorders: [] }),
            { status: 200 }
          );
        }
        if (init?.method === 'POST') {
          postCount += 1;
          await new Promise((r) => setTimeout(r, 15));
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              salesorder: {
                salesorder_id: '12406000000010555',
                salesorder_number: 'SO-00005',
                reference_number: '8626000000268001',
                customer_id: '12406000000009002',
                status: 'draft',
                total: 126000,
                line_items: [{ item_id: '12406000000006149' }],
              },
            }),
            { status: 201 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/salesorders/12406000000010555')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              salesorder: {
                salesorder_id: '12406000000010555',
                salesorder_number: 'SO-00005',
                reference_number: '8626000000268001',
                customer_id: '12406000000009002',
                status: 'draft',
                total: 126000,
                line_items: [{ item_id: '12406000000006149' }],
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const crmClient = createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter });
    const booksClient = createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter });

    const w1 = createSalesOrderSyncService({
      crm: crmClient,
      books: booksClient,
      repository: repo,
      defaultTaxMode: 'NATIVE_UAE_VAT',
      workerId: 'so-worker-1',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
      reconciliationMaxAttempts: 1,
      reconciliationDelaysMs: [],
    });
    const w2 = createSalesOrderSyncService({
      crm: crmClient,
      books: booksClient,
      repository: repo,
      defaultTaxMode: 'NATIVE_UAE_VAT',
      workerId: 'so-worker-2',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
      reconciliationMaxAttempts: 1,
      reconciliationDelaysMs: [],
    });

    const [r1, r2] = await Promise.all([
      w1.syncSalesOrder({ crmDealId: '8626000000268001' }),
      w2.syncSalesOrder({ crmDealId: '8626000000268001' }),
    ]);

    expect(postCount).toBe(1);
    expect([r1.outcome, r2.outcome].sort()).toEqual(['CREATED', 'EXISTING_MAPPING']);
    expect(r1.zohoSalesOrderId).toBe('12406000000010555');
    expect(r2.zohoSalesOrderId).toBe('12406000000010555');

    expect(parseSalesOrderSyncCliArgs([], {})).toEqual({
      dryRun: true,
      reconcileOnly: false,
      taxMode: 'NATIVE_UAE_VAT',
    });
    expect(parseSalesOrderSyncCliArgs(['--execute'], { DEMO_TAX_MODE: 'SIMULATED' })).toEqual({
      dryRun: false,
      reconcileOnly: false,
      taxMode: 'DEMO_SIMULATED_VAT',
    });
    expect(parseSalesOrderSyncCliArgs(['--tax-mode=simulated'], {})).toEqual({
      dryRun: true,
      reconcileOnly: false,
      taxMode: 'DEMO_SIMULATED_VAT',
    });
    expect(parseSalesOrderSyncCliArgs(['--reconcile-only'], {})).toEqual({
      dryRun: false,
      reconcileOnly: true,
      taxMode: 'NATIVE_UAE_VAT',
    });
    expect(() => parseSalesOrderSyncCliArgs(['--dry-run', '--reconcile-only'], {})).toThrow(
      '--reconcile-only cannot be combined with --dry-run'
    );
    expect(
      parseSalesOrderSyncCliArgs(
        ['--deal-id=deal_dual_1', '--tax-mode=simulated', '--execute'],
        {}
      )
    ).toEqual({
      dryRun: false,
      reconcileOnly: false,
      taxMode: 'DEMO_SIMULATED_VAT',
      crmDealId: 'deal_dual_1',
    });
    expect(parseSalesOrderSyncCliArgs(['--deal-id', 'deal_dual_1'], {})).toEqual({
      dryRun: true,
      reconcileOnly: false,
      taxMode: 'NATIVE_UAE_VAT',
      crmDealId: 'deal_dual_1',
    });
    expect(() => parseSalesOrderSyncCliArgs(['--deal-id='], {})).toThrow(
      '--deal-id requires a non-empty value'
    );
  });

  it('6. handles DEMO_SIMULATED_VAT cleanly: no tax_id/TRN, separate non-tax line item, exact 50/30/20 milestones, no mode mixing, and idempotent reuse', async () => {
    const repo = createInMemorySalesOrderRepo();
    let postCount = 0;
    let capturedBody: Record<string, unknown> | undefined;

    const fetchMock = makeStandardFetchMock({
      isTaxEnabled: false,
      taxes: [],
      booksSalesOrderHandler: (url, init) => {
        if (init?.method === 'POST' && url.includes('/books/v3/salesorders?')) {
          postCount += 1;
          capturedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'Sales Order has been created.',
              salesorder: {
                salesorder_id: '12406000000020001',
                salesorder_number: 'SO-SIM-001',
                reference_number: '8626000000268001',
                customer_id: '12406000000009002',
                status: 'draft',
                currency_code: 'AED',
                sub_total: 126000,
                tax_total: 0,
                total: 126000,
                line_items: [
                  {
                    item_id: '12406000000006149',
                    name: 'ERP Implementation Services',
                    quantity: 1,
                    rate: 120000,
                  },
                  {
                    name: 'Demo-only VAT simulation (not a tax)',
                    quantity: 1,
                    rate: 6000,
                  },
                ],
              },
            }),
            { status: 201 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/salesorders/12406000000020001')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              salesorder: {
                salesorder_id: '12406000000020001',
                salesorder_number: 'SO-SIM-001',
                reference_number: '8626000000268001',
                customer_id: '12406000000009002',
                status: 'draft',
                currency_code: 'AED',
                sub_total: 126000,
                tax_total: 0,
                total: 126000,
                line_items: [
                  {
                    item_id: '12406000000006149',
                    name: 'ERP Implementation Services',
                    quantity: 1,
                    rate: 120000,
                  },
                  {
                    name: 'Demo-only VAT simulation (not a tax)',
                    quantity: 1,
                    rate: 6000,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const service = createSalesOrderSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: noopLogWriter }),
      repository: repo,
      defaultTaxMode: 'DEMO_SIMULATED_VAT',
    });

    const dry = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      dryRun: true,
    });

    expect(postCount).toBe(0);
    expect(dry.outcome).toBe('DRY_RUN_CREATE_PLANNED');
    expect(dry.taxMode).toBe('DEMO_SIMULATED_VAT');
    expect(dry.taxVerification?.selectedTaxId).toBeNull();
    expect(dry.financials).toEqual({
      taxMode: 'DEMO_SIMULATED_VAT',
      subtotalAmount: '120000.00',
      vatRate: '0.00',
      vatAmount: '0.00',
      simulatedVatRate: '5.00',
      simulatedVatAmount: '6000.00',
      totalAmount: '126000.00',
      currency: 'AED',
    });
    expect(dry.milestones.map((m) => m.amount)).toEqual(['63000.00', '37800.00', '25200.00']);
    expect(dry.milestones.map((m) => m.actualTaxAmount)).toEqual(['0.00', '0.00', '0.00']);
    expect(dry.milestones.map((m) => m.simulatedVatAmount)).toEqual(['3000.00', '1800.00', '1200.00']);
    expect(dry.milestoneAllocationDisclaimer).toContain('Not a statement about statutory UAE VAT');

    const proposed = dry.plannedPayloadPreview!.exactBooksSalesOrderPayload;
    expect(proposed.line_items).toHaveLength(2);
    expect(proposed.line_items[0]).toMatchObject({
      item_id: '12406000000006149',
      rate: 120000,
      quantity: 1,
    });
    expect(proposed.line_items[0].tax_id).toBeUndefined();
    expect(proposed.line_items[1]).toMatchObject({
      name: 'Demo-only VAT simulation (not a tax)',
      product_type: 'service',
      rate: 6000,
      quantity: 1,
    });
    expect(proposed.line_items[1].item_id).toBeUndefined();
    expect(proposed.line_items[1].tax_id).toBeUndefined();
    expect(proposed.notes).toContain('DEMO-ONLY BILLING SIMULATION');
    expect(proposed.notes).toContain('not a UAE Tax Invoice');
    expect(proposed.terms).toContain('not statutory UAE VAT and not a UAE Tax Invoice');

    // Execute live (mocked) -> stores simulatedVatAmount separately and vatAmount = 0.00
    const created = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
    });
    expect(postCount).toBe(1);
    expect(created.outcome).toBe('CREATED');
    expect(capturedBody).toEqual(proposed);

    const key = buildSalesOrderIdempotencyKey('170000552713', '8626000000268001');
    const savedSo = repo.salesOrdersByKey.get(key)!;
    expect(savedSo.taxMode).toBe(TaxMode.DEMO_SIMULATED_VAT);
    expect(savedSo.subtotalAmount.toFixed(2)).toBe('120000.00');
    expect(savedSo.taxAmount.toFixed(2)).toBe('0.00');
    expect(savedSo.simulatedVatAmount.toFixed(2)).toBe('6000.00');
    expect(savedSo.totalAmount.toFixed(2)).toBe('126000.00');

    // Repeated execution remains idempotent (0 new POSTs)
    const repeated = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
    });
    expect(postCount).toBe(1);
    expect(repeated.outcome).toBe('EXISTING_MAPPING');

    // Refuses to mix NATIVE_UAE_VAT and DEMO_SIMULATED_VAT on the same Deal/SalesOrder
    const mixBlocked = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      taxMode: 'NATIVE_UAE_VAT',
    });
    expect(mixBlocked.outcome).toBe('BLOCKED_TAX_MODE_MISMATCH');
    expect(postCount).toBe(1);
  });

  it('7. blocks Sales Order creation cleanly when mapped Books Item rate does not match CRM Deal amount', async () => {
    const repo = createInMemorySalesOrderRepo();
    let postCount = 0;

    const fetchMock = makeStandardFetchMock({
      isTaxEnabled: false,
      taxes: [],
      crmProducts: [
        {
          id: '8626000000264006',
          Product_Name: 'ERP Implementation Services',
          Product_Code: 'COMPLY-DEMO-ERP-001',
          Unit_Price: 120000,
          Product_Active: true,
        },
      ],
      booksSalesOrderHandler: (url) => {
        if (url.includes('/books/v3/salesorders')) postCount += 1;
        throw new Error('Should not reach salesorders POST on item rate mismatch');
      },
    });

    const wrappedFetch: typeof fetch = async (input, init) => {
      const target = String(input);
      if (target.includes('/books/v3/items/12406000000006149')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            item: {
              item_id: '12406000000006149',
              name: 'ERP Implementation Services',
              rate: 80000,
              status: 'active',
            },
          }),
          { status: 200 }
        );
      }
      return fetchMock(input, init);
    };

    const service = createSalesOrderSyncService({
      crm: createCrmClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: wrappedFetch,
        apiLogWriter: noopLogWriter,
      }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: wrappedFetch,
        apiLogWriter: noopLogWriter,
      }),
      repository: repo,
      defaultTaxMode: 'DEMO_SIMULATED_VAT',
    });

    const res = await service.syncSalesOrder({
      crmDealId: '8626000000268001',
      dryRun: false,
    });

    expect(res.outcome).toBe('BLOCKED_PRODUCT_MAPPING');
    expect(res.blockerReason).toContain('80000.00');
    expect(res.blockerReason).toContain('120000.00');
    expect(postCount).toBe(0);
  });
});
