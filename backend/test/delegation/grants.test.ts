import { describe, expect, it } from 'vitest';
import { query, queryOne } from '../../src/core/db.js';
import { hashToken } from '../../src/core/crypto.js';
import { expireGrants } from '../../src/modules/delegation/service.js';
import { as, createUser } from '../helpers.js';
import { insertAccountDirect } from '../accounts/fixtures.js';

const UUID_RE = /^[0-9a-f-]{36}$/;

/** Owner + account + a second customer to share with. */
async function scenario() {
  const owner = await createUser({ stepUp: true });
  const viewer = await createUser();
  const accountId = await insertAccountDirect(owner.id);
  return { owner, viewer, accountId };
}

async function invite(
  owner: Awaited<ReturnType<typeof createUser>>,
  accountId: string,
  granteeEmail: string,
  body: Record<string, unknown> = {},
) {
  return as(owner)
    .post(`/api/accounts/${accountId}/grants`)
    .send({ granteeEmail, scopes: ['balance'], ...body });
}

describe('POST /api/accounts/:accountId/grants (invite a viewer)', () => {
  it('creates a pending grant and returns the invitation token exactly once', async () => {
    const { owner, viewer, accountId } = await scenario();

    const r = await invite(owner, accountId, viewer.email, { scopes: ['balance', 'statements'], label: 'Accountant' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.grant.id).toMatch(UUID_RE);
    expect(r.body.grant.status).toBe('pending');
    expect(r.body.grant.scopes).toEqual(['balance', 'statements']);
    expect(r.body.inviteToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    // The grantee's address is masked in the grantor's view.
    expect(r.body.grant.granteeEmailMasked).not.toContain('@example.test');

    // The token is stored only as a keyed hash.
    const row = await queryOne<{ invite_token_hash: string; status: string; grantee_id: string | null }>(
      'SELECT invite_token_hash, status::text AS status, grantee_id FROM account_access_grants WHERE id = $1',
      [r.body.grant.id],
    );
    expect(row?.status).toBe('pending');
    expect(row?.grantee_id).toBeNull();
    expect(row?.invite_token_hash).toBe(hashToken(r.body.inviteToken));
    expect(row?.invite_token_hash).not.toBe(r.body.inviteToken);
  });

  it('rejects a second outstanding invitation for the same person', async () => {
    const { owner, viewer, accountId } = await scenario();
    expect((await invite(owner, accountId, viewer.email)).status).toBe(201);
    const second = await invite(owner, accountId, viewer.email);
    expect(second.status).toBe(409);
  });

  it('rejects sharing an account with yourself', async () => {
    const { owner, accountId } = await scenario();
    const r = await invite(owner, accountId, owner.email);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('SELF_GRANT');
  });

  it('rejects unknown body fields and bad scopes', async () => {
    const { owner, viewer, accountId } = await scenario();
    expect((await invite(owner, accountId, viewer.email, { grantorId: viewer.id })).status).toBe(400);
    expect((await invite(owner, accountId, viewer.email, { scopes: ['everything'] })).status).toBe(400);
    expect((await invite(owner, accountId, viewer.email, { scopes: [] })).status).toBe(400);
  });
});

describe('POST /api/grants/accept', () => {
  it('binds the grant to the invited user and notifies the grantor', async () => {
    const { owner, viewer, accountId } = await scenario();
    const token = (await invite(owner, accountId, viewer.email)).body.inviteToken as string;

    const r = await as(viewer).post('/api/grants/accept').send({ token });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('active');

    const row = await queryOne<{ grantee_id: string; invite_token_hash: string | null }>(
      'SELECT grantee_id, invite_token_hash FROM account_access_grants WHERE id = $1',
      [r.body.id],
    );
    expect(row?.grantee_id).toBe(viewer.id);
    // The token is burned on acceptance.
    expect(row?.invite_token_hash).toBeNull();

    const notes = await query('SELECT id FROM notification_outbox WHERE user_id = $1', [owner.id]);
    expect(notes.length).toBeGreaterThan(0);
  });

  it('refuses a token redeemed by someone other than the invited address', async () => {
    const { owner, viewer, accountId } = await scenario();
    const stranger = await createUser();
    const token = (await invite(owner, accountId, viewer.email)).body.inviteToken as string;

    const r = await as(stranger).post('/api/grants/accept').send({ token });
    expect(r.status).toBe(404);

    const row = await queryOne<{ status: string }>(
      'SELECT status::text AS status FROM account_access_grants WHERE account_id = $1',
      [accountId],
    );
    expect(row?.status).toBe('pending');
  });

  it('refuses a malformed or unknown token', async () => {
    const { viewer } = await scenario();
    expect((await as(viewer).post('/api/grants/accept').send({ token: 'short' })).status).toBe(400);
    expect((await as(viewer).post('/api/grants/accept').send({ token: 'A'.repeat(43) })).status).toBe(404);
  });
});

describe('GET /api/shared and DELETE /api/grants/:id', () => {
  /** Owner shares an account, viewer accepts; returns the live grant id. */
  async function shared() {
    const s = await scenario();
    const token = (await invite(s.owner, s.accountId, s.viewer.email)).body.inviteToken as string;
    const accepted = await as(s.viewer).post('/api/grants/accept').send({ token });
    expect(accepted.status).toBe(200);
    return { ...s, grantId: accepted.body.id as string };
  }

  it('lists the accounts a viewer has been granted', async () => {
    const { viewer, accountId } = await shared();
    const r = await as(viewer).get('/api/shared');
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0]).toMatchObject({ accountId, scopes: ['balance'] });
  });

  it('records every delegated read against the grant', async () => {
    const { viewer, accountId, grantId } = await shared();
    expect((await as(viewer).get(`/api/shared/${accountId}`)).status).toBe(200);
    const views = await query('SELECT id FROM account_access_views WHERE grant_id = $1 AND viewer_id = $2', [
      grantId,
      viewer.id,
    ]);
    expect(views.length).toBe(1);
  });

  it('revokes a grant and drops it from the viewer dashboard', async () => {
    const { owner, viewer, grantId } = await shared();
    const r = await as(owner).delete(`/api/grants/${grantId}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('revoked');

    const after = await as(viewer).get('/api/shared');
    expect(after.body.items).toHaveLength(0);

    // Revoking twice is a conflict, not a silent success.
    expect((await as(owner).delete(`/api/grants/${grantId}`)).status).toBe(409);
  });

  it("does not let a stranger revoke another user's grant", async () => {
    const { grantId } = await shared();
    const stranger = await createUser({ stepUp: true });
    expect((await as(stranger).delete(`/api/grants/${grantId}`)).status).toBe(404);
  });

  it('expires lapsed grants', async () => {
    const { viewer, grantId } = await shared();
    await query(`UPDATE account_access_grants SET expires_at = now() - interval '1 day' WHERE id = $1`, [grantId]);
    await expireGrants();

    const row = await queryOne<{ status: string }>(
      'SELECT status::text AS status FROM account_access_grants WHERE id = $1',
      [grantId],
    );
    expect(row?.status).toBe('expired');
    expect((await as(viewer).get('/api/shared')).body.items).toHaveLength(0);
  });
});
