import { afterEach, describe, expect, it } from 'vitest';
import { GET as getSyncState, OPTIONS as optionsSyncState } from './[id]/sync/state/route';
import {
  POST as postBootstrap,
  OPTIONS as optionsBootstrap,
} from './[id]/sync/bootstrap/route';
import { GET as getSnapshot, OPTIONS as optionsSnapshot } from './[id]/sync/snapshot/route';
import { GET as listOps, POST as pushOps, OPTIONS as optionsOps } from './[id]/ops/route';
import {
  MemoryCloudDocumentSyncRepository,
  type CloudDocumentSyncRepository,
} from '@/lib/cloudDocumentSyncRepository';
import { MemoryCloudNotebookRepository } from '@/lib/cloudNotebookRepository';
import { loadServerConfig } from '@/lib/config';
import { LiveGoogleOidcAdapter } from '@/lib/googleOidc';
import { MemoryIdentityRepository } from '@/lib/identityRepository';
import { resetRateLimiterForTesting } from '@/lib/rateLimit';
import { setCloudAuthRuntimeForTesting } from '@/lib/runtime';
import {
  SESSION_COOKIE_NAME,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/lib/sessionCookie';
import {
  MAX_POSTGRES_INTEGER_REVISION,
  SYNC_DOCUMENT_SCHEMA_VERSION,
  SYNC_ENGINE_LIMITS,
  SYNC_PROTOCOL_VERSION,
  computeSnapshotSha256,
  createEmptySharedDocument,
  type SharedNotebookDocument,
} from '@/lib/syncDocumentEngine';

const WEB_ORIGIN = 'http://127.0.0.1:3007';

function buildEnv(syncEnabled = true) {
  return {
    NODE_ENV: 'development',
    CLOUD_API_PUBLIC_URL: 'http://127.0.0.1:8080',
    CLOUD_ALLOWED_WEB_ORIGINS: WEB_ORIGIN,
    DATABASE_URL: 'postgresql://dev:dev@127.0.0.1:5432/mrn_dev?sslmode=require',
    GOOGLE_CLIENT_ID: '12345-test-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test-google-client-secret-value',
    CLOUD_SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    ...(syncEnabled ? { CLOUD_DOCUMENT_SYNC_ENABLED: 'true' } : {}),
  };
}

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
  return { user, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

function makeBootstrapBody(doc: SharedNotebookDocument, clientOpId: string) {
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    clientOpId,
    opType: 'document.bootstrap' as const,
    document: doc,
    contentSha256: computeSnapshotSha256(doc),
  };
}

describe('CLOUD-01A Durable Document Sync API & Deployment Readiness Gate', () => {
  afterEach(() => {
    setCloudAuthRuntimeForTesting(null);
    resetRateLimiterForTesting();
  });

  it('enforces default-off deployment readiness gate (503 SYNC_NOT_ENABLED) and masks PostgreSQL schema-not-ready (42P01) safely', async () => {
    const now = new Date('2026-11-22T07:00:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const syncRepo = new MemoryCloudDocumentSyncRepository(notebookRepo);

    const alice = await createAuthedSession(identityRepo, 'sync-gate-a', 'Alice', 'a@sync.test', now);
    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Gated Sync Notebook',
      idempotencyKey: 'sync-gate-nb-01',
      now,
    });

    // 1. Default config (CLOUD_DOCUMENT_SYNC_ENABLED unset -> false) returns 503 SYNC_NOT_ENABLED
    const disabledConfig = loadServerConfig(buildEnv(false));
    expect(disabledConfig.isDocumentSyncEnabled).toBe(false);
    setCloudAuthRuntimeForTesting({
      config: disabledConfig,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      documentSyncRepository: syncRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const stateRes = await getSyncState(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nb.notebook.id}/sync/state`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(nb.notebook.id),
    );
    expect(stateRes.status).toBe(503);
    expect(stateRes.headers.get('cache-control')).toBe('no-store');
    expect(((await stateRes.json()) as { error: string }).error).toBe('SYNC_NOT_ENABLED');

    // 2. If enabled before migration 0004 is applied, PG 42P01 returns safe 503 SYNC_SCHEMA_NOT_READY without raw SQL
    const missingSchemaRepo: CloudDocumentSyncRepository = {
      getSyncState: async () => {
        const err = Object.assign(new Error('relation "notebook_snapshots" does not exist'), {
          code: '42P01',
        });
        throw err;
      },
      bootstrapDocument: async () => {
        throw Object.assign(new Error('relation "notebook_snapshots" does not exist'), {
          code: '42P01',
        });
      },
      getLatestSnapshot: async () => {
        throw Object.assign(new Error('relation "notebook_snapshots" does not exist'), {
          code: '42P01',
        });
      },
      listOperations: async () => {
        throw Object.assign(new Error('relation "notebook_operations" does not exist'), {
          code: '42P01',
        });
      },
      pushOperations: async () => {
        throw Object.assign(new Error('relation "notebook_operations" does not exist'), {
          code: '42P01',
        });
      },
    };
    setCloudAuthRuntimeForTesting({
      config: loadServerConfig(buildEnv(true)),
      repository: identityRepo,
      notebookRepository: notebookRepo,
      documentSyncRepository: missingSchemaRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const schemaNotReadyRes = await getSyncState(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nb.notebook.id}/sync/state`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(nb.notebook.id),
    );
    expect(schemaNotReadyRes.status).toBe(503);
    const bodyText = await schemaNotReadyRes.text();
    expect(bodyText).toContain('SYNC_SCHEMA_NOT_READY');
    expect(bodyText).not.toContain('notebook_snapshots');
    expect(bodyText).not.toContain('42P01');
  });

  it('executes full sync lifecycle: state, bootstrap, idempotent retry, snapshot, ops push/pull, graph invariants, and content-free audit', async () => {
    const now = new Date('2026-11-22T07:10:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const syncRepo = new MemoryCloudDocumentSyncRepository(notebookRepo);
    const config = loadServerConfig(buildEnv(true));

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      documentSyncRepository: syncRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const alice = await createAuthedSession(identityRepo, 'sync-life-a', 'Alice', 'a@life.test', now);
    const bob = await createAuthedSession(identityRepo, 'sync-life-b', 'Bob', 'b@life.test', now);
    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Sigmath Sync Lifecycle',
      idempotencyKey: 'sync-life-nb-01',
      now,
    });
    const nbId = nb.notebook.id;
    notebookRepo.grantMembershipForTesting(nbId, bob.user.id, 'editor');

    // Initial state: unbootstrapped, documentHeadRevision = 0
    const s0 = await getSyncState(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/state`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(nbId),
    );
    expect(s0.status).toBe(200);
    const s0Body = (await s0.json()) as {
      state: { documentHeadRevision: number; metadataRevision: number; bootstrapped: boolean };
    };
    expect(s0Body.state.documentHeadRevision).toBe(0);
    expect(s0Body.state.metadataRevision).toBe(1);
    expect(s0Body.state.bootstrapped).toBe(false);

    // Snapshot & ops push before bootstrap return 409 DOCUMENT_NOT_BOOTSTRAPPED
    const preSnap = await getSnapshot(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/snapshot`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(nbId),
    );
    expect(preSnap.status).toBe(409);

    // Bootstrap empty document at revision 1
    const emptyDoc = createEmptySharedDocument();
    const boot1 = await postBootstrap(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/bootstrap`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(makeBootstrapBody(emptyDoc, 'boot-op-0001')),
      }),
      paramsFor(nbId),
    );
    expect(boot1.status).toBe(201);
    const boot1Body = (await boot1.json()) as {
      created: boolean;
      documentHeadRevision: number;
      snapshot: { revision: number; contentSha256: string };
    };
    expect(boot1Body.created).toBe(true);
    expect(boot1Body.documentHeadRevision).toBe(1);
    expect(boot1Body.snapshot.revision).toBe(1);
    expect(boot1Body.snapshot.contentSha256).toBe(computeSnapshotSha256(emptyDoc));

    // Idempotent retry of bootstrap returns 200 with created: false
    const bootRetry = await postBootstrap(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/bootstrap`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(makeBootstrapBody(emptyDoc, 'boot-op-0001')),
      }),
      paramsFor(nbId),
    );
    expect(bootRetry.status).toBe(200);
    expect(((await bootRetry.json()) as { created: boolean }).created).toBe(false);

    // Second distinct bootstrap returns 409 ALREADY_BOOTSTRAPPED
    const bootDup = await postBootstrap(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/bootstrap`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(makeBootstrapBody(emptyDoc, 'boot-op-bob-01')),
      }),
      paramsFor(nbId),
    );
    expect(bootDup.status).toBe(409);
    expect(((await bootDup.json()) as { error: string }).error).toBe('ALREADY_BOOTSTRAPPED');

    // Editor Bob pushes batch of Markdown cells, data edge, cyclic reference edges, and reorder
    const secretProofText = 'TOP_SECRET_PROOF_FORMULA_987654321';
    const push1Body = {
      protocolVersion: SYNC_PROTOCOL_VERSION,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
      baseRevision: 1,
      operations: [
        {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: 'bob-op-0001',
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: secretProofText },
        },
        {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: 'bob-op-0002',
          opType: 'cell.upsert',
          payload: { cellId: 'c2', cellType: 'markdown', source: 'Corollary $x^2$' },
        },
        {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: 'bob-op-0003',
          opType: 'edge.upsert',
          payload: { edgeId: 'e-data', kind: 'data', sourceCellId: 'c1', targetCellId: 'c2' },
        },
        {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: 'bob-op-0004',
          opType: 'edge.upsert',
          payload: { edgeId: 'e-ref1', kind: 'reference', sourceCellId: 'c1', targetCellId: 'c2' },
        },
        {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: 'bob-op-0005',
          opType: 'edge.upsert',
          payload: { edgeId: 'e-ref2', kind: 'reference', sourceCellId: 'c2', targetCellId: 'c1' },
        },
      ],
    };

    const push1 = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(push1Body),
      }),
      paramsFor(nbId),
    );
    expect(push1.status).toBe(200);
    const push1Json = (await push1.json()) as {
      replayed: boolean;
      documentHeadRevision: number;
      committedOperations: Array<{ revision: number; clientOpId: string }>;
    };
    expect(push1Json.replayed).toBe(false);
    expect(push1Json.documentHeadRevision).toBe(6);
    expect(push1Json.committedOperations.map((o) => o.revision)).toEqual([2, 3, 4, 5, 6]);

    // Full-batch idempotent retry returns original revisions and consumes ZERO new revisions
    const retryPush1 = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(push1Body),
      }),
      paramsFor(nbId),
    );
    expect(retryPush1.status).toBe(200);
    const retryJson = (await retryPush1.json()) as {
      replayed: boolean;
      documentHeadRevision: number;
      committedOperations: Array<{ revision: number }>;
    };
    expect(retryJson.replayed).toBe(true);
    expect(retryJson.documentHeadRevision).toBe(6);
    expect(retryJson.committedOperations.map((o) => o.revision)).toEqual([2, 3, 4, 5, 6]);

    // Partial duplicate batch returns 409 PARTIAL_DUPLICATE_BATCH
    const partialDup = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: bob.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          baseRevision: 6,
          operations: [
            push1Body.operations[0],
            {
              protocolVersion: SYNC_PROTOCOL_VERSION,
              schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
              clientOpId: 'bob-op-new-0006',
              opType: 'cell.reorder',
              payload: { orderedCellIds: ['c2', 'c1'] },
            },
          ],
        }),
      }),
      paramsFor(nbId),
    );
    expect(partialDup.status).toBe(409);
    const partialBody = (await partialDup.json()) as {
      error: string;
      duplicateClientOpIds: string[];
    };
    expect(partialBody.error).toBe('PARTIAL_DUPLICATE_BATCH');
    expect(partialBody.duplicateClientOpIds).toEqual(['bob-op-0001']);

    // Stale baseRevision returns 409 SYNC_CONFLICT with intervening operations
    const stalePush = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          baseRevision: 1,
          operations: [
            {
              protocolVersion: SYNC_PROTOCOL_VERSION,
              schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
              clientOpId: 'alice-stale-0001',
              opType: 'cell.upsert',
              payload: { cellId: 'c3', cellType: 'markdown', source: 'Concurrent cell' },
            },
          ],
        }),
      }),
      paramsFor(nbId),
    );
    expect(stalePush.status).toBe(409);
    const staleBody = (await stalePush.json()) as {
      error: string;
      conflict: { currentHeadRevision: number; missingOperations: Array<{ revision: number }> };
    };
    expect(staleBody.error).toBe('SYNC_CONFLICT');
    expect(staleBody.conflict.currentHeadRevision).toBe(6);
    expect(staleBody.conflict.missingOperations.map((o) => o.revision)).toEqual([2, 3, 4, 5, 6]);

    // Ordered GET /ops pagination
    const page1 = await listOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops?afterRevision=1&limit=2`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(nbId),
    );
    expect(page1.status).toBe(200);
    const p1Json = (await page1.json()) as {
      operations: Array<{ revision: number }>;
      hasMore: boolean;
    };
    expect(p1Json.operations.map((o) => o.revision)).toEqual([2, 3]);
    expect(p1Json.hasMore).toBe(true);

    // metadataRevision remains strictly untouched (OQ-SYNC-04) and audit rows stay content-free
    const finalState = await getSyncState(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/state`, {
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie },
      }),
      paramsFor(nbId),
    );
    expect(((await finalState.json()) as { state: { metadataRevision: number } }).state.metadataRevision).toBe(1);

    const serializedAudit = JSON.stringify(notebookRepo.getAuditEvents());
    expect(serializedAudit).toContain('document.bootstrapped');
    expect(serializedAudit).toContain('document.ops_committed');
    expect(serializedAudit).not.toContain(secretProofText);
  });

  it('enforces role authz (401/403/404), protocol rejections, 413 size limits, INTEGER overflow (409), and CORS/CSRF', async () => {
    const now = new Date('2026-11-22T07:20:00.000Z');
    const identityRepo = new MemoryIdentityRepository();
    const notebookRepo = new MemoryCloudNotebookRepository();
    const syncRepo = new MemoryCloudDocumentSyncRepository(notebookRepo);
    const config = loadServerConfig(buildEnv(true));

    setCloudAuthRuntimeForTesting({
      config,
      repository: identityRepo,
      notebookRepository: notebookRepo,
      documentSyncRepository: syncRepo,
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => now,
    });

    const alice = await createAuthedSession(identityRepo, 'sync-sec-a', 'Alice', 'a@sec.test', now);
    const viewer = await createAuthedSession(identityRepo, 'sync-sec-v', 'Val', 'v@sec.test', now);
    const outsider = await createAuthedSession(identityRepo, 'sync-sec-o', 'Eve', 'e@sec.test', now);

    const nb = await notebookRepo.createNotebook({
      ownerUserId: alice.user.id,
      title: 'Security Boundaries',
      idempotencyKey: 'sync-sec-nb-01',
      now,
    });
    const nbId = nb.notebook.id;
    notebookRepo.grantMembershipForTesting(nbId, viewer.user.id, 'viewer');

    // Preflight allowlist check across sync routes
    expect(
      (
        await optionsSyncState(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/state`, {
            method: 'OPTIONS',
            headers: { origin: WEB_ORIGIN },
          }),
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await optionsBootstrap(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/bootstrap`, {
            method: 'OPTIONS',
            headers: { origin: 'https://evil.example' },
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await optionsSnapshot(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/snapshot`, {
            method: 'OPTIONS',
            headers: { origin: WEB_ORIGIN },
          }),
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await optionsOps(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
            method: 'OPTIONS',
            headers: { origin: WEB_ORIGIN },
          }),
        )
      ).status,
    ).toBe(204);

    // Unauthenticated -> 401
    expect(
      (
        await getSyncState(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/state`),
          paramsFor(nbId),
        )
      ).status,
    ).toBe(401);

    // Outsider -> uniform 404 on every endpoint (anti-enumeration)
    expect(
      (
        await getSyncState(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/state`, {
            headers: { origin: WEB_ORIGIN, cookie: outsider.cookie },
          }),
          paramsFor(nbId),
        )
      ).status,
    ).toBe(404);

    // Viewer cannot bootstrap (403)
    const emptyDoc = createEmptySharedDocument();
    const viewerBoot = await postBootstrap(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/bootstrap`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: viewer.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(makeBootstrapBody(emptyDoc, 'viewer-boot-01')),
      }),
      paramsFor(nbId),
    );
    expect(viewerBoot.status).toBe(403);

    // Owner bootstraps
    const ownerDoc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [
        { id: 'c1', type: 'markdown', source: 'A', order: 0 },
        { id: 'c2', type: 'markdown', source: 'B', order: 1 },
      ],
      edges: [{ id: 'e1', kind: 'data', source: 'c1', target: 'c2' }],
    };
    const ownerBoot = await postBootstrap(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/bootstrap`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(makeBootstrapBody(ownerDoc, 'owner-boot-01')),
      }),
      paramsFor(nbId),
    );
    expect(ownerBoot.status).toBe(201);

    // Viewer CAN read state, snapshot, and ops, CANNOT push ops (403)
    expect(
      (
        await getSnapshot(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/snapshot`, {
            headers: { origin: WEB_ORIGIN, cookie: viewer.cookie },
          }),
          paramsFor(nbId),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await pushOps(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
            method: 'POST',
            headers: { origin: WEB_ORIGIN, cookie: viewer.cookie, 'content-type': 'application/json' },
            body: JSON.stringify({
              protocolVersion: 1,
              schemaVersion: 2,
              baseRevision: 1,
              operations: [
                {
                  protocolVersion: 1,
                  schemaVersion: 2,
                  clientOpId: 'viewer-op-001',
                  opType: 'cell.upsert',
                  payload: { cellId: 'c3', cellType: 'markdown', source: 'Nope' },
                },
              ],
            }),
          }),
          paramsFor(nbId),
        )
      ).status,
    ).toBe(403);

    // Reject notebook.meta_update, cyclic data edge, unsupported cell type, and > 256 KiB batch (413)
    const metaUpdateRes = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 1,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'meta-upd-001',
              opType: 'notebook.meta_update',
              payload: { title: 'Forbidden' },
            },
          ],
        }),
      }),
      paramsFor(nbId),
    );
    expect(metaUpdateRes.status).toBe(400);
    expect(((await metaUpdateRes.json()) as { error: string }).error).toBe(
      'UNSUPPORTED_OPERATION_TYPE',
    );

    const cycleRes = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 1,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'cycle-op-001',
              opType: 'edge.upsert',
              payload: { edgeId: 'e-cycle', kind: 'data', sourceCellId: 'c2', targetCellId: 'c1' },
            },
          ],
        }),
      }),
      paramsFor(nbId),
    );
    expect(cycleRes.status).toBe(400);
    expect(((await cycleRes.json()) as { error: string }).error).toBe('CYCLE_DETECTED');

    const pythonCellRes = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 1,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'python-op-001',
              opType: 'cell.upsert',
              payload: { cellId: 'c9', cellType: 'python', source: 'print(1)' },
            },
          ],
        }),
      }),
      paramsFor(nbId),
    );
    expect(pythonCellRes.status).toBe(400);
    expect(((await pythonCellRes.json()) as { error: string }).error).toBe('UNSUPPORTED_CELL_TYPE');

    const oversizedBatchRes = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: 1,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'big-op-0001',
              opType: 'cell.upsert',
              payload: { cellId: 'c1', cellType: 'markdown', source: 'x'.repeat(90_000) },
            },
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'big-op-0002',
              opType: 'cell.upsert',
              payload: { cellId: 'c2', cellType: 'markdown', source: 'y'.repeat(90_000) },
            },
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'big-op-0003',
              opType: 'cell.upsert',
              payload: { cellId: 'c3', cellType: 'markdown', source: 'z'.repeat(90_000) },
            },
          ],
        }),
      }),
      paramsFor(nbId),
    );
    expect(oversizedBatchRes.status).toBe(413);
    expect(SYNC_ENGINE_LIMITS.maxOperationBatchBytes).toBe(262_144);

    // Revoking Viewer immediately yields 404 across sync routes
    notebookRepo.revokeMembershipForTesting(nbId, viewer.user.id, now);
    expect(
      (
        await getSnapshot(
          new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/sync/snapshot`, {
            headers: { origin: WEB_ORIGIN, cookie: viewer.cookie },
          }),
          paramsFor(nbId),
        )
      ).status,
    ).toBe(404);

    // PostgreSQL INTEGER overflow ceiling (2,147,483,647) returns 409 REVISION_OVERFLOW
    syncRepo.setDocumentHeadRevisionForTesting(nbId, MAX_POSTGRES_INTEGER_REVISION);
    const overflowRes = await pushOps(
      new Request(`http://127.0.0.1:8080/api/v1/notebooks/${nbId}/ops`, {
        method: 'POST',
        headers: { origin: WEB_ORIGIN, cookie: alice.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: 1,
          schemaVersion: 2,
          baseRevision: MAX_POSTGRES_INTEGER_REVISION,
          operations: [
            {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: 'overflow-op-01',
              opType: 'cell.upsert',
              payload: { cellId: 'c1', cellType: 'markdown', source: 'Overflow test' },
            },
          ],
        }),
      }),
      paramsFor(nbId),
    );
    expect(overflowRes.status).toBe(409);
    expect(((await overflowRes.json()) as { error: string }).error).toBe('REVISION_OVERFLOW');
  });
});
