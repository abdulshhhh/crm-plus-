import { IntegrationEventStatus, OAuthProvider } from '@prisma/client';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireApiAuth } from '../../middleware/auth';
import { AppError } from '../../middleware/errorHandler';
import { customerSyncService } from '../customers/customerSyncService';
import { dealLifecycleService } from '../reconciliation/dealLifecycleService';
import { dashboardService } from './dashboardService';
import { getFinancialReportSummary } from './financialReportService';

export interface FinanceRouterDeps {
  summaryLoader?: typeof getFinancialReportSummary;
  dashboard?: Pick<
    typeof dashboardService,
    'getOverview' | 'getDealDetail' | 'getApiLogs' | 'getIntegrationEvents' | 'retryIntegrationEvent'
  >;
  dealLifecycle?: Pick<typeof dealLifecycleService, 'resolveDealHold'>;
  customerSync?: Pick<
    typeof customerSyncService,
    'listAmbiguousCustomers' | 'resolveCustomerMatch'
  >;
  authMiddleware?: typeof requireApiAuth;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

function parsePositiveInt(raw: unknown, fallback: number): number {
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function createFinanceRouter(deps: FinanceRouterDeps = {}): Router {
  const router = Router();
  const loadSummary = deps.summaryLoader ?? getFinancialReportSummary;
  const dashboard = deps.dashboard ?? dashboardService;
  const dealLifecycle = deps.dealLifecycle ?? dealLifecycleService;
  const customerSync = deps.customerSync ?? customerSyncService;
  const authMiddleware = deps.authMiddleware ?? requireApiAuth;

  router.get(
    '/summary',
    asyncHandler(async (_req, res) => {
      const summary = await loadSummary();
      res.status(200).json(summary);
    })
  );

  router.get(
    '/overview',
    asyncHandler(async (_req, res) => {
      const overview = await dashboard.getOverview();
      res.status(200).json(overview);
    })
  );

  router.get(
    '/deals/:crmDealId',
    asyncHandler(async (req, res) => {
      const crmDealId = String(req.params.crmDealId ?? '').trim();
      if (!crmDealId) {
        throw new AppError('crmDealId is required', 400, 'INVALID_DEAL_ID');
      }
      const detail = await dashboard.getDealDetail(crmDealId);
      res.status(200).json(detail);
    })
  );

  router.get(
    '/logs',
    asyncHandler(async (req, res) => {
      const providerRaw =
        typeof req.query.provider === 'string' ? req.query.provider.trim().toUpperCase() : '';
      let provider: OAuthProvider | undefined;
      if (providerRaw === 'CRM') provider = OAuthProvider.CRM;
      else if (providerRaw === 'ZOHO_BOOKS') provider = OAuthProvider.ZOHO_BOOKS;
      else if (providerRaw && providerRaw !== 'ALL') {
        throw new AppError(`Invalid provider filter "${providerRaw}"`, 400, 'INVALID_FILTER');
      }

      const statusRaw =
        typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
      let status: 'SUCCESS' | 'FAILED' | undefined;
      if (statusRaw === 'SUCCESS' || statusRaw === 'FAILED') status = statusRaw;
      else if (statusRaw && statusRaw !== 'ALL') {
        throw new AppError(`Invalid status filter "${statusRaw}"`, 400, 'INVALID_FILTER');
      }

      const logs = await dashboard.getApiLogs({
        page: parsePositiveInt(req.query.page, 1),
        pageSize: parsePositiveInt(req.query.pageSize, 20),
        provider,
        status,
        deal: typeof req.query.deal === 'string' ? req.query.deal : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });

      res.status(200).json(logs);
    })
  );

  router.get(
    '/events',
    asyncHandler(async (req, res) => {
      const statusRaw =
        typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
      let status: IntegrationEventStatus | undefined;
      if (
        statusRaw === 'RECEIVED' ||
        statusRaw === 'PROCESSING' ||
        statusRaw === 'PROCESSED' ||
        statusRaw === 'FAILED' ||
        statusRaw === 'IGNORED'
      ) {
        status = statusRaw as IntegrationEventStatus;
      } else if (statusRaw && statusRaw !== 'ALL') {
        throw new AppError(`Invalid event status filter "${statusRaw}"`, 400, 'INVALID_FILTER');
      }

      const events = await dashboard.getIntegrationEvents({
        page: parsePositiveInt(req.query.page, 1),
        pageSize: parsePositiveInt(req.query.pageSize, 20),
        status,
      });

      res.status(200).json(events);
    })
  );

  /**
   * Backend-authorized manual retry for eligible FAILED IntegrationEvents.
   * Never exposes INTERNAL_API_KEY to the browser.
   */
  router.post(
    '/events/:id/retry',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const eventId = String(req.params.id ?? '').trim();
      if (!eventId) {
        throw new AppError('Event ID is required', 400, 'INVALID_EVENT_ID');
      }
      const correlationId = req.header('x-correlation-id') ?? undefined;
      const result = await dashboard.retryIntegrationEvent(eventId, correlationId);
      res.status(200).json(result);
    })
  );

  /**
   * Backend-authorized operator resolution for Deals placed ON_HOLD due to CRM reopen or amount changes.
   */
  router.post(
    '/deals/:crmDealId/resolve-hold',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const crmDealId = String(req.params.crmDealId ?? '').trim();
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        action?: string;
        revisedSubtotalAmount?: number | string;
        notes?: string;
      };
      if (
        body.action !== 'APPROVE_CONTINUATION' &&
        body.action !== 'CANCEL_FUTURE_MILESTONES'
      ) {
        throw new AppError(
          'action must be APPROVE_CONTINUATION or CANCEL_FUTURE_MILESTONES',
          400,
          'INVALID_RESOLUTION_ACTION'
        );
      }

      const result = await dealLifecycle.resolveDealHold({
        crmDealId,
        action: body.action,
        revisedSubtotalAmount: body.revisedSubtotalAmount,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        correlationId: req.header('x-correlation-id') ?? undefined,
      });
      res.status(200).json(result);
    })
  );

  /**
   * Lists ambiguous customer matches awaiting human candidate selection.
   */
  router.get(
    '/customers/ambiguous',
    asyncHandler(async (_req, res) => {
      const items = await customerSync.listAmbiguousCustomers();
      res.status(200).json({ items });
    })
  );

  /**
   * Backend-authorized human resolution for an AMBIGUOUS customer match candidate.
   */
  router.post(
    '/customers/:crmAccountId/resolve-match',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const crmAccountId = String(req.params.crmAccountId ?? '').trim();
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        candidateZohoContactId?: string;
        resolvedBy?: string;
        notes?: string;
      };
      const candidateZohoContactId =
        typeof body.candidateZohoContactId === 'string'
          ? body.candidateZohoContactId.trim()
          : '';
      if (!crmAccountId || !candidateZohoContactId) {
        throw new AppError(
          'crmAccountId and candidateZohoContactId are required',
          400,
          'INVALID_MATCH_RESOLUTION'
        );
      }

      const result = await customerSync.resolveCustomerMatch({
        crmAccountId,
        candidateZohoContactId,
        resolvedBy: typeof body.resolvedBy === 'string' ? body.resolvedBy : undefined,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        correlationId: req.header('x-correlation-id') ?? undefined,
      });
      res.status(200).json(result);
    })
  );

  return router;
}

export const financeRouter = createFinanceRouter();
