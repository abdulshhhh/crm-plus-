import crypto from 'node:crypto';
import {
  DealIntegrationStatus,
  EventSource,
  IntegrationEventStatus,
  OAuthProvider,
  OutboxEventStatus,
  Prisma,
  type OutboxEvent,
} from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage, redactSensitiveData } from '../../lib/redaction';
import { runWithZohoLogContext, ZohoApiRequestError } from '../../lib/zohoHttpClient';
import {
  createZohoQuotaGuard,
  zohoQuotaGuard,
  type ZohoQuotaGuard,
} from '../../lib/zohoQuotaGuard';
import { AppError } from '../../middleware/errorHandler';
import { createCrmClient } from '../crm/crmClient';
import { customerSyncService } from '../customers/customerSyncService';
import type { TaxModeValue } from '../finance/financialCalculator';
import { milestoneInvoiceService } from '../invoices/milestoneInvoiceService';
import { salesOrderSyncService } from '../salesOrders/salesOrderSyncService';

export const CRM_CLOSED_WON_SYNC_EVENT_TYPE = 'CRM_DEAL_CLOSED_WON_SYNC';
const DEFAULT_CLOSED_WON_MAX_ATTEMPTS = 12;
const DEFAULT_CLOSED_WON_LEASE_MS = 120_000;

export interface EnqueueClosedWonInput {
  crmDealId: string;
  crmAmount?: number | string | null;
  externalEventId?: string | null;
  correlationId?: string;
}

export interface EnqueueClosedWonResult {
  crmDealId: string;
  queued: boolean;
  outcome: 'QUEUED_FOR_ASYNC_SYNC' | 'DUPLICATE_EVENT' | 'ALREADY_SYNCED_OR_ON_HOLD';
  outboxIdempotencyKey: string;
  correlationId: string;
}

export interface ClosedWonWorkerItemResult {
  crmDealId: string;
  idempotencyKey: string;
  outcome: string;
  zohoSalesOrderId?: string | null;
  zohoInvoiceId?: string | null;
  error?: string;
}

export interface ProcessClosedWonBatchResult {
  evaluatedAt: string;
  correlationId: string;
  skippedDueToQuotaPause: boolean;
  scannedCount: number;
  completedCount: number;
  failedCount: number;
  results: ClosedWonWorkerItemResult[];
}

export interface ClosedWonSyncRepository {
  enqueueJob(params: {
    crmDealId: string;
    idempotencyKey: string;
    eventIdempotencyKey: string;
    externalEventId: string | null;
    correlationId: string;
    payload: Prisma.InputJsonValue;
    eventPayload: Prisma.InputJsonValue;
    maxAttempts: number;
    now: Date;
  }): Promise<{
    status: 'QUEUED' | 'DUPLICATE' | 'ALREADY_SYNCED_OR_ON_HOLD';
  }>;
  findPendingJobs(now: Date, limit: number): Promise<OutboxEvent[]>;
  acquireLease(params: {
    idempotencyKey: string;
    workerId: string;
    leaseDurationMs: number;
    now: Date;
  }): Promise<OutboxEvent | null>;
  finalizeJob(params: {
    idempotencyKey: string;
    workerId: string;
    status: OutboxEventStatus;
    payload: Prisma.InputJsonValue;
    nextRetryAt?: Date | null;
    processedAt?: Date | null;
    lastError?: string | null;
  }): Promise<void>;
}

export function buildClosedWonIdempotencyKey(crmDealId: string): string {
  return `crm-closed-won:${crmDealId.trim()}`;
}

function asObj(raw: Prisma.JsonValue | null | undefined): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function computeRetryBackoffMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

