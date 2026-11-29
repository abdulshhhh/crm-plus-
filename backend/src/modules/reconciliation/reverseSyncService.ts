import crypto from 'node:crypto';
import { OAuthProvider, EventSource, IntegrationEventStatus, InvoiceStatus, MilestoneInvoiceStatus, MilestoneTriggerStatus, MilestoneType, OutboxEventStatus, PaymentStatus, Prisma, type Invoice, type Milestone, type OutboxEvent, type Payment, type PaymentAllocation, type IntegrationEvent } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage, redactSensitiveData } from '../../lib/redaction';
import { runWithZohoLogContext } from '../../lib/zohoHttpClient';
import { createZohoQuotaGuard, zohoQuotaGuard, type ZohoQuotaGuard } from '../../lib/zohoQuotaGuard';
import { AppError } from '../../middleware/errorHandler';
import {
  createBooksClient,
  type BooksCustomerPaymentRecord,
  type BooksInvoiceRecord,
} from '../books/booksClient';
import { createCrmClient } from '../crm/crmClient';
import { roundCurrency, toDecimal } from '../finance/financialCalculator';
import {
  buildCrmDealIntegrationUpdatePayload,
  computeDealFinancialMetrics,
  type DealFinancialGraph,
  type DealFinancialMetricsSummary,
} from '../payments/paymentSyncService';
import { dealLifecycleService } from './dealLifecycleService';

const DEFAULT_LOCK_LEASE_MS = 60_000;
const DEFAULT_LOCK_WAIT_ATTEMPTS = 30;
const DEFAULT_LOCK_WAIT_DELAY_MS = 100;
const DEFAULT_WEBHOOK_MAX_ATTEMPTS = 5;

export type BooksWebhookEntityType = 'invoice' | 'payment' | 'unknown';

export type BooksWebhookOutcome =
  | 'PROCESSED'
  | 'DUPLICATE_EVENT'
  | 'STALE_EVENT'
  | 'IGNORED_UNSUPPORTED_EVENT'
  | 'IGNORED_UNTRACKED_ENTITY'
  | 'FAILED_RETRYABLE';

export interface VerifyWebhookSignatureInput {
  query: Record<string, unknown>;
  rawBody: string;
  parsedBody?: unknown;
  contentType?: string;
  signatureHeader?: string;
  secret?: string;
}

export interface ParsedBooksWebhookEvent {
  entityType: BooksWebhookEntityType;
  normalizedEventType: string;
  entityId: string | null;
  relatedInvoiceIds: string[];
  salesOrderId: string | null;
  customerId: string | null;
  referenceNumber: string | null;
  remoteStatus: string | null;
  remoteTimestamp: Date | null;
  externalEventId: string | null;
  idempotencyKey: string;
  payloadSnapshot: Record<string, unknown>;
}

export interface HandleBooksWebhookInput {
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, unknown>;
  body: unknown;
  rawBody: string;
  contentType?: string;
  correlationId?: string;
  verifySignature?: boolean;
  webhookSecret?: string;
  idempotencyKeyOverride?: string;
  externalEventIdOverride?: string | null;
}

export interface DealStateChangeSummary {
  type:
    | 'INVOICE_UPSERTED'
    | 'INVOICE_UPDATED'
    | 'INVOICE_VOIDED'
    | 'INVOICE_DELETED'
    | 'PAYMENT_UPSERTED'
    | 'PAYMENT_VOIDED'
    | 'PAYMENT_UNAPPLIED'
    | 'ALLOCATION_UPSERTED'
    | 'ALLOCATION_REMOVED'
    | 'MILESTONE_UPDATED';
  entityId: string;
  details: string;
}

export interface DealReconciliationResult {
  crmDealId: string;
  dealId: string;
  zohoSalesOrderId: string;
  zohoContactId: string | null;
  dryRun: boolean;
  correlationId: string;
  localStateChanged: boolean;
  crmDriftDetected: boolean;
  crmSynced: boolean;
  changes: DealStateChangeSummary[];
  metrics: DealFinancialMetricsSummary;
  crmUpdatePayload?: Record<string, unknown>;
}

export interface WebhookHandlingResult {
  outcome: BooksWebhookOutcome;
  integrationEventId: string;
  eventType: string;
  entityType: BooksWebhookEntityType;
  entityId: string | null;
  idempotencyKey: string;
  correlationId: string;
  crmDealId: string | null;
  affectedDealIds?: string[];
  crmSynced: boolean;
  changes: DealStateChangeSummary[];
  metrics: DealFinancialMetricsSummary | null;
  reason?: string;
}

export interface ScheduledReconciliationResult {
  evaluatedAt: string;
  dryRun: boolean;
  correlationId: string;
  skippedDueToQuotaPause?: boolean;
  retriedWebhookEvents: number;
  dealsScanned: number;
  dealsChanged: number;
  crmUpdatesPerformed: number;
  dealResults: DealReconciliationResult[];
  errors: Array<{ target: string; message: string }>;
}

export interface UpsertInvoiceMutation {
  id?: string;
  zohoInvoiceId: string;
  zohoInvoiceNumber: string | null;
  salesOrderId: string;
  milestoneId: string | null;
  subtotalAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  simulatedVatAmount: Prisma.Decimal;
  amount: Prisma.Decimal;
  balanceDue: Prisma.Decimal;
  taxMode: DealFinancialGraph['deal']['taxMode'];
  currency: string;
  issuedAt: Date | null;
  dueDate: Date | null;
  status: InvoiceStatus;
  voidedAt: Date | null;
  voidReason: string | null;
  deletedAt: Date | null;
  deletedReason: string | null;
  idempotencyKey: string;
  lastError: string | null;
}

export interface UpsertPaymentMutation {
  zohoPaymentId: string;
  zohoPaymentNumber: string | null;
  customerId: string;
  amount: Prisma.Decimal;
  unallocatedAmount: Prisma.Decimal;
  currency: string;
  paymentDate: Date;
  paymentMode: string;
  referenceNumber: string | null;
  status: PaymentStatus;
  voidedAt: Date | null;
  idempotencyKey: string;
  lastError: string | null;
}

export interface UpsertAllocationMutation {
  zohoPaymentId: string;
  zohoInvoiceId: string;
  allocatedAmount: Prisma.Decimal;
  currency: string;
  allocatedAt: Date;
  idempotencyKey: string;
}

export interface RemoveAllocationMutation {
  paymentId: string;
  invoiceId: string;
}

export interface UpdateMilestoneMutation {
  milestoneId: string;
  triggerStatus?: MilestoneTriggerStatus;
  triggeredAt?: Date | null;
  invoiceStatus: MilestoneInvoiceStatus;
}

export interface ReconcilePersistenceBatch {
  invoices: UpsertInvoiceMutation[];
  payments: UpsertPaymentMutation[];
  allocations: UpsertAllocationMutation[];
  removedAllocations: RemoveAllocationMutation[];
  milestones: UpdateMilestoneMutation[];
}

export interface ReverseSyncRepository {
  findIntegrationEvent(
    idempotencyKey: string,
    externalEventId: string | null
  ): Promise<IntegrationEvent | null>;
  findLatestProcessedEntityTimestamp(
    entityType: BooksWebhookEntityType,
    entityId: string
  ): Promise<Date | null>;
  findRetryableFailedEvents(now: Date, limit: number): Promise<IntegrationEvent[]>;
  upsertIntegrationEvent(input: {
    idempotencyKey: string;
    externalEventId: string | null;
    eventType: string;
    correlationId: string;
    payload: Prisma.InputJsonValue;
    status: IntegrationEventStatus;
    attempts?: number;
    processedAt?: Date | null;
    lastError?: string | null;
  }): Promise<IntegrationEvent>;
  acquireDealSyncLease(input: {
    lockKey: string;
    crmDealId: string;
    correlationId: string;
    workerId: string;
    leaseDurationMs: number;
    now: Date;
  }): Promise<{ acquired: boolean; holderWorkerId: string | null }>;
  releaseDealSyncLease(lockKey: string, workerId: string): Promise<void>;
  findTrackedDeals(crmDealId?: string): Promise<DealFinancialGraph[]>;
  findDealByBooksIdentifiers(params: {
    zohoInvoiceId?: string | null;
    zohoPaymentId?: string | null;
    salesOrderId?: string | null;
    referenceNumber?: string | null;
    customerId?: string | null;
  }): Promise<DealFinancialGraph | null>;
  findDealsByBooksIdentifiers?(params: {
    zohoInvoiceIds?: string[];
    zohoPaymentId?: string | null;
    salesOrderId?: string | null;
    referenceNumber?: string | null;
    customerId?: string | null;
  }): Promise<DealFinancialGraph[]>;
  applyReconciledBatch(batch: ReconcilePersistenceBatch): Promise<void>;
}

const ZERO = new Prisma.Decimal('0.00');

function firstHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lowerTarget = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== lowerTarget) continue;
    if (Array.isArray(v)) return v[0];
    return v;
  }
  return undefined;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asOptionalString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const str = String(value).trim();
  return str === '' ? null : str;
}

function parseOptionalDate(value: unknown): Date | null {
  const str = asOptionalString(value);
  if (!str) return null;
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function safeDecimal(value: number | string | null | undefined, fallback = ZERO): Prisma.Decimal {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    return roundCurrency(toDecimal(String(value)));
  } catch {
    return fallback;
  }
}

export function mapBooksInvoiceStatusToLocal(
  status: string | null | undefined,
  balanceDue?: Prisma.Decimal,
  totalAmount?: Prisma.Decimal
): InvoiceStatus {
  const normalized = (status ?? '').trim().toLowerCase();
  if (normalized === 'void') return InvoiceStatus.VOID;
  if (normalized === 'deleted') return InvoiceStatus.DELETED;
  if (normalized === 'draft') return InvoiceStatus.DRAFT;
  if (normalized === 'paid') return InvoiceStatus.PAID;
  if (normalized === 'partially_paid') return InvoiceStatus.PARTIALLY_PAID;
  if (normalized === 'overdue') return InvoiceStatus.OVERDUE;
  if (normalized === 'sent') return InvoiceStatus.SENT;

  if (balanceDue && totalAmount && totalAmount.gt(ZERO)) {
    if (balanceDue.lte(ZERO)) return InvoiceStatus.PAID;
    if (balanceDue.lt(totalAmount)) return InvoiceStatus.PARTIALLY_PAID;
  }
  return InvoiceStatus.UNPAID;
}

function deriveMilestoneStatusFromInvoices(invoices: Invoice[]): MilestoneInvoiceStatus {
  if (invoices.length === 0) {
    return MilestoneInvoiceStatus.NOT_INVOICED;
  }
  const active = invoices.filter(
    (inv) => inv.status !== InvoiceStatus.VOID && inv.status !== InvoiceStatus.DELETED
  );
  if (active.length === 0) {
    return MilestoneInvoiceStatus.VOID;
  }
  const primary = active[active.length - 1];
  if (primary.status === InvoiceStatus.PAID) return MilestoneInvoiceStatus.PAID;
  if (primary.status === InvoiceStatus.PARTIALLY_PAID) return MilestoneInvoiceStatus.PARTIALLY_PAID;
  if (primary.status === InvoiceStatus.FAILED) return MilestoneInvoiceStatus.FAILED;
  return MilestoneInvoiceStatus.INVOICED;
}

