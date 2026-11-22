import { expect, test, type Page } from '@playwright/test';
import type { Notebook } from '../src/storage';

const CLOUD_ORIGIN = 'http://127.0.0.1:8080';

function corsHeaders(origin: string) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

async function seedNotebooks(page: Page, specs: ReadonlyArray<{ id: string; title: string; updated: string; source?: string }>) {
  await page.evaluate(async (items) => {
    const path = '/src/storage.ts';
    const { insertCopies } = (await import(path)) as typeof import('../src/storage');
    await insertCopies(
      items.map((item) => ({
        id: item.id,
        schema: 2 as const,
        title: item.title,
        created: item.updated,
        updated: item.updated,
        revision: 0,
        cells: item.source
          ? [{ id: crypto.randomUUID(), type: 'markdown' as const, source: item.source, order: 0 }]
          : [],
        edges: [],
      })),
    );
  }, specs);
}

async function readStoredNotebooks(page: Page): Promise<Notebook[]> {
  return page.evaluate(async () => {
    const path = '/src/storage.ts';
    const { list } = (await import(path)) as typeof import('../src/storage');
    return (await list()).notebooks;
  });
}

test('NEXT-043 navigation: Home, Library, deep links, Back/Forward, unknown ID, and unsaved draft preservation + popstate rollback', async ({
  page,
}) => {
  const cloudRequests: string[] = [];
  await page.route(`${CLOUD_ORIGIN}/**`, (route) => {
    cloudRequests.push(route.request().url());
    return route.abort('connectionrefused');
  });

  await page.goto('/');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Research Home', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Inspector', exact: true })).toHaveCount(0);
  expect(cloudRequests).toEqual([]);

  // Seed two notebooks (test-only fixture) and refresh via reload.
  await seedNotebooks(page, [
    {
      id: 'nb-alpha-01',
      title: 'Spectral Sequences',
      updated: '2026-11-22T06:00:00.000Z',
      source: '# Spectral Sequences\n\n$E_2^{p,q}$',
    },
    {
      id: 'nb-beta-02',
      title: 'Galois Cohomology',
      updated: '2026-11-22T05:00:00.000Z',
      source: '# Galois Cohomology',
    },
  ]);
  await page.reload();

  // Library route lists both notebooks.
  await page.getByRole('button', { name: /Notebook Library/ }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByRole('heading', { name: 'Notebook Library', exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Local notebooks' })).toContainText('Spectral Sequences');
  await expect(page.getByRole('list', { name: 'Local notebooks' })).toContainText('Galois Cohomology');

  // Open Spectral Sequences -> enters /notebooks/nb-alpha-01 with NO full notebook list in workspace sidebar.
  await page.getByRole('list', { name: 'Local notebooks' }).getByRole('button', { name: /Spectral Sequences/ }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-alpha-01$/);
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Spectral Sequences');
  await expect(page.locator('#sigmath-sidebar')).not.toContainText('Galois Cohomology');
  await expect(page.locator('#sigmath-sidebar').getByRole('button', { name: 'Inspector', exact: true })).toBeVisible();

  // Direct reload preserves active deep link.
  await page.reload();
  await expect(page).toHaveURL(/\/notebooks\/nb-alpha-01$/);
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Spectral Sequences');

  // Switch cleanly to Galois Cohomology, then back to Spectral Sequences so Back history points to nb-beta-02.
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Galois Cohomology/ }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-beta-02$/);
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Spectral Sequences/ }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-alpha-01$/);

  // Create an unsaved Markdown draft in Spectral Sequences.
  await page.getByRole('button', { name: 'Edit cell 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Unsaved Theorem Draft');
  await expect(page.getByRole('status')).toContainText('Unsaved changes');

  // Navigating to Home via Back to Home does NOT discard the unsaved notebook and displays a Resume banner!
  await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  const resumeBanner = page.getByRole('region', { name: 'Unsaved notebook in progress' });
  await expect(resumeBanner).toBeVisible();
  await expect(resumeBanner).toContainText('Spectral Sequences');

  // Clicking Resume returns to the exact unsaved draft intact.
  await resumeBanner.getByRole('button', { name: 'Resume notebook', exact: true }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-alpha-01$/);
  await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue(
    '# Unsaved Theorem Draft',
  );

  // Attempting to switch to Galois Cohomology via Picker and cancelling keeps BOTH UI and URL on nb-alpha-01!
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Galois Cohomology/ }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-alpha-01$/);
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Spectral Sequences');
  await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue(
    '# Unsaved Theorem Draft',
  );
  // Close picker cleanly.
  await page.keyboard.press('Escape');

  // Browser Back toward Galois Cohomology (navigate cleanly first via history: beta -> alpha -> unsaved -> goBack).
  // Save first, visit beta, visit alpha, make alpha dirty, then press browser Back and cancel!
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Galois Cohomology/ }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-beta-02$/);
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Spectral Sequences/ }).click();
  await expect(page).toHaveURL(/\/notebooks\/nb-alpha-01$/);

  await page.getByRole('button', { name: 'Edit cell 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Keep On Cancel');
  page.once('dialog', (d) => d.dismiss());
  await page.goBack();
  await expect(page).toHaveURL(/\/notebooks\/nb-alpha-01$/);
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Spectral Sequences');
  await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue(
    '# Keep On Cancel',
  );

  // Unknown notebook ID deep link renders a truthful local not-found state without mutating storage.
  page.once('dialog', (d) => d.accept());
  await page.goto('/notebooks/does-not-exist-404');
  await expect(
    page.getByRole('heading', { name: 'Notebook not found on this device', exact: true }),
  ).toBeVisible();
  expect(await readStoredNotebooks(page)).toHaveLength(2);
  expect(cloudRequests).toEqual([]);
});

