import crypto from 'node:crypto';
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
  type ApiLog,
  type Customer,
  type Deal,
  type IntegrationEvent,
  type Invoice,
  type Milestone,
  type OutboxEvent,
  type Payment,
  type PaymentAllocation,
  type ProductMapping,
  type SalesOrder,
} from '@prisma/client';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../backend/src/app';
import { prismaApiLogWriter, type ApiLogEntryInput } from '../backend/src/lib/apiLogWriter';
import { prisma } from '../backend/src/lib/prisma';
import {
  createZohoHttpClient,
  ZohoApiRequestError,
  type TokenProvider,
} from '../backend/src/lib/zohoHttpClient';
import { createZohoQuotaGuard } from '../backend/src/lib/zohoQuotaGuard';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  createCustomerSyncService,
  type CustomerRepository,
} from '../backend/src/modules/customers/customerSyncService';
import {
  buildFinanceOverview,
  computeCollectionsAging,
  serializeApiLog,
} from '../backend/src/modules/finance/dashboardService';
import { createFinanceRouter } from '../backend/src/modules/finance/finance.routes';
import {
  createMilestoneInvoiceService,
  type MilestoneInvoiceRepository,
} from '../backend/src/modules/invoices/milestoneInvoiceService';
import {
  computeDealFinancialMetrics,
  createPaymentSyncService,
  type DealFinancialGraph,
  type PaymentRepository,
} from '../backend/src/modules/payments/paymentSyncService';
import {
  createClosedWonSyncService,
  type ClosedWonSyncRepository,
} from '../backend/src/modules/reconciliation/closedWonSyncService';
import {
  createDealLifecycleService,
  type DealLifecycleRepository,
  type DealLifecycleSnapshot,
} from '../backend/src/modules/reconciliation/dealLifecycleService';
import {
  createBooksReverseSyncService,
  type ReverseSyncRepository,
} from '../backend/src/modules/reconciliation/reverseSyncService';
import { createScheduledJobsService } from '../backend/src/modules/reconciliation/scheduledJobsService';
import { createWebhookRouter } from '../backend/src/modules/reconciliation/webhook.routes';
import {
  createSalesOrderSyncService,
  type SalesOrderRepository,
} from '../backend/src/modules/salesOrders/salesOrderSyncService';

function d(val: string | number): Prisma.Decimal {
  return new Prisma.Decimal(val);
}

function makeTokenProvider(): TokenProvider {
  return {
    async getValidAccessToken(provider) {
      return {
        connectionId: `conn_${provider}`,
        provider,
        accessToken: 'secret-test-access-token',
        organizationId: provider === OAuthProvider.ZOHO_BOOKS ? '170000552713' : null,
        region: 'ae',
        apiBaseUrl:
          provider === OAuthProvider.CRM
            ? 'https://www.zohoapis.ae/crm/v7'
            : 'https://www.zohoapis.ae/books/v3',
        tokenExpiresAt: new Date('2026-12-31T00:00:00Z'),
        refreshed: false,
      };
    },
  };
}

function makeBaseGraph(overrides: Partial<{
  crmDealId: string;
  dealTitle: string;
  customerId: string;
  customerName: string;
  soTotal: string;
  soNumber: string;
  zohoSoId: string;
  integrationStatus: DealIntegrationStatus;
  invoices: Array<Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> }>;
  milestones: Milestone[];
}> = {}): DealFinancialGraph {
  const now = new Date('2026-11-01T00:00:00Z');
  const crmDealId = overrides.crmDealId ?? 'crm_deal_1';
  const dealId = `deal_${crmDealId}`;
  const customerId = overrides.customerId ?? 'cust_1';
  const soId = `so_${crmDealId}`;
  const zohoSoId = overrides.zohoSoId ?? `zoho_so_${crmDealId}`;

  const customer: Customer = {
    id: customerId,
    crmCustomerId: `acc_${customerId}`,
    name: overrides.customerName ?? 'Acme LLC',
    companyName: overrides.customerName ?? 'Acme LLC',
    email: null,
    phone: null,
    taxId: '100200300400003',
    currency: 'AED',
    zohoContactId: `z_cust_${customerId}`,
    matchingStatus: CustomerMatchStatus.MATCHED,
    matchedAt: now,
    matchFailureReason: null,
    createdAt: now,
    updatedAt: now,
  };

  const soTotal = d(overrides.soTotal ?? '105000.00');
  const salesOrder: SalesOrder = {
    id: soId,
    dealId,
    zohoSalesOrderId: zohoSoId,
    zohoSalesOrderNumber: overrides.soNumber ?? 'SO-00010',
    subtotalAmount: d('100000.00'),
    taxAmount: d('5000.00'),
    simulatedVatAmount: d('0.00'),
    totalAmount: soTotal,
    taxMode: TaxMode.NATIVE_UAE_VAT,
    currency: 'AED',
    status: SalesOrderStatus.CONFIRMED,
    idempotencyKey: `so:${crmDealId}`,
    syncedAt: now,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };

  const deal: Deal & { customer: Customer; salesOrders: SalesOrder[]; milestones: Milestone[] } = {
    id: dealId,
    crmDealId,
    customerId,
    title: overrides.dealTitle ?? `Deal ${crmDealId}`,
    stage: 'Closed Won',
    dealValue: d('100000.00'),
    vatRate: d('5.00'),
    vatAmount: d('5000.00'),
    simulatedVatAmount: d('0.00'),
    totalAmount: soTotal,
    taxMode: TaxMode.NATIVE_UAE_VAT,
    currency: 'AED',
    closedWonAt: now,
    goLiveDate: new Date('2026-11-15T00:00:00Z'),
    integrationStatus: overrides.integrationStatus ?? DealIntegrationStatus.SYNCED,
    idempotencyKey: `deal:${crmDealId}`,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    customer,
    salesOrders: [salesOrder],
    milestones: overrides.milestones ?? [],
  };

  return {
    deal,
    invoices: overrides.invoices ?? [],
  };
}

