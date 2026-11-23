import { createHash } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';

const CLOUD_API_ORIGIN = 'http://127.0.0.1:8080';
const USER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLOUD_NB_ID = '44444444-4444-4444-8444-444444444444';

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(',')}}`;
}

function makeSnapshot(cloudId: string, document: Record<string, unknown>, revision = 1) {
  const bytes = Buffer.from(canonicalJson(document), 'utf8');
  const sha = createHash('sha256').update(bytes).digest('hex');
  return {
    snapshotId: `snap-${cloudId.slice(0, 4)}-r${revision}`,
    notebookId: cloudId,
    revision,
    schemaVersion: 2,
    contentSha256: sha,
    byteSize: bytes.byteLength,
    document,
    createdByUserId: USER_A_ID,
    createdAt: '2026-11-23T01:00:00.000Z',
  };
}

function corsHeaders(req: Request, page: Page): Record<string, string> {
  const origin = req.headers()['origin'] || new URL(page.url()).origin;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Content-Type': 'application/json',
  };
}

function makeHealth() {
  return {
    ok: true,
    status: 'healthy',
    apiVersion: 'v1',
    protocolVersion: 1,
    capabilities: {
      cloudAccounts: 'configured',
      googleAuth: 'configured',
      neonPostgres: 'configured',
      cloudNotebooks: 'configured',
      cloudSync: 'available',
    },
  };
}

function makeMe(userId: string, displayName: string, email: string) {
  return {
    ok: true,
    user: { id: userId, displayName, email, avatarUrl: null, provider: 'google' },
    session: { expiresAt: '2026-12-01T00:00:00.000Z' },
  };
}

async function seedConflictState(
  page: Page,
  seed: {
    readonly notebooks: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly revision: number;
      readonly cells: ReadonlyArray<{ readonly id: string; readonly source: string }>;
      readonly edges?: ReadonlyArray<{
        readonly id: string;
        readonly kind: 'data' | 'reference';
        readonly source: string;
        readonly target: string;
      }>;
    }>;
    readonly link: {
      readonly localNotebookId: string;
      readonly cloudNotebookId: string;
      readonly linkedAccountUserId: string;
      readonly lastSyncedRemoteRevision: number;
      readonly lastSyncedLocalRevision: number;
      readonly syncState: 'conflict' | 'idle' | 'pending' | 'revoked';
    };
    readonly outbox: ReadonlyArray<{
      readonly clientOpId: string;
      readonly localNotebookId: string;
      readonly localSeq: number;
      readonly opType: string;
      readonly payload: Record<string, unknown>;
    }>;
  },
) {
  await page.evaluate(async (entry) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('research-notebooks', 3);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('notebooks')) {
          d.createObjectStore('notebooks', { keyPath: 'id' });
        }
        if (!d.objectStoreNames.contains('cloud_links')) {
          const links = d.createObjectStore('cloud_links', { keyPath: 'localNotebookId' });
          links.createIndex('by_cloud_notebook_id', 'cloudNotebookId', { unique: true });
        }
        if (!d.objectStoreNames.contains('sync_outbox')) {
          const outbox = d.createObjectStore('sync_outbox', { keyPath: 'clientOpId' });
          outbox.createIndex('by_notebook_seq', ['localNotebookId', 'localSeq'], { unique: true });
        }
        if (!d.objectStoreNames.contains('bootstrap_attempts')) {
          const attempts = d.createObjectStore('bootstrap_attempts', { keyPath: 'localNotebookId' });
          attempts.createIndex('by_cloud_notebook_id', 'cloudNotebookId', { unique: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['notebooks', 'cloud_links', 'sync_outbox'], 'readwrite');
        const nbStore = tx.objectStore('notebooks');
        for (const nb of entry.notebooks) {
          nbStore.put({
            id: nb.id,
            schema: 2,
            title: nb.title,
            created: '2026-11-23T01:00:00.000Z',
            updated: '2026-11-23T02:00:00.000Z',
            revision: nb.revision,
            cells: nb.cells.map((c, order) => ({
              id: c.id,
              type: 'markdown',
              source: c.source,
              order,
            })),
            edges: (nb.edges ?? []).map((e) => ({
              id: e.id,
              kind: e.kind,
              source: e.source,
              target: e.target,
            })),
          });
        }
        tx.objectStore('cloud_links').put({
          ...entry.link,
          syncConsentAt: '2026-11-23T01:05:00.000Z',
        });
        const outboxStore = tx.objectStore('sync_outbox');
        for (const op of entry.outbox) {
          outboxStore.put({
            clientOpId: op.clientOpId,
            localNotebookId: op.localNotebookId,
            cloudNotebookId: entry.link.cloudNotebookId,
            localSeq: op.localSeq,
            baseRemoteRevision: entry.link.lastSyncedRemoteRevision,
            envelope: {
              protocolVersion: 1,
              schemaVersion: 2,
              clientOpId: op.clientOpId,
              opType: op.opType,
              payload: op.payload,
            },
            createdAt: '2026-11-23T01:30:00.000Z',
            attemptCount: 1,
          });
        }
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, seed);
}

async function readLocalSnapshotFromIdb(page: Page, localNotebookId: string) {
  return page.evaluate(
    (id) =>
      new Promise<{
        notebook: { revision: number; cells: Array<{ id: string; source: string }> } | null;
        link: { syncState: string; lastSyncedRemoteRevision: number } | null;
        outboxCount: number;
      }>((resolve, reject) => {
        const req = indexedDB.open('research-notebooks');
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['notebooks', 'cloud_links', 'sync_outbox'], 'readonly');
          const nbReq = tx.objectStore('notebooks').get(id);
          const linkReq = tx.objectStore('cloud_links').get(id);
          const outboxReq = tx.objectStore('sync_outbox').getAll();
          tx.oncomplete = () => {
            db.close();
            const ops = (outboxReq.result as Array<{ localNotebookId: string }>).filter(
              (o) => o.localNotebookId === id,
            );
            resolve({
              notebook: nbReq.result ?? null,
              link: linkReq.result ?? null,
              outboxCount: ops.length,
            });
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
        req.onerror = () => reject(req.error);
      }),
    localNotebookId,
  );
}

async function signInViaCloudDialog(page: Page) {
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toContainText('Ada Lovelace');
  await dialog.getByRole('button', { name: 'Close account', exact: true }).click();
}

test('same-cell concurrent edit: non-mutating conflict review preserves both sources, blocks XSS/execution, survives reload, and keeps unrelated notebooks untouched', async ({
  page,
}) => {
  const syncRequests: Array<{ method: string; path: string }> = [];
  const baseDoc = {
    schemaVersion: 2,
    cells: [{ id: 'c1', type: 'markdown', source: 'Base conjecture', order: 0 }],
    edges: [],
  };
  const localSource = "Local proof <script>window.__xss=1</script> $\\zeta(2)=\\pi^2/6$";
  const remoteSource = 'Remote proof <img src=x onerror="window.__xss=2"> Euler product';

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path.includes('/sync/') || path.endsWith('/ops')) {
      syncRequests.push({ method, path });
    }
    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth(), headers: corsHeaders(req, page) });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({
        json: makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com'),
        headers: corsHeaders(req, page),
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/state`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_NB_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 2,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/snapshot`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: { ok: true, snapshot: makeSnapshot(CLOUD_NB_ID, baseDoc, 1) },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/ops` && method === 'GET') {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          notebookId: CLOUD_NB_ID,
          documentHeadRevision: 2,
          afterRevision: 1,
          operations: [
            {
              notebookId: CLOUD_NB_ID,
              revision: 2,
              clientOpId: 'remote-op-0002',
              actorUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              opType: 'cell.upsert',
              payload: { cellId: 'c1', cellType: 'markdown', source: remoteSource },
              createdAt: '2026-11-23T01:45:00.000Z',
            },
          ],
          hasMore: false,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, headers: corsHeaders(req, page), json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedConflictState(page, {
    notebooks: [
      {
        id: 'nb-conflict-1',
        title: 'Zeta Conflict Study',
        revision: 2,
        cells: [{ id: 'c1', source: localSource }],
      },
      {
        id: 'nb-unrelated-1',
        title: 'Unrelated Topology Notes',
        revision: 1,
        cells: [{ id: 'u1', source: 'Untouched topology theorem' }],
      },
    ],
    link: {
      localNotebookId: 'nb-conflict-1',
      cloudNotebookId: CLOUD_NB_ID,
      linkedAccountUserId: USER_A_ID,
      lastSyncedRemoteRevision: 1,
      lastSyncedLocalRevision: 1,
      syncState: 'conflict',
    },
    outbox: [
      {
        clientOpId: 'local-op-0001',
        localNotebookId: 'nb-conflict-1',
        localSeq: 1,
        opType: 'cell.upsert',
        payload: { cellId: 'c1', cellType: 'markdown', source: localSource },
      },
    ],
  });

  await page.goto('/notebooks/nb-conflict-1/settings');
  await expect(page.getByTestId('cloud-sync-status-badge')).toHaveText('Conflict');
  // Signed-out guard appears with ZERO sync API requests!
  await expect(page.getByTestId('cloud-conflict-signin-guard')).toBeVisible();
  expect(syncRequests).toHaveLength(0);

  await signInViaCloudDialog(page);
  // Still ZERO automatic sync requests after sign-in!
  expect(syncRequests).toHaveLength(0);

  await page.getByTestId('cloud-conflict-review-btn').click();
  await expect(page.getByTestId('cloud-conflict-plan')).toBeVisible();

  await expect(page.getByTestId('conflict-local-rev')).toHaveText('v2');
  await expect(page.getByTestId('conflict-base-rev')).toHaveText('r1');
  await expect(page.getByTestId('conflict-remote-rev')).toHaveText('r2');
  await expect(page.getByTestId('conflict-outbox-count')).toHaveText('1');
  await expect(page.getByTestId('conflict-cat-same_cell_edit')).toHaveText('Same-cell edit');
  await expect(page.getByTestId('conflict-local-preview')).toContainText(localSource);
  await expect(page.getByTestId('conflict-remote-preview')).toContainText(remoteSource);
  await expect(page.getByTestId('conflict-copy-source')).toContainText(localSource);
  await expect(page.getByTestId('conflict-phase2a-disclosure')).toContainText('Phase 2A non-mutating preview');

  // Verify untrusted remote/local HTML never executed!
  const xssFlag = await page.evaluate(() => (window as unknown as { __xss?: number }).__xss ?? null);
  expect(xssFlag).toBeNull();

  // Prepare non-mutating conflict-preserving preview (verifies remote head again, ZERO POST /ops).
  await page.getByTestId('cloud-conflict-prepare-preview-btn').click();
  await expect(page.getByTestId('cloud-conflict-preview-prepared')).toBeVisible();
  expect(syncRequests.some((r) => r.method === 'POST')).toBe(false);

  // Verify IndexedDB was NOT mutated at all (including unrelated notebook).
  const idbAfterPreview = await readLocalSnapshotFromIdb(page, 'nb-conflict-1');
  expect(idbAfterPreview.notebook?.revision).toBe(2);
  expect(idbAfterPreview.notebook?.cells).toEqual([{ id: 'c1', type: 'markdown', source: localSource, order: 0 }]);
  expect(idbAfterPreview.link?.syncState).toBe('conflict');
  expect(idbAfterPreview.outboxCount).toBe(1);

  const unrelatedAfter = await readLocalSnapshotFromIdb(page, 'nb-unrelated-1');
  expect(unrelatedAfter.notebook?.cells[0]?.source).toBe('Untouched topology theorem');

  // Keep local copy unchanged -> closes preview while preserving conflict & outbox.
  await page.getByTestId('cloud-conflict-keep-local-btn').click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Local copy kept unchanged');
  await expect(page.getByTestId('cloud-sync-status-badge')).toHaveText('Conflict');

  // Reload page during conflict -> ZERO automatic sync calls, conflict & outbox survive!
  syncRequests.length = 0;
  await page.reload();
  await expect(page.getByTestId('cloud-sync-status-badge')).toHaveText('Conflict');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('1');
  expect(syncRequests).toHaveLength(0);
});

