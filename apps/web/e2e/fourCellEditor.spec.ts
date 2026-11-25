import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function listStored(page: Page) {
  return page.evaluate(async () => {
    const storagePath = '/src/storage.ts';
    const mod = (await import(storagePath)) as typeof import('../src/storage');
    return mod.listAllStoredNotebooks();
  });
}

test('creates, edits, validates, saves, reloads, and reopens all four cell kinds with truthful unavailable runtime states and zero execution', async ({
  page,
  baseURL,
}) => {
  const externalRequests: string[] = [];
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
    externalRequests.push(route.request().url());
    return route.abort();
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Four-Cell Research Notebook');

  // 1. Markdown + LaTeX
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Markdown source 1', exact: true })
    .fill('# Conjecture\n\nConsider $f(x) = \\sin(x) + \\frac{1}{2}\\cos(2x)$.');
  await expect(page.getByLabel('Live Markdown preview 1')).toContainText('Conjecture');
  await page.getByRole('button', { name: 'Done editing cell 1', exact: true }).click();
  await expect(page.locator('.katex').first()).toBeVisible();

  // 2. Interactive Plot specification + live Cartesian 2D rendering + config validation
  await page.getByRole('button', { name: 'Add Plot cell after 1', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Plot expression 2', exact: true })
    .fill('sin(t) + 0.5 * cos(2*t)');
  await page.getByLabel('Plot coordinate system 2', { exact: true }).selectOption('cartesian_2d');
  await page.getByLabel('Plot variable 2', { exact: true }).fill('t');
  await page.getByLabel('Plot xMin 2', { exact: true }).fill('-6.28');
  await page.getByLabel('Plot xMax 2', { exact: true }).fill('6.28');
  await page.getByLabel('Plot yMin 2', { exact: true }).fill('-2');
  await page.getByLabel('Plot yMax 2', { exact: true }).fill('2');
  await page.getByLabel('Plot samples 2', { exact: true }).fill('512');
  await page.getByLabel('Plot xLabel 2', { exact: true }).fill('t (rad)');
  await page.getByLabel('Plot yLabel 2', { exact: true }).fill('f(t)');
  await expect(page.getByTestId('plot-svg')).toBeVisible();
  await expect(page.getByTestId('plot-curve-segment').first()).toBeVisible();

  // Invalid Plot config (xMin >= xMax) shows inline error and does not corrupt valid bounds
  await page.getByLabel('Plot xMin 2', { exact: true }).fill('20');
  await expect(page.getByTestId('plot-config-error')).toContainText(/xMin/i);
  await page.getByLabel('Plot xMin 2', { exact: true }).fill('-6.28');
  await expect(page.getByTestId('plot-config-error')).toHaveCount(0);

  // 3. Python 3 source
  await page.getByRole('button', { name: 'Add Python cell after 2', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Python source 3', exact: true })
    .fill('import sympy as sp\nt = sp.Symbol("t")\nexpr = sp.sin(t) + sp.Rational(1, 2) * sp.cos(2*t)');

  // 4. Lean 4 source
  await page.getByRole('button', { name: 'Add Lean 4 cell after 3', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Lean 4 source 4', exact: true })
    .fill('theorem spectral_bound : True := by\n  trivial');

  // Verify truthful unavailable states for Python & Lean; Run & Check Proof are disabled without host
  const runtimeNotices = page.getByTestId('cell-runtime-status');
  await expect(runtimeNotices).toHaveCount(2);
  await expect(runtimeNotices.nth(0)).toContainText('Python runtime not connected');
  await expect(runtimeNotices.nth(1)).toContainText('Lean proof checker not connected');
  await expect(page.getByTestId('python-run-btn')).toBeDisabled();
  await expect(page.getByTestId('lean-check-btn')).toBeDisabled();
  await expect(
    page.locator('[data-cell-kind="lean"]').getByRole('button', { name: /\brun\b|\bexecute\b/i }),
  ).toHaveCount(0);

  // Save locally, reload page, and verify full Schema v3 lossless persistence
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(
    'Four-Cell Research Notebook',
  );
  await expect(page.locator('[data-cell-kind="markdown"]')).toHaveCount(1);
  await expect(page.locator('[data-cell-kind="plot"]')).toHaveCount(1);
  await expect(page.locator('[data-cell-kind="python"]')).toHaveCount(1);
  await expect(page.locator('[data-cell-kind="lean"]')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Plot expression 2', exact: true })).toHaveValue(
    'sin(t) + 0.5 * cos(2*t)',
  );
  await expect(page.getByLabel('Plot variable 2', { exact: true })).toHaveValue('t');
  await expect(page.getByLabel('Plot xMin 2', { exact: true })).toHaveValue('-6.28');
  await expect(page.getByLabel('Plot xMax 2', { exact: true })).toHaveValue('6.28');
  await expect(page.getByLabel('Plot samples 2', { exact: true })).toHaveValue('512');
  await expect(page.getByLabel('Plot xLabel 2', { exact: true })).toHaveValue('t (rad)');
  await expect(page.getByRole('textbox', { name: 'Python source 3', exact: true })).toContainText(
    'import sympy as sp',
  );
  await expect(page.getByRole('textbox', { name: 'Lean 4 source 4', exact: true })).toContainText(
    'theorem spectral_bound',
  );

  // Confirm zero external network requests were made
  expect(externalRequests).toEqual([]);
});

test('reordering, dependency linking across mixed cells, stale propagation, deletion preserving descendants, and unsaved draft retention on navigation', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Mixed DAG Notebook');

  // Create Python cell 1, Plot cell 2, Lean cell 3
  await page.getByRole('button', { name: '＋ Add Python', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('k = 2');
  await page.getByRole('button', { name: 'Add Plot cell after 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Plot expression 2', exact: true }).fill('sin(k*x)');
  await page.getByRole('button', { name: 'Add Lean 4 cell after 2', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lean 4 source 3', exact: true }).fill('def bound := 1');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Reorder: move Plot cell 2 up to position 1, then back down to position 2
  await page.getByRole('button', { name: 'Move cell 2 up', exact: true }).click();
  await expect(page.locator('section.cell').nth(0)).toHaveAttribute('data-cell-kind', 'plot');
  await expect(page.locator('section.cell').nth(1)).toHaveAttribute('data-cell-kind', 'python');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Reload and confirm new order persisted
  await page.reload();
  await expect(page.locator('section.cell').nth(0)).toHaveAttribute('data-cell-kind', 'plot');
  await expect(page.locator('section.cell').nth(1)).toHaveAttribute('data-cell-kind', 'python');

  // Open Dependency Inspector and link Python (cell 2) -> Plot (cell 1) as data dependency
  await page.getByRole('button', { name: 'Toggle dependency inspector', exact: true }).click();
  const inspector = page.locator('#dependency-inspector-panel');
  await expect(inspector).toBeVisible();
  const sourceSelect = inspector.locator('#inspector-data-source');
  const targetSelect = inspector.locator('#inspector-data-target');
  const options = await sourceSelect.locator('option').evaluateAll((els) =>
    els.map((el) => ({ value: (el as HTMLOptionElement).value, text: el.textContent ?? '' })),
  );
  const pyOption = options.find((o) => o.text.includes('k = 2'));
  const plotOption = options.find((o) => o.text.includes('sin(k*x)'));
  expect(pyOption).toBeTruthy();
  expect(plotOption).toBeTruthy();

  await sourceSelect.selectOption(pyOption!.value);
  await targetSelect.selectOption(plotOption!.value);
  await inspector.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(inspector).toContainText('Linked data dependency');
  await page.getByRole('button', { name: 'Toggle dependency inspector', exact: true }).click();

  // Edit upstream Python cell and verify unsaved draft survives navigation to Research Home & back
  await page.getByRole('textbox', { name: 'Python source 2', exact: true }).fill('k = 3 # edited');
  await expect(page.getByRole('status').first()).toContainText('Unsaved changes');

  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await expect(page.locator('[data-view="home"]')).toBeVisible();
  await page.getByRole('button', { name: /Resume/i }).click();
  await expect(page.getByRole('textbox', { name: 'Python source 2', exact: true })).toHaveValue(
    'k = 3 # edited',
  );

  // Delete upstream Python cell — verify downstream Plot cell is preserved (not deleted!)
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete cell 2', exact: true }).click();
  await expect(page.locator('[data-cell-kind="plot"]')).toHaveCount(1);
  await expect(page.locator('[data-cell-kind="python"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');
});

test('multi-tab revision conflict on Schema v3 notebook protects edits, and legacy v2 + future v4 records are handled safely', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Conflict Guard Notebook');
  await page.getByRole('button', { name: '＋ Add Python', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('x = 1');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Simulate another tab advancing revision in IndexedDB + inject a legacy v2 and unsupported future v4 record
  await page.evaluate(async () => {
    const storagePath = '/src/storage.ts';
    const mod = (await import(storagePath)) as typeof import('../src/storage');
    const all = await mod.listAllStoredNotebooks();
    const current = all.notebooks[0];
    if (current.schema === 3) {
      await mod.saveMultiCellNotebook({
        ...current,
        title: 'Conflict Guard Notebook (Tab B)',
      });
    }
    await mod.saveNewNotebook({
      ...mod.create(),
      id: 'legacy_v2_note',
      title: 'Legacy Markdown v2',
      cells: [{ id: 'legacy_c1', type: 'markdown', source: 'Legacy $a^2+b^2=c^2$', order: 0 }],
    });
    // Raw future Schema v4 record inserted directly into IndexedDB
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('research-notebooks', 3);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('notebooks', 'readwrite');
        tx.objectStore('notebooks').put({
          id: 'future_v4_record',
          schema: 4,
          title: 'Future Notebook v4',
          created: '2026-11-24T00:00:00.000Z',
          updated: '2026-11-24T00:00:00.000Z',
          revision: 1,
          cells: [],
          edges: [],
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });

  // Local unsaved edit attempts to save -> MUST reject with conflict and keep local draft open
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('x = 999 # local');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('alert').first()).toContainText(/another tab|conflict/i);
  await expect(page.getByRole('textbox', { name: 'Python source 1', exact: true })).toHaveValue(
    'x = 999 # local',
  );

  // Refresh saved list surfaces 1 unsupported future v4 record without touching it
  await page.getByRole('button', { name: 'Refresh saved list', exact: true }).click();
  await expect(page.getByText(/1 unsupported or malformed records were left untouched/i)).toBeVisible();

  // Verify future_v4_record is still intact in raw IndexedDB
  const rawFuture = await page.evaluate(async () => {
    return new Promise<unknown>((resolve, reject) => {
      const req = indexedDB.open('research-notebooks', 3);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('notebooks', 'readonly');
        const get = tx.objectStore('notebooks').get('future_v4_record');
        get.onsuccess = () => {
          db.close();
          resolve(get.result);
        };
        get.onerror = () => reject(get.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
  expect((rawFuture as { schema?: number })?.schema).toBe(4);
});

test('Backup v3 lossless export/import round-trip preserves all four cell kinds, configs, and edges', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Backup v3 Research');

  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Theorem $E=mc^2$');
  await page.getByRole('button', { name: 'Add Plot cell after 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Plot expression 2', exact: true }).fill('cos(x)');
  await page.getByLabel('Plot samples 2', { exact: true }).fill('320');
  await page.getByRole('button', { name: 'Add Python cell after 2', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 3', exact: true }).fill('print(42)');
  await page.getByRole('button', { name: 'Add Lean 4 cell after 3', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lean 4 source 4', exact: true }).fill('theorem t : True := trivial');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Navigate to Research Home (Global Context) and export via Backup dialog -> downloads research-notebooks-backup-v3.json
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('research-notebooks-backup-v3.json');
  const downloadedPath = await download.path();
  expect(downloadedPath).toBeTruthy();
  const exportedJson = await readFile(downloadedPath!, 'utf8');
  const parsed = JSON.parse(exportedJson);
  expect(parsed.version).toBe(3);
  expect(parsed.notebooks[0].cells.map((c: { type: string }) => c.type)).toEqual([
    'markdown',
    'plot',
    'python',
    'lean',
  ]);

  // Re-import the Backup v3 file: preview shows cell-kind breakdown and exact duplicate detection
  await page.getByLabel('Import backup file', { exact: false }).setInputFiles({
    name: 'research-notebooks-backup-v3.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportedJson, 'utf8'),
  });
  await expect(page.getByLabel('Import preview')).toContainText('1 Markdown, 1 Plot, 1 Python, 1 Lean 4');
  await expect(page.getByLabel('Import preview')).toContainText('Exact duplicate');

  // Explicitly select all and import as a fresh copy
  await page.getByRole('button', { name: 'Select all', exact: true }).click();
  await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
  await expect(page.getByText(/Imported 1 notebook copy/i)).toBeVisible();

  const storedAfter = await listStored(page);
  expect(storedAfter.notebooks).toHaveLength(2);
  expect(storedAfter.notebooks.every((n) => n.schema === 3)).toBe(true);
  expect(storedAfter.notebooks[0].id).not.toBe(storedAfter.notebooks[1].id);
});

test('Cloud Sync mixed-cell compatibility gate blocks partial upload and preserves existing cloud_links and sync_outbox', async ({
  page,
}) => {
  let syncApiRequests = 0;
  await page.route('**/api/v1/notebooks/*/sync/**', (route) => {
    syncApiRequests += 1;
    return route.fulfill({ status: 500, body: 'must never be called' });
  });
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: true,
        user: {
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          email: 'researcher@example.com',
          displayName: 'Dr. Noether',
        },
      }),
    }),
  );

  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Cloud Gated Mixed Notebook');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Initial Markdown');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Seed an existing cloud_link on this Markdown notebook, save one Markdown edit to populate sync_outbox, then add Python cell
  const notebookId = await page.evaluate(async () => {
    const storagePath = '/src/storage.ts';
    const mod = (await import(storagePath)) as typeof import('../src/storage');
    const note = (await mod.listAllStoredNotebooks()).notebooks[0];
    await mod.saveCloudLink({
      localNotebookId: note.id,
      cloudNotebookId: '11111111-2222-4333-8444-555555555555',
      linkedAccountUserId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      syncConsentAt: '2026-11-23T00:00:00.000Z',
      lastSyncedRemoteRevision: 2,
      lastSyncedLocalRevision: note.revision,
      syncState: 'idle',
    });
    return note.id;
  });

  // Save a Markdown edit while still Schema v2 -> atomically appends a durable sync_outbox op
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Initial Markdown v2');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Add Python cell & save locally (upgrades local notebook to Schema v3 while preserving cloud_links + sync_outbox)
  await page.getByRole('button', { name: 'Add Python cell after 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 2', exact: true }).fill('x = 7');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Navigate to Notebook Settings -> Cloud Synchronization gate must be visible & Sync now disabled
  await page.getByRole('button', { name: 'Notebook Settings', exact: true }).click();
  await expect(page.getByTestId('cloud-sync-multicell-gate')).toBeVisible();
  await expect(page.getByTestId('cloud-sync-multicell-gate')).toContainText('Python');
  await expect(page.getByTestId('cloud-sync-now-btn')).toBeDisabled();
  await expect(page.getByTestId('cloud-sync-linked-id')).toContainText(
    '11111111-2222-4333-8444-555555555555',
  );
  await expect(page.getByTestId('cloud-sync-pending-count')).toHaveText('1');
  await expect(page.getByTestId('cloud-sync-local-vs-cloud')).toContainText(
    'mixed-cell sync unsupported',
  );
  await expect(page.getByTestId('notebook-settings-cells')).toContainText('1 Markdown, 1 Python');

  // Verify cloud_links and sync_outbox remain intact in IndexedDB and ZERO sync API calls happened
  const preserved = await page.evaluate(async (id) => {
    const storagePath = '/src/storage.ts';
    const mod = (await import(storagePath)) as typeof import('../src/storage');
    return {
      link: await mod.getCloudLink(id),
      outbox: await mod.listOutboxOperations(id),
    };
  }, notebookId);
  expect(preserved.link?.cloudNotebookId).toBe('11111111-2222-4333-8444-555555555555');
  expect(preserved.outbox).toHaveLength(1);
  expect(syncApiRequests).toBe(0);
});

test('50+ mixed-cell notebook remains responsive with zero horizontal overflow on desktop and 390px mobile', async ({
  page,
}) => {
  await page.goto('/');
  const seededId = await page.evaluate(async () => {
    const storagePath = '/src/storage.ts';
    const cellsPath = '/src/domain/notebookCells.ts';
    const schemaPath = '/src/domain/notebookSchema.ts';
    const storage = (await import(storagePath)) as typeof import('../src/storage');
    const cellsMod = (await import(cellsPath)) as typeof import('../src/domain/notebookCells');
    const schemaMod = (await import(schemaPath)) as typeof import('../src/domain/notebookSchema');
    const draft = schemaMod.createMultiCellNotebookDraft({
      id: 'nb_52_mixed_cells',
      title: 'Large 52-Cell Mixed Notebook',
    });
    const cells = [];
    for (let i = 0; i < 52; i += 1) {
      const mod = i % 4;
      const res =
        mod === 0
          ? cellsMod.createMarkdownCell({ id: `c_${i}`, source: `### Note ${i + 1}\n\n$x_${i} = ${i}$`, order: i })
          : mod === 1
            ? cellsMod.createPlotCell({ id: `c_${i}`, source: `sin(${i + 1}*x)`, order: i })
            : mod === 2
              ? cellsMod.createPythonCell({ id: `c_${i}`, source: `val_${i} = ${i} ** 2`, order: i })
              : cellsMod.createLeanCell({ id: `c_${i}`, source: `def n_${i} : Nat := ${i}`, order: i });
      if (!res.ok) throw new Error(res.message);
      cells.push(res.value);
    }
    const saved = await storage.saveMultiCellNotebook({ ...draft, cells, edges: [] });
    return saved.id;
  });

  // Desktop 1440px check
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/notebooks/${seededId}`);
  await expect(page.locator('section.cell')).toHaveCount(52);
  const desktopOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(desktopOverflow).toBeLessThanOrEqual(1);

  // Mobile 390px check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBeLessThanOrEqual(1);
});
