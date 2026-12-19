/**
 * Row and view types for the delegated-access module.
 *
 * Row types mirror SQL result shapes exactly; view types are the JSON shapes the API emits.
 *
 * @module delegation/types
 */
import type { Currency } from '../../core/money.js';
import type { AccountStatus, CustomerAccountType } from '../accounts/constants.js';
import type { GrantScope, GrantStatus } from './constants.js';

/** A grant row as stored. */
export interface GrantRow {
  id: string;
  account_id: string;
  grantor_id: string;
  grantee_id: string | null;
  grantee_email: string;
  scopes: GrantScope[];
  status: GrantStatus;
  label: string | null;
  expires_at: Date;
  created_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}

/** A grant row joined with the account it points at. */
export interface GrantWithAccountRow extends GrantRow {
  account_type: CustomerAccountType;
  account_status: AccountStatus;
  account_currency: Currency;
  account_number: string;
  account_nickname: string | null;
  balance_minor: string;
  overdraft_limit_minor: string;
  held_minor: string;
}

/** Grant as shown to the grantor (the account owner). */
export interface GrantView {
  id: string;
  accountId: string;
  granteeEmailMasked: string | null;
  scopes: GrantScope[];
  status: GrantStatus;
  label: string | null;
  createdAt: string;
  acceptedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

/** An account as shown to a delegated viewer (never to the public account endpoints). */
export interface SharedAccountView {
  grantId: string;
  accountId: string;
  type: CustomerAccountType;
  status: AccountStatus;
  currency: Currency;
  nickname: string | null;
  accountNumber: string;
  balance: string;
  available: string;
  scopes: GrantScope[];
  expiresAt: string;
}