test('data dependency cycle quarantine & independent safe_merge previews', async ({ page }) => {
  const baseDoc = {
    schemaVersion: 2,
    cells: [
      { id: 'c1', type: 'markdown', source: 'Axiom A', order: 0 },
      { id: 'c2', type: 'markdown', source: 'Theorem B', order: 1 },
    ],
    edges: [],
  };

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth(), headers: corsHeaders(req, page) });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({
        json: makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com'),
        headers: corsHeaders(req, page),
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/state`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_NB_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 3,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/snapshot`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: { ok: true, snapshot: makeSnapshot(CLOUD_NB_ID, baseDoc, 1) },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/ops`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          notebookId: CLOUD_NB_ID,
          documentHeadRevision: 3,
          afterRevision: 1,
          operations: [
            {
              notebookId: CLOUD_NB_ID,
              revision: 2,
              clientOpId: 'rem-edge-data',
              actorUserId: USER_A_ID,
              opType: 'edge.upsert',
              payload: { edgeId: 'e_rem_data', kind: 'data', sourceCellId: 'c1', targetCellId: 'c2' },
              createdAt: '2026-11-23T01:40:00.000Z',
            },
            {
              notebookId: CLOUD_NB_ID,
              revision: 3,
              clientOpId: 'rem-edge-ref',
              actorUserId: USER_A_ID,
              opType: 'edge.upsert',
              payload: { edgeId: 'e_rem_ref', kind: 'reference', sourceCellId: 'c1', targetCellId: 'c2' },
              createdAt: '2026-11-23T01:41:00.000Z',
            },
          ],
          hasMore: false,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, headers: corsHeaders(req, page), json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedConflictState(page, {
    notebooks: [
      {
        id: 'nb-cycle-1',
        title: 'Cycle Quarantine Study',
        revision: 2,
        cells: [
          { id: 'c1', source: 'Axiom A' },
          { id: 'c2', source: 'Theorem B' },
        ],
        edges: [
          { id: 'e_loc_data', kind: 'data', source: 'c2', target: 'c1' },
          { id: 'e_loc_ref', kind: 'reference', source: 'c2', target: 'c1' },
        ],
      },
    ],
    link: {
      localNotebookId: 'nb-cycle-1',
      cloudNotebookId: CLOUD_NB_ID,
      linkedAccountUserId: USER_A_ID,
      lastSyncedRemoteRevision: 1,
      lastSyncedLocalRevision: 1,
      syncState: 'conflict',
    },
    outbox: [
      {
        clientOpId: 'loc-edge-data',
        localNotebookId: 'nb-cycle-1',
        localSeq: 1,
        opType: 'edge.upsert',
        payload: { edgeId: 'e_loc_data', kind: 'data', sourceCellId: 'c2', targetCellId: 'c1' },
      },
      {
        clientOpId: 'loc-edge-ref',
        localNotebookId: 'nb-cycle-1',
        localSeq: 2,
        opType: 'edge.upsert',
        payload: { edgeId: 'e_loc_ref', kind: 'reference', sourceCellId: 'c2', targetCellId: 'c1' },
      },
    ],
  });

  await page.goto('/notebooks/nb-cycle-1/settings');
  await signInViaCloudDialog(page);
  await page.getByTestId('cloud-conflict-review-btn').click();

  await expect(page.getByTestId('conflict-cat-data_dependency_cycle')).toBeVisible();
  await expect(page.getByTestId('conflict-quarantined-edges')).toBeVisible();
  await expect(page.getByTestId('conflict-quarantined-edge-item')).toContainText('e_loc_data');
  await expect(page.getByTestId('conflict-quarantined-edge-item')).toContainText('data_dependency_cycle');
  await expect(page.getByTestId('conflict-proposed-summary')).toContainText('3 edges');
});

test('missing common ancestor returns explicit unresolved state; stale head rejects preview; 404 revokes safely', async ({
  page,
}) => {
  let mode: 'missing_ancestor' | 'same_cell_r2' | 'head_r3' | 'revoked' = 'missing_ancestor';
  const baseDoc = {
    schemaVersion: 2,
    cells: [{ id: 'c1', type: 'markdown', source: 'Base', order: 0 }],
    edges: [],
  };
  const compactedR4 = {
    schemaVersion: 2,
    cells: [{ id: 'c1', type: 'markdown', source: 'Compacted r4 text', order: 0 }],
    edges: [],
  };

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth(), headers: corsHeaders(req, page) });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({
        json: makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com'),
        headers: corsHeaders(req, page),
      });
      return;
    }
    if (mode === 'revoked') {
      await route.fulfill({
        status: 404,
        headers: corsHeaders(req, page),
        json: { error: 'NOT_FOUND', message: 'Membership revoked' },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/state`) {
      const head = mode === 'missing_ancestor' ? 4 : mode === 'head_r3' ? 3 : 2;
      const snapRev = mode === 'missing_ancestor' ? 4 : 1;
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_NB_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: head,
            latestSnapshotRevision: snapRev,
            bootstrapped: true,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/snapshot`) {
      const snap =
        mode === 'missing_ancestor'
          ? makeSnapshot(CLOUD_NB_ID, compactedR4, 4)
          : makeSnapshot(CLOUD_NB_ID, baseDoc, 1);
      await route.fulfill({ headers: corsHeaders(req, page), json: { ok: true, snapshot: snap } });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/ops`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          notebookId: CLOUD_NB_ID,
          documentHeadRevision: 2,
          afterRevision: 1,
          operations: [
            {
              notebookId: CLOUD_NB_ID,
              revision: 2,
              clientOpId: 'rem-r2',
              actorUserId: USER_A_ID,
              opType: 'cell.upsert',
              payload: { cellId: 'c1', cellType: 'markdown', source: 'Remote r2 edit' },
              createdAt: '2026-11-23T01:50:00.000Z',
            },
          ],
          hasMore: false,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, headers: corsHeaders(req, page), json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedConflictState(page, {
    notebooks: [
      {
        id: 'nb-edge-cases',
        title: 'Ancestor & Stale Head Study',
        revision: 2,
        cells: [{ id: 'c1', source: 'Local precious research' }],
      },
    ],
    link: {
      localNotebookId: 'nb-edge-cases',
      cloudNotebookId: CLOUD_NB_ID,
      linkedAccountUserId: USER_A_ID,
      lastSyncedRemoteRevision: 1,
      lastSyncedLocalRevision: 1,
      syncState: 'conflict',
    },
    outbox: [
      {
        clientOpId: 'loc-op-prec',
        localNotebookId: 'nb-edge-cases',
        localSeq: 1,
        opType: 'cell.upsert',
        payload: { cellId: 'c1', cellType: 'markdown', source: 'Local precious research' },
      },
    ],
  });

  await page.goto('/notebooks/nb-edge-cases/settings');
  await signInViaCloudDialog(page);

  // 1. Missing common ancestor -> Unresolved, NO prepare button!
  await page.getByTestId('cloud-conflict-review-btn').click();
  await expect(page.getByTestId('conflict-safety-label')).toContainText('Unresolved');
  await expect(page.getByTestId('conflict-cat-missing_common_ancestor')).toBeVisible();
  await expect(page.getByTestId('conflict-unresolved-box')).toBeVisible();
  await expect(page.getByTestId('cloud-conflict-prepare-preview-btn')).toHaveCount(0);

  // 2. Switch to verifiable r2, review, then advance server head to r3 -> Prepare rejects stale proposal!
  await page.getByTestId('cloud-conflict-cancel-btn').click();
  mode = 'same_cell_r2';
  await page.getByTestId('cloud-conflict-review-btn').click();
  await expect(page.getByTestId('cloud-conflict-prepare-preview-btn')).toBeVisible();

  mode = 'head_r3';
  await page.getByTestId('cloud-conflict-prepare-preview-btn').click();
  await expect(page.getByTestId('cloud-conflict-stale')).toBeVisible();
  await expect(page.getByTestId('cloud-conflict-stale')).toContainText('r2 to r3');

  // 3. Server returns 404 -> Link transitions cleanly to revoked, local notebook stays intact!
  mode = 'revoked';
  await page.getByTestId('cloud-conflict-refresh-btn').click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toHaveText('Revoked');
  await expect(page.getByTestId('cloud-sync-revoked-copy')).toBeVisible();

  const idbRevoked = await readLocalSnapshotFromIdb(page, 'nb-edge-cases');
  expect(idbRevoked.notebook?.cells[0]?.source).toBe('Local precious research');
  expect(idbRevoked.link?.syncState).toBe('revoked');
});

