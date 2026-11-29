import crypto from 'node:crypto';
import {
  DealIntegrationStatus,
  InvoiceStatus,
  MilestoneInvoiceStatus,
  MilestoneType,
  OutboxEventStatus,
  Prisma,
  type Customer,
  type Deal,
  type Invoice,
  type Milestone,
  type OutboxEvent,
  type SalesOrder,
} from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { createBooksClient, type BooksInvoiceRecord } from '../books/booksClient';
import { SCHEDULED_INVOICE_EVENT_TYPE } from '../invoices/milestoneInvoiceService';

export const TARGET_RECOVERY_JOB = {
  crmDealId: '8626000000271003',
  milestoneType: MilestoneType.GO_LIVE,
  outboxId: 'cmx11vajc0004o35jelovycky',
  outboxIdempotencyKey: 'books-invoice:170000552713:8626000000271003:GO_LIVE',
  milestoneIdempotencyKey: 'milestone:170000552713:8626000000271003:GO_LIVE',
  expectedAmount: '37800.00',
  organizationId: '170000552713',
  referenceNumber: '8626000000271003-GO_LIVE',
} as const;

export type TargetRecoveryConfig = {
  crmDealId: string;
  milestoneType: MilestoneType;
  outboxId: string;
  outboxIdempotencyKey: string;
  milestoneIdempotencyKey: string;
  expectedAmount: string;
  organizationId: string;
  referenceNumber: string;
};

export interface RecoveryOutboxSnapshot {
  id: string;
  idempotencyKey: string;
  status: OutboxEventStatus;
  payloadOutcome: string | null;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  lockExpiresAt: string | null;
  processedAt: string | null;
  lastError: string | null;
}

export interface RecoveryMilestoneSnapshot {
  id: string;
  idempotencyKey: string;
  milestoneType: MilestoneType;
  amount: string;
  dueDate: string | null;
  triggerStatus: string;
  invoiceStatus: MilestoneInvoiceStatus;
  lastError: string | null;
}

export interface RecoveryInvoiceSnapshot {
  id: string;
  idempotencyKey: string;
  status: InvoiceStatus;
  zohoInvoiceId: string | null;
  zohoInvoiceNumber: string | null;
  amount: string;
  lastError: string | null;
}

export interface LoadedRecoveryRecords {
  outbox: OutboxEvent | null;
  milestone: (Milestone & {
    deal: Deal & {
      customer: Customer;
      salesOrders: SalesOrder[];
    };
  }) | null;
  invoiceByKey: Invoice | null;
  relatedInvoices: Invoice[];
}

export interface GoLiveRecoveryRepository {
  loadRecords(target: TargetRecoveryConfig): Promise<LoadedRecoveryRecords>;
  applyConditionalRecovery(params: {
    target: TargetRecoveryConfig;
    nextPayload: Prisma.InputJsonValue;
    expectedOutboxId: string;
    expectedMilestoneId: string;
    expectedFailedInvoiceId: string;
    validateInsideTx: (records: LoadedRecoveryRecords) => string | null;
  }): Promise<{
    applied: boolean;
    alreadyRecovered?: boolean;
    abortReason?: string;
    before: LoadedRecoveryRecords;
    after: LoadedRecoveryRecords;
  }>;
}

function asRecord(raw: Prisma.JsonValue | null | undefined): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function decimalMatchesExpected(value: Prisma.Decimal, expected: string): boolean {
  return new Prisma.Decimal(value.toString()).equals(new Prisma.Decimal(expected));
}

function snapshotOutbox(outbox: OutboxEvent): RecoveryOutboxSnapshot {
  const payload = asRecord(outbox.payload);
  return {
    id: outbox.id,
    idempotencyKey: outbox.idempotencyKey,
    status: outbox.status,
    payloadOutcome: typeof payload?.outcome === 'string' ? payload.outcome : null,
    attempts: outbox.attempts,
    maxAttempts: outbox.maxAttempts,
    nextRetryAt: outbox.nextRetryAt ? outbox.nextRetryAt.toISOString() : null,
    lockedBy: outbox.lockedBy,
    lockedAt: outbox.lockedAt ? outbox.lockedAt.toISOString() : null,
    lockExpiresAt: outbox.lockExpiresAt ? outbox.lockExpiresAt.toISOString() : null,
    processedAt: outbox.processedAt ? outbox.processedAt.toISOString() : null,
    lastError: outbox.lastError,
  };
}

