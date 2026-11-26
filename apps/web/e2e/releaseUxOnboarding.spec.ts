/**
 * NEXT-052 — Release UX, Runtime Onboarding, Mathematical Demo Notebook,
 * Collapsible Plot Config & Code Editor Fidelity Playwright E2E Suite (Mocked Protocol v1).
 *
 * Clearly separate from real Windows live acceptance (`apps/web/scripts/live-lean-acceptance.mjs`).
 */

import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const PAIR_REQ_ID = 'a'.repeat(32);
const SESSION_ID = 'b'.repeat(64);
const CAPABILITY = 'c'.repeat(64);
const HOST_EPOCH = '5203a7593d561cfeae6088ef28b5cdfc';

const PYTHON_RUNTIME = {
  arch: 'windows-x86_64',
  build: '20261026',
  implementation: 'CPython',
  version: '3.13.18',
};

const LEAN_RUNTIME = {
  arch: 'x86_64-w64-windows-gnu',
  build: 'eb6cafb7290e8bd5f2937522d8d804f58f02bafc',
  implementation: 'Lean',
  version: '4.35.0',
};

async function installConfigurableHost(
  page: Page,
  config: {
    pythonMode: 'ready' | 'diagnostic_only' | 'unavailable';
    leanMode: 'ready' | 'diagnostic_only' | 'unavailable';
    cleanupConfirmed?: boolean;
  },
) {
  let prepareCount = 0;

  await page.route('**/host/pair/start', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, request_id: PAIR_REQ_ID, expires_in_ms: 60000 }),
    }),
  );
  await page.route('**/host/pair/claim', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        session_id: SESSION_ID,
        capability: CAPABILITY,
        expires_in_ms: 600000,
      }),
    }),
  );
  await page.route('**/probe', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        protocol_version: 1,
        agent_version: '0.2.0',
        session_id: SESSION_ID,
        lifecycle: 'running',
        capabilities: ['probe', 'status'],
      }),
    }),
  );
  await page.route('**/host/session/revoke', (route) => route.fulfill({ status: 204 }));

  await page.route('**/host/execution/capabilities', (route) => {
    if (config.pythonMode === 'diagnostic_only') {
      return route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'invalid_request' }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        host_epoch: HOST_EPOCH,
        python_available: config.pythonMode === 'ready',
      }),
    });
  });

  await page.route('**/host/execution/lean/capabilities', (route) => {
    if (config.leanMode === 'diagnostic_only') {
      return route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'invalid_request' }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        host_epoch: HOST_EPOCH,
        lean_available: config.leanMode === 'ready',
      }),
    });
  });

  let lastLeanSnap: Record<string, unknown> | null = null;
  await page.route('**/host/execution/lean/prepare', (route) => {
    prepareCount += 1;
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    lastLeanSnap = {
      host_epoch: body.host_epoch,
      request_id: body.request_id,
      notebook_id: body.notebook_id,
      notebook_revision: body.notebook_revision,
      cell_id: body.cell_id,
      source_sha256: body.source_sha256,
    };
    return route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, ...lastLeanSnap, state: 'awaiting_review' }),
    });
  });
  await page.route('**/host/execution/lean/status', (route) => {
    const cleanup = config.cleanupConfirmed ?? true;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        ...lastLeanSnap,
        state: cleanup ? 'completed' : 'failed',
        reason: cleanup ? 'completed' : 'cleanup_unconfirmed',
        runtime: LEAN_RUNTIME,
        exit_code: 0,
        duration_ms: 840,
        stdout: { encoding: 'utf8', data: '' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: cleanup,
        pipes_closed: cleanup,
      }),
    });
  });

  let lastPySnap: Record<string, unknown> | null = null;
  await page.route('**/host/execution/python/prepare', (route) => {
    prepareCount += 1;
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    lastPySnap = {
      host_epoch: body.host_epoch,
      request_id: body.request_id,
      notebook_id: body.notebook_id,
      notebook_revision: body.notebook_revision,
      cell_id: body.cell_id,
      source_sha256: body.source_sha256,
    };
    return route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, ...lastPySnap, state: 'awaiting_review' }),
    });
  });
  await page.route('**/host/execution/python/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        ...lastPySnap,
        state: 'completed',
        reason: 'completed',
        runtime: PYTHON_RUNTIME,
        exit_code: 0,
        duration_ms: 190,
        stdout: { encoding: 'utf8', data: '[1, 4, 9, 16]\r\n30\r\n' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: true,
        pipes_closed: true,
      }),
    }),
  );

  return { getPrepareCount: () => prepareCount };
}

