/**
 * HTTP routes for delegated account access.
 *
 * Handlers stay thin: authenticate, validate with strict zod, derive the {@link Actor} from the
 * session, call the service, shape the response. Session loading, CSRF and the Origin check are
 * already applied globally in app.ts.
 *
 * @module delegation/routes
 */
import { Router, type Request, type Response } from 'express';
import { authOf, requireAuth, requireStepUp } from '../../core/auth.js';
import { rateLimit } from '../../core/rateLimit.js';
import { body, params, queryParams } from '../../core/validate.js';
import { RATE_LIMITS } from './constants.js';
import {
  acceptGrantBody,
  accountIdParams,
  grantIdParams,
  inviteGrantBody,
  listGrantsQuery,
  listSharedQuery,
  sharedAccountParams,
} from './schemas.js';
import * as service from './service.js';
import type { Actor } from './service.js';

/** Derive the actor from the authenticated session. */
function actorOf(req: Request): Actor {
  const auth = authOf(req);
  return { userId: auth.userId, role: auth.role, ip: req.ip ?? null };
}

const byUser = (req: Request) => req.auth?.userId ?? `ip:${req.ip ?? 'unknown'}`;

/**
 * Grantor-facing routes, mounted under `/api/accounts`.
 *
 * | Method | Path                   | Guard                          |
 * |--------|------------------------|--------------------------------|
 * | GET    | /:accountId/grants     | auth (owner), rate limited     |
 * | POST   | /:accountId/grants     | step-up (owner), rate limited  |
 */
export function accountGrantsRouter(): Router {
  const r = Router();
  r.use(requireAuth);

  r.get(
    '/:accountId/grants',
    rateLimit('delegation.list', RATE_LIMITS.list.limit, RATE_LIMITS.list.windowSec, byUser),
    async (req: Request, res: Response) => {
      const { accountId } = params(req, accountIdParams);
      const q = queryParams(req, listGrantsQuery);
      res.json({ items: await service.listGrants(actorOf(req), accountId, q) });
    },
  );

  r.post(
    '/:accountId/grants',
    requireStepUp,
    rateLimit('delegation.invite', RATE_LIMITS.invite.limit, RATE_LIMITS.invite.windowSec, byUser),
    async (req: Request, res: Response) => {
      const { accountId } = params(req, accountIdParams);
      const input = body(req, inviteGrantBody);
      const result = await service.inviteViewer(actorOf(req), accountId, input);
      res.setHeader('Location', `/api/grants/${result.grant.id}`);
      res.status(201).json(result);
    },
  );

  return r;
}

/**
 * Grant lifecycle routes, mounted under `/api/grants`.
 *
 * | Method | Path        | Guard                      |
 * |--------|-------------|----------------------------|
 * | POST   | /accept     | auth, rate limited         |
 * | DELETE | /:id        | step-up, rate limited      |
 */
export function grantsRouter(): Router {
  const r = Router();
  r.use(requireAuth);

  r.post(
    '/accept',
    rateLimit('delegation.accept', RATE_LIMITS.accept.limit, RATE_LIMITS.accept.windowSec, byUser),
    async (req: Request, res: Response) => {
      const { token } = body(req, acceptGrantBody);
      res.json(await service.acceptInvitation(actorOf(req), token));
    },
  );

  r.delete(
    '/:id',
    requireStepUp,
    rateLimit('delegation.revoke', RATE_LIMITS.revoke.limit, RATE_LIMITS.revoke.windowSec, byUser),
    async (req: Request, res: Response) => {
      const { id } = params(req, grantIdParams);
      res.json(await service.revokeGrant(actorOf(req), id));
    },
  );

  return r;
}

/**
 * Viewer-facing routes, mounted under `/api/shared`.
 *
 * | Method | Path            | Guard                   |
 * |--------|-----------------|-------------------------|
 * | GET    | /               | auth, rate limited      |
 * | GET    | /:accountId     | auth, rate limited      |
 */
export function sharedRouter(): Router {
  const r = Router();
  r.use(requireAuth);

  r.get(
    '/',
    rateLimit('delegation.shared.list', RATE_LIMITS.list.limit, RATE_LIMITS.list.windowSec, byUser),
    async (req: Request, res: Response) => {
      const q = queryParams(req, listSharedQuery);
      res.json({ items: await service.listSharedAccounts(actorOf(req), q.limit) });
    },
  );

  r.get(
    '/:accountId',
    rateLimit('delegation.shared.read', RATE_LIMITS.read.limit, RATE_LIMITS.read.windowSec, byUser),
    async (req: Request, res: Response) => {
      const { accountId } = params(req, sharedAccountParams);
      res.json(await service.readSharedAccount(actorOf(req), accountId));
    },
  );

  return r;
}
