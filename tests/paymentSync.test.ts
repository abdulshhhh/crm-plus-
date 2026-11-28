import {
  CustomerMatchStatus,
  DealIntegrationStatus,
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
  type Customer,
  type Deal,
  type Invoice,
  type Milestone,
  type OutboxEvent,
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
  buildPaymentIdempotencyKey,
  createPaymentSyncService,
  parsePaymentOutboxPayload,
  type DealFinancialGraph,
  type PaymentRepository,
} from '../backend/src/modules/payments/paymentSyncService';
import { parseDemoPaymentCliArgs } from '../backend/src/scripts/recordDemoPayment';

function makeTokenProvider(onRefresh?: () => void): TokenProvider {
  return {
    async getValidAccessToken(provider, options) {
      if (options?.forceRefresh && onRefresh) onRefresh();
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

function createInMemoryPaymentRepo(): PaymentRepository & {
  deal: Deal & { customer: Customer; salesOrders: SalesOrder[]; milestones: Milestone[] };
  invoices: Array<Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> }>;
  paymentsByKey: Map<string, Payment>;
  allocationsByKey: Map<string, PaymentAllocation>;
  outboxByKey: Map<string, OutboxEvent>;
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
    matchedAt: new Date(),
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
      dueDate: null,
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
    {
      id: 'ms_3',
      dealId: 'deal_demo_1',
      milestoneType: MilestoneType.FINAL,
      label: 'Final Milestone (20%)',
      sequenceOrder: 3,
      percentage: new Prisma.Decimal('20.00'),
      subtotalAmount: new Prisma.Decimal('24000.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      simulatedVatAmount: new Prisma.Decimal('1200.00'),
      amount: new Prisma.Decimal('25200.00'),
      taxMode: TaxMode.DEMO_SIMULATED_VAT,
      currency: 'AED',
      dueDaysAfterGoLive: 90,
      dueDate: new Date('2027-03-15T00:00:00.000Z'),
      triggerStatus: MilestoneTriggerStatus.PENDING,
      triggeredAt: null,
      invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
      idempotencyKey: 'milestone:170000552713:8626000000268001:FINAL',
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
      issuedAt: new Date('2026-11-28T12:52:59.000Z'),
      dueDate: new Date('2026-11-28T12:52:59.000Z'),
      status: InvoiceStatus.DRAFT,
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

  const paymentsByKey = new Map<string, Payment>();
  const allocationsByKey = new Map<string, PaymentAllocation>();
  const outboxByKey = new Map<string, OutboxEvent>();
  let seq = 1;

  return {
    deal,
    invoices,
    paymentsByKey,
    allocationsByKey,
    outboxByKey,
    async loadDealFinancialGraph(crmDealId): Promise<DealFinancialGraph | null> {
      if (crmDealId !== deal.crmDealId) return null;
      return {
        deal,
        invoices: invoices.map((i) => ({ ...i, paymentAllocations: [...i.paymentAllocations] })),
      };
    },
    async findOutboxByIdempotencyKey(key) {
      return outboxByKey.get(key) ?? null;
    },
    async findPaymentByIdempotencyKey(key) {
      return paymentsByKey.get(key) ?? null;
    },
    async acquirePaymentLease(input) {
      const existingOutbox = outboxByKey.get(input.idempotencyKey) ?? null;
      const existingPayment = paymentsByKey.get(input.idempotencyKey) ?? null;
      const existingAllocation = existingPayment
        ? Array.from(allocationsByKey.values()).find(
            (a) => a.paymentId === existingPayment.id && a.invoiceId === input.invoiceId
          ) ?? null
        : null;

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
          existingPayment,
          existingAllocation,
        };
      }

      const previousPayload = parsePaymentOutboxPayload(existingOutbox?.payload);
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
        crmDealId: input.crmDealId,
        dealId: input.dealId,
        invoiceId: input.invoiceId,
        zohoInvoiceId: input.zohoInvoiceId,
        zohoContactId: input.zohoContactId,
        organizationId: input.organizationId,
        idempotencyKey: input.idempotencyKey,
        referenceNumber: input.referenceNumber,
        paymentSequence: input.paymentSequence,
        amount: input.amount,
        initialCorrelationId,
        lastCorrelationId: input.correlationId,
      };

      const lockExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);
      const row: OutboxEvent = {
        id: existingOutbox?.id ?? `outbox_${seq++}`,
        aggregateType: 'Payment',
        aggregateId: input.zohoInvoiceId,
        eventType: 'ZOHO_BOOKS_CUSTOMER_PAYMENT_CREATE',
        idempotencyKey: input.idempotencyKey,
        correlationId: initialCorrelationId,
        payload: nextPayload as unknown as Prisma.JsonValue,
        status: OutboxEventStatus.PROCESSING,
        attempts: existingOutbox?.attempts ?? 0,
        maxAttempts: input.maxAttempts,
        nextRetryAt: null,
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
        existingPayment,
        existingAllocation,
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
    async updateLocalInvoiceStatus(invoiceId, status) {
      const inv = invoices.find((i) => i.id === invoiceId);
      if (inv) inv.status = status;
    },
    async persistPaymentAndAllocation(data) {
      const now = new Date();
      const existingPay = paymentsByKey.get(data.paymentIdempotencyKey);
      const payment: Payment = {
        id: existingPay?.id ?? `pay_${seq++}`,
        zohoPaymentId: data.zohoPaymentId,
        zohoPaymentNumber: data.zohoPaymentNumber,
        customerId: data.customerId,
        amount: data.amount,
        unallocatedAmount: data.unallocatedAmount,
        currency: data.currency,
        paymentDate: data.paymentDate,
        paymentMode: data.paymentMode,
        referenceNumber: data.referenceNumber,
        status: PaymentStatus.ALLOCATED,
        idempotencyKey: data.paymentIdempotencyKey,
        voidedAt: null,
        lastError: null,
        createdAt: existingPay?.createdAt ?? now,
        updatedAt: now,
      };
      paymentsByKey.set(data.paymentIdempotencyKey, payment);

      const existingAlloc = allocationsByKey.get(data.allocationIdempotencyKey);
      const allocation: PaymentAllocation = {
        id: existingAlloc?.id ?? `alloc_${seq++}`,
        paymentId: payment.id,
        invoiceId: data.invoiceId,
        allocatedAmount: data.amount,
        currency: data.currency,
        allocatedAt: data.paymentDate,
        idempotencyKey: data.allocationIdempotencyKey,
        createdAt: existingAlloc?.createdAt ?? now,
        updatedAt: now,
      };
      allocationsByKey.set(data.allocationIdempotencyKey, allocation);

      const inv = invoices.find((i) => i.id === data.invoiceId)!;
      inv.balanceDue = data.newInvoiceBalanceDue;
      inv.status = data.newInvoiceStatus;
      if (!inv.paymentAllocations.some((a) => a.id === allocation.id)) {
        inv.paymentAllocations.push({ ...allocation, payment });
      }

      if (data.milestoneId && data.newMilestoneInvoiceStatus) {
        const ms = deal.milestones.find((m) => m.id === data.milestoneId);
        if (ms) ms.invoiceStatus = data.newMilestoneInvoiceStatus;
      }

      return { payment, allocation };
    },
  };
}

describe('Payment Recording and CRM Deal Sync (Task 014)', () => {
  it('1. plans AED 20,000 partial payment in dry-run, then records payment + allocation, updates balance to AED 43,000, and updates only CRM integration fields', async () => {
    const repo = createInMemoryPaymentRepo();
    const apiLogs: unknown[] = [];
    let invStatus = 'draft';
    let invBalance = 63000;
    let markedSentCalls = 0;
    let paymentPostCount = 0;
    let capturedPaymentBody: Record<string, unknown> | undefined;
    let capturedCrmUpdateBody: Record<string, unknown> | undefined;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/invoices/12406000000006180/status/sent')) {
        markedSentCalls += 1;
        invStatus = 'sent';
        return new Response(JSON.stringify({ code: 0, message: 'Marked sent.' }), { status: 200 });
      }
      if (target.includes('/books/v3/invoices/12406000000006180')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              customer_id: '12406000000009002',
              salesorder_id: '12406000000006171',
              status: invStatus,
              total: 63000,
              balance: invBalance,
            },
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'POST' && target.includes('/books/v3/customerpayments?')) {
        paymentPostCount += 1;
        capturedPaymentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        invBalance = 43000;
        invStatus = 'partially_paid';
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'The payment has been recorded.',
            payment: {
              payment_id: '12406000000012001',
              payment_number: '1',
              customer_id: '12406000000009002',
              payment_mode: 'others',
              amount: 20000,
              unused_amount: 0,
              date: '2026-11-28',
              reference_number: capturedPaymentBody.reference_number,
              invoices: [{ invoice_id: '12406000000006180', amount_applied: 20000, balance: 43000 }],
            },
          }),
          { status: 201 }
        );
      }
      if (init?.method === 'GET' && target.includes('/books/v3/customerpayments/12406000000012001')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: '12406000000012001',
              payment_number: '1',
              customer_id: '12406000000009002',
              payment_mode: 'others',
              amount: 20000,
              unused_amount: 0,
              date: '2026-11-28',
              invoices: [{ invoice_id: '12406000000006180', amount_applied: 20000, balance: 43000 }],
            },
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT' && target.endsWith('/crm/v7/Deals/8626000000268001')) {
        const body = JSON.parse(String(init.body)) as { data: Array<Record<string, unknown>> };
        capturedCrmUpdateBody = body.data[0];
        return new Response(
          JSON.stringify({
            data: [{ code: 'SUCCESS', status: 'success', details: { id: '8626000000268001' } }],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const apiLogWriter: ApiLogWriter = {
      async write(e) {
        apiLogs.push(e);
      },
    };

    const service = createPaymentSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      repository: repo,
      now: () => new Date('2026-11-28T14:25:00.000Z'),
    });

    // Dry-run never mutates DB, Books, or CRM
    const dry = await service.recordInvoicePayment({
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '20000.00',
      dryRun: true,
    });
    expect(dry.outcome).toBe('DRY_RUN_CREATE_PLANNED');
    expect(dry.remainingInvoiceBalance).toBe('43000.00');
    expect(dry.invoiceStatus).toBe(InvoiceStatus.PARTIALLY_PAID);
    expect(dry.plannedPayloadPreview?.requiresMarkInvoiceSent).toBe(true);
    expect(dry.dealMetrics).toMatchObject({
      salesOrderTotal: '126000.00',
      totalInvoiced: '63000.00',
      totalCollected: '20000.00',
      unpaidInvoicedAmount: '43000.00',
      uninvoicedAmount: '63000.00',
      overdueAmount: '0.00',
      invoicedPercentage: '50.00',
      collectedPercentage: '15.87',
      nextDueDate: '2026-11-28',
    });
    expect(repo.paymentsByKey.size).toBe(0);
    expect(paymentPostCount).toBe(0);

    // Live execute
    const live = await service.recordInvoicePayment({
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '20000.00',
      dryRun: false,
      correlationId: 'corr-pay-live-1',
    });

    expect(live.outcome).toBe('CREATED');
    expect(markedSentCalls).toBe(1);
    expect(paymentPostCount).toBe(1);
    expect(live.zohoPaymentId).toBe('12406000000012001');
    expect(live.remainingInvoiceBalance).toBe('43000.00');
    expect(live.invoiceStatus).toBe(InvoiceStatus.PARTIALLY_PAID);
    expect(live.crmDealSynced).toBe(true);

    expect(capturedPaymentBody).toMatchObject({
      customer_id: '12406000000009002',
      payment_mode: 'others',
      amount: 20000,
      date: '2026-11-28',
      invoices: [{ invoice_id: '12406000000006180', amount_applied: 20000 }],
    });

    // Only integration-owned CRM fields updated; CRM-owned fields untouched
    expect(capturedCrmUpdateBody).toEqual({
      Integration_Status: 'synced',
      Zoho_sales_order_id: '12406000000006171',
      Sales_Order_Total: 126000,
      total_invoiced: 63000,
      Total_Collected: 20000,
      Unpaid_Invoiced_Amount: 43000,
      Uninvoiced_Amount: 63000,
      Overdue_Amount: 0,
      Invoiced_Percentage: 50,
      Collected_Percentage: 15.87,
      next_due_date: '2026-11-28',
      last_synced_at: '2026-11-28T14:25:00Z',
    });
    expect(capturedCrmUpdateBody?.Deal_Name).toBeUndefined();
    expect(capturedCrmUpdateBody?.Stage).toBeUndefined();
    expect(capturedCrmUpdateBody?.Amount).toBeUndefined();
    expect(capturedCrmUpdateBody?.Go_live_date).toBeUndefined();

    // DB Payment & PaymentAllocation persisted cleanly
    const key = buildPaymentIdempotencyKey('170000552713', '12406000000006180', 1);
    expect(repo.paymentsByKey.get(key)?.amount.toFixed(2)).toBe('20000.00');
    expect(repo.invoices[0].balanceDue.toFixed(2)).toBe('43000.00');
    expect(repo.deal.milestones[0].invoiceStatus).toBe(MilestoneInvoiceStatus.PARTIALLY_PAID);
    expect(JSON.stringify(apiLogs)).not.toContain('initial-secret-token');
  });

  it('2. handles duplicate execution, concurrent workers, second partial payment, and blocks over-allocation', async () => {
    const repo = createInMemoryPaymentRepo();
    let postCount = 0;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/invoices/12406000000006180')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              customer_id: '12406000000009002',
              status: 'sent',
              total: 63000,
              balance: 63000,
            },
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'POST' && target.includes('/books/v3/customerpayments?')) {
        postCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        const body = JSON.parse(String(init.body)) as { amount: number };
        const id = `pay_zoho_${postCount}`;
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'recorded',
            payment: {
              payment_id: id,
              payment_number: String(postCount),
              customer_id: '12406000000009002',
              amount: body.amount,
              unused_amount: 0,
              invoices: [{ invoice_id: '12406000000006180', amount_applied: body.amount }],
            },
          }),
          { status: 201 }
        );
      }
      if (init?.method === 'GET' && target.includes('/books/v3/customerpayments/pay_zoho_')) {
        const payId = target.split('/books/v3/customerpayments/')[1].split('?')[0];
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: payId,
              payment_number: payId.endsWith('_1') ? '1' : '2',
              customer_id: '12406000000009002',
              amount: payId.endsWith('_1') ? 20000 : 43000,
              unused_amount: 0,
            },
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT' && target.endsWith('/crm/v7/Deals/8626000000268001')) {
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: '8626000000268001' } }] }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const crm = createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } });
    const books = createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } });

    const w1 = createPaymentSyncService({
      crm,
      books,
      repository: repo,
      workerId: 'pay-w1',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
    });
    const w2 = createPaymentSyncService({
      crm,
      books,
      repository: repo,
      workerId: 'pay-w2',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
    });

    const [a, b] = await Promise.all([
      w1.recordInvoicePayment({ crmDealId: '8626000000268001', zohoInvoiceId: '12406000000006180', amount: '20000.00' }),
      w2.recordInvoicePayment({ crmDealId: '8626000000268001', zohoInvoiceId: '12406000000006180', amount: '20000.00' }),
    ]);
    expect(postCount).toBe(1);
    expect([a.outcome, b.outcome].sort()).toEqual(['CREATED', 'EXISTING_MAPPING']);

    // Over-allocation check (44,000 > remaining 43,000) -> blocked before Books POST
    const over = await w1.recordInvoicePayment({
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '44000.00',
      paymentSequence: 2,
    });
    expect(over.outcome).toBe('BLOCKED_OVER_ALLOCATION');
    expect(postCount).toBe(1);

    // Remaining AED 43,000 payment succeeds and shifts invoice & milestone to PAID + nextDueDate to Go-live (2026-12-15)
    const pay2 = await w1.recordInvoicePayment({
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '43000.00',
      paymentSequence: 2,
    });
    expect(postCount).toBe(2);
    expect(pay2.outcome).toBe('CREATED');
    expect(pay2.remainingInvoiceBalance).toBe('0.00');
    expect(pay2.invoiceStatus).toBe(InvoiceStatus.PAID);
    expect(pay2.dealMetrics?.totalCollected).toBe('63000.00');
    expect(pay2.dealMetrics?.unpaidInvoicedAmount).toBe('0.00');
    expect(pay2.dealMetrics?.collectedPercentage).toBe('50.00');
    expect(pay2.dealMetrics?.nextDueDate).toBe('2026-12-15');
    expect(repo.deal.milestones[0].invoiceStatus).toBe(MilestoneInvoiceStatus.PAID);
  });

  it('3. marks UNKNOWN on payment POST timeout, avoids blind re-POST, reconciles when found, and checks CLI dry-run default', async () => {
    const repo = createInMemoryPaymentRepo();
    let postCount = 0;
    let shouldAppear = false;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/invoices/12406000000006180')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000006180',
              invoice_number: 'INV-000001',
              customer_id: '12406000000009002',
              status: 'sent',
              total: 63000,
              balance: 63000,
            },
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'POST' && target.includes('/books/v3/customerpayments?')) {
        postCount += 1;
        const err = new Error('Socket timeout');
        err.name = 'AbortError';
        throw err;
      }
      if (init?.method === 'GET' && target.includes('/books/v3/customerpayments?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            customerpayments: shouldAppear
              ? [
                  {
                    payment_id: '12406000000012999',
                    payment_number: '99',
                    customer_id: '12406000000009002',
                    amount: 20000,
                    reference_number: '8626000000268001-06180-PAY-1',
                    invoices: [{ invoice_id: '12406000000006180', amount_applied: 20000 }],
                  },
                ]
              : [],
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'GET' && target.includes('/books/v3/customerpayments/12406000000012999')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            payment: {
              payment_id: '12406000000012999',
              payment_number: '99',
              customer_id: '12406000000009002',
              amount: 20000,
              unused_amount: 0,
              reference_number: '8626000000268001-06180-PAY-1',
              invoices: [{ invoice_id: '12406000000006180', amount_applied: 20000 }],
            },
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT' && target.endsWith('/crm/v7/Deals/8626000000268001')) {
        return new Response(
          JSON.stringify({ data: [{ code: 'SUCCESS', status: 'success', details: { id: '8626000000268001' } }] }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const service = createPaymentSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter: { async write() {} } }),
      repository: repo,
      reconciliationMaxAttempts: 2,
      reconciliationDelaysMs: [10],
      sleep: async () => {},
    });

    const first = await service.recordInvoicePayment({
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '20000.00',
    });
    expect(postCount).toBe(1);
    expect(first.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');

    const second = await service.recordInvoicePayment({
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '20000.00',
    });
    expect(postCount).toBe(1);
    expect(second.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');

    shouldAppear = true;
    const reconciled = await service.recordInvoicePayment({
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '20000.00',
    });
    expect(postCount).toBe(1);
    expect(reconciled.outcome).toBe('RECONCILED_AFTER_TIMEOUT');
    expect(reconciled.zohoPaymentId).toBe('12406000000012999');
    expect(reconciled.crmDealSynced).toBe(true);

    expect(parseDemoPaymentCliArgs([], {})).toEqual({
      dryRun: true,
      crmDealId: '8626000000268001',
      zohoInvoiceId: '12406000000006180',
      amount: '20000.00',
      paymentSequence: 1,
    });
    expect(parseDemoPaymentCliArgs(['--execute'], {})).toMatchObject({ dryRun: false });
  });
});
