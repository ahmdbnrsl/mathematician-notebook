import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function records(page: Page) {
  return page.evaluate(async () => {
    const modulePath = '/src/storage.ts';
    const { list } = (await import(modulePath)) as typeof import('../src/storage');
    return (await list()).notebooks;
  });
}

async function openBackup(page: Page) {
  await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
}

const payload = (source = 'restored text') =>
  JSON.stringify({
    format: 'mathematical-research-notebook-backup',
    version: 1,
    exportedAt: '2026-11-14',
    notebooks: [
      {
        id: 'original',
        schema: 1,
        title: 'Imported research',
        created: '2026-11-14',
        updated: '2026-11-14',
        revision: 1,
        cells: [{ id: 'cell', type: 'markdown', source, order: 0 }],
      },
    ],
  });

async function choose(page: Page, text: string) {
  await page.getByLabel('Import backup file', { exact: false }).setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  });
}

test('saved export, cancel, duplicate-aware copy import and reopen preserve drafts without cloud', async ({
  page,
  context,
  baseURL,
}) => {
  const external: string[] = [];
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Saved research');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Saved $x^2$');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Unsaved draft');
  // Navigate to Home (keeping unsaved draft intact in controller) to access global Backup & Import tool.
  await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
  await openBackup(page);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('research-notebooks-backup-v2.json');
  const text = await readFile((await download.path())!, 'utf8');
  expect(JSON.parse(text).notebooks[0].cells[0].source).toBe('Saved $x^2$');
  await expect(page.getByText('Download initiated.', { exact: false })).toBeVisible();
  const before = await records(page);

  // Re-importing the exact same backup into the same library detects an Exact duplicate and skips it by default!
  await choose(page, text);
  const preview = page.getByRole('region', { name: 'Import preview' });
  await expect(preview).toContainText('1 notebook, 1 Markdown cell');
  await expect(preview).toContainText('Exact duplicate');
  await expect(page.getByRole('button', { name: 'Import selected copies', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel import', exact: true }).click();
  expect(await records(page)).toEqual(before);

  // A separate tab updates the original; importing now classifies it as New copy (title changed) without overwriting.
  const other = await context.newPage();
  await other.goto('/');
  await other.evaluate(async () => {
    const modulePath = '/src/storage.ts';
    const { list, save } = (await import(modulePath)) as typeof import('../src/storage');
    const n = (await list()).notebooks[0];
    await save({ ...n, title: 'Concurrent saved title' });
  });
  await other.close();

  await choose(page, text);
  await expect(page.getByRole('button', { name: 'Import selected copies', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
  await expect(page.getByText('Imported 1 notebook copy.', { exact: false })).toBeVisible();
  const after = await records(page);
  expect(after).toHaveLength(2);
  expect(after.find((n) => n.id === before[0].id)?.title).toBe('Concurrent saved title');
  const copy = after.find((n) => n.id !== before[0].id)!;
  expect(copy.cells[0].id).not.toBe(before[0].cells[0].id);
  await page.getByRole('button', { name: 'Close backup', exact: true }).click();
  await page.getByRole('button', { name: 'Resume notebook', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue(
    'Unsaved draft',
  );
  page.once('dialog', (d) => d.accept());
  await page.reload();
  // Reload stays on the active notebook URL; switch to the imported copy via the navbar notebook picker.
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Saved research/ }).click();
  await expect(page.locator('.prose')).toContainText('Saved');
  await expect(page.locator('.katex')).toBeVisible();
  expect(external).toEqual([]);
});

test('selective import skips exact duplicates, highlights possible matches, supports explicit duplicate copy, and never overwrites', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Shared Theory');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Original');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  const [original] = await records(page);

  const mixedBackup = JSON.stringify({
    format: 'mathematical-research-notebook-backup',
    version: 2,
    exportedAt: '2026-11-20T00:00:00.000Z',
    notebooks: [
      {
        id: 'remapped-exact',
        schema: 2,
        title: 'Shared Theory',
        created: '2025-01-01T00:00:00.000Z',
        updated: '2025-01-01T00:00:00.000Z',
        revision: 4,
        cells: [{ id: 'remapped-cell-1', type: 'markdown', source: '# Original', order: 0 }],
        edges: [],
      },
      {
        id: 'same-title-diff-content',
        schema: 2,
        title: 'Shared Theory',
        created: '2026-11-20T00:00:00.000Z',
        updated: '2026-11-20T00:00:00.000Z',
        revision: 1,
        cells: [{ id: 'diff-cell-1', type: 'markdown', source: '# Revised', order: 0 }],
        edges: [],
      },
      {
        id: 'brand-new-nb',
        schema: 2,
        title: 'Brand New Notes',
        created: '2026-11-20T00:00:00.000Z',
        updated: '2026-11-20T00:00:00.000Z',
        revision: 1,
        cells: [{ id: 'new-cell-1', type: 'markdown', source: '# Fresh', order: 0 }],
        edges: [],
      },
    ],
  });

  await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
  await openBackup(page);
  await choose(page, mixedBackup);
  const preview = page.getByRole('region', { name: 'Import preview' });
  await expect(preview.getByTestId('import-item-0')).toContainText('Exact duplicate');
  await expect(preview.getByTestId('import-item-1')).toContainText('Possible match');
  await expect(preview.getByTestId('import-item-2')).toContainText('New copy');
  await expect(preview.getByTestId('import-selection-summary')).toContainText(
    '2 of 3 selected to import as new copies (1 skipped)',
  );

  // Zero-selection disables Import selected copies.
  await page.getByRole('button', { name: 'Select none', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Import selected copies', exact: true })).toBeDisabled();
  await expect(preview.getByTestId('import-selection-summary')).toContainText(
    'No notebooks selected',
  );

  // Skip exact duplicates re-selects the 2 non-duplicate items.
  await page.getByRole('button', { name: 'Skip exact duplicates', exact: true }).click();
  await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
  await expect(page.getByText('Imported 2 notebook copies (1 skipped).', { exact: false })).toBeVisible();
  const afterSelective = await records(page);
  expect(afterSelective).toHaveLength(3);
  expect(afterSelective.find((n) => n.id === original.id)).toEqual(original);

  // Explicitly selecting an exact duplicate imports an extra copy with fresh IDs.
  await choose(page, mixedBackup);
  await page.getByRole('button', { name: 'Select none', exact: true }).click();
  await preview.getByTestId('import-item-0').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
  await expect(page.getByText('Imported 1 notebook copy (2 skipped).', { exact: false })).toBeVisible();
  expect(await records(page)).toHaveLength(4);
});

test('invalid, oversized, cancelled and hostile files never mutate before confirmation', async ({
  page,
}) => {
  await page.goto('/');
  await openBackup(page);
  for (const text of [
    '{',
    payload().replace('"version":1', '"version":99'),
    payload().replace('"id":"cell"', '"id":"original"'),
  ]) {
    await choose(page, text);
    await expect(page.getByRole('alert')).toBeVisible();
    expect(await records(page)).toEqual([]);
  }
  await choose(page, 'x'.repeat(8 * 1024 * 1024 + 1));
  await expect(page.getByRole('alert')).toContainText('8 MiB');
  await choose(page, payload('<img src=x onerror=alert(1)>'));
  await expect(page.getByRole('region', { name: 'Import preview' })).toBeVisible();
  await page.getByLabel('Import backup file', { exact: false }).dispatchEvent('cancel');
  await expect(page.getByRole('button', { name: 'Import selected copies', exact: true })).toHaveCount(0);
  await choose(page, payload().replace('Imported research', '<img src=x onerror=alert(1)>'));
  await expect(page.getByRole('region', { name: 'Import preview' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Import preview' }).locator('img')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  expect(await records(page)).toEqual([]);
  await openBackup(page);
  await expect(page.getByRole('button', { name: 'Import selected copies', exact: true })).toHaveCount(0);
});

test('failed commit is atomic, retry explicit, and download limitation is visible', async ({
  page,
}) => {
  await page.goto('/');
  await openBackup(page);
  await page.evaluate(() => {
    URL.createObjectURL = () => {
      throw new Error('blocked');
    };
  });
  await page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('failed');
  const two = JSON.parse(payload());
  two.notebooks.push({ ...two.notebooks[0], id: 'second', cells: [] });
  await choose(page, JSON.stringify(two));
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add;
    let count = 0;
    IDBObjectStore.prototype.add = function (...args: Parameters<typeof original>) {
      if (++count === 2) {
        IDBObjectStore.prototype.add = original;
        throw new DOMException('full', 'QuotaExceededError');
      }
      return original.apply(this, args);
    };
  });
  await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('no copies were committed');
  expect(await records(page)).toEqual([]);
  await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
  await expect(page.getByText('Imported 2 notebook copies.', { exact: false })).toBeVisible();
  expect(await records(page)).toHaveLength(2);
});
