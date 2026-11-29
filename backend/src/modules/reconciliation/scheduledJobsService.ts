import crypto from 'node:crypto';
import { OAuthProvider, OutboxEventStatus } from '@prisma/client';
import { env } from '../../config/env';
import { pruneExpiredApiLogs } from '../../lib/apiLogWriter';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage } from '../../lib/redaction';
import {
  createZohoQuotaGuard,
  zohoQuotaGuard,
  type ZohoQuotaGuard,
} from '../../lib/zohoQuotaGuard';
import { milestoneInvoiceService } from '../invoices/milestoneInvoiceService';
import { closedWonSyncService } from './closedWonSyncService';
import { outboxRecoveryService } from './outboxRecoveryService';
import { booksReverseSyncService } from './reverseSyncService';

const DEFAULT_TICK_LOCK_KEY = 'system:scheduled-jobs-tick';
const DEFAULT_TICK_LEASE_MS = 180_000;

export type ScheduledJobStepStatus =
  | 'COMPLETED'
  | 'SKIPPED_QUOTA_PAUSED'
  | 'SKIPPED_LOCKED'
  | 'FAILED';

export interface ScheduledJobStepResult<TSummary = Record<string, unknown>> {
  status: ScheduledJobStepStatus;
  durationMs: number;
  summary?: TSummary;
  error?: string;
}

export interface ScheduledJobsTickResult {
  overallSuccess: boolean;
  status: 'COMPLETED' | 'PARTIAL_FAILURE' | 'FAILED' | 'ALREADY_RUNNING';
  skippedDueToConcurrentRun: boolean;
  skippedDueToQuotaPause: boolean;
  dryRun: boolean;
  correlationId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  steps: {
    dueMilestoneInvoices: ScheduledJobStepResult<{
      dueCount: number;
      processedCount: number;
      outcomes: Record<string, number>;
      failedCount: number;
    }>;
    outboxRecovery: ScheduledJobStepResult<{
      skippedDueToQuotaPause: boolean;
      scannedCount: number;
      recoveredCount: number;
      stillUnknownCount: number;
      errorCount: number;
    }>;
    booksReconciliation: ScheduledJobStepResult<{
      skippedDueToQuotaPause?: boolean;
      retriedWebhookEvents: number;
      dealsScanned: number;
      dealsChanged: number;
      crmUpdatesPerformed: number;
      errorCount: number;
    }>;
    apiLogPrune: ScheduledJobStepResult<{
      retentionDays: number;
      deletedCount: number;
    }>;
  };
}

export interface TickLockRepository {
  acquireLock(input: {
    lockKey: string;
    workerId: string;
    correlationId: string;
    leaseDurationMs: number;
    now: Date;
  }): Promise<{ acquired: boolean }>;
  releaseLock(lockKey: string, workerId: string): Promise<void>;
}

export interface ScheduledJobsServiceDeps {
  lockRepository: TickLockRepository;
  quotaGuard: Pick<ZohoQuotaGuard, 'getStatus'>;
  processPendingClosedWonDeals?: typeof closedWonSyncService.processPendingClosedWonDeals;
  processDueScheduledInvoices: typeof milestoneInvoiceService.processDueScheduledInvoices;
  recoverUnknownOutboxJobs: typeof outboxRecoveryService.recoverUnknownOutboxJobs;
  runScheduledReconciliation: typeof booksReverseSyncService.runScheduledReconciliation;
  pruneExpiredApiLogs: (retentionDays: number, now?: Date) => Promise<number>;
  apiLogRetentionDays: number;
  leaseDurationMs: number;
  now: () => Date;
}

function sanitizeStepError(error: unknown, fallback = 'Scheduled step failed'): string {
  const rawMessage = error instanceof Error ? error.message.split(/\r?\n/)[0] : String(error ?? fallback);
  const redacted = redactErrorMessage(rawMessage) ?? fallback;
  return redacted.length > 300 ? `${redacted.slice(0, 297)}...` : redacted;
}

