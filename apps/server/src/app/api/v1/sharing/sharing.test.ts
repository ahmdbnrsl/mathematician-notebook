import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { POST as acceptInvitation, OPTIONS as optionsAccept } from '../invitations/accept/route';
import { GET as getNotebook, DELETE as deleteNotebook } from '../notebooks/[id]/route';
import {
  GET as listInvitations,
  OPTIONS as optionsInvitations,
  POST as createInvitation,
} from '../notebooks/[id]/invitations/route';
import {
  DELETE as revokeInvitation,
  OPTIONS as optionsInvitationById,
} from '../notebooks/[id]/invitations/[invitationId]/route';
import { POST as leaveNotebook, OPTIONS as optionsLeave } from '../notebooks/[id]/leave/route';
import { GET as listMembers, OPTIONS as optionsMembers } from '../notebooks/[id]/members/route';
import {
  DELETE as revokeMember,
  OPTIONS as optionsMemberById,
  PATCH as patchMember,
} from '../notebooks/[id]/members/[memberId]/route';
import { sanitizeAuditMetadata } from '@/lib/audit';
import { ROLE_ACTION_MATRIX, canPerformNotebookAction } from '@/lib/authorization';
import { MemoryCloudNotebookRepository } from '@/lib/cloudNotebookRepository';
import {
  MemoryCloudSharingRepository,
  PostgresCloudSharingRepository,
  hashInvitationToken,
  type CloudSharingRepository,
} from '@/lib/cloudSharingRepository';
import { loadServerConfig } from '@/lib/config';
import { LiveGoogleOidcAdapter } from '@/lib/googleOidc';
import { MemoryIdentityRepository } from '@/lib/identityRepository';
import {
  INVITATION_ACCEPT_RATE_LIMIT,
  MAX_TRACKED_RATE_LIMIT_KEYS,
  consumeRateLimit,
  getTrackedRateLimitKeyCountForTesting,
  resetRateLimiterForTesting,
} from '@/lib/rateLimit';
import { setCloudAuthRuntimeForTesting } from '@/lib/runtime';
import {
  SESSION_COOKIE_NAME,
  generateOpaqueSessionToken,
  hashSessionToken,
  isCsrfOriginAllowed,
} from '@/lib/sessionCookie';

const WEB_ORIGIN = 'http://127.0.0.1:3007';
const TEST_ENV = {
  NODE_ENV: 'development',
  CLOUD_API_PUBLIC_URL: 'http://127.0.0.1:8080',
  CLOUD_ALLOWED_WEB_ORIGINS: WEB_ORIGIN,
  DATABASE_URL: 'postgresql://dev:dev@127.0.0.1:5432/mrn_dev?sslmode=require',
  GOOGLE_CLIENT_ID: '12345-test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-google-client-secret-value',
  CLOUD_SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
};

