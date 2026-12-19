/**
 * Tunables and fixed vocabulary for the delegated-access module.
 *
 * @module delegation/constants
 */

/** Maximum lifetime of a grant. Delegation is never open-ended. */
export const GRANT_MAX_DAYS = 365;

/** Default lifetime applied when the grantor does not choose one. */
export const GRANT_DEFAULT_DAYS = 90;

/** How long an unaccepted invitation stays usable. */
export const INVITE_TTL_HOURS = 72;

/** Maximum number of grants one customer may hold on a single account. */
export const MAX_ACTIVE_GRANTS_PER_ACCOUNT = 5;

/** Maximum number of accounts one customer may be a viewer on. */
export const MAX_ACTIVE_GRANTS_PER_GRANTEE = 25;

/** Page sizes for grant listings. */
export const GRANT_PAGE_DEFAULT = 25;
export const GRANT_PAGE_MAX = 100;

/** Scopes a grant can carry, narrowest first. */
export const GRANT_SCOPES = ['balance', 'transactions', 'statements'] as const;
export type GrantScope = (typeof GRANT_SCOPES)[number];

/** Lifecycle states of a grant. */
export const GRANT_STATUSES = ['pending', 'active', 'revoked', 'expired'] as const;
export type GrantStatus = (typeof GRANT_STATUSES)[number];

/** Audit actions emitted by this module. */
export const AUDIT = Object.freeze({
  invited: 'delegation.grant.invited',
  accepted: 'delegation.grant.accepted',
  revoked: 'delegation.grant.revoked',
  expired: 'delegation.grant.expired',
  viewed: 'delegation.shared.viewed',
  inviteRejected: 'delegation.grant.invite_rejected',
});

/** Notification templates emitted by this module. */
export const NOTIFY = Object.freeze({
  invited: 'delegation.invited',
  accepted: 'delegation.accepted',
  revoked: 'delegation.revoked',
});

/** Rate limits, chosen to make invitation spraying and viewer enumeration impractical. */
export const RATE_LIMITS = Object.freeze({
  invite: { limit: 10, windowSec: 3600 },
  accept: { limit: 10, windowSec: 3600 },
  revoke: { limit: 30, windowSec: 3600 },
  read: { limit: 120, windowSec: 60 },
  list: { limit: 60, windowSec: 60 },
});
