import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const CLOUD_API_ORIGIN = 'http://127.0.0.1:8080';
const USER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CLOUD_OWNER_ID = '11111111-1111-4111-8111-111111111111';
const CLOUD_VIEWER_ID = '33333333-3333-4333-8333-333333333333';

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
    snapshotId: `snap-${cloudId.slice(0, 4)}`,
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

async function seedLocalNotebook(page: Page, nb: { id: string; title: string; source: string }) {
  await page.evaluate(async (entry) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('research-notebooks');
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
        const tx = db.transaction('notebooks', 'readwrite');
        tx.objectStore('notebooks').put({
          id: entry.id,
          schema: 2,
          title: entry.title,
          created: '2026-11-23T01:00:00.000Z',
          updated: '2026-11-23T01:00:00.000Z',
          revision: 1,
          cells: [{ id: 'c1', type: 'markdown', source: entry.source, order: 0 }],
          edges: [],
        });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, nb);
}

async function readLocalNotebookCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('research-notebooks');
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('notebooks', 'readonly');
          const countReq = tx.objectStore('notebooks').count();
          tx.oncomplete = () => {
            db.close();
            resolve(countReq.result);
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
        req.onerror = () => reject(req.error);
      }),
  );
}

async function signInViaCloudDialog(page: Page, expectedName = 'Ada Lovelace') {
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toContainText(expectedName);
  await dialog.getByRole('button', { name: 'Close account', exact: true }).click();
}