function snapshotMilestone(milestone: Milestone): RecoveryMilestoneSnapshot {
  return {
    id: milestone.id,
    idempotencyKey: milestone.idempotencyKey,
    milestoneType: milestone.milestoneType,
    amount: milestone.amount.toFixed(2),
    dueDate: milestone.dueDate ? milestone.dueDate.toISOString() : null,
    triggerStatus: milestone.triggerStatus,
    invoiceStatus: milestone.invoiceStatus,
    lastError: milestone.lastError,
  };
}

function snapshotInvoice(invoice: Invoice | null): RecoveryInvoiceSnapshot | null {
  if (!invoice) return null;
  return {
    id: invoice.id,
    idempotencyKey: invoice.idempotencyKey,
    status: invoice.status,
    zohoInvoiceId: invoice.zohoInvoiceId,
    zohoInvoiceNumber: invoice.zohoInvoiceNumber,
    amount: invoice.amount.toFixed(2),
    lastError: invoice.lastError,
  };
}

async function fetchRecoveryRecordsWithClient(
  db: Prisma.TransactionClient | typeof prisma,
  target: TargetRecoveryConfig
): Promise<LoadedRecoveryRecords> {
  const outbox = await db.outboxEvent.findFirst({
    where: {
      OR: [
        { id: target.outboxId },
        { idempotencyKey: target.outboxIdempotencyKey },
      ],
    },
  });

  const milestone = await db.milestone.findUnique({
    where: { idempotencyKey: target.milestoneIdempotencyKey },
    include: {
      deal: {
        include: {
          customer: true,
          salesOrders: true,
        },
      },
    },
  });

  const invoiceByKey = await db.invoice.findUnique({
    where: { idempotencyKey: target.outboxIdempotencyKey },
  });

  const relatedInvoices = milestone
    ? await db.invoice.findMany({
        where: {
          OR: [
            { milestoneId: milestone.id },
            { idempotencyKey: target.outboxIdempotencyKey },
          ],
        },
      })
    : invoiceByKey
      ? [invoiceByKey]
      : [];

  return {
    outbox,
    milestone,
    invoiceByKey,
    relatedInvoices,
  };
}

export const prismaGoLiveRecoveryRepository: GoLiveRecoveryRepository = {
  loadRecords(target) {
    return fetchRecoveryRecordsWithClient(prisma, target);
  },

  async applyConditionalRecovery(params) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_milestone_invoice'::text), hashtext(${params.target.outboxIdempotencyKey}::text))`;

      const before = await fetchRecoveryRecordsWithClient(tx, params.target);
      const validationError = params.validateInsideTx(before);
      if (validationError === '__ALREADY_RECOVERED__') {
        return {
          applied: false,
          alreadyRecovered: true,
          before,
          after: before,
        };
      }
      if (validationError) {
        return {
          applied: false,
          abortReason: validationError,
          before,
          after: before,
        };
      }

      const outboxUpdate = await tx.outboxEvent.updateMany({
        where: {
          id: params.expectedOutboxId,
          idempotencyKey: params.target.outboxIdempotencyKey,
          status: OutboxEventStatus.FAILED,
        },
        data: {
          status: OutboxEventStatus.PENDING,
          payload: params.nextPayload,
          lockedAt: null,
          lockedBy: null,
          lockExpiresAt: null,
          processedAt: null,
          lastError: null,
        },
      });

      if (outboxUpdate.count !== 1) {
        throw new Error(
          `Conditional OutboxEvent update failed (expected count=1, got ${outboxUpdate.count})`
        );
      }

      const milestoneUpdate = await tx.milestone.updateMany({
        where: {
          id: params.expectedMilestoneId,
          idempotencyKey: params.target.milestoneIdempotencyKey,
          invoiceStatus: MilestoneInvoiceStatus.FAILED,
        },
        data: {
          invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
          lastError: null,
        },
      });

      if (milestoneUpdate.count !== 1) {
        throw new Error(
          `Conditional Milestone update failed (expected count=1, got ${milestoneUpdate.count})`
        );
      }

      // Guard failed local invoice still has no zohoInvoiceId at commit time
      const invStillUnlinked = await tx.invoice.findFirst({
        where: {
          id: params.expectedFailedInvoiceId,
          idempotencyKey: params.target.outboxIdempotencyKey,
          zohoInvoiceId: null,
        },
      });
      if (!invStillUnlinked) {
        throw new Error(
          `Failed local Invoice ${params.expectedFailedInvoiceId} changed unexpectedly before commit`
        );
      }

      const after = await fetchRecoveryRecordsWithClient(tx, params.target);
      return {
        applied: true,
        before,
        after,
      };
    });
  },
};

