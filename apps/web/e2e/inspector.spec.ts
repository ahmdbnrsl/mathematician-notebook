import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Notebook } from '../src/storage';

async function storedNotebooks(page: Page): Promise<Notebook[]> {
  return page.evaluate(async () => {
    const path = '/src/storage.ts';
    const { list } = (await import(path)) as typeof import('../src/storage');
    return (await list()).notebooks;
  });
}

async function openInspector(page: Page) {
  const toggle = page.getByRole('button', { name: 'Toggle dependency inspector', exact: true });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  const panel = page.getByRole('region', { name: 'Dependencies & Readiness' });
  await expect(panel).toBeVisible();
  return panel;
}

async function switchViaPicker(page: Page, titlePattern: RegExp) {
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: titlePattern }).click();
}

async function createViaPicker(page: Page) {
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
}

async function selectTab(panel: Locator, name: 'Relationships' | 'Readiness' | 'Diagnostics') {
  const tab = panel.getByRole('tab', { name: new RegExp(`^${name}`) });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

test('3-tab inspector, keyboard tab navigation, persistent dependencies across reload, missing-parent recovery, and zero execution requests', async ({
  page,
  baseURL,
}) => {
  const unexpectedRequests: string[] = [];
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== baseURL || url.pathname.startsWith('/api/')) {
      unexpectedRequests.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  // Inspector is notebook-context-only: unavailable on Research Home before opening a notebook.
  await expect(page.getByRole('button', { name: 'Toggle dependency inspector', exact: true })).toHaveCount(0);

  // Create Notebook Alpha with two cells.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Notebook Alpha');
  const panel = await openInspector(page);
  await expect(panel).toContainText('This notebook has no cells yet');

  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Markdown source 1', exact: true })
    .fill('$$\\int_0^1 x^2\\,dx$$');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Markdown source 2', exact: true })
    .fill('# Derivation\n\nCompute $x^2$.');

  // Default tab is Relationships with "Depends on" / "Used by" / "Research References".
  const relationshipsTab = panel.getByRole('tab', { name: /^Relationships/ });
  const readinessTab = panel.getByRole('tab', { name: /^Readiness/ });
  const diagnosticsTab = panel.getByRole('tab', { name: /^Diagnostics/ });
  await expect(relationshipsTab).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toContainText('Depends on');
  await expect(panel).toContainText('Used by');
  await expect(panel).toContainText('Research References');

  // Keyboard tab navigation (ArrowRight -> Readiness, ArrowRight -> Diagnostics, Home -> Relationships).
  await relationshipsTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(readinessTab).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByTestId('inspector-execution-status')).toHaveText('idle');
  await expect(panel.getByTestId('inspector-run-state')).toHaveText('Not run');
  await expect(panel.getByTestId('inspector-freshness')).toHaveText('stale');
  await expect(panel.getByTestId('inspector-freshness-detail')).toHaveText('Not run yet');
  await expect(panel.getByTestId('inspector-result-current')).toHaveText('Not run (no execution recorded)');
  await expect(panel.getByRole('button', { name: 'Run cell (unavailable)', exact: true })).toBeDisabled();

  await page.keyboard.press('ArrowRight');
  await expect(diagnosticsTab).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByTestId('inspector-diagnostics-clean')).toBeVisible();

  await page.keyboard.press('Home');
  await expect(relationshipsTab).toHaveAttribute('aria-selected', 'true');

  // Linking before saving newly inserted cells stays Pending notebook save.
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByTestId('inspector-persistence-status')).toHaveText('Pending notebook save');

  // Cell selector strips surrounding $$ delimiters without changing stored Markdown source.
  const cellOptions = await panel
    .getByLabel('Selected cell', { exact: true })
    .locator('option')
    .allTextContents();
  expect(cellOptions[0]).toContain('Cell 01 — \\int_0^1 x^2 dx');
  expect(cellOptions[0]).not.toContain('$$');
  expect(cellOptions[1]).toBe('Cell 02 — Derivation');

  // Save notebook -> commits cells and pending A -> B edge atomically.
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(panel.getByTestId('inspector-persistence-status')).toHaveText('Saved locally');

  const savedAlpha = (await storedNotebooks(page)).find((n) => n.title === 'Notebook Alpha')!;
  expect(savedAlpha.schema).toBe(2);
  expect(savedAlpha.edges).toHaveLength(1);
  const [cell1Id, cell2Id] = savedAlpha.cells.map((c) => c.id);

  // Duplicate link triggers immediate dismissible alert; switching cells clears stale alert.
  await panel.getByLabel('Parent cell (upstream)', { exact: true }).selectOption(cell1Id);
  await panel.getByLabel('Child cell (downstream)', { exact: true }).selectOption(cell2Id);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('already exists');
  await panel.getByRole('button', { name: 'Dismiss message', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('already exists');
  await panel.getByLabel('Selected cell', { exact: true }).selectOption(cell2Id);
  await expect(panel.getByRole('alert')).toHaveCount(0);

  // Cyclic data dependency rejected without mutating storage.
  await panel.getByLabel('Parent cell (upstream)', { exact: true }).selectOption(cell2Id);
  await panel.getByLabel('Child cell (downstream)', { exact: true }).selectOption(cell1Id);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Cyclic data dependency rejected');

  // Edit Markdown draft in Cell 1 (unsaved) and add bidirectional research references independently.
  await page.getByLabel('Markdown preview 1. Double-click or press Enter to edit.').dblclick();
  await page
    .getByRole('textbox', { name: 'Markdown source 1', exact: true })
    .fill('UNSAVED MARKDOWN DRAFT');
  await expect(page.getByRole('status')).toContainText('Unsaved changes');

  await panel.getByLabel('Reference from', { exact: true }).selectOption(cell1Id);
  await panel.getByLabel('Reference to', { exact: true }).selectOption(cell2Id);
  await panel.getByRole('button', { name: 'Link reference', exact: true }).click();
  await expect(panel.getByTestId('inspector-persistence-status')).toHaveText('Saved locally');

  await panel.getByLabel('Reference from', { exact: true }).selectOption(cell2Id);
  await panel.getByLabel('Reference to', { exact: true }).selectOption(cell1Id);
  await panel.getByRole('button', { name: 'Link reference', exact: true }).click();
  await expect(panel.getByTestId('inspector-persistence-status')).toHaveText('Saved locally');

  // Unsaved Markdown draft MUST NOT have been silently committed by independent edge saves!
  await expect(page.getByRole('status')).toContainText('Unsaved changes');
  const storedAfterRefs = (await storedNotebooks(page)).find((n) => n.id === savedAlpha.id)!;
  expect(storedAfterRefs.cells[0].source).toBe('$$\\int_0^1 x^2\\,dx$$');
  expect(storedAfterRefs.edges).toHaveLength(3);

  // Reload browser (discarding unsaved Markdown draft) -> stays on Notebook Alpha URL and persisted links survive!
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Notebook Alpha');
  const reloadedPanel = await openInspector(page);
  await reloadedPanel.getByLabel('Selected cell', { exact: true }).selectOption(cell2Id);
  await expect(reloadedPanel.getByTestId('inspector-data-parents')).toContainText(
    'Cell 01 — \\int_0^1 x^2 dx',
  );
  await expect(reloadedPanel.getByTestId('inspector-reference-list').locator('li')).toHaveCount(2);
  await selectTab(reloadedPanel, 'Readiness');
  await expect(reloadedPanel.getByTestId('inspector-execution-status')).toHaveText('idle');
  await expect(reloadedPanel.getByTestId('inspector-run-state')).toHaveText('Not run');
  await selectTab(reloadedPanel, 'Relationships');

  // Create Notebook Beta via navbar picker, switch back and forth -> confirm notebook isolation & persisted edges restored.
  await createViaPicker(page);
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Notebook Beta');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Beta Cell');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(reloadedPanel.getByTestId('inspector-data-section')).toContainText(
    'No direct prerequisites',
  );
  await expect(reloadedPanel.getByTestId('inspector-reference-section')).toContainText(
    'No research references',
  );

  await switchViaPicker(page, /Notebook Alpha/);
  await reloadedPanel.getByLabel('Selected cell', { exact: true }).selectOption(cell2Id);
  await expect(reloadedPanel.getByTestId('inspector-data-parents')).toContainText(
    'Cell 01 — \\int_0^1 x^2 dx',
  );
  await expect(reloadedPanel.getByTestId('inspector-reference-list').locator('li')).toHaveCount(2);

  // Delete Cell 1 and save -> reload -> confirm Cell 2 survives with persisted missing-parent diagnostic!
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete cell 1', exact: true }).click();
  await expect(reloadedPanel.getByTestId('inspector-persistence-status')).toHaveText(
    'Pending notebook save',
  );
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(reloadedPanel.getByTestId('inspector-persistence-status')).toHaveText('Saved locally');

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Notebook Alpha');
  const afterDeletePanel = await openInspector(page);
  await selectTab(afterDeletePanel, 'Readiness');
  await expect(afterDeletePanel.getByTestId('inspector-execution-status')).toHaveText('blocked');
  await expect(afterDeletePanel.getByTestId('inspector-freshness')).toHaveText('missing_dependency');

  await selectTab(afterDeletePanel, 'Diagnostics');
  await expect(afterDeletePanel.getByTestId('inspector-missing-parents')).toBeVisible();

  // Remove broken link -> persists immediately -> reload confirms recovery persists!
  await afterDeletePanel.getByRole('button', { name: /Remove broken dependency/ }).click();
  await expect(afterDeletePanel.getByTestId('inspector-persistence-status')).toHaveText(
    'Saved locally',
  );
  await expect(afterDeletePanel.getByTestId('inspector-diagnostics-clean')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Notebook Alpha');
  const recoveredPanel = await openInspector(page);
  await selectTab(recoveredPanel, 'Readiness');
  await expect(recoveredPanel.getByTestId('inspector-execution-status')).toHaveText('idle');
  await expect(recoveredPanel.getByTestId('inspector-freshness')).toHaveText('stale');
  await selectTab(recoveredPanel, 'Diagnostics');
  await expect(recoveredPanel.getByTestId('inspector-diagnostics-clean')).toBeVisible();

  expect(unexpectedRequests).toEqual([]);
});

