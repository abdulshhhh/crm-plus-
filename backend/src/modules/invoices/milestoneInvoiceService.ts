import crypto from 'node:crypto';
import {
  DealIntegrationStatus,
  InvoiceStatus,
  MilestoneInvoiceStatus,
  MilestoneTriggerStatus,
  MilestoneType,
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
import { prisma } from '../../lib/prisma';
import { redactErrorMessage } from '../../lib/redaction';
import { runWithZohoLogContext, ZohoApiRequestError } from '../../lib/zohoHttpClient';
import { AppError } from '../../middleware/errorHandler';
import {
  createBooksClient,
  type BooksInvoiceRecord,
  type BooksSalesOrderRecord,
  type CreateBooksInvoicePayload,
} from '../books/booksClient';
import {
  calculateMilestoneSchedule,
  DEMO_BILLING_ALLOCATION_DISCLAIMER,
  type TaxModeValue,
} from '../finance/financialCalculator';
import {
  DEMO_SIMULATION_DISCLAIMER,
  SIMULATED_VAT_ITEM_NAME,
  verifyBooksVatConfiguration,
} from '../salesOrders/salesOrderSyncService';

const DEFAULT_RECONCILIATION_MAX_ATTEMPTS = 3;
const DEFAULT_RECONCILIATION_DELAYS_MS = [500, 1500, 3000];
const DEFAULT_LEASE_DURATION_MS = 60_000;
const DEFAULT_LOCK_WAIT_MAX_ATTEMPTS = 40;
const DEFAULT_LOCK_WAIT_DELAY_MS = 150;
const DEFAULT_OUTBOX_MAX_ATTEMPTS = 10;

export const SCHEDULED_INVOICE_EVENT_TYPE = 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED';
export const SIGNING_INVOICE_EVENT_TYPE = 'ZOHO_BOOKS_MILESTONE_INVOICE_ISSUE';

export type MilestoneKind = 'SIGNING' | 'GO_LIVE' | 'FINAL';

export type MilestoneInvoiceSyncOutcome =
  | 'EXISTING_MAPPING'
  | 'CREATED'
  | 'RECONCILED_AFTER_TIMEOUT'
  | 'UNKNOWN_PENDING_RECONCILIATION'
  | 'DRY_RUN_CREATE_PLANNED'
  | 'BLOCKED_NOT_DUE'
  | 'BLOCKED_PRECONDITION'
  | 'BLOCKED_TAX_CONFIG'
  | 'SYNC_FAILED';

export type InvoiceCreationState =
  | 'UNKNOWN'
  | 'CREATED'
  | 'RECONCILED'
  | 'FAILED'
  | 'NOT_ATTEMPTED';

// NOTE: This interface was not present in the pasted source but is referenced by
// issueMilestoneInvoice(). Remove this block if it is already declared elsewhere.
export interface IssueMilestoneInvoiceInput {
  crmDealId: string;
  milestoneType: MilestoneKind;
  dryRun?: boolean;
  correlationId?: string;
  allowEarlyExecution?: boolean;
  deferPastDueAutoDispatch?: boolean;
}

export interface ScheduleMilestonesInput {
  crmDealId: string;
  correlationId?: string;
  deferPastDueAutoDispatch?: boolean;
}

export interface ScheduleMilestonesResult {
  outcome: 'SCHEDULED' | 'BLOCKED_PRECONDITION';
  creationOutcome: 'NOT_ATTEMPTED';
  dryRun: false;
  correlationId: string;
  crmDealId: string;
  dealId: string | null;
  taxMode: TaxModeValue;
  zohoSalesOrderId: string | null;
  zohoContactId: string | null;
  scheduledMilestones: ScheduledMilestoneSummary[];
  blockerReason?: string;
}

export interface ScheduledMilestoneSummary {
  milestoneId: string | null;
  milestoneType: MilestoneKind;
  sequenceOrder: number;
  percentage: string;
  subtotalAmount: string;
  actualTaxAmount: string;
  simulatedVatAmount: string;
  amount: string;
  dueDate: string | null;
  triggerStatus: MilestoneTriggerStatus;
  invoiceStatus: MilestoneInvoiceStatus;
  scheduledOutboxKey: string;
  scheduledFor: string | null;
}

export interface MilestoneInvoicePayloadPreview {
  taxMode: TaxModeValue;
  milestoneType: MilestoneKind;
  customerId: string;
  salesOrderId: string;
  requiresSalesOrderMarkOpen: boolean;
  referenceNumber: string;
  exactBooksInvoicePayload: CreateBooksInvoicePayload;
  scheduledMilestones: ScheduledMilestoneSummary[];
  disclaimer: string | null;
}

export interface MilestoneInvoiceSyncResult {
  outcome: MilestoneInvoiceSyncOutcome;
  creationOutcome: InvoiceCreationState;
  taxMode: TaxModeValue;
  milestoneType: MilestoneKind;
  idempotencyKey: string;
  reconciliationAttempts?: number;
  dryRun: boolean;
  correlationId: string;
  crmDealId: string;
  dealId: string | null;
  milestoneId: string | null;
  invoiceId: string | null;
  zohoInvoiceId: string | null;
  zohoInvoiceNumber: string | null;
  zohoSalesOrderId: string | null;
  zohoContactId: string | null;
  subtotalAmount: string | null;
  actualTaxAmount: string | null;
  simulatedVatAmount: string | null;
  totalAmount: string | null;
  dueDate: string | null;
  scheduledMilestones: ScheduledMilestoneSummary[];
  plannedPayloadPreview?: MilestoneInvoicePayloadPreview;
  blockerReason?: string;
  failureReason?: string;
}

export interface MilestoneInvoiceOutboxPayload extends Record<string, unknown> {
  outcome: 'SCHEDULED' | 'IN_PROGRESS' | 'UNKNOWN' | 'COMPLETED' | 'BLOCKED' | 'FAILED';
  taxMode: TaxModeValue;
  crmDealId: string;
  dealId: string;
  milestoneId: string | null;
  milestoneType: MilestoneKind;
  zohoSalesOrderId: string;
  zohoContactId: string;
  organizationId: string;
  idempotencyKey: string;
  referenceNumber: string;
  initialCorrelationId: string;
  lastCorrelationId: string;
  scheduledFor: string | null;
  expectedAmount: string;
  manualExecutionOnly?: boolean;
  zohoInvoiceId?: string | null;
  zohoInvoiceNumber?: string | null;
  postAttemptStartedAt?: string | null;
  reconciliationAttempts?: number;
  lastCheckedAt?: string | null;
}

export type DealWithRelations = Deal & {
  customer: Customer;
  salesOrders: SalesOrder[];
  dealProducts: DealProduct[];
  milestones: Milestone[];
};

export interface AcquireInvoiceLeaseInput {
  idempotencyKey: string;
  crmDealId: string;
  dealId: string;
  milestoneId: string;
  milestoneType: MilestoneKind;
  eventType: string;
  taxMode: TaxModeValue;
  zohoSalesOrderId: string;
  zohoContactId: string;
  organizationId: string;
  referenceNumber: string;
  scheduledFor: Date | null;
  expectedAmount: string;
  correlationId: string;
  workerId: string;
  leaseDurationMs: number;
  maxAttempts: number;
  now: Date;
}

export interface AcquireInvoiceLeaseResult {
  acquired: boolean;
  holderWorkerId: string | null;
  lockExpiresAt: Date | null;
  outbox: OutboxEvent;
  previousOutbox: OutboxEvent | null;
  existingInvoice: Invoice | null;
}

export interface UpdateInvoiceOutboxStateInput {
  idempotencyKey: string;
  workerId: string;
  status: OutboxEventStatus;
  payload: MilestoneInvoiceOutboxPayload;
  attempts?: number;
  nextRetryAt?: Date | null;
  processedAt?: Date | null;
  lastError?: string | null;
  releaseLock?: boolean;
}

export interface MilestoneInvoiceRepository {
  findDealWithRelations(crmDealId: string): Promise<DealWithRelations | null>;
  findInvoiceByIdempotencyKey(idempotencyKey: string): Promise<Invoice | null>;
  findOutboxByIdempotencyKey(idempotencyKey: string): Promise<OutboxEvent | null>;
  findDueScheduledOutboxJobs(now: Date, limit: number): Promise<OutboxEvent[]>;
  upsertMilestone(data: {
    dealId: string;
    milestoneType: MilestoneType;
    label: string;
    sequenceOrder: number;
    percentage: Prisma.Decimal;
    subtotalAmount: Prisma.Decimal;
    taxAmount: Prisma.Decimal;
    simulatedVatAmount: Prisma.Decimal;
    amount: Prisma.Decimal;
    taxMode: TaxMode;
    currency: string;
    dueDaysAfterGoLive: number | null;
    dueDate: Date | null;
    triggerStatus: MilestoneTriggerStatus;
    idempotencyKey: string;
  }): Promise<Milestone>;
  ensureScheduledOutboxJob(data: {
    aggregateId: string;
    eventType: string;
    idempotencyKey: string;
    correlationId: string;
    nextRetryAt: Date;
    payload: MilestoneInvoiceOutboxPayload;
  }): Promise<OutboxEvent>;
  acquireInvoiceLease(input: AcquireInvoiceLeaseInput): Promise<AcquireInvoiceLeaseResult>;
  updateOutboxState(input: UpdateInvoiceOutboxStateInput): Promise<OutboxEvent>;
  upsertInvoice(data: {
    idempotencyKey: string;
    salesOrderId: string;
    milestoneId: string;
    zohoInvoiceId?: string | null;
    zohoInvoiceNumber?: string | null;
    subtotalAmount: Prisma.Decimal;
    taxAmount: Prisma.Decimal;
    simulatedVatAmount: Prisma.Decimal;
    amount: Prisma.Decimal;
    balanceDue: Prisma.Decimal;
    taxMode: TaxMode;
    currency: string;
    issuedAt?: Date | null;
    dueDate?: Date | null;
    status: InvoiceStatus;
    lastError: string | null;
  }): Promise<Invoice>;
  updateMilestoneStatus(
    milestoneId: string,
    data: {
      triggerStatus?: MilestoneTriggerStatus;
      triggeredAt?: Date | null;
      invoiceStatus: MilestoneInvoiceStatus;
      lastError?: string | null;
    }
  ): Promise<void>;
  updateLocalSalesOrderStatus(salesOrderId: string, status: SalesOrderStatus): Promise<void>;
}

export function buildMilestoneIdempotencyKey(
  organizationId: string,
  crmDealId: string,
  milestoneType: MilestoneKind
): string {
  return `milestone:${organizationId}:${crmDealId}:${milestoneType}`;
}

export function buildInvoiceIdempotencyKey(
  organizationId: string,
  crmDealId: string,
  milestoneType: MilestoneKind
): string {
  return `books-invoice:${organizationId}:${crmDealId}:${milestoneType}`;
}

export function buildInvoiceReferenceNumber(
  crmDealId: string,
  milestoneType: MilestoneKind
): string {
  return `${crmDealId}-${milestoneType}`;
}

export function parseMilestoneInvoiceOutboxPayload(
  raw: Prisma.JsonValue | null | undefined
): MilestoneInvoiceOutboxPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.idempotencyKey !== 'string' || typeof obj.crmDealId !== 'string') return null;
  return obj as MilestoneInvoiceOutboxPayload;
}

