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
  OutboxEventStatus,
  PaymentStatus,
  Prisma,
  SalesOrderStatus,
  TaxMode,
  type IntegrationEvent,
  type OutboxEvent,
} from '@prisma/client';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../backend/src/app';
import { assertProductionEnvReadiness } from '../backend/src/config/env';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import {
  createZohoHttpClient,
  runWithZohoLogContext,
} from '../backend/src/lib/zohoHttpClient';
import { createZohoQuotaGuard } from '../backend/src/lib/zohoQuotaGuard';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import { createRateLimiter } from '../backend/src/middleware/rateLimit';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  createClosedWonSyncService,
  type ClosedWonSyncRepository,
} from '../backend/src/modules/reconciliation/closedWonSyncService';
import {
  createDealLifecycleService,
  type DealLifecycleRepository,
  type DealLifecycleSnapshot,
} from '../backend/src/modules/reconciliation/dealLifecycleService';
import { createOutboxRecoveryService } from '../backend/src/modules/reconciliation/outboxRecoveryService';
import {
  computeZohoBooksWebhookSignature,
  createBooksReverseSyncService,
  type ReverseSyncRepository,
} from '../backend/src/modules/reconciliation/reverseSyncService';
import { createWebhookRouter } from '../backend/src/modules/reconciliation/webhook.routes';
import { createFinanceRouter } from '../backend/src/modules/finance/finance.routes';
import { createDashboardService } from '../backend/src/modules/finance/dashboardService';
import type { DealFinancialGraph } from '../backend/src/modules/payments/paymentSyncService';