test('backup export/import v2 detects exact duplicate, allows explicit copy import with remapped IDs, and surfaces revision conflicts', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  // Create a notebook with two cells, link data + reference edges, save.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Backup Graph');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Source A');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill('# Target B');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');

  const panel = await openInspector(page);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByTestId('inspector-persistence-status')).toHaveText('Saved locally');
  await panel.getByRole('button', { name: 'Link reference', exact: true }).click();
  await expect(panel.getByTestId('inspector-persistence-status')).toHaveText('Saved locally');

  const [original] = await storedNotebooks(page);
  expect(original.edges).toHaveLength(2);

  // Return to Research Home to access global Backup & Import v2 -> exact duplicate skipped by default!
  await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
  await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('research-notebooks-backup-v2.json');
  const backupText = await readFile((await download.path())!, 'utf8');
  expect(JSON.parse(backupText).version).toBe(2);

  await page.getByLabel('Import backup file', { exact: false }).setInputFiles({
    name: 'backup-v2.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupText),
  });
  const preview = page.getByRole('region', { name: 'Import preview' });
  await expect(preview).toContainText('1 notebook, 2 Markdown cells, 2 links');
  await expect(preview.getByTestId('import-item-0')).toContainText('Exact duplicate');
  await expect(page.getByRole('button', { name: 'Import selected copies', exact: true })).toBeDisabled();

  // Explicitly select the duplicate to import an extra copy with remapped IDs.
  await preview.getByTestId('import-item-0').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
  await expect(page.getByText('Imported 1 notebook copy.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Close backup', exact: true }).click();

  const afterImport = await storedNotebooks(page);
  expect(afterImport).toHaveLength(2);
  const copy = afterImport.find((n) => n.id !== original.id)!;
  expect(copy.edges).toHaveLength(2);
  expect(copy.cells[0].id).not.toBe(original.cells[0].id);
  expect(copy.edges[0].id).not.toBe(original.edges[0].id);
  expect(
    copy.edges.some(
      (e) => e.kind === 'data' && e.source === copy.cells[0].id && e.target === copy.cells[1].id,
    ),
  ).toBe(true);
  expect(
    copy.edges.some(
      (e) => e.kind === 'reference' && e.source === copy.cells[0].id && e.target === copy.cells[1].id,
    ),
  ).toBe(true);

  // Concurrent-tab revision conflict: another tab advances original's revision in IndexedDB.
  const other = await context.newPage();
  await other.goto('/');
  await other.evaluate(async (id) => {
    const path = '/src/storage.ts';
    const { list, save } = (await import(path)) as typeof import('../src/storage');
    const target = (await list()).notebooks.find((n) => n.id === id)!;
    await save({ ...target, title: 'Updated in another tab' });
  }, original.id);
  await other.close();

  // Return to the stale original notebook in memory and attempt an edge mutation -> must surface Save conflict!
  await page.goBack();
  const conflictPanel = await openInspector(page);
  await conflictPanel.getByLabel('Reference from', { exact: true }).selectOption(original.cells[1].id);
  await conflictPanel.getByLabel('Reference to', { exact: true }).selectOption(original.cells[0].id);
  await conflictPanel.getByRole('button', { name: 'Link reference', exact: true }).click();
  await expect(conflictPanel.getByTestId('inspector-persistence-status')).toHaveText('Save conflict');

  const storedAfterConflict = (await storedNotebooks(page)).find((n) => n.id === original.id)!;
  expect(storedAfterConflict.title).toBe('Updated in another tab');
  expect(storedAfterConflict.edges).toHaveLength(2);
});