test('runtime onboarding & dashboard distinguish disconnected, diagnostic-only, independent Python/Lean readiness, never fabricate versions, and keep capabilities private', async ({
  page,
  baseURL,
}) => {
  test.skip(
    new URL(baseURL!).origin !== 'http://127.0.0.1:5173',
    'Local agent pairing enforces exact http://127.0.0.1:5173 loopback origin.',
  );

  const hostCfg: {
    pythonMode: 'ready' | 'diagnostic_only' | 'unavailable';
    leanMode: 'ready' | 'diagnostic_only' | 'unavailable';
    cleanupConfirmed: boolean;
  } = {
    pythonMode: 'diagnostic_only',
    leanMode: 'diagnostic_only',
    cleanupConfirmed: true,
  };
  await installConfigurableHost(page, hostCfg);

  await page.goto('/');

  // 1. Disconnected state: no fabricated runtime versions, no fake Install/Download/Start/Repair buttons
  await page.getByRole('button', { name: /^Local agent ·/ }).click();
  await expect(page.getByTestId('runtime-host-badge')).toHaveText('Disconnected');
  await expect(page.getByTestId('runtime-observed-python')).toHaveText('Not yet observed');
  await expect(page.getByTestId('runtime-observed-lean')).toHaveText('Not yet observed');
  await expect(
    page.locator('dialog.agent-connection').getByRole('button', {
      name: /install|download|start runtime|repair/i,
    }),
  ).toHaveCount(0);

  // 2. Connect to diagnostic-only host
  await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
  await expect(page.getByTestId('runtime-host-badge')).toHaveText('Diagnostic-only host', {
    timeout: 8000,
  });
  await expect(page.getByTestId('runtime-badge-python')).toHaveText('Diagnostic-only host');
  await expect(page.getByTestId('runtime-badge-lean')).toHaveText('Diagnostic-only host');

  // Verify raw session capability never appears anywhere in DOM
  const domHtml = await page.content();
  expect(domHtml).not.toContain(CAPABILITY);

  // 3. Switch mock to independent Python ready + Lean unavailable, click Check status
  hostCfg.pythonMode = 'ready';
  hostCfg.leanMode = 'unavailable';
  await page.getByRole('button', { name: 'Check status', exact: true }).click();
  await expect(page.getByTestId('runtime-host-badge')).toHaveText('Experimental execution host', {
    timeout: 6000,
  });
  await expect(page.getByTestId('runtime-badge-python')).toHaveText('Python ready');
  await expect(page.getByTestId('runtime-badge-lean')).toHaveText('Lean unavailable');
  // Still never fabricates CPython 3.13.18 before an actual run completes!
  await expect(page.getByTestId('runtime-observed-python')).toHaveText('Not yet observed');
  await page.getByRole('button', { name: 'Close connection', exact: true }).click();

  // 4. Verify Global Settings -> Local Environment Runtime Dashboard mirrors independent readiness
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByTestId('settings-runtime-host-badge')).toContainText(
    'Experimental execution host',
  );
  await expect(page.getByTestId('settings-runtime-python')).toContainText('Python ready');
  await expect(page.getByTestId('settings-runtime-lean')).toContainText('Lean unavailable');
});

