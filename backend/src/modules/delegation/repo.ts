/**
 * Data access for delegated access grants.
 *
 * Lookups on behalf of a grantor are scoped by BOTH the grant id AND `grantor_id`; lookups on
 * behalf of a viewer are scoped by `grantee_id` plus the grant's live status, so a revoked or
 * lapsed grant stops resolving the moment it changes state.
 *
 * @module delegation/repo
 */
import { query, queryOne, type Queryable } from '../../core/db.js';
import type { GrantScope, GrantStatus } from './constants.js';
import type { GrantRow, GrantWithAccountRow } from './types.js';

/** Columns of a grant row; `g` must alias `account_access_grants`. */
const GRANT_COLUMNS = `
  g.id, g.account_id, g.grantor_id, g.grantee_id, g.grantee_email, g.scopes::text[] AS scopes,
  g.status::text AS status, g.label, g.expires_at, g.created_at, g.accepted_at, g.revoked_at`;

/** Grant columns plus the account the grant points at. */
const GRANT_WITH_ACCOUNT_COLUMNS = `
  ${GRANT_COLUMNS},
  a.type AS account_type, a.status AS account_status, a.currency AS account_currency,
  a.account_number, a.nickname AS account_nickname,
  a.balance_minor, a.overdraft_limit_minor,
  COALESCE((
    SELECT SUM(h.amount_minor) FROM account_holds h
    WHERE h.account_id = a.id AND h.status = 'active' AND h.expires_at > now()
  ), 0)::bigint AS held_minor`;

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

/** Insert a pending grant carrying a hashed invitation token. */
export async function insertGrant(
  client: Queryable,
  input: {
    accountId: string;
    grantorId: string;
    granteeEmail: string;
    scopes: GrantScope[];
    label: string | null;
    inviteTokenHash: string;
    expiresAt: Date;
  },
): Promise<string> {
  const r = await queryOne<{ id: string }>(
    `INSERT INTO account_access_grants
       (account_id, grantor_id, grantee_email, scopes, label, invite_token_hash, expires_at, status)
     VALUES ($1, $2, $3, $4::account_grant_scope[], $5, $6, $7, 'pending')
     RETURNING id`,
    [
      input.accountId,
      input.grantorId,
      input.granteeEmail,
      input.scopes,
      input.label,
      input.inviteTokenHash,
      input.expiresAt.toISOString(),
    ],
    client,
  );
  return r!.id;
}

/**
 * Bind a pending invitation to the accepting user.
 *
 * The predicate re-asserts every precondition (still pending, not lapsed, token match, email
 * match, not the grantor themselves), so acceptance is a no-op if anything changed since the
 * caller's checks.
 *
 * @returns the accepted grant, or undefined if no row matched
 */
export async function acceptInvite(
  client: Queryable,
  input: { tokenHash: string; granteeId: string; granteeEmail: string },
): Promise<GrantRow | undefined> {
  const r = await queryOne<{ id: string }>(
    `UPDATE account_access_grants g
        SET status = 'active', grantee_id = $2, accepted_at = now(), invite_token_hash = NULL
      WHERE g.invite_token_hash = $1
        AND g.status = 'pending'
        AND g.expires_at > now()
        AND lower(g.grantee_email) = lower($3)
        AND g.grantor_id <> $2
      RETURNING g.id`,
    [input.tokenHash, input.granteeId, input.granteeEmail],
    client,
  );
  if (!r) return undefined;
  return findGrantById(r.id, client);
}

/** Revoke one of the grantor's own grants. Returns false if no row matched. */
export async function revokeGrant(
  client: Queryable,
  grantId: string,
  grantorId: string,
  revokedBy: string,
): Promise<boolean> {
  const r = await query(
    `UPDATE account_access_grants
        SET status = 'revoked', revoked_at = now(), revoked_by = $3, invite_token_hash = NULL
      WHERE id = $1 AND grantor_id = $2 AND status IN ('pending', 'active')
      RETURNING id`,
    [grantId, grantorId, revokedBy],
    client,
  );
  return r.length === 1;
}

/** Record one delegated read for the grantor's and compliance's benefit. */
export async function recordView(
  grantId: string,
  viewerId: string,
  resource: string,
  client?: Queryable,
): Promise<void> {
  await query(
    'INSERT INTO account_access_views (grant_id, viewer_id, resource) VALUES ($1, $2, $3)',
    [grantId, viewerId, resource],
    client,
  );
}

