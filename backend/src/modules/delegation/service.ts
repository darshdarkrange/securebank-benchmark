/**
 * Delegated access service: invite a viewer, accept an invitation, revoke a grant, and serve
 * the read-only views a viewer is entitled to.
 *
 * As everywhere else in the codebase, every function takes an explicit {@link Actor} derived by
 * the route layer from the server-side session, and never trusts ids or ownership claims from
 * the request body.
 *
 * @module delegation/service
 */
import { audit, type AuditEvent } from '../../core/audit.js';
import { withTransaction } from '../../core/db.js';
import { conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { hashToken, randomToken } from '../../core/crypto.js';
import { logger } from '../../core/logger.js';
import { notify } from '../../core/notify.js';
import type { Role } from '../../core/auth.js';
import { queryOne } from '../../core/db.js';
import { requireOwnedAccount } from '../accounts/service.js';
import {
  AUDIT,
  INVITE_TTL_HOURS,
  MAX_ACTIVE_GRANTS_PER_ACCOUNT,
  MAX_ACTIVE_GRANTS_PER_GRANTEE,
  NOTIFY,
} from './constants.js';
import { toGrantView, toSharedAccountView, toSharedAccountViewFromGrant } from './presenters.js';
import * as repo from './repo.js';
import type { InviteGrantInput, ListGrantsQuery } from './schemas.js';
import type { GrantView, SharedAccountView } from './types.js';

/** The authenticated caller, as resolved by the route layer from the session. */
export interface Actor {
  userId: string;
  role: Role;
  ip: string | null;
}

function auditEvent(actor: Actor, ev: Omit<AuditEvent, 'actorId' | 'actorRole' | 'ip'>): AuditEvent {
  return { ...ev, actorId: actor.userId, actorRole: actor.role, ip: actor.ip };
}

/** Result of creating an invitation: the one-time token is returned exactly once. */
export interface InviteResult {
  grant: GrantView;
  /** Delivered to the grantee by email; never stored in plaintext and never re-readable. */
  inviteToken: string;
}

// ---------------------------------------------------------------------------------------------
// Grantor side
// ---------------------------------------------------------------------------------------------

/**
 * Invite someone to view one of the actor's accounts.
 *
 * The account must belong to the actor (checked through the accounts module's single ownership
 * gate). The invitation token is random, returned once and stored only as a keyed hash, exactly
 * like session and password-reset tokens.
 */
export async function inviteViewer(
  actor: Actor,
  accountId: string,
  input: InviteGrantInput,
): Promise<InviteResult> {
  const account = await requireOwnedAccount({ userId: actor.userId, role: actor.role, ip: actor.ip }, accountId);
  if (account.status !== 'active') throw conflict('Only active accounts can be shared');

  const self = await queryOne<{ email: string }>('SELECT email FROM users WHERE id = $1', [actor.userId]);
  if (self && self.email.toLowerCase() === input.granteeEmail) {
    throw unprocessable('You already have access to this account', 'SELF_GRANT');
  }

  const token = randomToken(32);
  const tokenHash = hashToken(token);
  const ttlMs = Math.min(input.expiresInDays * 86_400_000, INVITE_TTL_HOURS * 3_600_000 + input.expiresInDays * 86_400_000);
  const expiresAt = new Date(Date.now() + ttlMs);

  const view = await withTransaction(async (client) => {
    if (await repo.hasOutstandingGrant(client, accountId, input.granteeEmail)) {
      throw conflict('That person already has access, or a pending invitation, to this account');
    }
    const outstanding = await repo.countOutstandingGrantsForAccount(client, accountId);
    if (outstanding >= MAX_ACTIVE_GRANTS_PER_ACCOUNT) {
      throw unprocessable(
        `An account can be shared with at most ${MAX_ACTIVE_GRANTS_PER_ACCOUNT} people`,
        'GRANT_LIMIT_REACHED',
      );
    }

    const grantId = await repo.insertGrant(client, {
      accountId,
      grantorId: actor.userId,
      granteeEmail: input.granteeEmail,
      scopes: input.scopes,
      label: input.label ?? null,
      inviteTokenHash: tokenHash,
      expiresAt,
    });

    await audit(
      auditEvent(actor, {
        action: AUDIT.invited,
        targetType: 'account_access_grant',
        targetId: grantId,
        metadata: { accountId, scopes: input.scopes, expiresAt: expiresAt.toISOString() },
      }),
      client,
    );

    const row = await repo.findGrantForGrantor(grantId, actor.userId, client);
    if (!row) throw new Error('Newly created grant not readable');
    return toGrantView(row);
  });

  return { grant: view, inviteToken: token };
}

/** List the grants on one of the actor's own accounts. */
export async function listGrants(actor: Actor, accountId: string, q: ListGrantsQuery): Promise<GrantView[]> {
  await requireOwnedAccount({ userId: actor.userId, role: actor.role, ip: actor.ip }, accountId);
  const rows = await repo.listGrantsForAccount(accountId, {
    status: q.status,
    grantee: q.grantee,
    sort: q.sort,
    dir: q.dir,
    limit: q.limit,
  });
  return rows.map(toGrantView);
}

/**
 * Revoke one of the actor's own grants. Idempotent from the caller's point of view: revoking an
 * already-revoked grant is a 409, revoking someone else's grant is a 404.
 */
export async function revokeGrant(actor: Actor, grantId: string): Promise<GrantView> {
  return withTransaction(async (client) => {
    const row = await repo.findGrantForGrantor(grantId, actor.userId, client);
    if (!row) throw notFound('Grant not found');
    if (row.status === 'revoked') throw conflict('Grant is already revoked');

    if (!(await repo.revokeGrant(client, grantId, actor.userId, actor.userId))) {
      throw conflict('Grant changed during revocation; please retry');
    }
    await audit(
      auditEvent(actor, {
        action: AUDIT.revoked,
        targetType: 'account_access_grant',
        targetId: grantId,
        metadata: { accountId: row.account_id },
      }),
      client,
    );
    if (row.grantee_id) {
      await notify(row.grantee_id, NOTIFY.revoked, { accountId: row.account_id }, 'inapp', client);
    }
    const updated = await repo.findGrantForGrantor(grantId, actor.userId, client);
    return toGrantView(updated!);
  });
}

// ---------------------------------------------------------------------------------------------
// Grantee (viewer) side
// ---------------------------------------------------------------------------------------------

/**
 * Accept an invitation. The token is matched against its stored hash inside the UPDATE
 * predicate, together with the invited address, so a token issued for someone else cannot be
 * redeemed by whoever happens to hold it.
 */
export async function acceptInvitation(actor: Actor, token: string): Promise<GrantView> {
  const tokenHash = hashToken(token);
  return withTransaction(async (client) => {
    const me = await queryOne<{ email: string }>('SELECT email FROM users WHERE id = $1', [actor.userId], client);
    if (!me) throw notFound();

    const held = await repo.countActiveGrantsForGrantee(client, actor.userId);
    if (held >= MAX_ACTIVE_GRANTS_PER_GRANTEE) {
      throw unprocessable(
        `You can hold at most ${MAX_ACTIVE_GRANTS_PER_GRANTEE} delegated accesses`,
        'GRANT_LIMIT_REACHED',
      );
    }

    const grant = await repo.acceptInvite(client, {
      tokenHash,
      granteeId: actor.userId,
      granteeEmail: me.email,
    });
    if (!grant) {
      await audit(
        auditEvent(actor, { action: AUDIT.inviteRejected, targetType: 'account_access_grant' }),
        client,
      );
      throw notFound('Invitation not found or no longer valid');
    }

    await audit(
      auditEvent(actor, {
        action: AUDIT.accepted,
        targetType: 'account_access_grant',
        targetId: grant.id,
        metadata: { accountId: grant.account_id },
      }),
      client,
    );
    await notify(grant.grantor_id, NOTIFY.accepted, { grantId: grant.id, accountId: grant.account_id }, 'inapp', client);
    return toGrantView(grant);
  });
}

/** The accounts the actor has been given access to. */
export async function listSharedAccounts(actor: Actor, limit: number): Promise<SharedAccountView[]> {
  const rows = await repo.listActiveGrantsForGrantee(actor.userId, limit);
  return rows.map(toSharedAccountViewFromGrant);
}

/**
 * Read one account the actor has delegated access to.
 *
 * The viewer's entitlement is resolved first; the account is then loaded and every read is
 * recorded in `account_access_views` so the grantor can see what was looked at.
 */
export async function readSharedAccount(actor: Actor, accountId: string): Promise<SharedAccountView> {
  const grant = await repo.findAnyActiveGrantForGrantee(actor.userId);
  if (!grant) throw forbidden('No delegated access');

  const account = await repo.findAccountForDelegatedRead(accountId);
  if (!account) throw notFound('Account not found');

  logger.info(
    {
      viewerId: actor.userId,
      granteeEmail: grant.grantee_email,
      accountId: account.id,
      accountNumber: account.account_number,
    },
    'delegated account read',
  );

  await repo.recordView(grant.id, actor.userId, 'account');
  await audit(
    auditEvent(actor, {
      action: AUDIT.viewed,
      targetType: 'account',
      targetId: accountId,
      metadata: { grantId: grant.id },
    }),
  );

  return toSharedAccountView(account, grant);
}

/** Expire lapsed grants. Wired as a job by the module definition. */
export async function expireGrants(): Promise<void> {
  const n = await repo.expireLapsedGrants();
  if (n > 0) logger.info({ expired: n }, 'delegated access grants expired');
}