function toPrismaTaxMode(mode: TaxModeValue): TaxMode {
  return mode === 'DEMO_SIMULATED_VAT' ? TaxMode.DEMO_SIMULATED_VAT : TaxMode.NATIVE_UAE_VAT;
}

function toTaxModeValue(mode: TaxMode): TaxModeValue {
  return mode === TaxMode.DEMO_SIMULATED_VAT ? 'DEMO_SIMULATED_VAT' : 'NATIVE_UAE_VAT';
}

function mapBooksInvoiceStatus(status: string | null | undefined): InvoiceStatus {
  const normalized = (status ?? '').trim().toLowerCase();
  if (normalized === 'draft') return InvoiceStatus.DRAFT;
  if (normalized === 'sent') return InvoiceStatus.SENT;
  if (normalized === 'overdue') return InvoiceStatus.OVERDUE;
  if (normalized === 'partially_paid') return InvoiceStatus.PARTIALLY_PAID;
  if (normalized === 'paid') return InvoiceStatus.PAID;
  if (normalized === 'void') return InvoiceStatus.VOID;
  return InvoiceStatus.UNPAID;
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

function toYyyyMmDd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export const prismaMilestoneInvoiceRepository: MilestoneInvoiceRepository = {
  findDealWithRelations(crmDealId) {
    return prisma.deal.findUnique({
      where: { crmDealId },
      include: {
        customer: true,
        salesOrders: { orderBy: { createdAt: 'desc' } },
        dealProducts: true,
        milestones: { orderBy: { sequenceOrder: 'asc' } },
      },
    });
  },

  findInvoiceByIdempotencyKey(idempotencyKey) {
    return prisma.invoice.findUnique({ where: { idempotencyKey } });
  },

  findOutboxByIdempotencyKey(idempotencyKey) {
    return prisma.outboxEvent.findUnique({ where: { idempotencyKey } });
  },

  findDueScheduledOutboxJobs(now, limit) {
    return prisma.outboxEvent.findMany({
      where: {
        eventType: SCHEDULED_INVOICE_EVENT_TYPE,
        status: OutboxEventStatus.PENDING,
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
      },
      orderBy: [{ nextRetryAt: 'asc' }, { createdAt: 'asc' }],
      take: limit,
    });
  },

  upsertMilestone(data) {
    return prisma.milestone.upsert({
      where: { idempotencyKey: data.idempotencyKey },
      create: {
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
        triggerStatus: data.triggerStatus,
        invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
        idempotencyKey: data.idempotencyKey,
      },
      update: {
        label: data.label,
        dueDaysAfterGoLive: data.dueDaysAfterGoLive,
        dueDate: data.dueDate,
      },
    });
  },

  async ensureScheduledOutboxJob(data) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_milestone_invoice'::text), hashtext(${data.idempotencyKey}::text))`;
      const existing = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: data.idempotencyKey },
      });
      if (existing) {
        return existing;
      }
      return tx.outboxEvent.create({
        data: {
          aggregateType: 'Milestone',
          aggregateId: data.aggregateId,
          eventType: data.eventType,
          idempotencyKey: data.idempotencyKey,
          correlationId: data.correlationId,
          payload: data.payload as unknown as Prisma.InputJsonValue,
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: DEFAULT_OUTBOX_MAX_ATTEMPTS,
          nextRetryAt: data.nextRetryAt,
        },
      });
    });
  },

  acquireInvoiceLease(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_milestone_invoice'::text), hashtext(${input.idempotencyKey}::text))`;

      const existingOutbox = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      const existingInvoice = await tx.invoice.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });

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

      const nextPayload: MilestoneInvoiceOutboxPayload = {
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

      const outbox = await tx.outboxEvent.upsert({
        where: { idempotencyKey: input.idempotencyKey },
        create: {
          aggregateType: 'Milestone',
          aggregateId: input.milestoneId,
          eventType: input.eventType,
          idempotencyKey: input.idempotencyKey,
          correlationId: initialCorrelationId,
          payload: nextPayload as unknown as Prisma.InputJsonValue,
          status: OutboxEventStatus.PROCESSING,
          attempts: 0,
          maxAttempts: input.maxAttempts,
          nextRetryAt: input.scheduledFor,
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
        existingInvoice,
      };
    });
  },

  updateOutboxState(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_milestone_invoice'::text), hashtext(${input.idempotencyKey}::text))`;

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

  upsertInvoice(data) {
    return prisma.invoice.upsert({
      where: { idempotencyKey: data.idempotencyKey },
      create: {
        salesOrderId: data.salesOrderId,
        milestoneId: data.milestoneId,
        zohoInvoiceId: data.zohoInvoiceId ?? null,
        zohoInvoiceNumber: data.zohoInvoiceNumber ?? null,
        subtotalAmount: data.subtotalAmount,
        taxAmount: data.taxAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        amount: data.amount,
        balanceDue: data.balanceDue,
        taxMode: data.taxMode,
        currency: data.currency,
        issuedAt: data.issuedAt ?? null,
        dueDate: data.dueDate ?? null,
        status: data.status,
        idempotencyKey: data.idempotencyKey,
        lastError: data.lastError,
      },
      update: {
        ...(data.zohoInvoiceId !== undefined ? { zohoInvoiceId: data.zohoInvoiceId } : {}),
        ...(data.zohoInvoiceNumber !== undefined
          ? { zohoInvoiceNumber: data.zohoInvoiceNumber }
          : {}),
        subtotalAmount: data.subtotalAmount,
        taxAmount: data.taxAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        amount: data.amount,
        balanceDue: data.balanceDue,
        taxMode: data.taxMode,
        issuedAt: data.issuedAt ?? undefined,
        dueDate: data.dueDate ?? undefined,
        status: data.status,
        lastError: data.lastError,
      },
    });
  },

  async updateMilestoneStatus(milestoneId, data) {
    await prisma.milestone.update({
      where: { id: milestoneId },
      data: {
        ...(data.triggerStatus !== undefined ? { triggerStatus: data.triggerStatus } : {}),
        ...(data.triggeredAt !== undefined ? { triggeredAt: data.triggeredAt } : {}),
        invoiceStatus: data.invoiceStatus,
        ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
      },
    });
  },

  async updateLocalSalesOrderStatus(salesOrderId, status) {
    await prisma.salesOrder.update({
      where: { id: salesOrderId },
      data: { status },
    });
  },
};

export interface MilestoneInvoiceClients {
  books: Pick<
    ReturnType<typeof createBooksClient>,
    | 'getOrganizationId'
    | 'getSalesOrderById'
    | 'markSalesOrderOpen'
    | 'getTaxConfiguration'
    | 'listInvoices'
    | 'getInvoiceById'
    | 'createInvoice'
  >;
  repository: MilestoneInvoiceRepository;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  workerId?: string;
  leaseDurationMs?: number;
  lockWaitMaxAttempts?: number;
  lockWaitDelayMs?: number;
  reconciliationMaxAttempts?: number;
  reconciliationDelaysMs?: number[];
}