export interface GoLiveRecoveryReport {
  mode: 'DRY_RUN' | 'EXECUTED';
  outcome:
    | 'DRY_RUN_RECOVERY_PLANNED'
    | 'RECOVERED'
    | 'ALREADY_RECOVERED'
    | 'ABORTED_VALIDATION'
    | 'ABORTED_EXISTING_ZOHO_INVOICE'
    | 'ABORTED_BOOKS_VERIFICATION_FAILED'
    | 'ABORTED_UNEXPECTED_STATE';
  changed: boolean;
  correlationId: string;
  target: TargetRecoveryConfig;
  verified: {
    dealId: string | null;
    salesOrderId: string | null;
    zohoSalesOrderId: string | null;
    zohoContactId: string | null;
    milestoneId: string | null;
    failedInvoiceId: string | null;
    booksOrganizationId: string | null;
    booksInvoicesCheckedByReference: number;
    booksInvoicesCheckedBySalesOrder: number;
  };
  changedIds: {
    outboxEventId: string | null;
    milestoneId: string | null;
  };
  before: {
    outbox: RecoveryOutboxSnapshot | null;
    milestone: RecoveryMilestoneSnapshot | null;
    invoice: RecoveryInvoiceSnapshot | null;
  };
  after: {
    outbox: RecoveryOutboxSnapshot | null;
    milestone: RecoveryMilestoneSnapshot | null;
    invoice: RecoveryInvoiceSnapshot | null;
  };
  abortReason?: string;
}

export type GoLiveRecoveryBooksClient = Pick<
  ReturnType<typeof createBooksClient>,
  'getOrganizationId' | 'listInvoices' | 'getInvoiceById'
>;

const INVOICE_LIST_PER_PAGE = 200;
const INVOICE_LIST_MAX_PAGES = 20;

async function listAllInvoicesPaginated(
  books: GoLiveRecoveryBooksClient,
  filters: { referenceNumber?: string; salesOrderId?: string },
  correlationId: string
): Promise<BooksInvoiceRecord[]> {
  const all: BooksInvoiceRecord[] = [];
  for (let page = 1; page <= INVOICE_LIST_MAX_PAGES; page += 1) {
    const res = await books.listInvoices(
      { ...filters, perPage: INVOICE_LIST_PER_PAGE, page },
      { correlationId }
    );
    all.push(...res.data);

    const more = res.hasMorePage === true || res.data.length >= INVOICE_LIST_PER_PAGE;
    if (!more) {
      return all;
    }
  }

  throw new Error(
    `Zoho Books invoices pagination exceeded ${INVOICE_LIST_MAX_PAGES} pages (${INVOICE_LIST_PER_PAGE}/page); aborting rather than truncating verification`
  );
}

type InvoiceClassification =
  | { kind: 'ALLOWED_SIGNING_ON_TARGET_SO'; invoice: BooksInvoiceRecord }
  | { kind: 'UNRELATED_OTHER_SALES_ORDER'; invoice: BooksInvoiceRecord }
  | { kind: 'EXISTING_ZOHO_INVOICE'; invoice: BooksInvoiceRecord; reason: string }
  | { kind: 'INSUFFICIENT_LINKAGE'; invoice: BooksInvoiceRecord; reason: string };

