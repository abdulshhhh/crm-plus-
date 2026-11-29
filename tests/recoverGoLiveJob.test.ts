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
  createMilestoneInvoiceService,
  type MilestoneInvoiceRepository,
} from '../backend/src/modules/invoices/milestoneInvoiceService';
import {
  createGoLiveOutboxRecoveryRunner,
  TARGET_RECOVERY_JOB,
  type GoLiveRecoveryRepository,
  type LoadedRecoveryRecords,
} from '../backend/src/modules/reconciliation/recoverGoLiveOutboxJob';
import {
  parseRecoverGoLiveCliArgs,
  runRecoverGoLiveCli,
} from '../backend/src/scripts/recoverDualInvoiceGoLiveJob';

function makeTokenProvider(): TokenProvider {
  return {
    async getValidAccessToken(provider) {
      return {
        connectionId: 'conn_books_1',
        provider,
        accessToken: 'books-secret-token',
        organizationId: '170000552713',
        region: 'ae',
        apiBaseUrl: 'https://www.zohoapis.ae/books/v3',
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        refreshed: false,
      };
    },
  };
}

function createFixtureRecords(): {
  outbox: OutboxEvent;
  milestone: Milestone & { deal: Deal & { customer: Customer; salesOrders: SalesOrder[] } };
  invoice: Invoice;
  untouchedRows: {
    originalDealId: string;
    signingMilestoneId: string;
    finalMilestoneId: string;
  };
} {
  const customer: Customer = {
    id: 'cust_dual_prod_1',
    name: 'Complyance Dual-Invoice Sandbox LLC',
    email: 'jordan.taylor.dual@complyance-demo.invalid',
    phone: '+971-50-000-0299',
    companyName: 'Complyance Dual-Invoice Sandbox LLC',
    crmCustomerId: '8626000000270001',
    zohoContactId: '12406000000009020',
    taxId: null,
    currency: 'AED',
    matchingStatus: CustomerMatchStatus.MATCHED,
    matchedAt: new Date('2026-11-29T04:55:00Z'),
    matchFailureReason: null,
    createdAt: new Date('2026-11-29T04:55:00Z'),
    updatedAt: new Date('2026-11-29T04:55:00Z'),
  };

  const salesOrder: SalesOrder = {
    id: 'so_dual_prod_1',
    zohoSalesOrderId: '12406000000009030',
    zohoSalesOrderNumber: 'SO-00002',
    dealId: 'cmx11uvwk000do34mut3lw1by',
    subtotalAmount: new Prisma.Decimal('120000.00'),
    taxAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('6000.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    status: SalesOrderStatus.OPEN,
    idempotencyKey: 'books-salesorder:170000552713:8626000000271003',
    lastError: null,
    syncedAt: new Date('2026-11-29T04:56:00Z'),
    createdAt: new Date('2026-11-29T04:56:00Z'),
    updatedAt: new Date('2026-11-29T04:56:00Z'),
  };

  const deal: Deal & { customer: Customer; salesOrders: SalesOrder[] } = {
    id: 'cmx11uvwk000do34mut3lw1by',
    crmDealId: '8626000000271003',
    customerId: customer.id,
    title: 'Complyance Dual-Invoice Demo — Historical Go-Live',
    dealValue: new Prisma.Decimal('120000.00'),
    vatRate: new Prisma.Decimal('0.00'),
    vatAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('6000.00'),
    totalAmount: new Prisma.Decimal('126000.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    stage: 'Closed Won',
    goLiveDate: new Date('2026-11-01T05:00:00.000Z'),
    closedWonAt: new Date('2026-10-15T00:00:00.000Z'),
    integrationStatus: DealIntegrationStatus.SYNCED,
    idempotencyKey: 'deal:8626000000271003',
    lastError: null,
    createdAt: new Date('2026-11-29T04:56:00Z'),
    updatedAt: new Date('2026-11-29T04:56:00Z'),
    customer,
    salesOrders: [salesOrder],
  };

  const milestone: Milestone & { deal: typeof deal } = {
    id: 'ms_go_live_prod_1',
    dealId: deal.id,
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
    dueDate: new Date('2026-11-01T05:00:00.000Z'),
    triggerStatus: MilestoneTriggerStatus.PENDING,
    triggeredAt: null,
    invoiceStatus: MilestoneInvoiceStatus.FAILED,
    idempotencyKey: TARGET_RECOVERY_JOB.milestoneIdempotencyKey,
    lastError: 'Zoho Books rejected invoice due_date < date (400)',
    createdAt: new Date('2026-11-29T04:57:00Z'),
    updatedAt: new Date('2026-11-29T04:58:00Z'),
    deal,
  };

  const invoice: Invoice = {
    id: 'inv_failed_go_live_1',
    zohoInvoiceId: null,
    zohoInvoiceNumber: null,
    salesOrderId: salesOrder.id,
    milestoneId: milestone.id,
    subtotalAmount: new Prisma.Decimal('36000.00'),
    taxAmount: new Prisma.Decimal('0.00'),
    simulatedVatAmount: new Prisma.Decimal('1800.00'),
    amount: new Prisma.Decimal('37800.00'),
    balanceDue: new Prisma.Decimal('37800.00'),
    taxMode: TaxMode.DEMO_SIMULATED_VAT,
    currency: 'AED',
    issuedAt: null,
    dueDate: new Date('2026-11-01T05:00:00.000Z'),
    status: InvoiceStatus.FAILED,
    voidedAt: null,
    voidReason: null,
    deletedAt: null,
    deletedReason: null,
    idempotencyKey: TARGET_RECOVERY_JOB.outboxIdempotencyKey,
    lastError: 'Zoho Books rejected invoice due_date < date (400)',
    createdAt: new Date('2026-11-29T04:58:00Z'),
    updatedAt: new Date('2026-11-29T04:58:00Z'),
  };

  const outbox: OutboxEvent = {
    id: TARGET_RECOVERY_JOB.outboxId,
    aggregateType: 'Milestone',
    aggregateId: milestone.id,
    eventType: 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED',
    idempotencyKey: TARGET_RECOVERY_JOB.outboxIdempotencyKey,
    correlationId: 'corr-orig-sched-1',
    payload: {
      outcome: 'FAILED',
      taxMode: 'DEMO_SIMULATED_VAT',
      crmDealId: '8626000000271003',
      dealId: deal.id,
      milestoneId: milestone.id,
      milestoneType: 'GO_LIVE',
      zohoSalesOrderId: '12406000000009030',
      zohoContactId: '12406000000009020',
      organizationId: '170000552713',
      idempotencyKey: TARGET_RECOVERY_JOB.outboxIdempotencyKey,
      referenceNumber: '8626000000271003-GO_LIVE',
      initialCorrelationId: 'corr-orig-sched-1',
      lastCorrelationId: 'corr-worker-fail-1',
      scheduledFor: '2026-11-01T05:00:00.000Z',
      expectedAmount: '37800.00',
    },
    status: OutboxEventStatus.FAILED,
    attempts: 1,
    maxAttempts: 10,
    nextRetryAt: new Date('2026-11-01T05:00:00.000Z'),
    lockedAt: null,
    lockedBy: null,
    lockExpiresAt: null,
    processedAt: null,
    lastError: 'Zoho Books rejected invoice due_date < date (400)',
    createdAt: new Date('2026-11-29T04:57:00Z'),
    updatedAt: new Date('2026-11-29T04:58:00Z'),
  };

  return {
    outbox,
    milestone,
    invoice,
    untouchedRows: {
      originalDealId: '8626000000268001',
      signingMilestoneId: 'ms_signing_prod_1',
      finalMilestoneId: 'ms_final_prod_1',
    },
  };
}

function createInMemoryRecoveryRepo(state: {
  outbox: OutboxEvent | null;
  milestone: (Milestone & { deal: Deal & { customer: Customer; salesOrders: SalesOrder[] } }) | null;
  invoiceByKey: Invoice | null;
  relatedInvoices?: Invoice[];
}): GoLiveRecoveryRepository & { txCalls: number } {
  const cloneSnapshot = (): LoadedRecoveryRecords => ({
    outbox: state.outbox ? { ...state.outbox } : null,
    milestone: state.milestone
      ? {
          ...state.milestone,
          deal: {
            ...state.milestone.deal,
            customer: { ...state.milestone.deal.customer },
            salesOrders: state.milestone.deal.salesOrders.map((so) => ({ ...so })),
          },
        }
      : null,
    invoiceByKey: state.invoiceByKey ? { ...state.invoiceByKey } : null,
    relatedInvoices: (
      state.relatedInvoices ?? (state.invoiceByKey ? [state.invoiceByKey] : [])
    ).map((inv) => ({ ...inv })),
  });

  const repo: GoLiveRecoveryRepository & { txCalls: number } = {
    txCalls: 0,
    async loadRecords() {
      return cloneSnapshot();
    },
    async applyConditionalRecovery(params) {
      repo.txCalls += 1;
      const before = cloneSnapshot();
      const validation = params.validateInsideTx(before);
      if (validation === '__ALREADY_RECOVERED__') {
        return {
          applied: false,
          alreadyRecovered: true,
          before,
          after: before,
        };
      }
      if (validation) {
        return {
          applied: false,
          abortReason: validation,
          before,
          after: before,
        };
      }
      if (
        !state.outbox ||
        state.outbox.id !== params.expectedOutboxId ||
        state.outbox.status !== OutboxEventStatus.FAILED
      ) {
        return {
          applied: false,
          abortReason: 'Conditional OutboxEvent check failed',
          before,
          after: before,
        };
      }
      if (
        !state.milestone ||
        state.milestone.id !== params.expectedMilestoneId ||
        state.milestone.invoiceStatus !== MilestoneInvoiceStatus.FAILED
      ) {
        return {
          applied: false,
          abortReason: 'Conditional Milestone check failed',
          before,
          after: before,
        };
      }

      state.outbox = {
        ...state.outbox,
        status: OutboxEventStatus.PENDING,
        payload: params.nextPayload as unknown as Prisma.JsonValue,
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
        processedAt: null,
        lastError: null,
        updatedAt: new Date(),
      };
      state.milestone = {
        ...state.milestone,
        invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
        lastError: null,
        updatedAt: new Date(),
      };

      const after = cloneSnapshot();
      return {
        applied: true,
        before,
        after,
      };
    },
  };

  return repo;
}

function makeBooksFetchMock(options?: {
  refInvoices?: Array<Record<string, unknown>>;
  soInvoices?: Array<Record<string, unknown>>;
  failRequests?: boolean;
}) {
  const apiLogWriter: ApiLogWriter = { async write() {} };
  const fetchMock = vi.fn<typeof fetch>(async (url) => {
    if (options?.failRequests) {
      return new Response('Books temporarily unavailable', { status: 503 });
    }
    const target = String(url);
    if (target.includes('reference_number=8626000000271003-GO_LIVE')) {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'success',
          invoices: options?.refInvoices ?? [],
        }),
        { status: 200 }
      );
    }
    if (target.includes('salesorder_id=12406000000009030')) {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'success',
          invoices: options?.soInvoices ?? [
            {
              invoice_id: '12406000000009040',
              invoice_number: 'INV-000002',
              reference_number: '8626000000271003-SIGNING',
              salesorder_id: '12406000000009030',
              customer_id: '12406000000009020',
              status: 'sent',
              total: 63000,
              balance: 63000,
            },
          ],
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected Books call: ${target}`);
  });

  const books = createBooksClient({
    tokenProvider: makeTokenProvider(),
    fetchImpl: fetchMock,
    apiLogWriter,
  });

  return { books, fetchMock };
}

describe('One-off GO_LIVE outbox recovery CLI & safety guards', () => {
  it('1. CLI defaults cleanly to dry-run, requires --execute for writes, and prints full report', async () => {
    expect(parseRecoverGoLiveCliArgs([], {})).toEqual({ execute: false });
    expect(parseRecoverGoLiveCliArgs(['--dry-run'], { npm_config_execute: 'true' })).toEqual({
      execute: false,
    });
    expect(parseRecoverGoLiveCliArgs(['--execute'], {})).toEqual({ execute: true });

    const fx = createFixtureRecords();
    const repo = createInMemoryRecoveryRepo({
      outbox: fx.outbox,
      milestone: fx.milestone,
      invoiceByKey: fx.invoice,
    });
    const { books } = makeBooksFetchMock();
    const runner = createGoLiveOutboxRecoveryRunner({ repository: repo, books });

    const stdoutLines: string[] = [];
    const disconnectSpy = vi.fn(async () => {});
    const report = await runRecoverGoLiveCli({
      execute: false,
      runner,
      disconnect: disconnectSpy,
      logStdout: (line) => stdoutLines.push(line),
    });

    expect(report.mode).toBe('DRY_RUN');
    expect(report.outcome).toBe('DRY_RUN_RECOVERY_PLANNED');
    expect(report.changed).toBe(false);
    expect(repo.txCalls).toBe(0);
    expect(JSON.parse(stdoutLines[0]!)).toMatchObject({
      outcome: 'DRY_RUN_RECOVERY_PLANNED',
      changed: false,
      verified: {
        dealId: 'cmx11uvwk000do34mut3lw1by',
        zohoSalesOrderId: '12406000000009030',
        failedInvoiceId: 'inv_failed_go_live_1',
      },
      before: {
        outbox: { status: 'FAILED', payloadOutcome: 'FAILED', attempts: 1 },
        milestone: { invoiceStatus: 'FAILED', dueDate: '2026-11-01T05:00:00.000Z' },
      },
      after: {
        outbox: { status: 'PENDING', payloadOutcome: 'SCHEDULED', attempts: 1 },
        milestone: { invoiceStatus: 'NOT_INVOICED', dueDate: '2026-11-01T05:00:00.000Z' },
      },
    });
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });

  it('2. successfully recovers the exact GO_LIVE job atomically, preserves dueDate and attempts, and is idempotent on retry', async () => {
    const fx = createFixtureRecords();
    const state = {
      outbox: fx.outbox,
      milestone: fx.milestone,
      invoiceByKey: fx.invoice,
    };
    const repo = createInMemoryRecoveryRepo(state);
    const { books } = makeBooksFetchMock();
    const runner = createGoLiveOutboxRecoveryRunner({ repository: repo, books });

    const first = await runner.run({ execute: true, correlationId: 'corr-rec-1' });

    expect(first.mode).toBe('EXECUTED');
    expect(first.outcome).toBe('RECOVERED');
    expect(first.changed).toBe(true);
    expect(first.changedIds).toEqual({
      outboxEventId: 'cmx11vajc0004o35jelovycky',
      milestoneId: 'ms_go_live_prod_1',
    });
    expect(first.after.outbox).toMatchObject({
      id: 'cmx11vajc0004o35jelovycky',
      status: 'PENDING',
      payloadOutcome: 'SCHEDULED',
      attempts: 1,
      nextRetryAt: '2026-11-01T05:00:00.000Z',
      lockedBy: null,
      lockedAt: null,
      lockExpiresAt: null,
      processedAt: null,
      lastError: null,
    });
    expect(first.after.milestone).toMatchObject({
      id: 'ms_go_live_prod_1',
      invoiceStatus: 'NOT_INVOICED',
      dueDate: '2026-11-01T05:00:00.000Z',
      lastError: null,
    });
    expect(first.after.invoice).toMatchObject({
      id: 'inv_failed_go_live_1',
      zohoInvoiceId: null,
      status: 'FAILED',
    });

    // Idempotent second execution returns ALREADY_RECOVERED with zero mutations
    const txCallsBeforeSecond = repo.txCalls;
    const second = await runner.run({ execute: true, correlationId: 'corr-rec-2' });
    expect(second.outcome).toBe('ALREADY_RECOVERED');
    expect(second.changed).toBe(false);
    expect(second.changedIds).toEqual({ outboxEventId: null, milestoneId: null });
    expect(repo.txCalls).toBe(txCallsBeforeSecond);
  });

  it('3. aborts without mutating DB when IDs, amounts, keys, or organization do not match', async () => {
    const { books } = makeBooksFetchMock();

    // Wrong outbox ID
    {
      const fx = createFixtureRecords();
      fx.outbox.id = 'wrong_outbox_id';
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_VALIDATION');
      expect(res.changed).toBe(false);
      expect(repo.txCalls).toBe(0);
    }

    // Wrong milestone amount
    {
      const fx = createFixtureRecords();
      fx.milestone.amount = new Prisma.Decimal('25200.00');
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_VALIDATION');
      expect(repo.txCalls).toBe(0);
    }

    // Wrong deal ID
    {
      const fx = createFixtureRecords();
      fx.milestone.deal.crmDealId = '8626000000268001';
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_VALIDATION');
      expect(repo.txCalls).toBe(0);
    }

    // Missing failed local invoice
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: null,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_VALIDATION');
      expect(repo.txCalls).toBe(0);
    }
  });

  it('4. aborts on unexpected states or if any related local Invoice has a Zoho Invoice ID', async () => {
    const { books } = makeBooksFetchMock();

    // Related invoice already has a Zoho Invoice ID
    {
      const fx = createFixtureRecords();
      fx.invoice.zohoInvoiceId = '12406000000009999';
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
        relatedInvoices: [fx.invoice],
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_UNEXPECTED_STATE');
      expect(res.abortReason).toContain('zohoInvoiceId=12406000000009999');
      expect(repo.txCalls).toBe(0);
    }

    // Outbox payload in UNKNOWN outcome (must reconcile instead of resetting)
    {
      const fx = createFixtureRecords();
      fx.outbox.status = OutboxEventStatus.PENDING;
      fx.outbox.payload = {
        ...(fx.outbox.payload as Record<string, unknown>),
        outcome: 'UNKNOWN',
      };
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_UNEXPECTED_STATE');
      expect(repo.txCalls).toBe(0);
    }

    // Outbox still PROCESSING
    {
      const fx = createFixtureRecords();
      fx.outbox.status = OutboxEventStatus.PROCESSING;
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_UNEXPECTED_STATE');
      expect(repo.txCalls).toBe(0);
    }

    // Milestone already INVOICED
    {
      const fx = createFixtureRecords();
      fx.milestone.invoiceStatus = MilestoneInvoiceStatus.INVOICED;
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_UNEXPECTED_STATE');
      expect(repo.txCalls).toBe(0);
    }
  });

  it('5. aborts if a Zoho Books invoice already exists or if Zoho Books verification fails', async () => {
    // Existing GO_LIVE invoice by reference_number
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const { books } = makeBooksFetchMock({
        refInvoices: [
          {
            invoice_id: '12406000000009099',
            invoice_number: 'INV-000003',
            reference_number: '8626000000271003-GO_LIVE',
            salesorder_id: '12406000000009030',
            customer_id: '12406000000009020',
            status: 'sent',
            total: 37800,
          },
        ],
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_EXISTING_ZOHO_INVOICE');
      expect(res.abortReason).toContain('INV-000003');
      expect(repo.txCalls).toBe(0);
    }

    // Zoho Books lookup fails reliably -> abort
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const { books } = makeBooksFetchMock({ failRequests: true });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_BOOKS_VERIFICATION_FAILED');
      expect(repo.txCalls).toBe(0);
    }
  });

  it('6. worker processDueScheduledInvoices safely reuses the FAILED local Invoice row after recovery and creates the GO_LIVE Books invoice', async () => {
    const fx = createFixtureRecords();
    const signingMilestone: Milestone = {
      ...fx.milestone,
      id: 'ms_signing_prod_1',
      milestoneType: MilestoneType.SIGNING,
      label: 'Signing Milestone (50%)',
      sequenceOrder: 1,
      percentage: new Prisma.Decimal('50.00'),
      subtotalAmount: new Prisma.Decimal('60000.00'),
      simulatedVatAmount: new Prisma.Decimal('3000.00'),
      amount: new Prisma.Decimal('63000.00'),
      dueDaysAfterGoLive: null,
      dueDate: null,
      triggerStatus: MilestoneTriggerStatus.TRIGGERED,
      triggeredAt: new Date('2026-11-29T04:56:30Z'),
      invoiceStatus: MilestoneInvoiceStatus.INVOICED,
      idempotencyKey: 'milestone:170000552713:8626000000271003:SIGNING',
      lastError: null,
    };
    const finalMilestone: Milestone = {
      ...fx.milestone,
      id: 'ms_final_prod_1',
      milestoneType: MilestoneType.FINAL,
      label: 'Final Milestone — 90 Days Post Go-live (20%)',
      sequenceOrder: 3,
      percentage: new Prisma.Decimal('20.00'),
      subtotalAmount: new Prisma.Decimal('24000.00'),
      simulatedVatAmount: new Prisma.Decimal('1200.00'),
      amount: new Prisma.Decimal('25200.00'),
      dueDaysAfterGoLive: 90,
      dueDate: new Date('2027-01-30T05:00:00.000Z'),
      triggerStatus: MilestoneTriggerStatus.PENDING,
      triggeredAt: null,
      invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
      idempotencyKey: 'milestone:170000552713:8626000000271003:FINAL',
      lastError: null,
    };

    const milestonesByKey = new Map<string, Milestone>([
      [signingMilestone.idempotencyKey, signingMilestone],
      [fx.milestone.idempotencyKey, fx.milestone],
      [finalMilestone.idempotencyKey, finalMilestone],
    ]);
    const invoicesByKey = new Map<string, Invoice>([[fx.invoice.idempotencyKey, fx.invoice]]);
    const outboxByKey = new Map<string, OutboxEvent>([[fx.outbox.idempotencyKey, fx.outbox]]);

    const recoveryState = {
      get outbox() {
        return outboxByKey.get(TARGET_RECOVERY_JOB.outboxIdempotencyKey) ?? null;
      },
      set outbox(v: OutboxEvent | null) {
        if (v) outboxByKey.set(v.idempotencyKey, v);
      },
      get milestone() {
        const m = milestonesByKey.get(TARGET_RECOVERY_JOB.milestoneIdempotencyKey);
        return m ? { ...m, deal: fx.milestone.deal } : null;
      },
      set milestone(v) {
        if (v) milestonesByKey.set(v.idempotencyKey, v);
      },
      get invoiceByKey() {
        return invoicesByKey.get(TARGET_RECOVERY_JOB.outboxIdempotencyKey) ?? null;
      },
      set invoiceByKey(v: Invoice | null) {
        if (v) invoicesByKey.set(v.idempotencyKey, v);
      },
    };
    const recoveryRepo = createInMemoryRecoveryRepo(recoveryState);

    let capturedInvoicePostBody: Record<string, unknown> | null = null;
    const apiLogWriter: ApiLogWriter = { async write() {} };
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      const method = init?.method ?? 'GET';

      if (method === 'GET' && target.includes('reference_number=8626000000271003-GO_LIVE')) {
        return new Response(JSON.stringify({ code: 0, message: 'success', invoices: [] }), {
          status: 200,
        });
      }
      if (method === 'GET' && target.includes('salesorder_id=12406000000009030')) {
        return new Response(JSON.stringify({ code: 0, message: 'success', invoices: [] }), {
          status: 200,
        });
      }
      if (method === 'GET' && target.includes('/books/v3/salesorders/12406000000009030')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            salesorder: {
              salesorder_id: '12406000000009030',
              salesorder_number: 'SO-00002',
              customer_id: '12406000000009020',
              status: 'open',
              line_items: [
                {
                  line_item_id: 'so_li_1',
                  item_id: '12406000000006149',
                  name: 'ERP Implementation Services',
                  quantity: 1,
                  rate: 120000,
                },
                {
                  line_item_id: 'so_li_2',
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
      if (method === 'POST' && target.includes('/books/v3/invoices?')) {
        capturedInvoicePostBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000009055',
              invoice_number: 'INV-000003',
              reference_number: '8626000000271003-GO_LIVE',
              salesorder_id: '12406000000009030',
              customer_id: '12406000000009020',
              status: 'sent',
              currency_code: 'AED',
              total: 37800,
              balance: 37800,
              date: capturedInvoicePostBody.date,
              due_date: capturedInvoicePostBody.due_date,
              line_items: [],
              payments: [],
            },
          }),
          { status: 201 }
        );
      }
      if (method === 'GET' && target.includes('/books/v3/invoices/12406000000009055')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            invoice: {
              invoice_id: '12406000000009055',
              invoice_number: 'INV-000003',
              reference_number: '8626000000271003-GO_LIVE',
              salesorder_id: '12406000000009030',
              customer_id: '12406000000009020',
              status: 'sent',
              currency_code: 'AED',
              total: 37800,
              balance: 37800,
              line_items: [],
              payments: [],
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected Books call: ${method} ${target}`);
    });

    const books = createBooksClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: fetchMock,
      apiLogWriter,
    });

    // Step 1: Run recovery
    const recovered = await createGoLiveOutboxRecoveryRunner({
      repository: recoveryRepo,
      books,
    }).run({ execute: true, correlationId: 'corr-e2e-recover' });
    expect(recovered.outcome).toBe('RECOVERED');
    expect(invoicesByKey.get(TARGET_RECOVERY_JOB.outboxIdempotencyKey)?.status).toBe(
      InvoiceStatus.FAILED
    );

    // Step 2: Run worker scheduler path against the shared state with FAILED local Invoice still present
    const workerRepo: MilestoneInvoiceRepository = {
      async findDealWithRelations(crmDealId) {
        if (crmDealId !== '8626000000271003') return null;
        return {
          ...fx.milestone.deal,
          dealProducts: [],
          milestones: Array.from(milestonesByKey.values()),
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
          .slice(0, limit);
      },
      async upsertMilestone(data) {
        const existing = milestonesByKey.get(data.idempotencyKey);
        const row: Milestone = {
          ...(existing ?? fx.milestone),
          label: data.label,
          dueDaysAfterGoLive: data.dueDaysAfterGoLive,
          dueDate: data.dueDate,
          updatedAt: new Date(),
        };
        milestonesByKey.set(data.idempotencyKey, row);
        return row;
      },
      async ensureScheduledOutboxJob(data) {
        return outboxByKey.get(data.idempotencyKey)!;
      },
      async acquireInvoiceLease(input) {
        const existingOutbox = outboxByKey.get(input.idempotencyKey) ?? null;
        const existingInvoice = invoicesByKey.get(input.idempotencyKey) ?? null;
        const nextOutbox: OutboxEvent = {
          ...existingOutbox!,
          status: OutboxEventStatus.PROCESSING,
          lockedAt: input.now,
          lockedBy: input.workerId,
          lockExpiresAt: new Date(input.now.getTime() + input.leaseDurationMs),
        };
        outboxByKey.set(input.idempotencyKey, nextOutbox);
        return {
          acquired: true,
          holderWorkerId: input.workerId,
          lockExpiresAt: nextOutbox.lockExpiresAt,
          outbox: nextOutbox,
          previousOutbox: existingOutbox,
          existingInvoice,
        };
      },
      async updateOutboxState(input) {
        const current = outboxByKey.get(input.idempotencyKey)!;
        const updated: OutboxEvent = {
          ...current,
          status: input.status,
          payload: input.payload as unknown as Prisma.JsonValue,
          ...(input.attempts !== undefined ? { attempts: input.attempts } : {}),
          ...(input.processedAt !== undefined ? { processedAt: input.processedAt } : {}),
          ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
          ...(input.releaseLock !== false
            ? { lockedBy: null, lockedAt: null, lockExpiresAt: null }
            : {}),
        };
        outboxByKey.set(input.idempotencyKey, updated);
        return updated;
      },
      async upsertInvoice(data) {
        const existing = invoicesByKey.get(data.idempotencyKey);
        const row: Invoice = {
          id: existing?.id ?? 'should_not_create_new_id',
          zohoInvoiceId: data.zohoInvoiceId ?? existing?.zohoInvoiceId ?? null,
          zohoInvoiceNumber: data.zohoInvoiceNumber ?? existing?.zohoInvoiceNumber ?? null,
          salesOrderId: data.salesOrderId,
          milestoneId: data.milestoneId,
          subtotalAmount: data.subtotalAmount,
          taxAmount: data.taxAmount,
          simulatedVatAmount: data.simulatedVatAmount,
          amount: data.amount,
          balanceDue: data.balanceDue,
          taxMode: data.taxMode,
          currency: data.currency,
          issuedAt: data.issuedAt ?? existing?.issuedAt ?? null,
          dueDate: data.dueDate ?? existing?.dueDate ?? null,
          status: data.status,
          voidedAt: null,
          voidReason: null,
          deletedAt: null,
          deletedReason: null,
          idempotencyKey: data.idempotencyKey,
          lastError: data.lastError,
          createdAt: existing?.createdAt ?? new Date(),
          updatedAt: new Date(),
        };
        invoicesByKey.set(data.idempotencyKey, row);
        return row;
      },
      async updateMilestoneStatus(milestoneId, data) {
        for (const [k, ms] of milestonesByKey.entries()) {
          if (ms.id === milestoneId) {
            milestonesByKey.set(k, {
              ...ms,
              ...(data.triggerStatus !== undefined ? { triggerStatus: data.triggerStatus } : {}),
              ...(data.triggeredAt !== undefined ? { triggeredAt: data.triggeredAt } : {}),
              ...(data.invoiceStatus !== undefined ? { invoiceStatus: data.invoiceStatus } : {}),
              ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
            });
          }
        }
      },
      async updateLocalSalesOrderStatus() {},
    };

    const workerResult = await createMilestoneInvoiceService({
      books,
      repository: workerRepo,
      now: () => new Date('2026-11-29T05:30:00.000Z'),
    }).processDueScheduledInvoices({
      crmDealId: '8626000000271003',
      dryRun: false,
      correlationId: 'corr-worker-retry',
    });

    expect(workerResult.dueCount).toBe(1);
    expect(workerResult.results[0]).toMatchObject({
      outcome: 'CREATED',
      creationOutcome: 'CREATED',
      milestoneType: 'GO_LIVE',
      invoiceId: 'inv_failed_go_live_1',
      zohoInvoiceId: '12406000000009055',
      zohoInvoiceNumber: 'INV-000003',
      zohoSalesOrderId: '12406000000009030',
    });
    expect(capturedInvoicePostBody).toMatchObject({
      date: '2026-11-29',
      due_date: '2026-11-29',
      reference_number: '8626000000271003-GO_LIVE',
      salesorder_id: '12406000000009030',
    });
    expect(invoicesByKey.size).toBe(1);
    expect(invoicesByKey.get(TARGET_RECOVERY_JOB.outboxIdempotencyKey)).toMatchObject({
      id: 'inv_failed_go_live_1',
      zohoInvoiceId: '12406000000009055',
      zohoInvoiceNumber: 'INV-000003',
      status: InvoiceStatus.SENT,
      lastError: null,
    });
    expect(milestonesByKey.get(TARGET_RECOVERY_JOB.milestoneIdempotencyKey)).toMatchObject({
      invoiceStatus: MilestoneInvoiceStatus.INVOICED,
      triggerStatus: MilestoneTriggerStatus.TRIGGERED,
      dueDate: new Date('2026-11-01T00:00:00.000Z'),
      lastError: null,
    });
    expect(outboxByKey.get(TARGET_RECOVERY_JOB.outboxIdempotencyKey)).toMatchObject({
      status: OutboxEventStatus.COMPLETED,
      lastError: null,
    });
  });

  it('7. handles unrelated original-deal invoices, detail linkage fallback, pagination, target-SO duplicates, exact references, and ambiguous linkage safely', async () => {
    const apiLogWriter: ApiLogWriter = { async write() {} };

    // A. Production case: Zoho listInvoices?salesorder_id=12406000000009030 ignores filter and returns
    // INV-000001 (8626000000268001-SIGNING) with salesorder_id omitted on list summary + INV-000002.
    // Detail endpoint resolves INV-000001 -> salesorder_id=12406000000006171 -> safely excluded.
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const detailCalls: string[] = [];
      const fetchMock = vi.fn<typeof fetch>(async (url) => {
        const target = String(url);
        if (target.includes('reference_number=8626000000271003-GO_LIVE')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              invoices: [],
              page_context: { has_more_page: false },
            }),
            { status: 200 }
          );
        }
        if (target.includes('salesorder_id=12406000000009030')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              invoices: [
                {
                  invoice_id: '12406000000006180',
                  invoice_number: 'INV-000001',
                  reference_number: '8626000000268001-SIGNING',
                  customer_id: '12406000000009002',
                  status: 'partially_paid',
                  total: 63000,
                },
                {
                  invoice_id: '12406000000009040',
                  invoice_number: 'INV-000002',
                  reference_number: '8626000000271003-SIGNING',
                  salesorder_id: '12406000000009030',
                  customer_id: '12406000000009020',
                  status: 'sent',
                  total: 63000,
                },
              ],
              page_context: { has_more_page: false },
            }),
            { status: 200 }
          );
        }
        if (target.includes('/books/v3/invoices/12406000000006180')) {
          detailCalls.push('12406000000006180');
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              invoice: {
                invoice_id: '12406000000006180',
                invoice_number: 'INV-000001',
                reference_number: '8626000000268001-SIGNING',
                salesorder_id: '12406000000006171',
                customer_id: '12406000000009002',
                status: 'partially_paid',
                total: 63000,
                line_items: [],
                payments: [],
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected call: ${target}`);
      });

      const books = createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
      });

      const dry = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: false,
      });
      expect(dry.outcome).toBe('DRY_RUN_RECOVERY_PLANNED');
      expect(detailCalls).toEqual(['12406000000006180']);

      const exec = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(exec.outcome).toBe('RECOVERED');
      expect(exec.changed).toBe(true);
    }

    // B. Genuine duplicate on target Sales Order 12406000000009030 -> must ABORT
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const { books } = makeBooksFetchMock({
        soInvoices: [
          {
            invoice_id: '12406000000009040',
            invoice_number: 'INV-000002',
            reference_number: '8626000000271003-SIGNING',
            salesorder_id: '12406000000009030',
            customer_id: '12406000000009020',
            status: 'sent',
            total: 63000,
          },
          {
            invoice_id: '12406000000009088',
            invoice_number: 'INV-000003',
            reference_number: 'MANUAL-GO-LIVE-REF',
            salesorder_id: '12406000000009030',
            customer_id: '12406000000009020',
            status: 'draft',
            total: 37800,
          },
        ],
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_EXISTING_ZOHO_INVOICE');
      expect(res.abortReason).toContain('INV-000003');
      expect(repo.txCalls).toBe(0);
    }

    // C. Paginated exact reference match on page 2 -> must paginate and ABORT
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const fetchMock = vi.fn<typeof fetch>(async (url) => {
        const target = String(url);
        if (target.includes('reference_number=8626000000271003-GO_LIVE')) {
          const parsed = new URL(target);
          const page = Number(parsed.searchParams.get('page') ?? '1');
          if (page === 1) {
            return new Response(
              JSON.stringify({
                code: 0,
                message: 'success',
                invoices: [
                  {
                    invoice_id: '12406000000006180',
                    invoice_number: 'INV-000001',
                    reference_number: '8626000000268001-SIGNING',
                    salesorder_id: '12406000000006171',
                    customer_id: '12406000000009002',
                    status: 'sent',
                  },
                ],
                page_context: { has_more_page: true },
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              invoices: [
                {
                  invoice_id: '12406000000009099',
                  invoice_number: 'INV-000004',
                  reference_number: '8626000000271003-GO_LIVE',
                  salesorder_id: '12406000000009030',
                  customer_id: '12406000000009020',
                  status: 'sent',
                },
              ],
              page_context: { has_more_page: false },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ code: 0, message: 'success', invoices: [], page_context: { has_more_page: false } }),
          { status: 200 }
        );
      });
      const books = createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_EXISTING_ZOHO_INVOICE');
      expect(res.abortReason).toContain('INV-000004');
      expect(repo.txCalls).toBe(0);
    }

    // D. Missing or ambiguous linkage even after detail lookup -> ABORT rather than assume
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const fetchMock = vi.fn<typeof fetch>(async (url) => {
        const target = String(url);
        if (target.includes('reference_number=8626000000271003-GO_LIVE')) {
          return new Response(JSON.stringify({ code: 0, message: 'success', invoices: [] }), {
            status: 200,
          });
        }
        if (target.includes('salesorder_id=12406000000009030')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              invoices: [
                {
                  invoice_id: '12406000000009998',
                  invoice_number: 'INV-000099',
                  reference_number: 'UNLINKED-REF',
                  customer_id: '12406000000009020',
                  status: 'draft',
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (target.includes('/books/v3/invoices/12406000000009998')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              invoice: {
                invoice_id: '12406000000009998',
                invoice_number: 'INV-000099',
                reference_number: 'UNLINKED-REF',
                // salesorder_id still omitted!
                customer_id: '12406000000009020',
                status: 'draft',
                line_items: [],
                payments: [],
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected call: ${target}`);
      });
      const books = createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_BOOKS_VERIFICATION_FAILED');
      expect(res.abortReason).toContain('missing salesorder_id');
      expect(repo.txCalls).toBe(0);
    }

    // E. Ambiguous: target deal reference attached to unexpected salesorder_id -> ABORT
    {
      const fx = createFixtureRecords();
      const repo = createInMemoryRecoveryRepo({
        outbox: fx.outbox,
        milestone: fx.milestone,
        invoiceByKey: fx.invoice,
      });
      const { books } = makeBooksFetchMock({
        soInvoices: [
          {
            invoice_id: '12406000000009997',
            invoice_number: 'INV-000098',
            reference_number: '8626000000271003-SIGNING',
            salesorder_id: '12406000000006171',
            customer_id: '12406000000009020',
            status: 'sent',
          },
        ],
      });
      const res = await createGoLiveOutboxRecoveryRunner({ repository: repo, books }).run({
        execute: true,
      });
      expect(res.outcome).toBe('ABORTED_BOOKS_VERIFICATION_FAILED');
      expect(res.abortReason).toContain('unexpected salesorder_id=12406000000006171');
      expect(repo.txCalls).toBe(0);
    }
  });
});
