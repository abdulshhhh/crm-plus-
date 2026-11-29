import {
  CustomerMatchStatus,
  DealIntegrationStatus,
  EventSource,
  IntegrationEventStatus,
  InvoiceStatus,
  MilestoneInvoiceStatus,
  MilestoneTriggerStatus,
  MilestoneType,
  OAuthProvider,
  PaymentStatus,
  Prisma,
  SalesOrderStatus,
  TaxMode,
  type ApiLog,
  type Customer,
  type Deal,
  type IntegrationEvent,
  type Invoice,
  type Milestone,
  type OutboxEvent,
  type Payment,
  type PaymentAllocation,
  type SalesOrder,
} from '@prisma/client';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../backend/src/app';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import {
  buildFinanceOverview,
  computeCollectionsAging,
  createDashboardService,
  type DashboardRepository,
  type DealGraphInput,
} from '../backend/src/modules/finance/dashboardService';
import { createFinanceRouter } from '../backend/src/modules/finance/finance.routes';

function makeFixture(): {
  graphs: DealGraphInput[];
  payments: Payment[];
  apiLogs: Array<ApiLog & { deal?: { crmDealId: string } | null }>;
  integrationEvents: IntegrationEvent[];
  outboxEvents: OutboxEvent[];
} {
  const custA: Customer = {
    id: 'cust_a',
    name: 'Complyance Demo Technologies',
    email: 'billing@example.com',
    phone: '+971500000001',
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

  const custB: Customer = {
    ...custA,
    id: 'cust_b',
    name: 'Horizon Logistics LLC',
    companyName: 'Horizon Logistics LLC',
    crmCustomerId: '8626000000999001',
    zohoContactId: '12406000000009999',
  };

  const dealA: Deal = {
    id: 'deal_a',
    crmDealId: '8626000000268001',
    customerId: custA.id,
    title: 'Complyance ERP Implementation — Demo',
    dealValue: new Prisma.Decimal('120000.00'),
    vatRate: new Prisma.Decimal('0.00'),
    vatAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('6000.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    stage: 'Closed Won',
    goLiveDate: new Date('2026-12-15T00:00:00.000Z'),
    closedWonAt: new Date('2026-11-28T00:00:00.000Z'),
    integrationStatus: DealIntegrationStatus.SYNCED,
    idempotencyKey: 'deal:8626000000268001',
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const soA: SalesOrder = {
    id: 'so_a',
    zohoSalesOrderId: '12406000000006171',
    zohoSalesOrderNumber: 'SO-00001',
    dealId: dealA.id,
    subtotalAmount: new Prisma.Decimal('120000.00'),
    taxAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('6000.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    status: SalesOrderStatus.OPEN,
    idempotencyKey: 'so:1',
    lastError: null,
    syncedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const msA: Milestone[] = [
    {
      id: 'ms_a1',
      dealId: dealA.id,
      milestoneType: MilestoneType.SIGNING,
      label: 'Signing (50%)',
      sequenceOrder: 1,
      percentage: new Prisma.Decimal('50.00'),
      subtotalAmount: new Prisma.Decimal('60000.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      simulatedVatAmount: new Prisma.Decimal('3000.00'),
      amount: new Prisma.Decimal('63000.00'),
      taxMode: TaxMode.DEMO_SIMULATED_VAT,
      currency: 'AED',
      dueDaysAfterGoLive: null,
      dueDate: new Date('2026-11-28T00:00:00.000Z'),
      triggerStatus: MilestoneTriggerStatus.TRIGGERED,
      triggeredAt: new Date(),
      invoiceStatus: MilestoneInvoiceStatus.PARTIALLY_PAID,
      idempotencyKey: 'ms:1',
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  const pay1: Payment = {
    id: 'pay_1',
    zohoPaymentId: '12406000000006195',
    zohoPaymentNumber: '1',
    customerId: custA.id,
    amount: new Prisma.Decimal('20000.00'),
    unallocatedAmount: new Prisma.Decimal('0.00'),
    currency: 'AED',
    paymentDate: new Date('2026-11-28T00:00:00.000Z'),
    paymentMode: 'others',
    referenceNumber: '8626000000268001-06180-PAY-1',
    status: PaymentStatus.ALLOCATED,
    idempotencyKey: 'pay:1',
    voidedAt: null,
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const alloc1: PaymentAllocation & { payment: Payment } = {
    id: 'alloc_1',
    paymentId: pay1.id,
    invoiceId: 'inv_a1',
    allocatedAmount: new Prisma.Decimal('20000.00'),
    currency: 'AED',
    allocatedAt: new Date('2026-11-28T00:00:00.000Z'),
    idempotencyKey: 'alloc:1',
    createdAt: new Date(),
    updatedAt: new Date(),
    payment: pay1,
  };

  // Current unpaid invoice (due 2026-11-28 asOf 2026-11-28) -> balance 43,000 (orig 63,000)
  const invA1: Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> } = {
    id: 'inv_a1',
    zohoInvoiceId: '12406000000006180',
    zohoInvoiceNumber: 'INV-000001',
    salesOrderId: soA.id,
    milestoneId: msA[0].id,
    subtotalAmount: new Prisma.Decimal('60000.00'),
    taxAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('3000.00'),
    amount: new Prisma.Decimal('63000.00'),
    balanceDue: new Prisma.Decimal('43000.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    issuedAt: new Date('2026-11-28T00:00:00.000Z'),
    dueDate: new Date('2026-11-28T00:00:00.000Z'),
    status: InvoiceStatus.PARTIALLY_PAID,
    voidedAt: null,
    voidReason: null,
    deletedAt: null,
    deletedReason: null,
    idempotencyKey: 'inv:1',
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    paymentAllocations: [alloc1],
  };

  // Void invoice (original amount 10,000, MUST NOT enter aging!)
  const invAVoid: Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> } = {
    ...invA1,
    id: 'inv_a_void',
    zohoInvoiceId: '12406000000006181',
    zohoInvoiceNumber: 'INV-VOID',
    amount: new Prisma.Decimal('10000.00'),
    balanceDue: new Prisma.Decimal('0.00'),
    status: InvoiceStatus.VOID,
    dueDate: new Date('2026-08-01T00:00:00.000Z'),
    paymentAllocations: [],
  };

  const dealB: Deal = {
    ...dealA,
    id: 'deal_b',
    crmDealId: '8626000000999002',
    customerId: custB.id,
    title: 'Horizon Phase 2 Rollout',
    dealValue: new Prisma.Decimal('50000.00'),
    simulatedVatAmount: new Prisma.Decimal('2500.00'),
    totalAmount: new Prisma.Decimal('52500.00'),
    integrationStatus: DealIntegrationStatus.PARTIAL,
  };

  const soB: SalesOrder = {
    ...soA,
    id: 'so_b',
    zohoSalesOrderId: '12406000000009901',
    zohoSalesOrderNumber: 'SO-00002',
    dealId: dealB.id,
    subtotalAmount: new Prisma.Decimal('50000.00'),
    simulatedVatAmount: new Prisma.Decimal('2500.00'),
    totalAmount: new Prisma.Decimal('52500.00'),
  };

  // Customer B invoices across every aging bucket using UNPAID balances (not original totals!)
  const makeOverdueInv = (
    id: string,
    num: string,
    due: string,
    orig: string,
    bal: string
  ): Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> } => ({
    ...invA1,
    id,
    zohoInvoiceId: `z_${id}`,
    zohoInvoiceNumber: num,
    salesOrderId: soB.id,
    milestoneId: null,
    amount: new Prisma.Decimal(orig),
    balanceDue: new Prisma.Decimal(bal),
    dueDate: new Date(`${due}T00:00:00.000Z`),
    status: InvoiceStatus.OVERDUE,
    paymentAllocations: [],
  });

  const invB1to30 = makeOverdueInv('b_1_30', 'INV-B1', '2026-11-10', '20000.00', '5000.00'); // 18 days
  const invB31to60 = makeOverdueInv('b_31_60', 'INV-B2', '2026-10-15', '15000.00', '7500.00'); // 44 days
  const invB61to90 = makeOverdueInv('b_61_90', 'INV-B3', '2026-09-10', '12000.00', '4000.00'); // 79 days
  const invB90plus = makeOverdueInv('b_90p', 'INV-B4', '2026-08-01', '10000.00', '2500.00'); // 119 days

  const graphs: DealGraphInput[] = [
    {
      deal: { ...dealA, customer: custA, salesOrders: [soA], milestones: msA },
      invoices: [invA1, invAVoid],
    },
    {
      deal: { ...dealB, customer: custB, salesOrders: [soB], milestones: [] },
      invoices: [invB1to30, invB31to60, invB61to90, invB90plus],
    },
  ];

  const apiLogs: Array<ApiLog & { deal?: { crmDealId: string } | null }> = [
    {
      id: 'log_1',
      provider: OAuthProvider.ZOHO_BOOKS,
      dealId: dealA.id,
      crmDealId: dealA.crmDealId,
      correlationId: 'corr-log-1',
      idempotencyKey: 'books-payment:170000552713:12406000000006180:1',
      method: 'POST',
      endpoint: '/books/v3/customerpayments?organization_id=170000552713',
      requestHeaders: { Authorization: 'Zoho-oauthtoken secret-xyz' },
      requestBody: { amount: 20000, email: 'leak@example.com' },
      responseStatus: 201,
      responseBody: { payment_id: '12406000000006195' },
      durationMs: 240,
      retryCount: 0,
      isSuccess: true,
      errorMessage: null,
      createdAt: new Date('2026-11-28T13:10:00.000Z'),
      deal: { crmDealId: dealA.crmDealId },
    },
    {
      id: 'log_2',
      provider: OAuthProvider.CRM,
      dealId: dealA.id,
      crmDealId: dealA.crmDealId,
      correlationId: 'corr-log-2',
      idempotencyKey: 'crm-deal-metrics:1',
      method: 'PUT',
      endpoint: '/crm/v7/Deals/8626000000268001',
      requestHeaders: { Authorization: 'Bearer secret-abc' },
      requestBody: { Total_Collected: 20000, access_token: 'raw-token-leak' },
      responseStatus: 503,
      responseBody: { code: 'SERVICE_UNAVAILABLE', phone: '+971500000001' },
      durationMs: 510,
      retryCount: 1,
      isSuccess: false,
      errorMessage: 'Upstream error with Bearer secret-token-999',
      createdAt: new Date('2026-11-28T13:11:00.000Z'),
      deal: { crmDealId: dealA.crmDealId },
    },
  ];

  const integrationEvents: IntegrationEvent[] = [
    {
      id: 'evt_failed_1',
      source: EventSource.ZOHO_BOOKS,
      eventType: 'payment.created',
      externalEventId: 'wh_fail_1',
      idempotencyKey: 'books-webhook:ext:wh_fail_1',
      correlationId: 'corr-evt-fail',
      payload: {
        entityType: 'payment',
        entityId: '12406000000006195',
        body: { event_type: 'payment.created', payment: { payment_id: '12406000000006195' } },
      },
      status: IntegrationEventStatus.FAILED,
      attempts: 1,
      processedAt: null,
      lastError: 'Temporary Books API timeout (access_token=secret-123)',
      receivedAt: new Date('2026-11-28T13:05:00.000Z'),
      createdAt: new Date('2026-11-28T13:05:00.000Z'),
      updatedAt: new Date('2026-11-28T13:05:00.000Z'),
    },
    {
      id: 'evt_ok_1',
      source: EventSource.ZOHO_BOOKS,
      eventType: 'invoice.sent',
      externalEventId: 'wh_ok_1',
      idempotencyKey: 'books-webhook:ext:wh_ok_1',
      correlationId: 'corr-evt-ok',
      payload: { entityType: 'invoice', entityId: '12406000000006180' },
      status: IntegrationEventStatus.PROCESSED,
      attempts: 1,
      processedAt: new Date('2026-11-28T12:55:00.000Z'),
      lastError: null,
      receivedAt: new Date('2026-11-28T12:55:00.000Z'),
      createdAt: new Date('2026-11-28T12:55:00.000Z'),
      updatedAt: new Date('2026-11-28T12:55:00.000Z'),
    },
  ];

  return {
    graphs,
    payments: [pay1],
    apiLogs,
    integrationEvents,
    outboxEvents: [],
  };
}

describe('Finance dashboard aggregations, collections aging, logs, and event retry API (Task 016)', () => {
  it('1. computes collections aging using unpaid invoice balances across Current, 1-30, 31-60, 61-90, and 90+ buckets', () => {
    const fixture = makeFixture();
    const asOf = new Date('2026-11-28T14:00:00.000Z');
    const aging = computeCollectionsAging({ graphs: fixture.graphs, asOf });

    expect(aging.asOfDate).toBe('2026-11-28');
    // Unpaid balances only (43,000 current for Demo + 5,000 + 7,500 + 4,000 + 2,500 overdue for Horizon)
    expect(aging.totals).toEqual({
      current: '43000.00',
      days1To30: '5000.00',
      days31To60: '7500.00',
      days61To90: '4000.00',
      days90Plus: '2500.00',
      totalOutstanding: '62000.00',
      totalOverdue: '19000.00',
    });

    const demoRow = aging.customers.find((c) => c.customerId === 'cust_a');
    expect(demoRow?.current).toBe('43000.00');
    expect(demoRow?.totalOutstanding).toBe('43000.00');
    expect(demoRow?.totalOverdue).toBe('0.00');
    // Voided invoice is excluded
    expect(demoRow?.openInvoiceCount).toBe(1);
    expect(demoRow?.oldestUnpaidInvoice).toMatchObject({
      zohoInvoiceNumber: 'INV-000001',
      crmDealId: '8626000000268001',
      unpaidBalance: '43000.00',
    });
    expect(demoRow?.relatedDeals).toEqual([
      {
        crmDealId: '8626000000268001',
        dealTitle: 'Complyance ERP Implementation — Demo',
        zohoSalesOrderId: '12406000000006171',
        zohoSalesOrderNumber: 'SO-00001',
      },
    ]);

    const horizonRow = aging.customers.find((c) => c.customerId === 'cust_b');
    expect(horizonRow?.oldestUnpaidInvoice?.zohoInvoiceNumber).toBe('INV-B4');
    expect(horizonRow?.oldestUnpaidInvoice?.daysPastDue).toBeGreaterThan(90);

    const overview = buildFinanceOverview({
      graphs: fixture.graphs,
      payments: fixture.payments,
      asOf,
      configuredTaxMode: 'DEMO_SIMULATED_VAT',
    });
    expect(overview.metrics.totalSalesOrderValue).toBe('178500.00');
    expect(overview.metrics.totalInvoiced).toBe('120000.00'); // 63,000 + 57,000 (excludes 10k VOID)
    expect(overview.metrics.totalCollected).toBe('20000.00');
    expect(overview.metrics.unpaidInvoicedAmount).toBe('100000.00');
    expect(overview.metrics.uninvoicedAmount).toBe('63000.00'); // 126k-63k=63k, max(0,52.5k-57k)=0
    expect(overview.invoiceStatusSummary.length).toBeGreaterThanOrEqual(2);
    expect(overview.paymentStatusSummary[0]).toMatchObject({
      status: 'ALLOCATED',
      count: 1,
      amount: '20000.00',
    });
  });

  it('2. serves overview, deal detail, paginated/sanitized logs, and auth-protected event retry via /api/finance', async () => {
    const fixture = makeFixture();

    const repo: DashboardRepository = {
      async loadAllDealGraphs() {
        return fixture.graphs;
      },
      async loadAllPayments() {
        return fixture.payments;
      },
      async loadDealDetailGraph(crmDealId) {
        const g = fixture.graphs.find((item) => item.deal.crmDealId === crmDealId);
        if (!g) return null;
        return {
          graph: g,
          outboxEvents: fixture.outboxEvents,
          integrationEvents: fixture.integrationEvents,
          apiLogs: fixture.apiLogs,
        };
      },
      async queryApiLogs(filters) {
        const filtered = fixture.apiLogs.filter((l) => {
          if (filters.provider && l.provider !== filters.provider) return false;
          if (filters.status && (filters.status === 'SUCCESS') !== l.isSuccess) return false;
          if (filters.deal && l.deal?.crmDealId !== filters.deal && l.dealId !== filters.deal) {
            return false;
          }
          if (filters.search) {
            const hay = `${l.endpoint} ${l.correlationId} ${l.errorMessage ?? ''}`.toLowerCase();
            if (!hay.includes(filters.search.toLowerCase())) return false;
          }
          return true;
        });
        const start = (filters.page - 1) * filters.pageSize;
        return {
          rows: filtered.slice(start, start + filters.pageSize),
          totalItems: filtered.length,
        };
      },
      async queryIntegrationEvents(filters) {
        const filtered = fixture.integrationEvents.filter((e) =>
          filters.status ? e.status === filters.status : true
        );
        const start = (filters.page - 1) * filters.pageSize;
        return {
          rows: filtered.slice(start, start + filters.pageSize),
          totalItems: filtered.length,
        };
      },
      async findIntegrationEventById(id) {
        return fixture.integrationEvents.find((e) => e.id === id) ?? null;
      },
    };

    const service = createDashboardService({
      repository: repo,
      now: () => new Date('2026-11-28T14:00:00.000Z'),
      retryWebhookEvent: async (evt, correlationId) => {
        evt.status = IntegrationEventStatus.PROCESSED;
        evt.attempts += 1;
        evt.lastError = null;
        evt.processedAt = new Date('2026-11-28T14:00:00.000Z');
        return { outcome: 'PROCESSED', correlationId: correlationId ?? 'corr-retried' };
      },
    });

    const financeRouter = createFinanceRouter({
      dashboard: service,
      authMiddleware: createApiAuthMiddleware(() => 'secret-operator-key'),
      summaryLoader: async () => ({
        configuredTaxMode: 'DEMO_SIMULATED_VAT',
        currency: 'AED',
        totals: {
          contractSubtotalAmount: '120000.00',
          actualTaxAmount: '0.00',
          simulatedVatAmount: '6000.00',
          grossTotalAmount: '126000.00',
        },
        containsSimulatedTaxCharges: true,
        disclosure: null,
        deals: [],
      }),
    });

    const testApp = request(createApp({ financeRouter }));

    const ovRes = await testApp.get('/api/finance/overview');
    expect(ovRes.status).toBe(200);
    expect(ovRes.body.deals).toHaveLength(2);
    expect(ovRes.body.collectionsAging.totals.totalOutstanding).toBe('62000.00');

    const detailRes = await testApp.get('/api/finance/deals/8626000000268001');
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.salesOrders).toHaveLength(1);
    expect(detailRes.body.invoices).toHaveLength(2);
    expect(detailRes.body.payments).toHaveLength(1);
    expect(detailRes.body.payments[0].allocations).toHaveLength(1);

    const notFoundDeal = await testApp.get('/api/finance/deals/nonexistent');
    expect(notFoundDeal.status).toBe(404);

    // Logs filtering & deep redaction of tokens and PII (email, phone, Authorization)
    const logsRes = await testApp.get('/api/finance/logs?page=1&pageSize=1&status=FAILED');
    expect(logsRes.status).toBe(200);
    expect(logsRes.body.pagination).toMatchObject({
      page: 1,
      pageSize: 1,
      totalItems: 1,
      totalPages: 1,
    });
    const rawLogsJson = JSON.stringify(logsRes.body);
    expect(rawLogsJson).not.toContain('secret-token-999');
    expect(rawLogsJson).not.toContain('raw-token-leak');
    expect(rawLogsJson).not.toContain('+971500000001');
    expect(rawLogsJson).not.toContain('secret-abc');

    // Manual retry requires authorization
    const unauthRetry = await testApp.post('/api/finance/events/evt_failed_1/retry').send({});
    expect(unauthRetry.status).toBe(401);

    const okRetry = await testApp
      .post('/api/finance/events/evt_failed_1/retry')
      .set('Authorization', 'Bearer secret-operator-key')
      .send({});
    expect(okRetry.status).toBe(200);
    expect(okRetry.body.retried).toBe(true);
    expect(okRetry.body.outcome).toBe('PROCESSED');

    // Re-trying an already PROCESSED event is rejected with 409
    const dupRetry = await testApp
      .post('/api/finance/events/evt_failed_1/retry')
      .set('Authorization', 'Bearer secret-operator-key')
      .send({});
    expect(dupRetry.status).toBe(409);
  });
});
