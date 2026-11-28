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
  type Customer,
  type Deal,
  type IntegrationEvent,
  type Invoice,
  type Milestone,
  type Payment,
  type PaymentAllocation,
  type SalesOrder,
} from '@prisma/client';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../backend/src/app';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import { createWebhookRouter } from '../backend/src/modules/reconciliation/webhook.routes';
import {
  computeZohoBooksWebhookSignature,
  createBooksReverseSyncService,
  type ReconcilePersistenceBatch,
  type ReverseSyncRepository,
} from '../backend/src/modules/reconciliation/reverseSyncService';
import { parseReconcileBooksCliArgs } from '../backend/src/scripts/reconcileBooks';
import type { DealFinancialGraph } from '../backend/src/modules/payments/paymentSyncService';

function makeTokenProvider(): TokenProvider {
  return {
    async getValidAccessToken(provider) {
      return {
        connectionId: `conn_${provider.toLowerCase()}`,
        provider,
        accessToken: 'super-secret-oauth-token',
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

function createInMemoryReverseSyncRepo(): ReverseSyncRepository & {
  deal: Deal & { customer: Customer; salesOrders: SalesOrder[]; milestones: Milestone[] };
  invoices: Array<Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> }>;
  paymentsByZohoId: Map<string, Payment>;
  integrationEvents: Map<string, IntegrationEvent>;
  activeLeases: Map<string, string>;
} {
  const customer: Customer = {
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
    matchedAt: new Date('2026-11-28T10:39:08Z'),
    matchFailureReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const salesOrder: SalesOrder = {
    id: 'cmx0eikfs000eudsw9rpzytu7',
    zohoSalesOrderId: '12406000000006171',
    zohoSalesOrderNumber: 'SO-00001',
    dealId: 'deal_demo_1',
    subtotalAmount: new Prisma.Decimal('120000.00'),
    taxAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('6000.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    status: SalesOrderStatus.OPEN,
    idempotencyKey: 'books-salesorder:170000552713:8626000000268001',
    lastError: null,
    syncedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const milestones: Milestone[] = [
    {
      id: 'ms_1',
      dealId: 'deal_demo_1',
      milestoneType: MilestoneType.SIGNING,
      label: 'Signing Milestone (50%)',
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
      invoiceStatus: MilestoneInvoiceStatus.INVOICED,
      idempotencyKey: 'milestone:170000552713:8626000000268001:SIGNING',
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'ms_2',
      dealId: 'deal_demo_1',
      milestoneType: MilestoneType.GO_LIVE,
      label: 'Go-live Milestone (30%)',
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
      idempotencyKey: 'milestone:170000552713:8626000000268001:GO_LIVE',
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  const deal = {
    id: 'deal_demo_1',
    crmDealId: '8626000000268001',
    customerId: customer.id,
    title: 'Complyance ERP Implementation — Demo',
    dealValue: new Prisma.Decimal('120000.00'),
    vatRate: new Prisma.Decimal('0.00'),
    vatAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('6000.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    stage: 'Closed Won',
    goLiveDate: new Date('2026-12-15T05:00:00.000Z'),
    closedWonAt: new Date('2026-11-28T00:00:00.000Z'),
    integrationStatus: DealIntegrationStatus.SYNCED,
    idempotencyKey: 'deal:8626000000268001',
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    customer,
    salesOrders: [salesOrder],
    milestones,
  };

  const invoices: Array<
    Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> }
  > = [
    {
      id: 'inv_signing_1',
      zohoInvoiceId: '12406000000006180',
      zohoInvoiceNumber: 'INV-000001',
      salesOrderId: salesOrder.id,
      milestoneId: milestones[0].id,
      subtotalAmount: new Prisma.Decimal('60000.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      simulatedVatAmount: new Prisma.Decimal('3000.00'),
      amount: new Prisma.Decimal('63000.00'),
      balanceDue: new Prisma.Decimal('63000.00'),
      taxMode: TaxMode.DEMO_SIMULATED_VAT,
      currency: 'AED',
      issuedAt: new Date('2026-11-28T00:00:00.000Z'),
      dueDate: new Date('2026-11-28T00:00:00.000Z'),
      status: InvoiceStatus.SENT,
      voidedAt: null,
      voidReason: null,
      deletedAt: null,
      deletedReason: null,
      idempotencyKey: 'books-invoice:170000552713:8626000000268001:SIGNING',
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      paymentAllocations: [],
    },
  ];

  const paymentsByZohoId = new Map<string, Payment>();
  const integrationEvents = new Map<string, IntegrationEvent>();
  const activeLeases = new Map<string, string>();
  let seq = 1;

  return {
    deal,
    invoices,
    paymentsByZohoId,
    integrationEvents,
    activeLeases,
    async findIntegrationEvent(idempotencyKey, externalEventId) {
      const byKey = integrationEvents.get(idempotencyKey);
      if (byKey) return byKey;
      if (!externalEventId) return null;
      for (const evt of integrationEvents.values()) {
        if (evt.externalEventId === externalEventId) return evt;
      }
      return null;
    },
    async findLatestProcessedEntityTimestamp(entityType, entityId) {
      let latest: Date | null = null;
      for (const evt of integrationEvents.values()) {
        if (evt.status !== IntegrationEventStatus.PROCESSED) continue;
        const p = evt.payload as Record<string, unknown>;
        if (p?.entityType !== entityType || p?.entityId !== entityId) continue;
        if (typeof p.remoteTimestamp === 'string') {
          const d = new Date(p.remoteTimestamp);
          if (!Number.isNaN(d.getTime()) && (!latest || d.getTime() > latest.getTime())) {
            latest = d;
          }
        }
      }
      return latest;
    },
    async findRetryableFailedEvents(nowDate, limit) {
      return Array.from(integrationEvents.values())
        .filter(
          (e) =>
            e.status === IntegrationEventStatus.FAILED &&
            e.attempts < 5 &&
            e.receivedAt.getTime() <= nowDate.getTime()
        )
        .slice(0, limit);
    },
    async upsertIntegrationEvent(input) {
      const existing = integrationEvents.get(input.idempotencyKey);
      const saved: IntegrationEvent = {
        id: existing?.id ?? `evt_${seq++}`,
        source: EventSource.ZOHO_BOOKS,
        eventType: input.eventType,
        externalEventId: input.externalEventId ?? existing?.externalEventId ?? null,
        idempotencyKey: input.idempotencyKey,
        correlationId: input.correlationId,
        payload: input.payload as Prisma.JsonValue,
        status: input.status,
        attempts: input.attempts ?? existing?.attempts ?? 1,
        processedAt: input.processedAt !== undefined ? input.processedAt : existing?.processedAt ?? null,
        lastError: input.lastError !== undefined ? input.lastError : existing?.lastError ?? null,
        receivedAt: existing?.receivedAt ?? new Date('2026-11-28T13:00:00.000Z'),
        createdAt: existing?.createdAt ?? new Date(),
        updatedAt: new Date(),
      };
      integrationEvents.set(input.idempotencyKey, saved);
      return saved;
    },
    async acquireDealSyncLease(input) {
      const holder = activeLeases.get(input.lockKey);
      if (holder && holder !== input.workerId) {
        return { acquired: false, holderWorkerId: holder };
      }
      activeLeases.set(input.lockKey, input.workerId);
      return { acquired: true, holderWorkerId: input.workerId };
    },
    async releaseDealSyncLease(lockKey, workerId) {
      if (activeLeases.get(lockKey) === workerId) {
        activeLeases.delete(lockKey);
      }
    },
    async findTrackedDeals(crmDealId): Promise<DealFinancialGraph[]> {
      if (crmDealId && crmDealId !== deal.crmDealId) return [];
      return [
        {
          deal,
          invoices: invoices.map((inv) => ({
            ...inv,
            paymentAllocations: inv.paymentAllocations.map((a) => ({
              ...a,
              payment: { ...a.payment },
            })),
          })),
        },
      ];
    },
    async findDealByBooksIdentifiers(params) {
      if (
        (params.zohoInvoiceId && invoices.some((i) => i.zohoInvoiceId === params.zohoInvoiceId)) ||
        (params.zohoPaymentId && paymentsByZohoId.has(params.zohoPaymentId)) ||
        (params.salesOrderId && salesOrder.zohoSalesOrderId === params.salesOrderId) ||
        (params.referenceNumber && params.referenceNumber.startsWith(deal.crmDealId)) ||
        (params.customerId && customer.zohoContactId === params.customerId)
      ) {
        return (await this.findTrackedDeals(deal.crmDealId))[0] ?? null;
      }
      return null;
    },
    async applyReconciledBatch(batch: ReconcilePersistenceBatch) {
      for (const invInput of batch.invoices) {
        const existingIdx = invoices.findIndex(
          (i) => i.id === invInput.id || i.zohoInvoiceId === invInput.zohoInvoiceId
        );
        if (existingIdx >= 0) {
          const existing = invoices[existingIdx];
          invoices[existingIdx] = {
            ...existing,
            zohoInvoiceNumber: invInput.zohoInvoiceNumber,
            milestoneId: invInput.milestoneId,
            amount: invInput.amount,
            balanceDue: invInput.balanceDue,
            dueDate: invInput.dueDate,
            status: invInput.status,
            voidedAt: invInput.voidedAt,
            voidReason: invInput.voidReason,
            deletedAt: invInput.deletedAt,
            deletedReason: invInput.deletedReason,
            lastError: invInput.lastError,
            updatedAt: new Date(),
          };
        } else {
          invoices.push({
            id: `inv_${seq++}`,
            zohoInvoiceId: invInput.zohoInvoiceId,
            zohoInvoiceNumber: invInput.zohoInvoiceNumber,
            salesOrderId: invInput.salesOrderId,
            milestoneId: invInput.milestoneId,
            subtotalAmount: invInput.subtotalAmount,
            taxAmount: invInput.taxAmount,
            simulatedVatAmount: invInput.simulatedVatAmount,
            amount: invInput.amount,
            balanceDue: invInput.balanceDue,
            taxMode: invInput.taxMode,
            currency: invInput.currency,
            issuedAt: invInput.issuedAt,
            dueDate: invInput.dueDate,
            status: invInput.status,
            voidedAt: invInput.voidedAt,
            voidReason: invInput.voidReason,
            deletedAt: invInput.deletedAt,
            deletedReason: invInput.deletedReason,
            idempotencyKey: invInput.idempotencyKey,
            lastError: invInput.lastError,
            createdAt: new Date(),
            updatedAt: new Date(),
            paymentAllocations: [],
          });
        }
      }

      for (const payInput of batch.payments) {
        const existing = paymentsByZohoId.get(payInput.zohoPaymentId);
        const saved: Payment = existing
          ? {
              ...existing,
              zohoPaymentNumber: payInput.zohoPaymentNumber,
              amount: payInput.amount,
              unallocatedAmount: payInput.unallocatedAmount,
              paymentDate: payInput.paymentDate,
              paymentMode: payInput.paymentMode,
              referenceNumber: payInput.referenceNumber,
              status: payInput.status,
              voidedAt: payInput.voidedAt,
              lastError: payInput.lastError,
              updatedAt: new Date(),
            }
          : {
              id: `pay_${seq++}`,
              zohoPaymentId: payInput.zohoPaymentId,
              zohoPaymentNumber: payInput.zohoPaymentNumber,
              customerId: payInput.customerId,
              amount: payInput.amount,
              unallocatedAmount: payInput.unallocatedAmount,
              currency: payInput.currency,
              paymentDate: payInput.paymentDate,
              paymentMode: payInput.paymentMode,
              referenceNumber: payInput.referenceNumber,
              status: payInput.status,
              idempotencyKey: payInput.idempotencyKey,
              voidedAt: payInput.voidedAt,
              lastError: payInput.lastError,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
        paymentsByZohoId.set(payInput.zohoPaymentId, saved);

        // Keep attached payment snapshots synchronized on invoice allocations
        for (const inv of invoices) {
          for (const alloc of inv.paymentAllocations) {
            if (alloc.payment.zohoPaymentId === payInput.zohoPaymentId) {
              alloc.payment = saved;
            }
          }
        }
      }

      for (const rem of batch.removedAllocations) {
        const inv = invoices.find((i) => i.id === rem.invoiceId);
        if (inv) {
          inv.paymentAllocations = inv.paymentAllocations.filter(
            (a) => a.paymentId !== rem.paymentId
          );
        }
      }

      for (const allocInput of batch.allocations) {
        const inv = invoices.find((i) => i.zohoInvoiceId === allocInput.zohoInvoiceId);
        const pay = paymentsByZohoId.get(allocInput.zohoPaymentId);
        if (!inv || !pay) continue;
        const existing = inv.paymentAllocations.find((a) => a.paymentId === pay.id);
        if (existing) {
          existing.allocatedAmount = allocInput.allocatedAmount;
          existing.payment = pay;
        } else {
          inv.paymentAllocations.push({
            id: `alloc_${seq++}`,
            paymentId: pay.id,
            invoiceId: inv.id,
            allocatedAmount: allocInput.allocatedAmount,
            currency: allocInput.currency,
            allocatedAt: allocInput.allocatedAt,
            idempotencyKey: allocInput.idempotencyKey,
            createdAt: new Date(),
            updatedAt: new Date(),
            payment: pay,
          });
        }
      }

      for (const msInput of batch.milestones) {
        const ms = milestones.find((m) => m.id === msInput.milestoneId);
        if (ms) {
          if (msInput.triggerStatus) ms.triggerStatus = msInput.triggerStatus;
          if (msInput.triggeredAt !== undefined) ms.triggeredAt = msInput.triggeredAt;
          ms.invoiceStatus = msInput.invoiceStatus;
        }
      }
    },
  };
}

describe('Zoho Books reverse sync & reconciliation (Task 015)', () => {
  it('1. verifies Zoho Books HMAC-SHA256 webhook signatures, rejects invalid/missing signatures, and handles duplicate webhooks idempotently', async () => {
    const repo = createInMemoryReverseSyncRepo();
    const secret = 'test-books-webhook-secret-value';

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/invoices?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoices: [
              {
                invoice_id: '12406000000006180',
                invoice_number: 'INV-000001',
                salesorder_id: '12406000000006171',
                customer_id: '12406000000009002',
                status: 'sent',
                total: 63000,
                balance: 63000,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/invoices/12406000000006180')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'sent',
              total: 63000,
              balance: 63000,
              payments: [],
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments?')) {
        return new Response(
          JSON.stringify({ code: 0, message: 'success', customerpayments: [] }),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT' && target.endsWith('/crm/v7/Deals/8626000000268001')) {
        return new Response(JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success' }] }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const reverseSyncService = createBooksReverseSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      repository: repo,
      now: () => new Date('2026-11-28T13:30:00.000Z'),
    });

    const router = createWebhookRouter({
      authMiddleware: createApiAuthMiddleware(() => 'internal-test-key'),
      reverseSyncService: {
        handleBooksWebhook: (input) =>
          reverseSyncService.handleBooksWebhook({ ...input, webhookSecret: secret }),
        runScheduledReconciliation: (opts) => reverseSyncService.runScheduledReconciliation(opts),
      },
    });
    const testApp = request(createApp({ webhookRouter: router }));

    const payloadBody = {
      event_type: 'invoice.sent',
      event_id: 'wh_evt_sent_1',
      invoice: {
        invoice_id: '12406000000006180',
        invoice_number: 'INV-000001',
        salesorder_id: '12406000000006171',
        status: 'sent',
        last_modified_time: '2026-11-28T13:20:00Z',
      },
    };
    const rawBody = JSON.stringify(payloadBody);
    const validSignature = computeZohoBooksWebhookSignature({
      query: { source: 'zoho_books', region: 'ae' },
      rawBody,
      secret,
    });

    // Missing/invalid signature -> 401
    const badSigRes = await testApp
      .post('/api/webhooks/zoho-books?source=zoho_books&region=ae')
      .set('Content-Type', 'application/json')
      .set('X-Zoho-Webhook-Signature', 'tampered-signature')
      .send(rawBody);
    expect(badSigRes.status).toBe(401);
    expect(badSigRes.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');

    // Valid signature -> 200 PROCESSED
    const okRes = await testApp
      .post('/api/webhooks/zoho-books?source=zoho_books&region=ae')
      .set('Content-Type', 'application/json')
      .set('X-Zoho-Webhook-Signature', validSignature)
      .set('X-Correlation-Id', 'corr-wh-sig-1')
      .send(rawBody);
    expect(okRes.status).toBe(200);
    expect(okRes.body.outcome).toBe('PROCESSED');
    expect(okRes.body.correlationId).toBe('corr-wh-sig-1');

    // Duplicate delivery -> DUPLICATE_EVENT without extra Books API calls
    const callCountBeforeDup = fetchMock.mock.calls.length;
    const dupRes = await testApp
      .post('/api/webhooks/zoho-books?source=zoho_books&region=ae')
      .set('Content-Type', 'application/json')
      .set('X-Zoho-Webhook-Signature', validSignature)
      .send(rawBody);
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.outcome).toBe('DUPLICATE_EVENT');
    expect(fetchMock.mock.calls.length).toBe(callCountBeforeDup);

    // Unauthenticated reconcile endpoint -> 401
    const unauthRec = await testApp.post('/api/webhooks/reconcile/zoho-books').send({});
    expect(unauthRec.status).toBe(401);
  });

  it('2. does not trust webhook payload blindly, handles partial -> full payment -> payment reversal/deletion, and syncs only CRM integration fields', async () => {
    const repo = createInMemoryReverseSyncRepo();
    const apiLogs: Array<Record<string, unknown>> = [];
    const crmUpdates: Array<Record<string, unknown>> = [];

    let remoteInvStatus = 'partially_paid';
    let remoteInvBalance = 43000;
    let remoteInvPayments: Array<Record<string, unknown>> = [
      { payment_id: '12406000000006195', payment_number: '1', amount: 20000 },
    ];
    let payment20kExists = true;
    let payment43kExists = false;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);

      if (target.includes('/books/v3/invoices?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoices: [
              {
                invoice_id: '12406000000006180',
                invoice_number: 'INV-000001',
                salesorder_id: '12406000000006171',
                customer_id: '12406000000009002',
                status: remoteInvStatus,
                total: 63000,
                balance: remoteInvBalance,
                due_date: '2026-11-28',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/invoices/12406000000006180')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: remoteInvStatus,
              total: 63000,
              balance: remoteInvBalance,
              due_date: '2026-11-28',
              last_modified_time: '2026-11-28T13:45:00Z',
              payments: remoteInvPayments,
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments?')) {
        const list: Array<Record<string, unknown>> = [];
        if (payment20kExists) {
          list.push({
            payment_id: '12406000000006195',
            payment_number: '1',
            customer_id: '12406000000009002',
            amount: 20000,
            unused_amount: 0,
            date: '2026-11-28',
            invoices: [{ invoice_id: '12406000000006180', amount_applied: 20000 }],
          });
        }
        if (payment43kExists) {
          list.push({
            payment_id: '12406000000006250',
            payment_number: '2',
            customer_id: '12406000000009002',
            amount: 43000,
            unused_amount: 0,
            date: '2026-11-28',
            invoices: [{ invoice_id: '12406000000006180', amount_applied: 43000 }],
          });
        }
        return new Response(
          JSON.stringify({ code: 0, message: 'success', customerpayments: list }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments/12406000000006195')) {
        if (!payment20kExists) {
          return new Response(
            JSON.stringify({ code: 1002, message: 'Payment does not exist.' }),
            { status: 404 }
          );
        }
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: '12406000000006195',
              payment_number: '1',
              customer_id: '12406000000009002',
              payment_mode: 'others',
              amount: 20000,
              unused_amount: 0,
              date: '2026-11-28',
              reference_number: '8626000000268001-06180-PAY-1',
              invoices: [{ invoice_id: '12406000000006180', amount_applied: 20000 }],
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments/12406000000006250')) {
        if (!payment43kExists) {
          return new Response(
            JSON.stringify({ code: 1002, message: 'Payment does not exist.' }),
            { status: 404 }
          );
        }
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: '12406000000006250',
              payment_number: '2',
              customer_id: '12406000000009002',
              payment_mode: 'banktransfer',
              amount: 43000,
              unused_amount: 0,
              date: '2026-11-28',
              invoices: [{ invoice_id: '12406000000006180', amount_applied: 43000 }],
            },
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT' && target.endsWith('/crm/v7/Deals/8626000000268001')) {
        const body = JSON.parse(String(init.body)) as { data: Array<Record<string, unknown>> };
        crmUpdates.push(body.data[0]);
        return new Response(JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success' }] }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        apiLogs.push(entry as unknown as Record<string, unknown>);
      },
    };

    const service = createBooksReverseSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      repository: repo,
      now: () => new Date('2026-11-28T13:50:00.000Z'),
    });

    // Step A: Misleading webhook payload claims amount 999999 -> service fetches authoritative Books 20,000 & 43,000 balance
    const partialBody = {
      event_type: 'payment.created',
      event_id: 'wh_pay_partial_1',
      payment: {
        payment_id: '12406000000006195',
        customer_id: '12406000000009002',
        amount: 999999,
        invoices: [{ invoice_id: '12406000000006180', amount_applied: 999999 }],
      },
    };
    const res1 = await service.handleBooksWebhook({
      headers: {},
      query: {},
      body: partialBody,
      rawBody: JSON.stringify(partialBody),
      verifySignature: false,
      correlationId: 'corr-rev-partial',
    });

    expect(res1.outcome).toBe('PROCESSED');
    expect(res1.crmSynced).toBe(true);
    expect(res1.metrics).toMatchObject({
      totalInvoiced: '63000.00',
      totalCollected: '20000.00',
      unpaidInvoicedAmount: '43000.00',
      collectedPercentage: '15.87',
    });
    expect(repo.invoices[0].status).toBe(InvoiceStatus.PARTIALLY_PAID);
    expect(repo.invoices[0].balanceDue.toFixed(2)).toBe('43000.00');
    expect(repo.deal.milestones[0].invoiceStatus).toBe(MilestoneInvoiceStatus.PARTIALLY_PAID);
    expect(crmUpdates[0].Deal_Name).toBeUndefined();
    expect(crmUpdates[0].Stage).toBeUndefined();
    expect(crmUpdates[0].Amount).toBeUndefined();

    // Step B: Remaining AED 43,000 payment webhook -> Invoice PAID, Milestone PAID, next_due_date moves to Go-live
    payment43kExists = true;
    remoteInvStatus = 'paid';
    remoteInvBalance = 0;
    remoteInvPayments = [
      { payment_id: '12406000000006195', payment_number: '1', amount: 20000 },
      { payment_id: '12406000000006250', payment_number: '2', amount: 43000 },
    ];
    const fullBody = {
      event_type: 'payment.created',
      event_id: 'wh_pay_full_2',
      payment: {
        payment_id: '12406000000006250',
        invoices: [{ invoice_id: '12406000000006180', amount_applied: 43000 }],
      },
    };
    const res2 = await service.handleBooksWebhook({
      headers: {},
      query: {},
      body: fullBody,
      rawBody: JSON.stringify(fullBody),
      verifySignature: false,
    });

    expect(res2.outcome).toBe('PROCESSED');
    expect(res2.metrics?.totalCollected).toBe('63000.00');
    expect(res2.metrics?.unpaidInvoicedAmount).toBe('0.00');
    expect(res2.metrics?.nextDueDate).toBe('2026-12-15');
    expect(repo.invoices[0].status).toBe(InvoiceStatus.PAID);
    expect(repo.deal.milestones[0].invoiceStatus).toBe(MilestoneInvoiceStatus.PAID);

    // Step C: Payment 43k deleted/reversed in Zoho Books -> Invoice reverts to PARTIALLY_PAID (43k balance due)
    payment43kExists = false;
    remoteInvStatus = 'partially_paid';
    remoteInvBalance = 43000;
    remoteInvPayments = [{ payment_id: '12406000000006195', payment_number: '1', amount: 20000 }];

    const delPayBody = {
      event_type: 'payment.deleted',
      event_id: 'wh_pay_del_3',
      payment: {
        payment_id: '12406000000006250',
        invoices: [{ invoice_id: '12406000000006180', amount_applied: 43000 }],
        deleted_time: '2026-11-28T14:00:00Z',
      },
    };
    const res3 = await service.handleBooksWebhook({
      headers: {},
      query: {},
      body: delPayBody,
      rawBody: JSON.stringify(delPayBody),
      verifySignature: false,
    });

    expect(res3.outcome).toBe('PROCESSED');
    expect(repo.paymentsByZohoId.get('12406000000006250')?.status).toBe(PaymentStatus.VOID);
    expect(repo.invoices[0].status).toBe(InvoiceStatus.PARTIALLY_PAID);
    expect(repo.invoices[0].balanceDue.toFixed(2)).toBe('43000.00');
    expect(res3.metrics?.totalCollected).toBe('20000.00');
    expect(res3.metrics?.unpaidInvoicedAmount).toBe('43000.00');
    expect(JSON.stringify(apiLogs)).not.toContain('super-secret-oauth-token');
  });

  it('3. ignores stale out-of-order events, handles invoice void and deletion without resurrection, and recovers missed/failed events via scheduled reconciliation', async () => {
    const repo = createInMemoryReverseSyncRepo();
    let failFirstWebhookLookup = true;
    let inv1Deleted = false;
    let inv2CreatedOutOfBand = false;
    let inv2Paid = false;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);

      if (failFirstWebhookLookup && target.includes('/books/v3/invoices/')) {
        return new Response(
          JSON.stringify({ code: 500, message: 'Temporary error with access_token=leaked-secret-xyz' }),
          { status: 503 }
        );
      }

      if (target.includes('/books/v3/invoices?')) {
        const list: Array<Record<string, unknown>> = [];
        if (!inv1Deleted) {
          list.push({
            invoice_id: '12406000000006180',
            invoice_number: 'INV-000001',
            salesorder_id: '12406000000006171',
            customer_id: '12406000000009002',
            status: 'void',
            total: 63000,
            balance: 0,
          });
        }
        if (inv2CreatedOutOfBand) {
          list.push({
            invoice_id: '12406000000007777',
            invoice_number: 'INV-000002',
            reference_number: '8626000000268001-SIGNING',
            salesorder_id: '12406000000006171',
            customer_id: '12406000000009002',
            status: inv2Paid ? 'paid' : 'sent',
            total: 63000,
            balance: inv2Paid ? 0 : 63000,
            due_date: '2026-11-30',
          });
        }
        return new Response(JSON.stringify({ code: 0, message: 'success', invoices: list }), {
          status: 200,
        });
      }

      if (target.includes('/books/v3/invoices/12406000000006180')) {
        if (inv1Deleted) {
          return new Response(
            JSON.stringify({ code: 1002, message: 'Invoice does not exist.' }),
            { status: 404 }
          );
        }
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'void',
              total: 63000,
              balance: 0,
              payments: [],
            },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/books/v3/invoices/12406000000007777')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000007777',
              invoice_number: 'INV-000002',
              reference_number: '8626000000268001-SIGNING',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: inv2Paid ? 'paid' : 'sent',
              total: 63000,
              balance: inv2Paid ? 0 : 63000,
              due_date: '2026-11-30',
              payments: inv2Paid ? [{ payment_id: '12406000000008888', amount: 63000 }] : [],
            },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/books/v3/customerpayments?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            customerpayments: inv2Paid
              ? [
                  {
                    payment_id: '12406000000008888',
                    payment_number: '3',
                    customer_id: '12406000000009002',
                    amount: 63000,
                    unused_amount: 0,
                    invoices: [{ invoice_id: '12406000000007777', amount_applied: 63000 }],
                  },
                ]
              : [],
          }),
          { status: 200 }
        );
      }

      if (target.includes('/books/v3/customerpayments/12406000000008888')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: '12406000000008888',
              payment_number: '3',
              customer_id: '12406000000009002',
              amount: 63000,
              unused_amount: 0,
              date: '2026-11-28',
              invoices: [{ invoice_id: '12406000000007777', amount_applied: 63000 }],
            },
          }),
          { status: 200 }
        );
      }

      if (target.includes('/crm/v7/Deals/8626000000268001') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '8626000000268001',
                Integration_Status: 'synced',
                Zoho_sales_order_id: '12406000000006171',
                Sales_Order_Total: 126000,
                total_invoiced: 0,
                Total_Collected: 0,
                Unpaid_Invoiced_Amount: 0,
                Uninvoiced_Amount: 126000,
                Overdue_Amount: 0,
                Invoiced_Percentage: 0,
                Collected_Percentage: 0,
                next_due_date: '2026-12-15',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (init?.method === 'PUT' && target.endsWith('/crm/v7/Deals/8626000000268001')) {
        return new Response(JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success' }] }), {
          status: 200,
        });
      }

      throw new Error(`Unexpected URL: ${target}`);
    });

    const service = createBooksReverseSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      repository: repo,
      sleep: async () => {},
    });

    // 1. Failing webhook records FAILED IntegrationEvent with sanitized lastError
    const voidBody = {
      event_type: 'invoice.voided',
      event_id: 'wh_inv_void_1',
      invoice: {
        invoice_id: '12406000000006180',
        status: 'void',
        last_modified_time: '2026-11-28T15:00:00Z',
      },
    };
    await expect(
      service.handleBooksWebhook({
        headers: {},
        query: {},
        body: voidBody,
        rawBody: JSON.stringify(voidBody),
        verifySignature: false,
      })
    ).rejects.toThrow();

    const failedEvt = repo.integrationEvents.get('books-webhook:ext:wh_inv_void_1');
    expect(failedEvt?.status).toBe(IntegrationEventStatus.FAILED);
    expect(failedEvt?.lastError).not.toContain('leaked-secret-xyz');

    // 2. Recover via scheduled reconciliation -> failed event retried & processed -> VOID recorded
    failFirstWebhookLookup = false;
    const recAfterVoid = await service.runScheduledReconciliation({ dryRun: false });
    expect(recAfterVoid.retriedWebhookEvents).toBe(1);
    expect(repo.invoices[0].status).toBe(InvoiceStatus.VOID);
    expect(repo.deal.milestones[0].invoiceStatus).toBe(MilestoneInvoiceStatus.VOID);
    expect(repo.integrationEvents.get('books-webhook:ext:wh_inv_void_1')?.status).toBe(
      IntegrationEventStatus.PROCESSED
    );

    // 3. Stale delayed webhook with older timestamp (14:00Z < 15:00Z) is rejected as STALE_EVENT
    const staleBody = {
      event_type: 'invoice.sent',
      event_id: 'wh_inv_stale_0',
      invoice: {
        invoice_id: '12406000000006180',
        status: 'sent',
        last_modified_time: '2026-11-28T14:00:00Z',
      },
    };
    const staleRes = await service.handleBooksWebhook({
      headers: {},
      query: {},
      body: staleBody,
      rawBody: JSON.stringify(staleBody),
      verifySignature: false,
    });
    expect(staleRes.outcome).toBe('STALE_EVENT');
    expect(repo.invoices[0].status).toBe(InvoiceStatus.VOID);

    // 4. Delete webhook (404 / code 1002) + subsequent delayed update never resurrects deleted invoice
    inv1Deleted = true;
    const delBody = {
      event_type: 'invoice.deleted',
      event_id: 'wh_inv_del_1',
      invoice: {
        invoice_id: '12406000000006180',
        deleted_time: '2026-11-28T16:00:00Z',
      },
    };
    const delRes = await service.handleBooksWebhook({
      headers: {},
      query: {},
      body: delBody,
      rawBody: JSON.stringify(delBody),
      verifySignature: false,
    });
    expect(delRes.outcome).toBe('PROCESSED');
    expect(repo.invoices[0].status).toBe(InvoiceStatus.DELETED);

    const lateUpdateBody = {
      event_type: 'invoice.updated',
      event_id: 'wh_inv_late_no_ts',
      invoice: { invoice_id: '12406000000006180', status: 'sent' },
    };
    const lateRes = await service.handleBooksWebhook({
      headers: {},
      query: {},
      body: lateUpdateBody,
      rawBody: JSON.stringify(lateUpdateBody),
      verifySignature: false,
    });
    expect(lateRes.outcome).toBe('STALE_EVENT');
    expect(repo.invoices[0].status).toBe(InvoiceStatus.DELETED);

    // 5. Missed out-of-band invoice + full payment detected via dry-run and repaired on live reconcile
    inv2CreatedOutOfBand = true;
    inv2Paid = true;

    const dryRec = await service.runScheduledReconciliation({ dryRun: true });
    expect(dryRec.dealsChanged).toBe(1);
    expect(dryRec.crmUpdatesPerformed).toBe(0);
    expect(repo.invoices.some((i) => i.zohoInvoiceId === '12406000000007777')).toBe(false);

    const liveRec = await service.runScheduledReconciliation({ dryRun: false });
    expect(liveRec.dealsChanged).toBe(1);
    expect(liveRec.crmUpdatesPerformed).toBe(1);
    const inv2 = repo.invoices.find((i) => i.zohoInvoiceId === '12406000000007777');
    expect(inv2?.status).toBe(InvoiceStatus.PAID);
    expect(repo.deal.milestones[0].invoiceStatus).toBe(MilestoneInvoiceStatus.PAID);
    expect(liveRec.dealResults[0].metrics.totalCollected).toBe('63000.00');

    // 6. CLI defaults to dry-run
    expect(parseReconcileBooksCliArgs([], {})).toEqual({ dryRun: true });
    expect(parseReconcileBooksCliArgs(['--execute', '--deal', '8626000000268001'], {})).toEqual({
      dryRun: false,
      crmDealId: '8626000000268001',
    });
  });

  it('4. booksClient.listCustomerPayments supports documented customer_payments and backward-compatible customerpayments without list allocations', async () => {
    let callIdx = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            customer_payments: [
              {
                payment_id: 'PAY_DOC_1',
                payment_number: '1',
                customer_id: 'CUST_1',
                amount: 20000,
                unused_amount: 0,
                date: '2026-11-28',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'success',
          customerpayments: [
            {
              payment_id: 'PAY_LEGACY_1',
              payment_number: '2',
              customer_id: 'CUST_1',
              amount: 5000,
              unused_amount: 0,
            },
          ],
        }),
        { status: 200 }
      );
    });

    const books = createBooksClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: fetchMock,
      apiLogWriter: { async write() {} },
    });

    const docRes = await books.listCustomerPayments({ customerId: 'CUST_1' });
    expect(docRes.data).toHaveLength(1);
    expect(docRes.data[0].paymentId).toBe('PAY_DOC_1');
    expect(docRes.data[0].invoices).toEqual([]);

    const legacyRes = await books.listCustomerPayments({ customerId: 'CUST_1' });
    expect(legacyRes.data).toHaveLength(1);
    expect(legacyRes.data[0].paymentId).toBe('PAY_LEGACY_1');
  });

  it('5. reconciles customer_payments lacking list allocations by fetching payment details, allocates cleanly, ignores other-deal/other-customer payments, and stays idempotent', async () => {
    const repo = createInMemoryReverseSyncRepo();
    let crmPutCount = 0;
    let lastCrmPayload: Record<string, unknown> | undefined;
    const detailCalls: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/invoices?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoices: [
              {
                invoice_id: '12406000000006180',
                invoice_number: 'INV-000001',
                salesorder_id: '12406000000006171',
                customer_id: '12406000000009002',
                status: 'partially_paid',
                total: 63000,
                balance: 43000,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/invoices/12406000000006180')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'partially_paid',
              total: 63000,
              balance: 43000,
              due_date: '2026-12-15',
              // Deliberately omit `payments` array on invoice GET too so discovery relies strictly on customer_payments list -> payment detail
              payments: [],
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            // Documented Zoho Books `customer_payments` key, WITHOUT `invoices` allocations on list summaries
            customer_payments: [
              {
                payment_id: '12406000000006195',
                payment_number: '1',
                customer_id: '12406000000009002',
                amount: 20000,
                unused_amount: 0,
                date: '2026-11-28',
              },
              {
                payment_id: 'PAY_OTHER_DEAL',
                payment_number: '2',
                customer_id: '12406000000009002',
                amount: 15000,
                unused_amount: 0,
                date: '2026-11-28',
              },
              {
                payment_id: 'PAY_WRONG_CUSTOMER',
                payment_number: '99',
                customer_id: 'OTHER_CUST_999',
                amount: 9000,
                unused_amount: 0,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments/12406000000006195')) {
        detailCalls.push('12406000000006195');
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: '12406000000006195',
              payment_number: '1',
              customer_id: '12406000000009002',
              payment_mode: 'banktransfer',
              amount: 20000,
              unused_amount: 0,
              date: '2026-11-28',
              invoices: [
                {
                  invoice_id: '12406000000006180',
                  invoice_number: 'INV-000001',
                  amount_applied: 20000,
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes('/books/v3/customerpayments/PAY_OTHER_DEAL')) {
        detailCalls.push('PAY_OTHER_DEAL');
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: 'PAY_OTHER_DEAL',
              payment_number: '2',
              customer_id: '12406000000009002',
              amount: 15000,
              unused_amount: 0,
              invoices: [
                {
                  invoice_id: 'INV_UNTRACKED_OTHER_DEAL',
                  amount_applied: 15000,
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes('/crm/v7/Deals/8626000000268001') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '8626000000268001',
                Stage: 'Closed Won',
                Amount: 120000,
                Integration_Status: 'synced',
                Zoho_sales_order_id: '12406000000006171',
                Sales_Order_Total: 126000,
                total_invoiced: 63000,
                Total_Collected: Number(
                  repo.invoices[0]?.paymentAllocations.reduce(
                    (s, a) => s + Number(a.allocatedAmount),
                    0
                  ) ?? 0
                ),
                Unpaid_Invoiced_Amount: Number(repo.invoices[0]?.balanceDue ?? 63000),
                Uninvoiced_Amount: 63000,
                Overdue_Amount: 0,
                Invoiced_Percentage: 50,
                Collected_Percentage:
                  repo.invoices[0]?.paymentAllocations.length ? 15.87 : 0,
                next_due_date: '2026-12-15',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT' && target.endsWith('/crm/v7/Deals/8626000000268001')) {
        crmPutCount += 1;
        const body = JSON.parse(String(init.body)) as { data: Array<Record<string, unknown>> };
        lastCrmPayload = body.data[0];
        return new Response(JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success' }] }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const service = createBooksReverseSyncService({
      crm: createCrmClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repo,
      now: () => new Date('2026-11-28T16:00:00Z'),
    });

    // First reconciliation discovers customer_payments -> calls getCustomerPaymentById -> applies AED 20,000 allocation
    const first = await service.runScheduledReconciliation({ dryRun: false });
    expect(detailCalls).toEqual(['12406000000006195', 'PAY_OTHER_DEAL']);
    expect(detailCalls).not.toContain('PAY_WRONG_CUSTOMER');
    expect(first.dealsChanged).toBe(1);
    expect(first.crmUpdatesPerformed).toBe(1);
    expect(crmPutCount).toBe(1);

    expect(repo.paymentsByZohoId.has('12406000000006195')).toBe(true);
    expect(repo.paymentsByZohoId.has('PAY_OTHER_DEAL')).toBe(false);
    expect(repo.paymentsByZohoId.has('PAY_WRONG_CUSTOMER')).toBe(false);

    expect(repo.invoices[0].status).toBe(InvoiceStatus.PARTIALLY_PAID);
    expect(repo.invoices[0].balanceDue.toFixed(2)).toBe('43000.00');
    expect(repo.invoices[0].paymentAllocations).toHaveLength(1);
    expect(repo.invoices[0].paymentAllocations[0].allocatedAmount.toFixed(2)).toBe('20000.00');

    expect(first.dealResults[0].metrics.totalCollected).toBe('20000.00');
    expect(first.dealResults[0].metrics.unpaidInvoicedAmount).toBe('43000.00');
    expect(first.dealResults[0].metrics.collectedPercentage).toBe('15.87');
    expect(lastCrmPayload?.Total_Collected).toBe(20000);
    expect(lastCrmPayload?.Unpaid_Invoiced_Amount).toBe(43000);

    // Second reconciliation is completely idempotent (no duplicate allocations, no extra CRM PUT)
    const second = await service.runScheduledReconciliation({ dryRun: false });
    expect(second.dealsChanged).toBe(0);
    expect(second.crmUpdatesPerformed).toBe(0);
    expect(crmPutCount).toBe(1);
    expect(repo.invoices[0].paymentAllocations).toHaveLength(1);
  });

  it('7. parseReconcileBooksCliArgs supports both --deal=<id> and --deal <id> flags cleanly', () => {
    expect(parseReconcileBooksCliArgs([], {})).toEqual({ dryRun: true });
    expect(
      parseReconcileBooksCliArgs(['--dry-run', '--deal=8626000000271003'], {})
    ).toEqual({
      dryRun: true,
      crmDealId: '8626000000271003',
    });
    expect(
      parseReconcileBooksCliArgs(['--execute', '--deal', '8626000000271003'], {})
    ).toEqual({
      dryRun: false,
      crmDealId: '8626000000271003',
    });
    expect(() => parseReconcileBooksCliArgs(['--deal='], {})).toThrow(
      '--deal requires a non-empty value'
    );
  });
});
