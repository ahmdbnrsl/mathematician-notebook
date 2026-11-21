import { afterEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import {
  GET as listNotebooks,
  OPTIONS as optionsNotebooks,
  POST as createNotebook,
} from './route';
import {
  DELETE as deleteNotebook,
  GET as getNotebook,
  OPTIONS as optionsNotebookById,
  PATCH as patchNotebook,
} from './[id]/route';
import { ROLE_ACTION_MATRIX, canPerformNotebookAction } from '@/lib/authorization';
import {
  MemoryCloudNotebookRepository,
  OwnershipProtectionError,
  PostgresCloudNotebookRepository,
  type CloudNotebookRepository,
} from '@/lib/cloudNotebookRepository';
import { loadServerConfig } from '@/lib/config';
import { LiveGoogleOidcAdapter } from '@/lib/googleOidc';
import { MemoryIdentityRepository } from '@/lib/identityRepository';
import { setCloudAuthRuntimeForTesting } from '@/lib/runtime';
import {
  SESSION_COOKIE_NAME,
  generateOpaqueSessionToken,
  hashSessionToken,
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

function paramsFor(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function createAuthedSession(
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
    new Date(now.getTime() + 60 * 60 * 1000),
  );
  return { user, token, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

describe('CLOUD-00C Cloud Notebook Ownership & Authorization API', () => {
  afterEach(() => {
    setCloudAuthRuntimeForTesting(null);
  });

  it('enforces end-to-end owner lifecycle: create, idempotent retry, list pagination, get, rename with optimistic concurrency, and soft-delete', async () => {
    let clock = new Date('2026-11-21T06:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const config = loadServerConfig(TEST_ENV);

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => clock,
    });

    const alice = await createAuthedSession(
      identityRepo,
      'google-sub-alice',
      'Alice Noether',
      'alice@example.edu',
      clock,
    );

    // 1. Create notebook
    const createRes1 = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: {
          origin: WEB_ORIGIN,
          cookie: alice.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          title: '  Riemann   Zeta Notes  ',
          idempotencyKey: 'create-key-0001',
        }),
      }),
    );
    expect(createRes1.status).toBe(201);
    expect(createRes1.headers.get('access-control-allow-origin')).toBe(WEB_ORIGIN);
    expect(createRes1.headers.get('cache-control')).toBe('no-store');
    const createdBody1 = (await createRes1.json()) as {
      ok: boolean;
      created: boolean;
      notebook: {
        id: string;
        ownerUserId: string;
        title: string;
        schemaVersion: number;
        metadataRevision: number;
        documentHeadRevision: number;
        accessRole: string;
        isOwner: boolean;
        contentSynced: boolean;
      };
    };
    expect(createdBody1.ok).toBe(true);
    expect(createdBody1.created).toBe(true);
    expect(createdBody1.notebook.ownerUserId).toBe(alice.user.id);
    expect(createdBody1.notebook.title).toBe('Riemann Zeta Notes');
    expect(createdBody1.notebook.schemaVersion).toBe(2);
    expect(createdBody1.notebook.metadataRevision).toBe(1);
    expect(createdBody1.notebook.documentHeadRevision).toBe(0);
    expect(createdBody1.notebook.accessRole).toBe('owner');
    expect(createdBody1.notebook.isOwner).toBe(true);
    expect(createdBody1.notebook.contentSynced).toBe(false);

    // 2. Idempotent creation retry returns 200 with exact same ID and zero duplicates
    const retryRes = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: {
          origin: WEB_ORIGIN,
          cookie: alice.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Different title on retry',
          idempotencyKey: 'create-key-0001',
        }),
      }),
    );
    expect(retryRes.status).toBe(200);
    const retryBody = (await retryRes.json()) as { created: boolean; notebook: { id: string; title: string } };
    expect(retryBody.created).toBe(false);
    expect(retryBody.notebook.id).toBe(createdBody1.notebook.id);
    expect(retryBody.notebook.title).toBe('Riemann Zeta Notes');
    expect(notebookRepo.activeNotebookCount).toBe(1);

    // 3. Create two more notebooks to verify deterministic cursor pagination
    clock = new Date('2026-11-21T06:01:00.000Z');
    const createRes2 = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Modular Forms', idempotencyKey: 'create-key-0002' }),
      }),
    );
    expect(createRes2.status).toBe(201);
    const nb2 = ((await createRes2.json()) as { notebook: { id: string } }).notebook;

    clock = new Date('2026-11-21T06:02:00.000Z');
    const createRes3 = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Elliptic Curves', idempotencyKey: 'create-key-0003' }),
      }),
    );
    expect(createRes3.status).toBe(201);
    const nb3 = ((await createRes3.json()) as { notebook: { id: string } }).notebook;

    const page1Res = await listNotebooks(
      new Request('http://127.0.0.1:8080/api/v1/notebooks?limit=2', {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      notebooks: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page1.notebooks.map((n) => n.id)).toEqual([nb3.id, nb2.id]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await listNotebooks(
      new Request(
        `http://127.0.0.1:8080/api/v1/notebooks?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
        { headers: { origin: WEB_ORIGIN, cookie: alice.cookie } },
      ),
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      notebooks: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page2.notebooks.map((n) => n.id)).toEqual([createdBody1.notebook.id]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    // 4. Get single notebook
    const getRes = await getNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${createdBody1.notebook.id}`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(createdBody1.notebook.id),
    );
    expect(getRes.status).toBe(200);

    // 5. Rename with matching expectedMetadataRevision succeeds and increments revision
    clock = new Date('2026-11-21T06:03:00.000Z');
    const renameRes = await patchNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${createdBody1.notebook.id}`, {
        method: 'PATCH',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Riemann Zeta — Revised',
          expectedMetadataRevision: 1,
        }),
      }),
      paramsFor(createdBody1.notebook.id),
    );
    expect(renameRes.status).toBe(200);
    const renamedBody = (await renameRes.json()) as {
      notebook: { title: string; metadataRevision: number };
    };
    expect(renamedBody.notebook.title).toBe('Riemann Zeta — Revised');
    expect(renamedBody.notebook.metadataRevision).toBe(2);

    // 6. Stale rename returns 409 Conflict with safe conflict metadata
    const staleRes = await patchNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${createdBody1.notebook.id}`, {
        method: 'PATCH',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Stale overwrite attempt',
          expectedMetadataRevision: 1,
        }),
      }),
      paramsFor(createdBody1.notebook.id),
    );
    expect(staleRes.status).toBe(409);
    const staleBody = (await staleRes.json()) as {
      error: string;
      conflict: { currentTitle: string; currentMetadataRevision: number; updatedAt: string };
    };
    expect(staleBody.error).toBe('REVISION_CONFLICT');
    expect(staleBody.conflict.currentTitle).toBe('Riemann Zeta — Revised');
    expect(staleBody.conflict.currentMetadataRevision).toBe(2);

    // 7. Soft-delete removes notebook from ordinary listings & GET, preserves identity/memberships
    const membershipCountBeforeDelete = notebookRepo.membershipCount;
    const deleteRes = await deleteNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${createdBody1.notebook.id}`, {
        method: 'DELETE',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(createdBody1.notebook.id),
    );
    expect(deleteRes.status).toBe(200);
    expect(notebookRepo.membershipCount).toBe(membershipCountBeforeDelete);
    expect(identityRepo.userCount).toBe(1);

    const getAfterDelete = await getNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${createdBody1.notebook.id}`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(createdBody1.notebook.id),
    );
    expect(getAfterDelete.status).toBe(404);

    // Retrying create with a soft-deleted notebook's idempotency key does NOT silently resurrect
    const resurrectAttempt = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Should not resurrect', idempotencyKey: 'create-key-0001' }),
      }),
    );
    expect(resurrectAttempt.status).toBe(409);
    expect(((await resurrectAttempt.json()) as { error: string }).error).toBe(
      'IDEMPOTENCY_KEY_ALREADY_DELETED',
    );
  });

  it('enforces cross-user isolation, role matrix (owner/editor/viewer), ID enumeration protection, and owner membership protection', async () => {
    const now = new Date('2026-11-21T07:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const config = loadServerConfig(TEST_ENV);

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const alice = await createAuthedSession(identityRepo, 'sub-a', 'Alice', 'a@example.edu', now);
    const bob = await createAuthedSession(identityRepo, 'sub-b', 'Bob', 'b@example.edu', now);
    const carol = await createAuthedSession(identityRepo, 'sub-c', 'Carol', 'c@example.edu', now);
    const dave = await createAuthedSession(identityRepo, 'sub-d', 'Dave', 'd@example.edu', now);

    // Verify role matrix (CLOUD-00D enables owner invite_members; edit_content stays deferred)
    expect(canPerformNotebookAction('owner', 'rename_metadata')).toBe(true);
    expect(canPerformNotebookAction('owner', 'soft_delete')).toBe(true);
    expect(canPerformNotebookAction('owner', 'invite_members')).toBe(true);
    expect(canPerformNotebookAction('editor', 'invite_members')).toBe(false);
    expect(canPerformNotebookAction('viewer', 'invite_members')).toBe(false);
    expect(canPerformNotebookAction('owner', 'edit_content')).toBe(false);
    expect(ROLE_ACTION_MATRIX.editor.rename_metadata).toBe(false);
    expect(ROLE_ACTION_MATRIX.viewer.soft_delete).toBe(false);

    const created = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Alice Private Conjecture',
      idempotencyKey: 'alice-private-01',
      now,
    });
    const nbId = created.notebook.id;

    // Grant editor to Bob and viewer to Carol; Dave has no membership at all
    notebookRepo.grantMembershipForTesting(nbId, bob.user.id, 'editor');
    notebookRepo.grantMembershipForTesting(nbId, carol.user.id, 'viewer');

    // Owner membership cannot be accidentally revoked
    expect(() => notebookRepo.revokeMembershipForTesting(nbId, alice.user.id, now)).toThrow(
      OwnershipProtectionError,
    );

    // Outsider Dave sees empty list and 404 (not 403, preventing ID enumeration!) on GET/PATCH/DELETE
    const daveList = await listNotebooks(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        headers: { origin: WEB_ORIGIN, cookie: dave.cookie },
      }),
    );
    expect(((await daveList.json()) as { notebooks: unknown[] }).notebooks).toEqual([]);

    const daveGet = await getNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
        headers: { origin: WEB_ORIGIN, cookie: dave.cookie },
      }),
      paramsFor(nbId),
    );
    expect(daveGet.status).toBe(404);

    const davePatch = await patchNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
        method: 'PATCH',
        headers: { origin: WEB_ORIGIN, cookie: dave.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Hijacked', expectedMetadataRevision: 1 }),
      }),
      paramsFor(nbId),
    );
    expect(davePatch.status).toBe(404);

    const daveDelete = await deleteNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
        method: 'DELETE',
        headers: { origin: WEB_ORIGIN, cookie: dave.cookie },
      }),
      paramsFor(nbId),
    );
    expect(daveDelete.status).toBe(404);

    // Editor Bob & Viewer Carol CAN view metadata, CANNOT rename or delete (403)
    for (const [member, expectedRole] of [
      [bob, 'editor'],
      [carol, 'viewer'],
    ] as const) {
      const readRes = await getNotebook(
        new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
          headers: { origin: WEB_ORIGIN, cookie: member.cookie },
        }),
        paramsFor(nbId),
      );
      expect(readRes.status).toBe(200);
      const readBody = (await readRes.json()) as { notebook: { accessRole: string; isOwner: boolean } };
      expect(readBody.notebook.accessRole).toBe(expectedRole);
      expect(readBody.notebook.isOwner).toBe(false);

      const patchRes = await patchNotebook(
        new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
          method: 'PATCH',
          headers: { origin: WEB_ORIGIN, cookie: member.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Unauthorized rename', expectedMetadataRevision: 1 }),
        }),
        paramsFor(nbId),
      );
      expect(patchRes.status).toBe(403);

      const delRes = await deleteNotebook(
        new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
          method: 'DELETE',
          headers: { origin: WEB_ORIGIN, cookie: member.cookie },
        }),
        paramsFor(nbId),
      );
      expect(delRes.status).toBe(403);
    }

    // Revoking Bob's membership immediately revokes read access (404)
    notebookRepo.revokeMembershipForTesting(nbId, bob.user.id, now);
    const revokedRead = await getNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}`, {
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie },
      }),
      paramsFor(nbId),
    );
    expect(revokedRead.status).toBe(404);
  });

  it('rejects unauthenticated requests, CSRF origins, ownership injection, invalid inputs, oversized payloads, and database failures safely', async () => {
    const now = new Date('2026-11-21T08:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const config = loadServerConfig(TEST_ENV);

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const alice = await createAuthedSession(identityRepo, 'sub-val', 'Alice', 'a@example.edu', now);

    // Unauthenticated
    const unauth = await listNotebooks(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', { headers: { origin: WEB_ORIGIN } }),
    );
    expect(unauth.status).toBe(401);

    // CORS preflight allowlist vs untrusted origin
    const goodPre = await optionsNotebooks(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'OPTIONS',
        headers: { origin: WEB_ORIGIN },
      }),
    );
    expect(goodPre.status).toBe(204);
    expect(goodPre.headers.get('access-control-allow-origin')).toBe(WEB_ORIGIN);

    const badPre = await optionsNotebookById(
      new Request('http://127.0.0.1:8080/api/v1/notebooks/11111111-1111-4111-8111-111111111111', {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example' },
      }),
    );
    expect(badPre.status).toBe(403);

    // CSRF untrusted origin POST
    const csrfPost = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie: alice.cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Evil', idempotencyKey: 'csrf-key-001' }),
      }),
    );
    expect(csrfPost.status).toBe(403);

    // Ownership injection rejected
    const injectRes = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Injected',
          idempotencyKey: 'inject-key-01',
          ownerUserId: '00000000-0000-0000-0000-000000000000',
        }),
      }),
    );
    expect(injectRes.status).toBe(400);
    expect(((await injectRes.json()) as { error: string }).error).toBe('FORBIDDEN_CLIENT_FIELD');

    // Oversized body (> 16 KiB) rejected with 413
    const hugeBody = JSON.stringify({ title: 'A'.repeat(20_000), idempotencyKey: 'oversized-01' });
    const oversizedRes = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: hugeBody,
      }),
    );
    expect(oversizedRes.status).toBe(413);

    // Malformed JSON
    const badJson = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: '{not-valid-json',
      }),
    );
    expect(badJson.status).toBe(400);

    // Empty title & invalid UUID & invalid pagination
    const emptyTitle = await createNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: '   ', idempotencyKey: 'empty-title-01' }),
      }),
    );
    expect(emptyTitle.status).toBe(400);

    const badUuid = await getNotebook(
      new Request('http://127.0.0.1:8080/api/v1/notebooks/not-a-uuid', {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor('not-a-uuid'),
    );
    expect(badUuid.status).toBe(400);

    const badLimit = await listNotebooks(
      new Request('http://127.0.0.1:8080/api/v1/notebooks?limit=500', {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
    );
    expect(badLimit.status).toBe(400);

    // Database unavailable never leaks internal SQL errors
    const failingRepo: CloudNotebookRepository = {
      listAccessibleNotebooks: async () => {
        throw new Error('ECONNREFUSED postgresql://internal-secret-host/neondb');
      },
      createNotebook: async () => {
        throw new Error('SQLSTATE 23505 secret detail');
      },
      getAccessibleNotebook: async () => {
        throw new Error('DB down');
      },
      renameNotebook: async () => {
        throw new Error('DB down');
      },
      softDeleteNotebook: async () => {
        throw new Error('DB down');
      },
    };
    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: failingRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });
    const outageRes = await listNotebooks(
      new Request('http://127.0.0.1:8080/api/v1/notebooks', {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
    );
    expect(outageRes.status).toBe(503);
    const outageText = await outageRes.text();
    expect(outageText).not.toContain('internal-secret-host');
    expect(outageText).not.toContain('ECONNREFUSED');
  });

  it('allocates deterministic duplicate-safe cloud notebook titles across create, delete, sharing, and rename (CLOUD-NAME-01)', async () => {
    const now = new Date('2026-11-22T06:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const config = loadServerConfig(TEST_ENV);

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const alice = await createAuthedSession(identityRepo, 'sub-name-a', 'Alice', 'a@name.test', now);
    const bob = await createAuthedSession(identityRepo, 'sub-name-b', 'Bob', 'b@name.test', now);

    const postCreate = async (cookie: string, title: string, idempotencyKey: string) => {
      const res = await createNotebook(
        new Request('http://127.0.0.1:8080/api/v1/notebooks', {
          method: 'POST',
          headers: { origin: WEB_ORIGIN, cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ title, idempotencyKey }),
        }),
      );
      const body = (await res.json()) as {
        ok: boolean;
        created: boolean;
        notebook: { id: string; title: string; metadataRevision: number; documentHeadRevision: number };
      };
      return { status: res.status, body };
    };

    // 1. First, second, third duplicate
    const c1 = await postCreate(alice.cookie, 'Research Notes', 'dup-key-01');
    const c2 = await postCreate(alice.cookie, 'Research Notes', 'dup-key-02');
    const c3 = await postCreate(alice.cookie, 'Research Notes', 'dup-key-03');
    expect(c1.status).toBe(201);
    expect(c1.body.notebook.title).toBe('Research Notes');
    expect(c2.body.notebook.title).toBe('Research Notes (2)');
    expect(c3.body.notebook.title).toBe('Research Notes (3)');

    // 2. Idempotent retry returns original notebook without allocating "(4)"
    const retry = await postCreate(alice.cookie, 'Research Notes', 'dup-key-02');
    expect(retry.status).toBe(200);
    expect(retry.body.created).toBe(false);
    expect(retry.body.notebook.id).toBe(c2.body.notebook.id);
    expect(retry.body.notebook.title).toBe('Research Notes (2)');

    // 3. Existing suffix collision advances to (4), never "(2) (2)"
    const c4 = await postCreate(alice.cookie, 'Research Notes (2)', 'dup-key-04');
    expect(c4.body.notebook.title).toBe('Research Notes (4)');

    // 4. Soft-deleting (2) lets next duplicate reuse lowest unused suffix (2)
    const del2 = await deleteNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${c2.body.notebook.id}`, {
        method: 'DELETE',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(c2.body.notebook.id),
    );
    expect(del2.status).toBe(200);

    const cReuse = await postCreate(alice.cookie, 'Research Notes', 'dup-key-05');
    expect(cReuse.body.notebook.title).toBe('Research Notes (2)');

    // 5. Different owner & shared notebook do NOT consume Bob's namespace
    notebookRepo.grantMembershipForTesting(c1.body.notebook.id, bob.user.id, 'editor');
    const bobC1 = await postCreate(bob.cookie, 'Research Notes', 'bob-dup-01');
    expect(bobC1.status).toBe(201);
    expect(bobC1.body.notebook.title).toBe('Research Notes');

    // 6. 200-char & Unicode + LaTeX titles stay within 200 chars
    const max200 = 'Σ'.repeat(200);
    const u1 = await postCreate(alice.cookie, max200, 'uni-key-01');
    const u2 = await postCreate(alice.cookie, max200, 'uni-key-02');
    expect(u1.body.notebook.title.length).toBe(200);
    expect(u2.body.notebook.title.length).toBe(200);
    expect(u2.body.notebook.title.endsWith(' (2)')).toBe(true);

    // 7. Rename collision allocates next suffix while strictly preserving expectedMetadataRevision
    const renameCollision = await patchNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${c3.body.notebook.id}`, {
        method: 'PATCH',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Research Notes', expectedMetadataRevision: 1 }),
      }),
      paramsFor(c3.body.notebook.id),
    );
    expect(renameCollision.status).toBe(200);
    const renamedBody = (await renameCollision.json()) as {
      notebook: { title: string; metadataRevision: number; documentHeadRevision: number };
    };
    expect(renamedBody.notebook.title).toBe('Research Notes (3)');
    expect(renamedBody.notebook.metadataRevision).toBe(2);
    expect(renamedBody.notebook.documentHeadRevision).toBe(0);

    // Stale revision is STILL rejected with 409 REVISION_CONFLICT
    const staleRename = await patchNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${c3.body.notebook.id}`, {
        method: 'PATCH',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Research Notes', expectedMetadataRevision: 1 }),
      }),
      paramsFor(c3.body.notebook.id),
    );
    expect(staleRename.status).toBe(409);

    // Renaming a notebook to its own title (case change) does NOT append (2)
    const selfRename = await patchNotebook(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${c1.body.notebook.id}`, {
        method: 'PATCH',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'RESEARCH NOTES', expectedMetadataRevision: 1 }),
      }),
      paramsFor(c1.body.notebook.id),
    );
    expect(selfRename.status).toBe(200);
    expect(((await selfRename.json()) as { notebook: { title: string } }).notebook.title).toBe(
      'RESEARCH NOTES',
    );
  });

  it('rolls back PostgreSQL transaction and releases client if owner membership or audit insertion fails during creation', async () => {
    const executedSql: string[] = [];
    let released = false;
    const mockClient = {
      query: async (sql: string) => {
        executedSql.push(sql.trim().split(/\s+/)[0].toUpperCase());
        if (sql.includes('INSERT INTO cloud_notebooks')) {
          return {
            rows: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                owner_user_id: '22222222-2222-4222-8222-222222222222',
                title: 'Transactional Test',
                schema_version: 2,
                metadata_revision: 1,
                document_head_revision: 0,
                created_at: new Date('2026-11-21T08:00:00.000Z'),
                updated_at: new Date('2026-11-21T08:00:00.000Z'),
                deleted_at: null,
              },
            ],
          };
        }
        if (sql.includes('INSERT INTO notebook_memberships')) {
          throw new Error('simulated membership constraint failure');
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

    const repo = new PostgresCloudNotebookRepository(mockPool);
    await expect(
      repo.createNotebook({
        ownerUserId: '22222222-2222-4222-8222-222222222222',
        title: 'Transactional Test',
        idempotencyKey: 'tx-rollback-01',
      }),
    ).rejects.toThrow('simulated membership constraint failure');

    expect(executedSql).toEqual([
      'BEGIN',
      'SELECT',
      'SELECT',
      'SELECT',
      'INSERT',
      'INSERT',
      'ROLLBACK',
    ]);
    expect(released).toBe(true);
  });
});
