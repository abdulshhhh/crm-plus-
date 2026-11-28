import crypto from 'node:crypto';
import { OAuthProvider, OutboxEventStatus, type OutboxEvent } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage } from '../../lib/redaction';
import { zohoQuotaGuard, type ZohoQuotaGuard } from '../../lib/zohoQuotaGuard';
import { customerSyncService } from '../customers/customerSyncService';
import {
  milestoneInvoiceService,
  type MilestoneKind,
} from '../invoices/milestoneInvoiceService';
import { paymentSyncService } from '../payments/paymentSyncService';
import { salesOrderSyncService } from '../salesOrders/salesOrderSyncService';

const FORWARD_OUTBOX_EVENT_TYPES = [
  'ZOHO_BOOKS_CUSTOMER_SYNC',
  'ZOHO_BOOKS_SALES_ORDER_CREATE',
  'ZOHO_BOOKS_MILESTONE_INVOICE_ISSUE',
  'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED',
  'ZOHO_BOOKS_CUSTOMER_PAYMENT_CREATE',
] as const;

export interface UnknownOutboxCandidate extends OutboxEvent {}

export interface OutboxRecoveryItemResult {
  idempotencyKey: string;
  eventType: string;
  outcome: string;
}

export interface OutboxRecoverySummary {
  evaluatedAt: string;
  correlationId: string;
  skippedDueToQuotaPause: boolean;
  scannedCount: number;
  recoveredCount: number;
  stillUnknownCount: number;
  results: OutboxRecoveryItemResult[];
  errors: Array<{ idempotencyKey: string; message: string }>;
}

export interface OutboxRecoveryDeps {
  findUnknownOutboxCandidates: (now: Date, limit: number) => Promise<OutboxEvent[]>;
  quotaGuard: Pick<ZohoQuotaGuard, 'getStatus'>;
  reconcileCustomer: (params: {
    crmAccountId: string;
    crmContactId?: string | null;
    correlationId: string;
  }) => Promise<{ outcome: string }>;
  reconcileSalesOrder: (params: {
    crmDealId: string;
    taxMode?: 'NATIVE_UAE_VAT' | 'DEMO_SIMULATED_VAT';
    correlationId: string;
  }) => Promise<{ outcome: string }>;
  reconcileMilestoneInvoice: (params: {
    crmDealId: string;
    milestoneType: MilestoneKind;
    allowEarlyExecution?: boolean;
    correlationId: string;
  }) => Promise<{ outcome: string }>;
  reconcilePayment: (params: {
    crmDealId: string;
    zohoInvoiceId: string;
    amount: string;
    paymentSequence?: number;
    correlationId: string;
  }) => Promise<{ outcome: string }>;
  now?: () => Date;
}

