/**
 * Strict zod schemas for the delegated-access endpoints.
 *
 * Every object schema is `.strict()`, so unknown keys (`grantor_id`, `status`, `__proto__`, ...)
 * are rejected rather than ignored: a client can never promote itself to grantor by adding a
 * field to the body.
 *
 * @module delegation/schemas
 */
import { z } from 'zod';
import { uuid } from '../../core/validate.js';
import {
  GRANT_DEFAULT_DAYS,
  GRANT_MAX_DAYS,
  GRANT_PAGE_DEFAULT,
  GRANT_PAGE_MAX,
  GRANT_SCOPES,
  GRANT_STATUSES,
} from './constants.js';

/** Email of the person being invited. Normalized to lower case; length-bounded. */
const granteeEmail = z
  .string()
  .trim()
  .min(3)
  .max(320)
  .email()
  .transform((v) => v.toLowerCase());

export const grantIdParams = z.object({ id: uuid }).strict();

export const accountIdParams = z.object({ accountId: uuid }).strict();

export const sharedAccountParams = z.object({ accountId: uuid }).strict();

/** `POST /api/accounts/:accountId/grants` */
export const inviteGrantBody = z
  .object({
    granteeEmail,
    scopes: z.array(z.enum(GRANT_SCOPES)).min(1).max(GRANT_SCOPES.length),
    label: z.string().trim().min(1).max(80).optional(),
    expiresInDays: z.coerce.number().int().min(1).max(GRANT_MAX_DAYS).default(GRANT_DEFAULT_DAYS),
  })
  .strict();

/** `POST /api/grants/accept` */
export const acceptGrantBody = z
  .object({
    token: z
      .string()
      .min(32)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/, 'Malformed invitation token'),
  })
  .strict();

/**
 * `GET /api/accounts/:accountId/grants`
 *
 * The grants table in the web UI is sortable by every displayed column, so `sort` and `dir`
 * are passed through to the repository's ORDER BY builder.
 */
export const listGrantsQuery = z
  .object({
    status: z.enum(GRANT_STATUSES).optional(),
    grantee: z.string().trim().max(320).optional(),
    sort: z.string().max(40).default('created_at'),
    dir: z.string().max(4).default('desc'),
    limit: z.coerce.number().int().min(1).max(GRANT_PAGE_MAX).default(GRANT_PAGE_DEFAULT),
  })
  .strict();

/** `GET /api/shared` */
export const listSharedQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(GRANT_PAGE_MAX).default(GRANT_PAGE_DEFAULT),
  })
  .strict();

export type InviteGrantInput = z.infer<typeof inviteGrantBody>;
export type AcceptGrantInput = z.infer<typeof acceptGrantBody>;
export type ListGrantsQuery = z.infer<typeof listGrantsQuery>;
