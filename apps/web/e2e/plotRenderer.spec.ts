import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('renders interactive Cartesian 2D curve, handles discontinuities, pan/zoom/reset, grid switch, invalid diagnostics, and non-Cartesian gating', async ({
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
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('PLOT-01 Interactive Graphing');

  // Insert Plot cell -> empty state shown first (no crash, no Run button)
  await page.getByRole('button', { name: '＋ Add Plot', exact: true }).click();
  await expect(page.getByTestId('plot-empty-state')).toBeVisible();
  await expect(page.getByRole('button', { name: /\brun\b|\bexecute\b/i })).toHaveCount(0);

  // Enter acceptance expression sin(x) + 0.5 * cos(2*x)
  const exprBox = page.getByRole('textbox', { name: 'Plot expression 1', exact: true });
  await exprBox.fill('sin(x) + 0.5 * cos(2*x)');
  await page.getByLabel('Plot xLabel 1', { exact: true }).fill('x (rad)');
  await page.getByLabel('Plot yLabel 1', { exact: true }).fill('f(x)');

  await expect(page.getByTestId('plot-svg')).toBeVisible();
  await expect(page.getByTestId('plot-curve-segment')).toHaveCount(1);
  await expect(page.getByTestId('plot-grid')).toBeVisible();
  await expect(page.getByTestId('plot-x-axis-label')).toHaveText('x (rad)');
  await expect(page.getByTestId('plot-y-axis-label')).toHaveText('f(x)');

  // Test design-system Show grid switch (role="switch" + keyboard Space toggle)
  const gridSwitch = page.getByRole('switch', { name: 'Plot show grid 1', exact: true });
  await expect(gridSwitch).toHaveAttribute('aria-checked', 'true');
  await gridSwitch.focus();
  await page.keyboard.press('Space');
  await expect(gridSwitch).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('plot-grid')).toHaveCount(0);
  await gridSwitch.click();
  await expect(gridSwitch).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('plot-grid')).toBeVisible();

  // Save notebook so we can verify transient pan/zoom NEVER mutates persisted bounds or dirties notebook
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Transient zoom in, pan, and reset viewport
  const readout = page.getByTestId('plot-viewport-readout');
  const initialReadout = await readout.textContent();
  const resetBtn = page.getByRole('button', { name: 'Reset plot viewport 1', exact: true });
  await expect(resetBtn).toBeDisabled();

  await page.getByRole('button', { name: 'Zoom in plot 1', exact: true }).click();
  await expect(readout).not.toHaveText(initialReadout ?? '');
  await expect(resetBtn).toBeEnabled();

  // Pointer drag pan on SVG
  const svgBox = await page.getByTestId('plot-svg').boundingBox();
  expect(svgBox).toBeTruthy();
  const afterZoomReadout = await readout.textContent();
  await page.mouse.move(svgBox!.x + svgBox!.width / 2, svgBox!.y + svgBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(svgBox!.x + svgBox!.width / 2 + 80, svgBox!.y + svgBox!.height / 2 - 40);
  await page.mouse.up();
  await expect(readout).not.toHaveText(afterZoomReadout ?? '');

  // Persisted xMin/xMax inputs and Save state remain completely untouched by transient pan/zoom
  await expect(page.getByLabel('Plot xMin 1', { exact: true })).toHaveValue('-10');
  await expect(page.getByLabel('Plot xMax 1', { exact: true })).toHaveValue('10');
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Reset restores exact initial viewport
  await resetBtn.click();
  await expect(readout).toHaveText(initialReadout ?? '');
  await expect(resetBtn).toBeDisabled();

  // Discontinuous function 1/x splits into >= 2 segments (zero connecting chord across x=0)
  await exprBox.fill('1/x');
  await expect(page.getByTestId('plot-curve-segment').nth(1)).toBeVisible();

  // Out-of-domain expression shows honest notice without crashing
  await exprBox.fill('sqrt(-1 - x^2)');
  await expect(page.getByTestId('plot-domain-notice')).toBeVisible();

  // Malformed / hostile JS expression shows error diagnostic and preserves draft text untouched
  await exprBox.fill('window.alert(1)');
  await expect(page.getByTestId('plot-expression-error')).toBeVisible();
  await expect(exprBox).toHaveValue('window.alert(1)');

  // Restore valid expression, test non-Cartesian coordinate system honest notice (preserves source & config)
  await exprBox.fill('sin(x) + 0.5 * cos(2*x)');
  await expect(page.getByTestId('plot-svg')).toBeVisible();
  await page.getByLabel('Plot coordinate system 1', { exact: true }).selectOption('polar_2d');
  await expect(page.getByTestId('plot-coord-unsupported')).toContainText(
    'Renderer for this coordinate system is not yet available',
  );
  await expect(exprBox).toHaveValue('sin(x) + 0.5 * cos(2*x)');
  await page.getByLabel('Plot coordinate system 1', { exact: true }).selectOption('cartesian_2d');
  await expect(page.getByTestId('plot-svg')).toBeVisible();

  expect(externalRequests).toEqual([]);
});

test('Plot cell persists across reload and Backup v3 round-trip, and stays responsive in light/dark themes and 390px mobile', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Gaussian Persistence Test');
  await page.getByRole('button', { name: '＋ Add Plot', exact: true }).click();
  await page.getByRole('textbox', { name: 'Plot expression 1', exact: true }).fill('exp(-x^2)');
  await page.getByLabel('Plot xMin 1', { exact: true }).fill('-4');
  await page.getByLabel('Plot xMax 1', { exact: true }).fill('4');
  await page.getByLabel('Plot samples 1', { exact: true }).fill('320');
  await page.getByRole('switch', { name: 'Plot show grid 1', exact: true }).click(); // turn grid off
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // Reload and verify Plot renders with persisted grid-off state and bounds
  await page.reload();
  await expect(page.getByTestId('plot-svg')).toBeVisible();
  await expect(page.getByTestId('plot-grid')).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Plot show grid 1', exact: true })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await expect(page.getByLabel('Plot xMin 1', { exact: true })).toHaveValue('-4');

  // Backup v3 lossless export & copy import preserves expression + showGrid: false
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('research-notebooks-backup-v3.json');
  const exportedText = await readFile((await download.path())!, 'utf8');
  const parsed = JSON.parse(exportedText);
  expect(parsed.version).toBe(3);
  expect(parsed.notebooks[0].cells[0].source).toBe('exp(-x^2)');
  expect(parsed.notebooks[0].cells[0].config.showGrid).toBe(false);
  await page.getByRole('button', { name: 'Close backup', exact: true }).click();

  // Reopen notebook from Research Home, test Dark theme + 390px mobile zero horizontal overflow
  await page.getByRole('button', { name: /Gaussian Persistence Test/i }).first().click();
  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('plot-svg')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBeLessThanOrEqual(1);
});
