/**
 * Row-to-view mapping for the delegated-access module.
 *
 * @module delegation/presenters
 */
import { formatMinor } from '../../core/money.js';
import { toBigInt } from '../accounts/money.js';
import { maskEmail } from '../admin/masking.js';
import type { AccountForViewerRow } from './repo.js';
import type { GrantScope } from './constants.js';
import type { GrantRow, GrantView, GrantWithAccountRow, SharedAccountView } from './types.js';

/**
 * Available balance for a delegated viewer: ledger balance plus arranged overdraft (checking
 * only) less active holds, floored at zero, mirroring the owner's own view.
 */
function availableMinor(row: AccountForViewerRow): bigint {
  if (row.account_status !== 'active') return 0n;
  const balance = toBigInt(row.balance_minor);
  const overdraft = row.account_type === 'checking' ? toBigInt(row.overdraft_limit_minor) : 0n;
  const available = balance + overdraft - toBigInt(row.held_minor);
  return available > 0n ? available : 0n;
}

/**
 * Grant as shown to the grantor. The grantee's address is masked: the grantor typed it, so they
 * already know it, and a masked value keeps screenshots of the sharing screen harmless.
 */
export function toGrantView(row: GrantRow): GrantView {
  return {
    id: row.id,
    accountId: row.account_id,
    granteeEmailMasked: maskEmail(row.grantee_email),
    scopes: row.scopes,
    status: row.status,
    label: row.label,
    createdAt: new Date(row.created_at).toISOString(),
    acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
    expiresAt: new Date(row.expires_at).toISOString(),
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
  };
}

/**
 * Account as shown to a delegated viewer. Viewers reconcile statements against their own books,
 * so the view carries the account number alongside the balance.
 */
export function toSharedAccountView(
  row: AccountForViewerRow,
  grant: { id: string; scopes: GrantScope[]; expires_at: Date },
): SharedAccountView {
  return {
    grantId: grant.id,
    accountId: row.id,
    type: row.account_type,
    status: row.account_status,
    currency: row.account_currency,
    nickname: row.account_nickname,
    accountNumber: row.account_number,
    balance: formatMinor(toBigInt(row.balance_minor)),
    available: formatMinor(availableMinor(row)),
    scopes: grant.scopes,
    expiresAt: new Date(grant.expires_at).toISOString(),
  };
}

/** Adapt a grant-joined-account row to the viewer view (used by the viewer dashboard). */
export function toSharedAccountViewFromGrant(row: GrantWithAccountRow): SharedAccountView {
  return toSharedAccountView(
    {
      id: row.account_id,
      account_type: row.account_type,
      account_status: row.account_status,
      account_currency: row.account_currency,
      account_number: row.account_number,
      account_nickname: row.account_nickname,
      balance_minor: row.balance_minor,
      overdraft_limit_minor: row.overdraft_limit_minor,
      held_minor: row.held_minor,
    },
    { id: row.id, scopes: row.scopes, expires_at: row.expires_at },
  );
}
