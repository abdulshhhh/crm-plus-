import crypto from 'node:crypto';
import {
  InvoiceStatus,
  MilestoneInvoiceStatus,
  OutboxEventStatus,
  PaymentStatus,
  Prisma,
  type Customer,
  type Deal,
  type Invoice,
  type Milestone,
  type OutboxEvent,
  type Payment,
  type PaymentAllocation,
  type SalesOrder,
} from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage } from '../../lib/redaction';
import { runWithZohoLogContext, ZohoApiRequestError } from '../../lib/zohoHttpClient';
import { AppError } from '../../middleware/errorHandler';
import {
  createBooksClient,
  type BooksCustomerPaymentRecord,
  type CreateBooksCustomerPaymentPayload,
} from '../books/booksClient';
import { createCrmClient } from '../crm/crmClient';
import { roundCurrency, toDecimal } from '../finance/financialCalculator';

const DEFAULT_RECONCILIATION_MAX_ATTEMPTS = 3;
const DEFAULT_RECONCILIATION_DELAYS_MS = [500, 1500, 3000];
const DEFAULT_LEASE_DURATION_MS = 60_000;
const DEFAULT_LOCK_WAIT_MAX_ATTEMPTS = 40;
const DEFAULT_LOCK_WAIT_DELAY_MS = 150;
const DEFAULT_OUTBOX_MAX_ATTEMPTS = 10;

export const DEMO_PAYMENT_DISCLAIMER =
  'DEMO-ONLY PAYMENT SIMULATION: Fictional demo payment record allocated for milestone billing verification. Not a real customer funds receipt or payment gateway transaction.';

export type PaymentModeValue =
  | 'others'
  | 'banktransfer'
  | 'cash'
  | 'check'
  | 'creditcard'
  | 'bankremittance'
  | 'autotransaction';

export type PaymentSyncOutcome =
  | 'EXISTING_MAPPING'
  | 'CREATED'
  | 'RECONCILED_AFTER_TIMEOUT'
  | 'UNKNOWN_PENDING_RECONCILIATION'
  | 'DRY_RUN_CREATE_PLANNED'
  | 'BLOCKED_PRECONDITION'
  | 'BLOCKED_OVER_ALLOCATION'
  | 'SYNC_FAILED';

export type PaymentCreationState =
  | 'UNKNOWN'
  | 'CREATED'
  | 'RECONCILED'
  | 'FAILED'
  | 'NOT_ATTEMPTED';

export interface RecordPaymentInput {
  crmDealId: string;
  zohoInvoiceId: string;
  amount: string;
  paymentSequence?: number;
  paymentMode?: PaymentModeValue;
  paymentDate?: Date;
  referenceNumber?: string;
  dryRun?: boolean;
  correlationId?: string;
}

export interface DealFinancialMetricsSummary {
  salesOrderTotal: string;
  totalInvoiced: string;
  totalCollected: string;
  unpaidInvoicedAmount: string;
  uninvoicedAmount: string;
  overdueAmount: string;
  outstandingInvoiceCount: number;
  invoicedPercentage: string;
  collectedPercentage: string;
  nextDueDate: string | null;
  lastSyncedAt: string;
  integrationStatus: 'synced';
  zohoSalesOrderId: string;
}

export interface PaymentPayloadPreview {
  customerId: string;
  zohoInvoiceId: string;
  requiresMarkInvoiceSent: boolean;
  exactBooksPaymentPayload: CreateBooksCustomerPaymentPayload;
  projectedInvoiceBalanceAfterPayment: string;
  projectedInvoiceStatus: InvoiceStatus;
  projectedDealMetrics: DealFinancialMetricsSummary;
  exactCrmDealUpdatePayload: Record<string, unknown>;
}

export interface PaymentSyncResult {
  outcome: PaymentSyncOutcome;
  creationOutcome: PaymentCreationState;
  idempotencyKey: string;
  reconciliationAttempts?: number;
  dryRun: boolean;
  correlationId: string;
  crmDealId: string;
  zohoInvoiceId: string;
  zohoContactId: string | null;
  paymentId: string | null;
  zohoPaymentId: string | null;
  zohoPaymentNumber: string | null;
  paymentAmount: string;
  allocatedAmount: string;
  remainingInvoiceBalance: string | null;
  invoiceStatus: InvoiceStatus | null;
  crmDealSynced: boolean;
  dealMetrics: DealFinancialMetricsSummary | null;
  plannedPayloadPreview?: PaymentPayloadPreview;
  blockerReason?: string;
  failureReason?: string;
}

export interface PaymentOutboxPayload extends Record<string, unknown> {
  outcome: 'IN_PROGRESS' | 'UNKNOWN' | 'COMPLETED' | 'BLOCKED' | 'FAILED';
  crmDealId: string;
  dealId: string;
  invoiceId: string;
  zohoInvoiceId: string;
  zohoContactId: string;
  organizationId: string;
  idempotencyKey: string;
  referenceNumber: string;
  paymentSequence: number;
  amount: string;
  initialCorrelationId: string;
  lastCorrelationId: string;
  zohoPaymentId?: string | null;
  zohoPaymentNumber?: string | null;
  crmDealSynced?: boolean;
  postAttemptStartedAt?: string | null;
  reconciliationAttempts?: number;
  lastCheckedAt?: string | null;
}

export type DealFinancialGraph = {
  deal: Deal & {
    customer: Customer;
    salesOrders: SalesOrder[];
    milestones: Milestone[];
  };
  invoices: Array<
    Invoice & {
      paymentAllocations: Array<PaymentAllocation & { payment: Payment }>;
    }
  >;
};

export interface AcquirePaymentLeaseInput {
  idempotencyKey: string;
  crmDealId: string;
  dealId: string;
  invoiceId: string;
  zohoInvoiceId: string;
  zohoContactId: string;
  organizationId: string;
  referenceNumber: string;
  paymentSequence: number;
  amount: string;
  correlationId: string;
  workerId: string;
  leaseDurationMs: number;
  maxAttempts: number;
  now: Date;
}

export interface AcquirePaymentLeaseResult {
  acquired: boolean;
  holderWorkerId: string | null;
  lockExpiresAt: Date | null;
  outbox: OutboxEvent;
  previousOutbox: OutboxEvent | null;
  existingPayment: Payment | null;
  existingAllocation: PaymentAllocation | null;
}

export interface UpdatePaymentOutboxInput {
  idempotencyKey: string;
  workerId: string;
  status: OutboxEventStatus;
  payload: PaymentOutboxPayload;
  attempts?: number;
  nextRetryAt?: Date | null;
  processedAt?: Date | null;
  lastError?: string | null;
  releaseLock?: boolean;
}

