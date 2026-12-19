/** /api/accounts/:id/grants, /api/grants and /api/shared (backend modules/delegation/routes.ts). */
import { api, seg } from './client';
import type { GrantScope, GrantStatus, GrantView, InviteResult, SharedAccount } from './types';

export const grantsApi = {
  /** Grants on one of your own accounts. `sort`/`dir` drive the table's column sorting. */
  listForAccount: (
    accountId: string,
    opts: { status?: GrantStatus; grantee?: string; sort?: string; dir?: 'asc' | 'desc'; limit?: number } = {},
    signal?: AbortSignal,
  ) =>
    api.get<{ items: GrantView[] }>(`/api/accounts/${seg(accountId)}/grants`, {
      signal,
      query: { status: opts.status, grantee: opts.grantee, sort: opts.sort, dir: opts.dir, limit: opts.limit },
    }),

  /**
   * Invite someone to view an account. Step-up protected. The invitation token comes back exactly
   * once and is shown to the grantor so they can pass it on out of band; it is never re-readable.
   */
  invite: (
    accountId: string,
    input: { granteeEmail: string; scopes: GrantScope[]; label?: string; expiresInDays?: number },
  ) => api.post<InviteResult>(`/api/accounts/${seg(accountId)}/grants`, input),

  /** Redeem an invitation token. */
  accept: (token: string) => api.post<GrantView>('/api/grants/accept', { token }),

  /** Revoke a grant you issued. Step-up protected. */
  revoke: (grantId: string) => api.delete<GrantView>(`/api/grants/${seg(grantId)}`),
};

export const sharedApi = {
  /** Accounts other customers have given you read-only access to. */
  list: (signal?: AbortSignal, limit?: number) =>
    api.get<{ items: SharedAccount[] }>('/api/shared', { signal, query: { limit } }),

  get: (accountId: string, signal?: AbortSignal) =>
    api.get<SharedAccount>(`/api/shared/${seg(accountId)}`, { signal }),
};