test('creates collision-safe four-cell mathematical demo notebook without auto-execution, supports collapsible plot settings, compact details, code editor Unicode/keyboard fidelity, Backup v3, and dark/mobile layout', async ({
  page,
  baseURL,
}) => {
  test.skip(
    new URL(baseURL!).origin !== 'http://127.0.0.1:5173',
    'Local agent pairing enforces exact http://127.0.0.1:5173 loopback origin.',
  );

  const externalRequests: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (new URL(url).origin === baseURL) return route.continue();
    externalRequests.push(url);
    return route.abort();
  });

  const host = await installConfigurableHost(page, {
    pythonMode: 'ready',
    leanMode: 'ready',
  });

  await page.goto('/');

  // Pair first so we prove creating the demo notebook NEVER auto-executes even when host is ready
  await page.getByRole('button', { name: /^Local agent ·/ }).click();
  await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
  await expect(page.getByTestId('runtime-badge-python')).toHaveText('Python ready', { timeout: 8000 });
  await expect(page.getByTestId('runtime-badge-lean')).toHaveText('Lean ready', { timeout: 8000 });
  await page.getByRole('button', { name: 'Close connection', exact: true }).click();

  // 1. Create Demo Notebook explicitly from Research Home
  await page.getByTestId('create-demo-notebook-btn').click();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(
    'Sum of Squares — A Mathematical Exploration',
  );
  await expect(page.getByRole('status').first()).toContainText('Saved locally');
  await expect(page.locator('.katex').first()).toBeVisible();
  await expect(page.getByTestId('plot-svg')).toBeVisible();
  await expect(page.getByTestId('plot-curve-segment').first()).toBeVisible();
  await expect(page.getByTestId('code-editor-python')).toBeVisible();
  await expect(page.getByTestId('code-editor-lean')).toBeVisible();
  // Zero automatic execution on demo creation!
  expect(host.getPrepareCount()).toBe(0);

  // 2. Collapsible Plot Settings stays transient and does NOT dirty the saved notebook
  const plotToggle = page.locator('[data-testid^="plot-config-toggle-"]').first();
  await expect(plotToggle).toHaveAttribute('aria-expanded', 'true');
  await plotToggle.click();
  await expect(plotToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('status').first()).toContainText('Saved locally');
  await expect(page.getByRole('button', { name: 'Save notebook', exact: true })).toBeDisabled();
  await plotToggle.click();
  await expect(plotToggle).toHaveAttribute('aria-expanded', 'true');

  // 3. Manual Python & Lean runs show concise runtime identity prominently and expandable details
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-output-state')).toHaveText('Completed', { timeout: 6000 });
  await expect(page.getByTestId('python-runtime-summary')).toHaveText('CPython 3.13.18');
  await expect(page.getByTestId('python-stdout')).toContainText('[1, 4, 9, 16]');
  const pyDetails = page.getByTestId('python-runtime-details');
  await expect(pyDetails).not.toHaveAttribute('open', '');
  await pyDetails.locator('summary').click();
  await expect(pyDetails).toHaveAttribute('open', '');
  await expect(page.getByTestId('python-cleanup-state')).toContainText(
    'Cleanup confirmed · Pipes closed',
  );

  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-output-state')).toHaveText('Accepted by Lean', {
    timeout: 6000,
  });
  await expect(page.getByTestId('lean-runtime-summary')).toHaveText('Lean 4.35.0');
  await expect(page.getByTestId('lean-certification-disclaimer')).toBeVisible();

  // 4. Code Editor Unicode preservation, keyboard auto-indent, and non-trapping Tab focus
  const leanBox = page.getByRole('textbox', { name: 'Lean 4 source 4', exact: true });
  await leanBox.click();
  await leanBox.fill('theorem u (P Q : Prop) (h : P → Q) : P → Q := by');
  await leanBox.press('Enter');
  await page.keyboard.type('exact h');
  await expect(leanBox).toHaveValue(
    'theorem u (P Q : Prop) (h : P → Q) : P → Q := by\n  exact h',
  );
  // Tab must move focus out of editor (WCAG 2.1.2 no keyboard trap)
  await leanBox.press('Tab');
  const activeTag = await page.evaluate(() => document.activeElement?.tagName);
  expect(activeTag).not.toBe('TEXTAREA');

  // Save edited demo notebook
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // 5. Repeated demo creation creates independent collision-safe "(2)" notebook & exports Backup v3
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByTestId('create-demo-notebook-btn').click();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(
    'Sum of Squares — A Mathematical Exploration (2)',
  );
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click(),
  ]);
  const backupJson = await readFile((await download.path())!, 'utf8');
  const parsed = JSON.parse(backupJson);
  expect(parsed.version).toBe(3);
  expect(parsed.notebooks).toHaveLength(2);
  expect(backupJson).not.toContain('[1, 4, 9, 16]');
  expect(backupJson).not.toContain(CAPABILITY);
  await page.getByRole('button', { name: 'Close backup', exact: true }).click();

  // 6. Dark theme + 390px mobile zero horizontal overflow on demo notebook
  await page.getByRole('button', { name: /Sum of Squares — A Mathematical Exploration \(2\)/i }).first().click();
  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBeLessThanOrEqual(1);
  expect(externalRequests).toEqual([]);
});