test('NEXT-043 notebook picker: keyboard search/arrow/Enter/Escape, 120-notebook fixture, long title, inline rename & multi-tab conflict', async ({
  page,
  context,
}) => {
  await page.goto('/');

  // Seed 120 notebooks + 1 very long title to verify bounded height, scrolling, and search speed.
  const bulk: Array<{ id: string; title: string; updated: string; source: string }> = [];
  for (let i = 1; i <= 119; i++) {
    const iso = new Date(Date.UTC(2026, 10, 1, 0, i, 0)).toISOString();
    bulk.push({
      id: `bulk-${String(i).padStart(3, '0')}`,
      title: `Research Note ${String(i).padStart(3, '0')}`,
      updated: iso,
      source: `# Note ${i}`,
    });
  }
  bulk.push({
    id: 'nb-long-title',
    title: 'An Extraordinarily Long Mathematical Monograph Title About Elliptic Curves and Modular Forms Over Number Fields',
    updated: '2026-11-22T07:00:00.000Z',
    source: '# Elliptic Curves',
  });
  await seedNotebooks(page, bulk);
  await page.goto('/notebooks/nb-long-title');

  // Long title must not cause horizontal overflow in navbar.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const pickerTrigger = page.getByRole('button', { name: /Switch or rename notebook:/ });
  await pickerTrigger.click();
  const pickerDialog = page.getByRole('dialog', { name: 'Switch or rename notebook' });
  await expect(pickerDialog).toBeVisible();

  // Escape closes picker and restores focus to trigger.
  await page.keyboard.press('Escape');
  await expect(pickerDialog).toHaveCount(0);
  await expect(pickerTrigger).toBeFocused();

  // Open via keyboard Enter, search case-insensitively across 120 notebooks, ArrowDown + Enter selects!
  await page.keyboard.press('Enter');
  const search = pickerDialog.getByRole('combobox', { name: 'Search local notebooks', exact: true });
  await expect(search).toBeFocused();
  await search.fill('research note 042');
  await expect(pickerDialog.getByRole('option')).toHaveCount(1);
  await search.press('Enter');
  await expect(page).toHaveURL(/\/notebooks\/bulk-042$/);
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Research Note 042');

  // Inline rename validation (blank title rejected without discarding input) -> valid rename persists!
  await pickerTrigger.click();
  await pickerDialog.getByRole('button', { name: 'Rename current notebook', exact: true }).click();
  const renameInput = pickerDialog.getByLabel('Local notebook title', { exact: true });
  await expect(renameInput).toBeFocused();
  await renameInput.fill('   ');
  await pickerDialog.getByRole('button', { name: 'Save title', exact: true }).click();
  await expect(pickerDialog.getByRole('alert')).toContainText('cannot be empty');

  await renameInput.fill('Riemann Hypothesis Notes');
  await renameInput.press('Enter');
  await expect(pickerDialog).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(
    'Riemann Hypothesis Notes',
  );
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(
    'Riemann Hypothesis Notes',
  );

  // Multi-tab rename conflict surfaces StorageConflictError cleanly without overwriting newer tab.
  const other = await context.newPage();
  await other.goto('/');
  await other.evaluate(async () => {
    const path = '/src/storage.ts';
    const { list, save } = (await import(path)) as typeof import('../src/storage');
    const target = (await list()).notebooks.find((n) => n.id === 'bulk-042')!;
    await save({ ...target, title: 'Updated Elsewhere' });
  });
  await other.close();

  await pickerTrigger.click();
  await pickerDialog.getByRole('button', { name: 'Rename current notebook', exact: true }).click();
  await pickerDialog.getByLabel('Local notebook title', { exact: true }).fill('Stale Picker Title');
  await pickerDialog.getByRole('button', { name: 'Save title', exact: true }).click();
  await expect(pickerDialog.getByRole('alert')).toContainText('Another tab changed this notebook');
  const stored = (await readStoredNotebooks(page)).find((n) => n.id === 'bulk-042')!;
  expect(stored.title).toBe('Updated Elsewhere');
});

