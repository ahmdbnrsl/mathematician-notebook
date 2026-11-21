import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as acceptInvitationRoute } from '@/app/api/v1/invitations/accept/route';
import { GET as getNotebookRoute } from '@/app/api/v1/notebooks/[id]/route';
import { GET as listMembersRoute } from '@/app/api/v1/notebooks/[id]/members/route';
import {
  NotebookForbiddenError,
  NotebookNotFoundError,
  OwnershipProtectionError,
  PostgresCloudNotebookRepository,
  RenameConflictError,
} from '@/lib/cloudNotebookRepository';
import {
  AlreadyNotebookMemberError,
  InvalidInvitationError,
  InvitationAlreadyAcceptedError,
  MembershipNotFoundError,
  PostgresCloudSharingRepository,
  hashInvitationToken,
} from '@/lib/cloudSharingRepository';
import { loadServerConfig } from '@/lib/config';
import { LiveGoogleOidcAdapter } from '@/lib/googleOidc';
import { PostgresIdentityRepository } from '@/lib/identityRepository';
import { resetRateLimiterForTesting } from '@/lib/rateLimit';
import { setCloudAuthRuntimeForTesting } from '@/lib/runtime';
import {
  SESSION_COOKIE_NAME,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/lib/sessionCookie';
import {
  resetAndApplyMigrationsToDisposableDb,
  resolveIntegrationTestDbTarget,
  truncateDisposableTables,
} from './testPostgresHarness';

const WEB_ORIGIN = 'http://127.0.0.1:3007';

function buildSyntheticConfig(connectionString: string) {
  return loadServerConfig({
    NODE_ENV: 'development',
    CLOUD_API_PUBLIC_URL: 'http://127.0.0.1:8080',
    CLOUD_ALLOWED_WEB_ORIGINS: WEB_ORIGIN,
    DATABASE_URL: connectionString,
    GOOGLE_CLIENT_ID: '12345-ci-test-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'ci-synthetic-google-secret-value',
    CLOUD_SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
  });
}

describe('CLOUD-DB-01 Real PostgreSQL Integration Suite (Disposable Ephemeral DB)', () => {
  let pool: Pool;
  let identityRepo: PostgresIdentityRepository;
  let notebookRepo: PostgresCloudNotebookRepository;
  let sharingRepo: PostgresCloudSharingRepository;
  let appliedVersions: readonly string[] = [];
  let connectionString = '';

  beforeAll(async () => {
    const target = resolveIntegrationTestDbTarget(process.env);
    connectionString = target.connectionString;
    const setup = await resetAndApplyMigrationsToDisposableDb(target);
    pool = setup.pool;
    appliedVersions = setup.appliedVersions;
    identityRepo = new PostgresIdentityRepository(pool);
    notebookRepo = new PostgresCloudNotebookRepository(pool);
    sharingRepo = new PostgresCloudSharingRepository(pool);
  });

  beforeEach(async () => {
    await truncateDisposableTables(pool);
    resetRateLimiterForTesting();
  });

  afterEach(() => {
    setCloudAuthRuntimeForTesting(null);
    resetRateLimiterForTesting();
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  async function seedUser(sub: string, displayName: string, email: string) {
    const user = await identityRepo.upsertGoogleIdentity({
      issuer: 'https://accounts.google.com',
      subject: sub,
      email,
      emailVerified: true,
      displayName,
      avatarUrl: null,
    });
    const rawSession = generateOpaqueSessionToken();
    await identityRepo.createSession(
      user.id,
      hashSessionToken(rawSession),
      new Date(Date.now() + 24 * 60 * 60 * 1000),
    );
    return { user, cookie: `${SESSION_COOKIE_NAME}=${rawSession}` };
  }

  it('applies 0001 -> 0002 -> 0003 cleanly and creates expected tables, constraints, indexes, and triggers', async () => {
    expect(appliedVersions).toEqual([
      '0001_identity_foundation.sql',
      '0002_cloud_notebook_ownership.sql',
      '0003_cloud_sharing_and_audit.sql',
    ]);

    const migRes = await pool.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC',
    );
    expect(migRes.rows.map((r) => r.version)).toEqual(appliedVersions);

    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(tablesRes.rows.map((r) => r.table_name)).toEqual([
      'app_users',
      'audit_events',
      'cloud_notebooks',
      'cloud_sessions',
      'identity_links',
      'notebook_invitations',
      'notebook_memberships',
      'schema_migrations',
    ]);

    const triggersRes = await pool.query<{ trigger_name: string }>(
      `SELECT DISTINCT trigger_name FROM information_schema.triggers WHERE trigger_schema = 'public' ORDER BY trigger_name`,
    );
    expect(triggersRes.rows.map((r) => r.trigger_name)).toEqual([
      'cloud_notebooks_immutable_owner_trg',
      'notebook_memberships_protect_owner_trg',
    ]);

    const indexesRes = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname`,
    );
    const idxNames = indexesRes.rows.map((r) => r.indexname);
    expect(idxNames).toContain('notebook_memberships_active_unique');
    expect(idxNames).toContain('notebook_memberships_single_active_owner_idx');
    expect(idxNames).toContain('notebook_invitations_active_pending_idx');
    expect(idxNames).toContain('audit_events_notebook_created_idx');
  });

  it('enforces real SQL owner-protection triggers, unique partial indexes, and rollback on failure', async () => {
    const alice = await seedUser('pg-owner-alice', 'Alice Noether', 'alice@pg.test');
    const bob = await seedUser('pg-owner-bob', 'Bob Galois', 'bob@pg.test');

    const created = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'SQL Trigger Verification',
      idempotencyKey: 'pg-trigger-nb-01',
    });
    const nbId = created.notebook.id;

    // 1. Trigger rejects owner_user_id mutation
    await expect(
      pool.query('UPDATE cloud_notebooks SET owner_user_id = $2 WHERE id = $1', [
        nbId,
        bob.user.id,
      ]),
    ).rejects.toThrow(/owner_user_id is immutable/i);

    // 2. Trigger rejects owner membership demotion
    await expect(
      pool.query(
        `UPDATE notebook_memberships SET role = 'editor' WHERE notebook_id = $1 AND user_id = $2`,
        [nbId, alice.user.id],
      ),
    ).rejects.toThrow(/Cannot revoke or demote active owner membership/i);

    // 3. Trigger rejects owner membership revocation
    await expect(
      pool.query(
        `UPDATE notebook_memberships SET revoked_at = NOW() WHERE notebook_id = $1 AND user_id = $2`,
        [nbId, alice.user.id],
      ),
    ).rejects.toThrow(/Cannot revoke or demote active owner membership/i);

    // 4. Trigger rejects owner membership deletion
    await expect(
      pool.query(`DELETE FROM notebook_memberships WHERE notebook_id = $1 AND user_id = $2`, [
        nbId,
        alice.user.id,
      ]),
    ).rejects.toThrow(/Cannot delete active owner membership/i);

    // 5. Partial unique index rejects duplicate active owner membership
    await expect(
      pool.query(
        `INSERT INTO notebook_memberships (id, notebook_id, user_id, role) VALUES ($1, $2, $3, 'owner')`,
        [crypto.randomUUID(), nbId, bob.user.id],
      ),
    ).rejects.toThrow(/notebook_memberships_single_active_owner_idx|unique/i);

    // 6. Partial unique index rejects duplicate active membership for same (notebook, user)
    await pool.query(
      `INSERT INTO notebook_memberships (id, notebook_id, user_id, role) VALUES ($1, $2, $3, 'editor')`,
      [crypto.randomUUID(), nbId, bob.user.id],
    );
    await expect(
      pool.query(
        `INSERT INTO notebook_memberships (id, notebook_id, user_id, role) VALUES ($1, $2, $3, 'viewer')`,
        [crypto.randomUUID(), nbId, bob.user.id],
      ),
    ).rejects.toThrow(/notebook_memberships_active_unique|unique/i);
  });

  it('enforces real SQL invitation constraints, hashed storage, single-use acceptance, and rejection paths', async () => {
    const now = new Date('2026-11-21T15:00:00.000Z');
    const alice = await seedUser('pg-inv-alice', 'Alice', 'alice-inv@pg.test');
    const bob = await seedUser('pg-inv-bob', 'Bob', 'bob-inv@pg.test');
    const carol = await seedUser('pg-inv-carol', 'Carol', 'carol-inv@pg.test');

    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Private Proofs',
      idempotencyKey: 'pg-inv-nb-01',
      now,
    });
    const nbId = nb.notebook.id;

    // Invalid target_role ('owner') rejected by SQL CHECK constraint
    await expect(
      pool.query(
        `INSERT INTO notebook_invitations
           (id, notebook_id, invited_by_user_id, target_role, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, 'owner', $4, $5, $6)`,
        [
          crypto.randomUUID(),
          nbId,
          alice.user.id,
          'a'.repeat(64),
          now.toISOString(),
          new Date(now.getTime() + 3600_000).toISOString(),
        ],
      ),
    ).rejects.toThrow(/check/i);

    // Invalid expires_at <= created_at rejected by SQL CHECK constraint
    await expect(
      pool.query(
        `INSERT INTO notebook_invitations
           (id, notebook_id, invited_by_user_id, target_role, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, 'viewer', $4, $5, $5)`,
        [crypto.randomUUID(), nbId, alice.user.id, 'b'.repeat(64), now.toISOString()],
      ),
    ).rejects.toThrow(/check/i);

    // Create real invitation -> verify only SHA-256 hash stored, duplicate token_hash rejected
    const created = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nbId,
      targetRole: 'editor',
      expiresInHours: 24,
      now,
    });
    const storedRow = await pool.query<{ token_hash: string }>(
      'SELECT token_hash FROM notebook_invitations WHERE id = $1',
      [created.invitation.id],
    );
    expect(storedRow.rows[0].token_hash).toBe(hashInvitationToken(created.rawToken));
    expect(storedRow.rows[0].token_hash).not.toBe(created.rawToken);

    await expect(
      pool.query(
        `INSERT INTO notebook_invitations
           (id, notebook_id, invited_by_user_id, target_role, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, 'viewer', $4, $5, $6)`,
        [
          crypto.randomUUID(),
          nbId,
          alice.user.id,
          storedRow.rows[0].token_hash,
          now.toISOString(),
          new Date(now.getTime() + 3600_000).toISOString(),
        ],
      ),
    ).rejects.toThrow(/unique/i);

    // Owner attempting self-accept fails with AlreadyNotebookMemberError without consuming invite
    await expect(
      sharingRepo.acceptInvitation({
        actorUserId: alice.user.id,
        rawToken: created.rawToken,
        now,
      }),
    ).rejects.toBeInstanceOf(AlreadyNotebookMemberError);

    // Bob accepts -> populates accepted_by_user_id and accepted_at; Carol replay fails
    const accepted = await sharingRepo.acceptInvitation({
      actorUserId: bob.user.id,
      rawToken: created.rawToken,
      now: new Date(now.getTime() + 60_000),
    });
    expect(accepted.role).toBe('editor');

    const acceptedRow = await pool.query<{ accepted_by_user_id: string; accepted_at: Date | null }>(
      'SELECT accepted_by_user_id, accepted_at FROM notebook_invitations WHERE id = $1',
      [created.invitation.id],
    );
    expect(acceptedRow.rows[0].accepted_by_user_id).toBe(bob.user.id);
    expect(acceptedRow.rows[0].accepted_at).not.toBeNull();

    await expect(
      sharingRepo.acceptInvitation({
        actorUserId: carol.user.id,
        rawToken: created.rawToken,
        now: new Date(now.getTime() + 120_000),
      }),
    ).rejects.toBeInstanceOf(InvalidInvitationError);

    // Expired invitation fails
    const expiring = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nbId,
      targetRole: 'viewer',
      expiresInHours: 1,
      now,
    });
    await expect(
      sharingRepo.acceptInvitation({
        actorUserId: carol.user.id,
        rawToken: expiring.rawToken,
        now: new Date(now.getTime() + 2 * 3600_000),
      }),
    ).rejects.toBeInstanceOf(InvalidInvitationError);

    // Revoked invitation fails
    const toRevoke = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nbId,
      targetRole: 'viewer',
      expiresInHours: 24,
      now,
    });
    await sharingRepo.revokeInvitation({
      actorUserId: alice.user.id,
      notebookId: nbId,
      invitationId: toRevoke.invitation.id,
      now,
    });
    await expect(
      sharingRepo.acceptInvitation({
        actorUserId: carol.user.id,
        rawToken: toRevoke.rawToken,
        now,
      }),
    ).rejects.toBeInstanceOf(InvalidInvitationError);
  });

  it('serializes genuine concurrent PostgreSQL transactions without deadlocks, double grants, or partial commits', async () => {
    const now = new Date('2026-11-21T16:00:00.000Z');
    const alice = await seedUser('pg-conc-alice', 'Alice', 'c-a@pg.test');
    const bob = await seedUser('pg-conc-bob', 'Bob', 'c-b@pg.test');
    const carol = await seedUser('pg-conc-carol', 'Carol', 'c-c@pg.test');
    const dave = await seedUser('pg-conc-dave', 'Dave', 'c-d@pg.test');

    // Scenario 1: Two distinct accounts compete concurrently for the SAME single-use invitation
    const nb1 = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Race 1: Dual Accept',
      idempotencyKey: 'pg-conc-nb-01',
      now,
    });
    const inv1 = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb1.notebook.id,
      targetRole: 'editor',
      expiresInHours: 24,
      now,
    });

    const race1 = await Promise.allSettled([
      sharingRepo.acceptInvitation({ actorUserId: bob.user.id, rawToken: inv1.rawToken, now }),
      sharingRepo.acceptInvitation({ actorUserId: carol.user.id, rawToken: inv1.rawToken, now }),
    ]);
    const race1Fulfilled = race1.filter((r) => r.status === 'fulfilled');
    const race1Rejected = race1.filter((r) => r.status === 'rejected');
    expect(race1Fulfilled).toHaveLength(1);
    expect(race1Rejected).toHaveLength(1);
    if (race1Rejected[0].status === 'rejected') {
      expect(race1Rejected[0].reason).toBeInstanceOf(InvalidInvitationError);
    }
    const grantedCount1 = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM notebook_memberships
       WHERE notebook_id = $1 AND role <> 'owner' AND revoked_at IS NULL`,
      [nb1.notebook.id],
    );
    expect(grantedCount1.rows[0].cnt).toBe(1);

    // Scenario 2: Same user submits TWO valid invites for the same notebook concurrently
    const inv2a = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb1.notebook.id,
      targetRole: 'viewer',
      expiresInHours: 24,
      now,
    });
    const inv2b = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb1.notebook.id,
      targetRole: 'editor',
      expiresInHours: 24,
      now,
    });
    const race2 = await Promise.allSettled([
      sharingRepo.acceptInvitation({ actorUserId: dave.user.id, rawToken: inv2a.rawToken, now }),
      sharingRepo.acceptInvitation({ actorUserId: dave.user.id, rawToken: inv2b.rawToken, now }),
    ]);
    expect(race2.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const r2Fail = race2.find((r) => r.status === 'rejected');
    expect(r2Fail?.status === 'rejected' && r2Fail.reason).toBeInstanceOf(
      AlreadyNotebookMemberError,
    );

    // Scenario 3: Invitation revocation competes concurrently with acceptance
    const nb3 = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Race 3: Revoke vs Accept',
      idempotencyKey: 'pg-conc-nb-03',
      now,
    });
    const inv3 = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb3.notebook.id,
      targetRole: 'viewer',
      expiresInHours: 24,
      now,
    });
    const [revokeOutcome, acceptOutcome] = await Promise.allSettled([
      sharingRepo.revokeInvitation({
        actorUserId: alice.user.id,
        notebookId: nb3.notebook.id,
        invitationId: inv3.invitation.id,
        now,
      }),
      sharingRepo.acceptInvitation({ actorUserId: bob.user.id, rawToken: inv3.rawToken, now }),
    ]);
    // Exactly one succeeds; never both accepted and revoked
    expect(
      (revokeOutcome.status === 'fulfilled') !== (acceptOutcome.status === 'fulfilled'),
    ).toBe(true);
    if (revokeOutcome.status === 'rejected') {
      expect(revokeOutcome.reason).toBeInstanceOf(InvitationAlreadyAcceptedError);
    }
    if (acceptOutcome.status === 'rejected') {
      expect(acceptOutcome.reason).toBeInstanceOf(InvalidInvitationError);
    }

    // Scenario 4: Notebook soft-delete competes concurrently with invitation acceptance
    const nb4 = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Race 4: SoftDelete vs Accept',
      idempotencyKey: 'pg-conc-nb-04',
      now,
    });
    const inv4 = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb4.notebook.id,
      targetRole: 'viewer',
      expiresInHours: 24,
      now,
    });
    const [delOutcome, acc4Outcome] = await Promise.allSettled([
      notebookRepo.softDeleteNotebook({
        userId: alice.user.id,
        notebookId: nb4.notebook.id,
        now,
      }),
      sharingRepo.acceptInvitation({ actorUserId: bob.user.id, rawToken: inv4.rawToken, now }),
    ]);
    expect(delOutcome.status).toBe('fulfilled');
    if (acc4Outcome.status === 'rejected') {
      expect(acc4Outcome.reason).toBeInstanceOf(InvalidInvitationError);
    }

    // Scenario 5: Revoke member competes concurrently with member leave
    const nb5 = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Race 5: Revoke vs Leave',
      idempotencyKey: 'pg-conc-nb-05',
      now,
    });
    const inv5 = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb5.notebook.id,
      targetRole: 'editor',
      expiresInHours: 24,
      now,
    });
    const bobJoined = await sharingRepo.acceptInvitation({
      actorUserId: bob.user.id,
      rawToken: inv5.rawToken,
      now,
    });
    const [ownerRevokeRes, bobLeaveRes] = await Promise.allSettled([
      sharingRepo.revokeMember({
        actorUserId: alice.user.id,
        notebookId: nb5.notebook.id,
        membershipId: bobJoined.membershipId,
        now,
      }),
      sharingRepo.leaveNotebook({
        actorUserId: bob.user.id,
        notebookId: nb5.notebook.id,
        now,
      }),
    ]);
    expect(
      (ownerRevokeRes.status === 'fulfilled') !== (bobLeaveRes.status === 'fulfilled'),
    ).toBe(true);
    if (ownerRevokeRes.status === 'rejected') {
      expect(ownerRevokeRes.reason).toBeInstanceOf(MembershipNotFoundError);
    }
    if (bobLeaveRes.status === 'rejected') {
      expect(bobLeaveRes.reason).toBeInstanceOf(NotebookNotFoundError);
    }

    // Scenario 6: Failed audit insertion rolls back the ENTIRE invitation acceptance transaction
    const nb6 = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Rollback On Audit Error',
      idempotencyKey: 'pg-conc-nb-06',
      now,
    });
    const inv6 = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb6.notebook.id,
      targetRole: 'editor',
      expiresInHours: 24,
      now,
    });
    await pool.query(`
      CREATE OR REPLACE FUNCTION mrn_test_fail_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected audit insert failure'; END; $$;
      CREATE TRIGGER mrn_test_fail_audit_trg BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION mrn_test_fail_audit();
    `);
    try {
      await expect(
        sharingRepo.acceptInvitation({ actorUserId: carol.user.id, rawToken: inv6.rawToken, now }),
      ).rejects.toThrow(/injected audit insert failure/);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS mrn_test_fail_audit_trg ON audit_events');
      await pool.query('DROP FUNCTION IF EXISTS mrn_test_fail_audit()');
    }

    const invAfterRollback = await pool.query<{ accepted_at: Date | null }>(
      'SELECT accepted_at FROM notebook_invitations WHERE id = $1',
      [inv6.invitation.id],
    );
    expect(invAfterRollback.rows[0].accepted_at).toBeNull();
    const carolMembershipAfterRollback = await pool.query(
      `SELECT id FROM notebook_memberships WHERE notebook_id = $1 AND user_id = $2`,
      [nb6.notebook.id, carol.user.id],
    );
    expect(carolMembershipAfterRollback.rows).toHaveLength(0);
  });

  it('verifies DB-backed authorization boundaries, route contracts, and content-free audit rows', async () => {
    const now = new Date('2026-11-21T17:00:00.000Z');
    const alice = await seedUser('pg-auth-alice', 'Alice Noether', 'alice-secret@pg.test');
    const bob = await seedUser('pg-auth-bob', 'Bob Galois', 'bob-secret@pg.test');
    const outsider = await seedUser('pg-auth-eve', 'Eve Outsider', 'eve-secret@pg.test');

    setCloudAuthRuntimeForTesting({
      config: buildSyntheticConfig(connectionString),
      repository: identityRepo,
      notebookRepository: notebookRepo,
      sharingRepository: sharingRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Top Secret Proof Title',
      idempotencyKey: 'pg-auth-nb-01',
      now,
    });
    const nbId = nb.notebook.id;

    await notebookRepo.renameNotebook({
      userId: alice.user.id,
      notebookId: nbId,
      title: 'Renamed Top Secret Proof Title',
      expectedMetadataRevision: 1,
      now,
    });

    const inv = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nbId,
      targetRole: 'editor',
      expiresInHours: 48,
      now,
    });

    // Accept via real Next.js route handler backed by real PostgreSQL
    const acceptRes = await acceptInvitationRoute(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: inv.rawToken }),
      }),
    );
    expect(acceptRes.status).toBe(200);
    const acceptedBody = (await acceptRes.json()) as { membershipId: string };

    // Outsider receives 404 on members & notebook routes (anti-enumeration)
    const eveMembersRes = await listMembersRoute(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members`, {
        headers: { origin: WEB_ORIGIN, cookie: outsider.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(eveMembersRes.status).toBe(404);

    // Editor cannot create invitations or rename
    await expect(
      sharingRepo.createInvitation({
        actorUserId: bob.user.id,
        notebookId: nbId,
        targetRole: 'viewer',
        expiresInHours: 24,
        now,
      }),
    ).rejects.toBeInstanceOf(NotebookForbiddenError);

    // Owner updates Bob to viewer -> owner cannot leave -> owner revokes Bob -> immediate 404
    const updated = await sharingRepo.updateMemberRole({
      actorUserId: alice.user.id,
      notebookId: nbId,
      membershipId: acceptedBody.membershipId,
      role: 'viewer',
      now,
    });
    expect(updated.role).toBe('viewer');

    await expect(
      sharingRepo.leaveNotebook({ actorUserId: alice.user.id, notebookId: nbId, now }),
    ).rejects.toBeInstanceOf(OwnershipProtectionError);

    await sharingRepo.revokeMember({
      actorUserId: alice.user.id,
      notebookId: nbId,
      membershipId: acceptedBody.membershipId,
      now,
    });

    const bobAfterRevoke = await getNotebookRoute(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(bobAfterRevoke.status).toBe(404);

    // Inspect real PostgreSQL audit_events rows: exact structural types, ZERO titles/emails/tokens
    const auditRes = await pool.query<{
      event_type: string;
      notebook_id: string | null;
      actor_user_id: string;
      target_user_id: string | null;
      metadata: Record<string, unknown>;
    }>(
      `SELECT event_type, notebook_id, actor_user_id, target_user_id, metadata
       FROM audit_events
       WHERE notebook_id = $1
       ORDER BY created_at ASC`,
      [nbId],
    );
    const eventTypes = auditRes.rows.map((r) => r.event_type);
    expect(eventTypes).toEqual([
      'notebook.created',
      'notebook.renamed',
      'invitation.created',
      'invitation.accepted',
      'membership.role_changed',
      'membership.revoked',
    ]);

    const serialized = JSON.stringify(auditRes.rows);
    expect(serialized).not.toContain('Top Secret Proof Title');
    expect(serialized).not.toContain('alice-secret@pg.test');
    expect(serialized).not.toContain('bob-secret@pg.test');
    expect(serialized).not.toContain(inv.rawToken);
  });

  it('enforces atomic duplicate-aware cloud notebook naming across concurrent PostgreSQL transactions, idempotent retries, soft-deletes, sharing, renames, and audit rollbacks (CLOUD-NAME-01)', async () => {
    const now = new Date('2026-11-22T06:00:00.000Z');
    const alice = await seedUser('pg-name-alice', 'Alice', 'name-a@pg.test');
    const bob = await seedUser('pg-name-bob', 'Bob', 'name-b@pg.test');

    // 1. Concurrent creation race for the SAME owner & SAME requested title (5 parallel connections)
    const concurrentCreates = await Promise.all(
      [1, 2, 3, 4, 5].map((idx) =>
        notebookRepo.createNotebook({
          ownerUserId: alice.user.id,
          title: 'Research Notes',
          idempotencyKey: `pg-dup-race-0${idx}`,
          now,
        }),
      ),
    );
    const allocatedTitles = concurrentCreates.map((r) => r.notebook.title).sort();
    expect(allocatedTitles).toEqual([
      'Research Notes',
      'Research Notes (2)',
      'Research Notes (3)',
      'Research Notes (4)',
      'Research Notes (5)',
    ]);
    expect(concurrentCreates.every((r) => r.created)).toBe(true);

    // 2. Concurrent retries with the SAME idempotency key never allocate a second copy or suffix
    const [idemA, idemB] = await Promise.all([
      notebookRepo.createNotebook({
        ownerUserId: alice.user.id,
        title: 'Idempotent Race',
        idempotencyKey: 'pg-idem-same-key-01',
        now,
      }),
      notebookRepo.createNotebook({
        ownerUserId: alice.user.id,
        title: 'Idempotent Race',
        idempotencyKey: 'pg-idem-same-key-01',
        now,
      }),
    ]);
    expect(idemA.notebook.id).toBe(idemB.notebook.id);
    expect(idemA.notebook.title).toBe('Idempotent Race');
    expect(idemB.notebook.title).toBe('Idempotent Race');
    expect([idemA.created, idemB.created].filter(Boolean)).toHaveLength(1);

    // 3. Soft-delete "(2)" -> lowest unused suffix "(2)" is reused on next create
    const nb2 = concurrentCreates.find((r) => r.notebook.title === 'Research Notes (2)')!;
    await notebookRepo.softDeleteNotebook({
      userId: alice.user.id,
      notebookId: nb2.notebook.id,
      now,
    });
    const reused = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Research Notes',
      idempotencyKey: 'pg-dup-reuse-02',
      now,
    });
    expect(reused.notebook.title).toBe('Research Notes (2)');

    // 4. Shared notebook owned by Alice does NOT consume Bob's namespace
    const nb1 = concurrentCreates.find((r) => r.notebook.title === 'Research Notes')!;
    const inv = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb1.notebook.id,
      targetRole: 'editor',
      expiresInHours: 24,
      now,
    });
    await sharingRepo.acceptInvitation({
      actorUserId: bob.user.id,
      rawToken: inv.rawToken,
      now,
    });

    const bobCreated = await notebookRepo.createNotebook({
      ownerUserId: bob.user.id,
      title: 'Research Notes',
      idempotencyKey: 'pg-bob-own-01',
      now,
    });
    expect(bobCreated.notebook.title).toBe('Research Notes');

    // 5. 200-char & Unicode titles satisfy PostgreSQL CHECK constraint char_length(btrim(title)) <= 200
    const longUnicode = `${'λ'.repeat(198)}𝕏`; // length 200 UTF-16 code units, 199 Unicode code points
    const long1 = await notebookRepo.createNotebook({
      ownerUserId: bob.user.id,
      title: longUnicode,
      idempotencyKey: 'pg-long-uni-01',
      now,
    });
    const long2 = await notebookRepo.createNotebook({
      ownerUserId: bob.user.id,
      title: longUnicode,
      idempotencyKey: 'pg-long-uni-02',
      now,
    });
    expect(long1.notebook.title).toBe(longUnicode);
    expect(long2.notebook.title.length).toBeLessThanOrEqual(200);
    expect(long2.notebook.title.endsWith(' (2)')).toBe(true);

    // 6. Rename collision allocates next suffix while enforcing expectedMetadataRevision
    const bobOther = await notebookRepo.createNotebook({
      ownerUserId: bob.user.id,
      title: 'Topology',
      idempotencyKey: 'pg-bob-own-02',
      now,
    });
    const renamed = await notebookRepo.renameNotebook({
      userId: bob.user.id,
      notebookId: bobOther.notebook.id,
      title: 'Research Notes',
      expectedMetadataRevision: 1,
      now,
    });
    expect(renamed.title).toBe('Research Notes (2)');
    expect(renamed.metadataRevision).toBe(2);
    expect(renamed.documentHeadRevision).toBe(0);

    await expect(
      notebookRepo.renameNotebook({
        userId: bob.user.id,
        notebookId: bobOther.notebook.id,
        title: 'Stale Rename',
        expectedMetadataRevision: 1,
        now,
      }),
    ).rejects.toBeInstanceOf(RenameConflictError);

    // 7. Failed audit insertion rolls back ENTIRE notebook creation (no orphan notebook/membership)
    await pool.query(`
      CREATE OR REPLACE FUNCTION mrn_test_fail_create_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected create audit failure'; END; $$;
      CREATE TRIGGER mrn_test_fail_create_audit_trg BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION mrn_test_fail_create_audit();
    `);
    try {
      await expect(
        notebookRepo.createNotebook({
          ownerUserId: bob.user.id,
          title: 'Must Roll Back',
          idempotencyKey: 'pg-create-rollback-01',
          now,
        }),
      ).rejects.toThrow(/injected create audit failure/);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS mrn_test_fail_create_audit_trg ON audit_events');
      await pool.query('DROP FUNCTION IF EXISTS mrn_test_fail_create_audit()');
    }

    const rolledBack = await pool.query(
      `SELECT id FROM cloud_notebooks WHERE owner_user_id = $1 AND creation_idempotency_key = $2`,
      [bob.user.id, 'pg-create-rollback-01'],
    );
    expect(rolledBack.rows).toHaveLength(0);
  });
});