async function createAuthedUser(
  identityRepo: MemoryIdentityRepository,
  sub: string,
  name: string,
  email: string,
  now: Date,
) {
  const user = await identityRepo.upsertGoogleIdentity({
    issuer: 'https://accounts.google.com',
    subject: sub,
    email,
    emailVerified: true,
    displayName: name,
    avatarUrl: null,
  });
  const token = generateOpaqueSessionToken();
  await identityRepo.createSession(
    user.id,
    hashSessionToken(token),
    new Date(now.getTime() + 24 * 60 * 60 * 1000),
  );
  return { user, token, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

describe('CLOUD-00D + SEC-004 Private Sharing, Membership Lifecycle & Audit Events', () => {
  afterEach(() => {
    setCloudAuthRuntimeForTesting(null);
    resetRateLimiterForTesting();
  });

  it('validates migration 0003 SQL schema constraints, indexes, and content-free audit allowlist', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'migrations/0003_cloud_sharing_and_audit.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS notebook_invitations');
    expect(sql).toContain("target_role TEXT NOT NULL CHECK (target_role IN ('editor', 'viewer'))");
    expect(sql).toContain('token_hash TEXT NOT NULL UNIQUE');
    expect(sql).toContain('expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at)');
    expect(sql).toContain('REFERENCES cloud_notebooks(id) ON DELETE RESTRICT');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS audit_events');
    expect(sql).toContain("'invitation.created'");
    expect(sql).toContain("'invitation.accepted'");
    expect(sql).toContain("'invitation.revoked'");
    expect(sql).toContain("'membership.role_changed'");
    expect(sql).toContain("'membership.revoked'");
    expect(sql).toContain("'membership.left'");

    // Audit metadata sanitizer strictly strips research text, titles, emails, tokens, and secrets
    const sanitized = sanitizeAuditMetadata({
      targetRole: 'editor',
      previousRole: 'viewer',
      newRole: 'editor',
      metadataRevision: 3,
      expiresInHours: 72,
      invitationId: '11111111-1111-4111-8111-111111111111',
      title: 'Secret Conjecture Proof',
      email: 'alice@example.edu',
      rawToken: 'secret-invite-token',
      cells: ['x = 1'],
      cookie: 'mrn_session=abc',
    });
    expect(sanitized).toEqual({
      targetRole: 'editor',
      previousRole: 'viewer',
      newRole: 'editor',
      metadataRevision: 3,
      expiresInHours: 72,
      invitationId: '11111111-1111-4111-8111-111111111111',
    });
  });

  it('enforces the full CLOUD-00D role permission matrix', () => {
    expect(canPerformNotebookAction('owner', 'view_members')).toBe(true);
    expect(canPerformNotebookAction('owner', 'manage_invitations')).toBe(true);
    expect(canPerformNotebookAction('owner', 'manage_members')).toBe(true);
    expect(canPerformNotebookAction('owner', 'leave_notebook')).toBe(false);
    expect(canPerformNotebookAction('owner', 'edit_content')).toBe(false);

    expect(ROLE_ACTION_MATRIX.editor.view_members).toBe(true);
    expect(ROLE_ACTION_MATRIX.editor.manage_invitations).toBe(false);
    expect(ROLE_ACTION_MATRIX.editor.manage_members).toBe(false);
    expect(ROLE_ACTION_MATRIX.editor.leave_notebook).toBe(true);

    expect(ROLE_ACTION_MATRIX.viewer.view_members).toBe(true);
    expect(ROLE_ACTION_MATRIX.viewer.manage_invitations).toBe(false);
    expect(ROLE_ACTION_MATRIX.viewer.manage_members).toBe(false);
    expect(ROLE_ACTION_MATRIX.viewer.leave_notebook).toBe(true);
  });

  it('runs end-to-end sharing lifecycle: invite create/hash, accept, member role change, revoke, leave, and content-free audit trail', async () => {
    let clock = new Date('2026-11-21T10:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const sharingRepo = new MemoryCloudSharingRepository(notebookRepo, identityRepo);
    const config = loadServerConfig(TEST_ENV);

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      sharingRepository: sharingRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => clock,
    });

    const alice = await createAuthedUser(
      identityRepo,
      'sub-alice',
      'Alice Noether',
      'alice@example.edu',
      clock,
    );
    const bob = await createAuthedUser(
      identityRepo,
      'sub-bob',
      'Bob Galois',
      'bob@example.edu',
      clock,
    );
    const carol = await createAuthedUser(
      identityRepo,
      'sub-carol',
      'Carol Ramanujan',
      'carol@example.edu',
      clock,
    );
    const dave = await createAuthedUser(
      identityRepo,
      'sub-dave',
      'Dave Outsider',
      'dave@example.edu',
      clock,
    );

    const createdNb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Private Cohomology Draft',
      idempotencyKey: 'share-e2e-nb-01',
      now: clock,
    });
    const nbId = createdNb.notebook.id;

    // 1. Owner creates an Editor invitation (raw token returned ONCE; only SHA-256 hash stored)
    const inviteRes = await createInvitation(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ targetRole: 'editor', expiresInHours: 48 }),
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as {
      ok: boolean;
      inviteToken: string;
      invitation: { id: string; targetRole: string; status: string; expiresAt: string };
    };
    expect(inviteBody.ok).toBe(true);
    expect(inviteBody.invitation.targetRole).toBe('editor');
    expect(inviteBody.invitation.status).toBe('pending');
    expect(inviteBody.inviteToken.length).toBeGreaterThanOrEqual(40);

    // Verify raw token is NOT stored in repository; only SHA-256 hash is stored
    const hashes = sharingRepo.getStoredTokenHashesForTesting();
    expect(hashes).toContain(hashInvitationToken(inviteBody.inviteToken));
    expect(hashes).not.toContain(inviteBody.inviteToken);

    // Verify GET /invitations NEVER returns raw token or tokenHash
    const listInvRes = await listInvitations(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(listInvRes.status).toBe(200);
    const listInvText = await listInvRes.text();
    expect(listInvText).not.toContain(inviteBody.inviteToken);
    expect(listInvText).not.toContain(hashInvitationToken(inviteBody.inviteToken));

    // 2. Owner attempting to accept their own invitation gets 409 ALREADY_MEMBER and does NOT consume it
    const ownerAcceptRes = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: inviteBody.inviteToken }),
      }),
    );
    expect(ownerAcceptRes.status).toBe(409);
    expect(((await ownerAcceptRes.json()) as { error: string }).error).toBe('ALREADY_MEMBER');

    // 3. Bob accepts the invitation and becomes an active Editor
    clock = new Date('2026-11-21T10:05:00.000Z');
    const bobAcceptRes = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: inviteBody.inviteToken }),
      }),
    );
    expect(bobAcceptRes.status).toBe(200);
    const bobAcceptBody = (await bobAcceptRes.json()) as {
      ok: boolean;
      membershipId: string;
      role: string;
      notebook: { id: string; title: string; accessRole: string; isOwner: boolean };
    };
    expect(bobAcceptBody.role).toBe('editor');
    expect(bobAcceptBody.notebook.id).toBe(nbId);
    expect(bobAcceptBody.notebook.isOwner).toBe(false);

    // 4. Reusing the same invitation fails with uniform 400 INVITATION_INVALID_OR_EXPIRED
    const reuseRes = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: carol.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: inviteBody.inviteToken }),
      }),
    );
    expect(reuseRes.status).toBe(400);
    const reuseBody = (await reuseRes.json()) as { error: string; message: string };
    expect(reuseBody.error).toBe('INVITATION_INVALID_OR_EXPIRED');
    expect(reuseBody.message).not.toContain('Cohomology');

    // 5. Revoking an already accepted invitation returns 409
    const revokeAcceptedRes = await revokeInvitation(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations/${inviteBody.invitation.id}`,
        {
          method: 'DELETE',
          headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
        },
      ),
      { params: Promise.resolve({ id: nbId, invitationId: inviteBody.invitation.id }) },
    );
    expect(revokeAcceptedRes.status).toBe(409);

    // 6. Members list is readable by owner and editor, NEVER exposes emails, and returns 404 to outsider Dave
    const bobMembersRes = await listMembers(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members`, {
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(bobMembersRes.status).toBe(200);
    const bobMembersText = await bobMembersRes.text();
    expect(bobMembersText).not.toContain('alice@example.edu');
    expect(bobMembersText).not.toContain('bob@example.edu');
    const bobMembersBody = JSON.parse(bobMembersText) as {
      members: Array<{ membershipId: string; displayName: string; role: string; isOwner: boolean }>;
    };
    expect(bobMembersBody.members).toHaveLength(2);
    const ownerMember = bobMembersBody.members.find((m) => m.isOwner)!;
    expect(ownerMember.displayName).toBe('Alice Noether');

    const daveMembersRes = await listMembers(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members`, {
        headers: { origin: WEB_ORIGIN, cookie: dave.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(daveMembersRes.status).toBe(404);

    // 7. Editor Bob CANNOT create/list/revoke invitations or change/remove members (403)
    const bobCreateInvite = await createInvitation(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ targetRole: 'viewer' }),
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(bobCreateInvite.status).toBe(403);

    const bobListInv = await listInvitations(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(bobListInv.status).toBe(403);

    const bobPatchOwner = await patchMember(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members/${ownerMember.membershipId}`,
        {
          method: 'PATCH',
          headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ role: 'viewer' }),
        },
      ),
      { params: Promise.resolve({ id: nbId, memberId: ownerMember.membershipId }) },
    );
    expect(bobPatchOwner.status).toBe(403);

    // 8. Owner CANNOT demote, remove, or leave their own owner membership
    const demoteSelf = await patchMember(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members/${ownerMember.membershipId}`,
        {
          method: 'PATCH',
          headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ role: 'editor' }),
        },
      ),
      { params: Promise.resolve({ id: nbId, memberId: ownerMember.membershipId }) },
    );
    expect(demoteSelf.status).toBe(403);
    expect(((await demoteSelf.json()) as { error: string }).error).toBe('OWNER_PROTECTED');

    const revokeSelf = await revokeMember(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members/${ownerMember.membershipId}`,
        {
          method: 'DELETE',
          headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
        },
      ),
      { params: Promise.resolve({ id: nbId, memberId: ownerMember.membershipId }) },
    );
    expect(revokeSelf.status).toBe(403);
    expect(((await revokeSelf.json()) as { error: string }).error).toBe('OWNER_PROTECTED');

    const ownerLeave = await leaveNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/leave`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(ownerLeave.status).toBe(403);
    expect(((await ownerLeave.json()) as { error: string }).error).toBe('OWNER_PROTECTED');

    // 9. Owner updates Bob from Editor -> Viewer, then revokes Bob (immediate revocation on next request)
    const changeRoleRes = await patchMember(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members/${bobAcceptBody.membershipId}`,
        {
          method: 'PATCH',
          headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ role: 'viewer' }),
        },
      ),
      { params: Promise.resolve({ id: nbId, memberId: bobAcceptBody.membershipId }) },
    );
    expect(changeRoleRes.status).toBe(200);
    expect(((await changeRoleRes.json()) as { member: { role: string } }).member.role).toBe(
      'viewer',
    );

    const revokeBobRes = await revokeMember(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members/${bobAcceptBody.membershipId}`,
        {
          method: 'DELETE',
          headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
        },
      ),
      { params: Promise.resolve({ id: nbId, memberId: bobAcceptBody.membershipId }) },
    );
    expect(revokeBobRes.status).toBe(200);

    // Immediate revocation check: Bob gets 404 on next notebook & members read
    const bobAfterRevoke = await getNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(bobAfterRevoke.status).toBe(404);

    // 10. Carol accepts a Viewer invite and then leaves voluntarily
    const carolInvRes = await createInvitation(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ targetRole: 'viewer' }),
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    const carolInv = (await carolInvRes.json()) as { inviteToken: string };
    const carolAccept = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: carol.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: carolInv.inviteToken }),
      }),
    );
    expect(carolAccept.status).toBe(200);

    // Active member Carol trying to accept a second invite gets 409 ALREADY_MEMBER without role mutation
    const extraInvRes = await createInvitation(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ targetRole: 'editor' }),
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    const extraInv = (await extraInvRes.json()) as { inviteToken: string; invitation: { id: string } };
    const carolDupAccept = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: carol.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: extraInv.inviteToken }),
      }),
    );
    expect(carolDupAccept.status).toBe(409);

    // Revoke unused extra invite -> cannot be accepted afterwards
    const revokeExtra = await revokeInvitation(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations/${extraInv.invitation.id}`,
        {
          method: 'DELETE',
          headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
        },
      ),
      { params: Promise.resolve({ id: nbId, invitationId: extraInv.invitation.id }) },
    );
    expect(revokeExtra.status).toBe(200);
    const acceptRevoked = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: dave.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: extraInv.inviteToken }),
      }),
    );
    expect(acceptRevoked.status).toBe(400);

    // Carol leaves voluntarily -> loses access immediately
    const carolLeaveRes = await leaveNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/leave`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: carol.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(carolLeaveRes.status).toBe(200);
    const carolAfterLeave = await getNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
        headers: { origin: WEB_ORIGIN, cookie: carol.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(carolAfterLeave.status).toBe(404);

    // 11. Verify content-free audit trail contains all expected events and ZERO titles/emails/tokens
    const events = sharingRepo.getAuditEvents();
    const types = events.map((e) => e.eventType);
    expect(types).toContain('notebook.created');
    expect(types).toContain('invitation.created');
    expect(types).toContain('invitation.accepted');
    expect(types).toContain('invitation.revoked');
    expect(types).toContain('membership.role_changed');
    expect(types).toContain('membership.revoked');
    expect(types).toContain('membership.left');

    const serializedAudit = JSON.stringify(events);
    expect(serializedAudit).not.toContain('Private Cohomology Draft');
    expect(serializedAudit).not.toContain('alice@example.edu');
    expect(serializedAudit).not.toContain('bob@example.edu');
    expect(serializedAudit).not.toContain(inviteBody.inviteToken);
    expect(serializedAudit).not.toContain(carolInv.inviteToken);
  });

  it('enforces single-use concurrency, expiry, soft-deleted notebook rejection, pending invite cap, and rate limiting', async () => {
    let clock = new Date('2026-11-21T12:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const sharingRepo = new MemoryCloudSharingRepository(notebookRepo, identityRepo);
    const config = loadServerConfig(TEST_ENV);

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      sharingRepository: sharingRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => clock,
    });

    const alice = await createAuthedUser(identityRepo, 'sub-c-a', 'Alice', 'a@e.edu', clock);
    const bob = await createAuthedUser(identityRepo, 'sub-c-b', 'Bob', 'b@e.edu', clock);
    const carol = await createAuthedUser(identityRepo, 'sub-c-c', 'Carol', 'c@e.edu', clock);

    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Concurrency Proof',
      idempotencyKey: 'conc-nb-001',
      now: clock,
    });

    // Concurrent acceptance: exactly ONE user succeeds, the other gets 400
    const created = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb.notebook.id,
      targetRole: 'editor',
      expiresInHours: 24,
      now: clock,
    });

    const [r1, r2] = await Promise.all([
      acceptInvitation(
        new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
          method: 'POST',
          headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ token: created.rawToken }),
        }),
      ),
      acceptInvitation(
        new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
          method: 'POST',
          headers: { origin: WEB_ORIGIN, cookie: carol.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ token: created.rawToken }),
        }),
      ),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 400]);

    // Expired invitation rejected uniformly
    const expiring = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: nb.notebook.id,
      targetRole: 'viewer',
      expiresInHours: 1,
      now: clock,
    });
    clock = new Date(clock.getTime() + 2 * 60 * 60 * 1000);
    const expiredAccept = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: carol.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: expiring.rawToken }),
      }),
    );
    expect(expiredAccept.status).toBe(400);
    expect(((await expiredAccept.json()) as { error: string }).error).toBe(
      'INVITATION_INVALID_OR_EXPIRED',
    );

    // Pending invitation cap (20 max) enforced cleanly with 409
    for (let i = 0; i < 20; i += 1) {
      await sharingRepo.createInvitation({
        actorUserId: alice.user.id,
        notebookId: nb.notebook.id,
        targetRole: 'viewer',
        expiresInHours: 72,
        now: clock,
      });
    }
    const overCapRes = await createInvitation(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nb.notebook.id}/invitations`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ targetRole: 'viewer' }),
      }),
      { params: Promise.resolve({ id: nb.notebook.id }) },
    );
    expect(overCapRes.status).toBe(409);
    expect(((await overCapRes.json()) as { error: string }).error).toBe(
      'INVITATION_LIMIT_REACHED',
    );

    // Invitation to a soft-deleted notebook fails uniformly with 400
    const deletedNb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'To Be Soft Deleted',
      idempotencyKey: 'del-nb-001',
      now: clock,
    });
    const delInvite = await sharingRepo.createInvitation({
      actorUserId: alice.user.id,
      notebookId: deletedNb.notebook.id,
      targetRole: 'viewer',
      expiresInHours: 24,
      now: clock,
    });
    const delRes = await deleteNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${deletedNb.notebook.id}`, {
        method: 'DELETE',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      { params: Promise.resolve({ id: deletedNb.notebook.id }) },
    );
    expect(delRes.status).toBe(200);

    const acceptDeletedRes = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: carol.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: delInvite.rawToken }),
      }),
    );
    expect(acceptDeletedRes.status).toBe(400);
    expect(((await acceptDeletedRes.json()) as { error: string }).error).toBe(
      'INVITATION_INVALID_OR_EXPIRED',
    );

    // Rate limiting on accept endpoint (15 requests / 10 min) returns 429 + Retry-After
    resetRateLimiterForTesting();
    let lastStatus = 0;
    let retryAfter: string | null = null;
    for (let i = 0; i < 16; i += 1) {
      const res = await acceptInvitation(
        new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
          method: 'POST',
          headers: { origin: WEB_ORIGIN, cookie: carol.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
        }),
      );
      lastStatus = res.status;
      retryAfter = res.headers.get('retry-after');
    }
    expect(lastStatus).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
  });

  it('rejects unauthenticated, revoked sessions, bad CORS/CSRF, invalid inputs, privilege escalation, oversized payloads, and DB outages safely', async () => {
    const now = new Date('2026-11-21T14:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const sharingRepo = new MemoryCloudSharingRepository(notebookRepo, identityRepo);
    const config = loadServerConfig(TEST_ENV);

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      sharingRepository: sharingRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const alice = await createAuthedUser(identityRepo, 'sub-sec', 'Alice', 'a@sec.edu', now);
    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Security Hardening',
      idempotencyKey: 'sec-nb-001',
      now,
    });
    const nbId = nb.notebook.id;

    // CORS preflight allowlist vs untrusted origin across all sharing routes
    for (const handler of [
      optionsMembers,
      optionsMemberById,
      optionsLeave,
      optionsInvitations,
      optionsInvitationById,
      optionsAccept,
    ]) {
      const okPre = await handler(
        new Request('http://127.0.0.1:8080/api/v1/test', {
          method: 'OPTIONS',
          headers: { origin: WEB_ORIGIN },
        }),
      );
      expect(okPre.status).toBe(204);
      const badPre = await handler(
        new Request('http://127.0.0.1:8080/api/v1/test', {
          method: 'OPTIONS',
          headers: { origin: 'https://evil.example' },
        }),
      );
      expect(badPre.status).toBe(403);
    }

    // CSRF untrusted Origin rejected
    const csrfBad = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie: alice.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
      }),
    );
    expect(csrfBad.status).toBe(403);

    // Owner role injection rejected on invite creation
    const ownerRoleInvite = await createInvitation(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ targetRole: 'owner' }),
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(ownerRoleInvite.status).toBe(400);

    // Out-of-bounds TTL (> 168h) rejected
    const badTtl = await createInvitation(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/invitations`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ targetRole: 'viewer', expiresInHours: 999 }),
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(badTtl.status).toBe(400);

    // Unexpected client field rejected
    const unexpectedField = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          role: 'owner',
        }),
      }),
    );
    expect(unexpectedField.status).toBe(400);

    // Oversized body (> 16 KiB) rejected with 413
    const hugeRes = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'a'.repeat(20_000) }),
      }),
    );
    expect(hugeRes.status).toBe(413);

    // Invalid UUID rejected
    const badUuid = await listMembers(
      new Request('http://127.0.0.1:8080/api/v1/notebooks/not-a-uuid/members', {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      { params: Promise.resolve({ id: 'not-a-uuid' }) },
    );
    expect(badUuid.status).toBe(400);

    // Revoked session rejected with 401
    await identityRepo.revokeSessionByTokenHash(hashSessionToken(alice.token), now);
    const revokedSessionRes = await listMembers(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/members`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      { params: Promise.resolve({ id: nbId }) },
    );
    expect(revokedSessionRes.status).toBe(401);

    // Database outage never leaks SQL details or credentials
    const bob = await createAuthedUser(identityRepo, 'sub-outage', 'Bob', 'b@sec.edu', now);
    const failingSharingRepo: CloudSharingRepository = {
      listMembers: async () => {
        throw new Error('SQLSTATE 08006 postgresql://secret:pw@ep-neon/neondb');
      },
      updateMemberRole: async () => {
        throw new Error('DB failure');
      },
      revokeMember: async () => {
        throw new Error('DB failure');
      },
      leaveNotebook: async () => {
        throw new Error('DB failure');
      },
      listInvitations: async () => {
        throw new Error('DB failure');
      },
      createInvitation: async () => {
        throw new Error('DB failure');
      },
      revokeInvitation: async () => {
        throw new Error('DB failure');
      },
      acceptInvitation: async () => {
        throw new Error('SQLSTATE 40P01 internal-secret-host');
      },
    };
    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      sharingRepository: failingSharingRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });
    const outageRes = await acceptInvitation(
      new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
      }),
    );
    expect(outageRes.status).toBe(503);
    const outageText = await outageRes.text();
    expect(outageText).not.toContain('internal-secret-host');
    expect(outageText).not.toContain('SQLSTATE');
  });

  it('rolls back PostgreSQL transaction and enforces parent-first lock order (cloud_notebooks -> notebook_invitations -> notebook_memberships) during acceptInvitation', async () => {
    const executedSql: string[] = [];
    const lockOrder: string[] = [];
    let released = false;
    const mockClient = {
      query: async (sql: string) => {
        executedSql.push(sql.trim().split(/\s+/)[0].toUpperCase());
        if (sql.includes('FROM cloud_notebooks') && sql.includes('FOR UPDATE')) {
          lockOrder.push('cloud_notebooks');
          return {
            rows: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                owner_user_id: '33333333-3333-4333-8333-333333333333',
                title: 'Atomic Accept',
                schema_version: 2,
                metadata_revision: 1,
                document_head_revision: 0,
                created_at: new Date('2026-11-21T00:00:00.000Z'),
                updated_at: new Date('2026-11-21T00:00:00.000Z'),
                deleted_at: null,
              },
            ],
          };
        }
        if (sql.includes('FROM notebook_invitations') && !sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                notebook_id: '22222222-2222-4222-8222-222222222222',
              },
            ],
          };
        }
        if (sql.includes('FROM notebook_invitations') && sql.includes('FOR UPDATE')) {
          lockOrder.push('notebook_invitations');
          return {
            rows: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                notebook_id: '22222222-2222-4222-8222-222222222222',
                target_role: 'editor',
                expires_at: new Date('2026-11-25T00:00:00.000Z'),
                accepted_at: null,
                revoked_at: null,
              },
            ],
          };
        }
        if (sql.includes('FROM notebook_memberships') && sql.includes('FOR UPDATE')) {
          lockOrder.push('notebook_memberships');
          return { rows: [] };
        }
        if (sql.includes('UPDATE notebook_invitations')) {
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes('INSERT INTO audit_events')) {
          throw new Error('simulated audit failure');
        }
        return { rows: [] };
      },
      release: () => {
        released = true;
      },
    };
    const mockPool = {
      connect: async () => mockClient,
    } as unknown as Pool;

    const repo = new PostgresCloudSharingRepository(mockPool);
    await expect(
      repo.acceptInvitation({
        actorUserId: '44444444-4444-4444-8444-444444444444',
        rawToken: 'valid_token_with_high_entropy_1234567890abcdef',
        now: new Date('2026-11-21T12:00:00.000Z'),
      }),
    ).rejects.toThrow('simulated audit failure');

    expect(lockOrder).toEqual(['cloud_notebooks', 'notebook_invitations', 'notebook_memberships']);
    expect(executedSql).toEqual([
      'BEGIN',
      'SELECT',
      'SELECT',
      'SELECT',
      'SELECT',
      'INSERT',
      'UPDATE',
      'INSERT',
      'ROLLBACK',
    ]);
    expect(released).toBe(true);
  });

  it('SEC-005 regressions: tightens CSRF Sec-Fetch-Site, enforces POST /leave body bounds, and bounds rate-limiter memory per policy window', async () => {
    const now = new Date('2026-11-21T16:00:00.000Z');
    const config = loadServerConfig(TEST_ENV);

    // CSRF: reject missing Origin + Sec-Fetch-Site: none; allow same-origin
    expect(
      isCsrfOriginAllowed(
        new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
          method: 'POST',
          headers: { 'sec-fetch-site': 'none' },
        }),
        config,
      ),
    ).toBe(false);
    expect(
      isCsrfOriginAllowed(
        new Request('http://127.0.0.1:8080/api/v1/invitations/accept', {
          method: 'POST',
          headers: { 'sec-fetch-site': 'same-origin' },
        }),
        config,
      ),
    ).toBe(true);

    // POST /leave rejects oversized bodies (413) and unexpected privilege fields (400)
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const sharingRepo = new MemoryCloudSharingRepository(notebookRepo, identityRepo);
    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      sharingRepository: sharingRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });
    const alice = await createAuthedUser(identityRepo, 'sub-l-a', 'Alice', 'al@sec.edu', now);
    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Leave Guard',
      idempotencyKey: 'leave-guard-01',
      now,
    });
    const unexpectedLeaveBody = await leaveNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nb.notebook.id}/leave`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'owner' }),
      }),
      { params: Promise.resolve({ id: nb.notebook.id }) },
    );
    expect(unexpectedLeaveBody.status).toBe(400);

    const hugeLeaveBody = await leaveNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nb.notebook.id}/leave`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ junk: 'x'.repeat(20_000) }),
      }),
      { params: Promise.resolve({ id: nb.notebook.id }) },
    );
    expect(hugeLeaveBody.status).toBe(413);

    // Rate limiter memory bound & per-policy window expiration
    resetRateLimiterForTesting();
    for (let i = 0; i < MAX_TRACKED_RATE_LIMIT_KEYS + 50; i += 1) {
      consumeRateLimit(INVITATION_ACCEPT_RATE_LIMIT, `user-${i}`, now);
    }
    expect(getTrackedRateLimitKeyCountForTesting()).toBeLessThanOrEqual(
      MAX_TRACKED_RATE_LIMIT_KEYS,
    );

    // After window expires, same user is allowed again cleanly
    const later = new Date(now.getTime() + INVITATION_ACCEPT_RATE_LIMIT.windowMs + 1_000);
    const afterExpiry = consumeRateLimit(INVITATION_ACCEPT_RATE_LIMIT, 'user-0', later);
    expect(afterExpiry.allowed).toBe(true);
  });
});