export const prismaClosedWonSyncRepository: ClosedWonSyncRepository = {
  async enqueueJob(params) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('crm_closed_won_sync'::text), hashtext(${params.crmDealId}::text))`;

      const existingDeal = await tx.deal.findUnique({
        where: { crmDealId: params.crmDealId },
        include: { salesOrders: true },
      });

      const alreadySyncedOrHeld =
        existingDeal?.integrationStatus === DealIntegrationStatus.ON_HOLD ||
        Boolean(existingDeal?.salesOrders.some((so) => Boolean(so.zohoSalesOrderId)));

      if (alreadySyncedOrHeld) {
        await tx.integrationEvent.upsert({
          where: { idempotencyKey: params.eventIdempotencyKey },
          create: {
            source: EventSource.CRM,
            eventType: 'deal.closed_won',
            externalEventId: params.externalEventId,
            idempotencyKey: params.eventIdempotencyKey,
            correlationId: params.correlationId,
            payload: params.eventPayload,
            status: IntegrationEventStatus.IGNORED,
            attempts: 1,
            processedAt: params.now,
            lastError: 'Deal already synced or placed ON_HOLD',
          },
          update: {},
        });
        return { status: 'ALREADY_SYNCED_OR_ON_HOLD' };
      }

      const existingOutbox = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: params.idempotencyKey },
      });

      if (
        existingOutbox &&
        (existingOutbox.status === OutboxEventStatus.PENDING ||
          existingOutbox.status === OutboxEventStatus.PROCESSING ||
          existingOutbox.status === OutboxEventStatus.COMPLETED)
      ) {
        await tx.integrationEvent.upsert({
          where: { idempotencyKey: params.eventIdempotencyKey },
          create: {
            source: EventSource.CRM,
            eventType: 'deal.closed_won',
            externalEventId: params.externalEventId,
            idempotencyKey: params.eventIdempotencyKey,
            correlationId: params.correlationId,
            payload: params.eventPayload,
            status: IntegrationEventStatus.IGNORED,
            attempts: 1,
            processedAt: params.now,
            lastError: `Duplicate Closed Won webhook (${existingOutbox.status})`,
          },
          update: {},
        });
        return { status: 'DUPLICATE' };
      }

      await tx.outboxEvent.upsert({
        where: { idempotencyKey: params.idempotencyKey },
        create: {
          aggregateType: 'Deal',
          aggregateId: params.crmDealId,
          eventType: CRM_CLOSED_WON_SYNC_EVENT_TYPE,
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          payload: params.payload,
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          maxAttempts: params.maxAttempts,
          nextRetryAt: params.now,
        },
        update: {
          correlationId: params.correlationId,
          payload: params.payload,
          status: OutboxEventStatus.PENDING,
          attempts: 0,
          nextRetryAt: params.now,
          lastError: null,
          lockedAt: null,
          lockedBy: null,
          lockExpiresAt: null,
        },
      });

      await tx.integrationEvent.upsert({
        where: { idempotencyKey: params.eventIdempotencyKey },
        create: {
          source: EventSource.CRM,
          eventType: 'deal.closed_won',
          externalEventId: params.externalEventId,
          idempotencyKey: params.eventIdempotencyKey,
          correlationId: params.correlationId,
          payload: params.eventPayload,
          status: IntegrationEventStatus.PROCESSED,
          attempts: 1,
          processedAt: params.now,
        },
        update: {
          correlationId: params.correlationId,
          payload: params.eventPayload,
          status: IntegrationEventStatus.PROCESSED,
          processedAt: params.now,
        },
      });

      return { status: 'QUEUED' };
    });
  },

  async findPendingJobs(now, limit) {
    const rows = await prisma.outboxEvent.findMany({
      where: {
        eventType: CRM_CLOSED_WON_SYNC_EVENT_TYPE,
        status: OutboxEventStatus.PENDING,
        AND: [
          { OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] },
          { OR: [{ lockExpiresAt: null }, { lockExpiresAt: { lte: now } }] },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: limit * 2,
    });
    return rows.filter((r) => r.attempts < r.maxAttempts).slice(0, limit);
  },

  async acquireLease(params) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('crm_closed_won_sync'::text), hashtext(${params.idempotencyKey}::text))`;
      const existing = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: params.idempotencyKey },
      });
      if (!existing || existing.status !== OutboxEventStatus.PENDING) return null;
      if (existing.attempts >= existing.maxAttempts) return null;
      const activeLock =
        existing.lockedBy !== null &&
        existing.lockedBy !== params.workerId &&
        existing.lockExpiresAt !== null &&
        existing.lockExpiresAt.getTime() > params.now.getTime();
      if (activeLock) return null;

      return tx.outboxEvent.update({
        where: { idempotencyKey: params.idempotencyKey },
        data: {
          status: OutboxEventStatus.PROCESSING,
          attempts: existing.attempts + 1,
          lockedBy: params.workerId,
          lockedAt: params.now,
          lockExpiresAt: new Date(params.now.getTime() + params.leaseDurationMs),
        },
      });
    });
  },

  async finalizeJob(params) {
    await prisma.outboxEvent.updateMany({
      where: {
        idempotencyKey: params.idempotencyKey,
        lockedBy: params.workerId,
      },
      data: {
        status: params.status,
        payload: params.payload,
        nextRetryAt: params.nextRetryAt ?? null,
        processedAt: params.processedAt ?? null,
        lastError: params.lastError ?? null,
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
      },
    });
  },
};

