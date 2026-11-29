import {
  CustomerMatchStatus,
  DealIntegrationStatus,
  InvoiceStatus,
  MilestoneInvoiceStatus,
  MilestoneTriggerStatus,
  MilestoneType,
  OAuthProvider,
  OutboxEventStatus,
  Prisma,
  SalesOrderStatus,
  TaxMode,
  type Customer,
  type Deal,
  type DealProduct,
  type Invoice,
  type Milestone,
  type OutboxEvent,
  type SalesOrder,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import {
  buildInvoiceIdempotencyKey,
  createMilestoneInvoiceService,
  parseMilestoneInvoiceOutboxPayload,
  type DealWithRelations,
  type MilestoneInvoiceRepository,
} from '../backend/src/modules/invoices/milestoneInvoiceService';
import {
  parseScheduledInvoicesCliArgs,
  runScheduledInvoicesCli,
} from '../backend/src/scripts/processScheduledInvoices';
import {
  parseScheduleMilestonesCliArgs,
  runScheduleDemoMilestones,
} from '../backend/src/scripts/scheduleDemoMilestones';
import { parseSigningInvoiceCliArgs } from '../backend/src/scripts/createSigningInvoice';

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

function createInMemoryMilestoneInvoiceRepo(options?: {
  taxMode?: TaxMode;
}): MilestoneInvoiceRepository & {
  deal: DealWithRelations;
  milestonesByKey: Map<string, Milestone>;
  invoicesByKey: Map<string, Invoice>;
  outboxByKey: Map<string, OutboxEvent>;
} {
  const taxMode = options?.taxMode ?? TaxMode.DEMO_SIMULATED_VAT;
  const isSimulated = taxMode === TaxMode.DEMO_SIMULATED_VAT;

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
    taxAmount: new Prisma.Decimal(isSimulated ? '0.00' : '6000.00'),
    simulatedVatAmount: new Prisma.Decimal(isSimulated ? '6000.00' : '0.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode,
    currency: 'AED',
    status: SalesOrderStatus.DRAFT,
    idempotencyKey: 'books-salesorder:170000552713:8626000000268001',
    lastError: null,
    syncedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const dealProduct: DealProduct = {
    id: 'dp_demo_1',
    dealId: 'deal_demo_1',
    productMappingId: 'pm_demo_1',
    crmLineItemId: '8626000000264006',
    crmProductId: 'COMPLY-DEMO-ERP-001',
    productName: 'ERP Implementation Services',
    quantity: new Prisma.Decimal('1'),
    unitPrice: new Prisma.Decimal('120000.00'),
    taxRate: new Prisma.Decimal(isSimulated ? '0.00' : '5.00'),
    lineSubtotal: new Prisma.Decimal('120000.00'),
    lineTaxAmount: new Prisma.Decimal(isSimulated ? '0.00' : '6000.00'),
    simulatedVatAmount: new Prisma.Decimal(isSimulated ? '6000.00' : '0.00'),
    lineTotal: new Prisma.Decimal(isSimulated ? '120000.00' : '126000.00'),
    currency: 'AED',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const milestonesByKey = new Map<string, Milestone>();
  const invoicesByKey = new Map<string, Invoice>();
  const outboxByKey = new Map<string, OutboxEvent>();

  const deal: DealWithRelations = {
    id: 'deal_demo_1',
    crmDealId: '8626000000268001',
    customerId: customer.id,
    title: 'Complyance ERP Implementation — Demo',
    dealValue: new Prisma.Decimal('120000.00'),
    vatRate: new Prisma.Decimal(isSimulated ? '0.00' : '5.00'),
    vatAmount: new Prisma.Decimal(isSimulated ? '0.00' : '6000.00'),
    simulatedVatAmount: new Prisma.Decimal(isSimulated ? '6000.00' : '0.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode,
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
    dealProducts: [dealProduct],
    milestones: [],
  };

  let seq = 1;

  return {
    deal,
    milestonesByKey,
    invoicesByKey,
    outboxByKey,
    async findDealWithRelations(crmDealId) {
      if (crmDealId !== deal.crmDealId) return null;
      return {
        ...deal,
        milestones: Array.from(milestonesByKey.values()).sort(
          (a, b) => a.sequenceOrder - b.sequenceOrder
        ),
      };
    },
    async findInvoiceByIdempotencyKey(idempotencyKey) {
      return invoicesByKey.get(idempotencyKey) ?? null;
    },
    async findOutboxByIdempotencyKey(idempotencyKey) {
      return outboxByKey.get(idempotencyKey) ?? null;
    },
    async findDueScheduledOutboxJobs(now, limit) {
      return Array.from(outboxByKey.values())
        .filter(
          (o) =>
            o.eventType === 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED' &&
            o.status === OutboxEventStatus.PENDING &&
            (o.nextRetryAt === null || o.nextRetryAt.getTime() <= now.getTime())
        )
        .sort((a, b) => (a.nextRetryAt?.getTime() ?? 0) - (b.nextRetryAt?.getTime() ?? 0))
        .slice(0, limit);
    },
    async upsertMilestone(data) {
      const existing = milestonesByKey.get(data.idempotencyKey);
      const now = new Date();
      const row: Milestone = {
        id: existing?.id ?? `ms_${seq++}`,
        dealId: data.dealId,
        milestoneType: data.milestoneType,
        label: data.label,
        sequenceOrder: data.sequenceOrder,
        percentage: data.percentage,
        subtotalAmount: data.subtotalAmount,
        taxAmount: data.taxAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        amount: data.amount,
        taxMode: data.taxMode,
        currency: data.currency,
        dueDaysAfterGoLive: data.dueDaysAfterGoLive,
        dueDate: data.dueDate,
        triggerStatus: existing?.triggerStatus ?? data.triggerStatus,
        triggeredAt: existing?.triggeredAt ?? null,
        invoiceStatus: existing?.invoiceStatus ?? MilestoneInvoiceStatus.NOT_INVOICED,
        idempotencyKey: data.idempotencyKey,
        lastError: existing?.lastError ?? null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      milestonesByKey.set(data.idempotencyKey, row);
      return row;
    },
    async ensureScheduledOutboxJob(data) {
      const existing = outboxByKey.get(data.idempotencyKey);
      if (existing) return existing;
      const now = new Date();
      const row: OutboxEvent = {
        id: `outbox_sched_${seq++}`,
        aggregateType: 'Milestone',
        aggregateId: data.aggregateId,
        eventType: data.eventType,
        idempotencyKey: data.idempotencyKey,
        correlationId: data.correlationId,
        payload: data.payload as unknown as Prisma.JsonValue,
        status: OutboxEventStatus.PENDING,
        attempts: 0,
        maxAttempts: 10,
        nextRetryAt: data.nextRetryAt,
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
        processedAt: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      outboxByKey.set(data.idempotencyKey, row);
      return row;
    },
    async acquireInvoiceLease(input) {
      const existingOutbox = outboxByKey.get(input.idempotencyKey) ?? null;
      const existingInvoice = invoicesByKey.get(input.idempotencyKey) ?? null;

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
          existingInvoice,
        };
      }

      const previousPayload = parseMilestoneInvoiceOutboxPayload(existingOutbox?.payload);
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
        taxMode: input.taxMode,
        crmDealId: input.crmDealId,
        dealId: input.dealId,
        milestoneId: input.milestoneId,
        milestoneType: input.milestoneType,
        zohoSalesOrderId: input.zohoSalesOrderId,
        zohoContactId: input.zohoContactId,
        organizationId: input.organizationId,
        idempotencyKey: input.idempotencyKey,
        referenceNumber: input.referenceNumber,
        initialCorrelationId,
        lastCorrelationId: input.correlationId,
        scheduledFor: input.scheduledFor ? input.scheduledFor.toISOString() : null,
        expectedAmount: input.expectedAmount,
      };

      const lockExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);
      const row: OutboxEvent = {
        id: existingOutbox?.id ?? `outbox_${seq++}`,
        aggregateType: 'Milestone',
        aggregateId: input.milestoneId,
        eventType: input.eventType,
        idempotencyKey: input.idempotencyKey,
        correlationId: initialCorrelationId,
        payload: nextPayload as unknown as Prisma.JsonValue,
        status: OutboxEventStatus.PROCESSING,
        attempts: existingOutbox?.attempts ?? 0,
        maxAttempts: input.maxAttempts,
        nextRetryAt: input.scheduledFor,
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
        existingInvoice,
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
    async upsertInvoice(data) {
      const existing = invoicesByKey.get(data.idempotencyKey);
      const now = new Date();
      const row: Invoice = {
        id: existing?.id ?? `inv_${seq++}`,
        zohoInvoiceId:
          data.zohoInvoiceId !== undefined
            ? data.zohoInvoiceId
            : existing?.zohoInvoiceId ?? null,
        zohoInvoiceNumber:
          data.zohoInvoiceNumber !== undefined
            ? data.zohoInvoiceNumber
            : existing?.zohoInvoiceNumber ?? null,
        salesOrderId: data.salesOrderId,
        milestoneId: data.milestoneId,
        subtotalAmount: data.subtotalAmount,
        taxAmount: data.taxAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        amount: data.amount,
        balanceDue: data.balanceDue,
        taxMode: data.taxMode,
        currency: data.currency,
        issuedAt: data.issuedAt !== undefined ? data.issuedAt : existing?.issuedAt ?? null,
        dueDate: data.dueDate !== undefined ? data.dueDate : existing?.dueDate ?? null,
        status: data.status,
        voidedAt: null,
        voidReason: null,
        deletedAt: null,
        deletedReason: null,
        idempotencyKey: data.idempotencyKey,
        lastError: data.lastError,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      invoicesByKey.set(data.idempotencyKey, row);
      return row;
    },
    async updateMilestoneStatus(milestoneId, data) {
      for (const [key, m] of milestonesByKey.entries()) {
        if (m.id === milestoneId) {
          milestonesByKey.set(key, {
            ...m,
            ...(data.triggerStatus !== undefined ? { triggerStatus: data.triggerStatus } : {}),
            ...(data.triggeredAt !== undefined ? { triggeredAt: data.triggeredAt } : {}),
            invoiceStatus: data.invoiceStatus,
            ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
            updatedAt: new Date(),
          });
        }
      }
    },
    async updateLocalSalesOrderStatus(_salesOrderId, status) {
      deal.salesOrders[0] = {
        ...deal.salesOrders[0],
        status,
        updatedAt: new Date(),
      };
    },
  };
}

function makeBooksSalesOrderJson(status = 'draft') {
  return {
    code: 0,
    message: 'success',
    salesorder: {
      salesorder_id: '12406000000006171',
      salesorder_number: 'SO-00001',
      reference_number: '8626000000268001',
      customer_id: '12406000000009002',
      status,
      currency_code: 'AED',
      sub_total: 126000,
      tax_total: 0,
      total: 126000,
      line_items: [
        {
          line_item_id: '12406000000006176',
          item_id: '12406000000006149',
          name: 'ERP Implementation Services',
          quantity: 1,
          rate: 120000,
          item_total: 120000,
        },
        {
          line_item_id: '12406000000006177',
          item_id: '',
          name: 'Demo-only VAT simulation (not a tax)',
          quantity: 1,
          rate: 6000,
          item_total: 6000,
        },
      ],
    },
  };
}

describe('Milestone Invoice Workflow (Task 013)', () => {
  it('1. plans signing invoice (AED 63,000) in dry-run, schedules Go-live/Final DB jobs on execute, and logs all API calls without secrets', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    const apiLogs: unknown[] = [];
    let soStatus = 'draft';
    let soMarkedOpenCount = 0;
    let invoicePostCount = 0;
    let capturedCreateBody: Record<string, unknown> | undefined;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/salesorders/12406000000006171/status/open')) {
        soMarkedOpenCount += 1;
        soStatus = 'open';
        return new Response(JSON.stringify({ code: 0, message: 'Sales order marked open.' }), {
          status: 200,
        });
      }
      if (target.includes('/books/v3/salesorders/12406000000006171')) {
        return new Response(JSON.stringify(makeBooksSalesOrderJson(soStatus)), { status: 200 });
      }
      if (init?.method === 'POST' && target.includes('/books/v3/invoices?')) {
        invoicePostCount += 1;
        capturedCreateBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'The invoice has been created.',
            invoice: {
              invoice_id: '12406000000011001',
              invoice_number: 'INV-00001',
              reference_number: '8626000000268001-SIGNING',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'draft',
              total: 63000,
            },
          }),
          { status: 201 }
        );
      }
      if (init?.method === 'GET' && target.includes('/books/v3/invoices/12406000000011001')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000011001',
              invoice_number: 'INV-00001',
              reference_number: '8626000000268001-SIGNING',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'draft',
              total: 63000,
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected Books URL: ${target}`);
    });

    const apiLogWriter: ApiLogWriter = {
      async write(entry) {
        apiLogs.push(entry);
      },
    };

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
      }),
      repository: repo,
      now: () => new Date('2026-11-28T13:00:00.000Z'),
    });

    // Dry-run does not mutate DB or Books
    const dry = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'SIGNING',
      dryRun: true,
    });
    expect(dry.outcome).toBe('DRY_RUN_CREATE_PLANNED');
    expect(dry.totalAmount).toBe('63000.00');
    expect(dry.subtotalAmount).toBe('60000.00');
    expect(dry.actualTaxAmount).toBe('0.00');
    expect(dry.simulatedVatAmount).toBe('3000.00');
    expect(dry.plannedPayloadPreview?.requiresSalesOrderMarkOpen).toBe(true);
    expect(repo.milestonesByKey.size).toBe(0);
    expect(repo.invoicesByKey.size).toBe(0);
    expect(invoicePostCount).toBe(0);

    // Execute live signing invoice
    const live = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'SIGNING',
      dryRun: false,
      correlationId: 'corr-signing-exec',
    });

    expect(live.outcome).toBe('CREATED');
    expect(soMarkedOpenCount).toBe(1);
    expect(invoicePostCount).toBe(1);
    expect(live.zohoInvoiceId).toBe('12406000000011001');
    expect(live.zohoInvoiceNumber).toBe('INV-00001');
    expect(capturedCreateBody).toMatchObject({
      customer_id: '12406000000009002',
      salesorder_id: '12406000000006171',
      reference_number: '8626000000268001-SIGNING',
      line_items: [
        {
          salesorder_item_id: '12406000000006176',
          item_id: '12406000000006149',
          quantity: 0.5,
          rate: 120000,
        },
        {
          salesorder_item_id: '12406000000006177',
          name: 'Demo-only VAT simulation (not a tax)',
          product_type: 'service',
          quantity: 0.5,
          rate: 6000,
        },
      ],
    });
    const sentLines = capturedCreateBody!.line_items as Array<Record<string, unknown>>;
    expect(sentLines[0].tax_id).toBeUndefined();
    expect(sentLines[1].tax_id).toBeUndefined();
    expect(sentLines[1].item_id).toBeUndefined();
    expect(String(capturedCreateBody!.notes)).toContain('DEMO-ONLY BILLING SIMULATION');
    expect(String(capturedCreateBody!.terms)).toContain('not statutory UAE VAT and not a UAE Tax Invoice');

    // Verify persistent DB-backed scheduled outbox jobs for Go-live (2026-12-15) & Final (2027-03-15)
    const goLiveOutbox = repo.outboxByKey.get(
      buildInvoiceIdempotencyKey('170000552713', '8626000000268001', 'GO_LIVE')
    )!;
    const finalOutbox = repo.outboxByKey.get(
      buildInvoiceIdempotencyKey('170000552713', '8626000000268001', 'FINAL')
    )!;
    expect(goLiveOutbox.status).toBe(OutboxEventStatus.PENDING);
    expect(goLiveOutbox.nextRetryAt?.toISOString()).toBe('2026-12-15T00:00:00.000Z');
    expect(finalOutbox.status).toBe(OutboxEventStatus.PENDING);
    expect(finalOutbox.nextRetryAt?.toISOString()).toBe('2027-03-15T00:00:00.000Z');

    // Duplicate execution returns EXISTING_MAPPING without another POST
    const duplicate = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'SIGNING',
      dryRun: false,
    });
    expect(duplicate.outcome).toBe('EXISTING_MAPPING');
    expect(invoicePostCount).toBe(1);

    // Security check: API logs contain zero tokens
    expect(apiLogs.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(apiLogs)).not.toContain('initial-secret-token');
  });

  it('2. prevents duplicate invoices across competing concurrent workers', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    let postCount = 0;

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/salesorders/12406000000006171')) {
        return new Response(JSON.stringify(makeBooksSalesOrderJson('open')), { status: 200 });
      }
      if (init?.method === 'POST' && target.includes('/books/v3/invoices?')) {
        postCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'created',
            invoice: {
              invoice_id: '12406000000011222',
              invoice_number: 'INV-00002',
              reference_number: '8626000000268001-SIGNING',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'draft',
              total: 63000,
            },
          }),
          { status: 201 }
        );
      }
      if (init?.method === 'GET' && target.includes('/books/v3/invoices/12406000000011222')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000011222',
              invoice_number: 'INV-00002',
              reference_number: '8626000000268001-SIGNING',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'draft',
              total: 63000,
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const books = createBooksClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: fetchMock,
      apiLogWriter: { async write() {} },
    });

    const w1 = createMilestoneInvoiceService({
      books,
      repository: repo,
      workerId: 'inv-worker-1',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
    });
    const w2 = createMilestoneInvoiceService({
      books,
      repository: repo,
      workerId: 'inv-worker-2',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
    });

    const [r1, r2] = await Promise.all([
      w1.issueMilestoneInvoice({ crmDealId: '8626000000268001', milestoneType: 'SIGNING' }),
      w2.issueMilestoneInvoice({ crmDealId: '8626000000268001', milestoneType: 'SIGNING' }),
    ]);

    expect(postCount).toBe(1);
    expect([r1.outcome, r2.outcome].sort()).toEqual(['CREATED', 'EXISTING_MAPPING']);
    expect(r1.zohoInvoiceId).toBe('12406000000011222');
    expect(r2.zohoInvoiceId).toBe('12406000000011222');
  });

  it('3. persists UNKNOWN on timeout, prevents re-POST, reconciles when invoice appears, and handles 401/429 retries', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    let postCount = 0;
    let shouldAppear = false;
    let refreshed = false;
    let listAttempt = 0;

    const tokenProvider = makeTokenProvider(() => {
      refreshed = true;
    });

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/salesorders/12406000000006171')) {
        return new Response(JSON.stringify(makeBooksSalesOrderJson('open')), { status: 200 });
      }
      if (init?.method === 'POST' && target.includes('/books/v3/invoices?')) {
        postCount += 1;
        const timeoutErr = new Error('Timeout during invoice POST');
        timeoutErr.name = 'AbortError';
        throw timeoutErr;
      }
      if (init?.method === 'GET' && target.includes('/books/v3/invoices?')) {
        listAttempt += 1;
        if (listAttempt === 1) {
          return new Response(JSON.stringify({ code: 57, message: 'Invalid token' }), {
            status: 401,
          });
        }
        if (listAttempt === 2) {
          return new Response(JSON.stringify({ code: 429, message: 'Rate limited' }), {
            status: 429,
            headers: { 'Retry-After': '0' },
          });
        }
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoices: shouldAppear
              ? [
                  {
                    invoice_id: '12406000000011999',
                    invoice_number: 'INV-00009',
                    reference_number: '8626000000268001-SIGNING',
                    salesorder_id: '12406000000006171',
                    customer_id: '12406000000009002',
                    status: 'draft',
                    total: 63000,
                  },
                ]
              : [],
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'GET' && target.includes('/books/v3/invoices/12406000000011999')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000011999',
              invoice_number: 'INV-00009',
              reference_number: '8626000000268001-SIGNING',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'draft',
              total: 63000,
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider,
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
        sleep: async () => {},
      }),
      repository: repo,
      reconciliationMaxAttempts: 2,
      reconciliationDelaysMs: [10],
      sleep: async () => {},
    });

    const first = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'SIGNING',
    });
    expect(refreshed).toBe(true);
    expect(postCount).toBe(1);
    expect(first.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(first.creationOutcome).toBe('UNKNOWN');

    const key = buildInvoiceIdempotencyKey('170000552713', '8626000000268001', 'SIGNING');
    expect(repo.outboxByKey.get(key)?.status).toBe(OutboxEventStatus.PENDING);

    // Retry while still missing in Books -> NEVER re-POSTs
    const second = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'SIGNING',
    });
    expect(postCount).toBe(1);
    expect(second.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');

    // Invoice later surfaces in Books -> reconciles cleanly with still 1 POST total
    shouldAppear = true;
    const third = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'SIGNING',
    });
    expect(postCount).toBe(1);
    expect(third.outcome).toBe('RECONCILED_AFTER_TIMEOUT');
    expect(third.zohoInvoiceId).toBe('12406000000011999');
    expect(repo.outboxByKey.get(key)?.status).toBe(OutboxEventStatus.COMPLETED);
  });

  it('4. schedules and dispatches Go-live (2026-12-15, AED 37,800) and Final (2027-03-15, AED 25,200) via DB jobs, blocking early execution', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    let currentTime = new Date('2026-11-28T13:00:00.000Z');
    const createdByRef = new Map<string, number>();

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.includes('/books/v3/salesorders/12406000000006171')) {
        return new Response(JSON.stringify(makeBooksSalesOrderJson('open')), { status: 200 });
      }
      if (init?.method === 'POST' && target.includes('/books/v3/invoices?')) {
        const body = JSON.parse(String(init.body)) as {
          reference_number: string;
          line_items: Array<{ quantity: number; rate: number }>;
        };
        const total = body.line_items.reduce((sum, li) => sum + li.quantity * li.rate, 0);
        createdByRef.set(body.reference_number, total);
        const invId = `inv_${body.reference_number}`;
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'created',
            invoice: {
              invoice_id: invId,
              invoice_number: `INV-${body.reference_number}`,
              reference_number: body.reference_number,
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'draft',
              total,
            },
          }),
          { status: 201 }
        );
      }
      if (init?.method === 'GET' && target.includes('/books/v3/invoices/inv_')) {
        const idPart = target.split('/books/v3/invoices/')[1].split('?')[0];
        const ref = idPart.replace(/^inv_/, '');
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: idPart,
              invoice_number: `INV-${ref}`,
              reference_number: ref,
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'draft',
              total: createdByRef.get(ref) ?? 0,
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repo,
      now: () => currentTime,
    });

    // 1. Issue signing (AED 63,000) and verify Go-live is blocked before 2026-12-15
    const signing = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'SIGNING',
    });
    expect(signing.outcome).toBe('CREATED');

    const earlyGoLive = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'GO_LIVE',
    });
    expect(earlyGoLive.outcome).toBe('BLOCKED_NOT_DUE');
    expect(earlyGoLive.dueDate).toBe('2026-12-15');

    const nothingDueYet = await service.processDueScheduledInvoices();
    expect(nothingDueYet.dueCount).toBe(0);

    // 2. Advance clock to Go-live due date (2026-12-15) -> only GO_LIVE runs (AED 37,800)
    currentTime = new Date('2026-12-15T00:00:00.000Z');
    const goLiveRun = await service.processDueScheduledInvoices();
    expect(goLiveRun.dueCount).toBe(1);
    expect(goLiveRun.results[0].milestoneType).toBe('GO_LIVE');
    expect(goLiveRun.results[0].outcome).toBe('CREATED');
    expect(goLiveRun.results[0].totalAmount).toBe('37800.00');

    // 3. Advance clock to Final due date (2027-03-15) -> FINAL runs (AED 25,200)
    currentTime = new Date('2027-03-15T00:00:00.000Z');
    const finalRun = await service.processDueScheduledInvoices();
    expect(finalRun.dueCount).toBe(1);
    expect(finalRun.results[0].milestoneType).toBe('FINAL');
    expect(finalRun.results[0].outcome).toBe('CREATED');
    expect(finalRun.results[0].totalAmount).toBe('25200.00');

    // Confirm total across all 3 Zoho Books invoices equals AED 126,000 strictly
    expect(createdByRef.get('8626000000268001-SIGNING')).toBe(63000);
    expect(createdByRef.get('8626000000268001-GO_LIVE')).toBe(37800);
    expect(createdByRef.get('8626000000268001-FINAL')).toBe(25200);
    const totalBilled = Array.from(createdByRef.values()).reduce((a, b) => a + b, 0);
    expect(totalBilled).toBe(126000);

    // CLI defaults to dry-run and requires --execute for writes
    expect(parseSigningInvoiceCliArgs([], {})).toEqual({
      dryRun: true,
      crmDealId: '8626000000268001',
    });
    expect(parseSigningInvoiceCliArgs(['--execute'], {})).toEqual({
      dryRun: false,
      crmDealId: '8626000000268001',
    });
    expect(parseScheduledInvoicesCliArgs([], {})).toEqual({ dryRun: true });
    expect(parseScheduledInvoicesCliArgs(['--execute'], {})).toEqual({ dryRun: false });
    expect(parseScheduledInvoicesCliArgs(['--deal-id=deal_dual_1'], {})).toEqual({
      dryRun: true,
      crmDealId: 'deal_dual_1',
    });
    expect(parseScheduledInvoicesCliArgs(['--deal-id', 'deal_dual_1', '--execute'], {})).toEqual({
      dryRun: false,
      crmDealId: 'deal_dual_1',
    });
    expect(() => parseScheduledInvoicesCliArgs(['--deal-id='], {})).toThrow(
      '--deal-id requires a non-empty value'
    );
  });

  it('5. scheduleMilestonesOnly persists 3 milestones and 2 future outbox jobs with zero Books API or Invoice writes on valid synced deal', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('Zoho Books HTTP request must not be called by scheduleMilestonesOnly');
    });

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repo,
      now: () => new Date('2026-11-28T12:00:00.000Z'),
    });

    const res = await service.scheduleMilestonesOnly({
      crmDealId: '8626000000268001',
      correlationId: 'corr-sched-only-1',
    });

    expect(res.outcome).toBe('SCHEDULED');
    expect(res.creationOutcome).toBe('NOT_ATTEMPTED');
    expect(res.dryRun).toBe(false);
    expect(repo.milestonesByKey.size).toBe(3);
    expect(repo.outboxByKey.size).toBe(2);
    expect(repo.outboxByKey.has(buildInvoiceIdempotencyKey('170000552713', '8626000000268001', 'GO_LIVE'))).toBe(true);
    expect(repo.outboxByKey.has(buildInvoiceIdempotencyKey('170000552713', '8626000000268001', 'FINAL'))).toBe(true);
    expect(repo.invoicesByKey.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    expect(res.scheduledMilestones.map((m) => [m.sequenceOrder, m.milestoneType, m.percentage])).toEqual([
      [1, 'SIGNING', '50.00'],
      [2, 'GO_LIVE', '30.00'],
      [3, 'FINAL', '20.00'],
    ]);
  });

  it('6. scheduleMilestonesOnly repeated execution is idempotent and preserves milestone IDs without duplicate rows', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    const fetchMock = vi.fn<typeof fetch>();

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repo,
    });

    const first = await service.scheduleMilestonesOnly({ crmDealId: '8626000000268001' });
    const firstIds = first.scheduledMilestones.map((m) => m.milestoneId);
    const outboxIdsFirst = Array.from(repo.outboxByKey.values()).map((o) => o.id);

    const second = await service.scheduleMilestonesOnly({ crmDealId: '8626000000268001' });
    const secondIds = second.scheduledMilestones.map((m) => m.milestoneId);
    const outboxIdsSecond = Array.from(repo.outboxByKey.values()).map((o) => o.id);

    expect(repo.milestonesByKey.size).toBe(3);
    expect(repo.outboxByKey.size).toBe(2);
    expect(repo.invoicesByKey.size).toBe(0);
    expect(secondIds).toEqual(firstIds);
    expect(outboxIdsSecond).toEqual(outboxIdsFirst);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('7. scheduleMilestonesOnly returns BLOCKED_PRECONDITION with zero DB writes when Deal is missing', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    const upsertSpy = vi.spyOn(repo, 'upsertMilestone');
    const outboxSpy = vi.spyOn(repo, 'ensureScheduledOutboxJob');
    const fetchMock = vi.fn<typeof fetch>();

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repo,
    });

    const res = await service.scheduleMilestonesOnly({ crmDealId: '9999999999999999' });

    expect(res.outcome).toBe('BLOCKED_PRECONDITION');
    expect(res.creationOutcome).toBe('NOT_ATTEMPTED');
    expect(res.scheduledMilestones).toEqual([]);
    expect(repo.milestonesByKey.size).toBe(0);
    expect(repo.outboxByKey.size).toBe(0);
    expect(repo.invoicesByKey.size).toBe(0);
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(outboxSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('8. scheduleMilestonesOnly returns BLOCKED_PRECONDITION with zero milestone or outbox writes when Deal is unsynced', async () => {
    const repo = createInMemoryMilestoneInvoiceRepo();
    repo.deal.integrationStatus = DealIntegrationStatus.PENDING;
    const upsertSpy = vi.spyOn(repo, 'upsertMilestone');
    const outboxSpy = vi.spyOn(repo, 'ensureScheduledOutboxJob');
    const fetchMock = vi.fn<typeof fetch>();

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repo,
    });

    const res = await service.scheduleMilestonesOnly({ crmDealId: '8626000000268001' });

    expect(res.outcome).toBe('BLOCKED_PRECONDITION');
    expect(res.creationOutcome).toBe('NOT_ATTEMPTED');
    expect(res.blockerReason).toContain('PENDING');
    expect(repo.milestonesByKey.size).toBe(0);
    expect(repo.outboxByKey.size).toBe(0);
    expect(repo.invoicesByKey.size).toBe(0);
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(outboxSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('9. scheduleMilestonesOnly returns BLOCKED_PRECONDITION when Zoho Sales Order or Customer Contact ID is missing', async () => {
    const repoMissingSo = createInMemoryMilestoneInvoiceRepo();
    repoMissingSo.deal.salesOrders = [];
    const fetchMock = vi.fn<typeof fetch>();

    const serviceMissingSo = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repoMissingSo,
    });

    const resNoSo = await serviceMissingSo.scheduleMilestonesOnly({
      crmDealId: '8626000000268001',
    });
    expect(resNoSo.outcome).toBe('BLOCKED_PRECONDITION');
    expect(resNoSo.creationOutcome).toBe('NOT_ATTEMPTED');
    expect(repoMissingSo.milestonesByKey.size).toBe(0);
    expect(repoMissingSo.outboxByKey.size).toBe(0);

    const repoMissingContact = createInMemoryMilestoneInvoiceRepo();
    repoMissingContact.deal.customer.zohoContactId = null;

    const serviceMissingContact = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repoMissingContact,
    });

    const resNoContact = await serviceMissingContact.scheduleMilestonesOnly({
      crmDealId: '8626000000268001',
    });
    expect(resNoContact.outcome).toBe('BLOCKED_PRECONDITION');
    expect(resNoContact.creationOutcome).toBe('NOT_ATTEMPTED');
    expect(repoMissingContact.milestonesByKey.size).toBe(0);
    expect(repoMissingContact.outboxByKey.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('10. scheduleDemoMilestones CLI defaults to non-mutating guard and only calls scheduleMilestonesOnly when --execute is passed', async () => {
    expect(parseScheduleMilestonesCliArgs([], {})).toEqual({
      execute: false,
      crmDealId: '8626000000268001',
    });
    expect(parseScheduleMilestonesCliArgs(['--execute', '--deal-id=8626000000268001'], {})).toEqual({
      execute: true,
      crmDealId: '8626000000268001',
    });

    const scheduleSpy = vi.fn(async () => ({
      outcome: 'SCHEDULED' as const,
      creationOutcome: 'NOT_ATTEMPTED' as const,
      dryRun: false as const,
      correlationId: 'cli-corr-1',
      crmDealId: '8626000000268001',
      dealId: 'deal_demo_1',
      taxMode: 'DEMO_SIMULATED_VAT' as const,
      zohoSalesOrderId: '12406000000006171',
      zohoContactId: '12406000000009002',
      scheduledMilestones: [],
    }));
    const disconnectSpy = vi.fn(async () => {});

    const skipped = await runScheduleDemoMilestones({
      execute: false,
      crmDealId: '8626000000268001',
      service: { scheduleMilestonesOnly: scheduleSpy },
      disconnect: disconnectSpy,
    });
    expect(skipped).toMatchObject({ executed: false, crmDealId: '8626000000268001' });
    expect(scheduleSpy).not.toHaveBeenCalled();
    expect(disconnectSpy).not.toHaveBeenCalled();

    const executed = await runScheduleDemoMilestones({
      execute: true,
      crmDealId: '8626000000268001',
      service: { scheduleMilestonesOnly: scheduleSpy },
      disconnect: disconnectSpy,
    });
    expect(executed).toMatchObject({
      outcome: 'SCHEDULED',
      creationOutcome: 'NOT_ATTEMPTED',
      crmDealId: '8626000000268001',
    });
    expect(scheduleSpy).toHaveBeenCalledTimes(1);
    expect(scheduleSpy).toHaveBeenCalledWith({ crmDealId: '8626000000268001' });
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });

  it('7. processDueScheduledInvoices with crmDealId isolates target dual-invoice deal and never touches unrelated due or original deals', async () => {
    const baseRepo = createInMemoryMilestoneInvoiceRepo();
    const dualCustomer: Customer = {
      ...baseRepo.deal.customer,
      id: 'cust_dual_1',
      name: 'Complyance Dual-Invoice Sandbox LLC',
      companyName: 'Complyance Dual-Invoice Sandbox LLC',
      crmCustomerId: 'acc_dual_1',
      zohoContactId: '12406000000009999',
    };
    const dualSalesOrder: SalesOrder = {
      ...baseRepo.deal.salesOrders[0]!,
      id: 'so_dual_1',
      zohoSalesOrderId: '12406000000099171',
      zohoSalesOrderNumber: 'SO-DUAL-01',
      dealId: 'deal_dual_1',
      idempotencyKey: 'books-salesorder:170000552713:deal_dual_1',
    };
    const dualDeal: DealWithRelations = {
      ...baseRepo.deal,
      id: 'deal_dual_1',
      crmDealId: 'deal_dual_1',
      title: 'Complyance Dual-Invoice Demo — Historical Go-Live',
      customerId: 'cust_dual_1',
      goLiveDate: new Date('2026-11-01T09:00:00+04:00'),
      closedWonAt: new Date('2026-10-15T00:00:00Z'),
      idempotencyKey: 'deal:deal_dual_1',
      customer: dualCustomer,
      salesOrders: [dualSalesOrder],
      milestones: [],
      dealProducts: [],
    };

    const dealsByCrmId = new Map<string, DealWithRelations>([
      ['8626000000268001', baseRepo.deal],
      ['deal_dual_1', dualDeal],
    ]);

    const repo: MilestoneInvoiceRepository = {
      ...baseRepo,
      async findDealWithRelations(crmDealId) {
        const deal = dealsByCrmId.get(crmDealId);
        if (!deal) return null;
        return {
          ...deal,
          milestones: Array.from(baseRepo.milestonesByKey.values()).filter(
            (m) => m.dealId === deal.id
          ),
        };
      },
    };

    // Pre-existing due job for an unrelated deal and future job for 8626000000268001
    await repo.ensureScheduledOutboxJob({
      aggregateId: 'ms_other_due_1',
      eventType: 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED',
      idempotencyKey: 'books-invoice:170000552713:deal_other_due:GO_LIVE',
      correlationId: 'corr-other',
      nextRetryAt: new Date('2026-10-01T00:00:00Z'),
      payload: {
        outcome: 'SCHEDULED',
        taxMode: 'DEMO_SIMULATED_VAT',
        crmDealId: 'deal_other_due',
        dealId: 'deal_other_internal',
        milestoneId: 'ms_other_due_1',
        milestoneType: 'GO_LIVE',
        zohoSalesOrderId: '12406000000088888',
        zohoContactId: '12406000000088887',
        organizationId: '170000552713',
        idempotencyKey: 'books-invoice:170000552713:deal_other_due:GO_LIVE',
        referenceNumber: 'deal_other_due-GO_LIVE',
        initialCorrelationId: 'corr-other',
        lastCorrelationId: 'corr-other',
        scheduledFor: '2026-10-01T00:00:00Z',
        expectedAmount: '37800.00',
      },
    });
    await repo.ensureScheduledOutboxJob({
      aggregateId: 'ms_orig_golive',
      eventType: 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED',
      idempotencyKey: 'books-invoice:170000552713:8626000000268001:GO_LIVE',
      correlationId: 'corr-orig',
      nextRetryAt: new Date('2026-12-15T05:00:00Z'),
      payload: {
        outcome: 'SCHEDULED',
        taxMode: 'DEMO_SIMULATED_VAT',
        crmDealId: '8626000000268001',
        dealId: 'deal_demo_1',
        milestoneId: 'ms_orig_golive',
        milestoneType: 'GO_LIVE',
        zohoSalesOrderId: '12406000000006171',
        zohoContactId: '12406000000009002',
        organizationId: '170000552713',
        idempotencyKey: 'books-invoice:170000552713:8626000000268001:GO_LIVE',
        referenceNumber: '8626000000268001-GO_LIVE',
        initialCorrelationId: 'corr-orig',
        lastCorrelationId: 'corr-orig',
        scheduledFor: '2026-12-15T05:00:00Z',
        expectedAmount: '37800.00',
      },
    });

    const createdInvoices: Array<{
      invoice_id: string;
      invoice_number: string;
      reference_number: string;
      salesorder_id: string;
      customer_id: string;
      status: string;
      currency_code: string;
      total: number;
      balance: number;
      line_items: unknown[];
      payments: unknown[];
    }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (method === 'GET' && url.includes('/books/v3/salesorders/12406000000099171')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            salesorder: {
              salesorder_id: '12406000000099171',
              salesorder_number: 'SO-DUAL-01',
              customer_id: '12406000000009999',
              status: 'open',
              line_items: [
                {
                  line_item_id: 'so_li_dual_1',
                  item_id: '12406000000006149',
                  name: 'ERP Implementation Services',
                  quantity: 1,
                  rate: 120000,
                },
                {
                  line_item_id: 'so_li_dual_2',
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

      if (method === 'GET' && url.includes('/books/v3/invoices?')) {
        return new Response(
          JSON.stringify({ code: 0, message: 'success', invoices: createdInvoices }),
          { status: 200 }
        );
      }

      const invoiceByIdMatch = url.match(/\/books\/v3\/invoices\/([^/?]+)/);
      if (method === 'GET' && invoiceByIdMatch) {
        const found = createdInvoices.find((inv) => inv.invoice_id === invoiceByIdMatch[1]);
        if (found) {
          return new Response(JSON.stringify({ code: 0, message: 'success', invoice: found }), {
            status: 200,
          });
        }
      }

      if (method === 'POST' && url.includes('/books/v3/invoices?')) {
        const body = JSON.parse(String(init?.body)) as {
          reference_number: string;
          salesorder_id: string;
          date: string;
          due_date: string;
        };
        expect(body.salesorder_id).toBe('12406000000099171');
        expect(body.due_date >= body.date).toBe(true);
        if (body.reference_number.endsWith('GO_LIVE')) {
          expect(body.date).toBe('2026-11-29');
          expect(body.due_date).toBe('2026-11-29');
        }
        const idx = createdInvoices.length + 1;
        const invoice = {
          invoice_id: `inv_dual_${idx}`,
          invoice_number: `INV-DUAL-00${idx}`,
          reference_number: body.reference_number,
          salesorder_id: body.salesorder_id,
          customer_id: '12406000000009999',
          status: 'sent',
          currency_code: 'AED',
          total: body.reference_number.endsWith('SIGNING') ? 63000 : 37800,
          balance: body.reference_number.endsWith('SIGNING') ? 63000 : 37800,
          line_items: [],
          payments: [],
        };
        createdInvoices.push(invoice);
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice,
          }),
          { status: 201 }
        );
      }

      throw new Error(`Unexpected Books call: ${method} ${url}`);
    });

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: repo,
      now: () => new Date('2026-11-29T04:00:00.000Z'),
    });

    await service.scheduleMilestonesOnly({ crmDealId: 'deal_dual_1' });
    const signingRes = await service.issueMilestoneInvoice({
      crmDealId: 'deal_dual_1',
      milestoneType: 'SIGNING',
      dryRun: false,
    });
    expect(signingRes.outcome).toBe('CREATED');
    expect(signingRes.zohoSalesOrderId).toBe('12406000000099171');

    const dueDry = await service.processDueScheduledInvoices({
      crmDealId: 'deal_dual_1',
      dryRun: true,
    });
    expect(dueDry.dueCount).toBe(1);
    expect(dueDry.results[0]?.crmDealId).toBe('deal_dual_1');
    expect(dueDry.results[0]?.milestoneType).toBe('GO_LIVE');
    expect(dueDry.results[0]?.outcome).toBe('DRY_RUN_CREATE_PLANNED');
    expect(createdInvoices.map((inv) => inv.reference_number)).toEqual(['deal_dual_1-SIGNING']);

    const dueExec = await service.processDueScheduledInvoices({
      crmDealId: 'deal_dual_1',
      dryRun: false,
    });
    expect(dueExec.dueCount).toBe(1);
    expect(dueExec.results[0]?.crmDealId).toBe('deal_dual_1');
    expect(dueExec.results[0]?.milestoneType).toBe('GO_LIVE');
    expect(dueExec.results[0]?.outcome).toBe('CREATED');
    expect(dueExec.results[0]?.zohoSalesOrderId).toBe('12406000000099171');

    // Both invoices share the exact same Sales Order; unrelated due job & original deal remain untouched
    expect(createdInvoices.map((inv) => inv.reference_number)).toEqual([
      'deal_dual_1-SIGNING',
      'deal_dual_1-GO_LIVE',
    ]);
    expect(
      baseRepo.outboxByKey.get('books-invoice:170000552713:deal_other_due:GO_LIVE')?.status
    ).toBe(OutboxEventStatus.PENDING);
    expect(
      baseRepo.outboxByKey.get('books-invoice:170000552713:8626000000268001:GO_LIVE')?.status
    ).toBe(OutboxEventStatus.PENDING);
    expect(
      baseRepo.outboxByKey.get('books-invoice:170000552713:deal_dual_1:FINAL')?.status
    ).toBe(OutboxEventStatus.PENDING);
  });

  it('8. processDueScheduledInvoices excludes non-PENDING (FAILED/PROCESSING) outbox jobs while preserving future due_date when >= issue date', async () => {
    const baseRepo = createInMemoryMilestoneInvoiceRepo();
    const pastDueKey = 'books-invoice:170000552713:8626000000268001:GO_LIVE';
    const futureFinalKey = 'books-invoice:170000552713:8626000000268001:FINAL';
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';
      if (method === 'GET' && target.includes('/books/v3/salesorders/12406000000006171')) {
        return new Response(JSON.stringify(makeBooksSalesOrderJson('open')), { status: 200 });
      }
      if (method === 'POST' && target.includes('/books/v3/invoices?')) {
        const body = JSON.parse(String(init?.body)) as { date: string; due_date: string };
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: 'inv_future_1',
              invoice_number: 'INV-FUT-1',
              reference_number: '8626000000268001-FINAL',
              salesorder_id: '12406000000006171',
              customer_id: '12406000000009002',
              status: 'sent',
              currency_code: 'AED',
              total: 25200,
              balance: 25200,
              date: body.date,
              due_date: body.due_date,
              line_items: [],
              payments: [],
            },
          }),
          { status: 201 }
        );
      }
      throw new Error(`Unexpected Books call: ${method} ${target}`);
    });

    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write() {} },
      }),
      repository: baseRepo,
      now: () => new Date('2026-12-20T00:00:00.000Z'),
    });

    await service.scheduleMilestonesOnly({ crmDealId: '8626000000268001' });

    // Simulate worker transition of GO_LIVE outbox event to FAILED (e.g. after 400 rejection)
    const goLiveOutbox = baseRepo.outboxByKey.get(pastDueKey)!;
    baseRepo.outboxByKey.set(pastDueKey, {
      ...goLiveOutbox,
      status: OutboxEventStatus.FAILED,
      lastError: 'Simulated 400 rejection',
    });

    const afterFailed = await service.processDueScheduledInvoices({
      crmDealId: '8626000000268001',
      dryRun: true,
    });
    expect(afterFailed.dueCount).toBe(0);
    expect(afterFailed.results).toEqual([]);

    // Also verify PROCESSING outbox state is excluded by findDueScheduledOutboxJobs
    baseRepo.outboxByKey.set(pastDueKey, {
      ...goLiveOutbox,
      status: OutboxEventStatus.PROCESSING,
      lockedBy: 'complyance-worker',
    });
    const afterProcessing = await service.processDueScheduledInvoices({
      crmDealId: '8626000000268001',
      dryRun: false,
    });
    expect(afterProcessing.dueCount).toBe(0);
    expect(afterProcessing.results).toEqual([]);

    // Future FINAL milestone (2027-03-15 >= 2026-12-20) preserves its future due_date unchanged
    const finalDry = await service.issueMilestoneInvoice({
      crmDealId: '8626000000268001',
      milestoneType: 'FINAL',
      dryRun: true,
      allowEarlyExecution: true,
    });
    expect(finalDry.outcome).toBe('DRY_RUN_CREATE_PLANNED');
    expect(finalDry.plannedPayloadPreview?.exactBooksInvoicePayload.date).toBe('2026-12-20');
    expect(finalDry.plannedPayloadPreview?.exactBooksInvoicePayload.due_date).toBe('2027-03-15');
    expect(baseRepo.outboxByKey.get(futureFinalKey)?.status).toBe(OutboxEventStatus.PENDING);
  });

  it('9. deferPastDueAutoDispatch protects past-due V2 milestones from unscoped worker sweeps while allowing explicit --deal-id execution', async () => {
    const baseRepo = createInMemoryMilestoneInvoiceRepo();
    const goLiveKey = buildInvoiceIdempotencyKey('170000552713', '8626000000268001', 'GO_LIVE');

    // Base fixture goLiveDate is 2026-12-15; evaluate as of 2026-12-20 so GO_LIVE is past-due at schedule time
    const service = createMilestoneInvoiceService({
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: vi.fn<typeof fetch>(async () => {
          throw new Error('Must not call Books during deferred setup or skipped unscoped sweep');
        }),
        apiLogWriter: { async write() {} },
      }),
      repository: baseRepo,
      now: () => new Date('2026-12-20T00:00:00.000Z'),
    });

    await service.scheduleMilestonesOnly({
      crmDealId: '8626000000268001',
      deferPastDueAutoDispatch: true,
    });

    const outbox = baseRepo.outboxByKey.get(goLiveKey)!;
    expect(outbox.status).toBe(OutboxEventStatus.PENDING);
    expect((outbox.payload as Record<string, unknown>).manualExecutionOnly).toBe(true);

    // Unscoped worker/cron sweep must skip manualExecutionOnly past-due jobs completely
    const unscopedSweep = await service.processDueScheduledInvoices({ dryRun: true });
    expect(unscopedSweep.dueCount).toBe(0);
    expect(unscopedSweep.results).toEqual([]);

    // Explicit --deal-id execution DOES find it
    const scopedDry = await service.processDueScheduledInvoices({
      crmDealId: '8626000000268001',
      dryRun: true,
    }).catch((err: Error) => err);
    // Dry run calls Books getSalesOrderById (which our mock rejects cleanly after proving filter matched)
    expect(scopedDry).toBeInstanceOf(Error);

    // CLI live execution block without --deal-id
    await expect(
      runScheduledInvoicesCli({
        dryRun: false,
        service: { processDueScheduledInvoices: service.processDueScheduledInvoices },
        disconnect: async () => {},
      })
    ).rejects.toThrow('Safety block: live scheduled invoice execution requires --deal-id=');
  });
});