async function resolveAndClassifyBooksInvoice(params: {
  rawInvoice: BooksInvoiceRecord;
  books: GoLiveRecoveryBooksClient;
  target: TargetRecoveryConfig;
  targetSalesOrderId: string;
  correlationId: string;
}): Promise<InvoiceClassification> {
  let resolved = params.rawInvoice;
  if (!resolved.invoiceId) {
    return {
      kind: 'INSUFFICIENT_LINKAGE',
      invoice: resolved,
      reason: 'Zoho Books returned an invoice summary without an invoice_id.',
    };
  }

  // Exact target GO_LIVE reference check does not wait for SO enrichment
  if (resolved.referenceNumber === params.target.referenceNumber) {
    return {
      kind: 'EXISTING_ZOHO_INVOICE',
      invoice: resolved,
      reason: `${resolved.invoiceNumber ?? resolved.invoiceId} (id=${resolved.invoiceId}, ref=${resolved.referenceNumber}, salesorder_id=${resolved.salesOrderId ?? 'null'}, status=${resolved.status ?? 'unknown'})`,
    };
  }

  // Zoho Books /invoices list responses may omit salesorder_id or reference_number;
  // fetch the authoritative invoice detail whenever either linkage field is absent.
  if (!resolved.salesOrderId || !resolved.referenceNumber) {
    const detailRes = await params.books.getInvoiceById(resolved.invoiceId, {
      correlationId: params.correlationId,
    });
    if (!detailRes.data) {
      return {
        kind: 'INSUFFICIENT_LINKAGE',
        invoice: resolved,
        reason: `Invoice ${resolved.invoiceNumber ?? resolved.invoiceId} (id=${resolved.invoiceId}) returned null from Zoho detail lookup.`,
      };
    }
    resolved = detailRes.data;
  }

  if (resolved.referenceNumber === params.target.referenceNumber) {
    return {
      kind: 'EXISTING_ZOHO_INVOICE',
      invoice: resolved,
      reason: `${resolved.invoiceNumber ?? resolved.invoiceId} (id=${resolved.invoiceId}, ref=${resolved.referenceNumber}, salesorder_id=${resolved.salesOrderId ?? 'null'}, status=${resolved.status ?? 'unknown'})`,
    };
  }

  if (!resolved.salesOrderId || !resolved.referenceNumber) {
    return {
      kind: 'INSUFFICIENT_LINKAGE',
      invoice: resolved,
      reason: `Invoice ${resolved.invoiceNumber ?? resolved.invoiceId} (id=${resolved.invoiceId}) is missing salesorder_id (${resolved.salesOrderId ?? 'null'}) or reference_number (${resolved.referenceNumber ?? 'null'}) even after detail lookup; refusing to guess.`,
    };
  }

  const expectedSigningRef = `${params.target.crmDealId}-SIGNING`;
  if (resolved.salesOrderId === params.targetSalesOrderId) {
    if (resolved.referenceNumber === expectedSigningRef) {
      return { kind: 'ALLOWED_SIGNING_ON_TARGET_SO', invoice: resolved };
    }
    return {
      kind: 'EXISTING_ZOHO_INVOICE',
      invoice: resolved,
      reason: `${resolved.invoiceNumber ?? resolved.invoiceId} (id=${resolved.invoiceId}, ref=${resolved.referenceNumber}, salesorder_id=${resolved.salesOrderId}, status=${resolved.status ?? 'unknown'})`,
    };
  }

  if (resolved.referenceNumber.startsWith(`${params.target.crmDealId}-`)) {
    return {
      kind: 'INSUFFICIENT_LINKAGE',
      invoice: resolved,
      reason: `Invoice ${resolved.invoiceNumber ?? resolved.invoiceId} (id=${resolved.invoiceId}) carries target deal reference ${resolved.referenceNumber} under unexpected salesorder_id=${resolved.salesOrderId} (expected ${params.targetSalesOrderId}).`,
    };
  }

  return { kind: 'UNRELATED_OTHER_SALES_ORDER', invoice: resolved };
}

function isAlreadyRecoveredState(
  records: LoadedRecoveryRecords,
  target: TargetRecoveryConfig
): boolean {
  const { outbox, milestone, invoiceByKey, relatedInvoices } = records;
  if (!outbox || !milestone || !invoiceByKey) return false;
  if (relatedInvoices.some((inv) => Boolean(inv.zohoInvoiceId))) return false;
  const payload = asRecord(outbox.payload);
  return (
    outbox.id === target.outboxId &&
    outbox.idempotencyKey === target.outboxIdempotencyKey &&
    outbox.status === OutboxEventStatus.PENDING &&
    payload?.outcome === 'SCHEDULED' &&
    outbox.lockedBy === null &&
    outbox.lockedAt === null &&
    outbox.lockExpiresAt === null &&
    outbox.processedAt === null &&
    outbox.lastError === null &&
    milestone.idempotencyKey === target.milestoneIdempotencyKey &&
    milestone.invoiceStatus === MilestoneInvoiceStatus.NOT_INVOICED &&
    milestone.lastError === null &&
    invoiceByKey.zohoInvoiceId === null
  );
}