export const prismaTickLockRepository: TickLockRepository = {
  async acquireLock(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('scheduled_jobs_tick'::text), hashtext(${input.lockKey}::text))`;

      const existing = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.lockKey },
      });

      const active =
        existing?.status === OutboxEventStatus.PROCESSING &&
        existing.lockedBy !== null &&
        existing.lockedBy !== input.workerId &&
        existing.lockExpiresAt !== null &&
        existing.lockExpiresAt.getTime() > input.now.getTime();

      if (active) {
        return { acquired: false };
      }

      const lockExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);
      await tx.outboxEvent.upsert({
        where: { idempotencyKey: input.lockKey },
        create: {
          aggregateType: 'ScheduledJobsTick',
          aggregateId: 'global',
          eventType: 'SYSTEM_SCHEDULED_JOBS_TICK_LOCK',
          idempotencyKey: input.lockKey,
          correlationId: input.correlationId,
          payload: { lastCorrelationId: input.correlationId },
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

      return { acquired: true };
    });
  },

  async releaseLock(lockKey, workerId) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('scheduled_jobs_tick'::text), hashtext(${lockKey}::text))`;
      const existing = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: lockKey },
      });
      if (!existing || (existing.lockedBy !== null && existing.lockedBy !== workerId)) {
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
};

/**
 * Coordinates scheduled milestone invoicing, forward UNKNOWN outbox recovery,
 * Zoho Books reverse reconciliation, and ApiLog pruning sequentially under a concurrency lock.
 */