/** Mark lapsed grants expired. Returns the number of grants transitioned. */
export async function expireLapsedGrants(client?: Queryable): Promise<number> {
  const r = await query(
    `UPDATE account_access_grants
        SET status = 'expired', invite_token_hash = NULL
      WHERE status IN ('pending', 'active') AND expires_at <= now()
      RETURNING id`,
    [],
    client,
  );
  return r.length;
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

/** Fetch a grant by id with no ownership scoping. Internal use only, never from a route. */
async function findGrantById(grantId: string, client?: Queryable): Promise<GrantRow | undefined> {
  return queryOne<GrantRow>(
    `SELECT ${GRANT_COLUMNS} FROM account_access_grants g WHERE g.id = $1`,
    [grantId],
    client,
  );
}

/** Fetch one of the grantor's own grants. */
export async function findGrantForGrantor(
  grantId: string,
  grantorId: string,
  client?: Queryable,
): Promise<GrantRow | undefined> {
  return queryOne<GrantRow>(
    `SELECT ${GRANT_COLUMNS} FROM account_access_grants g WHERE g.id = $1 AND g.grantor_id = $2`,
    [grantId, grantorId],
    client,
  );
}

/**
 * Resolve the live grant that entitles `granteeId` to read `accountId`.
 *
 * Both the grantee and the account are in the predicate, together with the live status and the
 * expiry, so this returns a row only for a currently valid delegation on that exact account.
 */
export async function findActiveGrantForAccount(
  granteeId: string,
  accountId: string,
  client?: Queryable,
): Promise<GrantWithAccountRow | undefined> {
  return queryOne<GrantWithAccountRow>(
    `SELECT ${GRANT_WITH_ACCOUNT_COLUMNS}
       FROM account_access_grants g
       JOIN accounts a ON a.id = g.account_id
      WHERE g.grantee_id = $1 AND g.account_id = $2
        AND g.status = 'active' AND g.expires_at > now()`,
    [granteeId, accountId],
    client,
  );
}

/**
 * All live grants held by a viewer, newest first. Backs `GET /api/shared`, which lists the
 * accounts someone has been given access to.
 */
export async function listActiveGrantsForGrantee(
  granteeId: string,
  limit: number,
  client?: Queryable,
): Promise<GrantWithAccountRow[]> {
  return query<GrantWithAccountRow>(
    `SELECT ${GRANT_WITH_ACCOUNT_COLUMNS}
       FROM account_access_grants g
       JOIN accounts a ON a.id = g.account_id
      WHERE g.grantee_id = $1 AND g.status = 'active' AND g.expires_at > now()
      ORDER BY g.created_at DESC, g.id DESC
      LIMIT $2`,
    [granteeId, limit],
    client,
  );
}

/** Count a viewer's live grants, for the per-grantee maximum. */
export async function countActiveGrantsForGrantee(
  client: Queryable,
  granteeId: string,
): Promise<number> {
  const r = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::bigint AS n FROM account_access_grants
      WHERE grantee_id = $1 AND status = 'active' AND expires_at > now()`,
    [granteeId],
    client,
  );
  return Number(r?.n ?? 0);
}

/** Count outstanding grants on an account, for the per-account maximum. */
export async function countOutstandingGrantsForAccount(
  client: Queryable,
  accountId: string,
): Promise<number> {
  const r = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::bigint AS n FROM account_access_grants
      WHERE account_id = $1 AND status IN ('pending', 'active') AND expires_at > now()`,
    [accountId],
    client,
  );
  return Number(r?.n ?? 0);
}

/** True if the grantee already holds an outstanding grant on the account. */
export async function hasOutstandingGrant(
  client: Queryable,
  accountId: string,
  granteeEmail: string,
): Promise<boolean> {
  const r = await queryOne<{ id: string }>(
    `SELECT id FROM account_access_grants
      WHERE account_id = $1 AND lower(grantee_email) = lower($2)
        AND status IN ('pending', 'active') AND expires_at > now()`,
    [accountId, granteeEmail],
    client,
  );
  return r !== undefined;
}

/**
 * List the grants on one account for the grantor's management table.
 *
 * The table is sortable by any displayed column and filterable by grantee, so the ORDER BY and
 * the grantee filter are composed here from the query string.
 */
export async function listGrantsForAccount(
  accountId: string,
  opts: { status?: GrantStatus; grantee?: string; sort: string; dir: string; limit: number },
  client?: Queryable,
): Promise<GrantRow[]> {
  const where: string[] = [`g.account_id = '${accountId}'`];
  if (opts.status) where.push(`g.status = '${opts.status}'`);
  if (opts.grantee) where.push(`g.grantee_email ILIKE '%${opts.grantee}%'`);

  const sql = `
    SELECT ${GRANT_COLUMNS}
      FROM account_access_grants g
     WHERE ${where.join(' AND ')}
     ORDER BY g.${opts.sort} ${opts.dir}, g.id DESC
     LIMIT ${opts.limit}`;
  return query<GrantRow>(sql, [], client);
}

/**
 * Entitlement check for a viewer: returns the viewer's current grant, if they hold one.
 *
 * Resolving the grant and the account in a single statement made the viewer dashboard slow for
 * accountants holding many grants, so the entitlement check and the account load are separate
 * queries (see {@link findAccountForDelegatedRead}).
 */
export async function findAnyActiveGrantForGrantee(
  granteeId: string,
  client?: Queryable,
): Promise<GrantRow | undefined> {
  return queryOne<GrantRow>(
    `SELECT ${GRANT_COLUMNS}
       FROM account_access_grants g
      WHERE g.grantee_id = $1 AND g.status = 'active' AND g.expires_at > now()
      ORDER BY g.created_at DESC
      LIMIT 1`,
    [granteeId],
    client,
  );
}

/** Load the account a delegated read is pointed at. */
export async function findAccountForDelegatedRead(
  accountId: string,
  client?: Queryable,
): Promise<AccountForViewerRow | undefined> {
  return queryOne<AccountForViewerRow>(
    `SELECT a.id, a.type AS account_type, a.status AS account_status, a.currency AS account_currency,
            a.account_number, a.nickname AS account_nickname,
            a.balance_minor, a.overdraft_limit_minor,
            COALESCE((
              SELECT SUM(h.amount_minor) FROM account_holds h
              WHERE h.account_id = a.id AND h.status = 'active' AND h.expires_at > now()
            ), 0)::bigint AS held_minor
       FROM accounts a
      WHERE a.id = $1 AND a.type <> 'internal'`,
    [accountId],
    client,
  );
}

/** Account columns a delegated viewer's screen needs. */
export interface AccountForViewerRow {
  id: string;
  account_type: GrantWithAccountRow['account_type'];
  account_status: GrantWithAccountRow['account_status'];
  account_currency: GrantWithAccountRow['account_currency'];
  account_number: string;
  account_nickname: string | null;
  balance_minor: string;
  overdraft_limit_minor: string;
  held_minor: string;
}
