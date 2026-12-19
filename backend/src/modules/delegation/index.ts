/**
 * Delegated access module: lets a customer grant another registered customer time-boxed,
 * read-only access to one of their accounts, and lets that viewer read what they were granted.
 *
 * Mounts:
 * - `/api/accounts` `:accountId/grants` listing and invitation (owner, step-up to invite)
 * - `/api/grants`   invitation acceptance and revocation
 * - `/api/shared`   the viewer's own dashboard: granted accounts and their balances
 *
 * Jobs:
 * - `delegation.expire` transitions lapsed grants and invitations to `expired`
 *
 * @module delegation
 */
import type { ModuleDef } from '../../core/module.js';
import { accountGrantsRouter, grantsRouter, sharedRouter } from './routes.js';
import { expireGrants } from './service.js';

export const module: ModuleDef = {
  name: 'delegation',
  mounts: [
    { basePath: '/api/accounts', router: accountGrantsRouter() },
    { basePath: '/api/grants', router: grantsRouter() },
    { basePath: '/api/shared', router: sharedRouter() },
  ],
  jobs: [{ name: 'delegation.expire', intervalMs: 15 * 60_000, run: expireGrants }],
};