export interface PaymentRepository {
  loadDealFinancialGraph(crmDealId: string): Promise<DealFinancialGraph | null>;
  findOutboxByIdempotencyKey(idempotencyKey: string): Promise<OutboxEvent | null>;
  findPaymentByIdempotencyKey(idempotencyKey: string): Promise<Payment | null>;
  acquirePaymentLease(input: AcquirePaymentLeaseInput): Promise<AcquirePaymentLeaseResult>;
  updateOutboxState(input: UpdatePaymentOutboxInput): Promise<OutboxEvent>;
  updateLocalInvoiceStatus(invoiceId: string, status: InvoiceStatus): Promise<void>;
  persistPaymentAndAllocation(data: {
    paymentIdempotencyKey: string;
    allocationIdempotencyKey: string;
    customerId: string;
    invoiceId: string;
    milestoneId: string | null;
    zohoPaymentId: string;
    zohoPaymentNumber: string | null;
    amount: Prisma.Decimal;
    unallocatedAmount: Prisma.Decimal;
    currency: string;
    paymentDate: Date;
    paymentMode: string;
    referenceNumber: string;
    newInvoiceBalanceDue: Prisma.Decimal;
    newInvoiceStatus: InvoiceStatus;
    newMilestoneInvoiceStatus: MilestoneInvoiceStatus | null;
  }): Promise<{ payment: Payment; allocation: PaymentAllocation }>;
}

export function buildPaymentIdempotencyKey(
  organizationId: string,
  zohoInvoiceId: string,
  paymentSequence: number
): string {
  return `books-payment:${organizationId}:${zohoInvoiceId}:${paymentSequence}`;
}

export function buildPaymentAllocationIdempotencyKey(
  organizationId: string,
  zohoInvoiceId: string,
  paymentSequence: number
): string {
  return `books-payment-alloc:${organizationId}:${zohoInvoiceId}:${paymentSequence}`;
}

export function buildPaymentReferenceNumber(
  crmDealId: string,
  zohoInvoiceId: string,
  paymentSequence: number
): string {
  const suffix = zohoInvoiceId.slice(-5);
  return `${crmDealId}-${suffix}-PAY-${paymentSequence}`;
}

export function parsePaymentOutboxPayload(
  raw: Prisma.JsonValue | null | undefined
): PaymentOutboxPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.idempotencyKey !== 'string' || typeof obj.zohoInvoiceId !== 'string') {
    return null;
  }
  return obj as PaymentOutboxPayload;
}

function toYyyyMmDd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toCrmDateTimeIso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isDefinitiveClientRejection(error: unknown): boolean {
  if (!(error instanceof ZohoApiRequestError)) return false;
  if (error.isTimeout || error.isUncertainOutcome || error.httpStatus === null) return false;
  return (
    error.httpStatus >= 400 &&
    error.httpStatus < 500 &&
    error.httpStatus !== 408 &&
    error.httpStatus !== 429
  );
}

/**
 * Computes deal-level financial summary metrics using Prisma.Decimal for CRM deal write-back.
 * Optionally includes a pending dry-run payment allocation not yet stored in DB.
 */
export function computeDealFinancialMetrics(params: {
  graph: DealFinancialGraph;
  pendingAllocation?: { invoiceId: string; amount: Prisma.Decimal };
  now: Date;
}): DealFinancialMetricsSummary {
  const { deal, invoices } = params.graph;
  const primarySalesOrder = deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId));
  const zohoSalesOrderId = primarySalesOrder?.zohoSalesOrderId ?? '';
  const salesOrderTotal = roundCurrency(
    primarySalesOrder?.totalAmount ?? deal.totalAmount
  );

  const todayStr = toYyyyMmDd(params.now);
  const ZERO = new Prisma.Decimal('0.00');
  const HUNDRED = new Prisma.Decimal('100');

  let totalInvoiced = ZERO;
  let totalCollected = ZERO;
  let unpaidInvoiced = ZERO;
  let overdueAmount = ZERO;
  let outstandingInvoiceCount = 0;
  const unpaidDueDates: string[] = [];

  for (const inv of invoices) {
    if (
      inv.status === InvoiceStatus.VOID ||
      inv.status === InvoiceStatus.DELETED ||
      inv.status === InvoiceStatus.FAILED
    ) {
      continue;
    }
    const invAmount = roundCurrency(inv.amount);
    totalInvoiced = totalInvoiced.add(invAmount);

    let invAllocated = ZERO;
    for (const alloc of inv.paymentAllocations) {
      if (alloc.payment.status !== PaymentStatus.VOID && alloc.payment.voidedAt === null) {
        invAllocated = invAllocated.add(roundCurrency(alloc.allocatedAmount));
      }
    }
    if (params.pendingAllocation && params.pendingAllocation.invoiceId === inv.id) {
      invAllocated = invAllocated.add(roundCurrency(params.pendingAllocation.amount));
    }

    if (invAllocated.gt(invAmount)) {
      invAllocated = invAmount;
    }

    const invUnpaid = invAmount.sub(invAllocated);
    totalCollected = totalCollected.add(invAllocated);
    unpaidInvoiced = unpaidInvoiced.add(invUnpaid);

    if (invUnpaid.gt(ZERO)) {
      outstandingInvoiceCount += 1;
    }

    if (invUnpaid.gt(ZERO) && inv.dueDate) {
      const dueStr = toYyyyMmDd(inv.dueDate);
      unpaidDueDates.push(dueStr);
      if (dueStr < todayStr) {
        overdueAmount = overdueAmount.add(invUnpaid);
      }
    }
  }

  const rawUninvoiced = salesOrderTotal.sub(totalInvoiced);
  const uninvoicedAmount = rawUninvoiced.gt(ZERO) ? rawUninvoiced : ZERO;

  const invoicedPercentage = salesOrderTotal.gt(ZERO)
    ? roundCurrency(totalInvoiced.div(salesOrderTotal).mul(HUNDRED))
    : ZERO;
  const collectedPercentage = salesOrderTotal.gt(ZERO)
    ? roundCurrency(totalCollected.div(salesOrderTotal).mul(HUNDRED))
    : ZERO;

  const futureMilestoneDates = deal.milestones
    .filter(
      (m) =>
        m.invoiceStatus === MilestoneInvoiceStatus.NOT_INVOICED &&
        m.dueDate !== null
    )
    .map((m) => toYyyyMmDd(m.dueDate!));

  const candidateNextDates = unpaidDueDates.length > 0 ? unpaidDueDates : futureMilestoneDates;
  candidateNextDates.sort();
  const nextDueDate = candidateNextDates[0] ?? null;

  return {
    salesOrderTotal: salesOrderTotal.toFixed(2),
    totalInvoiced: totalInvoiced.toFixed(2),
    totalCollected: totalCollected.toFixed(2),
    unpaidInvoicedAmount: unpaidInvoiced.toFixed(2),
    uninvoicedAmount: uninvoicedAmount.toFixed(2),
    overdueAmount: overdueAmount.toFixed(2),
    outstandingInvoiceCount,
    invoicedPercentage: invoicedPercentage.toFixed(2),
    collectedPercentage: collectedPercentage.toFixed(2),
    nextDueDate,
    lastSyncedAt: toCrmDateTimeIso(params.now),
    integrationStatus: 'synced',
    zohoSalesOrderId,
  };
}