function validatePreRecoveryState(
  records: LoadedRecoveryRecords,
  target: TargetRecoveryConfig
): { ok: true; nextPayload: Prisma.InputJsonValue; failedInvoice: Invoice; salesOrder: SalesOrder }
  | { ok: false; kind: 'ALREADY_RECOVERED' | 'VALIDATION' | 'UNEXPECTED_STATE'; reason: string } {
  const { outbox, milestone, invoiceByKey, relatedInvoices } = records;

  if (!outbox) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `OutboxEvent ${target.outboxId} / ${target.outboxIdempotencyKey} was not found.`,
    };
  }
  if (outbox.id !== target.outboxId || outbox.idempotencyKey !== target.outboxIdempotencyKey) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `OutboxEvent mismatch: found id=${outbox.id}, key=${outbox.idempotencyKey}; expected id=${target.outboxId}, key=${target.outboxIdempotencyKey}.`,
    };
  }
  if (outbox.eventType !== SCHEDULED_INVOICE_EVENT_TYPE || outbox.aggregateType !== 'Milestone') {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `Unexpected OutboxEvent type/aggregateType: ${outbox.eventType} / ${outbox.aggregateType}.`,
    };
  }

  if (!milestone) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `Milestone ${target.milestoneIdempotencyKey} was not found.`,
    };
  }
  if (
    milestone.id !== outbox.aggregateId ||
    milestone.milestoneType !== target.milestoneType ||
    milestone.idempotencyKey !== target.milestoneIdempotencyKey
  ) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `Milestone mismatch: id=${milestone.id} (outbox.aggregateId=${outbox.aggregateId}), type=${milestone.milestoneType}, key=${milestone.idempotencyKey}.`,
    };
  }
  if (!decimalMatchesExpected(milestone.amount, target.expectedAmount)) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `Milestone amount mismatch: got ${milestone.amount.toFixed(2)}, expected ${target.expectedAmount}.`,
    };
  }
  if (!milestone.dueDate) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: 'GO_LIVE milestone is missing original dueDate.',
    };
  }

  const deal = milestone.deal;
  if (deal.crmDealId !== target.crmDealId) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `Deal CRM ID mismatch: got ${deal.crmDealId}, expected ${target.crmDealId}.`,
    };
  }
  if (deal.integrationStatus !== DealIntegrationStatus.SYNCED) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `Deal ${deal.crmDealId} integrationStatus is ${deal.integrationStatus}, expected SYNCED.`,
    };
  }
  if (!deal.customer.zohoContactId) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `Deal ${deal.crmDealId} customer is missing zohoContactId.`,
    };
  }

  const salesOrder = deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId)) ?? null;
  if (!salesOrder?.zohoSalesOrderId) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `Deal ${deal.crmDealId} has no synced Zoho Sales Order ID.`,
    };
  }

  const payload = asRecord(outbox.payload);
  if (
    !payload ||
    payload.crmDealId !== target.crmDealId ||
    payload.milestoneType !== target.milestoneType ||
    payload.organizationId !== target.organizationId ||
    payload.idempotencyKey !== target.outboxIdempotencyKey ||
    payload.milestoneId !== milestone.id ||
    payload.zohoSalesOrderId !== salesOrder.zohoSalesOrderId
  ) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: 'OutboxEvent payload metadata does not match expected deal, milestone, SO, or organization.',
    };
  }
  if (
    typeof payload.expectedAmount === 'string' &&
    !decimalMatchesExpected(new Prisma.Decimal(payload.expectedAmount), target.expectedAmount)
  ) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `OutboxEvent payload expectedAmount mismatch: got ${payload.expectedAmount}, expected ${target.expectedAmount}.`,
    };
  }

  const invWithZohoId = relatedInvoices.find((inv) => Boolean(inv.zohoInvoiceId));
  if (invWithZohoId) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `Related local Invoice ${invWithZohoId.id} already has zohoInvoiceId=${invWithZohoId.zohoInvoiceId}.`,
    };
  }

  if (!invoiceByKey) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `Failed local Invoice ${target.outboxIdempotencyKey} was not found.`,
    };
  }
  if (
    invoiceByKey.milestoneId !== milestone.id ||
    invoiceByKey.salesOrderId !== salesOrder.id ||
    !decimalMatchesExpected(invoiceByKey.amount, target.expectedAmount)
  ) {
    return {
      ok: false,
      kind: 'VALIDATION',
      reason: `Local Invoice ${invoiceByKey.id} does not match expected milestone, Sales Order, or amount ${target.expectedAmount}.`,
    };
  }

  if (isAlreadyRecoveredState(records, target)) {
    return {
      ok: false,
      kind: 'ALREADY_RECOVERED',
      reason: 'Target outbox and milestone are already in retryable SCHEDULED / NOT_INVOICED state.',
    };
  }

  if (outbox.status !== OutboxEventStatus.FAILED) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `OutboxEvent ${outbox.id} status is ${outbox.status}, expected FAILED.`,
    };
  }
  if (payload.outcome !== 'FAILED' && payload.outcome !== 'BLOCKED') {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `OutboxEvent payload outcome is "${String(payload.outcome)}", expected FAILED or BLOCKED.`,
    };
  }
  if (milestone.invoiceStatus !== MilestoneInvoiceStatus.FAILED) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `Milestone ${milestone.id} invoiceStatus is ${milestone.invoiceStatus}, expected FAILED.`,
    };
  }
  if (invoiceByKey.status !== InvoiceStatus.FAILED) {
    return {
      ok: false,
      kind: 'UNEXPECTED_STATE',
      reason: `Local Invoice ${invoiceByKey.id} status is ${invoiceByKey.status}, expected FAILED.`,
    };
  }

  const nextPayload: Prisma.InputJsonValue = {
    ...payload,
    outcome: 'SCHEDULED',
  } as Prisma.InputJsonValue;

  return {
    ok: true,
    nextPayload,
    failedInvoice: invoiceByKey,
    salesOrder,
  };
}

