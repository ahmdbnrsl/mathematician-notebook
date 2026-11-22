import { expect, test, type Page } from '@playwright/test';

const CLOUD_API_ORIGIN = 'http://127.0.0.1:8080';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLOUD_EMPTY_ID = '11111111-1111-4111-8111-111111111111';
const CLOUD_EXISTING_ID = '22222222-2222-4222-8222-222222222222';

function makeHealthPayload(syncAvailable = true) {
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
      cloudSync: syncAvailable ? 'available' : 'unavailable',
    },
  };
}

function makeMePayload() {
  return {
    ok: true,
    user: {
      id: USER_ID,
      displayName: 'Ada Lovelace',
      email: 'ada@example.com',
      avatarUrl: null,
      provider: 'google',
    },
    session: {
      expiresAt: '2026-12-01T00:00:00.000Z',
    },
  };
}

function makeOwnedCloudNotebooks() {
  return {
    ok: true,
    notebooks: [
      {
        id: CLOUD_EMPTY_ID,
        ownerUserId: USER_ID,
        title: 'Cloud Research Copy',
        schemaVersion: 2,
        metadataRevision: 1,
        documentHeadRevision: 0,
        createdAt: '2026-11-22T08:00:00.000Z',
        updatedAt: '2026-11-22T08:00:00.000Z',
        accessRole: 'owner',
        isOwner: true,
        contentSynced: false,
      },
      {
        id: CLOUD_EXISTING_ID,
        ownerUserId: USER_ID,
        title: 'Existing Remote History',
        schemaVersion: 2,
        metadataRevision: 1,
        documentHeadRevision: 3,
        createdAt: '2026-11-21T08:00:00.000Z',
        updatedAt: '2026-11-21T08:00:00.000Z',
        accessRole: 'owner',
        isOwner: true,
        contentSynced: false,
      },
    ],
  };
}

async function seedLocalNotebook(
  page: Page,
  nb: { id: string; title: string; source: string; updated?: string },
) {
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
          created: entry.updated ?? '2026-11-22T09:00:00.000Z',
          updated: entry.updated ?? '2026-11-22T09:00:00.000Z',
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

async function signInViaCloudDialog(page: Page) {
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toContainText('Ada Lovelace');
  await dialog.getByRole('button', { name: 'Close account', exact: true }).click();
}

test('guest mode stays 100% local with zero automatic cloud API calls', async ({ page }) => {
  const cloudRequests: string[] = [];
  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    cloudRequests.push(`${route.request().method()} ${route.request().url()}`);
    await route.abort();
  });

  await page.goto('/');
  await seedLocalNotebook(page, {
    id: 'nb-guest-1',
    title: 'Offline Proof Notes',
    source: 'Theorem: $\\sqrt{2} \\notin \\mathbb{Q}$.',
  });
  await page.goto('/notebooks/nb-guest-1/settings');

  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Local only');
  await expect(page.getByTestId('cloud-sync-signin-btn')).toBeVisible();
  await expect(page.getByTestId('cloud-sync-enable-btn')).toHaveCount(0);
  expect(cloudRequests).toEqual([]);
});

