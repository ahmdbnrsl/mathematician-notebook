import { expect, test } from '@playwright/test';

const CLOUD_ORIGIN = 'http://127.0.0.1:8080';

test('offline guest mode shows first-use guide, fires zero cloud requests, focuses created notebook title, and survives cloud outage', async ({
  page,
}) => {
  const cloudRequests: string[] = [];
  await page.route(`${CLOUD_ORIGIN}/**`, (route) => {
    cloudRequests.push(route.request().url());
    return route.abort('connectionrefused');
  });

  await page.goto('/');

  // Research Home storage overview clearly distinguishes local offline notebooks from optional cloud account.
  const guide = page.getByRole('region', { name: 'Storage and optional cloud account overview' });
  await expect(guide).toBeVisible();
  await expect(guide).toContainText('work offline');
  await expect(guide).toContainText('optional cloud notebook records');
  expect(cloudRequests).toEqual([]);

  // Creating a local notebook opens the editor, saves locally, and focuses the title input.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toBeFocused();
  await expect(guide).toHaveCount(0);
  expect(cloudRequests).toEqual([]);

  // Opening Cloud account checks status explicitly and reports human-readable outage feedback.
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('cloud-account-alert')).toContainText(
    "Can't connect to your cloud account right now",
  );
  await expect(dialog.getByRole('button', { name: 'Continue with Google', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close account', exact: true }).click();
  await expect(dialog).not.toBeVisible();
});

test('handles OAuth cancellation query redirect gracefully and cleans URL without leaking state', async ({
  page,
}) => {
  await page.route(`${CLOUD_ORIGIN}/**`, (route) => route.abort('connectionrefused'));
  await page.goto('/?cloud_auth_error=cancelled');
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Google sign-in was cancelled');
  expect(page.url()).not.toContain('cloud_auth_error');
});

test('verified cloud account and cloud notebook ownership lifecycle: load, create, conflict-recovered rename, role boundary, soft-delete, and race-safe sign-out', async ({
  page,
}) => {
  let signedIn = false;
  let forceConflictOnce = true;

  const cloudRecords: Array<{
    id: string;
    ownerUserId: string;
    title: string;
    schemaVersion: number;
    metadataRevision: number;
    documentHeadRevision: number;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
    accessRole: 'owner' | 'editor' | 'viewer';
    isOwner: boolean;
    contentSynced: false;
  }> = [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ownerUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      title: 'Shared Seminar Notes (Viewer)',
      schemaVersion: 2,
      metadataRevision: 1,
      documentHeadRevision: 0,
      createdAt: '2026-11-20T12:00:00.000Z',
      updatedAt: '2026-11-20T12:00:00.000Z',
      deletedAt: null,
      accessRole: 'viewer',
      isOwner: false,
      contentSynced: false,
    },
  ];

  const cloudCalls: Array<{ method: string; path: string; body: string | null }> = [];

  await page.route(`${CLOUD_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const origin = req.headers()['origin'] ?? 'http://127.0.0.1:5173';
    cloudCalls.push({ method: req.method(), path: url.pathname, body: req.postData() });

    const corsHeaders = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Content-Type': 'application/json',
    };

    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: corsHeaders });
    }

    if (url.pathname === '/api/v1/health') {
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          ok: true,
          status: 'healthy',
          apiVersion: 'v1',
          protocolVersion: 1,
          capabilities: {
            googleAuth: 'configured',
            neonPostgres: 'configured',
            cloudAccounts: 'configured',
            cloudNotebooks: 'configured',
            cloudSync: 'not_implemented',
          },
        }),
      });
    }

    if (url.pathname === '/api/v1/me') {
      if (!signedIn) {
        return route.fulfill({
          status: 401,
          headers: corsHeaders,
          body: JSON.stringify({ ok: false, error: 'UNAUTHENTICATED' }),
        });
      }
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          ok: true,
          user: {
            id: 'user-verified-001',
            displayName: 'Ada Researcher',
            email: 'ada@example.edu',
            avatarUrl: null,
            provider: 'google',
          },
          session: { expiresAt: '2026-11-27T00:00:00.000Z' },
        }),
      });
    }

    if (url.pathname === '/api/v1/auth/logout' && req.method() === 'POST') {
      signedIn = false;
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({ ok: true, signedOut: true, revoked: true }),
      });
    }

    if (url.pathname === '/api/v1/notebooks' && req.method() === 'GET') {
      if (!signedIn) {
        return route.fulfill({
          status: 401,
          headers: corsHeaders,
          body: JSON.stringify({ ok: false, error: 'UNAUTHENTICATED' }),
        });
      }
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          ok: true,
          notebooks: cloudRecords.filter((n) => n.deletedAt === null),
          nextCursor: null,
          hasMore: false,
        }),
      });
    }

    if (url.pathname === '/api/v1/notebooks' && req.method() === 'POST') {
      const payload = JSON.parse(req.postData() ?? '{}') as {
        title: string;
        idempotencyKey: string;
      };
      const baseTitle = payload.title.trim();
      const existingOwned = new Set(
        cloudRecords
          .filter((n) => n.ownerUserId === 'user-verified-001' && n.deletedAt === null)
          .map((n) => n.title.toLowerCase()),
      );
      let allocatedTitle = baseTitle;
      if (existingOwned.has(allocatedTitle.toLowerCase())) {
        let n = 2;
        while (existingOwned.has(`${baseTitle} (${n})`.toLowerCase())) n += 1;
        allocatedTitle = `${baseTitle} (${n})`;
      }
      const created = {
        id:
          allocatedTitle === baseTitle
            ? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
            : 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        ownerUserId: 'user-verified-001',
        title: allocatedTitle,
        schemaVersion: 2,
        metadataRevision: 1,
        documentHeadRevision: 0,
        createdAt: '2026-11-21T06:00:00.000Z',
        updatedAt: '2026-11-21T06:00:00.000Z',
        deletedAt: null,
        accessRole: 'owner' as const,
        isOwner: true,
        contentSynced: false as const,
      };
      cloudRecords.unshift(created);
      return route.fulfill({
        status: 201,
        headers: corsHeaders,
        body: JSON.stringify({ ok: true, created: true, notebook: created }),
      });
    }

    if (url.pathname.startsWith('/api/v1/notebooks/') && req.method() === 'PATCH') {
      const id = url.pathname.split('/').pop()!;
      const target = cloudRecords.find((n) => n.id === id);
      const payload = JSON.parse(req.postData() ?? '{}') as {
        title: string;
        expectedMetadataRevision: number;
      };
      if (!target) {
        return route.fulfill({
          status: 404,
          headers: corsHeaders,
          body: JSON.stringify({ ok: false, error: 'NOTEBOOK_NOT_FOUND' }),
        });
      }
      if (forceConflictOnce) {
        forceConflictOnce = false;
        target.title = 'Updated Elsewhere';
        target.metadataRevision = 2;
        return route.fulfill({
          status: 409,
          headers: corsHeaders,
          body: JSON.stringify({
            ok: false,
            error: 'REVISION_CONFLICT',
            message: 'This cloud notebook was updated elsewhere.',
            conflict: {
              currentTitle: target.title,
              currentMetadataRevision: target.metadataRevision,
              updatedAt: target.updatedAt,
            },
          }),
        });
      }
      target.title = payload.title.trim();
      target.metadataRevision = payload.expectedMetadataRevision + 1;
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({ ok: true, notebook: target }),
      });
    }

    if (url.pathname.startsWith('/api/v1/notebooks/') && req.method() === 'DELETE') {
      const id = url.pathname.split('/').pop()!;
      const target = cloudRecords.find((n) => n.id === id);
      if (target) target.deletedAt = '2026-11-21T06:10:00.000Z';
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          ok: true,
          deletedId: id,
          deletedAt: '2026-11-21T06:10:00.000Z',
        }),
      });
    }

    return route.abort();
  });

  await page.goto('/');
  // Create a local notebook to verify local content is never uploaded or touched by cloud operations.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Private local proof');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');

  // Open Cloud Account while signed out -> verify guest state & sign in becomes active.
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog.getByTestId('cloud-workspace-mode')).toContainText('Local guest mode');
  await expect(dialog.getByRole('button', { name: 'Continue with Google', exact: true })).toBeEnabled();

  signedIn = true;
  await dialog.getByRole('button', { name: 'Check status', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'Verified cloud profile' })).toContainText(
    'Ada Researcher',
  );
  await expect(dialog.getByTestId('cloud-sync-status')).toContainText(
    "Cloud notebook syncing isn't available yet.",
  );

  // Switch to Cloud notebooks tab via keyboard ArrowRight.
  const accountTab = dialog.getByRole('tab', { name: 'Account', exact: true });
  await accountTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: /Cloud notebooks/ })).toBeFocused();

  // Explicitly load cloud notebooks -> viewer record appears under Shared with me as non-owner.
  await dialog.getByRole('button', { name: 'Load cloud notebooks', exact: true }).click();
  const sharedSection = dialog.getByRole('region', { name: 'Shared with me' });
  await expect(sharedSection).toContainText('Shared Seminar Notes (Viewer)');
  await expect(sharedSection).toContainText('Owner required to rename or delete');

  // Create empty cloud metadata record -> appears under My cloud notebooks.
  await dialog.getByLabel('New cloud notebook record').fill('Homological Algebra');
  await dialog.getByRole('button', { name: 'Create record', exact: true }).click();
  const ownedList = dialog.getByRole('list', { name: 'Owned cloud notebook records' });
  await expect(ownedList).toContainText('Homological Algebra');
  await expect(ownedList).toContainText('Metadata only');

  // Creating a duplicate title shows the server-allocated "(2)" title and polite status notice.
  await dialog.getByLabel('New cloud notebook record').fill('Homological Algebra');
  await dialog.getByRole('button', { name: 'Create record', exact: true }).click();
  await expect(ownedList).toContainText('Homological Algebra (2)');
  const dupNotice = dialog.getByTestId('cloud-nb-notice');
  await expect(dupNotice).toHaveAttribute('role', 'status');
  await expect(dupNotice).toContainText('Created "Homological Algebra (2)"');

  // Remove the duplicate "(2)" record before continuing the rename/delete lifecycle on the first record.
  const dupCard = ownedList.locator('li', { hasText: 'Homological Algebra (2)' });
  await dupCard.getByRole('button', { name: 'Delete', exact: true }).click();
  await dupCard.getByRole('button', { name: 'Delete cloud record', exact: true }).click();
  await expect(ownedList).not.toContainText('Homological Algebra (2)');

  // Rename triggers 409 Conflict once, then recovers cleanly via latest revision retry.
  await ownedList.getByRole('button', { name: 'Rename', exact: true }).click();
  const renameBox = ownedList.getByRole('textbox', { name: /New title for Homological Algebra/ });
  await expect(renameBox).toBeFocused();
  await renameBox.fill('Homological Algebra II');
  await ownedList.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(ownedList.getByRole('alert')).toContainText('Updated Elsewhere');
  await ownedList.getByRole('button', { name: /Apply my title on rev 2/ }).click();
  await expect(ownedList).toContainText('Homological Algebra II');

  // Deliberate soft-delete confirmation focuses safe Cancel button first and preserves local notebook.
  await ownedList.getByRole('button', { name: 'Delete', exact: true }).click();
  const confirmRegion = ownedList.getByRole('region', {
    name: /Confirm deletion of Homological Algebra II/,
  });
  await expect(confirmRegion).toContainText('Local notebooks stored on this device will not be affected');
  await expect(confirmRegion.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await confirmRegion.getByRole('button', { name: 'Delete cloud record', exact: true }).click();
  await expect(dialog.getByTestId('cloud-nb-notice')).toContainText(
    'Removed "Homological Algebra II"',
  );
  await expect(dialog.getByRole('region', { name: 'My cloud notebooks' })).toHaveCount(0);

  // Sign out immediately clears authenticated cloud notebooks & profile from visible UI.
  await dialog.getByRole('tab', { name: 'Account', exact: true }).click();
  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(dialog.getByTestId('cloud-workspace-mode')).toContainText('Local guest mode');
  await dialog.getByRole('tab', { name: /Cloud notebooks/ }).click();
  await expect(dialog).not.toContainText('Shared Seminar Notes (Viewer)');

  // Zero local notebook cell text was ever transmitted to Cloud API.
  for (const call of cloudCalls) {
    expect(call.body ?? '').not.toContain('Private local proof');
  }

  // Local notebook content remains completely intact after cloud delete & sign-out.
  await dialog.getByRole('button', { name: 'Close account', exact: true }).click();
  await expect(page.locator('.prose').first()).toContainText('Private local proof');
});

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [360, 800],
    [390, 844],
    [768, 900],
    [1024, 800],
    [1280, 800],
    [1440, 900],
  ] as const) {
    test(`cloud workspace dialog and empty guide responsive bounds (${theme} ${width}x${height})`, async ({
      page,
    }) => {
      await page.route(`${CLOUD_ORIGIN}/**`, (route) => route.abort('connectionrefused'));
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');

      await expect(
        page.getByRole('region', { name: 'Storage and optional cloud account overview' }),
      ).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      if (width <= 960) {
        await page.getByRole('button', { name: 'Show navigation sidebar', exact: true }).click();
      }
      await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Cloud account' });
      await expect(dialog).toBeVisible();
      const brandMark = dialog.locator('img.ds-brand-mark');
      await expect(brandMark).toBeVisible();
      const brandMarkBox = (await brandMark.boundingBox())!;
      expect(brandMarkBox.width).toBeGreaterThan(20);
      expect(brandMarkBox.height).toBeGreaterThan(18);
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
    });
  }
}

test('BRAND-01: Sigmath Notebook title, favicon, aspect-preserving brand mark, theme key continuity, and zero auto-sync', async ({
  page,
}) => {
  const cloudRequests: string[] = [];
  await page.route(`${CLOUD_ORIGIN}/**`, (route) => {
    cloudRequests.push(route.request().url());
    return route.abort('connectionrefused');
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Sigmath Notebook');
  expect(cloudRequests).toEqual([]);

  // Supplied favicon, touch icons, and brand artwork resolve cleanly via HTTP 200
  for (const assetPath of [
    '/brand/favicon.ico',
    '/brand/sigmath-icon-32.png',
    '/brand/sigmath-icon-48.png',
    '/brand/sigmath-icon-180.png',
    '/brand/sigmath-mark.webp',
  ]) {
    const assetRes = await page.request.get(assetPath);
    expect(assetRes.status(), assetPath).toBe(200);
  }

  // Existing localStorage theme key remains preserved across reloads (backward compatibility)
  await page.evaluate(() => localStorage.setItem('research-notebook-theme', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  // Cloud Account dialog displays the supplied Sigmath brand mark without distortion
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Sigmath Notebook');

  const imgMetrics = await dialog.locator('img.ds-brand-mark').evaluate((img: HTMLImageElement) => {
    const rect = img.getBoundingClientRect();
    return {
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      renderedWidth: rect.width,
      renderedHeight: rect.height,
      src: img.getAttribute('src'),
    };
  });
  expect(imgMetrics.src).toBe('/brand/sigmath-mark.webp');
  expect(imgMetrics.complete).toBe(true);
  expect(imgMetrics.naturalWidth).toBe(1227);
  expect(imgMetrics.naturalHeight).toBe(966);
  const naturalRatio = imgMetrics.naturalWidth / imgMetrics.naturalHeight;
  const renderedRatio = imgMetrics.renderedWidth / imgMetrics.renderedHeight;
  expect(Math.abs(renderedRatio - naturalRatio)).toBeLessThan(0.06);
});
