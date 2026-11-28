import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireApiAuth } from '../../middleware/auth';
import { connectivityService } from './connectivityService';

export interface ConnectivityRouterDeps {
  service?: typeof connectivityService;
  authMiddleware?: typeof requireApiAuth;
}

export function createConnectivityRouter(deps: ConnectivityRouterDeps = {}): Router {
  const router = Router();
  const service = deps.service ?? connectivityService;
  const authMiddleware = deps.authMiddleware ?? requireApiAuth;

  router.get(
    '/zoho',
    authMiddleware,
    (req: Request, res: Response, next: NextFunction): void => {
      const correlationId = req.header('x-correlation-id') ?? crypto.randomUUID();
      void service
        .verifyZohoConnectivity(correlationId)
        .then((report) => {
          res.status(report.overallSuccess ? 200 : 502).json(report);
        })
        .catch(next);
    }
  );

  return router;
}

export const connectivityRouter = createConnectivityRouter();