function inferMilestoneTypeFromReference(
  referenceNumber: string | null | undefined
): MilestoneType | null {
  if (!referenceNumber) return null;
  const upper = referenceNumber.toUpperCase();
  if (/-SIGNING(?:-REISSUE(?:-\d+)?)?$/.test(upper)) return MilestoneType.SIGNING;
  if (/-GO_LIVE(?:-REISSUE(?:-\d+)?)?$/.test(upper)) return MilestoneType.GO_LIVE;
  if (/-FINAL(?:-REISSUE(?:-\d+)?)?$/.test(upper)) return MilestoneType.FINAL;
  return null;
}

function toCrmNumericField(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Number(roundCurrency(toDecimal(String(n))).toFixed(2)) : null;
}

function isCrmMetricsDrifted(
  crmRecord: Record<string, unknown>,
  metrics: DealFinancialMetricsSummary
): boolean {
  const numericComparisons: Array<[unknown, string]> = [
    [crmRecord.Sales_Order_Total, metrics.salesOrderTotal],
    [crmRecord.total_invoiced, metrics.totalInvoiced],
    [crmRecord.Total_Collected, metrics.totalCollected],
    [crmRecord.Unpaid_Invoiced_Amount, metrics.unpaidInvoicedAmount],
    [crmRecord.Uninvoiced_Amount, metrics.uninvoicedAmount],
    [crmRecord.Overdue_Amount, metrics.overdueAmount],
    [crmRecord.Invoiced_Percentage, metrics.invoicedPercentage],
    [crmRecord.Collected_Percentage, metrics.collectedPercentage],
  ];

  for (const [remoteRaw, expectedStr] of numericComparisons) {
    const remoteNum = toCrmNumericField(remoteRaw);
    const expectedNum = Number(expectedStr);
    if (remoteNum === null || remoteNum !== expectedNum) {
      return true;
    }
  }

  const remoteStatus = asOptionalString(crmRecord.Integration_Status);
  if (remoteStatus !== metrics.integrationStatus) return true;

  const remoteSoId = asOptionalString(crmRecord.Zoho_sales_order_id);
  if (remoteSoId !== metrics.zohoSalesOrderId) return true;

  const remoteNextDue = asOptionalString(crmRecord.next_due_date);
  if (remoteNextDue !== metrics.nextDueDate) return true;

  return false;
}

/**
 * Verifies Zoho Books `X-Zoho-Webhook-Signature` using Zoho's documented HMAC-SHA256 Base64 scheme:
 * sorted query parameters (and sorted form params if form-urlencoded) concatenated without separators + raw JSON body.
 */
export function computeZohoBooksWebhookSignature(params: {
  query: Record<string, unknown>;
  rawBody: string;
  parsedBody?: unknown;
  contentType?: string;
  secret: string;
}): string {
  const kvPairs: Array<[string, string]> = [];

  for (const [key, rawVal] of Object.entries(params.query)) {
    if (rawVal === undefined || rawVal === null) continue;
    if (Array.isArray(rawVal)) {
      kvPairs.push([key, rawVal.map((item) => String(item)).join(',')]);
    } else {
      kvPairs.push([key, String(rawVal)]);
    }
  }

  const isFormUrlEncoded =
    typeof params.contentType === 'string' &&
    params.contentType.toLowerCase().includes('application/x-www-form-urlencoded');

  if (isFormUrlEncoded) {
    const formObj = asObject(params.parsedBody);
    if (formObj) {
      for (const [key, val] of Object.entries(formObj)) {
        if (val !== undefined && val !== null) {
          kvPairs.push([key, typeof val === 'string' ? val : JSON.stringify(val)]);
        }
      }
    }
  }

  kvPairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  let canonicalPayload = kvPairs.map(([k, v]) => `${k}${v}`).join('');
  if (!isFormUrlEncoded) {
    canonicalPayload += params.rawBody;
  }

  return crypto
    .createHmac('sha256', params.secret)
    .update(canonicalPayload, 'utf8')
    .digest('base64');
}

export function verifyZohoBooksWebhookSignature(input: VerifyWebhookSignatureInput): void {
  const secret = input.secret ?? env.ZOHO_BOOKS_WEBHOOK_SECRET;
  if (!secret) {
    throw new AppError(
      'Zoho Books webhook secret (ZOHO_BOOKS_WEBHOOK_SECRET) is not configured',
      503,
      'WEBHOOK_SECRET_NOT_CONFIGURED'
    );
  }

  const provided = input.signatureHeader?.trim();
  if (!provided) {
    throw new AppError(
      'Missing X-Zoho-Webhook-Signature header',
      401,
      'INVALID_WEBHOOK_SIGNATURE'
    );
  }

  const expected = computeZohoBooksWebhookSignature({
    query: input.query,
    rawBody: input.rawBody,
    parsedBody: input.parsedBody,
    contentType: input.contentType,
    secret,
  });

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    throw new AppError(
      'Invalid Zoho Books webhook signature',
      401,
      'INVALID_WEBHOOK_SIGNATURE'
    );
  }
}

/**
 * Normalizes both Zoho Books native API event webhooks and workflow automation JSON/form payloads.
 */
export function parseZohoBooksWebhookPayload(params: {
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  rawBody: string;
}): ParsedBooksWebhookEvent {
  let root = asObject(params.body) ?? {};

  // Handle form-urlencoded JSONString wrapper if sent by custom Zoho workflow webhook
  if (typeof root.JSONString === 'string') {
    try {
      const parsedInner = JSON.parse(root.JSONString) as unknown;
      const innerObj = asObject(parsedInner);
      if (innerObj) {
        root = { ...root, ...innerObj };
      }
    } catch {
      // Keep original object if JSONString is malformed
    }
  }

  const rawEventType = (
    firstHeader(params.headers, 'x-zoho-webhook-event') ??
    firstHeader(params.headers, 'x-zoho-event-type') ??
    asOptionalString(root.event_type) ??
    asOptionalString(root.event) ??
    asOptionalString(root.action) ??
    asOptionalString(root.event_action) ??
    asOptionalString(root.webhook_event) ??
    ''
  )
    .trim()
    .toLowerCase();

  const invoiceObj =
    asObject(root.invoice) ??
    (root.invoice_id && !root.payment_id && !rawEventType.includes('payment') ? root : null);
  const paymentObj =
    asObject(root.payment) ??
    asObject(root.customerpayment) ??
    (root.payment_id ? root : null);

  let entityType: BooksWebhookEntityType = 'unknown';
  if (rawEventType.includes('payment') || paymentObj) {
    entityType = 'payment';
  } else if (rawEventType.includes('invoice') || invoiceObj) {
    entityType = 'invoice';
  }

  const entityObj = entityType === 'payment' ? paymentObj ?? root : invoiceObj ?? root;
  const entityId =
    entityType === 'payment'
      ? asOptionalString(entityObj.payment_id ?? root.payment_id)
      : entityType === 'invoice'
        ? asOptionalString(entityObj.invoice_id ?? root.invoice_id)
        : null;

  const remoteStatus = asOptionalString(entityObj.status ?? entityObj.current_status ?? root.status);
  const isDeletedSignal =
    rawEventType.includes('delete') ||
    Boolean(entityObj.deleted_time ?? root.deleted_time) ||
    entityObj.is_deleted === true;
  const isVoidSignal =
    rawEventType.includes('void') || (remoteStatus ?? '').toLowerCase() === 'void';

  let normalizedEventType = rawEventType || 'unknown';
  if (entityType === 'invoice') {
    if (isDeletedSignal) normalizedEventType = 'invoice.deleted';
    else if (isVoidSignal) normalizedEventType = 'invoice.voided';
    else if (rawEventType.includes('sent') || (remoteStatus ?? '').toLowerCase() === 'sent') {
      normalizedEventType = 'invoice.sent';
    } else if (rawEventType.includes('paid') || (remoteStatus ?? '').toLowerCase() === 'paid') {
      normalizedEventType = 'invoice.paid';
    } else if (rawEventType.includes('create')) normalizedEventType = 'invoice.created';
    else if (rawEventType) normalizedEventType = rawEventType;
    else normalizedEventType = 'invoice.updated';
  } else if (entityType === 'payment') {
    if (isDeletedSignal) normalizedEventType = 'payment.deleted';
    else if (isVoidSignal) normalizedEventType = 'payment.voided';
    else if (rawEventType.includes('create')) normalizedEventType = 'payment.created';
    else if (rawEventType) normalizedEventType = rawEventType;
    else normalizedEventType = 'payment.updated';
  }

  const rawPaymentInvoices = Array.isArray(entityObj.invoices)
    ? (entityObj.invoices as Array<Record<string, unknown>>)
    : [];
  const relatedInvoiceIds = Array.from(
    new Set(
      rawPaymentInvoices
        .map((i) => asOptionalString(i?.invoice_id))
        .filter((id): id is string => Boolean(id))
    )
  );
  const directInvoiceId = asOptionalString(entityObj.invoice_id ?? root.invoice_id);
  if (entityType === 'payment' && directInvoiceId && !relatedInvoiceIds.includes(directInvoiceId)) {
    relatedInvoiceIds.push(directInvoiceId);
  }

  const remoteTimestamp =
    parseOptionalDate(entityObj.deleted_time ?? root.deleted_time) ??
    parseOptionalDate(entityObj.voided_time ?? root.voided_time) ??
    parseOptionalDate(entityObj.last_modified_time ?? root.last_modified_time) ??
    parseOptionalDate(entityObj.updated_time ?? root.updated_time) ??
    parseOptionalDate(root.event_time ?? root.timestamp ?? entityObj.created_time);

  const externalEventId =
    asOptionalString(firstHeader(params.headers, 'x-zoho-webhook-id')) ??
    asOptionalString(firstHeader(params.headers, 'x-zoho-event-id')) ??
    asOptionalString(firstHeader(params.headers, 'x-zoho-delivery-id')) ??
    asOptionalString(root.event_id ?? root.webhook_id ?? root.delivery_id);

  const bodyDigest = crypto
    .createHash('sha256')
    .update(params.rawBody || JSON.stringify(root), 'utf8')
    .digest('hex');

  const idempotencyKey = externalEventId
    ? `books-webhook:ext:${externalEventId}`
    : `books-webhook:sha256:${bodyDigest}`;

  return {
    entityType,
    normalizedEventType,
    entityId,
    relatedInvoiceIds,
    salesOrderId: asOptionalString(entityObj.salesorder_id ?? root.salesorder_id),
    customerId: asOptionalString(entityObj.customer_id ?? root.customer_id),
    referenceNumber: asOptionalString(entityObj.reference_number ?? root.reference_number),
    remoteStatus,
    remoteTimestamp,
    externalEventId,
    idempotencyKey,
    payloadSnapshot: redactSensitiveData({
      eventType: normalizedEventType,
      entityType,
      entityId,
      relatedInvoiceIds,
      salesOrderId: asOptionalString(entityObj.salesorder_id ?? root.salesorder_id),
      customerId: asOptionalString(entityObj.customer_id ?? root.customer_id),
      remoteStatus,
      remoteTimestamp: remoteTimestamp ? remoteTimestamp.toISOString() : null,
      body: root,
    }),
  };
}

