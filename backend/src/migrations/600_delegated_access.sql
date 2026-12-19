-- Delegated account access: a customer (the grantor) may grant another registered customer
-- (the grantee) read-only access to ONE of their accounts for a bounded period, e.g. to let an
-- accountant or a family member see balances and statements without sharing credentials.
--
-- Invariants enforced here rather than in application code:
--  * a grant always points at exactly one account and one grantor,
--  * a grant always expires (no open-ended delegation),
--  * resolution columns are consistent with the status,
--  * the same grantee cannot hold two active grants on the same account.

CREATE TYPE account_grant_status AS ENUM ('pending', 'active', 'revoked', 'expired');

CREATE TYPE account_grant_scope AS ENUM ('balance', 'transactions', 'statements');

CREATE TABLE account_access_grants (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES accounts(id),
  grantor_id        uuid NOT NULL REFERENCES users(id),
  grantee_id        uuid REFERENCES users(id),
  grantee_email     text NOT NULL CHECK (char_length(grantee_email) BETWEEN 3 AND 320),
  scopes            account_grant_scope[] NOT NULL CHECK (array_length(scopes, 1) BETWEEN 1 AND 3),
  status            account_grant_status NOT NULL DEFAULT 'pending',
  -- Invitation tokens are stored hashed (sha256 hex), exactly like session and reset tokens.
  invite_token_hash char(64),
  label             text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 80),
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  accepted_at       timestamptz,
  revoked_at        timestamptz,
  revoked_by        uuid REFERENCES users(id),
  CONSTRAINT account_access_grants_expiry_after_creation CHECK (expires_at > created_at),
  CONSTRAINT account_access_grants_accepted_consistent CHECK ((status = 'pending') = (accepted_at IS NULL)),
  CONSTRAINT account_access_grants_revoked_consistent CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT account_access_grants_no_self_grant CHECK (grantee_id IS NULL OR grantee_id <> grantor_id)
);

CREATE INDEX account_access_grants_account_idx ON account_access_grants(account_id, created_at DESC);
CREATE INDEX account_access_grants_grantor_idx ON account_access_grants(grantor_id, created_at DESC);
CREATE INDEX account_access_grants_grantee_idx ON account_access_grants(grantee_id) WHERE status = 'active';
CREATE UNIQUE INDEX account_access_grants_one_active_idx
  ON account_access_grants(account_id, grantee_id)
  WHERE status = 'active';
CREATE UNIQUE INDEX account_access_grants_invite_idx
  ON account_access_grants(invite_token_hash)
  WHERE invite_token_hash IS NOT NULL;

-- Every delegated read is recorded: the grantor can see exactly what a viewer looked at, and
-- compliance can reconstruct third-party access to an account independently of the audit log.
CREATE TABLE account_access_views (
  id          bigserial PRIMARY KEY,
  grant_id    uuid NOT NULL REFERENCES account_access_grants(id),
  viewer_id   uuid NOT NULL REFERENCES users(id),
  resource    text NOT NULL CHECK (char_length(resource) BETWEEN 1 AND 60),
  viewed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX account_access_views_grant_idx ON account_access_views(grant_id, viewed_at DESC);
