import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as acceptInvitationRoute } from '@/app/api/v1/invitations/accept/route';
import { GET as getNotebookRoute } from '@/app/api/v1/notebooks/[id]/route';
import { GET as listMembersRoute } from '@/app/api/v1/notebooks/[id]/members/route';
import {
  PostgresCloudDocumentSyncRepository,
  SyncAlreadyBootstrappedError,
  SyncForbiddenError,
  SyncNotebookNotFoundError,
  SyncPartialDuplicateBatchError,
  SyncRevisionConflictError,
  SyncRevisionOverflowError,
  SyncValidationError,
} from '@/lib/cloudDocumentSyncRepository';
import {
  NotebookForbiddenError,
  NotebookNotFoundError,
  OwnershipProtectionError,
  PostgresCloudNotebookRepository,
  RenameConflictError,
} from '@/lib/cloudNotebookRepository';
import {
  MAX_POSTGRES_INTEGER_REVISION,
  SYNC_DOCUMENT_SCHEMA_VERSION,
  SYNC_ENGINE_LIMITS,
  SYNC_PROTOCOL_VERSION,
  computeSnapshotSha256,
  createEmptySharedDocument,
  encodeCanonicalSnapshotBytes,
  encodeOperationBatchBytes,
  type DocumentOperation,
  type SharedNotebookDocument,
} from '@/lib/syncDocumentEngine';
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
  let syncRepo: PostgresCloudDocumentSyncRepository;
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
    syncRepo = new PostgresCloudDocumentSyncRepository(pool);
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

  it('applies 0001 -> 0002 -> 0003 -> 0004 cleanly and creates expected tables, constraints, indexes, and triggers', async () => {
    expect(appliedVersions).toEqual([
      '0001_identity_foundation.sql',
      '0002_cloud_notebook_ownership.sql',
      '0003_cloud_sharing_and_audit.sql',
      '0004_cloud_document_sync.sql',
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
      'notebook_operations',
      'notebook_snapshots',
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
    expect(idxNames).toContain('notebook_snapshots_notebook_latest_idx');
    expect(idxNames).toContain('notebook_operations_notebook_created_idx');
    expect(idxNames).toContain('notebook_operations_actor_lookup_idx');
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

  it('verifies CLOUD-01A real PostgreSQL sync constraints, bootstrap/push races, idempotency, graph invariants, limits, INTEGER overflow, revocation race, rollback, and content-free audit', async () => {
    const now = new Date('2026-11-22T07:30:00.000Z');
    const alice = await seedUser('pg-sync-alice', 'Alice', 'sync-a@pg.test');
    const bob = await seedUser('pg-sync-bob', 'Bob', 'sync-b@pg.test');
    const viewer = await seedUser('pg-sync-viewer', 'Val', 'sync-v@pg.test');
    const outsider = await seedUser('pg-sync-eve', 'Eve', 'sync-e@pg.test');

    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Durable Sync Verification',
      idempotencyKey: 'pg-sync-nb-01',
      now,
    });
    const nbId = nb.notebook.id;

    // Grant Editor to Bob and Viewer to Val via real invitation flow
    const invBob = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nbId,
      targetRole: 'editor',
      expiresInHours: 24,
      now,
    });
    const bobMember = await sharingRepo.acceptInvitation({
      actorUserId: bob.user.id,
      rawToken: invBob.rawToken,
      now,
    });

    const invVal = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nbId,
      targetRole: 'viewer',
      expiresInHours: 24,
      now,
    });
    await sharingRepo.acceptInvitation({
      actorUserId: viewer.user.id,
      rawToken: invVal.rawToken,
      now,
    });

    // 1. SQL CHECK constraints reject `notebook.meta_update` and `byte_size > 4194304` directly
    await expect(
      pool.query(
        `INSERT INTO notebook_operations
           (notebook_id, revision, actor_user_id, client_op_id, op_type, payload)
         VALUES ($1, 99, $2, 'sql-check-meta-01', 'notebook.meta_update', '{}'::jsonb)`,
        [nbId, alice.user.id],
      ),
    ).rejects.toThrow(/check/i);

    await expect(
      pool.query(
        `INSERT INTO notebook_snapshots
           (id, notebook_id, revision, schema_version, content_sha256, byte_size, document_json, created_by_user_id)
         VALUES ($1, $2, 99, 2, $3, 4194305, '{}'::jsonb, $4)`,
        [crypto.randomUUID(), nbId, 'a'.repeat(64), alice.user.id],
      ),
    ).rejects.toThrow(/check/i);

    // 2. Concurrent bootstrap race: Alice and Bob race to bootstrap revision 1 (empty document)
    const emptyDoc = createEmptySharedDocument();
    const emptySha = computeSnapshotSha256(emptyDoc);
    const [bootA, bootB] = await Promise.allSettled([
      syncRepo.bootstrapDocument({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawEnvelope: {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: 'pg-boot-alice-01',
          opType: 'document.bootstrap',
          document: emptyDoc,
          contentSha256: emptySha,
        },
        now,
      }),
      syncRepo.bootstrapDocument({
        actorUserId: bob.user.id,
        notebookId: nbId,
        rawEnvelope: {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: 'pg-boot-bob-01',
          opType: 'document.bootstrap',
          document: emptyDoc,
          contentSha256: emptySha,
        },
        now,
      }),
    ]);
    const bootSuccesses = [bootA, bootB].filter((r) => r.status === 'fulfilled');
    const bootFailures = [bootA, bootB].filter((r) => r.status === 'rejected');
    expect(bootSuccesses).toHaveLength(1);
    expect(bootFailures).toHaveLength(1);
    if (bootFailures[0].status === 'rejected') {
      expect(bootFailures[0].reason).toBeInstanceOf(SyncAlreadyBootstrappedError);
    }

    // Snapshot retrieved through PostgreSQL JSONB verifies SHA-256 checksum cleanly
    const fetchedSnap = await syncRepo.getLatestSnapshot({ userId: viewer.user.id, notebookId: nbId });
    expect(fetchedSnap.revision).toBe(1);
    expect(fetchedSnap.contentSha256).toBe(emptySha);

    // 3. Supported Markdown operations, reference cycles allowed, missing-parent retention on delete
    const secretFormula = 'SECRET_REAL_PG_LATEX_\\zeta(s)=\\sum n^{-s}';
    const opsBatch1 = {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
      baseRevision: 1,
      operations: [
        {
          protocolVersion: 1,
          schemaVersion: 2,
          clientOpId: 'pg-op-0001',
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: secretFormula },
        },
        {
          protocolVersion: 1,
          schemaVersion: 2,
          clientOpId: 'pg-op-0002',
          opType: 'cell.upsert',
          payload: { cellId: 'c2', cellType: 'markdown', source: 'Derived lemma' },
        },
        {
          protocolVersion: 1,
          schemaVersion: 2,
          clientOpId: 'pg-op-0003',
          opType: 'edge.upsert',
          payload: { edgeId: 'e-data', kind: 'data', sourceCellId: 'c1', targetCellId: 'c2' },
        },
        {
          protocolVersion: 1,
          schemaVersion: 2,
          clientOpId: 'pg-op-0004',
          opType: 'edge.upsert',
          payload: { edgeId: 'e-ref-ab', kind: 'reference', sourceCellId: 'c1', targetCellId: 'c2' },
        },
        {
          protocolVersion: 1,
          schemaVersion: 2,
          clientOpId: 'pg-op-0005',
          opType: 'edge.upsert',
          payload: { edgeId: 'e-ref-ba', kind: 'reference', sourceCellId: 'c2', targetCellId: 'c1' },
        },
      ],
    };
    const committed1 = await syncRepo.pushOperations({
      actorUserId: alice.user.id,
      notebookId: nbId,
      rawBatch: opsBatch1,
      now,
    });
    expect(committed1.replayed).toBe(false);
    expect(committed1.documentHeadRevision).toBe(6);

    // Full-batch idempotent retry returns original revisions consuming ZERO new revisions
    const retry1 = await syncRepo.pushOperations({
      actorUserId: alice.user.id,
      notebookId: nbId,
      rawBatch: opsBatch1,
      now,
    });
    expect(retry1.replayed).toBe(true);
    expect(retry1.documentHeadRevision).toBe(6);
    expect(retry1.committedOperations.map((o) => o.revision)).toEqual([2, 3, 4, 5, 6]);

    // Partial duplicate batch rejected cleanly
    await expect(
      syncRepo.pushOperations({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 6,
          operations: [
            opsBatch1.operations[0],
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-op-partial-new',
              opType: 'cell.reorder',
              payload: { orderedCellIds: ['c2', 'c1'] },
            },
          ],
        },
        now,
      }),
    ).rejects.toBeInstanceOf(SyncPartialDuplicateBatchError);

    // Reject cyclic data dependency and unsupported cell type
    await expect(
      syncRepo.pushOperations({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 6,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-op-cycle',
              opType: 'edge.upsert',
              payload: { edgeId: 'e-cycle', kind: 'data', sourceCellId: 'c2', targetCellId: 'c1' },
            },
          ],
        },
        now,
      }),
    ).rejects.toBeInstanceOf(SyncValidationError);

    await expect(
      syncRepo.pushOperations({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 6,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-op-lean',
              opType: 'cell.upsert',
              payload: { cellId: 'c-lean', cellType: 'lean', source: 'theorem t : True := trivial' },
            },
          ],
        },
        now,
      }),
    ).rejects.toBeInstanceOf(SyncValidationError);

    // Deleting parent c1 retains downstream c2 & missing-parent data edge (DEC-005)
    const delParent = await syncRepo.pushOperations({
      actorUserId: alice.user.id,
      notebookId: nbId,
      rawBatch: {
        protocolVersion: 1,
        schemaVersion: 2,
        baseRevision: 6,
        operations: [
          {
            protocolVersion: 1,
            schemaVersion: 2,
            clientOpId: 'pg-op-del-c1',
            opType: 'cell.delete',
            payload: { cellId: 'c1' },
          },
        ],
      },
      now,
    });
    expect(delParent.documentHeadRevision).toBe(7);

    // Ordered operation pagination
    const pageA = await syncRepo.listOperations({
      userId: viewer.user.id,
      notebookId: nbId,
      afterRevision: 1,
      limit: 3,
    });
    expect(pageA.operations.map((o) => o.revision)).toEqual([2, 3, 4]);
    expect(pageA.hasMore).toBe(true);
    const pageB = await syncRepo.listOperations({
      userId: viewer.user.id,
      notebookId: nbId,
      afterRevision: 4,
      limit: 10,
    });
    expect(pageB.operations.map((o) => o.revision)).toEqual([5, 6, 7]);
    expect(pageB.hasMore).toBe(false);

    // 4. Concurrent operation push race: Alice and Bob both push from baseRevision = 7
    const [pushRaceA, pushRaceB] = await Promise.allSettled([
      syncRepo.pushOperations({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 7,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-race-alice-01',
              opType: 'cell.upsert',
              payload: { cellId: 'c-race-a', cellType: 'markdown', source: 'Alice concurrent edit' },
            },
          ],
        },
        now,
      }),
      syncRepo.pushOperations({
        actorUserId: bob.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 7,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-race-bob-01',
              opType: 'cell.upsert',
              payload: { cellId: 'c-race-b', cellType: 'markdown', source: 'Bob concurrent edit' },
            },
          ],
        },
        now,
      }),
    ]);
    expect([pushRaceA, pushRaceB].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const pushRaceFail = [pushRaceA, pushRaceB].find((r) => r.status === 'rejected');
    expect(pushRaceFail?.status === 'rejected' && pushRaceFail.reason).toBeInstanceOf(
      SyncRevisionConflictError,
    );

    // 5. Role permissions: Viewer read-only (403), Outsider 404
    await expect(
      syncRepo.pushOperations({
        actorUserId: viewer.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 8,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-viewer-write',
              opType: 'cell.upsert',
              payload: { cellId: 'c-v', cellType: 'markdown', source: 'Forbidden' },
            },
          ],
        },
        now,
      }),
    ).rejects.toBeInstanceOf(SyncForbiddenError);

    await expect(
      syncRepo.getSyncState({ userId: outsider.user.id, notebookId: nbId }),
    ).rejects.toBeInstanceOf(SyncNotebookNotFoundError);

    // 6. Revocation-vs-push race under parent-first FOR UPDATE: never deadlocks; after commit Bob gets 404
    const [revokeRace, bobPushRace] = await Promise.allSettled([
      sharingRepo.revokeMember({
        actorUserId: alice.user.id,
        notebookId: nbId,
        membershipId: bobMember.membershipId,
        now,
      }),
      syncRepo.pushOperations({
        actorUserId: bob.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 8,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-rev-race-bob',
              opType: 'cell.upsert',
              payload: { cellId: 'c-rev', cellType: 'markdown', source: 'Race edit' },
            },
          ],
        },
        now,
      }),
    ]);
    expect(revokeRace.status).toBe('fulfilled');
    if (bobPushRace.status === 'rejected') {
      expect(bobPushRace.reason).toBeInstanceOf(SyncNotebookNotFoundError);
    }
    await expect(
      syncRepo.getSyncState({ userId: bob.user.id, notebookId: nbId }),
    ).rejects.toBeInstanceOf(SyncNotebookNotFoundError);

    // 7. Exact 100 vs 101 ops, exact 256 KiB batch limit, exact 4 MiB snapshot limit
    const makeOps = (count: number, prefix: string): DocumentOperation[] =>
      Array.from({ length: count }, (_, idx) => ({
        protocolVersion: 1 as const,
        schemaVersion: 2 as const,
        clientOpId: `${prefix}-${String(idx).padStart(4, '0')}`,
        opType: 'cell.upsert' as const,
        payload: { cellId: 'c2', cellType: 'markdown' as const, source: `v${idx}` },
      }));

    await expect(
      syncRepo.pushOperations({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 8,
          operations: makeOps(101, 'too-many'),
        },
        now,
      }),
    ).rejects.toBeInstanceOf(SyncValidationError);

    const stateBefore100 = await syncRepo.getSyncState({ userId: alice.user.id, notebookId: nbId });
    const exact100 = await syncRepo.pushOperations({
      actorUserId: alice.user.id,
      notebookId: nbId,
      rawBatch: {
        protocolVersion: 1,
        schemaVersion: 2,
        baseRevision: stateBefore100.documentHeadRevision,
        operations: makeOps(100, 'exact-100'),
      },
      now,
    });
    expect(exact100.documentHeadRevision).toBe(stateBefore100.documentHeadRevision + 100);

    // Exact 256 KiB batch boundary vs 256 KiB + 1 byte
    const probeBatch = {
      protocolVersion: 1 as const,
      schemaVersion: 2 as const,
      baseRevision: exact100.documentHeadRevision,
      operations: [
        {
          protocolVersion: 1 as const,
          schemaVersion: 2 as const,
          clientOpId: 'pg-batch-256k-a',
          opType: 'cell.upsert' as const,
          payload: { cellId: 'c2', cellType: 'markdown' as const, source: 'a'.repeat(90_000) },
        },
        {
          protocolVersion: 1 as const,
          schemaVersion: 2 as const,
          clientOpId: 'pg-batch-256k-b',
          opType: 'cell.upsert' as const,
          payload: { cellId: 'c2', cellType: 'markdown' as const, source: 'b'.repeat(90_000) },
        },
        {
          protocolVersion: 1 as const,
          schemaVersion: 2 as const,
          clientOpId: 'pg-batch-256k-c',
          opType: 'cell.upsert' as const,
          payload: { cellId: 'c2', cellType: 'markdown' as const, source: '' },
        },
      ],
    };
    const overhead = encodeOperationBatchBytes(probeBatch).byteLength;
    const remExact = SYNC_ENGINE_LIMITS.maxOperationBatchBytes - overhead;
    const exact256Batch = {
      ...probeBatch,
      operations: [
        probeBatch.operations[0],
        probeBatch.operations[1],
        {
          ...probeBatch.operations[2],
          payload: { ...probeBatch.operations[2].payload, source: 'c'.repeat(remExact) },
        },
      ],
    };
    expect(encodeOperationBatchBytes(exact256Batch).byteLength).toBe(262_144);
    const committed256 = await syncRepo.pushOperations({
      actorUserId: alice.user.id,
      notebookId: nbId,
      rawBatch: exact256Batch,
      now,
    });
    expect(committed256.documentHeadRevision).toBe(exact100.documentHeadRevision + 3);

    const over256Batch = {
      ...probeBatch,
      baseRevision: committed256.documentHeadRevision,
      operations: [
        { ...probeBatch.operations[0], clientOpId: 'pg-batch-over-a' },
        { ...probeBatch.operations[1], clientOpId: 'pg-batch-over-b' },
        {
          ...probeBatch.operations[2],
          clientOpId: 'pg-batch-over-c',
          payload: { ...probeBatch.operations[2].payload, source: 'c'.repeat(remExact + 1) },
        },
      ],
    };
    await expect(
      syncRepo.pushOperations({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawBatch: over256Batch,
        now,
      }),
    ).rejects.toBeInstanceOf(SyncValidationError);

    // Exact 4 MiB snapshot boundary on a second notebook
    const nbSnap = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Exact 4 MiB Snapshot Test',
      idempotencyKey: 'pg-sync-4mib-01',
      now,
    });
    const cells42 = Array.from({ length: 42 }, (_, idx) => ({
      id: `big-${idx}`,
      type: 'markdown' as const,
      source: 'x'.repeat(99_000),
      order: idx,
    }));
    const baseDoc4M: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [...cells42, { id: 'pad', type: 'markdown', source: '', order: 42 }],
      edges: [],
    };
    const remSnap =
      SYNC_ENGINE_LIMITS.maxSnapshotBytes - encodeCanonicalSnapshotBytes(baseDoc4M).byteLength;
    const exact4MDoc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [...cells42, { id: 'pad', type: 'markdown', source: 'p'.repeat(remSnap), order: 42 }],
      edges: [],
    };
    expect(encodeCanonicalSnapshotBytes(exact4MDoc).byteLength).toBe(4_194_304);
    const boot4M = await syncRepo.bootstrapDocument({
      actorUserId: alice.user.id,
      notebookId: nbSnap.notebook.id,
      rawEnvelope: {
        protocolVersion: 1,
        schemaVersion: 2,
        clientOpId: 'pg-boot-exact-4m',
        opType: 'document.bootstrap',
        document: exact4MDoc,
        contentSha256: computeSnapshotSha256(exact4MDoc),
      },
      now,
    });
    expect(boot4M.snapshot.byteSize).toBe(4_194_304);

    // 8. Atomic rollback on injected audit_events failure leaves zero partial writes
    const revBeforeRollback = (
      await syncRepo.getSyncState({ userId: alice.user.id, notebookId: nbId })
    ).documentHeadRevision;
    await pool.query(`
      CREATE OR REPLACE FUNCTION mrn_test_fail_sync_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected sync audit failure'; END; $$;
      CREATE TRIGGER mrn_test_fail_sync_audit_trg BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION mrn_test_fail_sync_audit();
    `);
    try {
      await expect(
        syncRepo.pushOperations({
          actorUserId: alice.user.id,
          notebookId: nbId,
          rawBatch: {
            protocolVersion: 1,
            schemaVersion: 2,
            baseRevision: revBeforeRollback,
            operations: [
              {
                protocolVersion: 1,
                schemaVersion: 2,
                clientOpId: 'pg-sync-rollback-01',
                opType: 'cell.upsert',
                payload: { cellId: 'c-rb', cellType: 'markdown', source: 'Must roll back' },
              },
            ],
          },
          now,
        }),
      ).rejects.toThrow(/injected sync audit failure/);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS mrn_test_fail_sync_audit_trg ON audit_events');
      await pool.query('DROP FUNCTION IF EXISTS mrn_test_fail_sync_audit()');
    }
    const stateAfterRb = await syncRepo.getSyncState({ userId: alice.user.id, notebookId: nbId });
    expect(stateAfterRb.documentHeadRevision).toBe(revBeforeRollback);
    const rbOpCheck = await pool.query(
      `SELECT revision FROM notebook_operations WHERE notebook_id = $1 AND client_op_id = 'pg-sync-rollback-01'`,
      [nbId],
    );
    expect(rbOpCheck.rows).toHaveLength(0);

    // 9. PostgreSQL INTEGER overflow ceiling (2,147,483,647) rejected cleanly without wrapping
    await pool.query(
      `UPDATE cloud_notebooks SET document_head_revision = $2 WHERE id = $1`,
      [nbId, MAX_POSTGRES_INTEGER_REVISION],
    );
    await expect(
      syncRepo.pushOperations({
        actorUserId: alice.user.id,
        notebookId: nbId,
        rawBatch: {
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: MAX_POSTGRES_INTEGER_REVISION,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'pg-int-overflow-01',
              opType: 'cell.upsert',
              payload: { cellId: 'c2', cellType: 'markdown', source: 'Overflow' },
            },
          ],
        },
        now,
      }),
    ).rejects.toBeInstanceOf(SyncRevisionOverflowError);

    // 10. Content-free audit_events check: ZERO private source text or formulas in audit_events
    const syncAuditRows = await pool.query(
      `SELECT event_type, metadata FROM audit_events WHERE notebook_id = $1 ORDER BY created_at ASC`,
      [nbId],
    );
    const auditTypes = syncAuditRows.rows.map((r: { event_type: string }) => r.event_type);
    expect(auditTypes).toContain('document.bootstrapped');
    expect(auditTypes).toContain('document.ops_committed');
    expect(JSON.stringify(syncAuditRows.rows)).not.toContain(secretFormula);
    expect(JSON.stringify(syncAuditRows.rows)).not.toContain('Durable Sync Verification');
  });
});