function buildAbortedReport(params: {
  dryRun: boolean;
  outcome:
    | 'ABORTED_VALIDATION'
    | 'ABORTED_EXISTING_ZOHO_INVOICE'
    | 'ABORTED_BOOKS_VERIFICATION_FAILED'
    | 'ABORTED_UNEXPECTED_STATE';
  correlationId: string;
  target: TargetRecoveryConfig;
  records: LoadedRecoveryRecords;
  booksOrgId: string | null;
  refChecked: number;
  soChecked: number;
  reason: string;
}): GoLiveRecoveryReport {
  const { outbox, milestone, invoiceByKey } = params.records;
  const salesOrder = milestone?.deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId)) ?? null;
  const beforeSnap = {
    outbox: outbox ? snapshotOutbox(outbox) : null,
    milestone: milestone ? snapshotMilestone(milestone) : null,
    invoice: snapshotInvoice(invoiceByKey),
  };

  return {
    mode: params.dryRun ? 'DRY_RUN' : 'EXECUTED',
    outcome: params.outcome,
    changed: false,
    correlationId: params.correlationId,
    target: params.target,
    verified: {
      dealId: milestone?.deal.id ?? null,
      salesOrderId: salesOrder?.id ?? null,
      zohoSalesOrderId: salesOrder?.zohoSalesOrderId ?? null,
      zohoContactId: milestone?.deal.customer.zohoContactId ?? null,
      milestoneId: milestone?.id ?? null,
      failedInvoiceId: invoiceByKey?.id ?? null,
      booksOrganizationId: params.booksOrgId,
      booksInvoicesCheckedByReference: params.refChecked,
      booksInvoicesCheckedBySalesOrder: params.soChecked,
    },
    changedIds: {
      outboxEventId: null,
      milestoneId: null,
    },
    before: beforeSnap,
    after: beforeSnap,
    abortReason: params.reason,
  };
}