test('NEXT-043 Research Home & Library: malformed records, search/empty-search, Global vs Notebook Settings, and sidebar Sign out', async ({
  page,
}) => {
  let signedIn = true;
  let logoutCalls = 0;

  await page.route(`${CLOUD_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const origin = req.headers()['origin'] ?? 'http://127.0.0.1:3007';
    const headers = corsHeaders(origin);
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/api/v1/health') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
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
            cloudSharing: 'configured',
            cloudSync: 'not_implemented',
          },
        }),
      });
    }
    if (url.pathname === '/api/v1/me') {
      if (!signedIn) {
        return route.fulfill({
          status: 401,
          headers,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'UNAUTHENTICATED' }),
        });
      }
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          authenticated: true,
          user: {
            id: 'user-ada',
            displayName: 'Ada Lovelace',
            email: 'ada@example.test',
            avatarUrl: null,
            provider: 'google',
          },
          session: { expiresAt: '2026-12-01T00:00:00.000Z' },
        }),
      });
    }
    if (url.pathname === '/api/v1/auth/logout' && req.method() === 'POST') {
      signedIn = false;
      logoutCalls += 1;
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    }
    return route.fulfill({ status: 404, headers, contentType: 'application/json', body: '{}' });
  });

  await page.goto('/');
  // Seed two valid notebooks plus one malformed record directly into IndexedDB.
  await seedNotebooks(page, [
    { id: 'nb-a', title: 'Algebraic Topology', updated: '2026-11-22T04:00:00.000Z', source: '# A' },
    { id: 'nb-b', title: 'Category Theory', updated: '2026-11-22T03:00:00.000Z', source: '# B' },
  ]);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('research-notebooks', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('notebooks', 'readwrite');
        tx.objectStore('notebooks').put({ id: 'corrupt-record', schema: 99, broken: true });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  });
  await page.reload();

  // Malformed record warning is visible while valid notebooks work normally.
  await expect(page.getByRole('alert')).toContainText('1 unsupported or malformed local record');

  // Home search & empty search recovery.
  const searchBox = page.getByRole('searchbox', { name: 'Search local notebooks', exact: true });
  await searchBox.fill('nonexistent-xyz');
  await expect(page.getByText('No matching notebooks')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Local notebooks' })).toContainText('Algebraic Topology');

  // Settings (/settings): theme choice persists under research-notebook-theme across reload!
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Dark/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('research-notebook-theme'))).toBe('dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  // Open Notebook A -> Notebook Settings -> verify scoped ID & rename without touching Notebook B.
  await page.goto('/notebooks/nb-a/settings');
  await expect(page.getByTestId('notebook-settings-id')).toHaveText('nb-a');
  await expect(page.getByText('Local-only (unlinked)')).toBeVisible();
  await page.getByLabel('Notebook title', { exact: true }).fill('Algebraic Topology Revised');
  await page.getByRole('button', { name: 'Save title', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Notebook title saved locally.');

  const allAfter = await readStoredNotebooks(page);
  expect(allAfter.find((n) => n.id === 'nb-a')?.title).toBe('Algebraic Topology Revised');
  expect(allAfter.find((n) => n.id === 'nb-b')?.title).toBe('Category Theory');

  // Open Cloud account once to establish verified signed-in state -> close -> Sign out directly from Sidebar footer!
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const cloudDialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(cloudDialog).toContainText('Ada Lovelace');
  await cloudDialog.getByRole('button', { name: 'Close account', exact: true }).click();

  const sidebarSignOut = page.locator('#sigmath-sidebar').getByRole('button', { name: 'Sign out', exact: true });
  await expect(sidebarSignOut).toBeVisible();
  await sidebarSignOut.click();
  await expect(sidebarSignOut).toHaveCount(0);
  expect(logoutCalls).toBe(1);
});

test('NEXT-043 mobile drawer focus management, Escape restoration, responsive picker bounds, and WCAG AA contrast at 360px/390px/1440px', async ({
  page,
}) => {
  await page.goto('/');
  await seedNotebooks(page, [
    {
      id: 'mobile-nb',
      title: 'Mobile Topology Research Notes With Very Long Title',
      updated: '2026-11-22T06:00:00.000Z',
      source: '# Mobile',
    },
  ]);

  for (const theme of ['light', 'dark'] as const) {
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/notebooks/mobile-nb');

      // Sidebar drawer is unmounted when closed (hidden controls cannot receive focus).
      await expect(page.locator('#sigmath-sidebar')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      // Open drawer -> focus moves to close button -> Escape closes & restores focus to toggle.
      const toggle = page.getByRole('button', { name: 'Show navigation sidebar', exact: true });
      await toggle.click();
      const drawer = page.getByRole('dialog', { name: 'Application navigation' });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole('button', { name: 'Close navigation menu', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(toggle).toBeFocused();

      // Open Notebook Picker on mobile -> popover stays cleanly inside viewport width.
      await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
      const popover = page.getByRole('dialog', { name: 'Switch or rename notebook' });
      await expect(popover).toBeVisible();
      const box = (await popover.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      await page.keyboard.press('Escape');
      await expect(popover).toHaveCount(0);
    }

    // Verify computed-style WCAG AA text contrast (>= 4.5:1) on desktop Home & Sidebar in both themes.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    const contrast = await page.evaluate(() => {
      function parseRgb(str: string): [number, number, number] {
        const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (!m) return [0, 0, 0];
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      }
      function lum([r, g, b]: [number, number, number]): number {
        const f = (c: number) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      }
      function ratio(fg: string, bg: string): number {
        const l1 = lum(parseRgb(fg));
        const l2 = lum(parseRgb(bg));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      const title = document.querySelector('.sig-page-title')!;
      const mainBg = getComputedStyle(document.querySelector('.sig-main')!).backgroundColor;
      const navItem = document.querySelector('.sig-nav-item[aria-current="page"]')!;
      const sidebarBg = getComputedStyle(document.querySelector('.sig-sidebar')!).backgroundColor;
      const eyebrow = document.querySelector('.sig-eyebrow')!;
      return {
        titleContrast: ratio(getComputedStyle(title).color, mainBg),
        activeNavContrast: ratio(
          getComputedStyle(navItem).color,
          getComputedStyle(navItem).backgroundColor === 'rgba(0, 0, 0, 0)'
            ? sidebarBg
            : getComputedStyle(navItem).backgroundColor,
        ),
        eyebrowContrast: ratio(getComputedStyle(eyebrow).color, mainBg),
      };
    });
    expect(contrast.titleContrast).toBeGreaterThanOrEqual(4.5);
    expect(contrast.activeNavContrast).toBeGreaterThanOrEqual(4.5);
    expect(contrast.eyebrowContrast).toBeGreaterThanOrEqual(4.5);
  }
});

test('NEXT-043A contextual sidebar: all five routes, unknown ID, mutually exclusive groups, Settings label, and unsaved Back to Home', async ({
  page,
}) => {
  const cloudRequests: string[] = [];
  await page.route(`${CLOUD_ORIGIN}/**`, (route) => {
    cloudRequests.push(route.request().url());
    return route.abort('connectionrefused');
  });

  await page.goto('/');
  await seedNotebooks(page, [
    {
      id: 'ctx-nb-1',
      title: 'Homological Algebra',
      updated: '2026-11-22T08:00:00.000Z',
      source: '# Exact Sequences',
    },
    {
      id: 'ctx-nb-2',
      title: 'Representation Theory',
      updated: '2026-11-22T07:00:00.000Z',
      source: '# Characters',
    },
  ]);
  await page.reload();

  const sidebar = page.locator('#sigmath-sidebar');

  async function assertGlobalSidebar(activeName: 'Home' | 'Notebook Library' | 'Settings') {
    await expect(sidebar.locator('.sig-sidebar-nav')).toHaveAttribute('data-sidebar-context', 'global');
    await expect(sidebar.getByRole('button', { name: 'Home', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: /Notebook Library/ })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Cloud Notebooks', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: /^Local agent ·/ })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Backup and import', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: /^Cloud account ·/ })).toBeVisible();

    // Mutually exclusive: zero notebook-context items or legacy "Global Settings" label in DOM/a11y tree.
    await expect(sidebar.getByRole('button', { name: 'Back to Home', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Document Editor', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Inspector', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Notebook Settings', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Global Settings', exact: true })).toHaveCount(0);

    const activeBtn =
      activeName === 'Notebook Library'
        ? sidebar.getByRole('button', { name: /Notebook Library/ })
        : sidebar.getByRole('button', { name: activeName, exact: true });
    await expect(activeBtn).toHaveAttribute('aria-current', 'page');
  }

  async function assertNotebookSidebar(activeName: 'Document Editor' | 'Notebook Settings') {
    await expect(sidebar.locator('.sig-sidebar-nav')).toHaveAttribute('data-sidebar-context', 'notebook');
    await expect(sidebar.getByRole('button', { name: 'Back to Home', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Document Editor', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Inspector', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Notebook Settings', exact: true })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: /^Cloud account ·/ })).toBeVisible();

    // Mutually exclusive: zero global-context items exist in DOM/a11y tree while in notebook context.
    await expect(sidebar.getByRole('button', { name: 'Home', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: /Notebook Library/ })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Cloud Notebooks', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: /^Local agent ·/ })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Backup and import', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole('button', { name: 'Global Settings', exact: true })).toHaveCount(0);

    await expect(sidebar.getByRole('button', { name: activeName, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }

  // 1. `/` (Home) -> Global Context
  await assertGlobalSidebar('Home');

  // 2. `/library` -> Global Context
  await sidebar.getByRole('button', { name: /Notebook Library/ }).click();
  await expect(page).toHaveURL(/\/library$/);
  await assertGlobalSidebar('Notebook Library');

  // 3. `/settings` -> Global Context with "Settings" breadcrumb & heading
  await sidebar.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await assertGlobalSidebar('Settings');
  await expect(page.locator('.sig-context-crumb')).toHaveText('Settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();

  // 4. `/notebooks/:id` -> Notebook Context + Navbar Notebook Picker intact
  await sidebar.getByRole('button', { name: 'Home', exact: true }).click();
  await page
    .getByRole('list', { name: 'Local notebooks' })
    .getByRole('button', { name: /Homological Algebra/ })
    .click();
  await expect(page).toHaveURL(/\/notebooks\/ctx-nb-1$/);
  await assertNotebookSidebar('Document Editor');

  // Navbar picker still switches notebooks & stays in notebook context.
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Representation Theory/ }).click();
  await expect(page).toHaveURL(/\/notebooks\/ctx-nb-2$/);
  await assertNotebookSidebar('Document Editor');

  // 5. `/notebooks/:id/settings` -> Notebook Context with Notebook Settings active
  await sidebar.getByRole('button', { name: 'Notebook Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/notebooks\/ctx-nb-2\/settings$/);
  await assertNotebookSidebar('Notebook Settings');
  await expect(page.getByTestId('notebook-settings-id')).toHaveText('ctx-nb-2');

  // Return to Document Editor, edit without saving, then Back to Home -> preserves draft & restores Global Context!
  await sidebar.getByRole('button', { name: 'Document Editor', exact: true }).click();
  await page.getByRole('button', { name: 'Edit cell 1', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Markdown source 1', exact: true })
    .fill('# Unsaved Character Table');
  await sidebar.getByRole('button', { name: 'Back to Home', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await assertGlobalSidebar('Home');
  await expect(page.getByRole('region', { name: 'Unsaved notebook in progress' })).toContainText(
    'Representation Theory',
  );
  await page.getByRole('button', { name: 'Resume notebook', exact: true }).click();
  await expect(page).toHaveURL(/\/notebooks\/ctx-nb-2$/);
  await assertNotebookSidebar('Document Editor');
  await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue(
    '# Unsaved Character Table',
  );

  // Unknown notebook ID renders Back to Home + Account ONLY (no unrelated notebook actions or blank group headings).
  page.once('dialog', (d) => d.accept());
  await page.goto('/notebooks/unknown-nb-xyz');
  await expect(sidebar.getByRole('button', { name: 'Back to Home', exact: true })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: /^Cloud account ·/ })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Document Editor', exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: 'Inspector', exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: 'Notebook Settings', exact: true })).toHaveCount(0);
  await expect(sidebar.locator('.sig-nav-group-label')).toHaveCount(1);
  expect(cloudRequests).toEqual([]);
});

test('NEXT-043A responsive contextual sidebar at 360px/390px/768px/1024px/1440px in both themes', async ({
  page,
}) => {
  await page.goto('/');
  await seedNotebooks(page, [
    {
      id: 'resp-nb',
      title: 'Responsive Cohomology',
      updated: '2026-11-22T08:00:00.000Z',
      source: '# Cohomology',
    },
  ]);

  for (const theme of ['light', 'dark'] as const) {
    for (const width of [360, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/notebooks/resp-nb');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      if (width <= 960) {
        const toggle = page.getByRole('button', { name: 'Show navigation sidebar', exact: true });
        await toggle.click();
        const drawer = page.getByRole('dialog', { name: 'Application navigation' });
        await expect(drawer.getByRole('button', { name: 'Back to Home', exact: true })).toBeVisible();
        await expect(drawer.getByRole('button', { name: 'Notebook Settings', exact: true })).toBeVisible();
        await expect(drawer.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
        await expect(drawer.getByRole('button', { name: /^Cloud account ·/ })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(drawer).toHaveCount(0);
        await expect(toggle).toBeFocused();
      } else {
        const sidebar = page.locator('#sigmath-sidebar');
        await expect(sidebar.getByRole('button', { name: 'Back to Home', exact: true })).toBeVisible();
        await expect(sidebar.getByRole('button', { name: 'Notebook Settings', exact: true })).toBeVisible();
        await expect(sidebar.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
        await expect(sidebar.getByRole('button', { name: /^Cloud account ·/ })).toBeVisible();
      }
    }
  }
});
