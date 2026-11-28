import { OAuthProvider } from '@prisma/client';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../backend/src/app';
import { env } from '../backend/src/config/env';
import { buildRedisConnectionOptions } from '../backend/src/lib/redis';
import { createZohoQuotaGuard } from '../backend/src/lib/zohoQuotaGuard';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import {
  createScheduledJobsService,
  type TickLockRepository,
} from '../backend/src/modules/reconciliation/scheduledJobsService';
import { createWebhookRouter } from '../backend/src/modules/reconciliation/webhook.routes';
import { startWorker } from '../backend/src/worker';

function makeLockRepo(acquired = true): TickLockRepository & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async acquireLock() {
      calls.push('acquire');
      return { acquired };
    },
    async releaseLock() {
      calls.push('release');
    },
  };
}

describe('Task 020 — Zero-Cost HTTP-Cron Scheduler, Concurrency, Failure Safety & Redis TLS', () => {
  it('1. enforces internal API authentication on POST /api/webhooks/jobs/tick and runs steps sequentially', async () => {
    const order: string[] = [];
    const lockRepo = makeLockRepo(true);

    const jobsService = createScheduledJobsService({
      lockRepository: lockRepo,
      quotaGuard: createZohoQuotaGuard({ persistToStore: false }),
      processDueScheduledInvoices: async ({ dryRun } = {}) => {
        order.push(`invoices:${String(dryRun)}`);
        return {
          evaluatedAt: '2026-11-28T18:00:00.000Z',
          dueCount: 1,
          results: [
            {
              outcome: 'CREATED',
              creationOutcome: 'CREATED',
              taxMode: 'DEMO_SIMULATED_VAT',
              milestoneType: 'GO_LIVE',
              idempotencyKey: 'inv-k1',
              dryRun: Boolean(dryRun),
              correlationId: 'c1',
              crmDealId: 'D1',
              dealId: 'd1',
              milestoneId: 'm1',
              invoiceId: 'i1',
              zohoInvoiceId: 'zi1',
              zohoInvoiceNumber: 'INV-10',
              zohoSalesOrderId: 'so1',
              zohoContactId: 'zc1',
              subtotalAmount: '36000.00',
              actualTaxAmount: '0.00',
              simulatedVatAmount: '1800.00',
              totalAmount: '37800.00',
              dueDate: '2026-12-15',
              scheduledMilestones: [],
            },
          ],
        };
      },
      recoverUnknownOutboxJobs: async () => {
        order.push('outbox');
        return {
          evaluatedAt: '2026-11-28T18:00:00.000Z',
          correlationId: 'c1',
          skippedDueToQuotaPause: false,
          scannedCount: 0,
          recoveredCount: 0,
          stillUnknownCount: 0,
          results: [],
          errors: [],
        };
      },
      runScheduledReconciliation: async ({ dryRun } = {}) => {
        order.push(`reconcile:${String(dryRun)}`);
        return {
          evaluatedAt: '2026-11-28T18:00:00.000Z',
          dryRun: Boolean(dryRun),
          correlationId: 'c1',
          retriedWebhookEvents: 0,
          dealsScanned: 1,
          dealsChanged: 0,
          crmUpdatesPerformed: 0,
          dealResults: [],
          errors: [],
        };
      },
      pruneExpiredApiLogs: async (days) => {
        order.push(`prune:${days}`);
        return 4;
      },
      apiLogRetentionDays: 90,
    });

    const app = createApp({
      webhookRouter: createWebhookRouter({
        scheduledJobs: jobsService,
        authMiddleware: createApiAuthMiddleware(() => 'cron-secret-key'),
      }),
    });

    const unauth = await request(app).post('/api/webhooks/jobs/tick').send({});
    expect(unauth.status).toBe(401);
    expect(order).toEqual([]);

    const okRes = await request(app)
      .post('/api/webhooks/jobs/tick')
      .set('Authorization', 'Bearer cron-secret-key')
      .send({});

    expect(okRes.status).toBe(200);
    expect(okRes.body.overallSuccess).toBe(true);
    expect(okRes.body.status).toBe('COMPLETED');
    expect(order).toEqual(['invoices:false', 'outbox', 'reconcile:false', 'prune:90']);
    expect(lockRepo.calls).toEqual(['acquire', 'release']);
    expect(okRes.body.steps.apiLogPrune.summary).toEqual({ retentionDays: 90, deletedCount: 4 });
  });

  it('2. blocks overlapping concurrent cron ticks (in-process & DB lock) returning HTTP 409 without duplicate runs', async () => {
    let releaseFirstRun!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirstRun = resolve;
    });
    let markFirstEntered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      markFirstEntered = resolve;
    });

    const processMock = vi.fn(async () => {
      markFirstEntered();
      await firstGate;
      return {
        evaluatedAt: '2026-11-28T18:00:00.000Z',
        dueCount: 0,
        results: [],
      };
    });

    const jobsService = createScheduledJobsService({
      lockRepository: makeLockRepo(true),
      quotaGuard: createZohoQuotaGuard({ persistToStore: false }),
      processDueScheduledInvoices: processMock,
      recoverUnknownOutboxJobs: async () => ({
        evaluatedAt: '2026-11-28T18:00:00.000Z',
        correlationId: 'c1',
        skippedDueToQuotaPause: false,
        scannedCount: 0,
        recoveredCount: 0,
        stillUnknownCount: 0,
        results: [],
        errors: [],
      }),
      runScheduledReconciliation: async () => ({
        evaluatedAt: '2026-11-28T18:00:00.000Z',
        dryRun: false,
        correlationId: 'c1',
        retriedWebhookEvents: 0,
        dealsScanned: 0,
        dealsChanged: 0,
        crmUpdatesPerformed: 0,
        dealResults: [],
        errors: [],
      }),
      pruneExpiredApiLogs: async () => 0,
    });

    const app = createApp({
      webhookRouter: createWebhookRouter({
        scheduledJobs: jobsService,
        authMiddleware: createApiAuthMiddleware(() => 'cron-secret-key'),
      }),
    });

    const firstReq = request(app)
      .post('/api/webhooks/jobs/tick')
      .set('Authorization', 'Bearer cron-secret-key')
      .send({})
      .then((res) => res);

    await firstEntered;

    const secondReq = await request(app)
      .post('/api/webhooks/jobs/tick')
      .set('Authorization', 'Bearer cron-secret-key')
      .send({});

    expect(secondReq.status).toBe(409);
    expect(secondReq.body.skippedDueToConcurrentRun).toBe(true);
    expect(secondReq.body.status).toBe('ALREADY_RUNNING');

    releaseFirstRun();
    const firstDone = await firstReq;
    expect(firstDone.status).toBe(200);
    expect(processMock).toHaveBeenCalledTimes(1);

    // Cross-process DB lock rejection also blocks with 409
    const busyProcessMock = vi.fn();
    const lockedJobs = createScheduledJobsService({
      lockRepository: makeLockRepo(false),
      processDueScheduledInvoices: busyProcessMock,
    });
    const crossApp = createApp({
      webhookRouter: createWebhookRouter({
        scheduledJobs: lockedJobs,
        authMiddleware: createApiAuthMiddleware(() => 'cron-secret-key'),
      }),
    });
    const busyRes = await request(crossApp)
      .post('/api/webhooks/jobs/tick')
      .set('Authorization', 'Bearer cron-secret-key')
      .send({});
    expect(busyRes.status).toBe(409);
    expect(busyProcessMock).not.toHaveBeenCalled();
  });

  it('3. isolates partial failures without silent success, redacts secrets/stack traces, and respects quota pause', async () => {
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const lockRepo = makeLockRepo(true);

    const partialJobs = createScheduledJobsService({
      lockRepository: lockRepo,
      quotaGuard: createZohoQuotaGuard({ persistToStore: false }),
      processDueScheduledInvoices: async () => {
        const err = new Error(
          'Zoho failed Authorization: Bearer secret-bearer-999&access_token=secret-access-888\n    at secretStack (/internal/file.ts:44:9)'
        );
        throw err;
      },
      recoverUnknownOutboxJobs: async () => ({
        evaluatedAt: '2026-11-28T18:00:00.000Z',
        correlationId: 'c1',
        skippedDueToQuotaPause: false,
        scannedCount: 1,
        recoveredCount: 1,
        stillUnknownCount: 0,
        results: [],
        errors: [],
      }),
      runScheduledReconciliation: async () => ({
        evaluatedAt: '2026-11-28T18:00:00.000Z',
        dryRun: false,
        correlationId: 'c1',
        retriedWebhookEvents: 0,
        dealsScanned: 1,
        dealsChanged: 0,
        crmUpdatesPerformed: 0,
        dealResults: [],
        errors: [{ target: 'Deal:1', message: 'client_secret=super-secret-xyz failed' }],
      }),
      pruneExpiredApiLogs: async () => 2,
    });

    const app = createApp({
      webhookRouter: createWebhookRouter({
        scheduledJobs: partialJobs,
        authMiddleware: createApiAuthMiddleware(() => 'cron-secret-key'),
      }),
    });

    const partialRes = await request(app)
      .post('/api/webhooks/jobs/tick')
      .set('Authorization', 'Bearer cron-secret-key')
      .send({});

    expect(partialRes.status).toBe(500);
    expect(partialRes.body.overallSuccess).toBe(false);
    expect(partialRes.body.status).toBe('PARTIAL_FAILURE');
    expect(partialRes.body.steps.dueMilestoneInvoices.status).toBe('FAILED');
    expect(partialRes.body.steps.outboxRecovery.status).toBe('COMPLETED');
    expect(partialRes.body.steps.booksReconciliation.status).toBe('FAILED');
    expect(partialRes.body.steps.apiLogPrune.status).toBe('COMPLETED');
    expect(lockRepo.calls).toEqual(['acquire', 'release']);

    const serialized = JSON.stringify(partialRes.body);
    expect(serialized).not.toContain('secret-bearer-999');
    expect(serialized).not.toContain('secret-access-888');
    expect(serialized).not.toContain('super-secret-xyz');
    expect(serialized).not.toContain('secretStack');
    consoleErrSpy.mockRestore();

    // Quota paused skips Zoho steps cleanly while still running local DB log pruning
    const quotaGuard = createZohoQuotaGuard({ persistToStore: false });
    await quotaGuard.recordRateLimit({
      provider: OAuthProvider.ZOHO_BOOKS,
      retryAfterHeader: '120',
    });
    const processSpy = vi.fn();
    const pausedTick = createScheduledJobsService({
      lockRepository: makeLockRepo(true),
      quotaGuard,
      processDueScheduledInvoices: processSpy,
      pruneExpiredApiLogs: async () => 5,
    });
    const pausedRes = await pausedTick.runTick();
    expect(pausedRes.overallSuccess).toBe(true);
    expect(pausedRes.skippedDueToQuotaPause).toBe(true);
    expect(pausedRes.steps.dueMilestoneInvoices.status).toBe('SKIPPED_QUOTA_PAUSED');
    expect(pausedRes.steps.outboxRecovery.status).toBe('SKIPPED_QUOTA_PAUSED');
    expect(pausedRes.steps.booksReconciliation.status).toBe('SKIPPED_QUOTA_PAUSED');
    expect(pausedRes.steps.apiLogPrune.status).toBe('COMPLETED');
    expect(processSpy).not.toHaveBeenCalled();
  });

  it('4. supports rediss:// TLS while preserving redis:// and skips BullMQ workers cleanly in http-cron mode', async () => {
    const tlsOpts = buildRedisConnectionOptions({
      redisUrl: 'rediss://default:p%40ssword@tolerant-emu-12345.upstash.io:6379',
      redisHost: 'localhost',
      redisPort: 6379,
    }) as { host?: string; port?: number; username?: string; password?: string; tls?: unknown };
    expect(tlsOpts.host).toBe('tolerant-emu-12345.upstash.io');
    expect(tlsOpts.port).toBe(6379);
    expect(tlsOpts.username).toBe('default');
    expect(tlsOpts.password).toBe('p@ssword');
    expect(tlsOpts.tls).toEqual({});

    const plainOpts = buildRedisConnectionOptions({
      redisUrl: 'redis://localhost:6379',
      redisHost: 'localhost',
      redisPort: 6379,
    }) as { host?: string; tls?: unknown };
    expect(plainOpts.host).toBe('localhost');
    expect(plainOpts.tls).toBeUndefined();

    // Production Docker/BullMQ mode remains the default
    expect(env.WORKER_MODE).toBe('bullmq');

    // HTTP-cron mode refuses to start BullMQ workers / connect to Redis
    const workerHandle = await startWorker({ workerMode: 'http-cron' });
    expect(workerHandle.skippedDueToHttpCronMode).toBe(true);
    await workerHandle.close();
  });
});