export function createGoLiveOutboxRecoveryRunner(
  deps: {
    repository?: GoLiveRecoveryRepository;
    books?: GoLiveRecoveryBooksClient;
    target?: TargetRecoveryConfig;
  } = {}
) {
  const repository = deps.repository ?? prismaGoLiveRecoveryRepository;
  const books = deps.books ?? createBooksClient();
  const target: TargetRecoveryConfig = deps.target ?? { ...TARGET_RECOVERY_JOB };

  return {
    async run(options: { execute?: boolean; correlationId?: string } = {}): Promise<GoLiveRecoveryReport> {
      const dryRun = !options.execute;
      const correlationId = options.correlationId ?? crypto.randomUUID();

      const initialRecords = await repository.loadRecords(target);
      const initialCheck = validatePreRecoveryState(initialRecords, target);

      if (!initialCheck.ok && initialCheck.kind !== 'ALREADY_RECOVERED') {
        return buildAbortedReport({
          dryRun,
          outcome:
            initialCheck.kind === 'VALIDATION'
              ? 'ABORTED_VALIDATION'
              : 'ABORTED_UNEXPECTED_STATE',
          correlationId,
          target,
          records: initialRecords,
          booksOrgId: null,
          refChecked: 0,
          soChecked: 0,
          reason: initialCheck.reason,
        });
      }

      const milestone = initialRecords.milestone!;
      const salesOrder = milestone.deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId))!;
      const failedInvoice = initialRecords.invoiceByKey!;

      // Always verify live Zoho Books state before either dry-run plan or DB reset
      let booksOrgId: string | null = null;
      let refInvoices: BooksInvoiceRecord[] = [];
      let soInvoices: BooksInvoiceRecord[] = [];

      try {
        booksOrgId = await books.getOrganizationId(correlationId);
        if (booksOrgId !== target.organizationId) {
          return buildAbortedReport({
            dryRun,
            outcome: 'ABORTED_VALIDATION',
            correlationId,
            target,
            records: initialRecords,
            booksOrgId,
            refChecked: 0,
            soChecked: 0,
            reason: `Zoho Books organization mismatch: got ${booksOrgId}, expected ${target.organizationId}.`,
          });
        }

        const [byRefAll, bySoAll] = await Promise.all([
          listAllInvoicesPaginated(
            books,
            { referenceNumber: target.referenceNumber },
            correlationId
          ),
          listAllInvoicesPaginated(
            books,
            { salesOrderId: salesOrder.zohoSalesOrderId! },
            correlationId
          ),
        ]);
        refInvoices = byRefAll;
        soInvoices = bySoAll;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return buildAbortedReport({
          dryRun,
          outcome: 'ABORTED_BOOKS_VERIFICATION_FAILED',
          correlationId,
          target,
          records: initialRecords,
          booksOrgId,
          refChecked: refInvoices.length,
          soChecked: soInvoices.length,
          reason: `Unable to reliably verify Zoho Books invoices before recovery: ${msg}`,
        });
      }

      const combinedMap = new Map<string, BooksInvoiceRecord>();
      for (const inv of [...refInvoices, ...soInvoices]) {
        const key = inv.invoiceId || `missing-id:${combinedMap.size}`;
        combinedMap.set(key, inv);
      }

      const duplicateReasons: string[] = [];
      const linkageFailureReasons: string[] = [];

      try {
        for (const rawInvoice of combinedMap.values()) {
          const classified = await resolveAndClassifyBooksInvoice({
            rawInvoice,
            books,
            target,
            targetSalesOrderId: salesOrder.zohoSalesOrderId!,
            correlationId,
          });
          if (classified.kind === 'EXISTING_ZOHO_INVOICE') {
            duplicateReasons.push(classified.reason);
          } else if (classified.kind === 'INSUFFICIENT_LINKAGE') {
            linkageFailureReasons.push(classified.reason);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return buildAbortedReport({
          dryRun,
          outcome: 'ABORTED_BOOKS_VERIFICATION_FAILED',
          correlationId,
          target,
          records: initialRecords,
          booksOrgId,
          refChecked: refInvoices.length,
          soChecked: soInvoices.length,
          reason: `Unable to reliably verify Zoho Books invoice linkage details: ${msg}`,
        });
      }

      if (duplicateReasons.length > 0) {
        return buildAbortedReport({
          dryRun,
          outcome: 'ABORTED_EXISTING_ZOHO_INVOICE',
          correlationId,
          target,
          records: initialRecords,
          booksOrgId,
          refChecked: refInvoices.length,
          soChecked: soInvoices.length,
          reason: `Existing Zoho Books invoice(s) already detected for milestone/Sales Order: ${duplicateReasons.join('; ')}`,
        });
      }

      if (linkageFailureReasons.length > 0) {
        return buildAbortedReport({
          dryRun,
          outcome: 'ABORTED_BOOKS_VERIFICATION_FAILED',
          correlationId,
          target,
          records: initialRecords,
          booksOrgId,
          refChecked: refInvoices.length,
          soChecked: soInvoices.length,
          reason: `Ambiguous or incomplete Zoho Books invoice linkage: ${linkageFailureReasons.join('; ')}`,
        });
      }

      const beforeSnap = {
        outbox: snapshotOutbox(initialRecords.outbox!),
        milestone: snapshotMilestone(milestone),
        invoice: snapshotInvoice(failedInvoice),
      };

      if (!initialCheck.ok && initialCheck.kind === 'ALREADY_RECOVERED') {
        return {
          mode: dryRun ? 'DRY_RUN' : 'EXECUTED',
          outcome: 'ALREADY_RECOVERED',
          changed: false,
          correlationId,
          target,
          verified: {
            dealId: milestone.deal.id,
            salesOrderId: salesOrder.id,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: milestone.deal.customer.zohoContactId,
            milestoneId: milestone.id,
            failedInvoiceId: failedInvoice.id,
            booksOrganizationId: booksOrgId,
            booksInvoicesCheckedByReference: refInvoices.length,
            booksInvoicesCheckedBySalesOrder: soInvoices.length,
          },
          changedIds: {
            outboxEventId: null,
            milestoneId: null,
          },
          before: beforeSnap,
          after: beforeSnap,
        };
      }

      if (dryRun) {
        return {
          mode: 'DRY_RUN',
          outcome: 'DRY_RUN_RECOVERY_PLANNED',
          changed: false,
          correlationId,
          target,
          verified: {
            dealId: milestone.deal.id,
            salesOrderId: salesOrder.id,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: milestone.deal.customer.zohoContactId,
            milestoneId: milestone.id,
            failedInvoiceId: failedInvoice.id,
            booksOrganizationId: booksOrgId,
            booksInvoicesCheckedByReference: refInvoices.length,
            booksInvoicesCheckedBySalesOrder: soInvoices.length,
          },
          changedIds: {
            outboxEventId: null,
            milestoneId: null,
          },
          before: beforeSnap,
          after: {
            outbox: {
              ...beforeSnap.outbox,
              status: OutboxEventStatus.PENDING,
              payloadOutcome: 'SCHEDULED',
              lockedBy: null,
              lockedAt: null,
              lockExpiresAt: null,
              processedAt: null,
              lastError: null,
            },
            milestone: {
              ...beforeSnap.milestone,
              invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
              lastError: null,
            },
            invoice: beforeSnap.invoice,
          },
        };
      }

      const txResult = await repository.applyConditionalRecovery({
        target,
        nextPayload: (initialCheck as { ok: true; nextPayload: Prisma.InputJsonValue }).nextPayload,
        expectedOutboxId: target.outboxId,
        expectedMilestoneId: milestone.id,
        expectedFailedInvoiceId: failedInvoice.id,
        validateInsideTx: (txRecords) => {
          const check = validatePreRecoveryState(txRecords, target);
          if (check.ok) return null;
          if (check.kind === 'ALREADY_RECOVERED') return '__ALREADY_RECOVERED__';
          return check.reason;
        },
      });

      if (txResult.alreadyRecovered) {
        const snap = {
          outbox: txResult.after.outbox ? snapshotOutbox(txResult.after.outbox) : null,
          milestone: txResult.after.milestone ? snapshotMilestone(txResult.after.milestone) : null,
          invoice: snapshotInvoice(txResult.after.invoiceByKey),
        };
        return {
          mode: 'EXECUTED',
          outcome: 'ALREADY_RECOVERED',
          changed: false,
          correlationId,
          target,
          verified: {
            dealId: milestone.deal.id,
            salesOrderId: salesOrder.id,
            zohoSalesOrderId: salesOrder.zohoSalesOrderId,
            zohoContactId: milestone.deal.customer.zohoContactId,
            milestoneId: milestone.id,
            failedInvoiceId: failedInvoice.id,
            booksOrganizationId: booksOrgId,
            booksInvoicesCheckedByReference: refInvoices.length,
            booksInvoicesCheckedBySalesOrder: soInvoices.length,
          },
          changedIds: {
            outboxEventId: null,
            milestoneId: null,
          },
          before: snap,
          after: snap,
        };
      }

      if (!txResult.applied) {
        return buildAbortedReport({
          dryRun: false,
          outcome: 'ABORTED_UNEXPECTED_STATE',
          correlationId,
          target,
          records: txResult.before,
          booksOrgId,
          refChecked: refInvoices.length,
          soChecked: soInvoices.length,
          reason: txResult.abortReason ?? 'Recovery aborted during transaction validation.',
        });
      }

      return {
        mode: 'EXECUTED',
        outcome: 'RECOVERED',
        changed: true,
        correlationId,
        target,
        verified: {
          dealId: milestone.deal.id,
          salesOrderId: salesOrder.id,
          zohoSalesOrderId: salesOrder.zohoSalesOrderId,
          zohoContactId: milestone.deal.customer.zohoContactId,
          milestoneId: milestone.id,
          failedInvoiceId: failedInvoice.id,
          booksOrganizationId: booksOrgId,
          booksInvoicesCheckedByReference: refInvoices.length,
          booksInvoicesCheckedBySalesOrder: soInvoices.length,
        },
        changedIds: {
          outboxEventId: txResult.after.outbox!.id,
          milestoneId: txResult.after.milestone!.id,
        },
        before: {
          outbox: snapshotOutbox(txResult.before.outbox!),
          milestone: snapshotMilestone(txResult.before.milestone!),
          invoice: snapshotInvoice(txResult.before.invoiceByKey),
        },
        after: {
          outbox: snapshotOutbox(txResult.after.outbox!),
          milestone: snapshotMilestone(txResult.after.milestone!),
          invoice: snapshotInvoice(txResult.after.invoiceByKey),
        },
      };
    },
  };
}

export const goLiveOutboxRecoveryRunner = createGoLiveOutboxRecoveryRunner();