function makeTokenProvider(): TokenProvider {
  return {
    async getValidAccessToken(provider) {
      return {
        connectionId: `conn_${provider.toLowerCase()}`,
        provider,
        accessToken: 'test-token',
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

describe('Task 018 — Reliability Gap Closures & Production Hardening', () => {
  it('1. Gap 1: places reopened or amount-changed Deals ON_HOLD without touching issued invoices, and supports authorized operator resolution', async () => {
    const asOf = new Date('2026-11-28T12:00:00.000Z');
    const snapshot: DealLifecycleSnapshot = {
      deal: {
        id: 'deal_1',
        crmDealId: '8626000000268001',
        customerId: 'cust_1',
        title: 'Demo Deal',
        dealValue: new Prisma.Decimal('120000.00'),
        vatRate: new Prisma.Decimal('0.00'),
        vatAmount: new Prisma.Decimal('0.00'),
        simulatedVatAmount: new Prisma.Decimal('6000.00'),
        totalAmount: new Prisma.Decimal('126000.00'),
        taxMode: TaxMode.DEMO_SIMULATED_VAT,
        currency: 'AED',
        stage: 'Closed Won',
        goLiveDate: new Date('2026-12-15T00:00:00.000Z'),
        closedWonAt: asOf,
        integrationStatus: DealIntegrationStatus.SYNCED,
        idempotencyKey: 'deal:8626000000268001',
        lastError: null,
        createdAt: asOf,
        updatedAt: asOf,
        salesOrders: [
          {
            id: 'so_1',
            zohoSalesOrderId: '12406000000006171',
            zohoSalesOrderNumber: 'SO-00001',
            dealId: 'deal_1',
            subtotalAmount: new Prisma.Decimal('120000.00'),
            taxAmount: new Prisma.Decimal('0.00'),
            simulatedVatAmount: new Prisma.Decimal('6000.00'),
            totalAmount: new Prisma.Decimal('126000.00'),
            taxMode: TaxMode.DEMO_SIMULATED_VAT,
            currency: 'AED',
            status: SalesOrderStatus.OPEN,
            idempotencyKey: 'so:1',
            lastError: null,
            syncedAt: asOf,
            createdAt: asOf,
            updatedAt: asOf,
          },
        ],
        milestones: [
          {
            id: 'ms_1',
            dealId: 'deal_1',
            milestoneType: MilestoneType.SIGNING,
            label: 'Signing',
            sequenceOrder: 1,
            percentage: new Prisma.Decimal('50.00'),
            subtotalAmount: new Prisma.Decimal('60000.00'),
            taxAmount: new Prisma.Decimal('0.00'),
            simulatedVatAmount: new Prisma.Decimal('3000.00'),
            amount: new Prisma.Decimal('63000.00'),
            taxMode: TaxMode.DEMO_SIMULATED_VAT,
            currency: 'AED',
            dueDaysAfterGoLive: null,
            dueDate: null,
            triggerStatus: MilestoneTriggerStatus.TRIGGERED,
            triggeredAt: asOf,
            invoiceStatus: MilestoneInvoiceStatus.PARTIALLY_PAID,
            idempotencyKey: 'ms:1',
            lastError: null,
            createdAt: asOf,
            updatedAt: asOf,
          },
          {
            id: 'ms_2',
            dealId: 'deal_1',
            milestoneType: MilestoneType.GO_LIVE,
            label: 'Go-live',
            sequenceOrder: 2,
            percentage: new Prisma.Decimal('30.00'),
            subtotalAmount: new Prisma.Decimal('36000.00'),
            taxAmount: new Prisma.Decimal('0.00'),
            simulatedVatAmount: new Prisma.Decimal('1800.00'),
            amount: new Prisma.Decimal('37800.00'),
            taxMode: TaxMode.DEMO_SIMULATED_VAT,
            currency: 'AED',
            dueDaysAfterGoLive: 0,
            dueDate: new Date('2026-12-15T00:00:00.000Z'),
            triggerStatus: MilestoneTriggerStatus.PENDING,
            triggeredAt: null,
            invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
            idempotencyKey: 'ms:2',
            lastError: null,
            createdAt: asOf,
            updatedAt: asOf,
          },
        ],
      },
      invoices: [
        {
          id: 'inv_1',
          zohoInvoiceId: '12406000000006180',
          zohoInvoiceNumber: 'INV-000001',
          salesOrderId: 'so_1',
          milestoneId: 'ms_1',
          subtotalAmount: new Prisma.Decimal('60000.00'),
          taxAmount: new Prisma.Decimal('0.00'),
          simulatedVatAmount: new Prisma.Decimal('3000.00'),
          amount: new Prisma.Decimal('63000.00'),
          balanceDue: new Prisma.Decimal('43000.00'),
          taxMode: TaxMode.DEMO_SIMULATED_VAT,
          currency: 'AED',
          issuedAt: asOf,
          dueDate: asOf,
          status: InvoiceStatus.PARTIALLY_PAID,
          voidedAt: null,
          voidReason: null,
          deletedAt: null,
          deletedReason: null,
          idempotencyKey: 'inv:1',
          lastError: null,
          createdAt: asOf,
          updatedAt: asOf,
          paymentAllocations: [],
        },
      ],
      scheduledOutboxEvents: [
        {
          id: 'ob_ms_2',
          aggregateType: 'Milestone',
          aggregateId: 'ms_2',
          eventType: 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED',
          idempotencyKey: 'books-invoice:170000552713:8626000000268001:GO_LIVE',
          correlationId: 'corr-1',
          payload: {},
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: 10,
          nextRetryAt: new Date('2026-12-15T00:00:00.000Z'),
          lockedAt: null,
          lockedBy: null,
          lockExpiresAt: null,
          processedAt: null,
          lastError: null,
          createdAt: asOf,
          updatedAt: asOf,
        },
      ],
    };

    const auditEvents: Array<Record<string, unknown>> = [];
    const repo: DealLifecycleRepository = {
      async loadSnapshot(crmDealId) {
        return crmDealId === snapshot.deal.crmDealId ? snapshot : null;
      },
      async placeDealOnHold(params) {
        snapshot.deal.integrationStatus = DealIntegrationStatus.ON_HOLD;
        snapshot.deal.lastError = params.reason;
        for (const ob of snapshot.scheduledOutboxEvents) {
          if (params.pausedOutboxIds.includes(ob.id)) {
            ob.status = OutboxEventStatus.FAILED;
          }
        }
        auditEvents.push({ eventType: params.eventType, idempotencyKey: params.idempotencyKey });
      },
      async resolveDealHold(params) {
        snapshot.deal.integrationStatus = params.newIntegrationStatus;
        snapshot.deal.lastError = params.notes;
        for (const ob of snapshot.scheduledOutboxEvents) {
          if (params.restoredOutboxIds.includes(ob.id)) ob.status = OutboxEventStatus.PENDING;
          if (params.deadLetterOutboxIds.includes(ob.id)) ob.status = OutboxEventStatus.DEAD_LETTER;
        }
        for (const ms of snapshot.deal.milestones) {
          if (params.skippedMilestoneIds.includes(ms.id)) {
            ms.triggerStatus = MilestoneTriggerStatus.SKIPPED;
          }
        }
        auditEvents.push({ eventType: 'deal.hold_resolved', action: params.newIntegrationStatus });
      },
    };

    const lifecycle = createDealLifecycleService({ repository: repo, now: () => asOf });
    const app = request(
      createApp({
        webhookRouter: createWebhookRouter({
          dealLifecycle: lifecycle,
          crmWebhookSecret: 'crm-hook-secret',
        }),
        financeRouter: createFinanceRouter({
          dealLifecycle: lifecycle,
          authMiddleware: createApiAuthMiddleware(() => 'op-key'),
        }),
      })
    );

    // Invalid CRM webhook secret -> 401
    const badCrmRes = await app
      .post('/api/webhooks/zoho-crm')
      .set('x-crm-webhook-secret', 'wrong')
      .send({ id: '8626000000268001', Stage: 'Negotiation/Review' });
    expect(badCrmRes.status).toBe(401);

    // Contract Amount changed + reopened -> ON_HOLD, scheduled outbox paused, issued invoice untouched
    const hookRes = await app
      .post('/api/webhooks/zoho-crm')
      .set('x-crm-webhook-secret', 'crm-hook-secret')
      .send({ id: '8626000000268001', Stage: 'Negotiation/Review', Amount: 150000 });
    expect(hookRes.status).toBe(200);
    expect(hookRes.body.action).toBe('PLACED_ON_HOLD');
    expect(snapshot.deal.integrationStatus).toBe(DealIntegrationStatus.ON_HOLD);
    expect(snapshot.scheduledOutboxEvents[0].status).toBe(OutboxEventStatus.FAILED);
    expect(snapshot.invoices[0].status).toBe(InvoiceStatus.PARTIALLY_PAID);
    expect(snapshot.invoices[0].amount.toFixed(2)).toBe('63000.00');

    // Resolve requires authorization
    const unauthResolve = await app
      .post('/api/finance/deals/8626000000268001/resolve-hold')
      .send({ action: 'CANCEL_FUTURE_MILESTONES' });
    expect(unauthResolve.status).toBe(401);

    // Authorized cancellation skips Go-live milestone and dead-letters its outbox job
    const okResolve = await app
      .post('/api/finance/deals/8626000000268001/resolve-hold')
      .set('Authorization', 'Bearer op-key')
      .send({ action: 'CANCEL_FUTURE_MILESTONES', notes: 'Approved amendment path' });
    expect(okResolve.status).toBe(200);
    expect(okResolve.body.skippedMilestones).toBe(1);
    expect(snapshot.deal.milestones[1].triggerStatus).toBe(MilestoneTriggerStatus.SKIPPED);
    expect(snapshot.scheduledOutboxEvents[0].status).toBe(OutboxEventStatus.DEAD_LETTER);
    expect(auditEvents.length).toBe(2);
  });

  it('2. Gap 2 & Gap 4: recovers forward UNKNOWN outbox events without blind re-POST and pauses work cleanly when quota circuit trips', async () => {
    let clock = new Date('2026-11-28T13:00:00.000Z');
    const quotaGuard = createZohoQuotaGuard({
      persistToStore: false,
      defaultCooldownMs: 30_000,
      now: () => clock,
    });

    const outboxRows: OutboxEvent[] = [
      {
        id: 'ob_unk_so',
        aggregateType: 'SalesOrder',
        aggregateId: '8626000000268001',
        eventType: 'ZOHO_BOOKS_SALES_ORDER_CREATE',
        idempotencyKey: 'books-salesorder:170000552713:8626000000268001',
        correlationId: 'corr-so-unk',
        payload: { outcome: 'UNKNOWN', crmDealId: '8626000000268001', taxMode: 'DEMO_SIMULATED_VAT' },
        status: OutboxEventStatus.PENDING,
        attempts: 1,
        maxAttempts: 10,
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
        processedAt: null,
        lastError: 'Timed out',
        createdAt: clock,
        updatedAt: clock,
      },
      {
        id: 'ob_unk_pay',
        aggregateType: 'Payment',
        aggregateId: '12406000000006180',
        eventType: 'ZOHO_BOOKS_CUSTOMER_PAYMENT_CREATE',
        idempotencyKey: 'books-payment:170000552713:12406000000006180:1',
        correlationId: 'corr-pay-unk',
        payload: {
          outcome: 'UNKNOWN',
          crmDealId: '8626000000268001',
          zohoInvoiceId: '12406000000006180',
          amount: '20000.00',
          paymentSequence: 1,
        },
        status: OutboxEventStatus.PENDING,
        attempts: 1,
        maxAttempts: 10,
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
        processedAt: null,
        lastError: 'Timed out',
        createdAt: clock,
        updatedAt: clock,
      },
    ];

    const reconciledSalesOrders: string[] = [];
    const reconciledPayments: string[] = [];

    const recovery = createOutboxRecoveryService({
      findUnknownOutboxCandidates: async () => outboxRows,
      quotaGuard,
      now: () => clock,
      reconcileSalesOrder: async (p) => {
        reconciledSalesOrders.push(p.crmDealId);
        return { outcome: 'RECONCILED_AFTER_TIMEOUT' };
      },
      reconcilePayment: async (p) => {
        reconciledPayments.push(p.zohoInvoiceId);
        return { outcome: 'RECONCILED_AFTER_TIMEOUT' };
      },
    });

    // Simulate Zoho Books HTTP 429 on ZohoHttpClient -> trips quotaGuard immediately
    let fetchCalls = 0;
    const http = createZohoHttpClient({
      tokenProvider: makeTokenProvider(),
      quotaGuard,
      sleep: async () => {},
      apiLogWriter: { async write() {} },
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ code: 429, message: 'Daily API limit exceeded' }), {
          status: 429,
          headers: { 'retry-after': '120' },
        });
      },
    });

    await expect(
      http.get({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/invoices',
        maxTransientRetries: 0,
        validateAndSummarize: () => ({ data: [], recordCount: 0, logSummary: {} }),
      })
    ).rejects.toThrow();

    // Circuit is now open: second client call short-circuits before fetchImpl AND recovery worker skips cleanly!
    const callsAfterTrip = fetchCalls;
    await expect(
      http.get({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/invoices',
        validateAndSummarize: () => ({ data: [], recordCount: 0, logSummary: {} }),
      })
    ).rejects.toMatchObject({ code: 'ZOHO_QUOTA_EXHAUSTED' });
    expect(fetchCalls).toBe(callsAfterTrip);

    const pausedRecovery = await recovery.recoverUnknownOutboxJobs();
    expect(pausedRecovery.skippedDueToQuotaPause).toBe(true);
    expect(reconciledSalesOrders).toHaveLength(0);

    // Expose quota status on dashboard overview
    const dash = createDashboardService({
      quotaGuard,
      repository: {
        async loadAllDealGraphs() {
          return [];
        },
        async loadAllPayments() {
          return [];
        },
        async loadDealDetailGraph() {
          return null;
        },
        async queryApiLogs() {
          return { rows: [], totalItems: 0 };
        },
        async queryIntegrationEvents() {
          return { rows: [], totalItems: 0 };
        },
        async findIntegrationEventById() {
          return null;
        },
      },
    });
    const ov = await dash.getOverview();
    expect(ov.quotaStatus?.find((q) => q.provider === 'ZOHO_BOOKS')?.isPaused).toBe(true);

    // Advance clock past resetAt -> recovery resumes and reconciles both UNKNOWN rows safely
    clock = new Date('2026-11-28T13:05:00.000Z');
    const resumedRecovery = await recovery.recoverUnknownOutboxJobs();
    expect(resumedRecovery.skippedDueToQuotaPause).toBe(false);
    expect(resumedRecovery.recoveredCount).toBe(2);
    expect(reconciledSalesOrders).toEqual(['8626000000268001']);
    expect(reconciledPayments).toEqual(['12406000000006180']);
  });

  it('3. Gap 3 & Gap 5: single multi-deal payment webhook updates BOTH owning deals without double-counting, and verifies form-urlencoded HMAC signature', async () => {
    const asOf = new Date('2026-11-28T14:00:00.000Z');
    const customer = {
      id: 'cust_shared',
      name: 'Crescent Dune Logistics LLC',
      email: null,
      phone: null,
      companyName: 'Crescent Dune Logistics LLC',
      crmCustomerId: 'crm_c1',
      zohoContactId: 'b_c1',
      taxId: null,
      currency: 'AED',
      matchingStatus: CustomerMatchStatus.MATCHED,
      matchedAt: asOf,
      matchFailureReason: null,
      createdAt: asOf,
      updatedAt: asOf,
    };

    const makeGraph = (
      dealId: string,
      soId: string,
      invId: string,
      invNum: string
    ): DealFinancialGraph => ({
      deal: {
        id: `id_${dealId}`,
        crmDealId: dealId,
        customerId: customer.id,
        title: `Deal ${dealId}`,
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
        idempotencyKey: `deal:${dealId}`,
        lastError: null,
        createdAt: asOf,
        updatedAt: asOf,
        customer,
        salesOrders: [
          {
            id: `id_${soId}`,
            zohoSalesOrderId: soId,
            zohoSalesOrderNumber: soId,
            dealId: `id_${dealId}`,
            subtotalAmount: new Prisma.Decimal('100000.00'),
            taxAmount: new Prisma.Decimal('0.00'),
            simulatedVatAmount: new Prisma.Decimal('5000.00'),
            totalAmount: new Prisma.Decimal('105000.00'),
            taxMode: TaxMode.DEMO_SIMULATED_VAT,
            currency: 'AED',
            status: SalesOrderStatus.OPEN,
            idempotencyKey: `so:${soId}`,
            lastError: null,
            syncedAt: asOf,
            createdAt: asOf,
            updatedAt: asOf,
          },
        ],
        milestones: [],
      },
      invoices: [
        {
          id: `id_${invId}`,
          zohoInvoiceId: invId,
          zohoInvoiceNumber: invNum,
          salesOrderId: `id_${soId}`,
          milestoneId: null,
          subtotalAmount: new Prisma.Decimal('50000.00'),
          taxAmount: new Prisma.Decimal('0.00'),
          simulatedVatAmount: new Prisma.Decimal('2500.00'),
          amount: new Prisma.Decimal('52500.00'),
          balanceDue: new Prisma.Decimal('52500.00'),
          taxMode: TaxMode.DEMO_SIMULATED_VAT,
          currency: 'AED',
          issuedAt: asOf,
          dueDate: new Date('2026-12-15T00:00:00.000Z'),
          status: InvoiceStatus.SENT,
          voidedAt: null,
          voidReason: null,
          deletedAt: null,
          deletedReason: null,
          idempotencyKey: `inv:${invId}`,
          lastError: null,
          createdAt: asOf,
          updatedAt: asOf,
          paymentAllocations: [] as Array<any>,
        },
      ],
    });

    const graphs = [
      makeGraph('DEAL_1', 'SO_1', 'INV_1', 'INV-101'),
      makeGraph('DEAL_2', 'SO_2', 'INV_2', 'INV-102'),
    ];
    const events = new Map<string, IntegrationEvent>();
    const payments = new Map<string, any>();
    const crmPuts = new Map<string, Record<string, unknown>>();

    const repo: ReverseSyncRepository = {
      async findIntegrationEvent(key) {
        return events.get(key) ?? null;
      },
      async findLatestProcessedEntityTimestamp() {
        return null;
      },
      async findRetryableFailedEvents() {
        return [];
      },
      async upsertIntegrationEvent(inp) {
        const saved: IntegrationEvent = {
          id: `e_${inp.idempotencyKey}`,
          source: EventSource.ZOHO_BOOKS,
          eventType: inp.eventType,
          externalEventId: inp.externalEventId,
          idempotencyKey: inp.idempotencyKey,
          correlationId: inp.correlationId,
          payload: inp.payload as Prisma.JsonValue,
          status: inp.status,
          attempts: inp.attempts ?? 1,
          processedAt: inp.processedAt ?? null,
          lastError: inp.lastError ?? null,
          receivedAt: asOf,
          createdAt: asOf,
          updatedAt: asOf,
        };
        events.set(inp.idempotencyKey, saved);
        return saved;
      },
      async acquireDealSyncLease() {
        return { acquired: true, holderWorkerId: 'w' };
      },
      async releaseDealSyncLease() {},
      async findTrackedDeals(crmDealId) {
        return crmDealId ? graphs.filter((g) => g.deal.crmDealId === crmDealId) : graphs;
      },
      async findDealByBooksIdentifiers(q) {
        return (
          graphs.find(
            (g) =>
              (q.salesOrderId && g.deal.salesOrders.some((s) => s.zohoSalesOrderId === q.salesOrderId)) ||
              (q.zohoInvoiceId && g.invoices.some((i) => i.zohoInvoiceId === q.zohoInvoiceId))
          ) ?? null
        );
      },
      async applyReconciledBatch(batch) {
        for (const invMut of batch.invoices) {
          for (const g of graphs) {
            const idx = g.invoices.findIndex((i) => i.zohoInvoiceId === invMut.zohoInvoiceId);
            if (idx >= 0) {
              g.invoices[idx] = { ...g.invoices[idx], ...invMut };
            }
          }
        }
        for (const payMut of batch.payments) {
          payments.set(payMut.zohoPaymentId, { id: `p_${payMut.zohoPaymentId}`, ...payMut });
        }
        for (const allocMut of batch.allocations) {
          const p = payments.get(allocMut.zohoPaymentId);
          for (const g of graphs) {
            const inv = g.invoices.find((i) => i.zohoInvoiceId === allocMut.zohoInvoiceId);
            if (inv && p) {
              inv.paymentAllocations = [
                {
                  id: `a_${allocMut.idempotencyKey}`,
                  paymentId: p.id,
                  invoiceId: inv.id,
                  allocatedAmount: allocMut.allocatedAmount,
                  currency: allocMut.currency,
                  allocatedAt: allocMut.allocatedAt,
                  idempotencyKey: allocMut.idempotencyKey,
                  createdAt: asOf,
                  updatedAt: asOf,
                  payment: p,
                },
              ];
            }
          }
        }
      },
    };

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/customerpayments/PAY_SHARED')) {
        return new Response(
          JSON.stringify({
            code: 0,
            payment: {
              payment_id: 'PAY_SHARED',
              payment_number: 'PAY-50K',
              customer_id: 'b_c1',
              amount: 50000,
              unused_amount: 0,
              date: '2026-11-28',
              invoices: [
                { invoice_id: 'INV_1', amount_applied: 30000 },
                { invoice_id: 'INV_2', amount_applied: 20000 },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            customerpayments: [
              {
                payment_id: 'PAY_SHARED',
                payment_number: 'PAY-50K',
                customer_id: 'b_c1',
                amount: 50000,
                unused_amount: 0,
                invoices: [
                  { invoice_id: 'INV_1', amount_applied: 30000 },
                  { invoice_id: 'INV_2', amount_applied: 20000 },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (target.includes('salesorder_id=SO_1') || target.includes('/books/v3/invoices/INV_1')) {
        const payload = {
          invoice_id: 'INV_1',
          invoice_number: 'INV-101',
          salesorder_id: 'SO_1',
          customer_id: 'b_c1',
          status: 'partially_paid',
          total: 52500,
          balance: 22500,
          payments: [{ payment_id: 'PAY_SHARED', amount: 30000 }],
        };
        return new Response(
          JSON.stringify(
            target.includes('invoices?') ? { code: 0, invoices: [payload] } : { code: 0, invoice: payload }
          ),
          { status: 200 }
        );
      }
      if (target.includes('salesorder_id=SO_2') || target.includes('/books/v3/invoices/INV_2')) {
        const payload = {
          invoice_id: 'INV_2',
          invoice_number: 'INV-102',
          salesorder_id: 'SO_2',
          customer_id: 'b_c1',
          status: 'partially_paid',
          total: 52500,
          balance: 32500,
          payments: [{ payment_id: 'PAY_SHARED', amount: 20000 }],
        };
        return new Response(
          JSON.stringify(
            target.includes('invoices?') ? { code: 0, invoices: [payload] } : { code: 0, invoice: payload }
          ),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT' && target.includes('/crm/v7/Deals/')) {
        const dId = target.split('/Deals/')[1].split('?')[0];
        const body = JSON.parse(String(init.body)) as { data: Array<Record<string, unknown>> };
        crmPuts.set(dId, body.data[0]);
        return new Response(JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success' }] }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const revSync = createBooksReverseSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      repository: repo,
    });

    const formSecret = 'zoho-books-form-secret';
    const formParams = {
      event_type: 'payment.created',
      event_id: 'wh_cross_deal_50k',
      JSONString: JSON.stringify({
        payment_id: 'PAY_SHARED',
        invoices: [
          { invoice_id: 'INV_1', amount_applied: 30000 },
          { invoice_id: 'INV_2', amount_applied: 20000 },
        ],
      }),
    };
    const sig = computeZohoBooksWebhookSignature({
      query: { env: 'prod' },
      rawBody: '',
      parsedBody: formParams,
      contentType: 'application/x-www-form-urlencoded',
      secret: formSecret,
    });

    const res = await revSync.handleBooksWebhook({
      headers: { 'x-zoho-webhook-signature': sig },
      query: { env: 'prod' },
      body: formParams,
      rawBody: '',
      contentType: 'application/x-www-form-urlencoded',
      webhookSecret: formSecret,
    });

    expect(res.outcome).toBe('PROCESSED');
    expect(res.affectedDealIds).toEqual(['DEAL_1', 'DEAL_2']);
    expect(crmPuts.get('DEAL_1')?.Total_Collected).toBe(30000);
    expect(crmPuts.get('DEAL_1')?.Unpaid_Invoiced_Amount).toBe(22500);
    expect(crmPuts.get('DEAL_2')?.Total_Collected).toBe(20000);
    expect(crmPuts.get('DEAL_2')?.Unpaid_Invoiced_Amount).toBe(32500);
  });

  it('4. Production hardening: returns 400 INVALID_JSON_PAYLOAD on malformed JSON, enforces rate limit 429, and validates production env requirements', async () => {
    const app = createApp({
      financeRouter: (() => {
        const r = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'test-rl' });
        const router = createFinanceRouter({
          summaryLoader: async () => ({
            configuredTaxMode: 'DEMO_SIMULATED_VAT',
            currency: 'AED',
            totals: {
              contractSubtotalAmount: '0.00',
              actualTaxAmount: '0.00',
              simulatedVatAmount: '0.00',
              grossTotalAmount: '0.00',
            },
            containsSimulatedTaxCharges: false,
            disclosure: null,
            deals: [],
          }),
        });
        router.use(r);
        return router;
      })(),
    });

    const malformed = await request(app)
      .post('/api/webhooks/zoho-books')
      .set('Content-Type', 'application/json')
      .send('{broken-json');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('INVALID_JSON_PAYLOAD');

    // Rate limiter test: 2 ok, 3rd rejected 429
    const rlApp = createApp({
      webhookRouter: (() => {
        const r = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'rl-test' });
        const inner = createWebhookRouter();
        inner.use(r);
        return inner;
      })(),
    });
    expect((await request(rlApp).get('/api/webhooks/ping')).status).toBe(404);
    expect((await request(rlApp).get('/api/webhooks/ping')).status).toBe(404);
    const limited = await request(rlApp).get('/api/webhooks/ping');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');

    // Production env readiness check fails closed when required secrets missing
    expect(() =>
      assertProductionEnvReadiness({
        NODE_ENV: 'production',
        PORT: 4000,
        CORS_ORIGIN: 'https://app.example.com',
        LOG_LEVEL: 'info',
        INTERNAL_API_KEY: undefined,
        DATABASE_URL: undefined,
        REDIS_HOST: 'localhost',
        REDIS_PORT: 6379,
        REDIS_PASSWORD: undefined,
        REDIS_URL: undefined,
        OAUTH_ENCRYPTION_KEY: undefined,
        OAUTH_ENCRYPTION_KEY_VERSION: 'v1',
        OAUTH_TOKEN_REFRESH_BUFFER_SECONDS: 300,
        ZOHO_REGION: 'ae',
        ZOHO_ACCOUNTS_URL: 'https://accounts.zoho.ae',
        ZOHO_CRM_API_URL: 'https://www.zohoapis.ae/crm/v7',
        ZOHO_BOOKS_API_URL: 'https://www.zohoapis.ae/books/v3',
        ZOHO_CRM_CLIENT_ID: undefined,
        ZOHO_CRM_CLIENT_SECRET: undefined,
        ZOHO_CRM_REDIRECT_URI: undefined,
        ZOHO_CRM_SCOPES: 'ZohoCRM.modules.ALL',
        ZOHO_CRM_ACCOUNT_ID: 'crm-primary',
        ZOHO_BOOKS_CLIENT_ID: undefined,
        ZOHO_BOOKS_CLIENT_SECRET: undefined,
        ZOHO_BOOKS_REDIRECT_URI: undefined,
        ZOHO_BOOKS_SCOPES: 'ZohoBooks.fullaccess.all',
        ZOHO_BOOKS_ORGANIZATION_ID: undefined,
        ZOHO_BOOKS_WEBHOOK_SECRET: undefined,
        CRM_WEBHOOK_SECRET: undefined,
        BOOKS_RECONCILIATION_INTERVAL_MS: 300000,
        OUTBOX_RECOVERY_INTERVAL_MS: 120000,
        API_LOG_RETENTION_DAYS: 90,
        WORKER_MODE: 'bullmq',
        DEMO_TAX_MODE: 'NATIVE_UAE_VAT',
      })
    ).toThrow(/Missing required production environment variables/);
  });

  it('5. Assignment API Call Efficiency: verifies exact unchanged reconciliation and duplicate webhook API call counts', async () => {
    const asOf = new Date('2026-11-28T12:00:00.000Z');
    const calls: string[] = [];

    const customer = {
      id: 'cust_eff',
      name: 'Eff Co',
      email: null,
      phone: null,
      companyName: 'Eff Co',
      crmCustomerId: 'CRM_C1',
      zohoContactId: 'BOOKS_C1',
      taxId: null,
      currency: 'AED',
      matchingStatus: CustomerMatchStatus.MATCHED,
      matchedAt: asOf,
      matchFailureReason: null,
      createdAt: asOf,
      updatedAt: asOf,
    };

    const payObj = {
      id: 'pay_eff',
      zohoPaymentId: 'PAY_EFF',
      zohoPaymentNumber: 'PAY-EFF',
      customerId: customer.id,
      amount: new Prisma.Decimal('20000.00'),
      unallocatedAmount: new Prisma.Decimal('0.00'),
      currency: 'AED',
      paymentDate: asOf,
      paymentMode: 'banktransfer',
      referenceNumber: null,
      status: PaymentStatus.ALLOCATED,
      idempotencyKey: 'pay:eff',
      voidedAt: null,
      lastError: null,
      createdAt: asOf,
      updatedAt: asOf,
    };

    const graph: DealFinancialGraph = {
      deal: {
        id: 'deal_eff',
        crmDealId: 'CRM_DEAL_EFF',
        customerId: customer.id,
        title: 'Eff Deal',
        dealValue: new Prisma.Decimal('120000.00'),
        vatRate: new Prisma.Decimal('0.00'),
        vatAmount: new Prisma.Decimal('0.00'),
        simulatedVatAmount: new Prisma.Decimal('6000.00'),
        totalAmount: new Prisma.Decimal('126000.00'),
        taxMode: TaxMode.DEMO_SIMULATED_VAT,
        currency: 'AED',
        stage: 'Closed Won',
        goLiveDate: new Date('2026-12-15T00:00:00.000Z'),
        closedWonAt: asOf,
        integrationStatus: DealIntegrationStatus.SYNCED,
        idempotencyKey: 'deal:eff',
        lastError: null,
        createdAt: asOf,
        updatedAt: asOf,
        customer,
        salesOrders: [
          {
            id: 'so_eff',
            zohoSalesOrderId: 'SO_EFF',
            zohoSalesOrderNumber: 'SO-EFF',
            dealId: 'deal_eff',
            subtotalAmount: new Prisma.Decimal('120000.00'),
            taxAmount: new Prisma.Decimal('0.00'),
            simulatedVatAmount: new Prisma.Decimal('6000.00'),
            totalAmount: new Prisma.Decimal('126000.00'),
            taxMode: TaxMode.DEMO_SIMULATED_VAT,
            currency: 'AED',
            status: SalesOrderStatus.OPEN,
            idempotencyKey: 'so:eff',
            lastError: null,
            syncedAt: asOf,
            createdAt: asOf,
            updatedAt: asOf,
          },
        ],
        milestones: [],
      },
      invoices: [
        {
          id: 'inv_eff',
          zohoInvoiceId: 'INV_EFF',
          zohoInvoiceNumber: 'INV-EFF',
          salesOrderId: 'so_eff',
          milestoneId: null,
          subtotalAmount: new Prisma.Decimal('60000.00'),
          taxAmount: new Prisma.Decimal('0.00'),
          simulatedVatAmount: new Prisma.Decimal('3000.00'),
          amount: new Prisma.Decimal('63000.00'),
          balanceDue: new Prisma.Decimal('43000.00'),
          taxMode: TaxMode.DEMO_SIMULATED_VAT,
          currency: 'AED',
          issuedAt: asOf,
          dueDate: new Date('2026-12-15T00:00:00.000Z'),
          status: InvoiceStatus.PARTIALLY_PAID,
          voidedAt: null,
          voidReason: null,
          deletedAt: null,
          deletedReason: null,
          idempotencyKey: 'inv:eff',
          lastError: null,
          createdAt: asOf,
          updatedAt: asOf,
          paymentAllocations: [
            {
              id: 'alloc_eff',
              paymentId: payObj.id,
              invoiceId: 'inv_eff',
              allocatedAmount: new Prisma.Decimal('20000.00'),
              currency: 'AED',
              allocatedAt: asOf,
              idempotencyKey: 'alloc:eff',
              createdAt: asOf,
              updatedAt: asOf,
              payment: payObj,
            },
          ],
        },
      ],
    };

    const events = new Map<string, IntegrationEvent>();
    events.set('books-webhook:ext:wh_dup_eff', {
      id: 'evt_dup',
      source: EventSource.ZOHO_BOOKS,
      eventType: 'invoice.updated',
      externalEventId: 'wh_dup_eff',
      idempotencyKey: 'books-webhook:ext:wh_dup_eff',
      correlationId: 'c1',
      payload: {},
      status: IntegrationEventStatus.PROCESSED,
      attempts: 1,
      processedAt: asOf,
      lastError: null,
      receivedAt: asOf,
      createdAt: asOf,
      updatedAt: asOf,
    });

    const repo: ReverseSyncRepository = {
      async findIntegrationEvent(k) {
        return events.get(k) ?? null;
      },
      async findLatestProcessedEntityTimestamp() {
        return null;
      },
      async findRetryableFailedEvents() {
        return [];
      },
      async upsertIntegrationEvent(inp) {
        const saved = { ...events.get(inp.idempotencyKey), ...inp } as IntegrationEvent;
        events.set(inp.idempotencyKey, saved);
        return saved;
      },
      async acquireDealSyncLease() {
        return { acquired: true, holderWorkerId: 'w' };
      },
      async releaseDealSyncLease() {},
      async findTrackedDeals() {
        return [graph];
      },
      async findDealByBooksIdentifiers() {
        return graph;
      },
      async applyReconciledBatch() {},
    };

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';
      const path = new URL(target).pathname;
      calls.push(`${method} ${path}`);

      if (path.endsWith('/invoices')) {
        return new Response(
          JSON.stringify({
            code: 0,
            invoices: [
              {
                invoice_id: 'INV_EFF',
                invoice_number: 'INV-EFF',
                salesorder_id: 'SO_EFF',
                customer_id: 'BOOKS_C1',
                status: 'partially_paid',
                total: 63000,
                balance: 43000,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (path.endsWith('/invoices/INV_EFF')) {
        return new Response(
          JSON.stringify({
            code: 0,
            invoice: {
              invoice_id: 'INV_EFF',
              invoice_number: 'INV-EFF',
              salesorder_id: 'SO_EFF',
              customer_id: 'BOOKS_C1',
              status: 'partially_paid',
              total: 63000,
              balance: 43000,
              due_date: '2026-12-15',
              payments: [{ payment_id: 'PAY_EFF', amount: 20000 }],
            },
          }),
          { status: 200 }
        );
      }
      if (path.endsWith('/customerpayments')) {
        return new Response(
          JSON.stringify({
            code: 0,
            customerpayments: [
              {
                payment_id: 'PAY_EFF',
                payment_number: 'PAY-EFF',
                customer_id: 'BOOKS_C1',
                amount: 20000,
                unused_amount: 0,
                invoices: [{ invoice_id: 'INV_EFF', amount_applied: 20000 }],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (path.endsWith('/customerpayments/PAY_EFF')) {
        return new Response(
          JSON.stringify({
            code: 0,
            payment: {
              payment_id: 'PAY_EFF',
              payment_number: 'PAY-EFF',
              customer_id: 'BOOKS_C1',
              amount: 20000,
              unused_amount: 0,
              date: '2026-11-28',
              invoices: [{ invoice_id: 'INV_EFF', amount_applied: 20000 }],
            },
          }),
          { status: 200 }
        );
      }
      if (path.endsWith('/Deals/CRM_DEAL_EFF') && method === 'GET') {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'CRM_DEAL_EFF',
                Stage: 'Closed Won',
                Amount: 120000,
                Integration_Status: 'synced',
                Zoho_sales_order_id: 'SO_EFF',
                Sales_Order_Total: 126000,
                total_invoiced: 63000,
                Total_Collected: 20000,
                Unpaid_Invoiced_Amount: 43000,
                Uninvoiced_Amount: 63000,
                Overdue_Amount: 0,
                Invoiced_Percentage: 50,
                Collected_Percentage: 15.87,
                next_due_date: '2026-12-15',
              },
            ],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected call: ${method} ${path}`);
    });

    const service = createBooksReverseSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      repository: repo,
      now: () => asOf,
    });

    // Duplicate webhook triggers zero Zoho CRM / Books API calls
    const dup = await service.handleBooksWebhook({
      headers: { 'x-zoho-webhook-id': 'wh_dup_eff' },
      query: {},
      body: { event_type: 'invoice.updated', event_id: 'wh_dup_eff', invoice: { invoice_id: 'INV_EFF' } },
      rawBody: '{}',
      verifySignature: false,
    });
    expect(dup.outcome).toBe('DUPLICATE_EVENT');
    expect(calls).toHaveLength(0);

    // Unchanged scheduled reconciliation consumes 4 Books GETs + 1 CRM GET and 0 PUT/POST calls
    const rec = await service.runScheduledReconciliation({ dryRun: false, checkCrmDrift: true });
    expect(rec.dealsChanged).toBe(0);
    expect(rec.crmUpdatesPerformed).toBe(0);
    expect(calls).toHaveLength(5);
    expect(calls.filter((c) => c.startsWith('PUT ') || c.startsWith('POST '))).toHaveLength(0);
  });

  it('6. Phase 1 async Closed Won webhook enqueues non-blockingly, deduplicates repeats, runs worker pipeline safely, retries transient failures with bounded backoff, and stamps ApiLog deal context + 429 Retry-After', async () => {
    let currentClock = new Date('2026-11-29T02:00:00.000Z');
    const outboxStore = new Map<string, OutboxEvent>();

    const closedWonRepo: ClosedWonSyncRepository = {
      async enqueueJob(params) {
        const existing = outboxStore.get(params.idempotencyKey);
        if (
          existing &&
          (existing.status === OutboxEventStatus.PENDING ||
            existing.status === OutboxEventStatus.PROCESSING ||
            existing.status === OutboxEventStatus.COMPLETED)
        ) {
          return { status: 'DUPLICATE' };
        }
        outboxStore.set(params.idempotencyKey, {
          id: `ob_cw_${outboxStore.size + 1}`,
          aggregateType: 'Deal',
          aggregateId: params.crmDealId,
          eventType: 'CRM_DEAL_CLOSED_WON_SYNC',
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          payload: params.payload as Prisma.JsonValue,
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: params.maxAttempts,
          nextRetryAt: params.now,
          lockedAt: null,
          lockedBy: null,
          lockExpiresAt: null,
          processedAt: null,
          lastError: null,
          createdAt: params.now,
          updatedAt: params.now,
        });
        return { status: 'QUEUED' };
      },
      async findPendingJobs(now, limit) {
        return Array.from(outboxStore.values())
          .filter(
            (r) =>
              r.status === OutboxEventStatus.PENDING &&
              r.attempts < r.maxAttempts &&
              (!r.nextRetryAt || r.nextRetryAt.getTime() <= now.getTime())
          )
          .slice(0, limit);
      },
      async acquireLease(params) {
        const row = outboxStore.get(params.idempotencyKey);
        if (!row || row.status !== OutboxEventStatus.PENDING) return null;
        const updated: OutboxEvent = {
          ...row,
          status: OutboxEventStatus.PROCESSING,
          attempts: row.attempts + 1,
          lockedBy: params.workerId,
          lockedAt: params.now,
          lockExpiresAt: new Date(params.now.getTime() + params.leaseDurationMs),
        };
        outboxStore.set(params.idempotencyKey, updated);
        return updated;
      },
      async finalizeJob(params) {
        const row = outboxStore.get(params.idempotencyKey);
        if (!row) return;
        outboxStore.set(params.idempotencyKey, {
          ...row,
          status: params.status,
          payload: params.payload as Prisma.JsonValue,
          nextRetryAt: params.nextRetryAt ?? null,
          processedAt: params.processedAt ?? null,
          lastError: params.lastError ?? null,
          lockedBy: null,
          lockedAt: null,
          lockExpiresAt: null,
        });
      },
    };

    const stepsCalled: string[] = [];
    let transientMode = true;

    const closedWon = createClosedWonSyncService({
      repository: closedWonRepo,
      now: () => currentClock,
      crm: {
        async getRecordById(_mod, id) {
          stepsCalled.push(`crm.get:${id}`);
          if (transientMode) {
            throw new Error('CRM socket ETIMEDOUT');
          }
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
              Stage: 'Closed Won',
              Account_Name: { id: 'acc_async_1' },
              Contact_Name: { id: 'con_async_1' },
            },
          };
        },
      },
      customerSync: {
        async syncCustomer(input) {
          stepsCalled.push(`cust.sync:${input.crmAccountId}`);
          if (input.crmAccountId === 'acc_ambig') {
            return {
              outcome: 'AMBIGUOUS_MANUAL_RESOLUTION',
              failureReason: 'Ambiguous candidates require resolution',
            } as never;
          }
          return { outcome: 'CREATED', zohoContactId: 'books_c_async_1' } as never;
        },
      },
      salesOrderSync: {
        async syncSalesOrder(input) {
          stepsCalled.push(`so.sync:${input.crmDealId}`);
          return { outcome: 'CREATED', zohoSalesOrderId: 'books_so_async_1' } as never;
        },
      },
      milestoneInvoice: {
        async issueMilestoneInvoice(input) {
          stepsCalled.push(`inv.issue:${input.crmDealId}:${input.milestoneType}`);
          return { outcome: 'CREATED', zohoInvoiceId: 'books_inv_async_1' } as never;
        },
      },
    });

    const app = request(
      createApp({
        webhookRouter: createWebhookRouter({
          crmWebhookSecret: 'crm-hook-secret',
          dealLifecycle: {
            async evaluateAndHandleCrmDealChange() {
              return {
                crmDealId: 'crm_deal_async_1',
                action: 'UNCHANGED',
                stageChanged: false,
                amountChanged: false,
                hasIssuedInvoices: false,
                hasRecordedPayments: false,
                heldMilestonesCount: 0,
                integrationStatus: DealIntegrationStatus.PENDING,
                reason: null,
                amountDelta: null,
                affectedUninvoicedAmount: null,
              };
            },
          },
          closedWonSync: closedWon,
        }),
      })
    );

    // 1. Webhook enqueues asynchronously (HTTP 202) without invoking CRM/Books APIs synchronously
    const hook1 = await app
      .post('/api/webhooks/zoho-crm')
      .set('x-crm-webhook-secret', 'crm-hook-secret')
      .send({ id: 'crm_deal_async_1', Stage: 'Closed Won', Amount: 120000, event_id: 'cw_evt_1' });
    expect(hook1.status).toBe(202);
    expect(hook1.body.queued).toBe(true);
    expect(hook1.body.outcome).toBe('QUEUED_FOR_ASYNC_SYNC');
    expect(stepsCalled).toHaveLength(0);

    // 2. Duplicate Closed Won webhook returns 200 DUPLICATE_EVENT without queuing twice
    const hook2 = await app
      .post('/api/webhooks/zoho-crm')
      .set('x-crm-webhook-secret', 'crm-hook-secret')
      .send({ id: 'crm_deal_async_1', Stage: 'Closed Won', Amount: 120000, event_id: 'cw_evt_2' });
    expect(hook2.status).toBe(200);
    expect(hook2.body.queued).toBe(false);
    expect(hook2.body.outcome).toBe('DUPLICATE_EVENT');
    expect(outboxStore.size).toBe(1);

    // 3. Transient CRM outage reschedules PENDING with bounded nextRetryAt backoff
    const w1 = await closedWon.processPendingClosedWonDeals();
    expect(w1.results[0].outcome).toBe('RETRY_SCHEDULED');
    const scheduledRow = outboxStore.get('crm-closed-won:crm_deal_async_1')!;
    expect(scheduledRow.status).toBe(OutboxEventStatus.PENDING);
    expect(scheduledRow.attempts).toBe(1);
    expect(scheduledRow.nextRetryAt!.getTime()).toBeGreaterThan(currentClock.getTime());

    // Before backoff elapses, worker does not thrash
    const wEarly = await closedWon.processPendingClosedWonDeals();
    expect(wEarly.scannedCount).toBe(0);

    // 4. Advance clock past backoff & restore CRM -> completes Customer -> SO -> SIGNING draft
    currentClock = new Date(scheduledRow.nextRetryAt!.getTime() + 1000);
    transientMode = false;
    const w2 = await closedWon.processPendingClosedWonDeals();
    expect(w2.completedCount).toBe(1);
    expect(w2.results[0]).toMatchObject({
      crmDealId: 'crm_deal_async_1',
      outcome: 'COMPLETED',
      zohoSalesOrderId: 'books_so_async_1',
      zohoInvoiceId: 'books_inv_async_1',
    });
    expect(stepsCalled).toContain('inv.issue:crm_deal_async_1:SIGNING');

    // 5. ApiLog deal context propagation + HTTP 429 Retry-After wait
    const capturedLogs: Array<{ dealId?: string; crmDealId?: string; responseStatus?: number }> = [];
    const sleepDurations: number[] = [];
    let attempt = 0;
    const httpClient = createZohoHttpClient({
      tokenProvider: makeTokenProvider(),
      sleep: async (ms) => {
        sleepDurations.push(ms);
      },
      apiLogWriter: {
        async write(entry) {
          capturedLogs.push({
            dealId: entry.dealId,
            crmDealId: entry.crmDealId,
            responseStatus: entry.responseStatus,
          });
        },
      },
      fetchImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response(JSON.stringify({ code: 429, message: 'Too many requests' }), {
            status: 429,
            headers: { 'retry-after': '2' },
          });
        }
        return new Response(JSON.stringify({ code: 0, item: { item_id: 'it_1' } }), { status: 200 });
      },
    });

    await runWithZohoLogContext({ dealId: 'deal_cuid_ctx', crmDealId: 'crm_deal_ctx' }, async () => {
      await httpClient.get({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/items/it_1',
        validateAndSummarize: (_status, payload) => ({
          data: payload,
          recordCount: 1,
          logSummary: { ok: true },
        }),
      });
    });

    expect(sleepDurations).toEqual([2000]);
    expect(capturedLogs).toHaveLength(2);
    expect(capturedLogs[0]).toMatchObject({
      dealId: 'deal_cuid_ctx',
      crmDealId: 'crm_deal_ctx',
      responseStatus: 429,
    });
    expect(capturedLogs[1]).toMatchObject({
      dealId: 'deal_cuid_ctx',
      crmDealId: 'crm_deal_ctx',
      responseStatus: 200,
    });
  });
});