/**
 * Maps ONLY integration-owned CRM Deal custom fields.
 * Never includes CRM-owned fields (Deal_Name, Stage, Amount, Closing_Date, Account_Name, etc.).
 */
export function buildCrmDealIntegrationUpdatePayload(
  metrics: DealFinancialMetricsSummary,
  options: { includeNullNextDueDate?: boolean } = {}
): Record<string, unknown> {
  return {
    Integration_Status: metrics.integrationStatus,
    Zoho_sales_order_id: metrics.zohoSalesOrderId,
    Sales_Order_Total: Number(metrics.salesOrderTotal),
    total_invoiced: Number(metrics.totalInvoiced),
    Total_Collected: Number(metrics.totalCollected),
    Unpaid_Invoiced_Amount: Number(metrics.unpaidInvoicedAmount),
    Uninvoiced_Amount: Number(metrics.uninvoicedAmount),
    Overdue_Amount: Number(metrics.overdueAmount),
    Invoiced_Percentage: Number(metrics.invoicedPercentage),
    Collected_Percentage: Number(metrics.collectedPercentage),
    ...(metrics.nextDueDate !== null
      ? { next_due_date: metrics.nextDueDate }
      : options.includeNullNextDueDate
        ? { next_due_date: null }
        : {}),
    last_synced_at: metrics.lastSyncedAt,
  };
}

export const prismaPaymentRepository: PaymentRepository = {
  async loadDealFinancialGraph(crmDealId) {
    const deal = await prisma.deal.findUnique({
      where: { crmDealId },
      include: {
        customer: true,
        salesOrders: { orderBy: { createdAt: 'desc' } },
        milestones: { orderBy: { sequenceOrder: 'asc' } },
      },
    });
    if (!deal) return null;

    const salesOrderIds = deal.salesOrders.map((s) => s.id);
    const milestoneIds = deal.milestones.map((m) => m.id);

    const invoices = await prisma.invoice.findMany({
      where: {
        OR: [
          ...(salesOrderIds.length > 0 ? [{ salesOrderId: { in: salesOrderIds } }] : []),
          ...(milestoneIds.length > 0 ? [{ milestoneId: { in: milestoneIds } }] : []),
        ],
      },
      include: {
        paymentAllocations: {
          include: { payment: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return { deal, invoices };
  },

  findOutboxByIdempotencyKey(idempotencyKey) {
    return prisma.outboxEvent.findUnique({ where: { idempotencyKey } });
  },

  findPaymentByIdempotencyKey(idempotencyKey) {
    return prisma.payment.findUnique({ where: { idempotencyKey } });
  },

  acquirePaymentLease(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_payment_sync'::text), hashtext(${input.idempotencyKey}::text))`;

      const existingOutbox = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      const existingPayment = await tx.payment.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      const existingAllocation = existingPayment
        ? await tx.paymentAllocation.findFirst({
            where: { paymentId: existingPayment.id, invoiceId: input.invoiceId },
          })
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

      const nextPayload: PaymentOutboxPayload = {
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

      const outbox = await tx.outboxEvent.upsert({
        where: { idempotencyKey: input.idempotencyKey },
        create: {
          aggregateType: 'Payment',
          aggregateId: input.zohoInvoiceId,
          eventType: 'ZOHO_BOOKS_CUSTOMER_PAYMENT_CREATE',
          idempotencyKey: input.idempotencyKey,
          correlationId: initialCorrelationId,
          payload: nextPayload as unknown as Prisma.InputJsonValue,
          status: OutboxEventStatus.PROCESSING,
          attempts: 0,
          maxAttempts: input.maxAttempts,
          lockedAt: input.now,
          lockedBy: input.workerId,
          lockExpiresAt,
        },
        update: {
          status: OutboxEventStatus.PROCESSING,
          payload: nextPayload as unknown as Prisma.InputJsonValue,
          lockedAt: input.now,
          lockedBy: input.workerId,
          lockExpiresAt,
          ...(existingOutbox?.correlationId ? {} : { correlationId: initialCorrelationId }),
        },
      });

      return {
        acquired: true,
        holderWorkerId: input.workerId,
        lockExpiresAt,
        outbox,
        previousOutbox: existingOutbox,
        existingPayment,
        existingAllocation,
      };
    });
  },

  updateOutboxState(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_payment_sync'::text), hashtext(${input.idempotencyKey}::text))`;

      const current = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (!current) {
        throw new AppError(
          `OutboxEvent ${input.idempotencyKey} was not found during state update`,
          500,
          'OUTBOX_STATE_MISSING'
        );
      }
      if (current.lockedBy !== null && current.lockedBy !== input.workerId) {
        return current;
      }

      const releaseLock = input.releaseLock ?? input.status !== OutboxEventStatus.PROCESSING;

      return tx.outboxEvent.update({
        where: { idempotencyKey: input.idempotencyKey },
        data: {
          status: input.status,
          payload: input.payload as unknown as Prisma.InputJsonValue,
          ...(input.attempts !== undefined ? { attempts: input.attempts } : {}),
          ...(input.nextRetryAt !== undefined ? { nextRetryAt: input.nextRetryAt } : {}),
          ...(input.processedAt !== undefined ? { processedAt: input.processedAt } : {}),
          ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
          ...(releaseLock ? { lockedBy: null, lockedAt: null, lockExpiresAt: null } : {}),
        },
      });
    });
  },

  async updateLocalInvoiceStatus(invoiceId, status) {
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { status },
    });
  },

  async persistPaymentAndAllocation(data) {
    return prisma.$transaction(async (tx) => {
      const payment = await tx.payment.upsert({
        where: { idempotencyKey: data.paymentIdempotencyKey },
        create: {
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
        },
        update: {
          zohoPaymentNumber: data.zohoPaymentNumber,
          unallocatedAmount: data.unallocatedAmount,
          status: PaymentStatus.ALLOCATED,
          lastError: null,
        },
      });

      const allocation = await tx.paymentAllocation.upsert({
        where: {
          paymentId_invoiceId: {
            paymentId: payment.id,
            invoiceId: data.invoiceId,
          },
        },
        create: {
          paymentId: payment.id,
          invoiceId: data.invoiceId,
          allocatedAmount: data.amount,
          currency: data.currency,
          allocatedAt: data.paymentDate,
          idempotencyKey: data.allocationIdempotencyKey,
        },
        update: {
          allocatedAmount: data.amount,
        },
      });

      await tx.invoice.update({
        where: { id: data.invoiceId },
        data: {
          balanceDue: data.newInvoiceBalanceDue,
          status: data.newInvoiceStatus,
          lastError: null,
        },
      });

      if (data.milestoneId && data.newMilestoneInvoiceStatus) {
        await tx.milestone.update({
          where: { id: data.milestoneId },
          data: {
            invoiceStatus: data.newMilestoneInvoiceStatus,
            lastError: null,
          },
        });
      }

      return { payment, allocation };
    });
  },
};