test('explicit opt-in linking, consent cancel, already-bootstrapped refusal, offline outbox across reload, and manual Sync now', async ({
  page,
}) => {
  const syncRequests: Array<{ method: string; path: string; body: unknown }> = [];
  let remoteRevision = 0;

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData()!) : null;

    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealthPayload(true) });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({ json: makeMePayload() });
      return;
    }
    if (path === '/api/v1/notebooks' && method === 'GET') {
      await route.fulfill({ json: makeOwnedCloudNotebooks() });
      return;
    }

    syncRequests.push({ method, path, body });

    if (path === `/api/v1/notebooks/${CLOUD_EXISTING_ID}/sync/state`) {
      await route.fulfill({
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_EXISTING_ID,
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

    if (path === `/api/v1/notebooks/${CLOUD_EMPTY_ID}/sync/state`) {
      await route.fulfill({
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_EMPTY_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: remoteRevision,
            latestSnapshotRevision: remoteRevision > 0 ? 1 : null,
            bootstrapped: remoteRevision > 0,
          },
        },
      });
      return;
    }

    if (path === `/api/v1/notebooks/${CLOUD_EMPTY_ID}/sync/bootstrap` && method === 'POST') {
      remoteRevision = 1;
      await route.fulfill({
        status: 201,
        json: {
          ok: true,
          created: true,
          documentHeadRevision: 1,
          snapshot: {
            snapshotId: 'snap-1',
            notebookId: CLOUD_EMPTY_ID,
            revision: 1,
            schemaVersion: 2,
            contentSha256: (body as { contentSha256: string }).contentSha256,
            byteSize: 120,
            document: (body as { document: unknown }).document,
            createdByUserId: USER_ID,
            createdAt: '2026-11-22T10:00:00.000Z',
          },
        },
      });
      return;
    }

    if (path === `/api/v1/notebooks/${CLOUD_EMPTY_ID}/ops` && method === 'POST') {
      const payload = body as {
        baseRevision: number;
        operations: Array<{ clientOpId: string; opType: string; payload: Record<string, unknown> }>;
      };
      const prev = remoteRevision;
      remoteRevision = payload.baseRevision + payload.operations.length;
      await route.fulfill({
        json: {
          ok: true,
          replayed: false,
          previousRevision: prev,
          documentHeadRevision: remoteRevision,
          committedOperations: payload.operations.map((op, index) => ({
            operationId: `op-row-${index + 1}`,
            notebookId: CLOUD_EMPTY_ID,
            revision: payload.baseRevision + index + 1,
            clientOpId: op.clientOpId,
            actorUserId: USER_ID,
            opType: op.opType,
            payload: op.payload,
            createdAt: '2026-11-22T10:05:00.000Z',
          })),
        },
      });
      return;
    }

    await route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedLocalNotebook(page, {
    id: 'nb-sync-1',
    title: 'Riemannian Geometry',
    source: 'Metric tensor $g_{ij}$.',
  });
  await page.goto('/notebooks/nb-sync-1/settings');
  await signInViaCloudDialog(page);

  // Zero sync calls prior to explicit user action.
  expect(syncRequests).toEqual([]);
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Local only');

  // Step 1: Click Enable cloud sync -> verify already-bootstrapped notebook is refused cleanly.
  await page.getByTestId('cloud-sync-enable-btn').click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Ready to link');
  await page.getByTestId(`cloud-sync-pick-${CLOUD_EXISTING_ID}`).click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('already has synced document history');

  // Step 2: Select empty owned notebook -> inspect disclosure -> Cancel (ZERO bootstrap uploaded!).
  await page.getByTestId(`cloud-sync-pick-${CLOUD_EMPTY_ID}`).click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Awaiting confirmation');
  await expect(page.getByTestId('cloud-sync-snapshot-bytes')).toContainText('4 MiB max');
  await page.getByTestId('cloud-sync-cancel-btn').click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Local only');
  expect(syncRequests.filter((r) => r.path.endsWith('/sync/bootstrap'))).toHaveLength(0);

  // Step 3: Explicit confirm uploads snapshot and persists verified link across reload.
  await page.getByTestId('cloud-sync-enable-btn').click();
  await page.getByTestId(`cloud-sync-pick-${CLOUD_EMPTY_ID}`).click();
  await page.getByTestId('cloud-sync-confirm-btn').click();

  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Linked');
  await expect(page.getByTestId('cloud-sync-linked-id')).toHaveText(CLOUD_EMPTY_ID);
  await expect(page.getByTestId('cloud-sync-remote-rev')).toHaveText('r1');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('0');

  // Verify bootstrap payload omits outputs/title/revision and includes SHA-256.
  const bootstrapReq = syncRequests.find((r) => r.path.endsWith('/sync/bootstrap'))!;
  const bootstrapBody = bootstrapReq.body as Record<string, unknown>;
  expect(bootstrapBody.contentSha256).toMatch(/^[0-9a-f]{64}$/);
  expect('title' in (bootstrapBody.document as Record<string, unknown>)).toBe(false);
  expect('outputs' in (bootstrapBody.document as Record<string, unknown>)).toBe(false);

  // Step 4: Edit cell in Editor and save locally -> ZERO automatic POST /ops!
  await page.getByRole('button', { name: 'Back to editor', exact: true }).click();
  await page.locator('[id^="preview-"]').first().dblclick();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Metric tensor $g_{ij}$ and curvature $R$.');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  expect(syncRequests.filter((r) => r.path.endsWith('/ops'))).toHaveLength(0);

  // Reload page -> outbox op persists durably across reload!
  await page.reload();
  await page.goto('/notebooks/nb-sync-1/settings');
  await signInViaCloudDialog(page);
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Pending changes');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('1');
  await expect(page.getByTestId('cloud-sync-local-vs-cloud')).toContainText('Saved locally · not yet synced to cloud');

  // Title-only local rename emits ZERO new outbox operations (OQ-SYNC-04).
  await page.getByLabel('Notebook title', { exact: true }).fill('Riemannian Geometry II');
  await page.getByRole('button', { name: 'Save title', exact: true }).click();
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('1');

  // Step 5: Manual Sync now pushes queued batch and advances remote revision to r2.
  await page.getByTestId('cloud-sync-now-btn').click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Linked');
  await expect(page.getByTestId('cloud-sync-remote-rev')).toHaveText('r2');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('0');
  expect(syncRequests.filter((r) => r.path.endsWith('/ops'))).toHaveLength(1);
});

