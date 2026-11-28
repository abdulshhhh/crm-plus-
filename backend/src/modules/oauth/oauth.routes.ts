import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireApiAuth } from '../../middleware/auth';
import { parseProviderParam } from './oauthConfig';
import { oauthTokenService } from './oauthTokenService';

export interface OAuthRouterDeps {
  tokenService?: typeof oauthTokenService;
  authMiddleware?: typeof requireApiAuth;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

export function createOAuthRouter(deps: OAuthRouterDeps = {}): Router {
  const router = Router();
  const tokenService = deps.tokenService ?? oauthTokenService;
  const authMiddleware = deps.authMiddleware ?? requireApiAuth;

  // Authenticated connection-status endpoints for the frontend
  router.get(
    '/connections',
    authMiddleware,
    asyncHandler(async (_req, res) => {
      const connections = await tokenService.getAllConnectionStatuses();
      res.status(200).json({ connections });
    })
  );

  router.get(
    '/connections/:provider',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const provider = parseProviderParam(String(req.params.provider));
      const connection = await tokenService.getConnectionStatus(provider);
      res.status(200).json({ connection });
    })
  );

  // Authenticated OAuth initiation & management endpoints
  router.get(
    '/:provider/authorize',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const provider = parseProviderParam(String(req.params.provider));
      const result = tokenService.getAuthorizationUrl(provider);
      res.status(200).json(result);
    })
  );

  router.post(
    '/:provider/refresh',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const provider = parseProviderParam(String(req.params.provider));
      const connection = await tokenService.refreshConnection(provider);
      res.status(200).json({ connection });
    })
  );

  router.post(
    '/:provider/disconnect',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const provider = parseProviderParam(String(req.params.provider));
      const connection = await tokenService.revokeConnection(provider);
      res.status(200).json({ connection });
    })
  );

  // Zoho Accounts OAuth browser callback (authenticated via HMAC-signed state)
  router.get(
    '/:provider/callback',
    asyncHandler(async (req, res) => {
      const provider = parseProviderParam(String(req.params.provider));
      const query = req.query as Record<string, string | undefined>;

      const connection = await tokenService.handleCallback({
        provider,
        code: query.code,
        state: query.state,
        error: query.error,
        errorDescription: query.error_description,
        correlationId: req.header('x-correlation-id') ?? crypto.randomUUID(),
      });

      res.status(200).json({
        status: 'connected',
        connection,
      });
    })
  );

  return router;
}

export const oauthRouter = createOAuthRouter();