export const prismaReverseSyncRepository: ReverseSyncRepository = {
  async findIntegrationEvent(idempotencyKey, externalEventId) {
    const byKey = await prisma.integrationEvent.findUnique({ where: { idempotencyKey } });
    if (byKey) return byKey;
    if (!externalEventId) return null;
    return prisma.integrationEvent.findFirst({
      where: {
        source: EventSource.ZOHO_BOOKS,
        externalEventId,
      },
    });
  },

  async findLatestProcessedEntityTimestamp(entityType, entityId) {
    const recent = await prisma.integrationEvent.findMany({
      where: {
        source: EventSource.ZOHO_BOOKS,
        status: IntegrationEventStatus.PROCESSED,
      },
      orderBy: { receivedAt: 'desc' },
      take: 100,
    });

    let latest: Date | null = null;
    for (const evt of recent) {
      const payload = asObject(evt.payload);
      if (!payload) continue;
      if (payload.entityType !== entityType || payload.entityId !== entityId) continue;
      const ts = parseOptionalDate(payload.remoteTimestamp);
      if (ts && (!latest || ts.getTime() > latest.getTime())) {
        latest = ts;
      }
    }
    return latest;
  },

  findRetryableFailedEvents(now, limit) {
    return prisma.integrationEvent.findMany({
      where: {
        source: EventSource.ZOHO_BOOKS,
        status: IntegrationEventStatus.FAILED,
        attempts: { lt: DEFAULT_WEBHOOK_MAX_ATTEMPTS },
        receivedAt: { lte: now },
      },
      orderBy: { receivedAt: 'asc' },
      take: limit,
    });
  },

  async upsertIntegrationEvent(input) {
    return prisma.integrationEvent.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      create: {
        source: EventSource.ZOHO_BOOKS,
        eventType: input.eventType,
        externalEventId: input.externalEventId,
        idempotencyKey: input.idempotencyKey,
        correlationId: input.correlationId,
        payload: input.payload,
        status: input.status,
        attempts: input.attempts ?? 1,
        processedAt: input.processedAt ?? null,
        lastError: input.lastError ?? null,
      },
      update: {
        eventType: input.eventType,
        correlationId: input.correlationId,
        payload: input.payload,
        status: input.status,
        ...(input.attempts !== undefined ? { attempts: input.attempts } : {}),
        ...(input.processedAt !== undefined ? { processedAt: input.processedAt } : {}),
        ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
      },
    });
  },

  acquireDealSyncLease(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_reverse_sync'::text), hashtext(${input.lockKey}::text))`;

      const existing = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.lockKey },
      });

      const active =
        existing?.status === OutboxEventStatus.PROCESSING &&
        existing.lockedBy !== null &&
        existing.lockedBy !== input.workerId &&
        existing.lockExpiresAt !== null &&
        existing.lockExpiresAt.getTime() > input.now.getTime();

      if (active && existing) {
        return { acquired: false, holderWorkerId: existing.lockedBy };
      }

      const lockExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);
      await tx.outboxEvent.upsert({
        where: { idempotencyKey: input.lockKey },
        create: {
          aggregateType: 'DealReconciliation',
          aggregateId: input.crmDealId,
          eventType: 'ZOHO_BOOKS_REVERSE_SYNC_LOCK',
          idempotencyKey: input.lockKey,
          correlationId: input.correlationId,
          payload: { crmDealId: input.crmDealId, lastCorrelationId: input.correlationId },
          status: OutboxEventStatus.PROCESSING,
          lockedAt: input.now,
          lockedBy: input.workerId,
          lockExpiresAt,
        },
        update: {
          correlationId: input.correlationId,
          status: OutboxEventStatus.PROCESSING,
          lockedAt: input.now,
          lockedBy: input.workerId,
          lockExpiresAt,
        },
      });

      return { acquired: true, holderWorkerId: input.workerId };
    });
  },

  async releaseDealSyncLease(lockKey, workerId) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_reverse_sync'::text), hashtext(${lockKey}::text))`;
      const current = await tx.outboxEvent.findUnique({ where: { idempotencyKey: lockKey } });
      if (!current || (current.lockedBy !== null && current.lockedBy !== workerId)) {
        return;
      }
      await tx.outboxEvent.update({
        where: { idempotencyKey: lockKey },
        data: {
          status: OutboxEventStatus.COMPLETED,
          lockedBy: null,
          lockedAt: null,
          lockExpiresAt: null,
          processedAt: new Date(),
        },
      });
    });
  },

  async findTrackedDeals(crmDealId) {
    const deals = await prisma.deal.findMany({
      where: {
        ...(crmDealId ? { crmDealId } : {}),
        salesOrders: {
          some: { zohoSalesOrderId: { not: null } },
        },
      },
      include: {
        customer: true,
        salesOrders: { orderBy: { createdAt: 'desc' } },
        milestones: { orderBy: { sequenceOrder: 'asc' } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const graphs: DealFinancialGraph[] = [];
    for (const deal of deals) {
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
      graphs.push({ deal, invoices });
    }
    return graphs;
  },

  async findDealByBooksIdentifiers(params) {
    let resolvedCrmDealId: string | null = null;

    if (params.zohoInvoiceId) {
      const inv = await prisma.invoice.findUnique({
        where: { zohoInvoiceId: params.zohoInvoiceId },
        include: {
          salesOrder: { include: { deal: true } },
          milestone: { include: { deal: true } },
        },
      });
      resolvedCrmDealId = inv?.salesOrder?.deal.crmDealId ?? inv?.milestone?.deal.crmDealId ?? null;
    }

    if (!resolvedCrmDealId && params.zohoPaymentId) {
      const pay = await prisma.payment.findUnique({
        where: { zohoPaymentId: params.zohoPaymentId },
        include: {
          allocations: {
            include: {
              invoice: {
                include: {
                  salesOrder: { include: { deal: true } },
                  milestone: { include: { deal: true } },
                },
              },
            },
          },
        },
      });
      const firstAlloc = pay?.allocations[0];
      resolvedCrmDealId =
        firstAlloc?.invoice.salesOrder?.deal.crmDealId ??
        firstAlloc?.invoice.milestone?.deal.crmDealId ??
        null;
    }

    if (!resolvedCrmDealId && params.salesOrderId) {
      const so = await prisma.salesOrder.findUnique({
        where: { zohoSalesOrderId: params.salesOrderId },
        include: { deal: true },
      });
      resolvedCrmDealId = so?.deal.crmDealId ?? null;
    }

    if (!resolvedCrmDealId && params.referenceNumber) {
      const prefix = params.referenceNumber.split('-')[0];
      if (prefix) {
        const byPrefix = await prisma.deal.findUnique({ where: { crmDealId: prefix } });
        resolvedCrmDealId = byPrefix?.crmDealId ?? null;
      }
    }

    if (!resolvedCrmDealId && params.customerId) {
      const cust = await prisma.customer.findUnique({
        where: { zohoContactId: params.customerId },
        include: {
          deals: {
            where: { salesOrders: { some: { zohoSalesOrderId: { not: null } } } },
            orderBy: { createdAt: 'desc' },
            take: 2,
          },
        },
      });
      if (cust?.deals.length === 1) {
        resolvedCrmDealId = cust.deals[0].crmDealId;
      }
    }

    if (!resolvedCrmDealId) return null;
    const graphs = await this.findTrackedDeals(resolvedCrmDealId);
    return graphs[0] ?? null;
  },

  async findDealsByBooksIdentifiers(params) {
    const dealIds = new Set<string>();
    const invoiceIds = (params.zohoInvoiceIds ?? []).filter(Boolean);

    if (invoiceIds.length > 0) {
      const invs = await prisma.invoice.findMany({
        where: { zohoInvoiceId: { in: invoiceIds } },
        include: {
          salesOrder: { include: { deal: true } },
          milestone: { include: { deal: true } },
        },
      });
      for (const inv of invs) {
        const id = inv.salesOrder?.deal.crmDealId ?? inv.milestone?.deal.crmDealId;
        if (id) dealIds.add(id);
      }
    }

    if (params.zohoPaymentId) {
      const pay = await prisma.payment.findUnique({
        where: { zohoPaymentId: params.zohoPaymentId },
        include: {
          allocations: {
            include: {
              invoice: {
                include: {
                  salesOrder: { include: { deal: true } },
                  milestone: { include: { deal: true } },
                },
              },
            },
          },
        },
      });
      for (const alloc of pay?.allocations ?? []) {
        const id =
          alloc.invoice.salesOrder?.deal.crmDealId ?? alloc.invoice.milestone?.deal.crmDealId;
        if (id) dealIds.add(id);
      }
    }

    if (dealIds.size === 0 && (params.salesOrderId || params.referenceNumber || params.customerId)) {
      const single = await this.findDealByBooksIdentifiers({
        zohoInvoiceId: invoiceIds[0] ?? null,
        zohoPaymentId: params.zohoPaymentId,
        salesOrderId: params.salesOrderId,
        referenceNumber: params.referenceNumber,
        customerId: params.customerId,
      });
      if (single) dealIds.add(single.deal.crmDealId);
    }

    if (dealIds.size === 0) return [];
    const results: DealFinancialGraph[] = [];
    for (const crmDealId of Array.from(dealIds).sort()) {
      const graphs = await this.findTrackedDeals(crmDealId);
      if (graphs[0]) results.push(graphs[0]);
    }
    return results;
  },

  async applyReconciledBatch(batch) {
    if (
      batch.invoices.length === 0 &&
      batch.payments.length === 0 &&
      batch.allocations.length === 0 &&
      batch.removedAllocations.length === 0 &&
      batch.milestones.length === 0
    ) {
      return;
    }

    await prisma.$transaction(async (tx) => {
      const invoiceIdByZohoId = new Map<string, string>();
      const paymentIdByZohoId = new Map<string, string>();

      for (const inv of batch.invoices) {
        const saved = inv.id
          ? await tx.invoice.update({
              where: { id: inv.id },
              data: {
                zohoInvoiceNumber: inv.zohoInvoiceNumber,
                milestoneId: inv.milestoneId,
                subtotalAmount: inv.subtotalAmount,
                taxAmount: inv.taxAmount,
                simulatedVatAmount: inv.simulatedVatAmount,
                amount: inv.amount,
                balanceDue: inv.balanceDue,
                dueDate: inv.dueDate,
                status: inv.status,
                voidedAt: inv.voidedAt,
                voidReason: inv.voidReason,
                deletedAt: inv.deletedAt,
                deletedReason: inv.deletedReason,
                lastError: inv.lastError,
              },
            })
          : await tx.invoice.upsert({
              where: { zohoInvoiceId: inv.zohoInvoiceId },
              create: {
                zohoInvoiceId: inv.zohoInvoiceId,
                zohoInvoiceNumber: inv.zohoInvoiceNumber,
                salesOrderId: inv.salesOrderId,
                milestoneId: inv.milestoneId,
                subtotalAmount: inv.subtotalAmount,
                taxAmount: inv.taxAmount,
                simulatedVatAmount: inv.simulatedVatAmount,
                amount: inv.amount,
                balanceDue: inv.balanceDue,
                taxMode: inv.taxMode,
                currency: inv.currency,
                issuedAt: inv.issuedAt,
                dueDate: inv.dueDate,
                status: inv.status,
                voidedAt: inv.voidedAt,
                voidReason: inv.voidReason,
                deletedAt: inv.deletedAt,
                deletedReason: inv.deletedReason,
                idempotencyKey: inv.idempotencyKey,
                lastError: inv.lastError,
              },
              update: {
                zohoInvoiceNumber: inv.zohoInvoiceNumber,
                amount: inv.amount,
                balanceDue: inv.balanceDue,
                dueDate: inv.dueDate,
                status: inv.status,
                voidedAt: inv.voidedAt,
                voidReason: inv.voidReason,
                deletedAt: inv.deletedAt,
                deletedReason: inv.deletedReason,
                lastError: inv.lastError,
              },
            });
        invoiceIdByZohoId.set(inv.zohoInvoiceId, saved.id);
      }

      for (const pay of batch.payments) {
        const saved = await tx.payment.upsert({
          where: { zohoPaymentId: pay.zohoPaymentId },
          create: {
            zohoPaymentId: pay.zohoPaymentId,
            zohoPaymentNumber: pay.zohoPaymentNumber,
            customerId: pay.customerId,
            amount: pay.amount,
            unallocatedAmount: pay.unallocatedAmount,
            currency: pay.currency,
            paymentDate: pay.paymentDate,
            paymentMode: pay.paymentMode,
            referenceNumber: pay.referenceNumber,
            status: pay.status,
            voidedAt: pay.voidedAt,
            idempotencyKey: pay.idempotencyKey,
            lastError: pay.lastError,
          },
          update: {
            zohoPaymentNumber: pay.zohoPaymentNumber,
            amount: pay.amount,
            unallocatedAmount: pay.unallocatedAmount,
            paymentDate: pay.paymentDate,
            paymentMode: pay.paymentMode,
            referenceNumber: pay.referenceNumber,
            status: pay.status,
            voidedAt: pay.voidedAt,
            lastError: pay.lastError,
          },
        });
        paymentIdByZohoId.set(pay.zohoPaymentId, saved.id);
      }

      for (const rem of batch.removedAllocations) {
        await tx.paymentAllocation.deleteMany({
          where: {
            paymentId: rem.paymentId,
            invoiceId: rem.invoiceId,
          },
        });
      }

      for (const alloc of batch.allocations) {
        let invoiceId = invoiceIdByZohoId.get(alloc.zohoInvoiceId);
        if (!invoiceId) {
          const foundInv = await tx.invoice.findUnique({
            where: { zohoInvoiceId: alloc.zohoInvoiceId },
          });
          invoiceId = foundInv?.id;
        }
        let paymentId = paymentIdByZohoId.get(alloc.zohoPaymentId);
        if (!paymentId) {
          const foundPay = await tx.payment.findUnique({
            where: { zohoPaymentId: alloc.zohoPaymentId },
          });
          paymentId = foundPay?.id;
        }
        if (!invoiceId || !paymentId) continue;

        await tx.paymentAllocation.upsert({
          where: {
            paymentId_invoiceId: {
              paymentId,
              invoiceId,
            },
          },
          create: {
            paymentId,
            invoiceId,
            allocatedAmount: alloc.allocatedAmount,
            currency: alloc.currency,
            allocatedAt: alloc.allocatedAt,
            idempotencyKey: alloc.idempotencyKey,
          },
          update: {
            allocatedAmount: alloc.allocatedAmount,
            allocatedAt: alloc.allocatedAt,
          },
        });
      }

      for (const ms of batch.milestones) {
        await tx.milestone.update({
          where: { id: ms.milestoneId },
          data: {
            ...(ms.triggerStatus ? { triggerStatus: ms.triggerStatus } : {}),
            ...(ms.triggeredAt !== undefined ? { triggeredAt: ms.triggeredAt } : {}),
            invoiceStatus: ms.invoiceStatus,
            lastError: null,
          },
        });
      }
    });
  },
};

export interface ReverseSyncServiceDeps {
  crm: Pick<ReturnType<typeof createCrmClient>, 'getRecordById' | 'updateModuleRecord'>;
  books: Pick<
    ReturnType<typeof createBooksClient>,
    | 'getOrganizationId'
    | 'listInvoices'
    | 'getInvoiceById'
    | 'listCustomerPayments'
    | 'getCustomerPaymentById'
  >;
  repository: ReverseSyncRepository;
  quotaGuard?: Pick<ZohoQuotaGuard, 'getStatus'>;
  onCrmDealObserved?: (params: {
    crmDealId: string;
    crmStage: string | null;
    crmAmount: number | string | null;
    correlationId: string;
  }) => Promise<{ placedOnHold: boolean }>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  workerId?: string;
  leaseDurationMs?: number;
  lockWaitMaxAttempts?: number;
  lockWaitDelayMs?: number;
}

export function createBooksReverseSyncService(
  deps: Partial<ReverseSyncServiceDeps> = {}
) {
  const crm = deps.crm ?? createCrmClient();
  const books = deps.books ?? createBooksClient();
  const repository = deps.repository ?? prismaReverseSyncRepository;
  const quotaGuard =
    deps.quotaGuard ?? (env.isTest ? createZohoQuotaGuard({ persistToStore: false }) : zohoQuotaGuard);
  const onCrmDealObserved =
    deps.onCrmDealObserved ??
    (!deps.repository
      ? async (p) => {
          const res = await dealLifecycleService.evaluateAndHandleCrmDealChange({
            crmDealId: p.crmDealId,
            crmStage: p.crmStage,
            crmAmount: p.crmAmount,
            source: 'SCHEDULED_CHECK',
            correlationId: p.correlationId,
          });
          return { placedOnHold: res.action === 'PLACED_ON_HOLD' };
        }
      : undefined);
  const now = deps.now ?? (() => new Date());
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const workerId = deps.workerId ?? `rev-sync-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const leaseDurationMs = deps.leaseDurationMs ?? DEFAULT_LOCK_LEASE_MS;
  const lockWaitMaxAttempts = Math.max(
    1,
    deps.lockWaitMaxAttempts ?? DEFAULT_LOCK_WAIT_ATTEMPTS
  );
  const lockWaitDelayMs = Math.max(0, deps.lockWaitDelayMs ?? DEFAULT_LOCK_WAIT_DELAY_MS);

  async function acquireDealLeaseWithWait(
    crmDealId: string,
    correlationId: string
  ): Promise<{ lockKey: string; leaseOwnerId: string }> {
    const lockKey = `books-reverse-sync-lock:${crmDealId}`;
    const leaseOwnerId = `${workerId}:${crypto.randomUUID().slice(0, 8)}`;

    for (let attempt = 0; attempt < lockWaitMaxAttempts; attempt += 1) {
      const res = await repository.acquireDealSyncLease({
        lockKey,
        crmDealId,
        correlationId,
        workerId: leaseOwnerId,
        leaseDurationMs,
        now: now(),
      });
      if (res.acquired) {
        return { lockKey, leaseOwnerId };
      }
      if (attempt + 1 < lockWaitMaxAttempts) {
        await sleep(lockWaitDelayMs);
      }
    }

    throw new AppError(
      `Reverse-sync lease contention timeout for Deal ${crmDealId}`,
      409,
      'REVERSE_SYNC_LOCKED'
    );
  }

  /**
   * Authoritatively compares and repairs local Deal state (Invoices, Payments, PaymentAllocations, Milestones)
   * against live Zoho Books API records, then recomputes Deal metrics and updates ONLY integration-owned CRM fields.
   */
  async function reconcileDealGraphInternal(params: {
    graph: DealFinancialGraph;
    focusInvoiceId?: string;
    focusPaymentId?: string;
    dryRun: boolean;
    correlationId: string;
    organizationId: string;
    checkCrmDrift?: boolean;
  }): Promise<DealReconciliationResult> {
    return runWithZohoLogContext(
      { dealId: params.graph.deal.id, crmDealId: params.graph.deal.crmDealId },
      async () => {
    const { graph, dryRun, correlationId, organizationId } = params;
    const primarySo = graph.deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId));
    if (!primarySo?.zohoSalesOrderId) {
      throw new AppError(
        `Tracked Deal ${graph.deal.crmDealId} has no linked Zoho Sales Order ID`,
        409,
        'MISSING_SALES_ORDER_ID'
      );
    }

    const zohoSalesOrderId = primarySo.zohoSalesOrderId;
    const zohoContactId = graph.deal.customer.zohoContactId;
    const changes: DealStateChangeSummary[] = [];

    // 1. Fetch authoritative remote invoices for this Sales Order + any locally known invoices (+ focused invoice)
    const listedInvRes = await books.listInvoices(
      { salesOrderId: zohoSalesOrderId, perPage: 200 },
      { correlationId }
    );
    const remoteInvoicesById = new Map<string, BooksInvoiceRecord>();
    for (const inv of listedInvRes.data) {
      if (inv.invoiceId) remoteInvoicesById.set(inv.invoiceId, inv);
    }

    const invoiceIdsToVerify = new Set<string>(remoteInvoicesById.keys());
    for (const localInv of graph.invoices) {
      if (localInv.zohoInvoiceId) invoiceIdsToVerify.add(localInv.zohoInvoiceId);
    }
    if (params.focusInvoiceId) {
      invoiceIdsToVerify.add(params.focusInvoiceId);
    }

    const verifiedRemoteInvoices = new Map<string, BooksInvoiceRecord | null>();
    for (const zohoInvoiceId of invoiceIdsToVerify) {
      const detail = await books.getInvoiceById(zohoInvoiceId, { correlationId });
      // Include invoices belonging to this Sales Order or already tracked locally
      const isLocallyTracked = graph.invoices.some((i) => i.zohoInvoiceId === zohoInvoiceId);
      if (detail.data && !isLocallyTracked && detail.data.salesOrderId !== zohoSalesOrderId) {
        continue;
      }
      verifiedRemoteInvoices.set(zohoInvoiceId, detail.data);
    }

    // 2. Fetch authoritative remote Customer Payments linked to the customer + verify any local/focused payments
    const remotePaymentsById = new Map<string, BooksCustomerPaymentRecord>();
    if (zohoContactId) {
      const listedPayRes = await books.listCustomerPayments(
        { customerId: zohoContactId, perPage: 200 },
        { correlationId }
      );
      for (const pay of listedPayRes.data) {
        if (pay.paymentId) remotePaymentsById.set(pay.paymentId, pay);
      }
    }

    const paymentIdsToVerify = new Set<string>();
    for (const inv of verifiedRemoteInvoices.values()) {
      if (!inv) continue;
      for (const linked of inv.payments) {
        if (linked.paymentId) paymentIdsToVerify.add(linked.paymentId);
      }
    }
    for (const pay of remotePaymentsById.values()) {
      if (!pay.paymentId) continue;
      // Customer-filtered list summaries often omit `invoices`; fetch payment detail to inspect authoritative allocations
      if (zohoContactId && pay.customerId && pay.customerId !== zohoContactId) continue;
      paymentIdsToVerify.add(pay.paymentId);
    }
    for (const localInv of graph.invoices) {
      for (const alloc of localInv.paymentAllocations) {
        if (alloc.payment.zohoPaymentId) {
          paymentIdsToVerify.add(alloc.payment.zohoPaymentId);
        }
      }
    }
    if (params.focusPaymentId) {
      paymentIdsToVerify.add(params.focusPaymentId);
    }

    const verifiedRemotePayments = new Map<string, BooksCustomerPaymentRecord | null>();
    for (const zohoPaymentId of paymentIdsToVerify) {
      const payRes = await books.getCustomerPaymentById(zohoPaymentId, { correlationId });
      verifiedRemotePayments.set(zohoPaymentId, payRes.data);
    }

    // 3. Plan exact local state mutations against a virtual copy to compute projected metrics cleanly
    const currentNow = now();
    const batch: ReconcilePersistenceBatch = {
      invoices: [],
      payments: [],
      allocations: [],
      removedAllocations: [],
      milestones: [],
    };

    const localInvByZohoId = new Map(
      graph.invoices
        .filter((i): i is typeof i & { zohoInvoiceId: string } => Boolean(i.zohoInvoiceId))
        .map((i) => [i.zohoInvoiceId, i])
    );

    const localPayByZohoId = new Map<string, Payment>();
    const localAllocByComposite = new Map<
      string,
      PaymentAllocation & { payment: Payment; zohoInvoiceId: string }
    >();
    for (const inv of graph.invoices) {
      for (const alloc of inv.paymentAllocations) {
        localPayByZohoId.set(alloc.payment.zohoPaymentId, alloc.payment);
        if (inv.zohoInvoiceId) {
          localAllocByComposite.set(`${alloc.payment.zohoPaymentId}:${inv.zohoInvoiceId}`, {
            ...alloc,
            zohoInvoiceId: inv.zohoInvoiceId,
          });
        }
      }
    }

    // Track simulated state for accurate projected metrics (used by dry-run & pre-CRM comparison)
    const simulatedInvoices = new Map<
      string,
      Invoice & { paymentAllocations: Array<PaymentAllocation & { payment: Payment }> }
    >();
    for (const inv of graph.invoices) {
      if (!inv.zohoInvoiceId) continue;
      simulatedInvoices.set(inv.zohoInvoiceId, {
        ...inv,
        paymentAllocations: inv.paymentAllocations.map((a) => ({ ...a, payment: { ...a.payment } })),
      });
    }

    // Helper: check if an allocation should exist remotely for (payment, zohoInvoiceId)
    const remoteAllocMap = new Map<string, Prisma.Decimal>();
    for (const [zohoPaymentId, remotePay] of verifiedRemotePayments.entries()) {
      if (!remotePay || (remotePay.status ?? '').toLowerCase() === 'void') continue;
      for (const alloc of remotePay.invoices) {
        if (!alloc.invoiceId || !verifiedRemoteInvoices.has(alloc.invoiceId)) continue;
        const amt = safeDecimal(alloc.amountApplied);
        if (amt.gt(ZERO)) {
          remoteAllocMap.set(`${zohoPaymentId}:${alloc.invoiceId}`, amt);
        }
      }
    }

    // A. Reconcile Invoices (insert missed, update modified/paid/sent/void, mark deleted)
    const usedMilestoneIds = new Set<string>(
      graph.invoices
        .filter(
          (i) =>
            i.milestoneId &&
            i.status !== InvoiceStatus.VOID &&
            i.status !== InvoiceStatus.DELETED
        )
        .map((i) => i.milestoneId!)
    );

    for (const [zohoInvoiceId, remoteInv] of Array.from(verifiedRemoteInvoices.entries()).sort(
      ([aId], [bId]) => {
        const aExists = localInvByZohoId.has(aId) ? 0 : 1;
        const bExists = localInvByZohoId.has(bId) ? 0 : 1;
        return aExists - bExists;
      }
    )) {
      const existing = localInvByZohoId.get(zohoInvoiceId);

      if (!remoteInv) {
        // Remote invoice returned 404 / not found -> DELETED
        if (existing && existing.status !== InvoiceStatus.DELETED) {
          if (existing.milestoneId) {
            usedMilestoneIds.delete(existing.milestoneId);
          }
          const reason = 'Deleted in Zoho Books (verified via Books API)';
          batch.invoices.push({
            id: existing.id,
            zohoInvoiceId,
            zohoInvoiceNumber: existing.zohoInvoiceNumber,
            salesOrderId: existing.salesOrderId ?? primarySo.id,
            milestoneId: existing.milestoneId,
            subtotalAmount: existing.subtotalAmount,
            taxAmount: existing.taxAmount,
            simulatedVatAmount: existing.simulatedVatAmount,
            amount: existing.amount,
            balanceDue: ZERO,
            taxMode: existing.taxMode,
            currency: existing.currency,
            issuedAt: existing.issuedAt,
            dueDate: existing.dueDate,
            status: InvoiceStatus.DELETED,
            voidedAt: existing.voidedAt,
            voidReason: existing.voidReason,
            deletedAt: existing.deletedAt ?? currentNow,
            deletedReason: existing.deletedReason ?? reason,
            idempotencyKey: existing.idempotencyKey,
            lastError: null,
          });
          const simInv = simulatedInvoices.get(zohoInvoiceId);
          if (simInv) {
            simInv.status = InvoiceStatus.DELETED;
            simInv.balanceDue = ZERO;
            simInv.deletedAt = existing.deletedAt ?? currentNow;
          }
          changes.push({
            type: 'INVOICE_DELETED',
            entityId: zohoInvoiceId,
            details: `Invoice ${existing.zohoInvoiceNumber ?? zohoInvoiceId} deleted remotely; local status -> DELETED`,
          });
        }
        continue;
      }

      const remoteTotal = safeDecimal(remoteInv.total, existing?.amount ?? ZERO);
      const remoteSubTotal = safeDecimal(
        remoteInv.subTotal,
        existing?.subtotalAmount ?? remoteTotal
      );
      const remoteTaxTotal = safeDecimal(remoteInv.taxTotal, existing?.taxAmount ?? ZERO);
      const remoteBalanceRaw = safeDecimal(remoteInv.balance, existing?.balanceDue ?? ZERO);
      const mappedStatus = mapBooksInvoiceStatusToLocal(
        remoteInv.status,
        remoteBalanceRaw,
        remoteTotal
      );
      const effectiveBalanceDue =
        mappedStatus === InvoiceStatus.VOID || mappedStatus === InvoiceStatus.DELETED
          ? ZERO
          : remoteBalanceRaw;

      const remoteDueDate = parseOptionalDate(remoteInv.dueDate) ?? existing?.dueDate ?? null;
      const remoteIssuedAt = parseOptionalDate(remoteInv.date) ?? existing?.issuedAt ?? null;
      const voidedAt =
        mappedStatus === InvoiceStatus.VOID ? existing?.voidedAt ?? currentNow : null;
      const voidReason =
        mappedStatus === InvoiceStatus.VOID
          ? existing?.voidReason ?? 'Voided in Zoho Books'
          : null;

      if (!existing) {
        // Missed / out-of-band invoice created in Zoho Books -> insert locally!
        const inferredMilestoneType = inferMilestoneTypeFromReference(remoteInv.referenceNumber);
        const matchedMilestone = inferredMilestoneType
          ? graph.deal.milestones.find(
              (m) => m.milestoneType === inferredMilestoneType && !usedMilestoneIds.has(m.id)
            )
          : undefined;
        if (matchedMilestone) usedMilestoneIds.add(matchedMilestone.id);

        const isSimulated = graph.deal.taxMode === 'DEMO_SIMULATED_VAT';
        const simVatLine = remoteInv.lineItems.find((li) =>
          (li.name ?? '').toLowerCase().includes('demo-only vat simulation')
        );
        const simVatAmt = simVatLine
          ? safeDecimal(simVatLine.itemTotal, ZERO)
          : isSimulated
            ? matchedMilestone?.simulatedVatAmount ?? ZERO
            : ZERO;
        const cleanSubTotal =
          isSimulated && simVatAmt.gt(ZERO) && remoteSubTotal.equals(remoteTotal)
            ? remoteTotal.sub(simVatAmt)
            : remoteSubTotal;

        const invIdempotencyKey = `books-invoice-rev:${organizationId}:${zohoInvoiceId}`;
        batch.invoices.push({
          zohoInvoiceId,
          zohoInvoiceNumber: remoteInv.invoiceNumber,
          salesOrderId: primarySo.id,
          milestoneId: matchedMilestone?.id ?? null,
          subtotalAmount: cleanSubTotal,
          taxAmount: isSimulated ? ZERO : remoteTaxTotal,
          simulatedVatAmount: simVatAmt,
          amount: remoteTotal,
          balanceDue: effectiveBalanceDue,
          taxMode: graph.deal.taxMode,
          currency: remoteInv.currencyCode ?? graph.deal.currency,
          issuedAt: remoteIssuedAt ?? currentNow,
          dueDate: remoteDueDate,
          status: mappedStatus,
          voidedAt,
          voidReason,
          deletedAt: null,
          deletedReason: null,
          idempotencyKey: invIdempotencyKey,
          lastError: null,
        });

        simulatedInvoices.set(zohoInvoiceId, {
          id: `sim-inv-${zohoInvoiceId}`,
          zohoInvoiceId,
          zohoInvoiceNumber: remoteInv.invoiceNumber,
          salesOrderId: primarySo.id,
          milestoneId: matchedMilestone?.id ?? null,
          subtotalAmount: cleanSubTotal,
          taxAmount: isSimulated ? ZERO : remoteTaxTotal,
          simulatedVatAmount: simVatAmt,
          amount: remoteTotal,
          balanceDue: effectiveBalanceDue,
          taxMode: graph.deal.taxMode,
          currency: remoteInv.currencyCode ?? graph.deal.currency,
          issuedAt: remoteIssuedAt ?? currentNow,
          dueDate: remoteDueDate,
          status: mappedStatus,
          voidedAt,
          voidReason,
          deletedAt: null,
          deletedReason: null,
          idempotencyKey: invIdempotencyKey,
          lastError: null,
          createdAt: currentNow,
          updatedAt: currentNow,
          paymentAllocations: [],
        });

        changes.push({
          type: 'INVOICE_UPSERTED',
          entityId: zohoInvoiceId,
          details: `Detected missing Books invoice ${remoteInv.invoiceNumber ?? zohoInvoiceId} (${mappedStatus}, amount ${remoteTotal.toFixed(2)}, balance ${effectiveBalanceDue.toFixed(2)})`,
        });
      } else {
        // Check if existing local invoice drifted from remote Books state
        const statusChanged = existing.status !== mappedStatus;
        const balanceChanged = !roundCurrency(existing.balanceDue).equals(effectiveBalanceDue);
        const amountChanged = !roundCurrency(existing.amount).equals(remoteTotal);
        const numberChanged = existing.zohoInvoiceNumber !== remoteInv.invoiceNumber;
        const dueChanged =
          (existing.dueDate?.toISOString().slice(0, 10) ?? null) !==
          (remoteDueDate?.toISOString().slice(0, 10) ?? null);

        if (statusChanged || balanceChanged || amountChanged || numberChanged || dueChanged) {
          batch.invoices.push({
            id: existing.id,
            zohoInvoiceId,
            zohoInvoiceNumber: remoteInv.invoiceNumber,
            salesOrderId: existing.salesOrderId ?? primarySo.id,
            milestoneId: existing.milestoneId,
            subtotalAmount: existing.subtotalAmount,
            taxAmount: existing.taxAmount,
            simulatedVatAmount: existing.simulatedVatAmount,
            amount: remoteTotal,
            balanceDue: effectiveBalanceDue,
            taxMode: existing.taxMode,
            currency: existing.currency,
            issuedAt: existing.issuedAt ?? remoteIssuedAt,
            dueDate: remoteDueDate,
            status: mappedStatus,
            voidedAt,
            voidReason,
            deletedAt: null,
            deletedReason: null,
            idempotencyKey: existing.idempotencyKey,
            lastError: null,
          });

          const simInv = simulatedInvoices.get(zohoInvoiceId);
          if (simInv) {
            simInv.status = mappedStatus;
            simInv.balanceDue = effectiveBalanceDue;
            simInv.amount = remoteTotal;
            simInv.dueDate = remoteDueDate;
            simInv.voidedAt = voidedAt;
            simInv.deletedAt = null;
          }

          if (
            (mappedStatus === InvoiceStatus.VOID || mappedStatus === InvoiceStatus.DELETED) &&
            existing.milestoneId
          ) {
            usedMilestoneIds.delete(existing.milestoneId);
          }

          changes.push({
            type: mappedStatus === InvoiceStatus.VOID ? 'INVOICE_VOIDED' : 'INVOICE_UPDATED',
            entityId: zohoInvoiceId,
            details: `Invoice ${remoteInv.invoiceNumber ?? zohoInvoiceId} synced: ${existing.status} (${existing.balanceDue.toFixed(2)}) -> ${mappedStatus} (${effectiveBalanceDue.toFixed(2)})`,
          });
        }
      }
    }

    // B. Reconcile Payments & Allocations (new payments, partial/full, voids, deletions, unapplications)
    for (const [zohoPaymentId, remotePay] of verifiedRemotePayments.entries()) {
      const existingPay = localPayByZohoId.get(zohoPaymentId);

      if (!remotePay || (remotePay.status ?? '').toLowerCase() === 'void') {
        if (existingPay && existingPay.status !== PaymentStatus.VOID) {
          batch.payments.push({
            zohoPaymentId,
            zohoPaymentNumber: existingPay.zohoPaymentNumber,
            customerId: existingPay.customerId,
            amount: existingPay.amount,
            unallocatedAmount: ZERO,
            currency: existingPay.currency,
            paymentDate: existingPay.paymentDate,
            paymentMode: existingPay.paymentMode ?? 'others',
            referenceNumber: existingPay.referenceNumber,
            status: PaymentStatus.VOID,
            voidedAt: existingPay.voidedAt ?? currentNow,
            idempotencyKey: existingPay.idempotencyKey,
            lastError: null,
          });

          for (const simInv of simulatedInvoices.values()) {
            for (const alloc of simInv.paymentAllocations) {
              if (alloc.payment.zohoPaymentId === zohoPaymentId) {
                alloc.payment.status = PaymentStatus.VOID;
                alloc.payment.voidedAt = currentNow;
              }
            }
          }

          changes.push({
            type: 'PAYMENT_VOIDED',
            entityId: zohoPaymentId,
            details: `Payment ${existingPay.zohoPaymentNumber ?? zohoPaymentId} (${existingPay.amount.toFixed(2)}) ${!remotePay ? 'deleted' : 'voided'} in Zoho Books; reversed locally`,
          });
        }
        continue;
      }

      // Remote payment exists — preserve strict customer ownership and deal-invoice matching
      if (zohoContactId && remotePay.customerId && remotePay.customerId !== zohoContactId) {
        continue;
      }
      const belongsToDeal =
        remotePay.invoices.some((a) => verifiedRemoteInvoices.has(a.invoiceId)) ||
        Boolean(existingPay);
      if (!belongsToDeal) continue;

      const payAmount = safeDecimal(remotePay.amount, existingPay?.amount ?? ZERO);
      const payUnused = safeDecimal(remotePay.unusedAmount, ZERO);
      const payDate = parseOptionalDate(remotePay.date) ?? existingPay?.paymentDate ?? currentNow;
      const payMode = remotePay.paymentMode ?? existingPay?.paymentMode ?? 'others';

      const activeAllocsForThisPay = remotePay.invoices.filter((a) =>
        safeDecimal(a.amountApplied).gt(ZERO)
      );

      let nextPayStatus: PaymentStatus;
      if (activeAllocsForThisPay.length === 0) {
        nextPayStatus = PaymentStatus.UNAPPLIED;
      } else if (payUnused.gt(ZERO)) {
        nextPayStatus = PaymentStatus.PARTIALLY_ALLOCATED;
      } else {
        nextPayStatus = PaymentStatus.ALLOCATED;
      }

      const paymentKey =
        existingPay?.idempotencyKey ?? `books-payment-rev:${organizationId}:${zohoPaymentId}`;

      const payChanged =
        !existingPay ||
        existingPay.status !== nextPayStatus ||
        !roundCurrency(existingPay.amount).equals(payAmount) ||
        !roundCurrency(existingPay.unallocatedAmount).equals(payUnused) ||
        existingPay.zohoPaymentNumber !== remotePay.paymentNumber;

      if (payChanged) {
        batch.payments.push({
          zohoPaymentId,
          zohoPaymentNumber: remotePay.paymentNumber,
          customerId: graph.deal.customerId,
          amount: payAmount,
          unallocatedAmount: payUnused,
          currency: remotePay.currencyCode ?? graph.deal.currency,
          paymentDate: payDate,
          paymentMode: payMode,
          referenceNumber: remotePay.referenceNumber,
          status: nextPayStatus,
          voidedAt: null,
          idempotencyKey: paymentKey,
          lastError: null,
        });

        changes.push({
          type:
            nextPayStatus === PaymentStatus.UNAPPLIED
              ? 'PAYMENT_UNAPPLIED'
              : 'PAYMENT_UPSERTED',
          entityId: zohoPaymentId,
          details: `Payment ${remotePay.paymentNumber ?? zohoPaymentId} (${payAmount.toFixed(2)}) synced -> ${nextPayStatus}`,
        });
      }

      // Sync allocations for tracked invoices of this payment
      for (const alloc of remotePay.invoices) {
        if (!verifiedRemoteInvoices.has(alloc.invoiceId)) continue;
        const applied = safeDecimal(alloc.amountApplied);
        if (applied.lte(ZERO)) continue;

        const compKey = `${zohoPaymentId}:${alloc.invoiceId}`;
        const existingAlloc = localAllocByComposite.get(compKey);
        if (!existingAlloc || !roundCurrency(existingAlloc.allocatedAmount).equals(applied)) {
          const allocKey =
            existingAlloc?.idempotencyKey ??
            `books-payment-alloc-rev:${organizationId}:${zohoPaymentId}:${alloc.invoiceId}`;

          batch.allocations.push({
            zohoPaymentId,
            zohoInvoiceId: alloc.invoiceId,
            allocatedAmount: applied,
            currency: remotePay.currencyCode ?? graph.deal.currency,
            allocatedAt: payDate,
            idempotencyKey: allocKey,
          });

          const simInv = simulatedInvoices.get(alloc.invoiceId);
          if (simInv) {
            const existingSimAlloc = simInv.paymentAllocations.find(
              (a) => a.payment.zohoPaymentId === zohoPaymentId
            );
            const simPaymentObj: Payment = {
              id: existingPay?.id ?? `sim-pay-${zohoPaymentId}`,
              zohoPaymentId,
              zohoPaymentNumber: remotePay.paymentNumber,
              customerId: graph.deal.customerId,
              amount: payAmount,
              unallocatedAmount: payUnused,
              currency: remotePay.currencyCode ?? graph.deal.currency,
              paymentDate: payDate,
              paymentMode: payMode,
              referenceNumber: remotePay.referenceNumber,
              status: nextPayStatus,
              idempotencyKey: paymentKey,
              voidedAt: null,
              lastError: null,
              createdAt: currentNow,
              updatedAt: currentNow,
            };
            if (existingSimAlloc) {
              existingSimAlloc.allocatedAmount = applied;
              existingSimAlloc.payment = simPaymentObj;
            } else {
              simInv.paymentAllocations.push({
                id: `sim-alloc-${compKey}`,
                paymentId: simPaymentObj.id,
                invoiceId: simInv.id,
                allocatedAmount: applied,
                currency: simPaymentObj.currency,
                allocatedAt: payDate,
                idempotencyKey: allocKey,
                createdAt: currentNow,
                updatedAt: currentNow,
                payment: simPaymentObj,
              });
            }
          }

          changes.push({
            type: 'ALLOCATION_UPSERTED',
            entityId: compKey,
            details: `Payment ${remotePay.paymentNumber ?? zohoPaymentId} allocated ${applied.toFixed(2)} to invoice ${alloc.invoiceId}`,
          });
        }
      }

      // Check for previously allocated tracked invoices that are no longer allocated by this payment
      for (const [compKey, existingAlloc] of localAllocByComposite.entries()) {
        if (!compKey.startsWith(`${zohoPaymentId}:`)) continue;
        if (!remoteAllocMap.has(compKey)) {
          batch.removedAllocations.push({
            paymentId: existingAlloc.paymentId,
            invoiceId: existingAlloc.invoiceId,
          });

          const simInv = simulatedInvoices.get(existingAlloc.zohoInvoiceId);
          if (simInv) {
            simInv.paymentAllocations = simInv.paymentAllocations.filter(
              (a) => a.payment.zohoPaymentId !== zohoPaymentId
            );
          }

          changes.push({
            type: 'ALLOCATION_REMOVED',
            entityId: compKey,
            details: `Removed unapplied allocation of payment ${zohoPaymentId} from invoice ${existingAlloc.zohoInvoiceId}`,
          });
        }
      }
    }

    // C. Recompute milestone statuses based on resulting invoice states
    const simulatedInvoicesList = Array.from(simulatedInvoices.values());
    const simulatedMilestones = graph.deal.milestones.map((ms) => ({ ...ms }));
    for (const ms of simulatedMilestones) {
      const msInvoices = simulatedInvoicesList.filter((inv) => inv.milestoneId === ms.id);
      if (msInvoices.length === 0) continue;
      const expectedMsStatus = deriveMilestoneStatusFromInvoices(msInvoices);
      if (ms.invoiceStatus !== expectedMsStatus) {
        ms.invoiceStatus = expectedMsStatus;
        batch.milestones.push({
          milestoneId: ms.id,
          triggerStatus:
            ms.triggerStatus === MilestoneTriggerStatus.PENDING
              ? MilestoneTriggerStatus.TRIGGERED
              : undefined,
          triggeredAt: ms.triggeredAt ?? currentNow,
          invoiceStatus: expectedMsStatus,
        });
        changes.push({
          type: 'MILESTONE_UPDATED',
          entityId: ms.id,
          details: `Milestone ${ms.milestoneType} invoiceStatus -> ${expectedMsStatus}`,
        });
      }
    }

    const localStateChanged = changes.length > 0;

    // 4. Persist batch if live execution and changes exist
    if (!dryRun && localStateChanged) {
      await repository.applyReconciledBatch(batch);
    }

    // 5. Recompute Deal financial metrics from fresh/projected graph
    const latestGraphForMetrics: DealFinancialGraph =
      !dryRun && localStateChanged
        ? (await repository.findDealByBooksIdentifiers({
            salesOrderId: zohoSalesOrderId,
          })) ?? {
            deal: { ...graph.deal, milestones: simulatedMilestones },
            invoices: simulatedInvoicesList,
          }
        : {
            deal: { ...graph.deal, milestones: simulatedMilestones },
            invoices: simulatedInvoicesList,
          };

    const metrics = computeDealFinancialMetrics({
      graph: latestGraphForMetrics,
      now: currentNow,
    });
    const crmUpdatePayload = buildCrmDealIntegrationUpdatePayload(metrics, {
      includeNullNextDueDate: true,
    });

    // 6. Determine whether CRM write-back is needed (local changes OR CRM drift) & inspect CRM reopen/amount drift
    let crmDriftDetected = false;
    let placedOnHold = graph.deal.integrationStatus === 'ON_HOLD';
    if (params.checkCrmDrift) {
      const crmRes = await crm.getRecordById('Deals', graph.deal.crmDealId, { correlationId });
      if (crmRes.data) {
        if (!dryRun && onCrmDealObserved) {
          const lifecycle = await onCrmDealObserved({
            crmDealId: graph.deal.crmDealId,
            crmStage: asOptionalString(crmRes.data.Stage),
            crmAmount:
              typeof crmRes.data.Amount === 'number' || typeof crmRes.data.Amount === 'string'
                ? crmRes.data.Amount
                : null,
            correlationId,
          });
          if (lifecycle.placedOnHold) {
            placedOnHold = true;
          }
        }
        if (!localStateChanged && !placedOnHold) {
          crmDriftDetected = isCrmMetricsDrifted(crmRes.data, metrics);
        }
      }
    }

    const shouldUpdateCrm = !placedOnHold && (localStateChanged || crmDriftDetected);
    let crmSynced = false;

    if (!dryRun && shouldUpdateCrm) {
      await crm.updateModuleRecord('Deals', graph.deal.crmDealId, crmUpdatePayload, {
        correlationId,
        idempotencyKey: `crm-deal-rev:${graph.deal.crmDealId}:${correlationId}`,
      });
      crmSynced = true;
    }

    return {
      crmDealId: graph.deal.crmDealId,
      dealId: graph.deal.id,
      zohoSalesOrderId,
      zohoContactId,
      dryRun,
      correlationId,
      localStateChanged,
      crmDriftDetected,
      crmSynced,
      changes,
      metrics,
      ...(shouldUpdateCrm ? { crmUpdatePayload } : {}),
    };
      }
    );
  }

  /**
   * Handles an inbound Zoho Books webhook with:
   * - HMAC-SHA256 `X-Zoho-Webhook-Signature` verification
   * - Duplicate deduplication & stale/out-of-order rejection via `IntegrationEvent`
   * - Authoritative remote fetch from Zoho Books before updating local state
   * - Serialized PostgreSQL advisory lock per tracked Deal
   * - CRM integration-only metric synchronization
   */
  async function handleBooksWebhook(
    input: HandleBooksWebhookInput
  ): Promise<WebhookHandlingResult> {
    const correlationId =
      firstHeader(input.headers, 'x-correlation-id') ??
      input.correlationId ??
      crypto.randomUUID();

    if (input.verifySignature !== false) {
      verifyZohoBooksWebhookSignature({
        query: input.query,
        rawBody: input.rawBody,
        parsedBody: input.body,
        contentType: input.contentType,
        signatureHeader: firstHeader(input.headers, 'x-zoho-webhook-signature'),
        secret: input.webhookSecret,
      });
    }

    const rawParsed = parseZohoBooksWebhookPayload({
      headers: input.headers,
      body: input.body,
      rawBody: input.rawBody,
    });
    const parsed: ParsedBooksWebhookEvent = {
      ...rawParsed,
      ...(input.idempotencyKeyOverride ? { idempotencyKey: input.idempotencyKeyOverride } : {}),
      ...(input.externalEventIdOverride !== undefined
        ? { externalEventId: input.externalEventIdOverride }
        : {}),
    };

    // 1. Deduplicate against existing IntegrationEvent
    const existingEvent = await repository.findIntegrationEvent(
      parsed.idempotencyKey,
      parsed.externalEventId
    );
    if (
      existingEvent &&
      (existingEvent.status === IntegrationEventStatus.PROCESSED ||
        existingEvent.status === IntegrationEventStatus.IGNORED)
    ) {
      return {
        outcome: 'DUPLICATE_EVENT',
        integrationEventId: existingEvent.id,
        eventType: parsed.normalizedEventType,
        entityType: parsed.entityType,
        entityId: parsed.entityId,
        idempotencyKey: parsed.idempotencyKey,
        correlationId,
        crmDealId: null,
        crmSynced: false,
        changes: [],
        metrics: null,
        reason: `Webhook event ${parsed.idempotencyKey} already handled (${existingEvent.status})`,
      };
    }

    const attempts = (existingEvent?.attempts ?? 0) + 1;
    const savedEvent = await repository.upsertIntegrationEvent({
      idempotencyKey: parsed.idempotencyKey,
      externalEventId: parsed.externalEventId,
      eventType: parsed.normalizedEventType,
      correlationId,
      payload: parsed.payloadSnapshot as unknown as Prisma.InputJsonValue,
      status: IntegrationEventStatus.PROCESSING,
      attempts,
      lastError: null,
    });

    if (parsed.entityType === 'unknown' || !parsed.entityId) {
      await repository.upsertIntegrationEvent({
        idempotencyKey: parsed.idempotencyKey,
        externalEventId: parsed.externalEventId,
        eventType: parsed.normalizedEventType,
        correlationId,
        payload: parsed.payloadSnapshot as unknown as Prisma.InputJsonValue,
        status: IntegrationEventStatus.IGNORED,
        attempts,
        processedAt: now(),
        lastError: 'Unsupported webhook entity or missing entity ID',
      });
      return {
        outcome: 'IGNORED_UNSUPPORTED_EVENT',
        integrationEventId: savedEvent.id,
        eventType: parsed.normalizedEventType,
        entityType: parsed.entityType,
        entityId: parsed.entityId,
        idempotencyKey: parsed.idempotencyKey,
        correlationId,
        crmDealId: null,
        crmSynced: false,
        changes: [],
        metrics: null,
        reason: 'Unsupported webhook entity or missing entity ID',
      };
    }

    try {
      // 2. Stale/out-of-order timestamp check against previously processed events for the same entity
      if (parsed.remoteTimestamp) {
        const latestProcessedTs = await repository.findLatestProcessedEntityTimestamp(
          parsed.entityType,
          parsed.entityId
        );
        if (latestProcessedTs && parsed.remoteTimestamp.getTime() < latestProcessedTs.getTime()) {
          const staleMsg = `Stale out-of-order webhook (${parsed.remoteTimestamp.toISOString()} < latest processed ${latestProcessedTs.toISOString()})`;
          await repository.upsertIntegrationEvent({
            idempotencyKey: parsed.idempotencyKey,
            externalEventId: parsed.externalEventId,
            eventType: parsed.normalizedEventType,
            correlationId,
            payload: parsed.payloadSnapshot as unknown as Prisma.InputJsonValue,
            status: IntegrationEventStatus.IGNORED,
            attempts,
            processedAt: now(),
            lastError: staleMsg,
          });
          return {
            outcome: 'STALE_EVENT',
            integrationEventId: savedEvent.id,
            eventType: parsed.normalizedEventType,
            entityType: parsed.entityType,
            entityId: parsed.entityId,
            idempotencyKey: parsed.idempotencyKey,
            correlationId,
            crmDealId: null,
            crmSynced: false,
            changes: [],
            metrics: null,
            reason: staleMsg,
          };
        }
      }

      // 3. Resolve ALL owning Deals (including cross-deal multi-invoice payments!)
      const resolveAllOwningGraphs = async (params: {
        zohoInvoiceIds?: string[];
        zohoPaymentId?: string | null;
        salesOrderId?: string | null;
        referenceNumber?: string | null;
        customerId?: string | null;
      }): Promise<DealFinancialGraph[]> => {
        if (repository.findDealsByBooksIdentifiers) {
          return repository.findDealsByBooksIdentifiers(params);
        }
        const byId = new Map<string, DealFinancialGraph>();
        const allTracked = await repository.findTrackedDeals();
        const invSet = new Set((params.zohoInvoiceIds ?? []).filter(Boolean));
        for (const g of allTracked) {
          const matchesInv = g.invoices.some((i) => i.zohoInvoiceId && invSet.has(i.zohoInvoiceId));
          const matchesPay =
            Boolean(params.zohoPaymentId) &&
            g.invoices.some((i) =>
              i.paymentAllocations.some((a) => a.payment.zohoPaymentId === params.zohoPaymentId)
            );
          const matchesSo =
            Boolean(params.salesOrderId) &&
            g.deal.salesOrders.some((s) => s.zohoSalesOrderId === params.salesOrderId);
          const matchesRef =
            Boolean(params.referenceNumber) &&
            params.referenceNumber!.startsWith(`${g.deal.crmDealId}-`);
          if (matchesInv || matchesPay || matchesSo || matchesRef) {
            byId.set(g.deal.crmDealId, g);
          }
        }
        if (byId.size > 0) {
          return Array.from(byId.values()).sort((a, b) =>
            a.deal.crmDealId.localeCompare(b.deal.crmDealId)
          );
        }
        const fallback = await repository.findDealByBooksIdentifiers({
          zohoInvoiceId: params.zohoInvoiceIds?.[0],
          zohoPaymentId: params.zohoPaymentId,
          salesOrderId: params.salesOrderId,
          referenceNumber: params.referenceNumber,
          customerId: params.customerId,
        });
        return fallback ? [fallback] : [];
      };

      let owningGraphs = await resolveAllOwningGraphs({
        zohoInvoiceIds:
          parsed.entityType === 'invoice' ? [parsed.entityId] : parsed.relatedInvoiceIds,
        zohoPaymentId: parsed.entityType === 'payment' ? parsed.entityId : null,
        salesOrderId: parsed.salesOrderId,
        referenceNumber: parsed.referenceNumber,
        customerId: parsed.customerId,
      });

      let prefetchedRemoteInvoice: BooksInvoiceRecord | null | undefined;
      let prefetchedRemotePayment: BooksCustomerPaymentRecord | null | undefined;

      if (parsed.entityType === 'payment') {
        // Fetch live remote payment so cross-deal allocations are always discovered even if webhook payload omits some
        const payRes = await books.getCustomerPaymentById(parsed.entityId, { correlationId });
        prefetchedRemotePayment = payRes.data;
        const candidateInvoiceIds = Array.from(
          new Set([
            ...(prefetchedRemotePayment?.invoices.map((i) => i.invoiceId) ?? []),
            ...parsed.relatedInvoiceIds,
          ])
        );
        if (candidateInvoiceIds.length > 0) {
          const fromRemote = await resolveAllOwningGraphs({
            zohoInvoiceIds: candidateInvoiceIds,
            zohoPaymentId: parsed.entityId,
            customerId: prefetchedRemotePayment?.customerId ?? parsed.customerId,
          });
          const merged = new Map<string, DealFinancialGraph>(
            [...owningGraphs, ...fromRemote].map((g) => [g.deal.crmDealId, g])
          );
          if (merged.size < candidateInvoiceIds.length) {
            for (const invId of candidateInvoiceIds) {
              const invRes = await books.getInvoiceById(invId, { correlationId });
              if (invRes.data) {
                const foundForInv = await resolveAllOwningGraphs({
                  zohoInvoiceIds: [invRes.data.invoiceId],
                  salesOrderId: invRes.data.salesOrderId,
                  referenceNumber: invRes.data.referenceNumber,
                  customerId: invRes.data.customerId,
                });
                for (const g of foundForInv) merged.set(g.deal.crmDealId, g);
              }
            }
          }
          owningGraphs = Array.from(merged.values()).sort((a, b) =>
            a.deal.crmDealId.localeCompare(b.deal.crmDealId)
          );
        }
      } else if (owningGraphs.length === 0 && parsed.entityType === 'invoice') {
        const invRes = await books.getInvoiceById(parsed.entityId, { correlationId });
        prefetchedRemoteInvoice = invRes.data;
        if (prefetchedRemoteInvoice) {
          owningGraphs = await resolveAllOwningGraphs({
            zohoInvoiceIds: [prefetchedRemoteInvoice.invoiceId],
            salesOrderId: prefetchedRemoteInvoice.salesOrderId,
            referenceNumber: prefetchedRemoteInvoice.referenceNumber,
            customerId: prefetchedRemoteInvoice.customerId,
          });
        }
      }

      if (owningGraphs.length === 0) {
        const untrackedMsg = `No tracked CRM Deal matches Zoho Books ${parsed.entityType} ${parsed.entityId}`;
        await repository.upsertIntegrationEvent({
          idempotencyKey: parsed.idempotencyKey,
          externalEventId: parsed.externalEventId,
          eventType: parsed.normalizedEventType,
          correlationId,
          payload: parsed.payloadSnapshot as unknown as Prisma.InputJsonValue,
          status: IntegrationEventStatus.IGNORED,
          attempts,
          processedAt: now(),
          lastError: untrackedMsg,
        });
        return {
          outcome: 'IGNORED_UNTRACKED_ENTITY',
          integrationEventId: savedEvent.id,
          eventType: parsed.normalizedEventType,
          entityType: parsed.entityType,
          entityId: parsed.entityId,
          idempotencyKey: parsed.idempotencyKey,
          correlationId,
          crmDealId: null,
          crmSynced: false,
          changes: [],
          metrics: null,
          reason: untrackedMsg,
        };
      }

      const primaryGraph = owningGraphs[0];

      // 4. Never resurrect a locally DELETED invoice on delayed non-delete webhook events
      if (parsed.entityType === 'invoice') {
        const localDeletedInv = owningGraphs
          .flatMap((g) => g.invoices)
          .find((i) => i.zohoInvoiceId === parsed.entityId && i.status === InvoiceStatus.DELETED);
        if (localDeletedInv && parsed.normalizedEventType !== 'invoice.deleted') {
          const remoteCheck =
            prefetchedRemoteInvoice !== undefined
              ? prefetchedRemoteInvoice
              : (await books.getInvoiceById(parsed.entityId, { correlationId })).data;
          if (!remoteCheck) {
            const staleDeletedMsg = `Invoice ${parsed.entityId} is already deleted; ignoring delayed ${parsed.normalizedEventType} event`;
            await repository.upsertIntegrationEvent({
              idempotencyKey: parsed.idempotencyKey,
              externalEventId: parsed.externalEventId,
              eventType: parsed.normalizedEventType,
              correlationId,
              payload: parsed.payloadSnapshot as unknown as Prisma.InputJsonValue,
              status: IntegrationEventStatus.IGNORED,
              attempts,
              processedAt: now(),
              lastError: staleDeletedMsg,
            });
            return {
              outcome: 'STALE_EVENT',
              integrationEventId: savedEvent.id,
              eventType: parsed.normalizedEventType,
              entityType: parsed.entityType,
              entityId: parsed.entityId,
              idempotencyKey: parsed.idempotencyKey,
              correlationId,
              crmDealId: primaryGraph.deal.crmDealId,
              crmSynced: false,
              changes: [],
              metrics: null,
              reason: staleDeletedMsg,
            };
          }
        }
      }

      // 5. Serialize repair for ALL affected Deals under deterministic per-deal advisory lock + lease
      const organizationId = await books.getOrganizationId(correlationId);
      const allChanges: DealStateChangeSummary[] = [];
      let anyCrmSynced = false;
      let primaryDealResult: DealReconciliationResult | null = null;
      const affectedDealIds: string[] = [];

      for (const targetGraph of owningGraphs) {
        const lease = await acquireDealLeaseWithWait(targetGraph.deal.crmDealId, correlationId);
        try {
          const freshGraphs = await repository.findTrackedDeals(targetGraph.deal.crmDealId);
          const freshGraph = freshGraphs[0] ?? targetGraph;

          const dealResult = await reconcileDealGraphInternal({
            graph: freshGraph,
            focusInvoiceId: parsed.entityType === 'invoice' ? parsed.entityId : undefined,
            focusPaymentId: parsed.entityType === 'payment' ? parsed.entityId : undefined,
            dryRun: false,
            correlationId,
            organizationId,
            checkCrmDrift: false,
          });

          affectedDealIds.push(dealResult.crmDealId);
          allChanges.push(...dealResult.changes);
          if (dealResult.crmSynced) anyCrmSynced = true;
          if (!primaryDealResult) primaryDealResult = dealResult;
        } finally {
          await repository.releaseDealSyncLease(lease.lockKey, lease.leaseOwnerId).catch(() => {});
        }
      }

      await repository.upsertIntegrationEvent({
        idempotencyKey: parsed.idempotencyKey,
        externalEventId: parsed.externalEventId,
        eventType: parsed.normalizedEventType,
        correlationId,
        payload: parsed.payloadSnapshot as unknown as Prisma.InputJsonValue,
        status: IntegrationEventStatus.PROCESSED,
        attempts,
        processedAt: now(),
        lastError: null,
      });

      return {
        outcome: 'PROCESSED',
        integrationEventId: savedEvent.id,
        eventType: parsed.normalizedEventType,
        entityType: parsed.entityType,
        entityId: parsed.entityId,
        idempotencyKey: parsed.idempotencyKey,
        correlationId,
        crmDealId: primaryDealResult?.crmDealId ?? primaryGraph.deal.crmDealId,
        affectedDealIds,
        crmSynced: anyCrmSynced,
        changes: allChanges,
        metrics: primaryDealResult?.metrics ?? null,
      };
    } catch (error) {
      const safeErr =
        redactErrorMessage(error instanceof Error ? error : 'Webhook processing failed') ??
        'Webhook processing failed';
      await repository
        .upsertIntegrationEvent({
          idempotencyKey: parsed.idempotencyKey,
          externalEventId: parsed.externalEventId,
          eventType: parsed.normalizedEventType,
          correlationId,
          payload: parsed.payloadSnapshot as unknown as Prisma.InputJsonValue,
          status: IntegrationEventStatus.FAILED,
          attempts,
          lastError: safeErr,
        })
        .catch(() => {});

      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError(safeErr, 502, 'WEBHOOK_PROCESSING_FAILED');
    }
  }

  /**
   * Runs scheduled reconciliation across tracked Deals:
   * - Retries any retryable FAILED Zoho Books IntegrationEvents (live mode)
   * - Scans every tracked Deal against live Zoho Books invoices and payments
   * - Repairs missing/out-of-sync local invoices, partial/full payments, voids, deletions, reversals
   * - Updates ONLY integration-owned fields in Zoho CRM if local state changed or CRM drift is detected
   */
  async function runScheduledReconciliation(
    options: {
      crmDealId?: string;
      dryRun?: boolean;
      correlationId?: string;
      checkCrmDrift?: boolean;
    } = {}
  ): Promise<ScheduledReconciliationResult> {
    const dryRun = options.dryRun ?? true;
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const checkCrmDrift = options.checkCrmDrift ?? true;
    const currentNow = now();

    if (!dryRun) {
      const [booksQuota, crmQuota] = await Promise.all([
        quotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS),
        quotaGuard.getStatus(OAuthProvider.CRM),
      ]);
      if (booksQuota.isPaused || (checkCrmDrift && crmQuota.isPaused)) {
        return {
          evaluatedAt: currentNow.toISOString(),
          dryRun,
          correlationId,
          skippedDueToQuotaPause: true,
          retriedWebhookEvents: 0,
          dealsScanned: 0,
          dealsChanged: 0,
          crmUpdatesPerformed: 0,
          dealResults: [],
          errors: [],
        };
      }
    }

    const organizationId = await books.getOrganizationId(correlationId);
    const errors: Array<{ target: string; message: string }> = [];
    let retriedWebhookEvents = 0;

    if (!dryRun) {
      const retryable = await repository.findRetryableFailedEvents(currentNow, 25);
      for (const failedEvt of retryable) {
        const snapshot = asObject(failedEvt.payload);
        const body = asObject(snapshot?.body) ?? snapshot ?? {};
        try {
          await handleBooksWebhook({
            headers: {
              ...(failedEvt.externalEventId ? { 'x-zoho-webhook-id': failedEvt.externalEventId } : {}),
            },
            query: {},
            body,
            rawBody: JSON.stringify(body),
            correlationId: failedEvt.correlationId ?? correlationId,
            verifySignature: false,
            idempotencyKeyOverride: failedEvt.idempotencyKey,
            externalEventIdOverride: failedEvt.externalEventId,
          });
          retriedWebhookEvents += 1;
        } catch (err) {
          errors.push({
            target: `IntegrationEvent:${failedEvt.idempotencyKey}`,
            message:
              redactErrorMessage(err instanceof Error ? err : 'Webhook retry failed') ??
              'Webhook retry failed',
          });
        }
      }
    }

    const trackedGraphs = await repository.findTrackedDeals(options.crmDealId);
    const dealResults: DealReconciliationResult[] = [];

    for (const graph of trackedGraphs) {
      try {
        if (dryRun) {
          const res = await reconcileDealGraphInternal({
            graph,
            dryRun: true,
            correlationId,
            organizationId,
            checkCrmDrift,
          });
          dealResults.push(res);
        } else {
          const lease = await acquireDealLeaseWithWait(graph.deal.crmDealId, correlationId);
          try {
            const latestGraphs = await repository.findTrackedDeals(graph.deal.crmDealId);
            const latestGraph = latestGraphs[0] ?? graph;
            const res = await reconcileDealGraphInternal({
              graph: latestGraph,
              dryRun: false,
              correlationId,
              organizationId,
              checkCrmDrift,
            });
            dealResults.push(res);
          } finally {
            await repository
              .releaseDealSyncLease(lease.lockKey, lease.leaseOwnerId)
              .catch(() => {});
          }
        }
      } catch (err) {
        errors.push({
          target: `Deal:${graph.deal.crmDealId}`,
          message:
            redactErrorMessage(err instanceof Error ? err : 'Deal reconciliation failed') ??
            'Deal reconciliation failed',
        });
      }
    }

    return {
      evaluatedAt: currentNow.toISOString(),
      dryRun,
      correlationId,
      retriedWebhookEvents,
      dealsScanned: trackedGraphs.length,
      dealsChanged: dealResults.filter((r) => r.localStateChanged || r.crmDriftDetected).length,
      crmUpdatesPerformed: dealResults.filter((r) => r.crmSynced).length,
      dealResults,
      errors,
    };
  }

  return {
    handleBooksWebhook,
    runScheduledReconciliation,
  };
}

export const booksReverseSyncService = createBooksReverseSyncService();