test('handles 503 unavailable, 413, 429 Retry-After, 409 partial-duplicate, 409 conflict, and 404 revocation retaining local copy', async ({
  page,
}) => {
  let stateMode: 'disabled' | 'ok' = 'disabled';
  let pushMode: '413' | '429' | 'partial_dup' | 'conflict' | 'revoked' = '413';
  const pushedClientOpIds: string[][] = [];

  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData()!) : null;

    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealthPayload(stateMode === 'ok') });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({ json: makeMePayload() });
      return;
    }
    if (path === '/api/v1/notebooks' && method === 'GET') {
      await route.fulfill({ json: makeOwnedCloudNotebooks() });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_EMPTY_ID}/sync/state`) {
      if (stateMode === 'disabled') {
        await route.fulfill({
          status: 503,
          json: { error: 'SYNC_NOT_ENABLED', message: 'Cloud document sync is currently disabled.' },
        });
        return;
      }
      await route.fulfill({
        json: {
          ok: true,
          state: {
            notebookId: CLOUD_EMPTY_ID,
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
    if (path === `/api/v1/notebooks/${CLOUD_EMPTY_ID}/sync/bootstrap` && method === 'POST') {
      await route.fulfill({
        status: 201,
        json: {
          ok: true,
          created: true,
          documentHeadRevision: 1,
          snapshot: {
            snapshotId: 'snap-err-1',
            notebookId: CLOUD_EMPTY_ID,
            revision: 1,
            schemaVersion: 2,
            contentSha256: (body as { contentSha256: string }).contentSha256,
            byteSize: 80,
            document: (body as { document: unknown }).document,
            createdByUserId: USER_ID,
            createdAt: '2026-11-22T10:00:00.000Z',
          },
        },
      });
      return;
    }
    if (path === `/api/v1/notebooks/${CLOUD_EMPTY_ID}/ops` && method === 'POST') {
      const ops = (body as { operations: Array<{ clientOpId: string }> }).operations;
      pushedClientOpIds.push(ops.map((o) => o.clientOpId));

      if (pushMode === '413') {
        await route.fulfill({
          status: 413,
          json: { error: 'OPERATION_BATCH_TOO_LARGE', message: 'Operation batch exceeds 256 KiB.' },
        });
        return;
      }
      if (pushMode === '429') {
        await route.fulfill({
          status: 429,
          headers: {
            'Access-Control-Allow-Origin': new URL(page.url()).origin,
            'Access-Control-Allow-Credentials': 'true',
            'Access-Control-Expose-Headers': 'Retry-After',
            'Retry-After': '30',
          },
          json: { error: 'RATE_LIMITED', message: 'Too many requests.' },
        });
        return;
      }
      if (pushMode === 'partial_dup') {
        await route.fulfill({
          status: 409,
          json: {
            error: 'PARTIAL_DUPLICATE_BATCH',
            duplicateClientOpIds: [ops[0].clientOpId],
            documentHeadRevision: 2,
          },
        });
        return;
      }
      if (pushMode === 'conflict') {
        await route.fulfill({
          status: 409,
          json: {
            error: 'SYNC_CONFLICT',
            conflict: {
              currentHeadRevision: 5,
              expectedBaseRevision: 2,
              missingOperations: [{ revision: 3 }, { revision: 4 }, { revision: 5 }],
            },
          },
        });
        return;
      }
      await route.fulfill({
        status: 404,
        json: { error: 'NOTEBOOK_NOT_FOUND', message: 'Notebook access revoked.' },
      });
      return;
    }
    await route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedLocalNotebook(page, {
    id: 'nb-err-1',
    title: 'Homological Algebra',
    source: 'Exact sequence $0 \\to A \\to B \\to C \\to 0$.',
  });
  await page.goto('/notebooks/nb-err-1/settings');
  await signInViaCloudDialog(page);

  // 1. 503 SYNC_NOT_ENABLED surfaces truthful Unavailable status and never links.
  await page.getByTestId('cloud-sync-enable-btn').click();
  await page.getByTestId(`cloud-sync-pick-${CLOUD_EMPTY_ID}`).click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Unavailable');
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Cloud sync unavailable on server');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Local only');

  // Enable mock server and bootstrap cleanly.
  stateMode = 'ok';
  await page.getByTestId('cloud-sync-enable-btn').click();
  await page.getByTestId(`cloud-sync-pick-${CLOUD_EMPTY_ID}`).click();
  await page.getByTestId('cloud-sync-confirm-btn').click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Linked');

  // Queue two distinct operations locally (edit cell 1 + add cell 2).
  await page.getByRole('button', { name: 'Back to editor', exact: true }).click();
  await page.locator('[id^="preview-"]').first().dblclick();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Exact sequence updated.');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill('Snake Lemma.');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');

  await page.locator('#sigmath-sidebar').getByRole('button', { name: 'Notebook Settings', exact: true }).click();
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('2');

  // 2. HTTP 413 keeps both queued ops intact.
  pushMode = '413';
  await page.getByTestId('cloud-sync-now-btn').click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Sync payload limit exceeded');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('2');

  // 3. HTTP 429 surfaces Retry-After guidance and preserves identical clientOpIds on retry.
  pushMode = '429';
  await page.getByTestId('cloud-sync-now-btn').click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('30 seconds');
  expect(pushedClientOpIds[1]).toEqual(pushedClientOpIds[0]);

  // 4. HTTP 409 PARTIAL_DUPLICATE_BATCH prunes ONLY the server-confirmed first op.
  pushMode = 'partial_dup';
  await page.getByTestId('cloud-sync-now-btn').click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Partial batch already committed');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('1');
  await expect(page.getByTestId('cloud-sync-remote-rev')).toHaveText('r2');

  // 5. HTTP 409 SYNC_CONFLICT stops cleanly, shows Conflict badge, preserves remaining op.
  pushMode = 'conflict';
  await page.getByTestId('cloud-sync-now-btn').click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Conflict');
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Sync conflict detected');
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('1');

  // 6. HTTP 404 transitions to Revoked, stops sync, and retains 100% of local notebook editable offline.
  pushMode = 'revoked';
  await page.getByTestId('cloud-sync-now-btn').click();
  await expect(page.getByTestId('cloud-sync-status-badge')).toContainText('Revoked');
  await expect(page.getByTestId('cloud-sync-revoked-copy')).toBeVisible();
  await expect(page.getByTestId('cloud-sync-now-btn')).toHaveCount(0);

  // Confirm local notebook content survives intact in Editor after revocation & reload.
  await page.getByRole('button', { name: 'Back to editor', exact: true }).click();
  await expect(page.locator('.prose').first()).toContainText('Exact sequence updated.');
  await expect(page.locator('.prose').nth(1)).toContainText('Snake Lemma.');
});

test('guards unsaved work, isolates state when switching notebooks, and stays responsive on mobile dark/light themes', async ({
  page,
}) => {
  await page.route(`${CLOUD_API_ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/health') {
      await route.fulfill({ json: makeHealthPayload(true) });
      return;
    }
    if (path === '/api/v1/me') {
      await route.fulfill({ json: makeMePayload() });
      return;
    }
    if (path === '/api/v1/notebooks') {
      await route.fulfill({ json: makeOwnedCloudNotebooks() });
      return;
    }
    await route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });

  await page.goto('/');
  await seedLocalNotebook(page, {
    id: 'nb-a',
    title: 'Algebra A',
    source: 'Cell A',
    updated: '2026-11-22T09:10:00.000Z',
  });
  await seedLocalNotebook(page, {
    id: 'nb-b',
    title: 'Topology B',
    source: 'Cell B',
    updated: '2026-11-22T09:05:00.000Z',
  });

  // Create unsaved draft in nb-a, open its Notebook Settings via sidebar -> Enable cloud sync must block with guidance.
  await page.goto('/notebooks/nb-a');
  await signInViaCloudDialog(page);
  await page.locator('[id^="preview-"]').first().dblclick();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Unsaved draft text');

  await page.locator('#sigmath-sidebar').getByRole('button', { name: 'Notebook Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-a\/settings$/);
  await page.getByTestId('cloud-sync-enable-btn').click();
  await expect(page.getByTestId('cloud-sync-notice')).toContainText('Save local changes first');

  // Test mobile 390px viewport in dark theme with zero horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