test('two tabs preserve consistent conflict state and mobile 390px layout has zero horizontal overflow', async ({
  context,
  page,
}) => {
  const baseDoc = {
    schemaVersion: 2,
    cells: [{ id: 'c1', type: 'markdown', source: 'Shared lemma', order: 0 }],
    edges: [],
  };

  await context.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth(), headers: corsHeaders(req, page) });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({
        json: makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com'),
        headers: corsHeaders(req, page),
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/state`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_NB_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 2,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/snapshot`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: { ok: true, snapshot: makeSnapshot(CLOUD_NB_ID, baseDoc, 1) },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/ops`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          notebookId: CLOUD_NB_ID,
          documentHeadRevision: 2,
          afterRevision: 1,
          operations: [
            {
              notebookId: CLOUD_NB_ID,
              revision: 2,
              clientOpId: 'rem-tab-r2',
              actorUserId: USER_A_ID,
              opType: 'cell.upsert',
              payload: { cellId: 'c1', cellType: 'markdown', source: 'Remote r2 text' },
              createdAt: '2026-11-23T01:55:00.000Z',
            },
          ],
          hasMore: false,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, headers: corsHeaders(req, page), json: { error: 'NOT_FOUND' } });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await seedConflictState(page, {
    notebooks: [
      {
        id: 'nb-two-tab',
        title: 'Multi-Tab Conflict Check',
        revision: 2,
        cells: [{ id: 'c1', source: 'Local tab text' }],
      },
    ],
    link: {
      localNotebookId: 'nb-two-tab',
      cloudNotebookId: CLOUD_NB_ID,
      linkedAccountUserId: USER_A_ID,
      lastSyncedRemoteRevision: 1,
      lastSyncedLocalRevision: 1,
      syncState: 'conflict',
    },
    outbox: [
      {
        clientOpId: 'loc-tab-op',
        localNotebookId: 'nb-two-tab',
        localSeq: 1,
        opType: 'cell.upsert',
        payload: { cellId: 'c1', cellType: 'markdown', source: 'Local tab text' },
      },
    ],
  });

  await page.goto('/notebooks/nb-two-tab/settings');
  await page.getByTestId('cloud-conflict-signin-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toContainText('Ada Lovelace');
  await dialog.getByRole('button', { name: 'Close account', exact: true }).click();
  await page.getByTestId('cloud-conflict-review-btn').click();
  await expect(page.getByTestId('cloud-conflict-plan')).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(2);

  // Open a second tab in the same browser context -> sees exact same durable conflict & outbox!
  const tab2 = await context.newPage();
  await tab2.goto('/notebooks/nb-two-tab/settings');
  await expect(tab2.getByTestId('cloud-sync-status-badge')).toHaveText('Conflict');
  await expect(tab2.getByTestId('cloud-sync-pending-count')).toHaveText('1');
  await tab2.close();
});

test('independent edits show provably safe preview; corrupted SHA-256 & revision gaps fail safely; recheck preserves conflict status', async ({
  page,
}) => {
  let mode: 'independent_safe' | 'corrupted_sha' | 'revision_gap' = 'independent_safe';
  const baseDoc = {
    schemaVersion: 2,
    cells: [
      { id: 'c1', type: 'markdown', source: 'Theorem 1 base', order: 0 },
      { id: 'c2', type: 'markdown', source: 'Lemma 2 base', order: 1 },
    ],
    edges: [],
  };

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth(), headers: corsHeaders(req, page) });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({
        json: makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com'),
        headers: corsHeaders(req, page),
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/state`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_NB_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: mode === 'revision_gap' ? 3 : 2,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/sync/snapshot`) {
      const snap = makeSnapshot(CLOUD_NB_ID, baseDoc, 1);
      if (mode === 'corrupted_sha') {
        snap.contentSha256 = 'f'.repeat(64);
      }
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: { ok: true, snapshot: snap },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_NB_ID}/ops`) {
      await route.fulfill({
        headers: corsHeaders(req, page),
        json: {
          ok: true,
          notebookId: CLOUD_NB_ID,
          documentHeadRevision: mode === 'revision_gap' ? 3 : 2,
          afterRevision: 1,
          operations: [
            {
              notebookId: CLOUD_NB_ID,
              revision: mode === 'revision_gap' ? 3 : 2,
              clientOpId: 'rem-disjoint-op',
              actorUserId: USER_A_ID,
              opType: 'cell.upsert',
              payload: { cellId: 'c2', cellType: 'markdown', source: 'Lemma 2 remote proof' },
              createdAt: '2026-11-23T01:55:00.000Z',
            },
          ],
          hasMore: false,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, headers: corsHeaders(req, page), json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedConflictState(page, {
    notebooks: [
      {
        id: 'nb-disjoint-1',
        title: 'Disjoint Edits Study',
        revision: 2,
        cells: [
          { id: 'c1', source: 'Theorem 1 local proof' },
          { id: 'c2', source: 'Lemma 2 base' },
        ],
      },
    ],
    link: {
      localNotebookId: 'nb-disjoint-1',
      cloudNotebookId: CLOUD_NB_ID,
      linkedAccountUserId: USER_A_ID,
      lastSyncedRemoteRevision: 1,
      lastSyncedLocalRevision: 1,
      syncState: 'conflict',
    },
    outbox: [
      {
        clientOpId: 'loc-disjoint-op',
        localNotebookId: 'nb-disjoint-1',
        localSeq: 1,
        opType: 'cell.upsert',
        payload: { cellId: 'c1', cellType: 'markdown', source: 'Theorem 1 local proof' },
      },
    ],
  });

  await page.goto('/notebooks/nb-disjoint-1/settings');
  await signInViaCloudDialog(page);

  // 1. Disjoint edits -> Provably safe (disjoint changes)!
  await page.getByTestId('cloud-conflict-review-btn').click();
  await expect(page.getByTestId('conflict-safety-label')).toHaveText('Provably safe (disjoint changes)');

  // Recheck remote state while server is reachable -> MUST NOT clear Conflict badge!
  await page.getByTestId('cloud-conflict-recheck-btn').click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Remote state rechecked');
  await expect(page.getByTestId('cloud-sync-status-badge')).toHaveText('Conflict');

  // 2. Corrupted snapshot SHA-256 -> Remote verification failed, conflict & outbox intact!
  await page.getByTestId('cloud-conflict-cancel-btn').click();
  mode = 'corrupted_sha';
  await page.getByTestId('cloud-conflict-review-btn').click();
  await expect(page.getByTestId('cloud-conflict-error')).toContainText('Remote verification failed');
  await expect(page.getByTestId('cloud-sync-status-badge')).toHaveText('Conflict');

  // 3. Revision gap (r1 -> r3) -> Remote verification failed, conflict & outbox intact!
  mode = 'revision_gap';
  await page.getByTestId('cloud-conflict-retry-btn').click();
  await expect(page.getByTestId('cloud-conflict-error')).toContainText('Missing remote operation');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('1');
});