export function createScheduledJobsService(
  deps: Partial<ScheduledJobsServiceDeps> = {}
) {
  const lockRepository = deps.lockRepository ?? prismaTickLockRepository;
  const quotaGuard =
    deps.quotaGuard ??
    (env.isTest ? createZohoQuotaGuard({ persistToStore: false }) : zohoQuotaGuard);
  const processClosedWonDeals =
    deps.processPendingClosedWonDeals ??
    (deps.lockRepository ? undefined : closedWonSyncService.processPendingClosedWonDeals);
  const processDueScheduledInvoices =
    deps.processDueScheduledInvoices ?? milestoneInvoiceService.processDueScheduledInvoices;
  const recoverUnknownOutboxJobs =
    deps.recoverUnknownOutboxJobs ?? outboxRecoveryService.recoverUnknownOutboxJobs;
  const runScheduledReconciliation =
    deps.runScheduledReconciliation ?? booksReverseSyncService.runScheduledReconciliation;
  const pruneLogs = deps.pruneExpiredApiLogs ?? pruneExpiredApiLogs;
  const retentionDays = deps.apiLogRetentionDays ?? env.API_LOG_RETENTION_DAYS;
  const leaseDurationMs = deps.leaseDurationMs ?? DEFAULT_TICK_LEASE_MS;
  const now = deps.now ?? (() => new Date());

  let localRunActive = false;

  async function runTick(
    options: { dryRun?: boolean; correlationId?: string } = {}
  ): Promise<ScheduledJobsTickResult> {
    const startedAtDate = now();
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const dryRun = options.dryRun ?? false;
    const workerId = `jobs-tick:${process.pid}:${crypto.randomUUID()}`;

    const lockedResult = (): ScheduledJobsTickResult => {
      const finishedAtDate = now();
      const durationMs = Math.max(0, finishedAtDate.getTime() - startedAtDate.getTime());
      return {
        overallSuccess: false,
        status: 'ALREADY_RUNNING',
        skippedDueToConcurrentRun: true,
        skippedDueToQuotaPause: false,
        dryRun,
        correlationId,
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs,
        steps: {
          dueMilestoneInvoices: { status: 'SKIPPED_LOCKED', durationMs: 0 },
          outboxRecovery: { status: 'SKIPPED_LOCKED', durationMs: 0 },
          booksReconciliation: { status: 'SKIPPED_LOCKED', durationMs: 0 },
          apiLogPrune: { status: 'SKIPPED_LOCKED', durationMs: 0 },
        },
      };
    };

    if (localRunActive) {
      return lockedResult();
    }

    localRunActive = true;
    let dbLockAcquired = false;

    try {
      const lease = await lockRepository.acquireLock({
        lockKey: DEFAULT_TICK_LOCK_KEY,
        workerId,
        correlationId,
        leaseDurationMs,
        now: startedAtDate,
      });

      if (!lease.acquired) {
        return lockedResult();
      }
      dbLockAcquired = true;

      const booksQuota = await quotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS);
      const crmQuota = await quotaGuard.getStatus(OAuthProvider.CRM);

      if (!dryRun && !booksQuota.isPaused && !crmQuota.isPaused && processClosedWonDeals) {
        await processClosedWonDeals({ correlationId }).catch((err) => {
          const msg = sanitizeStepError(err, 'Async Closed Won processing failed');
          console.error(`[jobs-tick] closedWonSync failed (${correlationId}): ${msg}`);
        });
      }

      let dueMilestoneInvoices: ScheduledJobsTickResult['steps']['dueMilestoneInvoices'];
      const t1 = Date.now();
      if (booksQuota.isPaused) {
        dueMilestoneInvoices = {
          status: 'SKIPPED_QUOTA_PAUSED',
          durationMs: 0,
        };
      } else {
        try {
          const res = await processDueScheduledInvoices({ dryRun, correlationId });
          const outcomes: Record<string, number> = {};
          let failedCount = 0;
          for (const item of res.results) {
            outcomes[item.outcome] = (outcomes[item.outcome] ?? 0) + 1;
            if (item.outcome === 'SYNC_FAILED' || item.outcome === 'BLOCKED_TAX_CONFIG') {
              failedCount += 1;
            }
          }
          const durationMs = Math.max(0, Date.now() - t1);
          dueMilestoneInvoices =
            failedCount > 0
              ? {
                  status: 'FAILED',
                  durationMs,
                  summary: {
                    dueCount: res.dueCount,
                    processedCount: res.results.length,
                    outcomes,
                    failedCount,
                  },
                  error: `${failedCount} scheduled milestone invoice(s) reported SYNC_FAILED`,
                }
              : {
                  status: 'COMPLETED',
                  durationMs,
                  summary: {
                    dueCount: res.dueCount,
                    processedCount: res.results.length,
                    outcomes,
                    failedCount: 0,
                  },
                };
        } catch (err) {
          const message = sanitizeStepError(err, 'Scheduled milestone invoice processing failed');
          console.error(`[jobs-tick] dueMilestoneInvoices failed (${correlationId}): ${message}`);
          dueMilestoneInvoices = {
            status: 'FAILED',
            durationMs: Math.max(0, Date.now() - t1),
            error: message,
          };
        }
      }

      let outboxRecovery: ScheduledJobsTickResult['steps']['outboxRecovery'];
      const t2 = Date.now();
      if (booksQuota.isPaused) {
        outboxRecovery = {
          status: 'SKIPPED_QUOTA_PAUSED',
          durationMs: 0,
        };
      } else {
        try {
          const res = await recoverUnknownOutboxJobs({ limit: 20, correlationId });
          const durationMs = Math.max(0, Date.now() - t2);
          if (res.skippedDueToQuotaPause) {
            outboxRecovery = {
              status: 'SKIPPED_QUOTA_PAUSED',
              durationMs,
            };
          } else if (res.errors.length > 0) {
            const firstErr = sanitizeStepError(res.errors[0]?.message, 'UNKNOWN outbox recovery failed');
            console.error(`[jobs-tick] outboxRecovery reported ${res.errors.length} error(s) (${correlationId}): ${firstErr}`);
            outboxRecovery = {
              status: 'FAILED',
              durationMs,
              summary: {
                skippedDueToQuotaPause: res.skippedDueToQuotaPause,
                scannedCount: res.scannedCount,
                recoveredCount: res.recoveredCount,
                stillUnknownCount: res.stillUnknownCount,
                errorCount: res.errors.length,
              },
              error: firstErr,
            };
          } else {
            outboxRecovery = {
              status: 'COMPLETED',
              durationMs,
              summary: {
                skippedDueToQuotaPause: res.skippedDueToQuotaPause,
                scannedCount: res.scannedCount,
                recoveredCount: res.recoveredCount,
                stillUnknownCount: res.stillUnknownCount,
                errorCount: 0,
              },
            };
          }
        } catch (err) {
          const message = sanitizeStepError(err, 'Outbox UNKNOWN recovery failed');
          console.error(`[jobs-tick] outboxRecovery failed (${correlationId}): ${message}`);
          outboxRecovery = {
            status: 'FAILED',
            durationMs: Math.max(0, Date.now() - t2),
            error: message,
          };
        }
      }

      let booksReconciliation: ScheduledJobsTickResult['steps']['booksReconciliation'];
      const t3 = Date.now();
      if (booksQuota.isPaused || crmQuota.isPaused) {
        booksReconciliation = {
          status: 'SKIPPED_QUOTA_PAUSED',
          durationMs: 0,
        };
      } else {
        try {
          const res = await runScheduledReconciliation({ dryRun, correlationId });
          const durationMs = Math.max(0, Date.now() - t3);
          if (res.skippedDueToQuotaPause) {
            booksReconciliation = {
              status: 'SKIPPED_QUOTA_PAUSED',
              durationMs,
            };
          } else if (res.errors.length > 0) {
            const firstErr = sanitizeStepError(res.errors[0]?.message, 'Books reconciliation had errors');
            console.error(`[jobs-tick] booksReconciliation reported ${res.errors.length} error(s) (${correlationId}): ${firstErr}`);
            booksReconciliation = {
              status: 'FAILED',
              durationMs,
              summary: {
                skippedDueToQuotaPause: res.skippedDueToQuotaPause,
                retriedWebhookEvents: res.retriedWebhookEvents,
                dealsScanned: res.dealsScanned,
                dealsChanged: res.dealsChanged,
                crmUpdatesPerformed: res.crmUpdatesPerformed,
                errorCount: res.errors.length,
              },
              error: firstErr,
            };
          } else {
            booksReconciliation = {
              status: 'COMPLETED',
              durationMs,
              summary: {
                skippedDueToQuotaPause: res.skippedDueToQuotaPause,
                retriedWebhookEvents: res.retriedWebhookEvents,
                dealsScanned: res.dealsScanned,
                dealsChanged: res.dealsChanged,
                crmUpdatesPerformed: res.crmUpdatesPerformed,
                errorCount: 0,
              },
            };
          }
        } catch (err) {
          const message = sanitizeStepError(err, 'Books reconciliation failed');
          console.error(`[jobs-tick] booksReconciliation failed (${correlationId}): ${message}`);
          booksReconciliation = {
            status: 'FAILED',
            durationMs: Math.max(0, Date.now() - t3),
            error: message,
          };
        }
      }

      let apiLogPrune: ScheduledJobsTickResult['steps']['apiLogPrune'];
      const t4 = Date.now();
      try {
        const deletedCount = await pruneLogs(retentionDays, now());
        apiLogPrune = {
          status: 'COMPLETED',
          durationMs: Math.max(0, Date.now() - t4),
          summary: {
            retentionDays,
            deletedCount,
          },
        };
      } catch (err) {
        const message = sanitizeStepError(err, 'API log retention pruning failed');
        console.error(`[jobs-tick] apiLogPrune failed (${correlationId}): ${message}`);
        apiLogPrune = {
          status: 'FAILED',
          durationMs: Math.max(0, Date.now() - t4),
          error: message,
        };
      }

      const stepList = [
        dueMilestoneInvoices,
        outboxRecovery,
        booksReconciliation,
        apiLogPrune,
      ];
      const failedCount = stepList.filter((s) => s.status === 'FAILED').length;
      const finishedAtDate = now();

      return {
        overallSuccess: failedCount === 0,
        status:
          failedCount === 0
            ? 'COMPLETED'
            : failedCount === stepList.length
              ? 'FAILED'
              : 'PARTIAL_FAILURE',
        skippedDueToConcurrentRun: false,
        skippedDueToQuotaPause:
          dueMilestoneInvoices.status === 'SKIPPED_QUOTA_PAUSED' ||
          outboxRecovery.status === 'SKIPPED_QUOTA_PAUSED' ||
          booksReconciliation.status === 'SKIPPED_QUOTA_PAUSED',
        dryRun,
        correlationId,
        startedAt: startedAtDate.toISOString(),
        finishedAt: finishedAtDate.toISOString(),
        durationMs: Math.max(0, finishedAtDate.getTime() - startedAtDate.getTime()),
        steps: {
          dueMilestoneInvoices,
          outboxRecovery,
          booksReconciliation,
          apiLogPrune,
        },
      };
    } finally {
      if (dbLockAcquired) {
        await lockRepository.releaseLock(DEFAULT_TICK_LOCK_KEY, workerId).catch(() => {});
      }
      localRunActive = false;
    }
  }

  return { runTick };
}

export const scheduledJobsService = createScheduledJobsService();
