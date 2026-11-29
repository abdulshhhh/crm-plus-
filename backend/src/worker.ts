import { OAuthProvider } from '@prisma/client';
import { Queue, Worker } from 'bullmq';
import { env } from './config/env';
import { pruneExpiredApiLogs } from './lib/apiLogWriter';
import { disconnectPrisma } from './lib/prisma';
import { getRedisConnectionOptions } from './lib/redis';
import { zohoQuotaGuard } from './lib/zohoQuotaGuard';
import { milestoneInvoiceService } from './modules/invoices/milestoneInvoiceService';
import { closedWonSyncService } from './modules/reconciliation/closedWonSyncService';
import { outboxRecoveryService } from './modules/reconciliation/outboxRecoveryService';
import { booksReverseSyncService } from './modules/reconciliation/reverseSyncService';

export const MILESTONE_INVOICE_QUEUE_NAME = 'milestone-invoice-scheduler';
export const BOOKS_RECONCILIATION_QUEUE_NAME = 'books-reconciliation-scheduler';
export const OUTBOX_RECOVERY_QUEUE_NAME = 'forward-unknown-outbox-recovery';

/**
 * Registers durable BullMQ schedulers backed by PostgreSQL state:
 * - due milestone invoices (60s)
 * - forward UNKNOWN outbox recovery (120s default)
 * - Zoho Books reverse-sync reconciliation + API log retention pruning (300s default)
 */
export async function startWorker(
  options: { workerMode?: 'bullmq' | 'http-cron' } = {}
): Promise<{
  skippedDueToHttpCronMode?: boolean;
  close: () => Promise<void>;
}> {
  const mode = options.workerMode ?? env.WORKER_MODE;
  if (mode === 'http-cron') {
    console.info('WORKER_MODE=http-cron; skipping BullMQ worker and Redis queue initialization.');
    return {
      skippedDueToHttpCronMode: true,
      async close() {},
    };
  }

  const connection = getRedisConnectionOptions();
  const invoiceQueue = new Queue(MILESTONE_INVOICE_QUEUE_NAME, { connection });
  const recoveryQueue = new Queue(OUTBOX_RECOVERY_QUEUE_NAME, { connection });
  const reconciliationQueue = new Queue(BOOKS_RECONCILIATION_QUEUE_NAME, { connection });

  await invoiceQueue.upsertJobScheduler(
    'process-due-milestone-invoices',
    { every: 60_000 },
    { name: 'process-due-milestone-invoices', data: {} }
  );

  await recoveryQueue.upsertJobScheduler(
    'recover-forward-unknown-outbox',
    { every: env.OUTBOX_RECOVERY_INTERVAL_MS },
    { name: 'recover-forward-unknown-outbox', data: {} }
  );

  await reconciliationQueue.upsertJobScheduler(
    'reconcile-zoho-books-state',
    { every: env.BOOKS_RECONCILIATION_INTERVAL_MS },
    { name: 'reconcile-zoho-books-state', data: {} }
  );

  const invoiceWorker = new Worker(
    MILESTONE_INVOICE_QUEUE_NAME,
    async () => {
      const booksQuota = await zohoQuotaGuard.getStatus(OAuthProvider.ZOHO_BOOKS);
      if (booksQuota.isPaused) {
        return { skippedDueToQuotaPause: true, resetAt: booksQuota.resetAt };
      }
      const closedWon = await closedWonSyncService.processPendingClosedWonDeals();
      const scheduledInvoices = await milestoneInvoiceService.processDueScheduledInvoices({
        dryRun: false,
      });
      return { closedWon, scheduledInvoices };
    },
    { connection }
  );

  const recoveryWorker = new Worker(
    OUTBOX_RECOVERY_QUEUE_NAME,
    async () => {
      return outboxRecoveryService.recoverUnknownOutboxJobs();
    },
    { connection }
  );

  const reconciliationWorker = new Worker(
    BOOKS_RECONCILIATION_QUEUE_NAME,
    async () => {
      const [rec, prunedCount] = await Promise.all([
        booksReverseSyncService.runScheduledReconciliation({ dryRun: false }),
        pruneExpiredApiLogs(env.API_LOG_RETENTION_DAYS),
      ]);
      return { ...rec, prunedExpiredApiLogs: prunedCount };
    },
    { connection }
  );

  const target = 'host' in connection ? `${connection.host}:${connection.port}` : 'configured-redis';
  console.info(
    `Worker initialized (${env.NODE_ENV}); Redis: ${target}; queues: ${MILESTONE_INVOICE_QUEUE_NAME}, ${OUTBOX_RECOVERY_QUEUE_NAME}, ${BOOKS_RECONCILIATION_QUEUE_NAME}.`
  );

  return {
    async close() {
      await Promise.all([
        invoiceWorker.close(),
        recoveryWorker.close(),
        reconciliationWorker.close(),
      ]);
      await Promise.all([
        invoiceQueue.close(),
        recoveryQueue.close(),
        reconciliationQueue.close(),
      ]);
      await disconnectPrisma();
    },
  };
}

if (require.main === module) {
  void startWorker().then((handle) => {
    if (handle.skippedDueToHttpCronMode) {
      process.exit(0);
    }
    const shutdown = () => {
      void handle.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}