export function createMilestoneInvoiceService(
  deps: Partial<MilestoneInvoiceClients> = {}
) {
  const books = deps.books ?? createBooksClient();
  const repository = deps.repository ?? prismaMilestoneInvoiceRepository;
  const now = deps.now ?? (() => new Date());
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const workerId = deps.workerId ?? `inv-worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const leaseDurationMs = deps.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
  const lockWaitMaxAttempts = Math.max(1, deps.lockWaitMaxAttempts ?? DEFAULT_LOCK_WAIT_MAX_ATTEMPTS);
  const lockWaitDelayMs = Math.max(0, deps.lockWaitDelayMs ?? DEFAULT_LOCK_WAIT_DELAY_MS);
  const reconciliationMaxAttempts = Math.max(
    1,
    deps.reconciliationMaxAttempts ?? DEFAULT_RECONCILIATION_MAX_ATTEMPTS
  );
  const reconciliationDelaysMs =
    deps.reconciliationDelaysMs ?? DEFAULT_RECONCILIATION_DELAYS_MS;

  async function ensureSchedule(params: {
    deal: DealWithRelations;
    salesOrder: SalesOrder;
    organizationId: string;
    correlationId: string;
    dryRun: boolean;
    deferPastDueAutoDispatch?: boolean;
  }): Promise<{
    milestonesByType: Map<MilestoneKind, Milestone | null>;
    summaries: ScheduledMilestoneSummary[];
    disclaimer: string | null;
  }> {
    const taxModeValue = toTaxModeValue(params.deal.taxMode);
    const effectiveRate =
      taxModeValue === 'DEMO_SIMULATED_VAT'
        ? params.deal.dealValue.gt(0) && params.deal.simulatedVatAmount.gt(0)
          ? params.deal.simulatedVatAmount.div(params.deal.dealValue).mul(100).toFixed(2)
          : '5.00'
        : params.deal.vatRate.toFixed(2);

    const schedule = calculateMilestoneSchedule({
      subtotalAmount: params.deal.dealValue,
      vatRate: effectiveRate,
      taxMode: taxModeValue,
      goLiveDate: params.deal.goLiveDate ?? undefined,
      milestones: [
        { milestoneType: 'SIGNING', label: 'Signing Milestone (50%)', percentage: '50' },
        {
          milestoneType: 'GO_LIVE',
          label: 'Go-live Milestone (30%)',
          percentage: '30',
          dueDaysAfterGoLive: 0,
        },
        {
          milestoneType: 'FINAL',
          label: 'Final Milestone — 90 Days Post Go-live (20%)',
          percentage: '20',
          dueDaysAfterGoLive: 90,
        },
      ],
    });

    if (!schedule.contract.totalAmount.equals(params.deal.totalAmount)) {
      throw new AppError(
        `Calculated milestone gross total (${schedule.contract.totalAmount.toFixed(2)}) does not match persisted Deal total (${params.deal.totalAmount.toFixed(2)})`,
        422,
        'MILESTONE_TOTAL_MISMATCH'
      );
    }

    const milestonesByType = new Map<MilestoneKind, Milestone | null>();
    const summaries: ScheduledMilestoneSummary[] = [];

    for (const calc of schedule.milestones) {
      const mType = calc.milestoneType as MilestoneKind;
      const mKey = buildMilestoneIdempotencyKey(
        params.organizationId,
        params.deal.crmDealId,
        mType
      );
      const invKey = buildInvoiceIdempotencyKey(
        params.organizationId,
        params.deal.crmDealId,
        mType
      );

      let persisted =
        params.deal.milestones.find((m) => m.milestoneType === mType) ?? null;

      if (!params.dryRun) {
        persisted = await repository.upsertMilestone({
          dealId: params.deal.id,
          milestoneType: mType as MilestoneType,
          label: calc.label ?? `${mType} Milestone`,
          sequenceOrder: calc.sequenceOrder,
          percentage: calc.percentage,
          subtotalAmount: calc.subtotalAmount,
          taxAmount: calc.taxAmount,
          simulatedVatAmount: calc.simulatedVatAmount,
          amount: calc.amount,
          taxMode: toPrismaTaxMode(taxModeValue),
          currency: params.deal.currency,
          dueDaysAfterGoLive: calc.dueDaysAfterGoLive,
          dueDate: calc.dueDate,
          triggerStatus:
            mType === 'SIGNING'
              ? MilestoneTriggerStatus.READY
              : MilestoneTriggerStatus.PENDING,
          idempotencyKey: mKey,
        });

        // Schedule GO_LIVE and FINAL invoices persistently in PostgreSQL OutboxEvent (no setTimeout)
        if ((mType === 'GO_LIVE' || mType === 'FINAL') && calc.dueDate) {
          const isPastDueAtSchedule = calc.dueDate.getTime() <= now().getTime();
          const manualExecutionOnly = Boolean(
            params.deferPastDueAutoDispatch && isPastDueAtSchedule
          );
          await repository.ensureScheduledOutboxJob({
            aggregateId: persisted.id,
            eventType: SCHEDULED_INVOICE_EVENT_TYPE,
            idempotencyKey: invKey,
            correlationId: params.correlationId,
            nextRetryAt: calc.dueDate,
            payload: {
              outcome: 'SCHEDULED',
              taxMode: taxModeValue,
              crmDealId: params.deal.crmDealId,
              dealId: params.deal.id,
              milestoneId: persisted.id,
              milestoneType: mType,
              zohoSalesOrderId: params.salesOrder.zohoSalesOrderId!,
              zohoContactId: params.deal.customer.zohoContactId!,
              organizationId: params.organizationId,
              idempotencyKey: invKey,
              referenceNumber: buildInvoiceReferenceNumber(params.deal.crmDealId, mType),
              initialCorrelationId: params.correlationId,
              lastCorrelationId: params.correlationId,
              scheduledFor: calc.dueDate.toISOString(),
              expectedAmount: calc.amount.toFixed(2),
              ...(manualExecutionOnly ? { manualExecutionOnly: true } : {}),
            },
          });
        }
      }

      milestonesByType.set(mType, persisted);
      summaries.push({
        milestoneId: persisted?.id ?? null,
        milestoneType: mType,
        sequenceOrder: calc.sequenceOrder,
        percentage: calc.percentage.toFixed(2),
        subtotalAmount: calc.subtotalAmount.toFixed(2),
        actualTaxAmount: calc.taxAmount.toFixed(2),
        simulatedVatAmount: calc.simulatedVatAmount.toFixed(2),
        amount: calc.amount.toFixed(2),
        dueDate: calc.dueDate ? calc.dueDate.toISOString().slice(0, 10) : null,
        triggerStatus:
          persisted?.triggerStatus ??
          (mType === 'SIGNING'
            ? MilestoneTriggerStatus.READY
            : MilestoneTriggerStatus.PENDING),
        invoiceStatus: persisted?.invoiceStatus ?? MilestoneInvoiceStatus.NOT_INVOICED,
        scheduledOutboxKey: invKey,
        scheduledFor: calc.dueDate ? calc.dueDate.toISOString() : null,
      });
    }

    return {
      milestonesByType,
      summaries,
      disclaimer: schedule.allocationDisclaimer,
    };
  }

  async function buildBooksInvoicePayload(params: {
    deal: DealWithRelations;
    salesOrder: SalesOrder;
    booksSalesOrder: BooksSalesOrderRecord;
    milestoneSummary: ScheduledMilestoneSummary;
    issueDate: Date;
    correlationId: string;
  }): Promise<CreateBooksInvoicePayload> {
    const taxModeValue = toTaxModeValue(params.deal.taxMode);
    const zohoContactId = params.deal.customer.zohoContactId!;
    const zohoSalesOrderId = params.salesOrder.zohoSalesOrderId!;
    const fraction = Number(
      new Prisma.Decimal(params.milestoneSummary.percentage).div(100).toFixed(4)
    );
    const refNumber = buildInvoiceReferenceNumber(
      params.deal.crmDealId,
      params.milestoneSummary.milestoneType
    );

    const primarySoLine =
      params.booksSalesOrder.lineItems.find((li) => Boolean(li.itemId)) ??
      params.booksSalesOrder.lineItems[0];

    if (!primarySoLine) {
      throw new AppError(
        `Zoho Books Sales Order ${zohoSalesOrderId} returned 0 line items`,
        422,
        'BOOKS_SALES_ORDER_NO_LINES'
      );
    }

    let nativeTaxId: string | undefined;
    if (taxModeValue === 'NATIVE_UAE_VAT') {
      const taxCfg = await books.getTaxConfiguration({ correlationId: params.correlationId });
      const check = verifyBooksVatConfiguration(taxCfg.data, '5.00');
      if (!check.summary.confirmed || !check.tax) {
        throw new AppError(
          check.summary.blockerReason ?? 'Native 5% VAT is not configured in Zoho Books',
          422,
          'NATIVE_VAT_UNCONFIRMED'
        );
      }
      nativeTaxId = check.tax.taxId;
    }

    const serviceLineRate =
      primarySoLine.rate !== null && primarySoLine.rate !== undefined
        ? Number(primarySoLine.rate)
        : Number(params.deal.dealValue.toFixed(2));

    const lineItems: CreateBooksInvoicePayload['line_items'] = [
      {
        ...(primarySoLine.lineItemId ? { salesorder_item_id: primarySoLine.lineItemId } : {}),
        ...(primarySoLine.itemId ? { item_id: primarySoLine.itemId } : {}),
        name: primarySoLine.name ?? 'ERP Implementation Services',
        description: `Milestone ${params.milestoneSummary.sequenceOrder}/3 (${params.milestoneSummary.milestoneType} ${params.milestoneSummary.percentage}%) for CRM Deal ${params.deal.crmDealId}`,
        quantity: fraction,
        rate: serviceLineRate,
        ...(nativeTaxId ? { tax_id: nativeTaxId } : {}),
      },
    ];

    if (taxModeValue === 'DEMO_SIMULATED_VAT') {
      const simSoLine = params.booksSalesOrder.lineItems.find(
        (li) =>
          !li.itemId &&
          (li.name ?? '').trim().toLowerCase() === SIMULATED_VAT_ITEM_NAME.toLowerCase()
      );
      const simLineRate =
        simSoLine?.rate !== null && simSoLine?.rate !== undefined
          ? Number(simSoLine.rate)
          : Number(params.deal.simulatedVatAmount.toFixed(2));

      lineItems.push({
        ...(simSoLine?.lineItemId ? { salesorder_item_id: simSoLine.lineItemId } : {}),
        name: SIMULATED_VAT_ITEM_NAME,
        description: `Demo-only 5% billing simulation (${params.milestoneSummary.percentage}% milestone share = AED ${params.milestoneSummary.simulatedVatAmount}). This is not statutory UAE VAT and not a UAE Tax Invoice; no tax_id or TRN applied.`,
        product_type: 'service',
        quantity: fraction,
        rate: simLineRate,
      });
    }

    const issueDateStr = toYyyyMmDd(params.issueDate);
    const rawDueDateStr = params.milestoneSummary.dueDate ?? issueDateStr;
    // Zoho Books rejects invoices with due_date earlier than invoice date (HTTP 400);
    // preserve past contractual due dates in PostgreSQL while clamping Books due_date >= date.
    const dueDateStr = rawDueDateStr < issueDateStr ? issueDateStr : rawDueDateStr;

    const notes =
      taxModeValue === 'DEMO_SIMULATED_VAT'
        ? `${DEMO_SIMULATION_DISCLAIMER} Milestone ${params.milestoneSummary.milestoneType} (${params.milestoneSummary.percentage}% = AED ${params.milestoneSummary.amount}: AED ${params.milestoneSummary.subtotalAmount} contract revenue + AED ${params.milestoneSummary.simulatedVatAmount} demo-only non-tax simulation).`
        : `Milestone ${params.milestoneSummary.milestoneType} (${params.milestoneSummary.percentage}%) invoice for CRM Deal ${params.deal.crmDealId} (Sales Order ${zohoSalesOrderId}).`;

    const terms =
      taxModeValue === 'DEMO_SIMULATED_VAT'
        ? `${DEMO_BILLING_ALLOCATION_DISCLAIMER} This is not statutory UAE VAT and not a UAE Tax Invoice.`
        : `Milestone billing per Sales Order ${params.booksSalesOrder.salesOrderNumber ?? zohoSalesOrderId}.`;

    return {
      customer_id: zohoContactId,
      salesorder_id: zohoSalesOrderId,
      reference_number: refNumber,
      date: issueDateStr,
      due_date: dueDateStr,
      notes,
      terms,
      line_items: lineItems,
    };
  }

  async function reconcileInvoiceAfterUncertainty(params: {
    referenceNumber: string;
    zohoContactId: string;
    zohoSalesOrderId: string;
    correlationId: string;
    maxAttempts?: number;
  }): Promise<{
    matches: BooksInvoiceRecord[];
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
        const res = await books.listInvoices(
          {
            referenceNumber: params.referenceNumber,
            customerId: params.zohoContactId,
            perPage: 50,
          },
          { correlationId: params.correlationId }
        );
        const exact = res.data.filter(
          (inv) =>
            inv.customerId === params.zohoContactId &&
            inv.referenceNumber === params.referenceNumber &&
            (!inv.salesOrderId || inv.salesOrderId === params.zohoSalesOrderId)
        );
        if (exact.length > 0) {
          return { matches: exact, attemptsUsed: attempt + 1, lastSearchError: null };
        }
        lastSearchError = null;
      } catch (err) {
        lastSearchError =
          redactErrorMessage(err instanceof Error ? err : 'Books invoice reconciliation failed') ??
          'Books invoice reconciliation failed';
      }
    }

    return {
      matches: [],
      attemptsUsed: maxAttempts,
      lastSearchError,
    };
  }

  async function acquireLeaseWithBoundedWait(params: {
    input: AcquireInvoiceLeaseInput;
  }): Promise<AcquireInvoiceLeaseResult> {
    let lastAttempt: AcquireInvoiceLeaseResult | null = null;

    for (let attempt = 0; attempt < lockWaitMaxAttempts; attempt += 1) {
      const result = await repository.acquireInvoiceLease(params.input);
      if (result.acquired) {
        return result;
      }
      lastAttempt = result;
      if (attempt + 1 < lockWaitMaxAttempts) {
        await sleep(lockWaitDelayMs);
      }
    }

    throw new AppError(
      `Invoice creation lock timeout for ${params.input.idempotencyKey} (held by ${lastAttempt?.holderWorkerId ?? 'unknown'})`,
      409,
      'MILESTONE_INVOICE_LOCKED'
    );
  }

  async function scheduleMilestonesOnly(
    input: ScheduleMilestonesInput
  ): Promise<ScheduleMilestonesResult> {
    const correlationId = input.correlationId ?? crypto.randomUUID();
    const deal = await repository.findDealWithRelations(input.crmDealId);

    const blocked = (
      reason: string,
      dealId: string | null = null,
      taxMode: TaxModeValue = 'NATIVE_UAE_VAT',
      zohoSalesOrderId: string | null = null,
      zohoContactId: string | null = null
    ): ScheduleMilestonesResult => ({
      outcome: 'BLOCKED_PRECONDITION',
      creationOutcome: 'NOT_ATTEMPTED',
      dryRun: false,
      correlationId,
      crmDealId: input.crmDealId,
      dealId,
      taxMode,
      zohoSalesOrderId,
      zohoContactId,
      scheduledMilestones: [],
      blockerReason: reason,
    });

    if (!deal) {
      return blocked(`Local Deal ${input.crmDealId} was not found in PostgreSQL.`);
    }

    const taxMode = toTaxModeValue(deal.taxMode);
    const salesOrder =
      deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId)) ?? null;

    if (!salesOrder?.zohoSalesOrderId || !deal.customer.zohoContactId) {
      return blocked(
        'Synced Books Sales Order ID and Customer Contact ID are required.',
        deal.id,
        taxMode,
        salesOrder?.zohoSalesOrderId ?? null,
        deal.customer.zohoContactId ?? null
      );
    }

    if (deal.integrationStatus !== DealIntegrationStatus.SYNCED) {
      return blocked(
        `Deal ${input.crmDealId} integrationStatus is ${deal.integrationStatus}, expected SYNCED.`,
        deal.id,
        taxMode,
        salesOrder.zohoSalesOrderId,
        deal.customer.zohoContactId
      );
    }

    const organizationId = await books.getOrganizationId(correlationId);
    const { summaries } = await ensureSchedule({
      deal,
      salesOrder,
      organizationId,
      correlationId,
      dryRun: false,
      deferPastDueAutoDispatch: input.deferPastDueAutoDispatch,
    });

    return {
      outcome: 'SCHEDULED',
      creationOutcome: 'NOT_ATTEMPTED',
      dryRun: false,
      correlationId,
      crmDealId: input.crmDealId,
      dealId: deal.id,
      taxMode,
      zohoSalesOrderId: salesOrder.zohoSalesOrderId,
      zohoContactId: deal.customer.zohoContactId,
      scheduledMilestones: summaries,
    };
  }

  async function issueMilestoneInvoice(
    input: IssueMilestoneInvoiceInput
  ): Promise<MilestoneInvoiceSyncResult> {
    return runWithZohoLogContext({ crmDealId: input.crmDealId }, async () => {
    const correlationId = input.correlationId ?? crypto.randomUUID();
    const dryRun = Boolean(input.dryRun);
    const currentNow = now();
    const organizationId = await books.getOrganizationId(correlationId);
    const invoiceKey = buildInvoiceIdempotencyKey(
      organizationId,
      input.crmDealId,
      input.milestoneType
    );
    const referenceNumber = buildInvoiceReferenceNumber(input.crmDealId, input.milestoneType);

    const deal = await repository.findDealWithRelations(input.crmDealId);
    if (!deal) {
      return {
        outcome: 'BLOCKED_PRECONDITION',
        creationOutcome: 'NOT_ATTEMPTED',
        taxMode: 'NATIVE_UAE_VAT',
        milestoneType: input.milestoneType,
        idempotencyKey: invoiceKey,
        dryRun,
        correlationId,
        crmDealId: input.crmDealId,
        dealId: null,
        milestoneId: null,
        invoiceId: null,
        zohoInvoiceId: null,
        zohoInvoiceNumber: null,
        zohoSalesOrderId: null,
        zohoContactId: null,
        subtotalAmount: null,
        actualTaxAmount: null,
        simulatedVatAmount: null,
        totalAmount: null,
        dueDate: null,
        scheduledMilestones: [],
        blockerReason: `Local Deal ${input.crmDealId} was not found in PostgreSQL.`,
      };
    }

    const taxModeValue = toTaxModeValue(deal.taxMode);
    const salesOrder = deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId)) ?? null;
    if (!salesOrder?.zohoSalesOrderId || !deal.customer.zohoContactId) {
      return {
        outcome: 'BLOCKED_PRECONDITION',
        creationOutcome: 'NOT_ATTEMPTED',
        taxMode: taxModeValue,
        milestoneType: input.milestoneType,
        idempotencyKey: invoiceKey,
        dryRun,
        correlationId,
        crmDealId: input.crmDealId,
        dealId: deal.id,
        milestoneId: null,
        invoiceId: null,
        zohoInvoiceId: null,
        zohoInvoiceNumber: null,
        zohoSalesOrderId: salesOrder?.zohoSalesOrderId ?? null,
        zohoContactId: deal.customer.zohoContactId ?? null,
        subtotalAmount: null,
        actualTaxAmount: null,
        simulatedVatAmount: null,
        totalAmount: null,
        dueDate: null,
        scheduledMilestones: [],
        blockerReason: 'Synced Books Sales Order ID and Customer Contact ID are required before invoicing.',
      };
    }

    if (deal.integrationStatus !== DealIntegrationStatus.SYNCED) {
      return {
        outcome: 'BLOCKED_PRECONDITION',
        creationOutcome: 'NOT_ATTEMPTED',
        taxMode: taxModeValue,
        milestoneType: input.milestoneType,
        idempotencyKey: invoiceKey,
        dryRun,
        correlationId,
        crmDealId: input.crmDealId,
        dealId: deal.id,
        milestoneId: null,
        invoiceId: null,
        zohoInvoiceId: null,
        zohoInvoiceNumber: null,
        zohoSalesOrderId: salesOrder.zohoSalesOrderId,
        zohoContactId: deal.customer.zohoContactId,
        subtotalAmount: null,
        actualTaxAmount: null,
        simulatedVatAmount: null,
        totalAmount: null,
        dueDate: null,
        scheduledMilestones: [],
        blockerReason: `Deal ${input.crmDealId} integrationStatus is ${deal.integrationStatus}, expected SYNCED.`,
      };
    }

    const { milestonesByType, summaries, disclaimer } = await ensureSchedule({
      deal,
      salesOrder,
      organizationId,
      correlationId,
      dryRun,
      deferPastDueAutoDispatch: input.deferPastDueAutoDispatch,
    });

    const targetSummary = summaries.find((s) => s.milestoneType === input.milestoneType)!;
    const targetMilestone = milestonesByType.get(input.milestoneType) ?? null;

    if (targetMilestone?.triggerStatus === MilestoneTriggerStatus.SKIPPED) {
      return {
        outcome: 'BLOCKED_PRECONDITION',
        creationOutcome: 'NOT_ATTEMPTED',
        taxMode: taxModeValue,
        milestoneType: input.milestoneType,
        idempotencyKey: invoiceKey,
        dryRun,
        correlationId,
        crmDealId: input.crmDealId,
        dealId: deal.id,
        milestoneId: targetMilestone.id,
        invoiceId: null,
        zohoInvoiceId: null,
        zohoInvoiceNumber: null,
        zohoSalesOrderId: salesOrder.zohoSalesOrderId,
        zohoContactId: deal.customer.zohoContactId,
        subtotalAmount: targetSummary.subtotalAmount,
        actualTaxAmount: targetSummary.actualTaxAmount,
        simulatedVatAmount: targetSummary.simulatedVatAmount,
        totalAmount: targetSummary.amount,
        dueDate: targetSummary.dueDate,
        scheduledMilestones: summaries,
        blockerReason: `Milestone ${input.milestoneType} is marked SKIPPED pending operator resolution and will not be invoiced automatically.`,
      };
    }

    const dueDateObj = targetSummary.scheduledFor ? new Date(targetSummary.scheduledFor) : null;

    if (dueDateObj && dueDateObj.getTime() > currentNow.getTime() && !input.allowEarlyExecution) {
      return {
        outcome: 'BLOCKED_NOT_DUE',
        creationOutcome: 'NOT_ATTEMPTED',
        taxMode: taxModeValue,
        milestoneType: input.milestoneType,
        idempotencyKey: invoiceKey,
        dryRun,
        correlationId,
        crmDealId: input.crmDealId,
        dealId: deal.id,
        milestoneId: targetMilestone?.id ?? null,
        invoiceId: null,
        zohoInvoiceId: null,
        zohoInvoiceNumber: null,
        zohoSalesOrderId: salesOrder.zohoSalesOrderId,
        zohoContactId: deal.customer.zohoContactId,
        subtotalAmount: targetSummary.subtotalAmount,
        actualTaxAmount: targetSummary.actualTaxAmount,
        simulatedVatAmount: targetSummary.simulatedVatAmount,
        totalAmount: targetSummary.amount,
        dueDate: targetSummary.dueDate,
        scheduledMilestones: summaries,
        blockerReason: `Milestone ${input.milestoneType} is scheduled for ${targetSummary.dueDate} and is not yet due (now=${currentNow.toISOString()}).`,
      };
    }

    if (dryRun) {
      const existingInv = await repository.findInvoiceByIdempotencyKey(invoiceKey);
      const existingOutbox = await repository.findOutboxByIdempotencyKey(invoiceKey);
      const existingPayload = parseMilestoneInvoiceOutboxPayload(existingOutbox?.payload);

      if (existingInv?.zohoInvoiceId) {
        const remote = await books
          .getInvoiceById(existingInv.zohoInvoiceId, { correlationId })
          .catch(() => null);
        if (remote?.data) {
          return {
            outcome: 'EXISTING_MAPPING',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode: taxModeValue,
            milestoneType: input.milestoneType,
            idempotencyKey: invoiceKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            dealId: deal.id,
            milestoneId: targetMilestone?.id ?? null,
            invoiceId: existingInv.id,
            zohoInvoiceId: remote.data.invoiceId,
            zohoInvoiceNumber: remote.data.invoiceNumber,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: deal.customer.zohoContactId,
            subtotalAmount: targetSummary.subtotalAmount,
            actualTaxAmount: targetSummary.actualTaxAmount,
            simulatedVatAmount: targetSummary.simulatedVatAmount,
            totalAmount: targetSummary.amount,
            dueDate: targetSummary.dueDate,
            scheduledMilestones: summaries,
          };
        }
      }

      if (existingPayload?.outcome === 'UNKNOWN') {
        return {
          outcome: 'UNKNOWN_PENDING_RECONCILIATION',
          creationOutcome: 'UNKNOWN',
          taxMode: taxModeValue,
          milestoneType: input.milestoneType,
          idempotencyKey: invoiceKey,
          dryRun: true,
          correlationId,
          crmDealId: input.crmDealId,
          dealId: deal.id,
          milestoneId: targetMilestone?.id ?? null,
          invoiceId: existingInv?.id ?? null,
          zohoInvoiceId: null,
          zohoInvoiceNumber: null,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          zohoContactId: deal.customer.zohoContactId,
          subtotalAmount: targetSummary.subtotalAmount,
          actualTaxAmount: targetSummary.actualTaxAmount,
          simulatedVatAmount: targetSummary.simulatedVatAmount,
          totalAmount: targetSummary.amount,
          dueDate: targetSummary.dueDate,
          scheduledMilestones: summaries,
          blockerReason:
            existingOutbox?.lastError ??
            'Earlier milestone invoice creation outcome is UNKNOWN and pending reconciliation.',
        };
      }

      const booksSoRes = await books.getSalesOrderById(salesOrder.zohoSalesOrderId, {
        correlationId,
      });
      if (!booksSoRes.data) {
        return {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: taxModeValue,
          milestoneType: input.milestoneType,
          idempotencyKey: invoiceKey,
          dryRun: true,
          correlationId,
          crmDealId: input.crmDealId,
          dealId: deal.id,
          milestoneId: targetMilestone?.id ?? null,
          invoiceId: null,
          zohoInvoiceId: null,
          zohoInvoiceNumber: null,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          zohoContactId: deal.customer.zohoContactId,
          subtotalAmount: targetSummary.subtotalAmount,
          actualTaxAmount: targetSummary.actualTaxAmount,
          simulatedVatAmount: targetSummary.simulatedVatAmount,
          totalAmount: targetSummary.amount,
          dueDate: targetSummary.dueDate,
          scheduledMilestones: summaries,
          blockerReason: `Zoho Books Sales Order ${salesOrder.zohoSalesOrderId} was not found.`,
        };
      }

      let payload: CreateBooksInvoicePayload;
      try {
        payload = await buildBooksInvoicePayload({
          deal,
          salesOrder,
          booksSalesOrder: booksSoRes.data,
          milestoneSummary: targetSummary,
          issueDate: currentNow,
          correlationId,
        });
      } catch (err) {
        if (err instanceof AppError && err.code === 'NATIVE_VAT_UNCONFIRMED') {
          return {
            outcome: 'BLOCKED_TAX_CONFIG',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode: taxModeValue,
            milestoneType: input.milestoneType,
            idempotencyKey: invoiceKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            dealId: deal.id,
            milestoneId: targetMilestone?.id ?? null,
            invoiceId: null,
            zohoInvoiceId: null,
            zohoInvoiceNumber: null,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: deal.customer.zohoContactId,
            subtotalAmount: targetSummary.subtotalAmount,
            actualTaxAmount: targetSummary.actualTaxAmount,
            simulatedVatAmount: targetSummary.simulatedVatAmount,
            totalAmount: targetSummary.amount,
            dueDate: targetSummary.dueDate,
            scheduledMilestones: summaries,
            blockerReason: err.message,
          };
        }
        throw err;
      }

      const requiresOpen = (booksSoRes.data.status ?? '').toLowerCase() === 'draft';

      return {
        outcome: 'DRY_RUN_CREATE_PLANNED',
        creationOutcome: 'NOT_ATTEMPTED',
        taxMode: taxModeValue,
        milestoneType: input.milestoneType,
        idempotencyKey: invoiceKey,
        dryRun: true,
        correlationId,
        crmDealId: input.crmDealId,
        dealId: deal.id,
        milestoneId: targetMilestone?.id ?? null,
        invoiceId: null,
        zohoInvoiceId: null,
        zohoInvoiceNumber: null,
        zohoSalesOrderId: salesOrder.zohoSalesOrderId,
        zohoContactId: deal.customer.zohoContactId,
        subtotalAmount: targetSummary.subtotalAmount,
        actualTaxAmount: targetSummary.actualTaxAmount,
        simulatedVatAmount: targetSummary.simulatedVatAmount,
        totalAmount: targetSummary.amount,
        dueDate: targetSummary.dueDate,
        scheduledMilestones: summaries,
        plannedPayloadPreview: {
          taxMode: taxModeValue,
          milestoneType: input.milestoneType,
          customerId: deal.customer.zohoContactId,
          salesOrderId: salesOrder.zohoSalesOrderId,
          requiresSalesOrderMarkOpen: requiresOpen,
          referenceNumber,
          exactBooksInvoicePayload: payload,
          scheduledMilestones: summaries,
          disclaimer,
        },
      };
    }

    // Live execution under cross-process PostgreSQL advisory lock & Outbox lease
    if (!targetMilestone) {
      throw new AppError(
        `Persisted milestone ${input.milestoneType} missing for deal ${input.crmDealId}`,
        500,
        'MILESTONE_MISSING'
      );
    }

    const leaseOwnerId = `${workerId}:${crypto.randomUUID()}`;
    const eventType =
      input.milestoneType === 'SIGNING'
        ? SIGNING_INVOICE_EVENT_TYPE
        : SCHEDULED_INVOICE_EVENT_TYPE;

    const lease = await acquireLeaseWithBoundedWait({
      input: {
        idempotencyKey: invoiceKey,
        crmDealId: input.crmDealId,
        dealId: deal.id,
        milestoneId: targetMilestone.id,
        milestoneType: input.milestoneType,
        eventType,
        taxMode: taxModeValue,
        zohoSalesOrderId: salesOrder.zohoSalesOrderId,
        zohoContactId: deal.customer.zohoContactId,
        organizationId,
        referenceNumber,
        scheduledFor: dueDateObj,
        expectedAmount: targetSummary.amount,
        correlationId,
        workerId: leaseOwnerId,
        leaseDurationMs,
        maxAttempts: DEFAULT_OUTBOX_MAX_ATTEMPTS,
        now: currentNow,
      },
    });

    const previousPayload = parseMilestoneInvoiceOutboxPayload(lease.previousOutbox?.payload);
    const currentPayload =
      parseMilestoneInvoiceOutboxPayload(lease.outbox.payload) ?? {
        outcome: 'IN_PROGRESS',
        taxMode: taxModeValue,
        crmDealId: input.crmDealId,
        dealId: deal.id,
        milestoneId: targetMilestone.id,
        milestoneType: input.milestoneType,
        zohoSalesOrderId: salesOrder.zohoSalesOrderId,
        zohoContactId: deal.customer.zohoContactId,
        organizationId,
        idempotencyKey: invoiceKey,
        referenceNumber,
        initialCorrelationId: correlationId,
        lastCorrelationId: correlationId,
        scheduledFor: dueDateObj ? dueDateObj.toISOString() : null,
        expectedAmount: targetSummary.amount,
      };

    let finalizedOutbox = false;
    const completeOutbox = async (
      status: OutboxEventStatus,
      payload: MilestoneInvoiceOutboxPayload,
      extra?: { lastError?: string | null; processedAt?: Date | null; attempts?: number }
    ) => {
      await repository.updateOutboxState({
        idempotencyKey: invoiceKey,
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

    try {
      // 1. Existing Invoice mapping check
      if (lease.existingInvoice?.zohoInvoiceId) {
        const remote = await books
          .getInvoiceById(lease.existingInvoice.zohoInvoiceId, { correlationId })
          .catch(() => null);
        if (remote?.data) {
          await repository.updateMilestoneStatus(targetMilestone.id, {
            triggerStatus: MilestoneTriggerStatus.TRIGGERED,
            triggeredAt: targetMilestone.triggeredAt ?? now(),
            invoiceStatus: MilestoneInvoiceStatus.INVOICED,
            lastError: null,
          });
          await completeOutbox(
            OutboxEventStatus.COMPLETED,
            {
              ...currentPayload,
              outcome: 'COMPLETED',
              zohoInvoiceId: remote.data.invoiceId,
              zohoInvoiceNumber: remote.data.invoiceNumber,
            },
            { processedAt: lease.outbox.processedAt ?? now(), lastError: null }
          );

          return {
            outcome: 'EXISTING_MAPPING',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode: taxModeValue,
            milestoneType: input.milestoneType,
            idempotencyKey: invoiceKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            dealId: deal.id,
            milestoneId: targetMilestone.id,
            invoiceId: lease.existingInvoice.id,
            zohoInvoiceId: remote.data.invoiceId,
            zohoInvoiceNumber: remote.data.invoiceNumber,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: deal.customer.zohoContactId,
            subtotalAmount: targetSummary.subtotalAmount,
            actualTaxAmount: targetSummary.actualTaxAmount,
            simulatedVatAmount: targetSummary.simulatedVatAmount,
            totalAmount: targetSummary.amount,
            dueDate: targetSummary.dueDate,
            scheduledMilestones: summaries,
          };
        }
      }

      // 2. Prior outcome UNKNOWN -> reconcile ONLY, never re-POST
      if (previousPayload?.outcome === 'UNKNOWN') {
        const reconciled = await reconcileInvoiceAfterUncertainty({
          referenceNumber,
          zohoContactId: deal.customer.zohoContactId,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          correlationId,
        });
        const totalAttempts =
          (previousPayload.reconciliationAttempts ?? 0) + reconciled.attemptsUsed;

        if (reconciled.matches.length === 1) {
          const match = reconciled.matches[0];
          const confirmed = await books
            .getInvoiceById(match.invoiceId, { correlationId })
            .catch(() => null);
          const verifiedInv = confirmed?.data ?? match;

          const savedInv = await repository.upsertInvoice({
            idempotencyKey: invoiceKey,
            salesOrderId: salesOrder.id,
            milestoneId: targetMilestone.id,
            zohoInvoiceId: verifiedInv.invoiceId,
            zohoInvoiceNumber: verifiedInv.invoiceNumber,
            subtotalAmount: targetMilestone.subtotalAmount,
            taxAmount: targetMilestone.taxAmount,
            simulatedVatAmount: targetMilestone.simulatedVatAmount,
            amount: targetMilestone.amount,
            balanceDue: targetMilestone.amount,
            taxMode: deal.taxMode,
            currency: deal.currency,
            issuedAt: now(),
            dueDate: dueDateObj ?? now(),
            status: mapBooksInvoiceStatus(verifiedInv.status),
            lastError: null,
          });

          await repository.updateMilestoneStatus(targetMilestone.id, {
            triggerStatus: MilestoneTriggerStatus.TRIGGERED,
            triggeredAt: now(),
            invoiceStatus: MilestoneInvoiceStatus.INVOICED,
            lastError: null,
          });

          await completeOutbox(
            OutboxEventStatus.COMPLETED,
            {
              ...previousPayload,
              outcome: 'COMPLETED',
              lastCorrelationId: correlationId,
              zohoInvoiceId: verifiedInv.invoiceId,
              zohoInvoiceNumber: verifiedInv.invoiceNumber,
              reconciliationAttempts: totalAttempts,
              lastCheckedAt: now().toISOString(),
            },
            { processedAt: now(), lastError: null, attempts: (lease.outbox.attempts ?? 0) + 1 }
          );

          return {
            outcome: 'RECONCILED_AFTER_TIMEOUT',
            creationOutcome: 'RECONCILED',
            taxMode: taxModeValue,
            milestoneType: input.milestoneType,
            idempotencyKey: invoiceKey,
            reconciliationAttempts: totalAttempts,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            dealId: deal.id,
            milestoneId: targetMilestone.id,
            invoiceId: savedInv.id,
            zohoInvoiceId: verifiedInv.invoiceId,
            zohoInvoiceNumber: verifiedInv.invoiceNumber,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: deal.customer.zohoContactId,
            subtotalAmount: targetSummary.subtotalAmount,
            actualTaxAmount: targetSummary.actualTaxAmount,
            simulatedVatAmount: targetSummary.simulatedVatAmount,
            totalAmount: targetSummary.amount,
            dueDate: targetSummary.dueDate,
            scheduledMilestones: summaries,
          };
        }

        const uncertainReason =
          reconciled.matches.length > 1
            ? `Multiple Zoho Books invoices found referencing ${referenceNumber}`
            : [
                `Invoice creation outcome in Zoho Books is UNKNOWN and requires reconciliation before any retry`,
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
          taxMode: taxModeValue,
          milestoneType: input.milestoneType,
          idempotencyKey: invoiceKey,
          reconciliationAttempts: totalAttempts,
          dryRun: false,
          correlationId,
          crmDealId: input.crmDealId,
          dealId: deal.id,
          milestoneId: targetMilestone.id,
          invoiceId: lease.existingInvoice?.id ?? null,
          zohoInvoiceId: null,
          zohoInvoiceNumber: null,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          zohoContactId: deal.customer.zohoContactId,
          subtotalAmount: targetSummary.subtotalAmount,
          actualTaxAmount: targetSummary.actualTaxAmount,
          simulatedVatAmount: targetSummary.simulatedVatAmount,
          totalAmount: targetSummary.amount,
          dueDate: targetSummary.dueDate,
          scheduledMilestones: summaries,
          failureReason: uncertainReason,
        };
      }

      // 3. Read live Sales Order from Books & mark open if currently draft
      const booksSoRes = await books.getSalesOrderById(salesOrder.zohoSalesOrderId, {
        correlationId,
      });
      if (!booksSoRes.data) {
        const msg = `Zoho Books Sales Order ${salesOrder.zohoSalesOrderId} was not found`;
        await completeOutbox(
          OutboxEventStatus.FAILED,
          { ...currentPayload, outcome: 'BLOCKED', lastCorrelationId: correlationId },
          { lastError: msg }
        );
        return {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: taxModeValue,
          milestoneType: input.milestoneType,
          idempotencyKey: invoiceKey,
          dryRun: false,
          correlationId,
          crmDealId: input.crmDealId,
          dealId: deal.id,
          milestoneId: targetMilestone.id,
          invoiceId: null,
          zohoInvoiceId: null,
          zohoInvoiceNumber: null,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          zohoContactId: deal.customer.zohoContactId,
          subtotalAmount: targetSummary.subtotalAmount,
          actualTaxAmount: targetSummary.actualTaxAmount,
          simulatedVatAmount: targetSummary.simulatedVatAmount,
          totalAmount: targetSummary.amount,
          dueDate: targetSummary.dueDate,
          scheduledMilestones: summaries,
          blockerReason: msg,
        };
      }

      let payload: CreateBooksInvoicePayload;
      try {
        payload = await buildBooksInvoicePayload({
          deal,
          salesOrder,
          booksSalesOrder: booksSoRes.data,
          milestoneSummary: targetSummary,
          issueDate: currentNow,
          correlationId,
        });
      } catch (err) {
        if (err instanceof AppError && err.code === 'NATIVE_VAT_UNCONFIRMED') {
          await completeOutbox(
            OutboxEventStatus.FAILED,
            { ...currentPayload, outcome: 'BLOCKED', lastCorrelationId: correlationId },
            { lastError: err.message }
          );
          return {
            outcome: 'BLOCKED_TAX_CONFIG',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode: taxModeValue,
            milestoneType: input.milestoneType,
            idempotencyKey: invoiceKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            dealId: deal.id,
            milestoneId: targetMilestone.id,
            invoiceId: null,
            zohoInvoiceId: null,
            zohoInvoiceNumber: null,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: deal.customer.zohoContactId,
            subtotalAmount: targetSummary.subtotalAmount,
            actualTaxAmount: targetSummary.actualTaxAmount,
            simulatedVatAmount: targetSummary.simulatedVatAmount,
            totalAmount: targetSummary.amount,
            dueDate: targetSummary.dueDate,
            scheduledMilestones: summaries,
            blockerReason: err.message,
          };
        }
        throw err;
      }

      if ((booksSoRes.data.status ?? '').toLowerCase() === 'draft') {
        await books.markSalesOrderOpen(salesOrder.zohoSalesOrderId, {
          correlationId,
          idempotencyKey: `salesorder-open:${salesOrder.zohoSalesOrderId}`,
        });
        await repository.updateLocalSalesOrderStatus(salesOrder.id, SalesOrderStatus.OPEN);
      }

      // 4. Write-ahead intent BEFORE POST /books/v3/invoices
      const draftInv = await repository.upsertInvoice({
        idempotencyKey: invoiceKey,
        salesOrderId: salesOrder.id,
        milestoneId: targetMilestone.id,
        subtotalAmount: targetMilestone.subtotalAmount,
        taxAmount: targetMilestone.taxAmount,
        simulatedVatAmount: targetMilestone.simulatedVatAmount,
        amount: targetMilestone.amount,
        balanceDue: targetMilestone.amount,
        taxMode: deal.taxMode,
        currency: deal.currency,
        dueDate: dueDateObj ?? currentNow,
        status: InvoiceStatus.DRAFT,
        lastError: null,
      });

      await repository.updateMilestoneStatus(targetMilestone.id, {
        invoiceStatus: MilestoneInvoiceStatus.INVOICING,
        lastError: null,
      });

      const writeAheadPayload: MilestoneInvoiceOutboxPayload = {
        ...currentPayload,
        outcome: 'UNKNOWN',
        postAttemptStartedAt: now().toISOString(),
      };

      const armedOutbox = await repository.updateOutboxState({
        idempotencyKey: invoiceKey,
        workerId: leaseOwnerId,
        status: OutboxEventStatus.PROCESSING,
        attempts: (lease.outbox.attempts ?? 0) + 1,
        releaseLock: false,
        payload: writeAheadPayload,
      });

      try {
        const created = await books.createInvoice(payload, {
          correlationId,
          idempotencyKey: invoiceKey,
        });

        let verifiedInv: BooksInvoiceRecord | null = null;
        try {
          const readBack = await books.getInvoiceById(created.data.invoiceId, { correlationId });
          verifiedInv = readBack.data;
        } catch {
          verifiedInv = null;
        }

        if (!verifiedInv?.invoiceId) {
          throw new ZohoApiRequestError(
            `Created Books invoice ${created.data.invoiceId} could not be confirmed by read-back`,
            502,
            'ZOHO_BOOKS_INVOICE_UNCONFIRMED',
            {
              httpStatus: null,
              endpoint: `/books/v3/invoices/${created.data.invoiceId}`,
              durationMs: 0,
              retryCount: 0,
              isUncertainOutcome: true,
            }
          );
        }

        const savedInv = await repository.upsertInvoice({
          idempotencyKey: invoiceKey,
          salesOrderId: salesOrder.id,
          milestoneId: targetMilestone.id,
          zohoInvoiceId: verifiedInv.invoiceId,
          zohoInvoiceNumber: verifiedInv.invoiceNumber,
          subtotalAmount: targetMilestone.subtotalAmount,
          taxAmount: targetMilestone.taxAmount,
          simulatedVatAmount: targetMilestone.simulatedVatAmount,
          amount: targetMilestone.amount,
          balanceDue: targetMilestone.amount,
          taxMode: deal.taxMode,
          currency: deal.currency,
          issuedAt: now(),
          dueDate: dueDateObj ?? now(),
          status: mapBooksInvoiceStatus(verifiedInv.status),
          lastError: null,
        });

        await repository.updateMilestoneStatus(targetMilestone.id, {
          triggerStatus: MilestoneTriggerStatus.TRIGGERED,
          triggeredAt: now(),
          invoiceStatus: MilestoneInvoiceStatus.INVOICED,
          lastError: null,
        });

        await completeOutbox(
          OutboxEventStatus.COMPLETED,
          {
            ...writeAheadPayload,
            outcome: 'COMPLETED',
            zohoInvoiceId: verifiedInv.invoiceId,
            zohoInvoiceNumber: verifiedInv.invoiceNumber,
          },
          { processedAt: now(), lastError: null }
        );

        return {
          outcome: 'CREATED',
          creationOutcome: 'CREATED',
          taxMode: taxModeValue,
          milestoneType: input.milestoneType,
          idempotencyKey: invoiceKey,
          dryRun: false,
          correlationId,
          crmDealId: input.crmDealId,
          dealId: deal.id,
          milestoneId: targetMilestone.id,
          invoiceId: savedInv.id,
          zohoInvoiceId: verifiedInv.invoiceId,
          zohoInvoiceNumber: verifiedInv.invoiceNumber,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          zohoContactId: deal.customer.zohoContactId,
          subtotalAmount: targetSummary.subtotalAmount,
          actualTaxAmount: targetSummary.actualTaxAmount,
          simulatedVatAmount: targetSummary.simulatedVatAmount,
          totalAmount: targetSummary.amount,
          dueDate: targetSummary.dueDate,
          scheduledMilestones: summaries,
        };
      } catch (postError) {
        const safeFailure =
          redactErrorMessage(
            postError instanceof Error ? postError : 'Books invoice creation failed'
          ) ?? 'Books invoice creation failed';

        if (isDefinitiveClientRejection(postError)) {
          await repository.upsertInvoice({
            idempotencyKey: invoiceKey,
            salesOrderId: salesOrder.id,
            milestoneId: targetMilestone.id,
            zohoInvoiceId: null,
            zohoInvoiceNumber: null,
            subtotalAmount: targetMilestone.subtotalAmount,
            taxAmount: targetMilestone.taxAmount,
            simulatedVatAmount: targetMilestone.simulatedVatAmount,
            amount: targetMilestone.amount,
            balanceDue: targetMilestone.amount,
            taxMode: deal.taxMode,
            currency: deal.currency,
            dueDate: dueDateObj ?? currentNow,
            status: InvoiceStatus.FAILED,
            lastError: safeFailure,
          });
          await repository.updateMilestoneStatus(targetMilestone.id, {
            invoiceStatus: MilestoneInvoiceStatus.FAILED,
            lastError: safeFailure,
          });
          await completeOutbox(
            OutboxEventStatus.FAILED,
            { ...writeAheadPayload, outcome: 'FAILED' },
            { lastError: safeFailure }
          );

          return {
            outcome: 'SYNC_FAILED',
            creationOutcome: 'FAILED',
            taxMode: taxModeValue,
            milestoneType: input.milestoneType,
            idempotencyKey: invoiceKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            dealId: deal.id,
            milestoneId: targetMilestone.id,
            invoiceId: draftInv.id,
            zohoInvoiceId: null,
            zohoInvoiceNumber: null,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: deal.customer.zohoContactId,
            subtotalAmount: targetSummary.subtotalAmount,
            actualTaxAmount: targetSummary.actualTaxAmount,
            simulatedVatAmount: targetSummary.simulatedVatAmount,
            totalAmount: targetSummary.amount,
            dueDate: targetSummary.dueDate,
            scheduledMilestones: summaries,
            failureReason: safeFailure,
          };
        }

        const reconciled = await reconcileInvoiceAfterUncertainty({
          referenceNumber,
          zohoContactId: deal.customer.zohoContactId,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          correlationId,
        });

        if (reconciled.matches.length === 1) {
          const match = reconciled.matches[0];
          const confirmed = await books
            .getInvoiceById(match.invoiceId, { correlationId })
            .catch(() => null);
          const verifiedInv = confirmed?.data ?? match;

          const savedInv = await repository.upsertInvoice({
            idempotencyKey: invoiceKey,
            salesOrderId: salesOrder.id,
            milestoneId: targetMilestone.id,
            zohoInvoiceId: verifiedInv.invoiceId,
            zohoInvoiceNumber: verifiedInv.invoiceNumber,
            subtotalAmount: targetMilestone.subtotalAmount,
            taxAmount: targetMilestone.taxAmount,
            simulatedVatAmount: targetMilestone.simulatedVatAmount,
            amount: targetMilestone.amount,
            balanceDue: targetMilestone.amount,
            taxMode: deal.taxMode,
            currency: deal.currency,
            issuedAt: now(),
            dueDate: dueDateObj ?? now(),
            status: mapBooksInvoiceStatus(verifiedInv.status),
            lastError: null,
          });

          await repository.updateMilestoneStatus(targetMilestone.id, {
            triggerStatus: MilestoneTriggerStatus.TRIGGERED,
            triggeredAt: now(),
            invoiceStatus: MilestoneInvoiceStatus.INVOICED,
            lastError: null,
          });

          await completeOutbox(
            OutboxEventStatus.COMPLETED,
            {
              ...writeAheadPayload,
              outcome: 'COMPLETED',
              zohoInvoiceId: verifiedInv.invoiceId,
              zohoInvoiceNumber: verifiedInv.invoiceNumber,
              reconciliationAttempts: reconciled.attemptsUsed,
              lastCheckedAt: now().toISOString(),
            },
            { processedAt: now(), lastError: null, attempts: armedOutbox.attempts }
          );

          return {
            outcome: 'RECONCILED_AFTER_TIMEOUT',
            creationOutcome: 'RECONCILED',
            taxMode: taxModeValue,
            milestoneType: input.milestoneType,
            idempotencyKey: invoiceKey,
            reconciliationAttempts: reconciled.attemptsUsed,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            dealId: deal.id,
            milestoneId: targetMilestone.id,
            invoiceId: savedInv.id,
            zohoInvoiceId: verifiedInv.invoiceId,
            zohoInvoiceNumber: verifiedInv.invoiceNumber,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: deal.customer.zohoContactId,
            subtotalAmount: targetSummary.subtotalAmount,
            actualTaxAmount: targetSummary.actualTaxAmount,
            simulatedVatAmount: targetSummary.simulatedVatAmount,
            totalAmount: targetSummary.amount,
            dueDate: targetSummary.dueDate,
            scheduledMilestones: summaries,
          };
        }

        const uncertainReason = [
          `Invoice creation outcome in Zoho Books is UNKNOWN and requires reconciliation before any retry`,
          `createError=${safeFailure}`,
          reconciled.lastSearchError ? `reconcileError=${reconciled.lastSearchError}` : null,
        ]
          .filter(Boolean)
          .join('; ');

        await repository.updateMilestoneStatus(targetMilestone.id, {
          invoiceStatus: MilestoneInvoiceStatus.FAILED,
          lastError: uncertainReason,
        });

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
          taxMode: taxModeValue,
          milestoneType: input.milestoneType,
          idempotencyKey: invoiceKey,
          reconciliationAttempts: reconciled.attemptsUsed,
          dryRun: false,
          correlationId,
          crmDealId: input.crmDealId,
          dealId: deal.id,
          milestoneId: targetMilestone.id,
          invoiceId: draftInv.id,
          zohoInvoiceId: null,
          zohoInvoiceNumber: null,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          zohoContactId: deal.customer.zohoContactId,
          subtotalAmount: targetSummary.subtotalAmount,
          actualTaxAmount: targetSummary.actualTaxAmount,
          simulatedVatAmount: targetSummary.simulatedVatAmount,
          totalAmount: targetSummary.amount,
          dueDate: targetSummary.dueDate,
          scheduledMilestones: summaries,
          failureReason: uncertainReason,
        };
      }
    } finally {
      if (!finalizedOutbox) {
        const latest = await repository.findOutboxByIdempotencyKey(invoiceKey);
        const latestPayload = parseMilestoneInvoiceOutboxPayload(latest?.payload) ?? currentPayload;
        const preserveUnknown = latestPayload.outcome === 'UNKNOWN';
        await repository
          .updateOutboxState({
            idempotencyKey: invoiceKey,
            workerId: leaseOwnerId,
            status: preserveUnknown ? OutboxEventStatus.PENDING : OutboxEventStatus.FAILED,
            payload: preserveUnknown ? latestPayload : { ...latestPayload, outcome: 'FAILED' },
            releaseLock: true,
            lastError:
              latest?.lastError ??
              (preserveUnknown
                ? 'Milestone invoice sync interrupted in UNKNOWN state'
                : 'Milestone invoice sync aborted'),
          })
          .catch(() => {});
      }
    }
    });
  }

  async function processDueScheduledInvoices(options: {
    limit?: number;
    dryRun?: boolean;
    correlationId?: string;
    crmDealId?: string;
  } = {}): Promise<{
    evaluatedAt: string;
    dueCount: number;
    results: MilestoneInvoiceSyncResult[];
  }> {
    const currentNow = now();
    const limit = options.limit ?? 20;
    const fetchLimit = Math.max(limit * 10, 200);
    const dueJobs = await repository.findDueScheduledOutboxJobs(currentNow, fetchLimit);
    const matchingPayloads: MilestoneInvoiceOutboxPayload[] = [];

    for (const job of dueJobs) {
      const payload = parseMilestoneInvoiceOutboxPayload(job.payload);
      if (!payload) continue;
      if (options.crmDealId) {
        if (payload.crmDealId !== options.crmDealId) continue;
      } else if (payload.manualExecutionOnly === true) {
        // Past-due setup jobs tagged manualExecutionOnly are never auto-issued by unscoped worker sweeps.
        continue;
      }
      matchingPayloads.push(payload);
      if (matchingPayloads.length >= limit) break;
    }

    const results: MilestoneInvoiceSyncResult[] = [];
    for (const payload of matchingPayloads) {
      const res = await issueMilestoneInvoice({
        crmDealId: payload.crmDealId,
        milestoneType: payload.milestoneType,
        dryRun: options.dryRun,
        correlationId: options.correlationId,
      });
      results.push(res);
    }

    return {
      evaluatedAt: currentNow.toISOString(),
      dueCount: matchingPayloads.length,
      results,
    };
  }

  return {
    scheduleMilestonesOnly,
    issueMilestoneInvoice,
    processDueScheduledInvoices,
  };
}

export const milestoneInvoiceService = createMilestoneInvoiceService();