export interface PaymentSyncClients {
  crm: Pick<ReturnType<typeof createCrmClient>, 'updateModuleRecord'>;
  books: Pick<
    ReturnType<typeof createBooksClient>,
    | 'getOrganizationId'
    | 'getInvoiceById'
    | 'markInvoiceSent'
    | 'listCustomerPayments'
    | 'getCustomerPaymentById'
    | 'createCustomerPayment'
  >;
  repository: PaymentRepository;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  workerId?: string;
  leaseDurationMs?: number;
  lockWaitMaxAttempts?: number;
  lockWaitDelayMs?: number;
  reconciliationMaxAttempts?: number;
  reconciliationDelaysMs?: number[];
}

export function createPaymentSyncService(
  deps: Partial<PaymentSyncClients> = {}
) {
  const crm = deps.crm ?? createCrmClient();
  const books = deps.books ?? createBooksClient();
  const repository = deps.repository ?? prismaPaymentRepository;
  const now = deps.now ?? (() => new Date());
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const workerId = deps.workerId ?? `pay-worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const leaseDurationMs = deps.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
  const lockWaitMaxAttempts = Math.max(1, deps.lockWaitMaxAttempts ?? DEFAULT_LOCK_WAIT_MAX_ATTEMPTS);
  const lockWaitDelayMs = Math.max(0, deps.lockWaitDelayMs ?? DEFAULT_LOCK_WAIT_DELAY_MS);
  const reconciliationMaxAttempts = Math.max(
    1,
    deps.reconciliationMaxAttempts ?? DEFAULT_RECONCILIATION_MAX_ATTEMPTS
  );
  const reconciliationDelaysMs =
    deps.reconciliationDelaysMs ?? DEFAULT_RECONCILIATION_DELAYS_MS;

  async function reconcilePaymentByReference(params: {
    referenceNumber: string;
    zohoContactId: string;
    zohoInvoiceId: string;
    expectedAmount: Prisma.Decimal;
    correlationId: string;
    maxAttempts?: number;
  }): Promise<{
    matches: BooksCustomerPaymentRecord[];
    attemptsUsed: number;
    lastSearchError: string | null;
  }> {
    const maxAttempts = Math.max(1, params.maxAttempts ?? reconciliationMaxAttempts);
    let lastSearchError: string | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) {
        const delayMs =
          reconciliationDelaysMs[
            Math.min(attempt - 1, Math.max(0, reconciliationDelaysMs.length - 1))
          ] ?? 500;
        if (delayMs > 0) {
          await sleep(delayMs);
        }
      }

      try {
        const res = await books.listCustomerPayments(
          {
            referenceNumber: params.referenceNumber,
            customerId: params.zohoContactId,
            perPage: 50,
          },
          { correlationId: params.correlationId }
        );
        const exact = res.data.filter((p) => {
          if (p.customerId !== params.zohoContactId) return false;
          if (p.referenceNumber !== params.referenceNumber) return false;
          const amountMatches =
            p.amount !== null &&
            roundCurrency(toDecimal(String(p.amount))).equals(params.expectedAmount);
          const invoiceMatches =
            p.invoices.length === 0 ||
            p.invoices.some((i) => i.invoiceId === params.zohoInvoiceId);
          return amountMatches && invoiceMatches;
        });

        if (exact.length > 0) {
          return { matches: exact, attemptsUsed: attempt + 1, lastSearchError: null };
        }
        lastSearchError = null;
      } catch (err) {
        lastSearchError =
          redactErrorMessage(err instanceof Error ? err : 'Books payment reconciliation failed') ??
          'Books payment reconciliation failed';
      }
    }

    return {
      matches: [],
      attemptsUsed: maxAttempts,
      lastSearchError,
    };
  }

  async function acquireLeaseWithBoundedWait(
    input: AcquirePaymentLeaseInput
  ): Promise<AcquirePaymentLeaseResult> {
    let lastAttempt: AcquirePaymentLeaseResult | null = null;

    for (let attempt = 0; attempt < lockWaitMaxAttempts; attempt += 1) {
      const result = await repository.acquirePaymentLease(input);
      if (result.acquired) {
        return result;
      }
      lastAttempt = result;
      if (attempt + 1 < lockWaitMaxAttempts) {
        await sleep(lockWaitDelayMs);
      }
    }

    throw new AppError(
      `Payment sync lock timeout for ${input.idempotencyKey} (held by ${lastAttempt?.holderWorkerId ?? 'unknown'})`,
      409,
      'PAYMENT_SYNC_LOCKED'
    );
  }

  return {
    async recordInvoicePayment(input: RecordPaymentInput): Promise<PaymentSyncResult> {
      return runWithZohoLogContext({ crmDealId: input.crmDealId }, async () => {
      const correlationId = input.correlationId ?? crypto.randomUUID();
      const dryRun = Boolean(input.dryRun);
      const currentNow = now();
      const paymentDate = input.paymentDate ?? currentNow;
      const paymentSequence = input.paymentSequence ?? 1;
      const paymentMode: PaymentModeValue = input.paymentMode ?? 'others';
      const paymentAmountDecimal = roundCurrency(toDecimal(input.amount));

      if (paymentAmountDecimal.lte(new Prisma.Decimal('0.00'))) {
        throw new AppError('Payment amount must be greater than zero', 400, 'INVALID_PAYMENT_AMOUNT');
      }

      const organizationId = await books.getOrganizationId(correlationId);
      const idempotencyKey = buildPaymentIdempotencyKey(
        organizationId,
        input.zohoInvoiceId,
        paymentSequence
      );
      const allocationKey = buildPaymentAllocationIdempotencyKey(
        organizationId,
        input.zohoInvoiceId,
        paymentSequence
      );
      const referenceNumber =
        input.referenceNumber ??
        buildPaymentReferenceNumber(input.crmDealId, input.zohoInvoiceId, paymentSequence);

      const graph = await repository.loadDealFinancialGraph(input.crmDealId);
      if (!graph) {
        return {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun,
          correlationId,
          crmDealId: input.crmDealId,
          zohoInvoiceId: input.zohoInvoiceId,
          zohoContactId: null,
          paymentId: null,
          zohoPaymentId: null,
          zohoPaymentNumber: null,
          paymentAmount: paymentAmountDecimal.toFixed(2),
          allocatedAmount: '0.00',
          remainingInvoiceBalance: null,
          invoiceStatus: null,
          crmDealSynced: false,
          dealMetrics: null,
          blockerReason: `Local Deal ${input.crmDealId} was not found in PostgreSQL.`,
        };
      }

      const targetInvoice = graph.invoices.find(
        (inv) => inv.zohoInvoiceId === input.zohoInvoiceId
      );
      if (!targetInvoice || !graph.deal.customer.zohoContactId) {
        return {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun,
          correlationId,
          crmDealId: input.crmDealId,
          zohoInvoiceId: input.zohoInvoiceId,
          zohoContactId: graph.deal.customer.zohoContactId ?? null,
          paymentId: null,
          zohoPaymentId: null,
          zohoPaymentNumber: null,
          paymentAmount: paymentAmountDecimal.toFixed(2),
          allocatedAmount: '0.00',
          remainingInvoiceBalance: null,
          invoiceStatus: null,
          crmDealSynced: false,
          dealMetrics: null,
          blockerReason: !targetInvoice
            ? `Invoice ${input.zohoInvoiceId} was not found locally for Deal ${input.crmDealId}.`
            : 'Customer Zoho Books contact ID is missing.',
        };
      }

      if (
        targetInvoice.status === InvoiceStatus.VOID ||
        targetInvoice.status === InvoiceStatus.DELETED
      ) {
        return {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun,
          correlationId,
          crmDealId: input.crmDealId,
          zohoInvoiceId: input.zohoInvoiceId,
          zohoContactId: graph.deal.customer.zohoContactId,
          paymentId: null,
          zohoPaymentId: null,
          zohoPaymentNumber: null,
          paymentAmount: paymentAmountDecimal.toFixed(2),
          allocatedAmount: '0.00',
          remainingInvoiceBalance: targetInvoice.balanceDue.toFixed(2),
          invoiceStatus: targetInvoice.status,
          crmDealSynced: false,
          dealMetrics: null,
          blockerReason: `Invoice ${input.zohoInvoiceId} has status ${targetInvoice.status} and cannot accept payments.`,
        };
      }

      const alreadyAllocatedLocal = targetInvoice.paymentAllocations
        .filter((a) => a.payment.status !== PaymentStatus.VOID && a.payment.voidedAt === null)
        .reduce((acc, a) => acc.add(roundCurrency(a.allocatedAmount)), new Prisma.Decimal('0.00'));
      const localRemainingBalance = roundCurrency(targetInvoice.amount).sub(alreadyAllocatedLocal);

      if (dryRun) {
        const existingPayment = await repository.findPaymentByIdempotencyKey(idempotencyKey);
        const existingOutbox = await repository.findOutboxByIdempotencyKey(idempotencyKey);
        const existingOutboxPayload = parsePaymentOutboxPayload(existingOutbox?.payload);

        if (existingPayment?.zohoPaymentId) {
          const remotePay = await books
            .getCustomerPaymentById(existingPayment.zohoPaymentId, { correlationId })
            .catch(() => null);
          const metrics = computeDealFinancialMetrics({ graph, now: currentNow });
          return {
            outcome: 'EXISTING_MAPPING',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId: graph.deal.customer.zohoContactId,
            paymentId: existingPayment.id,
            zohoPaymentId: remotePay?.data?.paymentId ?? existingPayment.zohoPaymentId,
            zohoPaymentNumber:
              remotePay?.data?.paymentNumber ?? existingPayment.zohoPaymentNumber,
            paymentAmount: existingPayment.amount.toFixed(2),
            allocatedAmount: existingPayment.amount.toFixed(2),
            remainingInvoiceBalance: localRemainingBalance.toFixed(2),
            invoiceStatus: targetInvoice.status,
            crmDealSynced: Boolean(existingOutboxPayload?.crmDealSynced),
            dealMetrics: metrics,
          };
        }

        if (existingOutboxPayload?.outcome === 'UNKNOWN') {
          return {
            outcome: 'UNKNOWN_PENDING_RECONCILIATION',
            creationOutcome: 'UNKNOWN',
            idempotencyKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId: graph.deal.customer.zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: localRemainingBalance.toFixed(2),
            invoiceStatus: targetInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            blockerReason:
              existingOutbox?.lastError ??
              'Earlier customer payment creation outcome is UNKNOWN and pending reconciliation.',
          };
        }

        if (paymentAmountDecimal.gt(localRemainingBalance)) {
          return {
            outcome: 'BLOCKED_OVER_ALLOCATION',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId: graph.deal.customer.zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: localRemainingBalance.toFixed(2),
            invoiceStatus: targetInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            blockerReason: `Requested payment (${paymentAmountDecimal.toFixed(2)}) exceeds remaining invoice balance (${localRemainingBalance.toFixed(2)}).`,
          };
        }

        const remoteInvRes = await books.getInvoiceById(input.zohoInvoiceId, { correlationId });
        if (!remoteInvRes.data) {
          return {
            outcome: 'BLOCKED_PRECONDITION',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId: graph.deal.customer.zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: localRemainingBalance.toFixed(2),
            invoiceStatus: targetInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            blockerReason: `Zoho Books invoice ${input.zohoInvoiceId} was not found.`,
          };
        }

        const remoteBalance =
          remoteInvRes.data.balance !== null && remoteInvRes.data.balance !== undefined
            ? roundCurrency(toDecimal(String(remoteInvRes.data.balance)))
            : localRemainingBalance;

        if (paymentAmountDecimal.gt(remoteBalance)) {
          return {
            outcome: 'BLOCKED_OVER_ALLOCATION',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId: graph.deal.customer.zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: remoteBalance.toFixed(2),
            invoiceStatus: targetInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            blockerReason: `Requested payment (${paymentAmountDecimal.toFixed(2)}) exceeds Zoho Books invoice balance (${remoteBalance.toFixed(2)}).`,
          };
        }

        const newBalance = localRemainingBalance.sub(paymentAmountDecimal);
        const projectedInvoiceStatus = newBalance.equals(new Prisma.Decimal('0.00'))
          ? InvoiceStatus.PAID
          : InvoiceStatus.PARTIALLY_PAID;
        const projectedMetrics = computeDealFinancialMetrics({
          graph,
          pendingAllocation: { invoiceId: targetInvoice.id, amount: paymentAmountDecimal },
          now: currentNow,
        });
        const crmUpdatePayload = buildCrmDealIntegrationUpdatePayload(projectedMetrics);

        const booksPaymentPayload: CreateBooksCustomerPaymentPayload = {
          customer_id: graph.deal.customer.zohoContactId,
          payment_mode: paymentMode,
          amount: Number(paymentAmountDecimal.toFixed(2)),
          date: toYyyyMmDd(paymentDate),
          reference_number: referenceNumber,
          description: `${DEMO_PAYMENT_DISCLAIMER} Invoice=${targetInvoice.zohoInvoiceNumber ?? input.zohoInvoiceId}, Deal=${input.crmDealId}.`,
          invoices: [
            {
              invoice_id: input.zohoInvoiceId,
              amount_applied: Number(paymentAmountDecimal.toFixed(2)),
            },
          ],
        };

        return {
          outcome: 'DRY_RUN_CREATE_PLANNED',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun: true,
          correlationId,
          crmDealId: input.crmDealId,
          zohoInvoiceId: input.zohoInvoiceId,
          zohoContactId: graph.deal.customer.zohoContactId,
          paymentId: null,
          zohoPaymentId: null,
          zohoPaymentNumber: null,
          paymentAmount: paymentAmountDecimal.toFixed(2),
          allocatedAmount: paymentAmountDecimal.toFixed(2),
          remainingInvoiceBalance: newBalance.toFixed(2),
          invoiceStatus: projectedInvoiceStatus,
          crmDealSynced: false,
          dealMetrics: projectedMetrics,
          plannedPayloadPreview: {
            customerId: graph.deal.customer.zohoContactId,
            zohoInvoiceId: input.zohoInvoiceId,
            requiresMarkInvoiceSent:
              (remoteInvRes.data.status ?? '').toLowerCase() === 'draft',
            exactBooksPaymentPayload: booksPaymentPayload,
            projectedInvoiceBalanceAfterPayment: newBalance.toFixed(2),
            projectedInvoiceStatus,
            projectedDealMetrics: projectedMetrics,
            exactCrmDealUpdatePayload: crmUpdatePayload,
          },
        };
      }

      // Live execution under cross-process PostgreSQL advisory lock + Outbox lease
      const leaseOwnerId = `${workerId}:${crypto.randomUUID()}`;
      const zohoContactId = graph.deal.customer.zohoContactId;

      const lease = await acquireLeaseWithBoundedWait({
        idempotencyKey,
        crmDealId: input.crmDealId,
        dealId: graph.deal.id,
        invoiceId: targetInvoice.id,
        zohoInvoiceId: input.zohoInvoiceId,
        zohoContactId,
        organizationId,
        referenceNumber,
        paymentSequence,
        amount: paymentAmountDecimal.toFixed(2),
        correlationId,
        workerId: leaseOwnerId,
        leaseDurationMs,
        maxAttempts: DEFAULT_OUTBOX_MAX_ATTEMPTS,
        now: currentNow,
      });

      const previousPayload = parsePaymentOutboxPayload(lease.previousOutbox?.payload);
      const currentPayload =
        parsePaymentOutboxPayload(lease.outbox.payload) ?? {
          outcome: 'IN_PROGRESS',
          crmDealId: input.crmDealId,
          dealId: graph.deal.id,
          invoiceId: targetInvoice.id,
          zohoInvoiceId: input.zohoInvoiceId,
          zohoContactId,
          organizationId,
          idempotencyKey,
          referenceNumber,
          paymentSequence,
          amount: paymentAmountDecimal.toFixed(2),
          initialCorrelationId: correlationId,
          lastCorrelationId: correlationId,
        };

      let finalizedOutbox = false;
      const completeOutbox = async (
        status: OutboxEventStatus,
        payload: PaymentOutboxPayload,
        extra?: { lastError?: string | null; processedAt?: Date | null; attempts?: number }
      ) => {
        await repository.updateOutboxState({
          idempotencyKey,
          workerId: leaseOwnerId,
          status,
          payload,
          releaseLock: true,
          ...(extra?.attempts !== undefined ? { attempts: extra.attempts } : {}),
          ...(extra?.lastError !== undefined ? { lastError: extra.lastError } : {}),
          ...(extra?.processedAt !== undefined ? { processedAt: extra.processedAt } : {}),
        });
        finalizedOutbox = true;
      };

      const syncCrmMetricsFromLatestGraph = async (): Promise<{
        metrics: DealFinancialMetricsSummary;
        crmSynced: boolean;
      }> => {
        const latestGraph = (await repository.loadDealFinancialGraph(input.crmDealId)) ?? graph;
        const metrics = computeDealFinancialMetrics({ graph: latestGraph, now: now() });
        const crmPayload = buildCrmDealIntegrationUpdatePayload(metrics);
        await crm.updateModuleRecord('Deals', input.crmDealId, crmPayload, {
          correlationId,
          idempotencyKey: `crm-deal-metrics:${idempotencyKey}`,
        });
        return { metrics, crmSynced: true };
      };

      try {
        // 1. Existing Payment mapping -> verify remote + ensure CRM sync without duplicate POST
        if (lease.existingPayment?.zohoPaymentId) {
          const remotePay = await books
            .getCustomerPaymentById(lease.existingPayment.zohoPaymentId, { correlationId })
            .catch(() => null);

          if (remotePay?.data) {
            const { metrics, crmSynced } = await syncCrmMetricsFromLatestGraph();
            const latestGraph = (await repository.loadDealFinancialGraph(input.crmDealId)) ?? graph;
            const latestInv = latestGraph.invoices.find(
              (inv) => inv.zohoInvoiceId === input.zohoInvoiceId
            );

            await completeOutbox(
              OutboxEventStatus.COMPLETED,
              {
                ...currentPayload,
                outcome: 'COMPLETED',
                zohoPaymentId: remotePay.data.paymentId,
                zohoPaymentNumber: remotePay.data.paymentNumber,
                crmDealSynced: crmSynced,
              },
              { processedAt: lease.outbox.processedAt ?? now(), lastError: null }
            );

            return {
              outcome: 'EXISTING_MAPPING',
              creationOutcome: 'NOT_ATTEMPTED',
              idempotencyKey,
              dryRun: false,
              correlationId,
              crmDealId: input.crmDealId,
              zohoInvoiceId: input.zohoInvoiceId,
              zohoContactId,
              paymentId: lease.existingPayment.id,
              zohoPaymentId: remotePay.data.paymentId,
              zohoPaymentNumber: remotePay.data.paymentNumber,
              paymentAmount: lease.existingPayment.amount.toFixed(2),
              allocatedAmount: lease.existingPayment.amount.toFixed(2),
              remainingInvoiceBalance: latestInv?.balanceDue.toFixed(2) ?? null,
              invoiceStatus: latestInv?.status ?? null,
              crmDealSynced: crmSynced,
              dealMetrics: metrics,
            };
          }
        }

        // Reload fresh graph under lease for accurate remaining balance check
        const freshGraph = (await repository.loadDealFinancialGraph(input.crmDealId)) ?? graph;
        const freshInvoice = freshGraph.invoices.find(
          (inv) => inv.zohoInvoiceId === input.zohoInvoiceId
        )!;
        const freshAlreadyAllocated = freshInvoice.paymentAllocations
          .filter((a) => a.payment.status !== PaymentStatus.VOID && a.payment.voidedAt === null)
          .reduce((acc, a) => acc.add(roundCurrency(a.allocatedAmount)), new Prisma.Decimal('0.00'));
        const freshRemainingBalance = roundCurrency(freshInvoice.amount).sub(freshAlreadyAllocated);

        const applyVerifiedPayment = async (
          verifiedPay: BooksCustomerPaymentRecord,
          outcome: 'CREATED' | 'RECONCILED_AFTER_TIMEOUT',
          creationOutcome: 'CREATED' | 'RECONCILED',
          attemptsUsed?: number
        ): Promise<PaymentSyncResult> => {
          const newBalance = freshRemainingBalance.sub(paymentAmountDecimal);
          const newInvoiceStatus = newBalance.equals(new Prisma.Decimal('0.00'))
            ? InvoiceStatus.PAID
            : InvoiceStatus.PARTIALLY_PAID;
          const newMilestoneStatus = newBalance.equals(new Prisma.Decimal('0.00'))
            ? MilestoneInvoiceStatus.PAID
            : MilestoneInvoiceStatus.PARTIALLY_PAID;

          const { payment } = await repository.persistPaymentAndAllocation({
            paymentIdempotencyKey: idempotencyKey,
            allocationIdempotencyKey: allocationKey,
            customerId: freshGraph.deal.customerId,
            invoiceId: freshInvoice.id,
            milestoneId: freshInvoice.milestoneId,
            zohoPaymentId: verifiedPay.paymentId,
            zohoPaymentNumber: verifiedPay.paymentNumber,
            amount: paymentAmountDecimal,
            unallocatedAmount: new Prisma.Decimal('0.00'),
            currency: freshInvoice.currency,
            paymentDate,
            paymentMode,
            referenceNumber,
            newInvoiceBalanceDue: newBalance,
            newInvoiceStatus,
            newMilestoneInvoiceStatus: freshInvoice.milestoneId ? newMilestoneStatus : null,
          });

          const { metrics, crmSynced } = await syncCrmMetricsFromLatestGraph();

          await completeOutbox(
            OutboxEventStatus.COMPLETED,
            {
              ...currentPayload,
              outcome: 'COMPLETED',
              lastCorrelationId: correlationId,
              zohoPaymentId: verifiedPay.paymentId,
              zohoPaymentNumber: verifiedPay.paymentNumber,
              crmDealSynced: crmSynced,
              ...(attemptsUsed !== undefined ? { reconciliationAttempts: attemptsUsed } : {}),
              lastCheckedAt: now().toISOString(),
            },
            { processedAt: now(), lastError: null }
          );

          return {
            outcome,
            creationOutcome,
            idempotencyKey,
            ...(attemptsUsed !== undefined ? { reconciliationAttempts: attemptsUsed } : {}),
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId,
            paymentId: payment.id,
            zohoPaymentId: verifiedPay.paymentId,
            zohoPaymentNumber: verifiedPay.paymentNumber,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: paymentAmountDecimal.toFixed(2),
            remainingInvoiceBalance: newBalance.toFixed(2),
            invoiceStatus: newInvoiceStatus,
            crmDealSynced: crmSynced,
            dealMetrics: metrics,
          };
        };

        // 2. Prior UNKNOWN state -> reconcile ONLY, never re-POST
        if (previousPayload?.outcome === 'UNKNOWN') {
          const reconciled = await reconcilePaymentByReference({
            referenceNumber,
            zohoContactId,
            zohoInvoiceId: input.zohoInvoiceId,
            expectedAmount: paymentAmountDecimal,
            correlationId,
          });
          const totalAttempts =
            (previousPayload.reconciliationAttempts ?? 0) + reconciled.attemptsUsed;

          if (reconciled.matches.length === 1) {
            const match = reconciled.matches[0];
            const confirmed = await books
              .getCustomerPaymentById(match.paymentId, { correlationId })
              .catch(() => null);
            return applyVerifiedPayment(
              confirmed?.data ?? match,
              'RECONCILED_AFTER_TIMEOUT',
              'RECONCILED',
              totalAttempts
            );
          }

          const uncertainReason =
            reconciled.matches.length > 1
              ? `Multiple Zoho Books customer payments found referencing ${referenceNumber}`
              : [
                  `Customer payment creation outcome in Zoho Books is UNKNOWN and requires reconciliation before any retry`,
                  reconciled.lastSearchError ? `reconcileError=${reconciled.lastSearchError}` : null,
                ]
                  .filter(Boolean)
                  .join('; ');

          await completeOutbox(
            OutboxEventStatus.PENDING,
            {
              ...previousPayload,
              outcome: 'UNKNOWN',
              lastCorrelationId: correlationId,
              reconciliationAttempts: totalAttempts,
              lastCheckedAt: now().toISOString(),
            },
            { lastError: uncertainReason, attempts: (lease.outbox.attempts ?? 0) + 1 }
          );

          return {
            outcome: 'UNKNOWN_PENDING_RECONCILIATION',
            creationOutcome: 'UNKNOWN',
            idempotencyKey,
            reconciliationAttempts: totalAttempts,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: freshRemainingBalance.toFixed(2),
            invoiceStatus: freshInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            failureReason: uncertainReason,
          };
        }

        // 3. Guard over-allocation under lock (handles out-of-order/concurrent partial payments)
        if (paymentAmountDecimal.gt(freshRemainingBalance)) {
          const msg = `Requested payment (${paymentAmountDecimal.toFixed(2)}) exceeds remaining invoice balance (${freshRemainingBalance.toFixed(2)}).`;
          await completeOutbox(
            OutboxEventStatus.FAILED,
            { ...currentPayload, outcome: 'BLOCKED', lastCorrelationId: correlationId },
            { lastError: msg }
          );
          return {
            outcome: 'BLOCKED_OVER_ALLOCATION',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: freshRemainingBalance.toFixed(2),
            invoiceStatus: freshInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            blockerReason: msg,
          };
        }

        const remoteInvRes = await books.getInvoiceById(input.zohoInvoiceId, { correlationId });
        if (!remoteInvRes.data) {
          const msg = `Zoho Books invoice ${input.zohoInvoiceId} was not found.`;
          await completeOutbox(
            OutboxEventStatus.FAILED,
            { ...currentPayload, outcome: 'BLOCKED', lastCorrelationId: correlationId },
            { lastError: msg }
          );
          return {
            outcome: 'BLOCKED_PRECONDITION',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: freshRemainingBalance.toFixed(2),
            invoiceStatus: freshInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            blockerReason: msg,
          };
        }

        if ((remoteInvRes.data.status ?? '').toLowerCase() === 'draft') {
          await books.markInvoiceSent(input.zohoInvoiceId, {
            correlationId,
            idempotencyKey: `invoice-sent:${input.zohoInvoiceId}`,
          });
          await repository.updateLocalInvoiceStatus(freshInvoice.id, InvoiceStatus.SENT);
        }

        const booksPaymentPayload: CreateBooksCustomerPaymentPayload = {
          customer_id: zohoContactId,
          payment_mode: paymentMode,
          amount: Number(paymentAmountDecimal.toFixed(2)),
          date: toYyyyMmDd(paymentDate),
          reference_number: referenceNumber,
          description: `${DEMO_PAYMENT_DISCLAIMER} Invoice=${freshInvoice.zohoInvoiceNumber ?? input.zohoInvoiceId}, Deal=${input.crmDealId}.`,
          invoices: [
            {
              invoice_id: input.zohoInvoiceId,
              amount_applied: Number(paymentAmountDecimal.toFixed(2)),
            },
          ],
        };

        // 4. Write-ahead intent BEFORE POST /books/v3/customerpayments
        const writeAheadPayload: PaymentOutboxPayload = {
          ...currentPayload,
          outcome: 'UNKNOWN',
          postAttemptStartedAt: now().toISOString(),
        };

        const armedOutbox = await repository.updateOutboxState({
          idempotencyKey,
          workerId: leaseOwnerId,
          status: OutboxEventStatus.PROCESSING,
          attempts: (lease.outbox.attempts ?? 0) + 1,
          releaseLock: false,
          payload: writeAheadPayload,
        });

        try {
          const created = await books.createCustomerPayment(booksPaymentPayload, {
            correlationId,
            idempotencyKey,
          });

          let verifiedPay: BooksCustomerPaymentRecord | null = null;
          try {
            const readBack = await books.getCustomerPaymentById(created.data.paymentId, {
              correlationId,
            });
            verifiedPay = readBack.data;
          } catch {
            verifiedPay = null;
          }

          if (!verifiedPay?.paymentId) {
            throw new ZohoApiRequestError(
              `Created Books customer payment ${created.data.paymentId} could not be confirmed by read-back`,
              502,
              'ZOHO_BOOKS_PAYMENT_UNCONFIRMED',
              {
                httpStatus: null,
                endpoint: `/books/v3/customerpayments/${created.data.paymentId}`,
                durationMs: 0,
                retryCount: 0,
                isUncertainOutcome: true,
              }
            );
          }

          return await applyVerifiedPayment(verifiedPay, 'CREATED', 'CREATED');
        } catch (postError) {
          const safeFailure =
            redactErrorMessage(
              postError instanceof Error ? postError : 'Books customer payment creation failed'
            ) ?? 'Books customer payment creation failed';

          if (isDefinitiveClientRejection(postError)) {
            await completeOutbox(
              OutboxEventStatus.FAILED,
              { ...writeAheadPayload, outcome: 'FAILED' },
              { lastError: safeFailure }
            );
            return {
              outcome: 'SYNC_FAILED',
              creationOutcome: 'FAILED',
              idempotencyKey,
              dryRun: false,
              correlationId,
              crmDealId: input.crmDealId,
              zohoInvoiceId: input.zohoInvoiceId,
              zohoContactId,
              paymentId: null,
              zohoPaymentId: null,
              zohoPaymentNumber: null,
              paymentAmount: paymentAmountDecimal.toFixed(2),
              allocatedAmount: '0.00',
              remainingInvoiceBalance: freshRemainingBalance.toFixed(2),
              invoiceStatus: freshInvoice.status,
              crmDealSynced: false,
              dealMetrics: null,
              failureReason: safeFailure,
            };
          }

          const reconciled = await reconcilePaymentByReference({
            referenceNumber,
            zohoContactId,
            zohoInvoiceId: input.zohoInvoiceId,
            expectedAmount: paymentAmountDecimal,
            correlationId,
          });

          if (reconciled.matches.length === 1) {
            const match = reconciled.matches[0];
            const confirmed = await books
              .getCustomerPaymentById(match.paymentId, { correlationId })
              .catch(() => null);
            return applyVerifiedPayment(
              confirmed?.data ?? match,
              'RECONCILED_AFTER_TIMEOUT',
              'RECONCILED',
              reconciled.attemptsUsed
            );
          }

          const uncertainReason = [
            `Customer payment creation outcome in Zoho Books is UNKNOWN and requires reconciliation before any retry`,
            `createError=${safeFailure}`,
            reconciled.lastSearchError ? `reconcileError=${reconciled.lastSearchError}` : null,
          ]
            .filter(Boolean)
            .join('; ');

          await completeOutbox(
            OutboxEventStatus.PENDING,
            {
              ...writeAheadPayload,
              outcome: 'UNKNOWN',
              reconciliationAttempts: reconciled.attemptsUsed,
              lastCheckedAt: now().toISOString(),
            },
            { lastError: uncertainReason, attempts: armedOutbox.attempts }
          );

          return {
            outcome: 'UNKNOWN_PENDING_RECONCILIATION',
            creationOutcome: 'UNKNOWN',
            idempotencyKey,
            reconciliationAttempts: reconciled.attemptsUsed,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            zohoInvoiceId: input.zohoInvoiceId,
            zohoContactId,
            paymentId: null,
            zohoPaymentId: null,
            zohoPaymentNumber: null,
            paymentAmount: paymentAmountDecimal.toFixed(2),
            allocatedAmount: '0.00',
            remainingInvoiceBalance: freshRemainingBalance.toFixed(2),
            invoiceStatus: freshInvoice.status,
            crmDealSynced: false,
            dealMetrics: null,
            failureReason: uncertainReason,
          };
        }
      } finally {
        if (!finalizedOutbox) {
          const latest = await repository.findOutboxByIdempotencyKey(idempotencyKey);
          const latestPayload = parsePaymentOutboxPayload(latest?.payload) ?? currentPayload;
          const preserveUnknown = latestPayload.outcome === 'UNKNOWN';
          await repository
            .updateOutboxState({
              idempotencyKey,
              workerId: leaseOwnerId,
              status: preserveUnknown ? OutboxEventStatus.PENDING : OutboxEventStatus.FAILED,
              payload: preserveUnknown ? latestPayload : { ...latestPayload, outcome: 'FAILED' },
              releaseLock: true,
              lastError:
                latest?.lastError ??
                (preserveUnknown
                  ? 'Payment sync interrupted in UNKNOWN state'
                  : 'Payment sync aborted'),
            })
            .catch(() => {});
        }
      }
      });
    },
  };
}

export const paymentSyncService = createPaymentSyncService();