test('mathematical display typography renders tall integrals without clipping while keeping inline math balanced', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();

  const mathSource = [
    'Consider an inline integral $\\int_0^1 x^2\\,dx$ embedded in ordinary prose.',
    '',
    '$$\\int_0^1 x^2\\,dx$$',
    '',
    '$$\\int_{-\\infty}^{+\\infty} e^{-x^2}\\,dx$$',
    '',
    '$$\\sum_{n=1}^{\\infty} \\frac{1}{n^2}$$',
    '',
    '$$\\frac{a+b}{c+d}$$',
    '',
    '$$\\int_0^1 (x_1 + x_2 + x_3 + x_4 + x_5 + x_6 + x_7 + x_8 + x_9 + x_{10} + x_{11} + x_{12} + x_{13} + x_{14} + x_{15})\\,dx$$',
  ].join('\n');

  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill(mathSource);
  await page.getByRole('button', { name: 'Done editing cell 1', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);

  const metrics = await page.evaluate(() => {
    const prose = document.querySelector('.prose')!;
    const inlineMath = prose.querySelector('p .katex') as HTMLElement | null;
    const displays = Array.from(prose.querySelectorAll('.katex-display')) as HTMLElement[];
    const firstDisplayOp = displays[0]?.querySelector('.large-op') as HTMLElement | null;
    const inlineOp = inlineMath?.querySelector('.small-op') as HTMLElement | null;

    return {
      displayCount: displays.length,
      inlineHeight: inlineMath?.getBoundingClientRect().height ?? 0,
      inlineOpHeight: inlineOp?.getBoundingClientRect().height ?? 0,
      firstDisplayHeight: displays[0]?.getBoundingClientRect().height ?? 0,
      firstDisplayOpHeight: firstDisplayOp?.getBoundingClientRect().height ?? 0,
      ordinaryOverflow: displays.slice(0, 4).map((el) => ({
        scrollW: el.scrollWidth,
        clientW: el.clientWidth,
        scrollH: el.scrollHeight,
        clientH: el.clientHeight,
      })),
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });

  expect(metrics.displayCount).toBe(5);
  expect(metrics.firstDisplayOpHeight).toBeGreaterThan(metrics.inlineOpHeight * 1.4);
  expect(metrics.firstDisplayHeight).toBeGreaterThan(metrics.inlineHeight * 1.4);
  for (const item of metrics.ordinaryOverflow) {
    expect(item.scrollW).toBeLessThanOrEqual(item.clientW + 1);
    expect(item.scrollH).toBeLessThanOrEqual(item.clientH + 2);
  }
  expect(metrics.pageOverflow).toBe(false);
});

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [390, 844],
    [768, 900],
    [1024, 800],
    [1366, 820],
    [1440, 900],
  ] as const) {
    test(`inspector header alignment, bounds, and Escape close (${theme} ${width}x${height})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');

      await page.getByRole('button', { name: 'New notebook', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Saved locally');
      await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
      await page
        .getByRole('textbox', { name: 'Markdown source 1', exact: true })
        .fill('$$\\int_0^1 x^2\\,dx$$\n\nInline $\\int_0^1 x^2\\,dx$ in prose.');
      await page.getByRole('button', { name: 'Done editing cell 1', exact: true }).click();
      await page.evaluate(() => document.fonts.ready);

      const panel = await openInspector(page);
      const box = (await panel.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      const alignment = await page.evaluate(() => {
        const navbar = document.querySelector('.sig-navbar')!.getBoundingClientRect();
        const header = document.querySelector('.inspector-header')!.getBoundingClientRect();
        const actions = document.querySelector('.sig-navbar-right') as HTMLElement;
        return {
          navbarTop: navbar.top,
          navbarBottom: navbar.bottom,
          navbarHeight: navbar.height,
          headerTop: header.top,
          headerBottom: header.bottom,
          headerHeight: header.height,
          actionsClipped: actions.scrollWidth > actions.clientWidth + 1,
        };
      });
      if (width >= 768) {
        expect(alignment.actionsClipped).toBe(false);
      }

      if (width > 1024) {
        expect(Math.abs(alignment.navbarTop - alignment.headerTop)).toBeLessThan(0.5);
        expect(Math.abs(alignment.navbarBottom - alignment.headerBottom)).toBeLessThan(0.5);
        expect(Math.abs(alignment.navbarHeight - alignment.headerHeight)).toBeLessThan(0.5);
      } else {
        expect(Math.abs(alignment.headerTop - alignment.navbarBottom)).toBeLessThan(0.5);
      }

      await page.screenshot({ path: info.outputPath(`inspector-${theme}-${width}.png`) });

      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
    });
  }
}