function makeInv(params: {
  id: string;
  crmDealId?: string;
  amount: string;
  balanceDue: string;
  dueDate: string | null;
  status: InvoiceStatus;
  milestoneId?: string | null;
  allocations?: Array<{ paymentId: string; amount: string; payStatus?: PaymentStatus }>;
}): Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> } {
  const now = new Date('2026-11-01T00:00:00Z');
  const crmDealId = params.crmDealId ?? 'crm_deal_1';
  const paymentAllocations: Array<PaymentAllocation & { payment: Payment }> = (
    params.allocations ?? []
  ).map((a, idx) => {
    const payStatus = a.payStatus ?? PaymentStatus.ALLOCATED;
    const pay: Payment = {
      id: a.paymentId,
      zohoPaymentId: `z_pay_${a.paymentId}`,
      zohoPaymentNumber: `PAY-${a.paymentId}`,
      customerId: 'cust_1',
      amount: d(a.amount),
      unallocatedAmount: d('0.00'),
      currency: 'AED',
      paymentDate: now,
      paymentMode: 'bank_transfer',
      referenceNumber: null,
      status: payStatus,
      idempotencyKey: `pay:${a.paymentId}`,
      voidedAt: payStatus === PaymentStatus.VOID ? now : null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    return {
      id: `alloc_${params.id}_${idx}`,
      paymentId: pay.id,
      invoiceId: params.id,
      allocatedAmount: d(a.amount),
      currency: 'AED',
      allocatedAt: now,
      idempotencyKey: `alloc:${params.id}:${idx}`,
      createdAt: now,
      updatedAt: now,
      payment: pay,
    };
  });

  return {
    id: params.id,
    zohoInvoiceId: `z_inv_${params.id}`,
    zohoInvoiceNumber: `INV-${params.id}`,
    salesOrderId: `so_${crmDealId}`,
    milestoneId: params.milestoneId ?? null,
    subtotalAmount: d(params.amount),
    taxAmount: d('0.00'),
    simulatedVatAmount: d('0.00'),
    amount: d(params.amount),
    balanceDue: d(params.balanceDue),
    taxMode: TaxMode.NATIVE_UAE_VAT,
    currency: 'AED',
    issuedAt: now,
    dueDate: params.dueDate ? new Date(`${params.dueDate}T00:00:00Z`) : null,
    status: params.status,
    voidedAt: params.status === InvoiceStatus.VOID ? now : null,
    voidReason: params.status === InvoiceStatus.VOID ? 'Voided' : null,
    deletedAt: params.status === InvoiceStatus.DELETED ? now : null,
    deletedReason: params.status === InvoiceStatus.DELETED ? 'Deleted' : null,
    idempotencyKey: `inv:${params.id}`,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    paymentAllocations,
  };
}

describe('Audit Logging Gap — Pre-Deal ApiLog.crmDealId Traceability', () => {
  it('persists crmDealId directly before Deal row creation and surfaces it via serializeApiLog', async () => {
    const findSpy = vi.spyOn(prisma.deal, 'findUnique').mockResolvedValue(null as never);
    const createdRecords: Array<Record<string, unknown>> = [];
    const createSpy = vi.spyOn(prisma.apiLog, 'create').mockImplementation(((args: {
      data: Record<string, unknown>;
    }) => {
      createdRecords.push(args.data);
      return Promise.resolve({
        id: 'log_early_1',
        createdAt: new Date('2026-11-29T00:00:00Z'),
        ...args.data,
      } as never);
    }) as never);

    try {
      await prismaApiLogWriter.write({
        provider: OAuthProvider.CRM,
        crmDealId: '8626000000999001',
        correlationId: 'corr-early-1',
        method: 'GET',
        endpoint: '/crm/v7/Deals/8626000000999001',
        responseStatus: 200,
        durationMs: 42,
        isSuccess: true,
      });

      expect(createdRecords).toHaveLength(1);
      expect(createdRecords[0].dealId).toBeUndefined();
      expect(createdRecords[0].crmDealId).toBe('8626000000999001');

      const serialized = serializeApiLog({
        id: 'log_early_1',
        provider: OAuthProvider.CRM,
        dealId: null,
        crmDealId: '8626000000999001',
        correlationId: 'corr-early-1',
        idempotencyKey: null,
        method: 'GET',
        endpoint: '/crm/v7/Deals/8626000000999001',
        requestHeaders: null,
        requestBody: null,
        responseStatus: 200,
        responseBody: { id: '8626000000999001' },
        durationMs: 42,
        retryCount: 0,
        isSuccess: true,
        errorMessage: null,
        createdAt: new Date('2026-11-29T00:00:00Z'),
        deal: null,
      });
      expect(serialized.dealId).toBeNull();
      expect(serialized.crmDealId).toBe('8626000000999001');
    } finally {
      findSpy.mockRestore();
      createSpy.mockRestore();
    }
  });
});

describe('Phase 3 — Financial Calculations & Collections Aging Edge Cases', () => {
  it('computes accurate metrics for paid, partial, multi-invoice, void/deleted/failed, reversal, unapplied payment, and zero SO', () => {
    const asOf = new Date('2026-11-29T00:00:00Z');

    // 1. Fully invoiced & fully paid deal
    const fullPaidGraph = makeBaseGraph({
      crmDealId: 'deal_full',
      soTotal: '105000.00',
      invoices: [
        makeInv({
          id: 'f1',
          crmDealId: 'deal_full',
          amount: '105000.00',
          balanceDue: '0.00',
          dueDate: '2026-11-01',
          status: InvoiceStatus.PAID,
          allocations: [{ paymentId: 'p1', amount: '105000.00' }],
        }),
      ],
    });
    const fullMetrics = computeDealFinancialMetrics({ graph: fullPaidGraph, now: asOf });
    expect(fullMetrics.invoicedPercentage).toBe('100.00');
    expect(fullMetrics.collectedPercentage).toBe('100.00');
    expect(fullMetrics.unpaidInvoicedAmount).toBe('0.00');
    expect(fullMetrics.uninvoicedAmount).toBe('0.00');
    expect(fullMetrics.outstandingInvoiceCount).toBe(0);

    // 2. Partially invoiced + partially paid + void + deleted + failed + VOID payment reversal
    const mixedGraph = makeBaseGraph({
      crmDealId: 'deal_mix',
      soTotal: '105000.00',
      invoices: [
        makeInv({
          id: 'm1',
          crmDealId: 'deal_mix',
          amount: '52500.00',
          balanceDue: '32500.00',
          dueDate: '2026-11-10',
          status: InvoiceStatus.PARTIALLY_PAID,
          allocations: [
            { paymentId: 'pm1', amount: '20000.00' },
            { paymentId: 'pm_void', amount: '10000.00', payStatus: PaymentStatus.VOID },
          ],
        }),
        makeInv({
          id: 'm2_void',
          crmDealId: 'deal_mix',
          amount: '31500.00',
          balanceDue: '0.00',
          dueDate: '2026-11-01',
          status: InvoiceStatus.VOID,
        }),
        makeInv({
          id: 'm3_del',
          crmDealId: 'deal_mix',
          amount: '31500.00',
          balanceDue: '0.00',
          dueDate: '2026-11-01',
          status: InvoiceStatus.DELETED,
        }),
        makeInv({
          id: 'm4_fail',
          crmDealId: 'deal_mix',
          amount: '31500.00',
          balanceDue: '31500.00',
          dueDate: '2026-11-01',
          status: InvoiceStatus.FAILED,
        }),
      ],
    });
    const mixMetrics = computeDealFinancialMetrics({ graph: mixedGraph, now: asOf });
    expect(mixMetrics.totalInvoiced).toBe('52500.00');
    expect(mixMetrics.totalCollected).toBe('20000.00');
    expect(mixMetrics.unpaidInvoicedAmount).toBe('32500.00');
    expect(mixMetrics.uninvoicedAmount).toBe('52500.00');
    expect(mixMetrics.overdueAmount).toBe('32500.00');
    expect(mixMetrics.outstandingInvoiceCount).toBe(1);
    expect(mixMetrics.invoicedPercentage).toBe('50.00');
    expect(mixMetrics.collectedPercentage).toBe('19.05');

    // 3. Unapplied payment is NEVER counted as collected against deal
    const unappliedPay: Payment = {
      id: 'pay_unapplied',
      zohoPaymentId: 'z_unapplied',
      zohoPaymentNumber: 'PAY-UNAPPLIED',
      customerId: 'cust_1',
      amount: d('40000.00'),
      unallocatedAmount: d('40000.00'),
      currency: 'AED',
      paymentDate: asOf,
      paymentMode: 'bank_transfer',
      referenceNumber: null,
      status: PaymentStatus.UNAPPLIED,
      idempotencyKey: 'pay:unapplied',
      voidedAt: null,
      lastError: null,
      createdAt: asOf,
      updatedAt: asOf,
    };
    const overviewWithUnapplied = buildFinanceOverview({
      graphs: [mixedGraph],
      payments: [unappliedPay],
      asOf,
    });
    expect(overviewWithUnapplied.metrics.totalCollected).toBe('20000.00');

    // 4. Zero-value Sales Order & missing invoices guard (no NaN)
    const zeroGraph = makeBaseGraph({
      crmDealId: 'deal_zero',
      soTotal: '0.00',
      invoices: [],
    });
    const zeroMetrics = computeDealFinancialMetrics({ graph: zeroGraph, now: asOf });
    expect(zeroMetrics.invoicedPercentage).toBe('0.00');
    expect(zeroMetrics.collectedPercentage).toBe('0.00');
    expect(zeroMetrics.outstandingInvoiceCount).toBe(0);
  });

  it('populates all 5 aging buckets, multiple deals per customer, partial overdue balance, SO ref, collected amount, and collectionStatus', () => {
    const asOf = new Date('2026-11-29T00:00:00Z');
    const g1 = makeBaseGraph({
      crmDealId: 'crm_c1',
      customerId: 'cust_shared',
      customerName: 'Global Holdings LLC',
      soNumber: 'SO-00101',
      invoices: [
        // Current (due 2026-12-10)
        makeInv({ id: 'cur', crmDealId: 'crm_c1', amount: '1000.00', balanceDue: '1000.00', dueDate: '2026-12-10', status: InvoiceStatus.SENT }),
        // 1-30 days overdue (due 2026-11-19 -> 10d overdue), partially paid!
        makeInv({ id: 'b1', crmDealId: 'crm_c1', amount: '5000.00', balanceDue: '2000.00', dueDate: '2026-11-19', status: InvoiceStatus.PARTIALLY_PAID }),
        // 31-60 days overdue (due 2026-10-15 -> 45d)
        makeInv({ id: 'b2', crmDealId: 'crm_c1', amount: '3000.00', balanceDue: '3000.00', dueDate: '2026-10-15', status: InvoiceStatus.OVERDUE }),
        // Paid & void excluded
        makeInv({ id: 'paid_x', crmDealId: 'crm_c1', amount: '9999.00', balanceDue: '0.00', dueDate: '2026-08-01', status: InvoiceStatus.PAID }),
        makeInv({ id: 'void_x', crmDealId: 'crm_c1', amount: '8888.00', balanceDue: '8888.00', dueDate: '2026-08-01', status: InvoiceStatus.VOID }),
      ],
    });
    const g2 = makeBaseGraph({
      crmDealId: 'crm_c2',
      customerId: 'cust_shared',
      customerName: 'Global Holdings LLC',
      soNumber: 'SO-00102',
      invoices: [
        // 61-90 days overdue (due 2026-09-15 -> 75d)
        makeInv({ id: 'b3', crmDealId: 'crm_c2', amount: '4000.00', balanceDue: '4000.00', dueDate: '2026-09-15', status: InvoiceStatus.OVERDUE }),
        // 90+ days overdue (due 2026-08-01 -> 120d)
        makeInv({ id: 'b4', crmDealId: 'crm_c2', amount: '6000.00', balanceDue: '6000.00', dueDate: '2026-08-01', status: InvoiceStatus.OVERDUE }),
      ],
    });

    const aging = computeCollectionsAging({ graphs: [g1, g2], asOf });
    expect(aging.totals).toEqual({
      current: '1000.00',
      days1To30: '2000.00',
      days31To60: '3000.00',
      days61To90: '4000.00',
      days90Plus: '6000.00',
      totalOutstanding: '16000.00',
      totalOverdue: '15000.00',
    });
    expect(aging.customers).toHaveLength(1);
    const cust = aging.customers[0];
    expect(cust.collectionStatus).toBe('CRITICAL_90_PLUS');
    expect(cust.relatedDeals).toHaveLength(2);
    expect(cust.relatedDeals.map((r) => r.zohoSalesOrderNumber)).toEqual(['SO-00101', 'SO-00102']);
    expect(cust.oldestUnpaidInvoice?.invoiceId).toBe('b4');
    expect(cust.oldestUnpaidInvoice?.daysPastDue).toBe(120);
    const partialInv = cust.invoices.find((i) => i.invoiceId === 'b1')!;
    expect(partialInv.collectedAmount).toBe('3000.00');
    expect(partialInv.unpaidBalance).toBe('2000.00');
  });
});

describe('Phase 4 — Seven Assignment Scenarios & API Call-Count Measurement', () => {
  it('Scenario 1 & 7: survives 6-hour Zoho Books outage + daily quota exhaustion and recovers without duplicates', async () => {
    let clock = new Date('2026-11-30T18:00:00Z');
    const outboxMap = new Map<string, OutboxEvent>();
    const quotaGuard = createZohoQuotaGuard({
      persistToStore: false,
      now: () => clock,
      defaultCooldownMs: 3_600_000,
    });

    const repo: ClosedWonSyncRepository = {
      async enqueueJob(p) {
        if (outboxMap.has(p.idempotencyKey)) return { status: 'DUPLICATE' };
        outboxMap.set(p.idempotencyKey, {
          id: `ob_${p.crmDealId}`,
          aggregateType: 'Deal',
          aggregateId: p.crmDealId,
          eventType: 'CRM_DEAL_CLOSED_WON_SYNC',
          idempotencyKey: p.idempotencyKey,
          correlationId: p.correlationId,
          payload: p.payload as Prisma.JsonValue,
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: p.maxAttempts,
          nextRetryAt: p.now,
          lockedAt: null,
          lockedBy: null,
          lockExpiresAt: null,
          processedAt: null,
          lastError: null,
          createdAt: p.now,
          updatedAt: p.now,
        });
        return { status: 'QUEUED' };
      },
      async findPendingJobs(n) {
        return Array.from(outboxMap.values()).filter(
          (r) =>
            r.status === OutboxEventStatus.PENDING &&
            (!r.nextRetryAt || r.nextRetryAt.getTime() <= n.getTime())
        );
      },
      async acquireLease(p) {
        const row = outboxMap.get(p.idempotencyKey);
        if (!row || row.status !== OutboxEventStatus.PENDING) return null;
        const updated = { ...row, status: OutboxEventStatus.PROCESSING, attempts: row.attempts + 1, lockedBy: p.workerId };
        outboxMap.set(p.idempotencyKey, updated);
        return updated;
      },
      async finalizeJob(p) {
        const row = outboxMap.get(p.idempotencyKey);
        if (!row) return;
        outboxMap.set(p.idempotencyKey, {
          ...row,
          status: p.status,
          payload: p.payload as Prisma.JsonValue,
          nextRetryAt: p.nextRetryAt ?? null,
          processedAt: p.processedAt ?? null,
          lastError: p.lastError ?? null,
          lockedBy: null,
        });
      },
    };

    let booksOutage = true;
    let soCreatedCount = 0;

    const svc = createClosedWonSyncService({
      repository: repo,
      quotaGuard,
      now: () => clock,
      crm: {
        async getRecordById(_m, id) {
          return {
            provider: OAuthProvider.CRM,
            endpoint: `/Deals/${id}`,
            httpStatus: 200,
            durationMs: 1,
            retryCount: 0,
            tokenRefreshed: false,
            organizationId: null,
            recordCount: 1,
            data: { id, Stage: 'Closed Won', Currency: 'AED', Account_Name: { id: 'acc_out' } },
          };
        },
      },
      customerSync: {
        async syncCustomer() {
          return { outcome: 'MATCHED_BY_TAX_ID', zohoContactId: 'books_c_out' } as never;
        },
      },
      salesOrderSync: {
        async syncSalesOrder() {
          if (booksOutage) {
            throw new Error('Zoho Books 503 Service Unavailable');
          }
          soCreatedCount += 1;
          return { outcome: 'CREATED', zohoSalesOrderId: 'books_so_out' } as never;
        },
      },
      milestoneInvoice: {
        async issueMilestoneInvoice() {
          return { outcome: 'CREATED', zohoInvoiceId: 'books_inv_out' } as never;
        },
      },
    });

    await svc.enqueueClosedWonDeal({ crmDealId: 'deal_outage_1', externalEventId: 'ext_out_1' });

    // Hour 0: outage hits -> scheduled for backoff retry (no duplicate SO)
    const r1 = await svc.processPendingClosedWonDeals();
    expect(r1.results[0].outcome).toBe('RETRY_SCHEDULED');
    expect(soCreatedCount).toBe(0);

    // Daily Zoho API quota limit reached -> worker pauses cleanly without calling Books!
    await quotaGuard.recordRateLimit({
      provider: OAuthProvider.ZOHO_BOOKS,
      errorMessage: 'Daily API quota exhausted',
    });
    clock = new Date(clock.getTime() + 15 * 60_000);
    const pausedRun = await svc.processPendingClosedWonDeals();
    expect(pausedRun.skippedDueToQuotaPause).toBe(true);
    expect(pausedRun.scannedCount).toBe(0);

    // 6 hours later: quota cooldown expired AND Books is back online -> completes once
    clock = new Date(clock.getTime() + 6 * 3_600_000);
    booksOutage = false;
    const recovered = await svc.processPendingClosedWonDeals();
    expect(recovered.skippedDueToQuotaPause).toBe(false);
    expect(recovered.completedCount).toBe(1);
    expect(soCreatedCount).toBe(1);
  });

  it('Scenario 2 & 3: reopened deal and amount change place deal ON_HOLD, compute delta/affected amount, block invoicing, and support controlled amendment', async () => {
    const graph = makeBaseGraph({
      crmDealId: 'deal_amend_1',
      soTotal: '105000.00',
      invoices: [
        makeInv({
          id: 'inv_s1',
          crmDealId: 'deal_amend_1',
          amount: '52500.00',
          balanceDue: '0.00',
          dueDate: '2026-11-01',
          status: InvoiceStatus.PAID,
          allocations: [{ paymentId: 'p_s1', amount: '52500.00' }],
        }),
      ],
      milestones: [
        {
          id: 'ms_sign',
          dealId: 'deal_deal_amend_1',
          milestoneType: MilestoneType.SIGNING,
          label: 'Signing',
          sequenceOrder: 1,
          percentage: d('50'),
          subtotalAmount: d('50000.00'),
          taxAmount: d('2500.00'),
          simulatedVatAmount: d('0.00'),
          amount: d('52500.00'),
          taxMode: TaxMode.NATIVE_UAE_VAT,
          currency: 'AED',
          dueDaysAfterGoLive: null,
          dueDate: new Date('2026-11-01T00:00:00Z'),
          triggerStatus: MilestoneTriggerStatus.TRIGGERED,
          triggeredAt: new Date('2026-11-01T00:00:00Z'),
          invoiceStatus: MilestoneInvoiceStatus.PAID,
          idempotencyKey: 'ms:sign',
          lastError: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'ms_golive',
          dealId: 'deal_deal_amend_1',
          milestoneType: MilestoneType.GO_LIVE,
          label: 'Go-live',
          sequenceOrder: 2,
          percentage: d('30'),
          subtotalAmount: d('30000.00'),
          taxAmount: d('1500.00'),
          simulatedVatAmount: d('0.00'),
          amount: d('31500.00'),
          taxMode: TaxMode.NATIVE_UAE_VAT,
          currency: 'AED',
          dueDaysAfterGoLive: 0,
          dueDate: new Date('2026-11-15T00:00:00Z'),
          triggerStatus: MilestoneTriggerStatus.PENDING,
          triggeredAt: null,
          invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
          idempotencyKey: 'ms:golive',
          lastError: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const scheduledOutbox: OutboxEvent[] = [
      {
        id: 'ob_ms_gl',
        aggregateType: 'Milestone',
        aggregateId: 'ms_golive',
        eventType: 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED',
        idempotencyKey: 'books-invoice:org:deal_amend_1:GO_LIVE',
        correlationId: 'c1',
        payload: {},
        status: OutboxEventStatus.PENDING,
        attempts: 0,
        maxAttempts: 5,
        nextRetryAt: new Date('2026-11-15T00:00:00Z'),
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
        processedAt: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const snapshot: DealLifecycleSnapshot = {
      deal: graph.deal,
      invoices: graph.invoices,
      scheduledOutboxEvents: scheduledOutbox,
    };

    const repo: DealLifecycleRepository = {
      async loadSnapshot() {
        return snapshot;
      },
      async placeDealOnHold(p) {
        snapshot.deal.integrationStatus = DealIntegrationStatus.ON_HOLD;
        snapshot.deal.lastError = p.reason;
        for (const o of snapshot.scheduledOutboxEvents) {
          if (p.pausedOutboxIds.includes(o.id)) o.status = OutboxEventStatus.FAILED;
        }
      },
      async resolveDealHold(p) {
        snapshot.deal.integrationStatus = p.newIntegrationStatus;
        for (const o of snapshot.scheduledOutboxEvents) {
          if (p.restoredOutboxIds.includes(o.id)) o.status = OutboxEventStatus.PENDING;
        }
        for (const rev of p.revisedMilestones ?? []) {
          const ms = snapshot.deal.milestones.find((m) => m.id === rev.id);
          if (ms) {
            ms.subtotalAmount = rev.subtotalAmount;
            ms.taxAmount = rev.taxAmount;
            ms.simulatedVatAmount = rev.simulatedVatAmount;
            ms.amount = rev.amount;
          }
        }
      },
    };

    const lifecycle = createDealLifecycleService({ repository: repo });

    // Deal amount changed from 100,000 -> 120,000 after SO + Signing invoice
    const holdRes = await lifecycle.evaluateAndHandleCrmDealChange({
      crmDealId: 'deal_amend_1',
      crmStage: 'Closed Won',
      crmAmount: 120000,
      source: 'CRM_WEBHOOK',
      externalEventId: 'evt_amt_change',
    });
    expect(holdRes.action).toBe('PLACED_ON_HOLD');
    expect(holdRes.amountChanged).toBe(true);
    expect(holdRes.amountDelta).toBe('20000.00');
    expect(holdRes.affectedUninvoicedAmount).toBe('31500.00');
    expect(snapshot.scheduledOutboxEvents[0].status).toBe(OutboxEventStatus.FAILED);
    // Original issued invoice preserved
    expect(snapshot.invoices[0].amount.toFixed(2)).toBe('52500.00');

    // Controlled operator approval with revised subtotal 120,000 updates ONLY NOT_INVOICED milestone
    const resolved = await lifecycle.resolveDealHold({
      crmDealId: 'deal_amend_1',
      action: 'APPROVE_CONTINUATION',
      revisedSubtotalAmount: '120000.00',
      notes: 'Approved +20k amendment on GO_LIVE milestone',
    });
    expect(resolved.integrationStatus).toBe(DealIntegrationStatus.SYNCED);
    expect(resolved.revisedMilestonesCount).toBe(1);
    expect(snapshot.deal.milestones[0].amount.toFixed(2)).toBe('52500.00'); // Signing untouched!
    expect(snapshot.deal.milestones[1].amount.toFixed(2)).toBe('37800.00'); // 30% of 120k + 5% VAT!
  });

  it('Scenario 5 & 6: handles voided + reissued invoice without double-counting and multi-deal payment allocation', async () => {
    const dealA = makeBaseGraph({
      crmDealId: 'deal_A',
      customerId: 'cust_multi',
      zohoSoId: 'so_A',
      invoices: [
        makeInv({
          id: 'inv_A_void',
          crmDealId: 'deal_A',
          amount: '10000.00',
          balanceDue: '0.00',
          dueDate: '2026-11-01',
          status: InvoiceStatus.VOID,
        }),
        makeInv({
          id: 'inv_A_reissue',
          crmDealId: 'deal_A',
          amount: '10000.00',
          balanceDue: '10000.00',
          dueDate: '2026-11-15',
          status: InvoiceStatus.SENT,
        }),
      ],
    });
    const dealB = makeBaseGraph({
      crmDealId: 'deal_B',
      customerId: 'cust_multi',
      zohoSoId: 'so_B',
      invoices: [
        makeInv({
          id: 'inv_B_1',
          crmDealId: 'deal_B',
          amount: '15000.00',
          balanceDue: '15000.00',
          dueDate: '2026-11-20',
          status: InvoiceStatus.SENT,
        }),
      ],
    });

    const graphsByDeal = new Map<string, DealFinancialGraph>([
      ['deal_A', dealA],
      ['deal_B', dealB],
    ]);
    const events = new Map<string, IntegrationEvent>();
    const crmUpdates: Array<{ crmDealId: string; payload: Record<string, unknown> }> = [];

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
        const row: IntegrationEvent = {
          id: `evt_${inp.idempotencyKey}`,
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
          receivedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        events.set(inp.idempotencyKey, row);
        return row;
      },
      async acquireDealSyncLease() {
        return { acquired: true, holderWorkerId: 'w1' };
      },
      async releaseDealSyncLease() {},
      async findTrackedDeals(crmDealId) {
        if (crmDealId) {
          const g = graphsByDeal.get(crmDealId);
          return g ? [g] : [];
        }
        return Array.from(graphsByDeal.values());
      },
      async findDealByBooksIdentifiers(p) {
        if (p.salesOrderId === 'so_A' || p.zohoInvoiceId === 'z_inv_inv_A_reissue') return dealA;
        if (p.salesOrderId === 'so_B' || p.zohoInvoiceId === 'z_inv_inv_B_1') return dealB;
        return null;
      },
      async findDealsByBooksIdentifiers(p) {
        const res: DealFinancialGraph[] = [];
        if (p.zohoInvoiceIds?.includes('z_inv_inv_A_reissue')) res.push(dealA);
        if (p.zohoInvoiceIds?.includes('z_inv_inv_B_1')) res.push(dealB);
        return res;
      },
      async applyReconciledBatch(batch) {
        for (const alloc of batch.allocations) {
          for (const g of graphsByDeal.values()) {
            const inv = g.invoices.find((i) => i.zohoInvoiceId === alloc.zohoInvoiceId);
            if (inv) {
              inv.paymentAllocations.push({
                id: alloc.idempotencyKey,
                paymentId: alloc.zohoPaymentId,
                invoiceId: inv.id,
                allocatedAmount: alloc.allocatedAmount,
                currency: 'AED',
                allocatedAt: alloc.allocatedAt,
                idempotencyKey: alloc.idempotencyKey,
                createdAt: new Date(),
                updatedAt: new Date(),
                payment: {
                  id: alloc.zohoPaymentId,
                  zohoPaymentId: alloc.zohoPaymentId,
                  zohoPaymentNumber: 'PAY-MULTI',
                  customerId: 'cust_multi',
                  amount: d('12000.00'),
                  unallocatedAmount: d('2000.00'),
                  currency: 'AED',
                  paymentDate: new Date(),
                  paymentMode: 'bank_transfer',
                  referenceNumber: null,
                  status: PaymentStatus.PARTIALLY_ALLOCATED,
                  idempotencyKey: alloc.zohoPaymentId,
                  voidedAt: null,
                  lastError: null,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
              });
            }
          }
        }
      },
    };

    const reverseSync = createBooksReverseSyncService({
      repository: repo,
      crm: {
        async getRecordById(_m: unknown, id: string) {
          return { data: { id } } as never;
        },
        async updateModuleRecord(_m: unknown, id: string, payload: Record<string, unknown>) {
          crmUpdates.push({ crmDealId: id, payload });
          return { data: { id } } as never;
        },
      } as never,
      books: {
        async getOrganizationId() {
          return '170000552713';
        },
        async listInvoices(f: { salesOrderId?: string }) {
          const g = f.salesOrderId === 'so_A' ? dealA : dealB;
          return {
            data: g.invoices.map((i) => ({
              invoiceId: i.zohoInvoiceId!,
              invoiceNumber: i.zohoInvoiceNumber,
              status: i.status.toLowerCase(),
              total: i.amount.toNumber(),
              subTotal: i.amount.toNumber(),
              taxTotal: 0,
              balance: i.balanceDue.toNumber(),
              salesOrderId: g.deal.salesOrders[0].zohoSalesOrderId,
              customerId: g.deal.customer.zohoContactId,
              referenceNumber: null,
              date: '2026-11-15',
              dueDate: '2026-11-15',
              currencyCode: 'AED',
              payments: [],
              lineItems: [],
            })),
          } as never;
        },
        async getInvoiceById(id: string) {
          const all = [...dealA.invoices, ...dealB.invoices];
          const found = all.find((i) => i.zohoInvoiceId === id)!;
          return {
            data: {
              invoiceId: found.zohoInvoiceId!,
              invoiceNumber: found.zohoInvoiceNumber,
              status: found.status.toLowerCase(),
              total: found.amount.toNumber(),
              subTotal: found.amount.toNumber(),
              taxTotal: 0,
              balance: found.status === InvoiceStatus.VOID ? 0 : found.balanceDue.toNumber(),
              salesOrderId: found.salesOrderId === 'so_deal_A' ? 'so_A' : 'so_B',
              customerId: 'cust_multi',
              referenceNumber: null,
              date: '2026-11-15',
              dueDate: '2026-11-15',
              currencyCode: 'AED',
              payments: [],
              lineItems: [],
            },
          } as never;
        },
        async listCustomerPayments() {
          return { data: [] } as never;
        },
        async getCustomerPaymentById(id: string) {
          return {
            data: {
              paymentId: id,
              paymentNumber: 'PAY-MULTI',
              customerId: 'z_cust_cust_multi',
              amount: 12000,
              unusedAmount: 2000, // unapplied remainder not attributed to deals!
              date: '2026-11-25',
              paymentMode: 'bank_transfer',
              referenceNumber: null,
              currencyCode: 'AED',
              status: 'paid',
              invoices: [
                { invoiceId: 'z_inv_inv_A_reissue', amountApplied: 4000 },
                { invoiceId: 'z_inv_inv_B_1', amountApplied: 6000 },
              ],
            },
          } as never;
        },
      } as never,
    });

    const hookRes = await reverseSync.handleBooksWebhook({
      verifySignature: false,
      headers: { 'x-zoho-webhook-id': 'pay_multi_1', 'x-zoho-webhook-event': 'payment.created' },
      query: {},
      body: {
        payment: {
          payment_id: 'z_pay_multi',
          customer_id: 'z_cust_cust_multi',
          invoices: [
            { invoice_id: 'z_inv_inv_A_reissue', amount_applied: 4000 },
            { invoice_id: 'z_inv_inv_B_1', amount_applied: 6000 },
          ],
        },
      },
      rawBody: '{"payment_id":"z_pay_multi"}',
    });

    expect(hookRes.outcome).toBe('PROCESSED');
    expect(hookRes.affectedDealIds).toEqual(['deal_A', 'deal_B']);
    // Deal A gets 4,000 collected (voided invoice excluded), Deal B gets 6,000 collected (unapplied 2,000 excluded)
    const updateA = crmUpdates.find((u) => u.crmDealId === 'deal_A')!;
    const updateB = crmUpdates.find((u) => u.crmDealId === 'deal_B')!;
    expect(updateA.payload.Total_Collected).toBe(4000);
    expect(updateA.payload.total_invoiced).toBe(10000); // Not 20,000 (voided excluded!)
    expect(updateB.payload.Total_Collected).toBe(6000);
  });

  it('API Call-Count Measurement: measures complete deal lifecycle + unchanged second sync via logged ZohoHttpClient calls', async () => {
    const capturedLogs: ApiLogEntryInput[] = [];
    let getCustomerRetryCount = 0;
    const remoteInvs = new Map<string, { id: string; num: string; total: number; balance: number; status: string; subTotal: number; taxTotal: number }>([
      ['zb_inv_1', { id: 'zb_inv_1', num: 'INV-M-01', total: 52500, subTotal: 50000, taxTotal: 2500, balance: 52500, status: 'draft' }],
    ]);
    let nextInvSeq = 0;

    const httpFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      // Simulate 1 transient 503 retry on Zoho Books GET /contacts search
      if (url.includes('/books/v3/contacts/zb_c_1') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            contact: {
              contact_id: 'zb_c_1',
              contact_name: 'Measured Customer LLC',
              company_name: 'Measured Customer LLC',
              contact_type: 'customer',
              status: 'active',
              tax_reg_no: '100999888777003',
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/contacts') && method === 'GET') {
        getCustomerRetryCount += 1;
        if (getCustomerRetryCount === 1) {
          return new Response(JSON.stringify({ code: 503, message: 'Temporary busy' }), { status: 503 });
        }
        return new Response(
          JSON.stringify({
            code: 0,
            contacts: [
              {
                contact_id: 'zb_c_1',
                contact_name: 'Measured Customer LLC',
                company_name: 'Measured Customer LLC',
                contact_type: 'customer',
                status: 'active',
                tax_reg_no: '100999888777003',
              },
            ],
            page_context: { has_more_page: false },
          }),
          { status: 200 }
        );
      }

      if (url.includes('/crm/v7/Deals/crm_m_1/Products')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'prod_1', Product_Name: 'Comply ERP', Product_Code: 'COMPLY-M-01', Unit_Price: 100000 }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/crm/v7/Deals/crm_m_1') && method === 'GET') {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'crm_m_1',
                Deal_Name: 'Measured Deal',
                Stage: 'Closed Won',
                Amount: 100000,
                Currency: 'AED',
                Closing_Date: '2026-11-01',
                Go_live_date: '2026-11-15',
                Account_Name: { id: 'acc_m_1' },
                Contact_Name: { id: 'con_m_1' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/crm/v7/Deals/crm_m_1') && method === 'PUT') {
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: 'crm_m_1' } }] }),
          { status: 200 }
        );
      }
      if (url.includes('/crm/v7/Accounts/acc_m_1')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'acc_m_1', Account_Name: 'Measured Customer LLC', TRN: '100999888777003', Currency: 'AED' }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/crm/v7/Contacts/con_m_1')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'con_m_1', Email: 'fin@measured.example', Phone: '+971500000000' }] }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/items/zb_item_1')) {
        return new Response(
          JSON.stringify({ code: 0, item: { item_id: 'zb_item_1', name: 'Comply ERP', rate: 100000, status: 'active' } }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/organizations')) {
        return new Response(
          JSON.stringify({
            code: 0,
            organization: {
              organization_id: '170000552713',
              is_tax_enabled: true,
              is_tax_registered: true,
            },
            organizations: [
              {
                organization_id: '170000552713',
                is_tax_enabled: true,
                is_tax_registered: true,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/settings/taxes/preferences')) {
        return new Response(
          JSON.stringify({
            code: 0,
            tax_settings_preferences: {
              is_tax_enabled: true,
              tax_reg_no: '100999888777003',
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/settings/taxes')) {
        return new Response(
          JSON.stringify({
            code: 0,
            is_tax_enabled: true,
            is_tax_registered: true,
            tax_settings: { is_tax_enabled: true, is_tax_registered: true },
            taxes: [{ tax_id: 'tax_vat_5', tax_name: 'Standard Rate', tax_percentage: 5, is_active: true }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/settings/fields')) {
        return new Response(JSON.stringify({ code: 0, customfields: [] }), { status: 200 });
      }
      if (url.includes('/books/v3/salesorders') && method === 'POST') {
        return new Response(
          JSON.stringify({ code: 0, salesorder: { salesorder_id: 'zb_so_1', salesorder_number: 'SO-M-01', total: 105000, status: 'confirmed' } }),
          { status: 201 }
        );
      }
      if (url.includes('/books/v3/salesorders/zb_so_1')) {
        return new Response(
          JSON.stringify({
            code: 0,
            salesorder: {
              salesorder_id: 'zb_so_1',
              salesorder_number: 'SO-M-01',
              status: 'confirmed',
              total: 105000,
              line_items: [{ line_item_id: 'li_1', item_id: 'zb_item_1', name: 'Comply ERP', rate: 100000 }],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/invoices') && method === 'POST' && url.includes('/status/sent')) {
        const inv1 = remoteInvs.get('zb_inv_1');
        if (inv1) inv1.status = 'sent';
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      }
      if (url.includes('/books/v3/invoices') && method === 'POST') {
        nextInvSeq += 1;
        const invId = `zb_inv_${nextInvSeq}`;
        const totals = [52500, 31500, 21000][nextInvSeq - 1] ?? 52500;
        const sub = [50000, 30000, 20000][nextInvSeq - 1] ?? 50000;
        const tax = totals - sub;
        const rec = { id: invId, num: `INV-M-0${nextInvSeq}`, total: totals, subTotal: sub, taxTotal: tax, balance: totals, status: 'draft' };
        remoteInvs.set(invId, rec);
        return new Response(
          JSON.stringify({
            code: 0,
            invoice: { invoice_id: rec.id, invoice_number: rec.num, status: rec.status, total: rec.total, balance: rec.balance },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/books/v3/invoices/zb_inv_') && method === 'GET') {
        const matched = Array.from(remoteInvs.values()).find((r) => url.includes(`/books/v3/invoices/${r.id}`)) ?? remoteInvs.get('zb_inv_1')!;
        return new Response(
          JSON.stringify({
            code: 0,
            invoice: {
              invoice_id: matched.id,
              invoice_number: matched.num,
              status: matched.status,
              total: matched.total,
              sub_total: matched.subTotal,
              tax_total: matched.taxTotal,
              balance: matched.balance,
              salesorder_id: 'zb_so_1',
              customer_id: 'zb_c_1',
              date: '2026-11-01',
              due_date: '2026-11-01',
              currency_code: 'AED',
              payments: matched.id === 'zb_inv_1' && matched.status === 'paid' ? [{ payment_id: 'zb_pay_1', amount: 52500 }] : [],
              line_items: [],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/invoices') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            invoices: Array.from(remoteInvs.values()).map((r) => ({
              invoice_id: r.id,
              invoice_number: r.num,
              status: r.status,
              total: r.total,
              sub_total: r.subTotal,
              tax_total: r.taxTotal,
              balance: r.balance,
              salesorder_id: 'zb_so_1',
              customer_id: 'zb_c_1',
              date: '2026-11-01',
              due_date: '2026-11-01',
              currency_code: 'AED',
            })),
            page_context: { has_more_page: false },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/customerpayments') && method === 'POST') {
        const inv1 = remoteInvs.get('zb_inv_1');
        if (inv1) {
          inv1.status = 'paid';
          inv1.balance = 0;
        }
        return new Response(
          JSON.stringify({ code: 0, payment: { payment_id: 'zb_pay_1', payment_number: 'PAY-M-01', amount: 52500 } }),
          { status: 201 }
        );
      }
      if (url.includes('/books/v3/customerpayments/zb_pay_1')) {
        return new Response(
          JSON.stringify({
            code: 0,
            payment: {
              payment_id: 'zb_pay_1',
              payment_number: 'PAY-M-01',
              customer_id: 'zb_c_1',
              amount: 52500,
              unused_amount: 0,
              date: '2026-11-02',
              payment_mode: 'bank_transfer',
              status: 'paid',
              currency_code: 'AED',
              invoices: [{ invoice_id: 'zb_inv_1', amount_applied: 52500 }],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/books/v3/customerpayments') && method === 'GET') {
        return new Response(
          JSON.stringify({
            code: 0,
            customerpayments: [
              {
                payment_id: 'zb_pay_1',
                payment_number: 'PAY-M-01',
                customer_id: 'zb_c_1',
                amount: 52500,
                unused_amount: 0,
                date: '2026-11-02',
                payment_mode: 'bank_transfer',
                status: 'paid',
                currency_code: 'AED',
              },
            ],
            page_context: { has_more_page: false },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ code: 0 }), { status: 200 });
    };

    const apiLogWriter = {
      async write(entry: ApiLogEntryInput) {
        capturedLogs.push(entry);
      },
    };
    const tokenProvider = makeTokenProvider();
    const crm = createCrmClient({ tokenProvider, fetchImpl: httpFetch, apiLogWriter });
    const books = createBooksClient({ tokenProvider, fetchImpl: httpFetch, apiLogWriter });

    let customerRow: Customer | null = null;
    let dealRow: (Deal & { customer: Customer; salesOrders: SalesOrder[]; milestones: Milestone[] }) | null = null;
    const invoicesList: Array<Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> }> = [];
    const outboxMap = new Map<string, OutboxEvent>();

    const custRepo: CustomerRepository = {
      async findByCrmCustomerId() { return customerRow; },
      async findOutboxByIdempotencyKey(k) { return outboxMap.get(k) ?? null; },
      async acquireSyncLease(inp) {
        const ob: OutboxEvent = {
          id: 'ob_cust', aggregateType: 'Customer', aggregateId: inp.crmAccountId,
          eventType: 'ZOHO_BOOKS_CUSTOMER_SYNC', idempotencyKey: inp.idempotencyKey,
          correlationId: inp.correlationId, payload: {}, status: OutboxEventStatus.PROCESSING,
          attempts: 0, maxAttempts: 5, nextRetryAt: null, lockedAt: inp.now, lockedBy: inp.workerId,
          lockExpiresAt: null, processedAt: null, lastError: null, createdAt: inp.now, updatedAt: inp.now,
        };
        outboxMap.set(inp.idempotencyKey, ob);
        return { acquired: true, holderWorkerId: inp.workerId, lockExpiresAt: null, outbox: ob, previousOutbox: null, customer: customerRow };
      },
      async updateOutboxState(inp) {
        const cur = outboxMap.get(inp.idempotencyKey)!;
        const next = { ...cur, status: inp.status, payload: inp.payload as Prisma.JsonValue };
        outboxMap.set(inp.idempotencyKey, next);
        return next;
      },
      async upsertCustomer(data) {
        customerRow = {
          id: 'cust_m_1', crmCustomerId: data.crmCustomerId, name: data.name,
          companyName: data.companyName ?? null, email: data.email ?? null, phone: data.phone ?? null,
          taxId: data.taxId ?? null, currency: data.currency ?? 'AED', zohoContactId: data.zohoContactId ?? null,
          matchingStatus: data.matchingStatus, matchedAt: data.matchedAt ?? null,
          matchFailureReason: data.matchFailureReason ?? null, createdAt: new Date(), updatedAt: new Date(),
        };
        return customerRow;
      },
      async replacePendingCandidates() { return []; },
      async findCandidatesByCustomerId() { return []; },
    };

    const soRepo: SalesOrderRepository = {
      async findCustomerByCrmAccountId() { return customerRow; },
      async findProductMappingByKeys() {
        return {
          id: 'pm_1', crmProductId: 'COMPLY-M-01', crmProductName: 'Comply ERP',
          zohoItemId: 'zb_item_1', zohoItemName: 'Comply ERP', defaultUnitPrice: d('100000.00'),
          currency: 'AED', isActive: true, createdAt: new Date(), updatedAt: new Date(),
        } as ProductMapping;
      },
      async upsertExplicitProductMapping(m) { return { id: 'pm_1', ...m, isActive: true, createdAt: new Date(), updatedAt: new Date() } as unknown as ProductMapping; },
      async findDealByCrmDealId() { return dealRow; },
      async findSalesOrderByIdempotencyKey() { return dealRow?.salesOrders[0] ?? null; },
      async findOutboxByIdempotencyKey(k) { return outboxMap.get(k) ?? null; },
      async acquireSyncLease(inp) {
        const ob: OutboxEvent = {
          id: 'ob_so', aggregateType: 'SalesOrder', aggregateId: inp.crmDealId,
          eventType: 'ZOHO_BOOKS_SALES_ORDER_CREATE', idempotencyKey: inp.idempotencyKey,
          correlationId: inp.correlationId, payload: {}, status: OutboxEventStatus.PROCESSING,
          attempts: 0, maxAttempts: 5, nextRetryAt: null, lockedAt: inp.now, lockedBy: inp.workerId,
          lockExpiresAt: null, processedAt: null, lastError: null, createdAt: inp.now, updatedAt: inp.now,
        };
        outboxMap.set(inp.idempotencyKey, ob);
        return { acquired: true, holderWorkerId: inp.workerId, lockExpiresAt: null, outbox: ob, previousOutbox: null, existingDeal: dealRow, existingSalesOrder: dealRow?.salesOrders[0] ?? null };
      },
      async updateOutboxState(inp) {
        const cur = outboxMap.get(inp.idempotencyKey)!;
        const next = { ...cur, status: inp.status, payload: inp.payload as Prisma.JsonValue };
        outboxMap.set(inp.idempotencyKey, next);
        return next;
      },
      async upsertDealAndProduct(data) {
        const now = new Date();
        if (!dealRow) {
          dealRow = {
            id: 'deal_crm_m_1', crmDealId: data.crmDealId, customerId: data.customerId,
            title: data.title, stage: data.stage, dealValue: data.subtotalAmount,
            vatRate: data.vatRate, vatAmount: data.vatAmount,
            simulatedVatAmount: data.simulatedVatAmount, totalAmount: data.totalAmount,
            taxMode: TaxMode.NATIVE_UAE_VAT, currency: data.currency,
            closedWonAt: data.closedWonAt, goLiveDate: data.goLiveDate,
            integrationStatus: data.integrationStatus, idempotencyKey: `deal:${data.crmDealId}`,
            lastError: data.lastError,
            createdAt: now, updatedAt: now,
            customer: customerRow!, salesOrders: [], milestones: [], dealProducts: [],
          } as typeof dealRow & { dealProducts: unknown[] };
        } else {
          Object.assign(dealRow, { integrationStatus: data.integrationStatus, lastError: data.lastError });
        }
        return dealRow!;
      },
      async upsertSalesOrder(data) {
        const now = new Date();
        const so: SalesOrder = {
          id: 'so_m_1', dealId: data.dealId, zohoSalesOrderId: data.zohoSalesOrderId,
          zohoSalesOrderNumber: data.zohoSalesOrderNumber, subtotalAmount: data.subtotalAmount,
          taxAmount: data.taxAmount, simulatedVatAmount: data.simulatedVatAmount,
          totalAmount: data.totalAmount, taxMode: TaxMode.NATIVE_UAE_VAT, currency: data.currency,
          status: data.status, idempotencyKey: data.idempotencyKey,
          syncedAt: data.syncedAt, lastError: data.lastError, createdAt: now, updatedAt: now,
        };
        dealRow!.salesOrders = [so];
        return so;
      },
      async updateDealStatus(_crmDealId, status, lastError) {
        if (dealRow) {
          dealRow.integrationStatus = status;
          dealRow.lastError = lastError;
        }
      },
    };

    const invRepo: MilestoneInvoiceRepository = {
      async findDealWithRelations() { return (dealRow ? { ...dealRow, dealProducts: [] } : null) as never; },
      async upsertMilestone(m) {
        let found = dealRow!.milestones.find((x) => x.idempotencyKey === m.idempotencyKey);
        if (!found) {
          const now = new Date();
          found = {
            id: `ms_m_${dealRow!.milestones.length + 1}`,
            dealId: m.dealId,
            milestoneType: m.milestoneType,
            label: m.label,
            sequenceOrder: m.sequenceOrder,
            percentage: m.percentage,
            subtotalAmount: m.subtotalAmount,
            taxAmount: m.taxAmount,
            simulatedVatAmount: m.simulatedVatAmount,
            amount: m.amount,
            taxMode: TaxMode.NATIVE_UAE_VAT,
            currency: m.currency,
            dueDaysAfterGoLive: m.dueDaysAfterGoLive,
            dueDate: m.dueDate,
            triggerStatus: m.triggerStatus,
            triggeredAt: null,
            invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
            idempotencyKey: m.idempotencyKey,
            lastError: null,
            createdAt: now,
            updatedAt: now,
          };
          dealRow!.milestones.push(found);
        }
        return found;
      },
      async ensureScheduledOutboxJob(inp) {
        const ob: OutboxEvent = {
          id: inp.idempotencyKey, aggregateType: 'Milestone', aggregateId: inp.aggregateId,
          eventType: inp.eventType, idempotencyKey: inp.idempotencyKey, correlationId: inp.correlationId,
          payload: inp.payload as Prisma.JsonValue, status: OutboxEventStatus.PENDING, attempts: 0,
          maxAttempts: 5, nextRetryAt: inp.nextRetryAt, lockedAt: null, lockedBy: null,
          lockExpiresAt: null, processedAt: null, lastError: null, createdAt: new Date(), updatedAt: new Date(),
        };
        outboxMap.set(inp.idempotencyKey, ob);
        return ob;
      },
      async findDueScheduledOutboxJobs() { return []; },
      async findOutboxByIdempotencyKey(k) { return outboxMap.get(k) ?? null; },
      async findInvoiceByIdempotencyKey(k) { return invoicesList.find((i) => i.idempotencyKey === k) ?? null; },
      async acquireInvoiceLease(inp) {
        const ob = await this.ensureScheduledOutboxJob({ ...inp, aggregateId: inp.milestoneId, eventType: 'ZOHO_BOOKS_MILESTONE_INVOICE_ISSUE', nextRetryAt: inp.now, payload: {} as never });
        return { acquired: true, holderWorkerId: inp.workerId, lockExpiresAt: null, outbox: ob, previousOutbox: null, existingInvoice: null };
      },
      async updateOutboxState(inp) {
        const cur = outboxMap.get(inp.idempotencyKey)!;
        const next = { ...cur, status: inp.status, payload: inp.payload as Prisma.JsonValue };
        outboxMap.set(inp.idempotencyKey, next);
        return next;
      },
      async upsertInvoice(dInv) {
        let existing = invoicesList.find((i) => i.idempotencyKey === dInv.idempotencyKey);
        if (!existing) {
          existing = {
            id: `inv_${invoicesList.length + 1}`, zohoInvoiceId: dInv.zohoInvoiceId ?? null,
            zohoInvoiceNumber: dInv.zohoInvoiceNumber ?? null, salesOrderId: dInv.salesOrderId,
            milestoneId: dInv.milestoneId, subtotalAmount: dInv.subtotalAmount, taxAmount: dInv.taxAmount,
            simulatedVatAmount: dInv.simulatedVatAmount, amount: dInv.amount, balanceDue: dInv.balanceDue,
            taxMode: dInv.taxMode, currency: dInv.currency, issuedAt: dInv.issuedAt ?? null,
            dueDate: dInv.dueDate ?? null, status: dInv.status, voidedAt: null, voidReason: null,
            deletedAt: null, deletedReason: null, idempotencyKey: dInv.idempotencyKey,
            lastError: dInv.lastError ?? null, createdAt: new Date(), updatedAt: new Date(),
            paymentAllocations: [],
          };
          invoicesList.push(existing);
        } else {
          Object.assign(existing, dInv);
        }
        return existing;
      },
      async updateMilestoneStatus(id, data) {
        const ms = dealRow!.milestones.find((m) => m.id === id)!;
        Object.assign(ms, data);
      },
      async updateLocalSalesOrderStatus() {},
    };

    const payRepo: PaymentRepository = {
      async loadDealFinancialGraph() { return dealRow ? { deal: dealRow, invoices: invoicesList } : null; },
      async findOutboxByIdempotencyKey(k) { return outboxMap.get(k) ?? null; },
      async findPaymentByIdempotencyKey() { return null; },
      async acquirePaymentLease(inp) {
        const ob: OutboxEvent = {
          id: inp.idempotencyKey, aggregateType: 'Payment', aggregateId: inp.zohoInvoiceId,
          eventType: 'ZOHO_BOOKS_CUSTOMER_PAYMENT_CREATE', idempotencyKey: inp.idempotencyKey,
          correlationId: inp.correlationId, payload: {}, status: OutboxEventStatus.PROCESSING,
          attempts: 0, maxAttempts: 5, nextRetryAt: null, lockedAt: inp.now, lockedBy: inp.workerId,
          lockExpiresAt: null, processedAt: null, lastError: null, createdAt: new Date(), updatedAt: new Date(),
        };
        outboxMap.set(inp.idempotencyKey, ob);
        return { acquired: true, holderWorkerId: inp.workerId, lockExpiresAt: null, outbox: ob, previousOutbox: null, existingPayment: null, existingAllocation: null };
      },
      async updateOutboxState(inp) { return outboxMap.get(inp.idempotencyKey)!; },
      async updateLocalInvoiceStatus(id, st) {
        const inv = invoicesList.find((i) => i.id === id);
        if (inv) inv.status = st;
      },
      async persistPaymentAndAllocation(data) {
        const pay: Payment = {
          id: 'pay_m_1', zohoPaymentId: data.zohoPaymentId, zohoPaymentNumber: data.zohoPaymentNumber,
          customerId: data.customerId, amount: data.amount, unallocatedAmount: data.unallocatedAmount,
          currency: data.currency, paymentDate: data.paymentDate, paymentMode: data.paymentMode,
          referenceNumber: data.referenceNumber, status: PaymentStatus.ALLOCATED,
          idempotencyKey: data.paymentIdempotencyKey, voidedAt: null, lastError: null,
          createdAt: new Date(), updatedAt: new Date(),
        };
        const alloc: PaymentAllocation = {
          id: 'alloc_m_1', paymentId: pay.id, invoiceId: data.invoiceId, allocatedAmount: data.amount,
          currency: data.currency, allocatedAt: data.paymentDate, idempotencyKey: data.allocationIdempotencyKey,
          createdAt: new Date(), updatedAt: new Date(),
        };
        const inv = invoicesList.find((i) => i.id === data.invoiceId)!;
        inv.balanceDue = data.newInvoiceBalanceDue;
        inv.status = data.newInvoiceStatus;
        inv.paymentAllocations.push({ ...alloc, payment: pay });
        return { payment: pay, allocation: alloc };
      },
    };

    const custSync = createCustomerSyncService({ crm, books, repository: custRepo, sleep: async () => {} });
    const soSync = createSalesOrderSyncService({ crm, books, repository: soRepo, sleep: async () => {} });
    const invSync = createMilestoneInvoiceService({ books, repository: invRepo, sleep: async () => {} });
    const paySync = createPaymentSyncService({ crm, books, repository: payRepo, sleep: async () => {} });

    // Phase 1: Closed Won -> Customer -> SO -> SIGNING Invoice
    const cwRepo: ClosedWonSyncRepository = {
      async enqueueJob(p) {
        if (outboxMap.has(p.idempotencyKey)) return { status: 'DUPLICATE' };
        outboxMap.set(p.idempotencyKey, {
          id: p.idempotencyKey, aggregateType: 'Deal', aggregateId: p.crmDealId,
          eventType: 'CRM_DEAL_CLOSED_WON_SYNC', idempotencyKey: p.idempotencyKey,
          correlationId: p.correlationId, payload: p.payload as Prisma.JsonValue,
          status: OutboxEventStatus.PENDING, attempts: 0, maxAttempts: p.maxAttempts,
          nextRetryAt: p.now, lockedAt: null, lockedBy: null, lockExpiresAt: null,
          processedAt: null, lastError: null, createdAt: p.now, updatedAt: p.now,
        });
        return { status: 'QUEUED' };
      },
      async findPendingJobs() {
        return Array.from(outboxMap.values()).filter(
          (r) => r.eventType === 'CRM_DEAL_CLOSED_WON_SYNC' && r.status === OutboxEventStatus.PENDING
        );
      },
      async acquireLease(p) {
        const r = outboxMap.get(p.idempotencyKey)!;
        const next = { ...r, status: OutboxEventStatus.PROCESSING, attempts: r.attempts + 1, lockedBy: p.workerId };
        outboxMap.set(p.idempotencyKey, next);
        return next;
      },
      async finalizeJob(p) {
        const r = outboxMap.get(p.idempotencyKey)!;
        outboxMap.set(p.idempotencyKey, { ...r, status: p.status, payload: p.payload as Prisma.JsonValue });
      },
    };

    const closedWon = createClosedWonSyncService({
      repository: cwRepo,
      crm,
      customerSync: custSync,
      salesOrderSync: soSync,
      milestoneInvoice: invSync,
      taxMode: 'NATIVE_UAE_VAT',
    });

    const app = request(
      createApp({
        webhookRouter: createWebhookRouter({
          crmWebhookSecret: 'hook-secret',
          dealLifecycle: {
            async evaluateAndHandleCrmDealChange() {
              return {
                crmDealId: 'crm_m_1', action: 'UNCHANGED', stageChanged: false, amountChanged: false,
                amountDelta: null, affectedUninvoicedAmount: null, hasIssuedInvoices: false,
                hasRecordedPayments: false, heldMilestonesCount: 0, integrationStatus: DealIntegrationStatus.PENDING, reason: null,
              };
            },
          },
          closedWonSync: closedWon,
        }),
      })
    );

    const w1 = await app.post('/api/webhooks/zoho-crm').set('x-crm-webhook-secret', 'hook-secret').send({ id: 'crm_m_1', Stage: 'Closed Won', Amount: 100000 });
    expect(w1.status).toBe(202);
    const wDup = await app.post('/api/webhooks/zoho-crm').set('x-crm-webhook-secret', 'hook-secret').send({ id: 'crm_m_1', Stage: 'Closed Won', Amount: 100000 });
    expect(wDup.status).toBe(200);
    const dupCallsAfterWebhook = capturedLogs.length;
    expect(dupCallsAfterWebhook).toBe(0);

    const cwBatch = await closedWon.processPendingClosedWonDeals();
    expect(cwBatch.results[0].error).toBeUndefined();
    expect(cwBatch.results[0]).toMatchObject({ outcome: 'COMPLETED' });
    expect(cwBatch.completedCount).toBe(1);
    const goLiveRes = await invSync.issueMilestoneInvoice({
      crmDealId: 'crm_m_1',
      milestoneType: 'GO_LIVE',
      allowEarlyExecution: true,
    });
    expect(goLiveRes.outcome).toBe('CREATED');
    const finalRes = await invSync.issueMilestoneInvoice({
      crmDealId: 'crm_m_1',
      milestoneType: 'FINAL',
      allowEarlyExecution: true,
    });
    expect(finalRes.outcome).toBe('CREATED');
    const payRes = await paySync.recordInvoicePayment({
      crmDealId: 'crm_m_1',
      zohoInvoiceId: 'zb_inv_1',
      amount: '52500.00',
    });
    expect(payRes.outcome).toBe('CREATED');

    const beforeFirstReconcileIdx = capturedLogs.length;

    // Reverse sync first reconciliation + unchanged second reconciliation -> 0 CRM PUT writes on unchanged second sync!
    const revRepo: ReverseSyncRepository = {
      async findIntegrationEvent() { return null; },
      async findLatestProcessedEntityTimestamp() { return null; },
      async findRetryableFailedEvents() { return []; },
      async upsertIntegrationEvent(inp) { return inp as never; },
      async acquireDealSyncLease() { return { acquired: true, holderWorkerId: 'rev' }; },
      async releaseDealSyncLease() {},
      async findTrackedDeals() { return dealRow ? [{ deal: dealRow, invoices: invoicesList }] : []; },
      async findDealByBooksIdentifiers() { return dealRow ? { deal: dealRow, invoices: invoicesList } : null; },
      async applyReconciledBatch(batch) {
        for (const inv of batch.invoices) {
          const local = invoicesList.find((x) => x.id === inv.id || x.zohoInvoiceId === inv.zohoInvoiceId);
          if (local) {
            local.status = inv.status;
            local.amount = inv.amount;
            local.balanceDue = inv.balanceDue;
            local.dueDate = inv.dueDate;
            local.zohoInvoiceNumber = inv.zohoInvoiceNumber;
          }
        }
        for (const msMut of batch.milestones) {
          const ms = dealRow?.milestones.find((m) => m.id === msMut.milestoneId);
          if (ms) {
            ms.invoiceStatus = msMut.invoiceStatus;
            if (msMut.triggerStatus) ms.triggerStatus = msMut.triggerStatus;
          }
        }
      },
    };
    const rev = createBooksReverseSyncService({ repository: revRepo, crm, books });
    await rev.runScheduledReconciliation({ dryRun: false, checkCrmDrift: false });
    const beforeSecondReconcileIdx = capturedLogs.length;
    const secondRun = await rev.runScheduledReconciliation({ dryRun: false, checkCrmDrift: false });
    expect(secondRun.dealsScanned).toBe(1);

    const lifecycleLogs = capturedLogs.slice(0, beforeFirstReconcileIdx);
    const firstReconcileLogs = capturedLogs.slice(beforeFirstReconcileIdx, beforeSecondReconcileIdx);
    const secondSyncLogs = capturedLogs.slice(beforeSecondReconcileIdx);

    const byOperation = new Map<string, number>();
    for (const l of lifecycleLogs) {
      const key = `${l.provider} ${l.method} ${l.endpoint.split('?')[0]}`;
      byOperation.set(key, (byOperation.get(key) ?? 0) + 1);
    }

    const summary = {
      lifecycleCrmCalls: lifecycleLogs.filter((l) => l.provider === OAuthProvider.CRM).length,
      lifecycleBooksCalls: lifecycleLogs.filter((l) => l.provider === OAuthProvider.ZOHO_BOOKS).length,
      lifecycleTotalCalls: lifecycleLogs.length,
      retryLogsCount: lifecycleLogs.filter((l) => !l.isSuccess && (l.responseStatus === 503 || (l.retryCount ?? 0) > 0)).length,
      duplicateWebhookExternalCalls: dupCallsAfterWebhook,
      reconciliationCalls: firstReconcileLogs.length,
      unchangedSecondSyncTotalCalls: secondSyncLogs.length,
      unchangedSecondSyncCrmPutWrites: secondSyncLogs.filter((l) => l.provider === OAuthProvider.CRM && l.method === 'PUT').length,
      crmUpdatesPerformedInSecondRun: secondRun.crmUpdatesPerformed,
      byOperation: Object.fromEntries(byOperation.entries()),
    };

    console.info('MEASURED_API_CALL_COUNTS=' + JSON.stringify(summary));

    expect(summary.lifecycleCrmCalls).toBeGreaterThan(0);
    expect(summary.lifecycleBooksCalls).toBeGreaterThan(0);
    expect(summary.retryLogsCount).toBe(1);
    expect(summary.duplicateWebhookExternalCalls).toBe(0);
    expect(summary.unchangedSecondSyncCrmPutWrites).toBe(0);
    expect(summary.crmUpdatesPerformedInSecondRun).toBe(0);
    expect(lifecycleLogs.every((l) => l.crmDealId === 'crm_m_1')).toBe(true);
  });
});

describe('Assignment Gap Closure — Verified Seven Scenarios (1, 2, 4, 7)', () => {
  it('Scenario 1: survives a 6-hour month-end Zoho Books outage with durable pending work, bounded retries, and zero duplicate records on recovery', async () => {
    let clock = new Date('2026-11-30T18:00:00.000Z');
    const outageEnd = new Date('2026-12-01T00:00:00.000Z');
    const outbox = new Map<string, OutboxEvent>();
    let salesOrdersCreated = 0;
    let invoicesCreated = 0;

    const repo: ClosedWonSyncRepository = {
      async enqueueJob(p) {
        if (outbox.has(p.idempotencyKey)) return { status: 'DUPLICATE' };
        outbox.set(p.idempotencyKey, {
          id: 'ob_outage_1',
          aggregateType: 'Deal',
          aggregateId: p.crmDealId,
          eventType: 'CRM_DEAL_CLOSED_WON_SYNC',
          idempotencyKey: p.idempotencyKey,
          correlationId: p.correlationId,
          payload: p.payload as Prisma.JsonValue,
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: p.maxAttempts,
          nextRetryAt: p.now,
          lockedAt: null,
          lockedBy: null,
          lockExpiresAt: null,
          processedAt: null,
          lastError: null,
          createdAt: p.now,
          updatedAt: p.now,
        });
        return { status: 'QUEUED' };
      },
      async findPendingJobs(nowDate, limit) {
        return Array.from(outbox.values())
          .filter(
            (r) =>
              r.status === OutboxEventStatus.PENDING &&
              r.attempts < r.maxAttempts &&
              (!r.nextRetryAt || r.nextRetryAt.getTime() <= nowDate.getTime())
          )
          .slice(0, limit);
      },
      async acquireLease(p) {
        const cur = outbox.get(p.idempotencyKey);
        if (!cur || cur.status !== OutboxEventStatus.PENDING || cur.attempts >= cur.maxAttempts) {
          return null;
        }
        const next: OutboxEvent = {
          ...cur,
          status: OutboxEventStatus.PROCESSING,
          attempts: cur.attempts + 1,
          lockedBy: p.workerId,
          lockedAt: p.now,
          lockExpiresAt: new Date(p.now.getTime() + p.leaseDurationMs),
        };
        outbox.set(p.idempotencyKey, next);
        return next;
      },
      async finalizeJob(p) {
        const cur = outbox.get(p.idempotencyKey)!;
        outbox.set(p.idempotencyKey, {
          ...cur,
          status: p.status,
          payload: p.payload as Prisma.JsonValue,
          nextRetryAt: p.nextRetryAt ?? null,
          processedAt: p.processedAt ?? null,
          lastError: p.lastError ?? null,
          lockedBy: null,
          lockedAt: null,
          lockExpiresAt: null,
        });
      },
    };

    const closedWon = createClosedWonSyncService({
      repository: repo,
      now: () => clock,
      quotaGuard: createZohoQuotaGuard({ persistToStore: false, now: () => clock }),
      crm: {
        async getRecordById() {
          return {
            data: {
              id: 'crm_outage_1',
              Stage: 'Closed Won',
              Account_Name: { id: 'acc_outage_1' },
              Contact_Name: { id: 'con_outage_1' },
              Currency: 'AED',
            },
          } as never;
        },
      },
      customerSync: {
        async syncCustomer() {
          return {
            outcome: 'MATCHED_EXISTING',
            zohoContactId: 'zb_c_outage_1',
          } as never;
        },
      },
      salesOrderSync: {
        async syncSalesOrder() {
          if (clock.getTime() < outageEnd.getTime()) {
            throw new ZohoApiRequestError('Zoho Books 503 Service Unavailable', 503, 'ZOHO_API_ERROR', {
              httpStatus: 503,
              endpoint: '/books/v3/salesorders',
              durationMs: 50,
              retryCount: 0,
              isTimeout: false,
            });
          }
          salesOrdersCreated += 1;
          return { outcome: 'CREATED', zohoSalesOrderId: 'zb_so_outage_1' } as never;
        },
      },
      milestoneInvoice: {
        async issueMilestoneInvoice() {
          invoicesCreated += 1;
          return { outcome: 'CREATED', zohoInvoiceId: 'zb_inv_outage_1' } as never;
        },
      },
    });

    const enq = await closedWon.enqueueClosedWonDeal({ crmDealId: 'crm_outage_1', crmAmount: 100000 });
    expect(enq.queued).toBe(true);

    // Simulate worker ticks across a full 6-hour month-end outage (18:00 -> 23:55 UTC)
    let retryTicks = 0;
    while (clock.getTime() < outageEnd.getTime()) {
      const res = await closedWon.processPendingClosedWonDeals();
      if (res.scannedCount > 0) {
        retryTicks += 1;
        expect(res.results[0].outcome).toBe('RETRY_SCHEDULED');
        const row = outbox.get('crm-closed-won:crm_outage_1')!;
        expect(row.status).toBe(OutboxEventStatus.PENDING);
        expect(row.nextRetryAt!.getTime()).toBeGreaterThan(clock.getTime());
        clock = new Date(row.nextRetryAt!.getTime() + 1000);
      } else {
        clock = new Date(clock.getTime() + 60_000);
      }
    }

    expect(retryTicks).toBeGreaterThanOrEqual(6);
    expect(outbox.get('crm-closed-won:crm_outage_1')!.status).toBe(OutboxEventStatus.PENDING);
    expect(salesOrdersCreated).toBe(0);
    expect(invoicesCreated).toBe(0);

    // Zoho Books recovers at 00:05 UTC on Dec 1 -> completes exactly once with zero duplicates
    clock = new Date('2026-12-01T00:05:00.000Z');
    const recovered = await closedWon.processPendingClosedWonDeals();
    expect(recovered.completedCount).toBe(1);
    expect(salesOrdersCreated).toBe(1);
    expect(invoicesCreated).toBe(1);
    expect(outbox.get('crm-closed-won:crm_outage_1')!.status).toBe(OutboxEventStatus.COMPLETED);
  });

  it('Scenario 2: Deal reopened after first invoice holds remaining milestones, leaves issued invoice and payment untouched, and requires human resolution', async () => {
    const asOf = new Date('2026-11-29T08:00:00.000Z');
    const graph = makeBaseGraph({
      crmDealId: 'crm_reopen_1',
      milestones: [
        {
          id: 'ms_reopen_sign',
          dealId: 'deal_crm_reopen_1',
          milestoneType: MilestoneType.SIGNING,
          label: 'Signing (50%)',
          sequenceOrder: 1,
          percentage: d('50.00'),
          subtotalAmount: d('50000.00'),
          taxAmount: d('2500.00'),
          simulatedVatAmount: d('0.00'),
          amount: d('52500.00'),
          taxMode: TaxMode.NATIVE_UAE_VAT,
          currency: 'AED',
          dueDaysAfterGoLive: null,
          dueDate: new Date('2026-11-01T00:00:00Z'),
          triggerStatus: MilestoneTriggerStatus.TRIGGERED,
          triggeredAt: new Date('2026-11-01T00:00:00Z'),
          invoiceStatus: MilestoneInvoiceStatus.INVOICED,
          idempotencyKey: 'ms:crm_reopen_1:SIGNING',
          lastError: null,
          createdAt: asOf,
          updatedAt: asOf,
        },
        {
          id: 'ms_reopen_go',
          dealId: 'deal_crm_reopen_1',
          milestoneType: MilestoneType.GO_LIVE,
          label: 'Go Live (30%)',
          sequenceOrder: 2,
          percentage: d('30.00'),
          subtotalAmount: d('30000.00'),
          taxAmount: d('1500.00'),
          simulatedVatAmount: d('0.00'),
          amount: d('31500.00'),
          taxMode: TaxMode.NATIVE_UAE_VAT,
          currency: 'AED',
          dueDaysAfterGoLive: 0,
          dueDate: new Date('2026-12-01T00:00:00Z'),
          triggerStatus: MilestoneTriggerStatus.PENDING,
          triggeredAt: null,
          invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
          idempotencyKey: 'ms:crm_reopen_1:GO_LIVE',
          lastError: null,
          createdAt: asOf,
          updatedAt: asOf,
        },
        {
          id: 'ms_reopen_fin',
          dealId: 'deal_crm_reopen_1',
          milestoneType: MilestoneType.FINAL,
          label: 'Final (20%)',
          sequenceOrder: 3,
          percentage: d('20.00'),
          subtotalAmount: d('20000.00'),
          taxAmount: d('1000.00'),
          simulatedVatAmount: d('0.00'),
          amount: d('21000.00'),
          taxMode: TaxMode.NATIVE_UAE_VAT,
          currency: 'AED',
          dueDaysAfterGoLive: 30,
          dueDate: new Date('2026-12-31T00:00:00Z'),
          triggerStatus: MilestoneTriggerStatus.PENDING,
          triggeredAt: null,
          invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
          idempotencyKey: 'ms:crm_reopen_1:FINAL',
          lastError: null,
          createdAt: asOf,
          updatedAt: asOf,
        },
      ],
      invoices: [
        makeInv({
          id: 'inv_reopen_sign',
          amount: '52500.00',
          balanceDue: '22500.00',
          dueDate: '2026-11-01',
          status: InvoiceStatus.PARTIALLY_PAID,
          milestoneId: 'ms_reopen_sign',
          allocations: [{ paymentId: 'pay_reopen_1', amount: '30000.00' }],
        }),
      ],
    });

    const snapshot: DealLifecycleSnapshot = {
      deal: graph.deal,
      invoices: graph.invoices,
      scheduledOutboxEvents: [
        {
          id: 'ob_reopen_go',
          aggregateType: 'Milestone',
          aggregateId: 'ms_reopen_go',
          eventType: 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED',
          idempotencyKey: 'inv:crm_reopen_1:GO_LIVE',
          correlationId: 'corr-reopen',
          payload: {},
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: 10,
          nextRetryAt: new Date('2026-12-01T00:00:00Z'),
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

    const repo: DealLifecycleRepository = {
      async loadSnapshot(id) {
        return id === 'crm_reopen_1' ? snapshot : null;
      },
      async placeDealOnHold(params) {
        snapshot.deal.integrationStatus = DealIntegrationStatus.ON_HOLD;
        snapshot.deal.lastError = params.reason;
        for (const ob of snapshot.scheduledOutboxEvents) {
          if (params.pausedOutboxIds.includes(ob.id)) ob.status = OutboxEventStatus.FAILED;
        }
      },
      async resolveDealHold(params) {
        snapshot.deal.integrationStatus = params.newIntegrationStatus;
        snapshot.deal.lastError = params.notes;
        for (const ob of snapshot.scheduledOutboxEvents) {
          if (params.restoredOutboxIds.includes(ob.id)) ob.status = OutboxEventStatus.PENDING;
          if (params.deadLetterOutboxIds.includes(ob.id)) ob.status = OutboxEventStatus.DEAD_LETTER;
        }
      },
    };

    const lifecycle = createDealLifecycleService({ repository: repo, now: () => asOf });
    const app = request(
      createApp({
        webhookRouter: createWebhookRouter({ dealLifecycle: lifecycle, crmWebhookSecret: 'crm-secret' }),
        financeRouter: createFinanceRouter({
          dealLifecycle: lifecycle,
          authMiddleware: createApiAuthMiddleware(() => 'op-secret'),
        }),
      })
    );

    // Reopen stage ONLY (Amount unchanged at 100000)
    const hookRes = await app
      .post('/api/webhooks/zoho-crm')
      .set('x-crm-webhook-secret', 'crm-secret')
      .send({ id: 'crm_reopen_1', Stage: 'Negotiation/Review', Amount: 100000 });
    expect(hookRes.status).toBe(200);
    expect(hookRes.body.action).toBe('PLACED_ON_HOLD');
    expect(hookRes.body.stageChanged).toBe(true);
    expect(hookRes.body.amountChanged).toBe(false);
    expect(snapshot.deal.integrationStatus).toBe(DealIntegrationStatus.ON_HOLD);
    expect(snapshot.scheduledOutboxEvents[0].status).toBe(OutboxEventStatus.FAILED);

    // Issued invoice and payment remain completely untouched
    expect(snapshot.invoices[0].status).toBe(InvoiceStatus.PARTIALLY_PAID);
    expect(snapshot.invoices[0].balanceDue.toFixed(2)).toBe('22500.00');
    expect(snapshot.invoices[0].paymentAllocations[0].allocatedAmount.toFixed(2)).toBe('30000.00');

    // Requires authenticated human operator resolution
    const unauth = await app
      .post('/api/finance/deals/crm_reopen_1/resolve-hold')
      .send({ action: 'APPROVE_CONTINUATION' });
    expect(unauth.status).toBe(401);

    const resolved = await app
      .post('/api/finance/deals/crm_reopen_1/resolve-hold')
      .set('Authorization', 'Bearer op-secret')
      .send({ action: 'APPROVE_CONTINUATION', notes: 'Deal re-confirmed by sales ops' });
    expect(resolved.status).toBe(200);
    expect(snapshot.deal.integrationStatus).toBe(DealIntegrationStatus.SYNCED);
    expect(snapshot.scheduledOutboxEvents[0].status).toBe(OutboxEventStatus.PENDING);
  });

  it('Scenario 4: concurrent duplicate Closed Won webhooks, stale events, and mid-lifecycle crash recovery never create duplicate Customers, Sales Orders, or Invoices', async () => {
    let clock = new Date('2026-11-29T08:30:00.000Z');
    const outbox = new Map<string, OutboxEvent>();
    let alreadySynced = false;
    let customerCreateCalls = 0;
    let soCreateCalls = 0;
    let invoiceCreateCalls = 0;
    let crashBeforeInvoice = true;

    const repo: ClosedWonSyncRepository = {
      async enqueueJob(p) {
        if (alreadySynced) return { status: 'ALREADY_SYNCED_OR_ON_HOLD' };
        if (outbox.has(p.idempotencyKey)) return { status: 'DUPLICATE' };
        outbox.set(p.idempotencyKey, {
          id: 'ob_cw_conc_1',
          aggregateType: 'Deal',
          aggregateId: p.crmDealId,
          eventType: 'CRM_DEAL_CLOSED_WON_SYNC',
          idempotencyKey: p.idempotencyKey,
          correlationId: p.correlationId,
          payload: p.payload as Prisma.JsonValue,
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: p.maxAttempts,
          nextRetryAt: p.now,
          lockedAt: null,
          lockedBy: null,
          lockExpiresAt: null,
          processedAt: null,
          lastError: null,
          createdAt: p.now,
          updatedAt: p.now,
        });
        return { status: 'QUEUED' };
      },
      async findPendingJobs(nowDate, limit) {
        return Array.from(outbox.values())
          .filter(
            (r) =>
              r.status === OutboxEventStatus.PENDING &&
              (!r.lockExpiresAt || r.lockExpiresAt.getTime() <= nowDate.getTime())
          )
          .slice(0, limit);
      },
      async acquireLease(p) {
        const cur = outbox.get(p.idempotencyKey);
        if (!cur || cur.status !== OutboxEventStatus.PENDING) return null;
        if (cur.lockedBy && cur.lockExpiresAt && cur.lockExpiresAt.getTime() > p.now.getTime()) {
          return null;
        }
        const next: OutboxEvent = {
          ...cur,
          status: OutboxEventStatus.PROCESSING,
          attempts: cur.attempts + 1,
          lockedBy: p.workerId,
          lockedAt: p.now,
          lockExpiresAt: new Date(p.now.getTime() + p.leaseDurationMs),
        };
        outbox.set(p.idempotencyKey, next);
        return next;
      },
      async finalizeJob(p) {
        const cur = outbox.get(p.idempotencyKey)!;
        if (p.status === OutboxEventStatus.COMPLETED) alreadySynced = true;
        outbox.set(p.idempotencyKey, {
          ...cur,
          status: p.status,
          payload: p.payload as Prisma.JsonValue,
          nextRetryAt: p.nextRetryAt ?? null,
          processedAt: p.processedAt ?? null,
          lastError: p.lastError ?? null,
          lockedBy: null,
          lockedAt: null,
          lockExpiresAt: null,
        });
      },
    };

    let createdCustId: string | null = null;
    let createdSoId: string | null = null;

    const closedWon = createClosedWonSyncService({
      repository: repo,
      now: () => clock,
      quotaGuard: createZohoQuotaGuard({ persistToStore: false, now: () => clock }),
      crm: {
        async getRecordById() {
          return {
            data: {
              id: 'crm_conc_1',
              Stage: 'Closed Won',
              Account_Name: { id: 'acc_conc_1' },
              Contact_Name: { id: 'con_conc_1' },
              Currency: 'AED',
            },
          } as never;
        },
      },
      customerSync: {
        async syncCustomer() {
          if (!createdCustId) {
            customerCreateCalls += 1;
            createdCustId = 'zb_c_conc_1';
            return { outcome: 'CREATED_NEW', zohoContactId: createdCustId } as never;
          }
          return { outcome: 'MATCHED_EXISTING', zohoContactId: createdCustId } as never;
        },
      },
      salesOrderSync: {
        async syncSalesOrder() {
          if (!createdSoId) {
            soCreateCalls += 1;
            createdSoId = 'zb_so_conc_1';
            return { outcome: 'CREATED', zohoSalesOrderId: createdSoId } as never;
          }
          return { outcome: 'EXISTING_MAPPING', zohoSalesOrderId: createdSoId } as never;
        },
      },
      milestoneInvoice: {
        async issueMilestoneInvoice() {
          if (crashBeforeInvoice) {
            crashBeforeInvoice = false;
            throw new ZohoApiRequestError('Worker crashed mid-lifecycle (504)', 504, 'ZOHO_API_ERROR', {
              httpStatus: 504,
              endpoint: '/books/v3/invoices',
              durationMs: 120,
              retryCount: 0,
              isTimeout: true,
            });
          }
          invoiceCreateCalls += 1;
          return { outcome: 'CREATED', zohoInvoiceId: 'zb_inv_conc_1' } as never;
        },
      },
    });

    // 1. Concurrent duplicate Closed Won events -> only 1 queued
    const [e1, e2, e3] = await Promise.all([
      closedWon.enqueueClosedWonDeal({ crmDealId: 'crm_conc_1', externalEventId: 'evt_1' }),
      closedWon.enqueueClosedWonDeal({ crmDealId: 'crm_conc_1', externalEventId: 'evt_2' }),
      closedWon.enqueueClosedWonDeal({ crmDealId: 'crm_conc_1', externalEventId: 'evt_3' }),
    ]);
    expect([e1.outcome, e2.outcome, e3.outcome].filter((o) => o === 'QUEUED_FOR_ASYNC_SYNC')).toHaveLength(1);
    expect([e1.outcome, e2.outcome, e3.outcome].filter((o) => o === 'DUPLICATE_EVENT')).toHaveLength(2);

    // 2. Concurrent worker executions -> only 1 acquires lease; crashes after Customer + SO
    const [w1, w2] = await Promise.all([
      closedWon.processPendingClosedWonDeals(),
      closedWon.processPendingClosedWonDeals(),
    ]);
    expect(w1.results.length + w2.results.length).toBe(1);
    expect(customerCreateCalls).toBe(1);
    expect(soCreateCalls).toBe(1);
    expect(invoiceCreateCalls).toBe(0);

    // 3. Crash recovery after backoff -> reuses Customer & SO, issues SIGNING invoice once
    const row = outbox.get('crm-closed-won:crm_conc_1')!;
    clock = new Date(row.nextRetryAt!.getTime() + 1000);
    const wRecover = await closedWon.processPendingClosedWonDeals();
    expect(wRecover.completedCount).toBe(1);
    expect(customerCreateCalls).toBe(1);
    expect(soCreateCalls).toBe(1);
    expect(invoiceCreateCalls).toBe(1);

    // 4. Stale / late Closed Won event after completion -> ignored, zero mutations
    const stale = await closedWon.enqueueClosedWonDeal({ crmDealId: 'crm_conc_1', externalEventId: 'evt_stale' });
    expect(stale.queued).toBe(false);
    expect(stale.outcome).toBe('ALREADY_SYNCED_OR_ON_HOLD');
  });

  it('Scenario 7: Daily Zoho API quota exhaustion pauses workers, stops repeated API calls, preserves pending work, and resumes cleanly after resetAt', async () => {
    let clock = new Date('2026-11-29T09:00:00.000Z');
    const resetAtMs = clock.getTime() + 3_600_000;
    const quotaGuard = createZohoQuotaGuard({ persistToStore: false, now: () => clock });
    let fetchCalls = 0;

    const httpClient = createZohoHttpClient({
      tokenProvider: makeTokenProvider(),
      quotaGuard,
      sleep: async () => {},
      apiLogWriter: { async write() {} },
      fetchImpl: async () => {
        fetchCalls += 1;
        if (clock.getTime() < resetAtMs) {
          return new Response(
            JSON.stringify({ code: 429, message: 'Daily API limit exceeded' }),
            { status: 429, headers: { 'retry-after': '3600' } }
          );
        }
        return new Response(JSON.stringify({ code: 0, item: { item_id: 'zb_item_ok' } }), { status: 200 });
      },
    });

    // 1. First Books API call hits 429 Daily API limit exceeded -> trips quotaGuard
    await expect(
      httpClient.get({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/items/zb_item_ok',
        validateAndSummarize: (_s, p) => ({ data: p, recordCount: 1, logSummary: { ok: true } }),
      })
    ).rejects.toMatchObject({ httpStatus: 429 });

    const fetchCallsAfterTrip = fetchCalls;
    expect((await quotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS)).isPaused).toBe(true);

    // 2. Repeated ZohoHttpClient call is blocked locally with ZERO additional HTTP fetches
    await expect(
      httpClient.get({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/items/zb_item_ok',
        validateAndSummarize: (_s, p) => ({ data: p, recordCount: 1, logSummary: { ok: true } }),
      })
    ).rejects.toMatchObject({ code: 'ZOHO_QUOTA_EXHAUSTED' });
    expect(fetchCalls).toBe(fetchCallsAfterTrip);

    // 3. ClosedWon worker & ScheduledJobsService pause and preserve pending work
    let pendingDeals = 1;
    let completedDeals = 0;
    const scheduler = createScheduledJobsService({
      quotaGuard,
      now: () => clock,
      lockRepository: {
        async acquireLock() {
          return { acquired: true };
        },
        async releaseLock() {},
      },
      processPendingClosedWonDeals: async () => {
        pendingDeals -= 1;
        completedDeals += 1;
        return {
          evaluatedAt: clock.toISOString(),
          correlationId: 'c1',
          skippedDueToQuotaPause: false,
          scannedCount: 1,
          completedCount: 1,
          failedCount: 0,
          results: [],
        };
      },
      processDueScheduledInvoices: async () => ({
        evaluatedAt: clock.toISOString(),
        dueCount: 0,
        results: [],
      }),
      recoverUnknownOutboxJobs: async () => ({
        evaluatedAt: clock.toISOString(),
        correlationId: 'c1',
        skippedDueToQuotaPause: false,
        scannedCount: 0,
        recoveredCount: 0,
        stillUnknownCount: 0,
        errorCount: 0,
        errors: [],
        results: [],
      }),
      runScheduledReconciliation: async () => ({
        mode: 'LIVE',
        dryRun: false,
        correlationId: 'c1',
        evaluatedAt: clock.toISOString(),
        retriedWebhookEvents: 0,
        dealsScanned: 0,
        dealsChanged: 0,
        crmUpdatesPerformed: 0,
        errors: [],
        dealResults: [],
      }),
      pruneExpiredApiLogs: async () => 0,
      apiLogRetentionDays: 30,
      leaseDurationMs: 180_000,
    });

    const pausedTick = await scheduler.runTick();
    expect(pausedTick.skippedDueToQuotaPause).toBe(true);
    expect(pausedTick.steps.dueMilestoneInvoices.status).toBe('SKIPPED_QUOTA_PAUSED');
    expect(pendingDeals).toBe(1);
    expect(completedDeals).toBe(0);

    // 4. Advance clock past resetAt (+3601s) -> quota resets and preserved pending work resumes & completes
    clock = new Date(clock.getTime() + 3_601_000);
    expect((await quotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS)).isPaused).toBe(false);

    const resumedTick = await scheduler.runTick();
    expect(resumedTick.skippedDueToQuotaPause).toBe(false);
    expect(resumedTick.steps.dueMilestoneInvoices.status).toBe('COMPLETED');
    expect(pendingDeals).toBe(0);
    expect(completedDeals).toBe(1);

    const okRes = await httpClient.get({
      provider: OAuthProvider.ZOHO_BOOKS,
      path: '/items/zb_item_ok',
      validateAndSummarize: (_s, p) => ({ data: p, recordCount: 1, logSummary: { ok: true } }),
    });
    expect(okRes.httpStatus).toBe(200);
    expect(fetchCalls).toBe(fetchCallsAfterTrip + 1);
  });
});
