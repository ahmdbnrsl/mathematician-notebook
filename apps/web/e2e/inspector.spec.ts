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

test('session-local linking, cycle rejection, dismissible feedback, edit invalidation, missing-parent recovery, references, and zero execution requests', async ({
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
  await page
    .getByRole('textbox', { name: 'Markdown source 1', exact: true })
    .fill('$$\\int_0^1 x^2\\,dx$$');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Markdown source 2', exact: true })
    .fill('# Derivation\n\nCompute $x^2$.');

  // Cell selector strips surrounding $$ delimiters without changing stored Markdown source.
  const cellOptions = await panel.getByLabel('Selected cell', { exact: true }).locator('option').allTextContents();
  expect(cellOptions[0]).toContain('Cell 01 — \\int_0^1 x^2 dx');
  expect(cellOptions[0]).not.toContain('$$');
  expect(cellOptions[1]).toBe('Cell 02 — Derivation');

  // Verify initial unexecuted readiness state with honest "Not run" context and disabled execution control.
  await expect(panel.getByTestId('inspector-execution-status')).toHaveText('idle');
  await expect(panel.getByTestId('inspector-run-state')).toHaveText('Not run');
  await expect(panel.getByTestId('inspector-freshness')).toHaveText('stale');
  await expect(panel.getByTestId('inspector-freshness-detail')).toHaveText('Not run yet');
  await expect(panel.getByTestId('inspector-result-current')).toHaveText('Not run (no execution recorded)');
  await expect(panel.getByTestId('inspector-run-history')).toHaveText('None recorded');
  await expect(panel.getByRole('button', { name: 'Run cell (unavailable)', exact: true })).toBeDisabled();
  await expect(panel.getByRole('button', { name: /save dependencies/i })).toHaveCount(0);

  // Save notebook first so we can verify dependency links never mark notebook dirty or mutate storage.
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  const savedBeforeLinks = await storedNotebooks(page);
  expect(savedBeforeLinks).toHaveLength(1);
  expect(savedBeforeLinks[0].cells).toHaveLength(2);
  expect(savedBeforeLinks[0].cells[0].source).toBe('$$\\int_0^1 x^2\\,dx$$');

  const [cell1Id, cell2Id] = savedBeforeLinks[0].cells.map((c) => c.id);

  // Link data dependency: Cell 01 -> Cell 02.
  await panel.getByLabel('Parent cell (upstream)', { exact: true }).selectOption(cell1Id);
  await panel.getByLabel('Child cell (downstream)', { exact: true }).selectOption(cell2Id);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();

  // Linking session dependencies must not mark notebook unsaved or alter IndexedDB.
  await expect(page.getByRole('status')).toContainText('Saved locally');
  expect(await storedNotebooks(page)).toEqual(savedBeforeLinks);

  // Duplicate link triggers an immediate dismissible error alert.
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('already exists');
  await panel.getByRole('button', { name: 'Dismiss message', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);

  // Trigger error again, then switch selected cell -> stale error clears automatically.
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('already exists');
  await panel.getByLabel('Selected cell', { exact: true }).selectOption(cell2Id);
  await expect(panel.getByRole('alert')).toHaveCount(0);

  // Inspect Cell 02: Cell 01 appears as direct data parent and valid execution order puts Cell 01 before Cell 02.
  await expect(panel.getByTestId('inspector-data-parents')).toContainText('Cell 01 — \\int_0^1 x^2 dx');
  const orderItems = panel.getByTestId('selected-execution-order').locator('li');
  await expect(orderItems).toHaveCount(2);
  await expect(orderItems.nth(0)).toContainText('Cell 01 — \\int_0^1 x^2 dx');
  await expect(orderItems.nth(1)).toContainText('Cell 02 — Derivation');

  // Attempt cyclic link: Cell 02 -> Cell 01 must be rejected cleanly without mutating existing link.
  await panel.getByLabel('Parent cell (upstream)', { exact: true }).selectOption(cell2Id);
  await panel.getByLabel('Child cell (downstream)', { exact: true }).selectOption(cell1Id);
  await panel.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Cyclic data dependency rejected');
  await expect(panel.getByTestId('inspector-data-parents')).toContainText('Cell 01 — \\int_0^1 x^2 dx');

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
  await page
    .getByRole('textbox', { name: 'Markdown source 1', exact: true })
    .fill('# Definitions\n\nLet $x = 3$.');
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
        const appbar = document.querySelector('.appbar')!.getBoundingClientRect();
        const header = document.querySelector('.inspector-header')!.getBoundingClientRect();
        const actions = document.querySelector('.application-actions') as HTMLElement;
        return {
          appbarTop: appbar.top,
          appbarBottom: appbar.bottom,
          appbarHeight: appbar.height,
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
        // Docked desktop layout: Inspector header meets navbar top/bottom pixel-for-pixel.
        expect(Math.abs(alignment.appbarTop - alignment.headerTop)).toBeLessThan(0.5);
        expect(Math.abs(alignment.appbarBottom - alignment.headerBottom)).toBeLessThan(0.5);
        expect(Math.abs(alignment.appbarHeight - alignment.headerHeight)).toBeLessThan(0.5);
      } else {
        // Overlay drawer layout: starts flush below navbar bottom without gap or overlap.
        expect(Math.abs(alignment.headerTop - alignment.appbarBottom)).toBeLessThan(0.5);
      }

      await page.screenshot({ path: info.outputPath(`inspector-${theme}-${width}.png`) });

      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
    });
  }
}
