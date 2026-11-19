import { expect, test, type Page } from '@playwright/test';
import type { Notebook } from '../src/storage';

const EXPECTED_DISCLOSURE =
  'Dependency links and readiness state are temporary in this session and are not saved with the notebook.';

async function storedNotebooks(page: Page): Promise<Notebook[]> {
  return page.evaluate(async () => {
    const path = '/src/storage.ts';
    const { list } = (await import(path)) as typeof import('../src/storage');
    return (await list()).notebooks;
  });
}

async function openInspector(page: Page) {
  const toggle = page.getByRole('button', { name: 'Dependencies & Readiness', exact: true });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  const panel = page.getByRole('region', { name: 'Dependencies & Readiness' });
  await expect(panel).toBeVisible();
  return panel;
}

test('session-local linking, cycle rejection, edit invalidation, missing-parent recovery, references, and zero execution requests', async ({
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

  // Empty workspace state before opening a notebook.
  const panel = await openInspector(page);
  await expect(panel.getByTestId('session-local-disclosure')).toHaveText(EXPECTED_DISCLOSURE);
  await expect(panel).toContainText('Open or create a notebook');

  // Create a notebook -> empty notebook state inside inspector.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(panel).toContainText('This notebook has no cells yet');

  // Add two Markdown cells and edit them.
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Definitions\n\nLet $x = 2$.');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill('# Derivation\n\nCompute $x^2$.');

  // Verify initial unexecuted readiness state and disabled execution control.
  await expect(panel.getByTestId('inspector-execution-status')).toHaveText('idle');
  await expect(panel.getByTestId('inspector-freshness')).toHaveText('stale');
  await expect(panel.getByTestId('inspector-result-current')).toHaveText('No (not executed)');
  await expect(panel.getByTestId('inspector-run-history')).toHaveText('None recorded');
  await expect(panel.getByRole('button', { name: 'Run cell (unavailable)', exact: true })).toBeDisabled();
  await expect(panel.getByRole('button', { name: /save dependencies/i })).toHaveCount(0);

  // Save notebook first so we can verify dependency links never mark notebook dirty or mutate storage.
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  const savedBeforeLinks = await storedNotebooks(page);
  expect(savedBeforeLinks).toHaveLength(1);
  expect(savedBeforeLinks[0].cells).toHaveLength(2);

  const [cell1Id, cell2Id] = savedBeforeLinks[0].cells.map((c) => c.id);

  // Link data dependency: Cell 01 -> Cell 02.
  await panel.getByLabel('Parent cell (upstream)', { exact: true }).selectOption(cell1Id);
  await panel.getByLabel('Child cell (downstream)', { exact: true }).selectOption(cell2Id);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();

  // Linking session dependencies must not mark notebook unsaved or alter IndexedDB.
  await expect(page.getByRole('status')).toContainText('Saved locally');
  expect(await storedNotebooks(page)).toEqual(savedBeforeLinks);

  // Inspect Cell 02: Cell 01 appears as direct data parent and valid execution order puts Cell 01 before Cell 02.
  await panel.getByLabel('Selected cell', { exact: true }).selectOption(cell2Id);
  await expect(panel.getByTestId('inspector-data-parents')).toContainText('Cell 01 — Definitions');
  const orderItems = panel.getByTestId('selected-execution-order').locator('li');
  await expect(orderItems).toHaveCount(2);
  await expect(orderItems.nth(0)).toContainText('Cell 01 — Definitions');
  await expect(orderItems.nth(1)).toContainText('Cell 02 — Derivation');

  // Attempt cyclic link: Cell 02 -> Cell 01 must be rejected cleanly without mutating existing link.
  await panel.getByLabel('Parent cell (upstream)', { exact: true }).selectOption(cell2Id);
  await panel.getByLabel('Child cell (downstream)', { exact: true }).selectOption(cell1Id);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Cyclic data dependency rejected');
  await expect(panel.getByTestId('inspector-data-parents')).toContainText('Cell 01 — Definitions');

  // Bidirectional research references (Cell 01 <-> Cell 02) are allowed and isolated from execution order.
  await panel.getByLabel('Reference from', { exact: true }).selectOption(cell1Id);
  await panel.getByLabel('Reference to', { exact: true }).selectOption(cell2Id);
  await panel.getByRole('button', { name: 'Link reference', exact: true }).click();
  await panel.getByLabel('Reference from', { exact: true }).selectOption(cell2Id);
  await panel.getByLabel('Reference to', { exact: true }).selectOption(cell1Id);
  await panel.getByRole('button', { name: 'Link reference', exact: true }).click();
  await expect(panel.getByTestId('inspector-reference-list').locator('li')).toHaveCount(2);
  await expect(panel.getByTestId('selected-execution-order').locator('li')).toHaveCount(2);

  // Edit Cell 01 while inspecting Cell 02 -> stale propagation feedback updates live without auto-execution.
  await page.getByLabel('Markdown preview 1. Double-click or press Enter to edit.').dblclick();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Definitions\n\nLet $x = 3$.');
  await expect(panel.getByTestId('inspector-feedback')).toContainText('1 downstream cell marked stale');
  await expect(panel.getByTestId('inspector-freshness')).toHaveText('stale');
  await expect(panel.getByTestId('inspector-execution-status')).toHaveText('idle');

  // Save notebook while inspector has links: links must remain intact during the active session.
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(panel.getByTestId('inspector-data-parents')).toContainText('Cell 01 — Definitions');

  // Delete Cell 01 -> Cell 02 survives and surfaces Missing Required Parents diagnostic.
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete cell 1', exact: true }).click();
  await expect(panel.getByTestId('inspector-execution-status')).toHaveText('blocked');
  await expect(panel.getByTestId('inspector-freshness')).toHaveText('missing_dependency');
  await expect(panel.getByTestId('inspector-missing-parents')).toBeVisible();
  await expect(panel.getByTestId('selected-execution-order-blocked')).toBeVisible();

  // Explicitly remove broken link -> Cell 02 recovers to idle / stale without fabricating freshness.
  await panel.getByRole('button', { name: /Remove broken dependency/ }).click();
  await expect(panel.getByTestId('inspector-execution-status')).toHaveText('idle');
  await expect(panel.getByTestId('inspector-freshness')).toHaveText('stale');
  await expect(panel.getByTestId('inspector-missing-parents')).toHaveCount(0);
  await expect(panel.getByTestId('selected-execution-order').locator('li')).toHaveCount(1);

  expect(unexpectedRequests).toEqual([]);
});

test('switching notebooks resets session-local links and prevents cross-notebook leakage', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  // Notebook A with two saved cells.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Notebook Alpha');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Alpha 1');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill('# Alpha 2');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');

  // Notebook B with one saved cell.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Notebook Beta');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Beta 1');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');

  // Switch back to Notebook Alpha and create temporary links.
  await page.getByRole('button', { name: /Notebook Alpha/ }).click();
  const panel = await openInspector(page);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await panel.getByRole('button', { name: 'Link reference', exact: true }).click();
  await expect(panel.getByTestId('inspector-data-children')).toContainText('Cell 02 — Alpha 2');
  await expect(panel.getByTestId('inspector-reference-list').locator('li')).toHaveCount(1);

  // Switch to Notebook Beta -> session resets completely.
  await page.getByRole('button', { name: /Notebook Beta/ }).click();
  await expect(panel.getByLabel('Selected cell', { exact: true }).locator('option')).toHaveCount(1);
  await expect(panel.getByTestId('inspector-data-section')).toContainText('No direct data parents');
  await expect(panel.getByTestId('inspector-reference-section')).toContainText('No research references');

  // Switch back to Notebook Alpha -> previous temporary links were not persisted.
  await page.getByRole('button', { name: /Notebook Alpha/ }).click();
  await expect(panel.getByTestId('inspector-data-section')).toContainText('No direct data children');
  await expect(panel.getByTestId('inspector-reference-section')).toContainText('No research references');
  await expect(panel.getByTestId('session-local-disclosure')).toHaveText(EXPECTED_DISCLOSURE);
});

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    test(`inspector responsive bounds and Escape close (${theme} ${width}x${height})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');

      await page.getByRole('button', { name: 'New notebook', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Saved locally');
      await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
      await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('# Mobile Check');

      const panel = await openInspector(page);
      const box = (await panel.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
    });
  }
}