test('Phase A: recovers interrupted bootstrap across reload using exact same clientOpId with zero auto-upload', async ({
  page,
}) => {
  const bootstrapRequests: Array<{ clientOpId: string; contentSha256: string }> = [];
  let serverCommittedSnap: Record<string, unknown> | null = null;
  let loseFirstResponse = true;

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData()!) : null;

    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth() });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({ json: makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com') });
      return;
    }
    if (path === '/api/v1/notebooks' && method === 'GET') {
      await route.fulfill({
        json: {
          ok: true,
          notebooks: [
            {
              id: CLOUD_OWNER_ID,
              ownerUserId: USER_A_ID,
              title: 'Recovery Target Cloud',
              schemaVersion: 2,
              metadataRevision: 1,
              documentHeadRevision: serverCommittedSnap ? 1 : 0,
              createdAt: '2026-11-23T01:00:00.000Z',
              updatedAt: '2026-11-23T01:00:00.000Z',
              accessRole: 'owner',
              isOwner: true,
              contentSynced: false,
            },
          ],
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_OWNER_ID}/sync/state`) {
      await route.fulfill({
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_OWNER_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: serverCommittedSnap ? 1 : 0,
            latestSnapshotRevision: serverCommittedSnap ? 1 : null,
            bootstrapped: serverCommittedSnap !== null,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_OWNER_ID}/sync/bootstrap` && method === 'POST') {
      const env = body as {
        clientOpId: string;
        contentSha256: string;
        document: Record<string, unknown>;
      };
      bootstrapRequests.push({ clientOpId: env.clientOpId, contentSha256: env.contentSha256 });

      if (loseFirstResponse) {
        // Server commits the snapshot durably, then response is lost on the wire!
        serverCommittedSnap = makeSnapshot(CLOUD_OWNER_ID, env.document, 1);
        loseFirstResponse = false;
        await route.abort('failed');
        return;
      }

      // Idempotent server replay for exact same (notebookId, actorUserId, clientOpId).
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          created: false,
          documentHeadRevision: 1,
          snapshot: serverCommittedSnap,
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedLocalNotebook(page, {
    id: 'nb-rec-1',
    title: 'Galois Extensions',
    source: 'Splitting field $K/F$.',
  });
  await page.goto('/notebooks/nb-rec-1/settings');
  await signInViaCloudDialog(page);

  // Start bootstrap -> response lost after server committed!
  await page.getByTestId('cloud-sync-enable-btn').click();
  await page.getByTestId(`cloud-sync-pick-${CLOUD_OWNER_ID}`).click();
  await page.getByTestId('cloud-sync-confirm-btn').click();

  await expect(page.getByTestId('cloud-sync-recovery-panel')).toBeVisible();
  const originalOpId = (await page.getByTestId('cloud-sync-recovery-op-id').textContent())!.trim();
  expect(bootstrapRequests).toHaveLength(1);
  expect(bootstrapRequests[0].clientOpId).toBe(originalOpId);

  // Reload browser -> ZERO automatic retry on reload; durable recovery panel persists exact clientOpId!
  await page.reload();
  await expect(page.getByTestId('cloud-sync-recovery-panel')).toBeVisible();
  await expect(page.getByTestId('cloud-sync-recovery-op-id')).toHaveText(originalOpId);
  expect(bootstrapRequests).toHaveLength(1);

  // Sign in explicitly -> click Retry upload safely -> exact same clientOpId sent & link committed!
  await signInViaCloudDialog(page);
  await page.getByTestId('cloud-sync-retry-bootstrap-btn').click();

  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Linked');
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Interrupted cloud upload recovered');
  await expect(page.getByTestId('cloud-sync-recovery-panel')).toHaveCount(0);
  expect(bootstrapRequests).toHaveLength(2);
  expect(bootstrapRequests[1]).toEqual(bootstrapRequests[0]);

  // Reload confirms verified link persisted and recovery attempt was atomically deleted.
  await page.reload();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Linked');
  await expect(page.getByTestId('cloud-sync-recovery-panel')).toHaveCount(0);
});

test('Phase A: blocks bootstrap retry on different account, local edit, or unrelated ALREADY_BOOTSTRAPPED', async ({
  page,
}) => {
  let activeAccount: 'A' | 'B' = 'A';
  let bootstrapMode: 'abort' | 'already_bootstrapped' = 'abort';

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth() });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({
        json:
          activeAccount === 'A'
            ? makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com')
            : makeMe(USER_B_ID, 'Emmy Noether', 'emmy@example.com'),
      });
      return;
    }
    if (path === '/api/v1/notebooks') {
      await route.fulfill({
        json: {
          ok: true,
          notebooks: [
            {
              id: CLOUD_OWNER_ID,
              ownerUserId: USER_A_ID,
              title: 'Recovery Target Cloud',
              schemaVersion: 2,
              metadataRevision: 1,
              documentHeadRevision: 0,
              createdAt: '2026-11-23T01:00:00.000Z',
              updatedAt: '2026-11-23T01:00:00.000Z',
              accessRole: 'owner',
              isOwner: true,
              contentSynced: false,
            },
          ],
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_OWNER_ID}/sync/state`) {
      await route.fulfill({
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_OWNER_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 0,
            latestSnapshotRevision: null,
            bootstrapped: false,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_OWNER_ID}/sync/bootstrap`) {
      if (bootstrapMode === 'abort') {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: 409,
        json: {
          error: 'ALREADY_BOOTSTRAPPED',
          documentHeadRevision: 2,
          message: 'Already bootstrapped by another operation.',
        },
      });
      return;
    }
    await route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedLocalNotebook(page, {
    id: 'nb-guard-1',
    title: 'Guard Checks',
    source: 'Original text.',
  });
  await page.goto('/notebooks/nb-guard-1/settings');
  await signInViaCloudDialog(page, 'Ada Lovelace');

  // Create durable pending attempt via aborted upload.
  await page.getByTestId('cloud-sync-enable-btn').click();
  await page.getByTestId(`cloud-sync-pick-${CLOUD_OWNER_ID}`).click();
  await page.getByTestId('cloud-sync-confirm-btn').click();
  await expect(page.getByTestId('cloud-sync-recovery-panel')).toBeVisible();

  // 1. Unrelated ALREADY_BOOTSTRAPPED must NEVER create a link or claim success.
  bootstrapMode = 'already_bootstrapped';
  await page.getByTestId('cloud-sync-retry-bootstrap-btn').click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText(
    'Destination already bootstrapped by another operation',
  );
  await expect(page.getByTestId('cloud-sync-linked-id')).toHaveCount(0);

  // 2. Different signed-in account blocks retry.
  activeAccount = 'B';
  await page.reload();
  await signInViaCloudDialog(page, 'Emmy Noether');
  await expect(page.getByTestId('cloud-sync-recovery-block')).toContainText(
    'different Google account',
  );
  await expect(page.getByTestId('cloud-sync-retry-bootstrap-btn')).toBeDisabled();

  // 3. Switch back to Account A, edit local notebook -> retry blocked because content changed!
  activeAccount = 'A';
  await page.reload();
  await signInViaCloudDialog(page, 'Ada Lovelace');
  await page.getByRole('button', { name: 'Back to editor', exact: true }).click();
  await page.locator('[id^="preview-"]').first().dblclick();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Edited locally after interrupt.');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await page.locator('#sigmath-sidebar').getByRole('button', { name: 'Notebook Settings', exact: true }).click();

  await expect(page.getByTestId('cloud-sync-recovery-block')).toContainText(
    'original operation ID cannot be reused',
  );
  await expect(page.getByTestId('cloud-sync-retry-bootstrap-btn')).toBeDisabled();

  // Discard pending attempt preserves modified local notebook cleanly.
  await page.getByTestId('cloud-sync-discard-bootstrap-btn').click();
  await expect(page.getByTestId('cloud-sync-recovery-panel')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to editor', exact: true }).click();
  await expect(page.locator('.prose').first()).toContainText('Edited locally after interrupt.');
});

test('Phase B: safe manual cloud hydration (multi-page replay, cancel, confirm import, Viewer copy, corruption, remote change, 503, 404, responsive)', async ({
  page,
}) => {
  const baseOwnerDoc = {
    schemaVersion: 2,
    cells: [{ id: 'c1', type: 'markdown', source: 'Axiom: $\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$', order: 0 }],
    edges: [],
  };
  const ownerSnap = makeSnapshot(CLOUD_OWNER_ID, baseOwnerDoc, 1);

  const viewerDoc = {
    schemaVersion: 2,
    cells: [{ id: 'v1', type: 'markdown', source: 'Read-only shared notes $\\mathbb{R}^n$.', order: 0 }],
    edges: [],
  };
  const viewerSnap = makeSnapshot(CLOUD_VIEWER_ID, viewerDoc, 1);

  let ownerMode: 'ok' | 'corrupt_sha' | 'remote_changed' | '503' | '404' = 'ok';
  let ownerStateCalls = 0;

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealth() });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({ json: makeMe(USER_A_ID, 'Ada Lovelace', 'ada@example.com') });
      return;
    }
    if (path === '/api/v1/notebooks') {
      await route.fulfill({
        json: {
          ok: true,
          notebooks: [
            {
              id: CLOUD_OWNER_ID,
              ownerUserId: USER_A_ID,
              title: 'Gaussian Integrals (Cloud)',
              schemaVersion: 2,
              metadataRevision: 2,
              documentHeadRevision: 3,
              createdAt: '2026-11-23T01:00:00.000Z',
              updatedAt: '2026-11-23T01:10:00.000Z',
              accessRole: 'owner',
              isOwner: true,
              contentSynced: false,
            },
            {
              id: CLOUD_VIEWER_ID,
              ownerUserId: USER_B_ID,
              title: 'Shared Seminar Notes',
              schemaVersion: 2,
              metadataRevision: 1,
              documentHeadRevision: 1,
              createdAt: '2026-11-23T01:00:00.000Z',
              updatedAt: '2026-11-23T01:00:00.000Z',
              accessRole: 'viewer',
              isOwner: false,
              contentSynced: false,
            },
          ],
        },
      });
      return;
    }

    // Owner cloud notebook sync routes
    if (path === `/api/v1/notebooks/${CLOUD_OWNER_ID}/sync/state`) {
      ownerStateCalls += 1;
      if (ownerMode === '503') {
        await route.fulfill({ status: 503, json: { error: 'SYNC_NOT_ENABLED' } });
        return;
      }
      if (ownerMode === '404') {
        await route.fulfill({ status: 404, json: { error: 'NOTEBOOK_NOT_FOUND' } });
        return;
      }
      const headRev = ownerMode === 'remote_changed' && ownerStateCalls % 2 === 0 ? 4 : 3;
      await route.fulfill({
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_OWNER_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 2,
            documentHeadRevision: headRev,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_OWNER_ID}/sync/snapshot`) {
      await route.fulfill({
        json: {
          ok: true,
          snapshot:
            ownerMode === 'corrupt_sha'
              ? { ...ownerSnap, contentSha256: 'f'.repeat(64) }
              : ownerSnap,
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_OWNER_ID}/ops`) {
      const after = Number(url.searchParams.get('afterRevision'));
      if (after === 1) {
        await route.fulfill({
          json: {
            ok: true,
            notebookId: CLOUD_OWNER_ID,
            documentHeadRevision: 3,
            afterRevision: 1,
            hasMore: true,
            operations: [
              {
                notebookId: CLOUD_OWNER_ID,
                revision: 2,
                actorUserId: USER_A_ID,
                clientOpId: 'op-page-000002',
                opType: 'cell.upsert',
                payload: {
                  cellId: 'c2',
                  cellType: 'markdown',
                  source: 'Corollary: polar coordinates $r\\,dr\\,d\\theta$.',
                  insertAfterCellId: 'c1',
                },
                createdAt: '2026-11-23T01:05:00.000Z',
              },
            ],
          },
        });
        return;
      }
      await route.fulfill({
        json: {
          ok: true,
          notebookId: CLOUD_OWNER_ID,
          documentHeadRevision: 3,
          afterRevision: 2,
          hasMore: false,
          operations: [
            {
              notebookId: CLOUD_OWNER_ID,
              revision: 3,
              actorUserId: USER_A_ID,
              clientOpId: 'op-page-000003',
              opType: 'edge.upsert',
              payload: {
                edgeId: 'e1',
                kind: 'data',
                sourceCellId: 'c1',
                targetCellId: 'c2',
              },
              createdAt: '2026-11-23T01:06:00.000Z',
            },
          ],
        },
      });
      return;
    }

    // Viewer cloud notebook sync routes
    if (path === `/api/v1/notebooks/${CLOUD_VIEWER_ID}/sync/state`) {
      await route.fulfill({
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_VIEWER_ID,
            accessRole: 'viewer',
            isOwner: false,
            metadataRevision: 1,
            documentHeadRevision: 1,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_VIEWER_ID}/sync/snapshot`) {
      await route.fulfill({ json: { ok: true, snapshot: viewerSnap } });
      return;
    }

    await route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedLocalNotebook(page, {
    id: 'nb-existing-local',
    title: 'Existing Local Work',
    source: 'Stay untouched.',
  });
  await page.reload();

  // Open Cloud Notebooks via Global Sidebar
  await page.locator('#sigmath-sidebar').getByRole('button', { name: 'Cloud Notebooks', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await dialog.getByRole('button', { name: 'Load cloud notebooks', exact: true }).click();

  // 1. Corrupted SHA-256 rejected without creating any local notebook.
  ownerMode = 'corrupt_sha';
  await dialog.getByTestId(`cloud-download-${CLOUD_OWNER_ID}`).click();
  await expect(dialog.getByTestId('cloud-hydration-error')).toContainText('SHA-256 integrity verification');
  expect(await readLocalNotebookCount(page)).toBe(1);

  // 2. Concurrent remote head change surfaces Remote changed state cleanly.
  ownerMode = 'remote_changed';
  ownerStateCalls = 0;
  await dialog.getByTestId('cloud-hydration-retry-btn').click();
  await expect(dialog.getByTestId('cloud-hydration-status')).toContainText('Remote changed');
  expect(await readLocalNotebookCount(page)).toBe(1);

  // 3. 503 Unavailable surfaces Unavailable cleanly without touching local records.
  ownerMode = '503';
  await dialog.getByTestId('cloud-hydration-retry-btn').click();
  await expect(dialog.getByTestId('cloud-hydration-status')).toContainText('Unavailable');
  expect(await readLocalNotebookCount(page)).toBe(1);

  // 4. Valid multi-page download -> inspect Ready to import -> Cancel (zero writes!).
  ownerMode = 'ok';
  await dialog.getByTestId('cloud-hydration-retry-btn').click();
  await expect(dialog.getByTestId('cloud-hydration-status')).toContainText('Ready to import');
  await expect(dialog.getByTestId('cloud-hydration-rev')).toHaveText('r3');
  await expect(dialog.getByTestId('cloud-hydration-preview')).toContainText('2 cells, 1 edge');
  await dialog.getByTestId('cloud-hydration-cancel-btn').click();
  expect(await readLocalNotebookCount(page)).toBe(1);

  // 5. Confirm local import -> Imported locally -> Open local notebook & verify KaTeX!
  await dialog.getByTestId(`cloud-download-${CLOUD_OWNER_ID}`).click();
  await expect(dialog.getByTestId('cloud-hydration-status')).toContainText('Ready to import');
  await dialog.getByTestId('cloud-hydration-confirm-btn').click();
  await expect(dialog.getByTestId('cloud-hydration-status')).toContainText('Imported locally');
  expect(await readLocalNotebookCount(page)).toBe(2);

  await dialog.getByTestId('cloud-hydration-open-btn').click();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(
    'Gaussian Integrals (Cloud)',
  );
  await expect(page.locator('.katex').first()).toBeVisible();
  await expect(page.locator('.prose').nth(1)).toContainText('polar coordinates');

  // 6. Viewer shared notebook downloads cleanly as read-only unlinked copy + 404 Access revoked.
  await page.locator('#sigmath-sidebar').getByRole('button', { name: 'Back to Home', exact: true }).click();
  await page.locator('#sigmath-sidebar').getByRole('button', { name: 'Cloud Notebooks', exact: true }).click();
  await dialog.getByTestId(`cloud-download-${CLOUD_VIEWER_ID}`).click();
  await expect(dialog.getByTestId('cloud-hydration-preview')).toContainText('Viewer access is read-only');
  await dialog.getByTestId('cloud-hydration-confirm-btn').click();
  await expect(dialog.getByTestId('cloud-hydration-status')).toContainText('Imported locally');
  expect(await readLocalNotebookCount(page)).toBe(3);

  await dialog.getByTestId('cloud-hydration-back-btn').click();
  ownerMode = '404';
  await dialog.getByTestId(`cloud-download-${CLOUD_OWNER_ID}`).click();
  await expect(dialog.getByTestId('cloud-hydration-status')).toContainText('Access revoked');
  expect(await readLocalNotebookCount(page)).toBe(3);

  // Mobile 390px dark theme layout check (zero horizontal overflow).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