function asObj(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

export async function findPrismaUnknownOutboxCandidates(
  now: Date,
  limit: number
): Promise<OutboxEvent[]> {
  const pendingRows = await prisma.outboxEvent.findMany({
    where: {
      status: OutboxEventStatus.PENDING,
      eventType: { in: [...FORWARD_OUTBOX_EVENT_TYPES] },
      OR: [{ lockExpiresAt: null }, { lockExpiresAt: { lte: now } }],
    },
    orderBy: { updatedAt: 'asc' },
    take: limit * 3,
  });

  return pendingRows
    .filter((row) => {
      if (row.attempts >= row.maxAttempts) return false;
      const payload = asObj(row.payload);
      return payload?.outcome === 'UNKNOWN';
    })
    .slice(0, limit);
}

/**
 * Discovers unresolved forward-sync `UNKNOWN` OutboxEvent rows and invokes each domain
 * service's reconcile-only path under advisory lock. Never issues duplicate POST mutations.
 */
export function createOutboxRecoveryService(
  deps: Partial<OutboxRecoveryDeps> = {}
) {
  const findCandidates = deps.findUnknownOutboxCandidates ?? findPrismaUnknownOutboxCandidates;
  const quotaGuard = deps.quotaGuard ?? zohoQuotaGuard;
  const now = deps.now ?? (() => new Date());

  const reconcileCustomer =
    deps.reconcileCustomer ??
    ((params) => customerSyncService.syncCustomer({ ...params, dryRun: false }));
  const reconcileSalesOrder =
    deps.reconcileSalesOrder ??
    ((params) => salesOrderSyncService.syncSalesOrder({ ...params, dryRun: false }));
  const reconcileMilestoneInvoice =
    deps.reconcileMilestoneInvoice ??
    ((params) => milestoneInvoiceService.issueMilestoneInvoice({ ...params, dryRun: false }));
  const reconcilePayment =
    deps.reconcilePayment ??
    ((params) => paymentSyncService.recordInvoicePayment({ ...params, dryRun: false }));

  async function recoverUnknownOutboxJobs(
    options: { limit?: number; correlationId?: string } = {}
  ): Promise<OutboxRecoverySummary> {
    const currentNow = now();
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const limit = options.limit ?? 20;

    const booksQuota = await quotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS);
    if (booksQuota.isPaused) {
      return {
        evaluatedAt: currentNow.toISOString(),
        correlationId,
        skippedDueToQuotaPause: true,
        scannedCount: 0,
        recoveredCount: 0,
        stillUnknownCount: 0,
        results: [],
        errors: [],
      };
    }

    const candidates = await findCandidates(currentNow, limit);
    const results: OutboxRecoveryItemResult[] = [];
    const errors: Array<{ idempotencyKey: string; message: string }> = [];
    let recoveredCount = 0;
    let stillUnknownCount = 0;

    for (const row of candidates) {
      const payload = asObj(row.payload);
      if (!payload || payload.outcome !== 'UNKNOWN') continue;

      const jobCorrelation =
        (typeof payload.lastCorrelationId === 'string' && payload.lastCorrelationId) ||
        row.correlationId ||
        correlationId;

      try {
        let resOutcome = 'SKIPPED';

        if (row.eventType === 'ZOHO_BOOKS_CUSTOMER_SYNC') {
          const crmAccountId = String(payload.crmAccountId ?? row.aggregateId);
          const crmContactId =
            typeof payload.crmContactId === 'string' ? payload.crmContactId : null;
          const r = await reconcileCustomer({
            crmAccountId,
            crmContactId,
            correlationId: jobCorrelation,
          });
          resOutcome = r.outcome;
        } else if (row.eventType === 'ZOHO_BOOKS_SALES_ORDER_CREATE') {
          const crmDealId = String(payload.crmDealId ?? row.aggregateId);
          const taxMode =
            payload.taxMode === 'DEMO_SIMULATED_VAT' || payload.taxMode === 'NATIVE_UAE_VAT'
              ? payload.taxMode
              : undefined;
          const r = await reconcileSalesOrder({
            crmDealId,
            taxMode,
            correlationId: jobCorrelation,
          });
          resOutcome = r.outcome;
        } else if (
          row.eventType === 'ZOHO_BOOKS_MILESTONE_INVOICE_ISSUE' ||
          row.eventType === 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED'
        ) {
          const crmDealId = String(payload.crmDealId ?? '');
          const milestoneType = String(payload.milestoneType ?? 'SIGNING') as MilestoneKind;
          const r = await reconcileMilestoneInvoice({
            crmDealId,
            milestoneType,
            allowEarlyExecution: true,
            correlationId: jobCorrelation,
          });
          resOutcome = r.outcome;
        } else if (row.eventType === 'ZOHO_BOOKS_CUSTOMER_PAYMENT_CREATE') {
          const crmDealId = String(payload.crmDealId ?? '');
          const zohoInvoiceId = String(payload.zohoInvoiceId ?? row.aggregateId);
          const amount = String(payload.amount ?? '0.00');
          const paymentSequence =
            typeof payload.paymentSequence === 'number' ? payload.paymentSequence : 1;
          const r = await reconcilePayment({
            crmDealId,
            zohoInvoiceId,
            amount,
            paymentSequence,
            correlationId: jobCorrelation,
          });
          resOutcome = r.outcome;
        }

        if (
          resOutcome === 'UNKNOWN_PENDING_RECONCILIATION' ||
          resOutcome.includes('UNKNOWN')
        ) {
          stillUnknownCount += 1;
        } else {
          recoveredCount += 1;
        }

        results.push({
          idempotencyKey: row.idempotencyKey,
          eventType: row.eventType,
          outcome: resOutcome,
        });
      } catch (err) {
        errors.push({
          idempotencyKey: row.idempotencyKey,
          message:
            redactErrorMessage(err instanceof Error ? err : 'Outbox UNKNOWN recovery failed') ??
            'Outbox UNKNOWN recovery failed',
        });
      }
    }

    return {
      evaluatedAt: currentNow.toISOString(),
      correlationId,
      skippedDueToQuotaPause: false,
      scannedCount: candidates.length,
      recoveredCount,
      stillUnknownCount,
      results,
      errors,
    };
  }

  return {
    recoverUnknownOutboxJobs,
  };
}

export const outboxRecoveryService = createOutboxRecoveryService();