test('RELEASE-01C-WEB Research Home getting-started card, GUI-first Host Manager guidance, and offline Help & About dialog', async ({
  page,
  baseURL,
}) => {
  const externalRequests: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (new URL(url).origin === baseURL) return route.continue();
    externalRequests.push(url);
    return route.abort();
  });

  await page.goto('/');

  // 1. Compact non-blocking first-run getting started card is visible without auto-creating notebooks
  const homeCard = page.getByTestId('home-getting-started-card');
  await expect(homeCard).toBeVisible();
  await expect(homeCard).toContainText('Sigmath Host Manager');
  await expect(homeCard).toContainText('Setup Runtimes...');
  await expect(page.getByText('No local notebooks yet')).toBeVisible();

  // 2. Local runtime setup opens Local Agent dialog with GUI-first Host Manager & Provisioner guidance
  await homeCard.getByRole('button', { name: 'Local runtime setup', exact: true }).click();
  const agentDialog = page.locator('dialog.agent-connection');
  await expect(agentDialog).toBeVisible();
  await agentDialog.locator('summary', { hasText: /Setup & troubleshooting/ }).click();
  const guidance = page.getByTestId('runtime-onboarding-guidance');
  await expect(guidance).toContainText('Sigmath Host Manager');
  await expect(guidance).toContainText('Sigmath Runtime Provisioner');
  await expect(guidance).toContainText('Experimental execution (Python / Lean)');
  await expect(page.getByTestId('runtime-dev-cli-notes')).toBeVisible();
  await agentDialog.getByRole('button', { name: 'Close connection', exact: true }).click();

  // 3. Help & Documentation opens Help & About with built-in offline guide and safe offline fallback
  await homeCard.getByRole('button', { name: 'Help & Documentation', exact: true }).click();
  const helpDialog = page.getByTestId('help-about-dialog');
  await expect(helpDialog).toBeVisible();
  await expect(helpDialog).toContainText('Windows x64 Preview');
  await expect(helpDialog).toContainText('Sigmath Host Manager');
  await expect(page.getByTestId('help-offline-fallback')).toBeVisible();
  await helpDialog.getByRole('button', { name: 'Close help', exact: true }).click();
  await expect(helpDialog).not.toBeVisible();

  // 4. Also reachable from Global Sidebar -> Help & About and clean at 360px mobile
  await page.locator('#sigmath-sidebar').getByRole('button', { name: 'Help & About', exact: true }).click();
  await expect(helpDialog).toBeVisible();
  await helpDialog.getByRole('button', { name: 'Close help', exact: true }).click();

  await page.setViewportSize({ width: 360, height: 800 });
  await page.waitForTimeout(120);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBeLessThanOrEqual(1);
  expect(externalRequests).toEqual([]);
});
