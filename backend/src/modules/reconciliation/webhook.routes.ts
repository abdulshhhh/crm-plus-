import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireApiAuth } from '../../middleware/auth';
import { AppError } from '../../middleware/errorHandler';
import { closedWonSyncService } from './closedWonSyncService';
import { dealLifecycleService, verifyCrmWebhookSecret } from './dealLifecycleService';
import {
  booksReverseSyncService,
  type HandleBooksWebhookInput,
} from './reverseSyncService';
import { scheduledJobsService } from './scheduledJobsService';

export type RawBodyRequest = Request & { rawBody?: string };

export interface WebhookRouterDeps {
  reverseSyncService?: Pick<
    typeof booksReverseSyncService,
    'handleBooksWebhook' | 'runScheduledReconciliation'
  >;
  dealLifecycle?: Pick<typeof dealLifecycleService, 'evaluateAndHandleCrmDealChange'>;
  closedWonSync?: Pick<typeof closedWonSyncService, 'enqueueClosedWonDeal'>;
  scheduledJobs?: Pick<typeof scheduledJobsService, 'runTick'>;
  authMiddleware?: typeof requireApiAuth;
  crmWebhookSecret?: string;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

export function createWebhookRouter(deps: WebhookRouterDeps = {}): Router {
  const router = Router();
  const reverseSyncService = deps.reverseSyncService ?? booksReverseSyncService;
  const dealLifecycle = deps.dealLifecycle ?? dealLifecycleService;
  const closedWonSync = deps.closedWonSync ?? closedWonSyncService;
  const scheduledJobs = deps.scheduledJobs ?? scheduledJobsService;
  const authMiddleware = deps.authMiddleware ?? requireApiAuth;

  /**
   * Inbound Zoho Books webhook receiver (authenticated via X-Zoho-Webhook-Signature HMAC-SHA256).
   */
  router.post(
    '/zoho-books',
    asyncHandler(async (req, res) => {
      const rawReq = req as RawBodyRequest;
      const correlationId = req.header('x-correlation-id') ?? crypto.randomUUID();

      const input: HandleBooksWebhookInput = {
        headers: req.headers,
        query: req.query as Record<string, unknown>,
        body: req.body,
        rawBody: rawReq.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {})),
        contentType: req.header('content-type'),
        correlationId,
      };

      const result = await reverseSyncService.handleBooksWebhook(input);
      res.status(200).json(result);
    })
  );

  /**
   * Inbound Zoho CRM deal lifecycle webhook (authenticated via CRM_WEBHOOK_SECRET).
   * Detects deal stage reopens or contract amount changes after Sales Order creation.
   */
  router.post(
    '/zoho-crm',
    asyncHandler(async (req, res) => {
      const provided =
        req.header('x-crm-webhook-secret') ??
        req.header('x-zoho-webhook-secret') ??
        (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');

      verifyCrmWebhookSecret({
        providedSecret: provided,
        expectedSecret: deps.crmWebhookSecret,
      });

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const dealObj =
        body.deal && typeof body.deal === 'object' && !Array.isArray(body.deal)
          ? (body.deal as Record<string, unknown>)
          : body;

      const crmDealId = String(dealObj.crmDealId ?? dealObj.id ?? body.crmDealId ?? '').trim();
      if (!crmDealId) {
        throw new AppError('CRM Deal ID is required in CRM webhook payload', 400, 'INVALID_CRM_WEBHOOK');
      }

      const crmStage =
        typeof (dealObj.Stage ?? dealObj.stage) === 'string'
          ? String(dealObj.Stage ?? dealObj.stage).trim()
          : null;
      const crmAmount =
        typeof (dealObj.Amount ?? dealObj.amount) === 'number' ||
        typeof (dealObj.Amount ?? dealObj.amount) === 'string'
          ? ((dealObj.Amount ?? dealObj.amount) as number | string)
          : null;
      const externalEventId =
        req.header('x-zoho-event-id') ??
        (typeof body.event_id === 'string' ? body.event_id : null);
      const correlationId = req.header('x-correlation-id') ?? crypto.randomUUID();

      const result = await dealLifecycle.evaluateAndHandleCrmDealChange({
        crmDealId,
        crmStage,
        crmAmount,
        source: 'CRM_WEBHOOK',
        externalEventId,
        correlationId,
      });

      if (result.action === 'UNCHANGED' && crmStage === 'Closed Won') {
        const enqueueRes = await closedWonSync.enqueueClosedWonDeal({
          crmDealId,
          crmAmount,
          externalEventId,
          correlationId,
        });
        res.status(enqueueRes.queued ? 202 : 200).json({
          ...enqueueRes,
          lifecycleAction: result.action,
        });
        return;
      }

      res.status(200).json(result);
    })
  );

  /**
   * Internal authenticated reconciliation trigger (defaults to dryRun unless `{ dryRun: false }` or `?execute=true`).
   */
  router.post(
    '/reconcile/zoho-books',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const correlationId = req.header('x-correlation-id') ?? crypto.randomUUID();
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        crmDealId?: string;
        dryRun?: boolean;
        checkCrmDrift?: boolean;
      };
      const dryRun =
        body.dryRun !== undefined ? Boolean(body.dryRun) : req.query.execute !== 'true';

      const result = await reverseSyncService.runScheduledReconciliation({
        crmDealId: body.crmDealId,
        dryRun,
        correlationId,
        checkCrmDrift: body.checkCrmDrift,
      });
      res.status(200).json(result);
    })
  );

  /**
   * Internal authenticated HTTP cron sweep (`POST /api/webhooks/jobs/tick`).
   * Executes due milestone invoices, forward UNKNOWN outbox recovery,
   * Zoho Books reconciliation, and ApiLog retention pruning sequentially.
   */
  router.post(
    '/jobs/tick',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const correlationId = req.header('x-correlation-id') ?? crypto.randomUUID();
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        dryRun?: boolean;
      };
      const dryRun = body.dryRun === true || req.query.dryRun === 'true';

      const result = await scheduledJobs.runTick({
        dryRun,
        correlationId,
      });

      const statusCode = result.skippedDueToConcurrentRun
        ? 409
        : result.overallSuccess
          ? 200
          : 500;
      res.status(statusCode).json(result);
    })
  );

  return router;
}

export const webhookRouter = createWebhookRouter();