export interface ClosedWonSyncDeps {
  repository?: ClosedWonSyncRepository;
  crm?: Pick<ReturnType<typeof createCrmClient>, 'getRecordById'>;
  customerSync?: Pick<typeof customerSyncService, 'syncCustomer'>;
  salesOrderSync?: Pick<typeof salesOrderSyncService, 'syncSalesOrder'>;
  milestoneInvoice?: Pick<typeof milestoneInvoiceService, 'issueMilestoneInvoice'>;
  quotaGuard?: Pick<ZohoQuotaGuard, 'getStatus'>;
  taxMode?: TaxModeValue;
  now?: () => Date;
  workerId?: string;
}

export function createClosedWonSyncService(deps: ClosedWonSyncDeps = {}) {
  const repository = deps.repository ?? prismaClosedWonSyncRepository;
  const crm = deps.crm ?? createCrmClient();
  const customerSync = deps.customerSync ?? customerSyncService;
  const salesOrderSync = deps.salesOrderSync ?? salesOrderSyncService;
  const milestoneInvoice = deps.milestoneInvoice ?? milestoneInvoiceService;
  const quotaGuard =
    deps.quotaGuard ?? (env.isTest ? createZohoQuotaGuard({ persistToStore: false }) : zohoQuotaGuard);
  const taxMode: TaxModeValue =
    deps.taxMode ??
    (env.DEMO_TAX_MODE === 'DEMO_SIMULATED_VAT' ? 'DEMO_SIMULATED_VAT' : 'NATIVE_UAE_VAT');
  const now = deps.now ?? (() => new Date());
  const workerId = deps.workerId ?? `closed-won-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

  async function enqueueClosedWonDeal(
    input: EnqueueClosedWonInput
  ): Promise<EnqueueClosedWonResult> {
    const correlationId = input.correlationId ?? crypto.randomUUID();
    const currentNow = now();
    const crmDealId = input.crmDealId.trim();
    const outboxKey = buildClosedWonIdempotencyKey(crmDealId);
    const eventKey = input.externalEventId
      ? `crm-closed-won:ext:${input.externalEventId}`
      : `crm-closed-won:${crmDealId}:${correlationId}`;

    const safePayload = redactSensitiveData({
      crmDealId,
      crmAmount: input.crmAmount ?? null,
      queuedAt: currentNow.toISOString(),
      correlationId,
    }) as Prisma.InputJsonValue;

    const enqueueRes = await repository.enqueueJob({
      crmDealId,
      idempotencyKey: outboxKey,
      eventIdempotencyKey: eventKey,
      externalEventId: input.externalEventId ?? null,
      correlationId,
      payload: safePayload,
      eventPayload: safePayload,
      maxAttempts: DEFAULT_CLOSED_WON_MAX_ATTEMPTS,
      now: currentNow,
    });

    if (enqueueRes.status === 'ALREADY_SYNCED_OR_ON_HOLD') {
      return {
        crmDealId,
        queued: false,
        outcome: 'ALREADY_SYNCED_OR_ON_HOLD',
        outboxIdempotencyKey: outboxKey,
        correlationId,
      };
    }
    if (enqueueRes.status === 'DUPLICATE') {
      return {
        crmDealId,
        queued: false,
        outcome: 'DUPLICATE_EVENT',
        outboxIdempotencyKey: outboxKey,
        correlationId,
      };
    }

    return {
      crmDealId,
      queued: true,
      outcome: 'QUEUED_FOR_ASYNC_SYNC',
      outboxIdempotencyKey: outboxKey,
      correlationId,
    };
  }

  async function processPendingClosedWonDeals(
    options: { limit?: number; correlationId?: string } = {}
  ): Promise<ProcessClosedWonBatchResult> {
    const currentNow = now();
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const limit = options.limit ?? 10;

    const [crmQuota, booksQuota] = await Promise.all([
      quotaGuard.getStatus(OAuthProvider.CRM),
      quotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS),
    ]);
    if (crmQuota.isPaused || booksQuota.isPaused) {
      return {
        evaluatedAt: currentNow.toISOString(),
        correlationId,
        skippedDueToQuotaPause: true,
        scannedCount: 0,
        completedCount: 0,
        failedCount: 0,
        results: [],
      };
    }

    const candidates = await repository.findPendingJobs(currentNow, limit);
    const results: ClosedWonWorkerItemResult[] = [];
    let completedCount = 0;
    let failedCount = 0;

    let skippedDueToQuotaPause = false;
    for (const candidate of candidates) {
      const [loopCrmQuota, loopBooksQuota] = await Promise.all([
        quotaGuard.getStatus(OAuthProvider.CRM),
        quotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS),
      ]);
      if (loopCrmQuota.isPaused || loopBooksQuota.isPaused) {
        skippedDueToQuotaPause = true;
        break;
      }

      const leased = await repository.acquireLease({
        idempotencyKey: candidate.idempotencyKey,
        workerId,
        leaseDurationMs: DEFAULT_CLOSED_WON_LEASE_MS,
        now: now(),
      });
      if (!leased) continue;

      const basePayload = asObj(leased.payload) ?? {};
      const crmDealId = String(basePayload.crmDealId ?? leased.aggregateId);
      const jobCorrelation = leased.correlationId ?? correlationId;

      try {
        const outcome = await runWithZohoLogContext({ crmDealId }, async () => {
          const dealRes = await crm.getRecordById('Deals', crmDealId, {
            correlationId: jobCorrelation,
          });
          const crmDeal = dealRes.data;
          if (!crmDeal) {
            await repository.finalizeJob({
              idempotencyKey: leased.idempotencyKey,
              workerId,
              status: OutboxEventStatus.FAILED,
              payload: { ...basePayload, outcome: 'FAILED' },
              lastError: `CRM Deal ${crmDealId} was not found`,
            });
            return { outcome: 'DEAL_NOT_FOUND', error: `CRM Deal ${crmDealId} not found` };
          }

          if (crmDeal.Stage !== 'Closed Won') {
            await repository.finalizeJob({
              idempotencyKey: leased.idempotencyKey,
              workerId,
              status: OutboxEventStatus.COMPLETED,
              payload: { ...basePayload, outcome: 'SKIPPED_NOT_CLOSED_WON' },
              processedAt: now(),
              lastError: null,
            });
            return { outcome: 'SKIPPED_NOT_CLOSED_WON' };
          }

          const accRef = crmDeal.Account_Name as { id?: string } | null | undefined;
          const conRef = crmDeal.Contact_Name as { id?: string } | null | undefined;
          const crmAccountId = accRef?.id ? String(accRef.id) : null;
          const crmContactId = conRef?.id ? String(conRef.id) : null;

          if (!crmAccountId) {
            await repository.finalizeJob({
              idempotencyKey: leased.idempotencyKey,
              workerId,
              status: OutboxEventStatus.FAILED,
              payload: { ...basePayload, outcome: 'BLOCKED_MISSING_ACCOUNT' },
              lastError: `CRM Deal ${crmDealId} has no linked Account_Name`,
            });
            return { outcome: 'BLOCKED_MISSING_ACCOUNT', error: 'Missing Account_Name' };
          }

          const dealCurrency =
            typeof crmDeal.Currency === 'string' && crmDeal.Currency.trim()
              ? crmDeal.Currency.trim()
              : 'AED';
          const custRes = await customerSync.syncCustomer({
            crmAccountId,
            crmContactId,
            currency: dealCurrency,
            dryRun: false,
            correlationId: jobCorrelation,
          });

          if (
            custRes.outcome === 'AMBIGUOUS_MANUAL_RESOLUTION' ||
            custRes.outcome === 'CANDIDATE_MATCH_MANUAL_RESOLUTION' ||
            custRes.outcome === 'SYNC_FAILED'
          ) {
            const msg = custRes.failureReason ?? `Customer sync requires manual resolution (${custRes.outcome})`;
            await repository.finalizeJob({
              idempotencyKey: leased.idempotencyKey,
              workerId,
              status: OutboxEventStatus.FAILED,
              payload: { ...basePayload, outcome: custRes.outcome },
              lastError: msg,
            });
            return { outcome: custRes.outcome, error: msg };
          }

          if (custRes.outcome === 'UNKNOWN_PENDING_RECONCILIATION') {
            const exhausted = leased.attempts >= leased.maxAttempts;
            await repository.finalizeJob({
              idempotencyKey: leased.idempotencyKey,
              workerId,
              status: exhausted ? OutboxEventStatus.DEAD_LETTER : OutboxEventStatus.PENDING,
              payload: { ...basePayload, outcome: custRes.outcome },
              nextRetryAt: exhausted
                ? null
                : new Date(now().getTime() + computeRetryBackoffMs(leased.attempts)),
              lastError: custRes.failureReason ?? 'Customer sync UNKNOWN pending reconciliation',
            });
            return { outcome: custRes.outcome, error: custRes.failureReason };
          }

          const soRes = await salesOrderSync.syncSalesOrder({
            crmDealId,
            vatRate: '5.00',
            taxMode,
            dryRun: false,
            correlationId: jobCorrelation,
          });

          if (soRes.outcome !== 'CREATED' && soRes.outcome !== 'EXISTING_MAPPING') {
            const retryableUnknown = soRes.outcome === 'UNKNOWN_PENDING_RECONCILIATION';
            const exhausted = leased.attempts >= leased.maxAttempts;
            const msg = soRes.blockerReason ?? soRes.failureReason ?? `Sales Order sync stopped (${soRes.outcome})`;
            await repository.finalizeJob({
              idempotencyKey: leased.idempotencyKey,
              workerId,
              status: retryableUnknown
                ? exhausted
                  ? OutboxEventStatus.DEAD_LETTER
                  : OutboxEventStatus.PENDING
                : OutboxEventStatus.FAILED,
              payload: { ...basePayload, outcome: soRes.outcome },
              nextRetryAt:
                retryableUnknown && !exhausted
                  ? new Date(now().getTime() + computeRetryBackoffMs(leased.attempts))
                  : null,
              lastError: msg,
            });
            return { outcome: soRes.outcome, error: msg };
          }

          const invRes = await milestoneInvoice.issueMilestoneInvoice({
            crmDealId,
            milestoneType: 'SIGNING',
            dryRun: false,
            correlationId: jobCorrelation,
          });

          if (
            invRes.outcome !== 'CREATED' &&
            invRes.outcome !== 'EXISTING_MAPPING' &&
            invRes.outcome !== 'RECONCILED_AFTER_TIMEOUT'
          ) {
            const retryableUnknown = invRes.outcome === 'UNKNOWN_PENDING_RECONCILIATION';
            const exhausted = leased.attempts >= leased.maxAttempts;
            const msg =
              invRes.blockerReason ?? invRes.failureReason ?? `Signing invoice stopped (${invRes.outcome})`;
            await repository.finalizeJob({
              idempotencyKey: leased.idempotencyKey,
              workerId,
              status: retryableUnknown
                ? exhausted
                  ? OutboxEventStatus.DEAD_LETTER
                  : OutboxEventStatus.PENDING
                : OutboxEventStatus.FAILED,
              payload: {
                ...basePayload,
                outcome: invRes.outcome,
                zohoSalesOrderId: soRes.zohoSalesOrderId,
              },
              nextRetryAt:
                retryableUnknown && !exhausted
                  ? new Date(now().getTime() + computeRetryBackoffMs(leased.attempts))
                  : null,
              lastError: msg,
            });
            return {
              outcome: invRes.outcome,
              zohoSalesOrderId: soRes.zohoSalesOrderId,
              error: msg,
            };
          }

          await repository.finalizeJob({
            idempotencyKey: leased.idempotencyKey,
            workerId,
            status: OutboxEventStatus.COMPLETED,
            payload: {
              ...basePayload,
              outcome: 'COMPLETED',
              zohoContactId: custRes.zohoContactId,
              zohoSalesOrderId: soRes.zohoSalesOrderId,
              zohoInvoiceId: invRes.zohoInvoiceId,
            },
            processedAt: now(),
            lastError: null,
          });

          return {
            outcome: 'COMPLETED',
            zohoSalesOrderId: soRes.zohoSalesOrderId,
            zohoInvoiceId: invRes.zohoInvoiceId,
          };
        });

        if (
          outcome.outcome === 'COMPLETED' ||
          outcome.outcome === 'SKIPPED_NOT_CLOSED_WON'
        ) {
          completedCount += 1;
        } else {
          failedCount += 1;
        }

        results.push({
          crmDealId,
          idempotencyKey: leased.idempotencyKey,
          ...outcome,
        });
      } catch (err) {
        const safeErr =
          redactErrorMessage(err instanceof Error ? err : 'Closed Won async sync failed') ??
          'Closed Won async sync failed';
        const isTransient =
          err instanceof ZohoApiRequestError
            ? err.isTimeout || err.httpStatus === null || err.httpStatus === 429 || err.httpStatus >= 500
            : err instanceof AppError
              ? err.statusCode === 429 || err.statusCode === 409 || err.statusCode >= 500
              : true;
        const canRetry = isTransient && leased.attempts < leased.maxAttempts;

        await repository.finalizeJob({
          idempotencyKey: leased.idempotencyKey,
          workerId,
          status: canRetry
            ? OutboxEventStatus.PENDING
            : isTransient
              ? OutboxEventStatus.DEAD_LETTER
              : OutboxEventStatus.FAILED,
          payload: {
            ...basePayload,
            outcome: canRetry ? 'RETRY_SCHEDULED' : 'FAILED',
          },
          nextRetryAt: canRetry
            ? new Date(now().getTime() + computeRetryBackoffMs(leased.attempts))
            : null,
          lastError: safeErr,
        });

        failedCount += 1;
        results.push({
          crmDealId,
          idempotencyKey: leased.idempotencyKey,
          outcome: canRetry ? 'RETRY_SCHEDULED' : 'FAILED',
          error: safeErr,
        });
      }
    }

    return {
      evaluatedAt: currentNow.toISOString(),
      correlationId,
      skippedDueToQuotaPause,
      scannedCount: candidates.length,
      completedCount,
      failedCount,
      results,
    };
  }

  return {
    enqueueClosedWonDeal,
    processPendingClosedWonDeals,
  };
}

export const closedWonSyncService = createClosedWonSyncService();
