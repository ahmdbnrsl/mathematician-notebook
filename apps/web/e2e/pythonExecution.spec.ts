/**
 * PYTHON-EXEC-02B — Mocked Protocol v1 Playwright E2E Suite.
 *
 * NOTE: These tests verify the frontend Python execution interface against mocked
 * same-origin protocol fixtures (`PYTHON-EXEC-02 / Protocol v1`). They do NOT
 * constitute real Windows browser-to-CPython end-to-end verification (which requires
 * Astra's merged native PYTHON-EXEC-02A host).
 */

import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const PAIR_REQ_ID = 'a'.repeat(32);
const SESSION_ID = 'b'.repeat(64);
const CAPABILITY = 'c'.repeat(64);
const HOST_EPOCH = '825805c07dce70b1173c5b723ea45e2a';
const NATIVE_RUNTIME = {
  arch: 'windows-x86_64',
  build: '20261026',
  implementation: 'CPython',
  version: '3.13.18',
};

interface MockHostController {
  capabilitiesMode: 'ready' | 'diagnostic_only' | 'runtime_unavailable';
  statusSequence: Array<
    (req: {
      host_epoch: string;
      request_id: string;
      notebook_id: string;
      notebook_revision: number;
      cell_id: string;
      source_sha256: string;
    }) => { status?: number; body: Record<string, unknown> }
  >;
  cancelHandler?: (req: {
    host_epoch: string;
    request_id: string;
    notebook_id: string;
    notebook_revision: number;
    cell_id: string;
    source_sha256: string;
  }) => { status?: number; body: Record<string, unknown> };
  lastPrepared: Record<string, unknown> | null;
  prepareCount: number;
  capabilityCount: number;
  disconnectNextStatus: boolean;
}

async function installMockExecutionHost(page: Page): Promise<MockHostController> {
  const ctrl: MockHostController = {
    capabilitiesMode: 'ready',
    statusSequence: [],
    lastPrepared: null,
    prepareCount: 0,
    capabilityCount: 0,
    disconnectNextStatus: false,
  };

  let activeSnapshot: {
    host_epoch: string;
    request_id: string;
    notebook_id: string;
    notebook_revision: number;
    cell_id: string;
    source_sha256: string;
  } | null = null;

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
    ctrl.capabilityCount += 1;
    const capHeader = route.request().headers()['x-session-capability'];
    if (capHeader !== CAPABILITY) {
      return route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unauthorized' }),
      });
    }
    if (ctrl.capabilitiesMode === 'diagnostic_only') {
      return route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'invalid_request' }),
      });
    }
    if (ctrl.capabilitiesMode === 'runtime_unavailable') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: 1,
          host_epoch: HOST_EPOCH,
          python_available: false,
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        host_epoch: HOST_EPOCH,
        python_available: true,
      }),
    });
  });

  await page.route('**/host/execution/python/prepare', (route) => {
    ctrl.prepareCount += 1;
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    ctrl.lastPrepared = body;
    activeSnapshot = {
      host_epoch: String(body.host_epoch),
      request_id: String(body.request_id),
      notebook_id: String(body.notebook_id),
      notebook_revision: Number(body.notebook_revision),
      cell_id: String(body.cell_id),
      source_sha256: String(body.source_sha256),
    };
    return route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        ...activeSnapshot,
        state: 'awaiting_review',
      }),
    });
  });

  await page.route('**/host/execution/python/status', (route) => {
    if (ctrl.disconnectNextStatus) {
      return route.abort('connectionreset');
    }
    if (!activeSnapshot) {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unknown_request' }),
      });
    }
    const nextStep = ctrl.statusSequence.shift();
    if (!nextStep) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: 1,
          ...activeSnapshot,
          state: 'running',
        }),
      });
    }
    const res = nextStep(activeSnapshot);
    return route.fulfill({
      status: res.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(res.body),
    });
  });

  await page.route('**/host/execution/python/cancel', (route) => {
    if (!activeSnapshot) {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unknown_request' }),
      });
    }
    if (ctrl.cancelHandler) {
      const res = ctrl.cancelHandler(activeSnapshot);
      return route.fulfill({
        status: res.status ?? 200,
        contentType: 'application/json',
        body: JSON.stringify(res.body),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 1,
        ...activeSnapshot,
        state: 'cancel_requested',
      }),
    });
  });

  return ctrl;
}

async function pairLocalAgentFromHome(page: Page) {
  await page.getByRole('button', { name: /^Local agent ·/ }).click();
  await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
  await expect(page.getByTestId('agent-state')).toContainText('Agent connected', { timeout: 8000 });
  await page.getByRole('button', { name: 'Close connection', exact: true }).click();
}

test('manual Python Run lifecycle, exact UTF-8 SHA-256 correlation, plain-text XSS safety, hex binary output, Backup v3 exclusion, and zero cloud transmission', async ({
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

  const mockHost = await installMockExecutionHost(page);

  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Python Exec 02B Verification');
  await page.getByRole('button', { name: '＋ Add Python', exact: true }).click();

  const source = 'a = 10\nb = 20\nprint(a + b)';
  const expectedSha = createHash('sha256').update(Buffer.from(source, 'utf8')).digest('hex');
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill(source);

  // Before pairing: Run is disabled, truthful notice visible, ZERO auto-execution
  await expect(page.getByTestId('python-run-btn')).toBeDisabled();
  await expect(page.getByTestId('cell-runtime-status')).toContainText('Python runtime not connected');
  expect(mockHost.prepareCount).toBe(0);

  // Save notebook, pair Local Agent from Research Home, then resume notebook
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await pairLocalAgentFromHome(page);
  await page.getByRole('button', { name: /Python Exec 02B Verification/i }).first().click();

  // After capability discovery: Run enabled, ZERO automatic prepare calls!
  await expect(page.getByTestId('python-host-status')).toContainText('Local host ready');
  await expect(page.getByTestId('python-run-btn')).toBeEnabled();
  await expect(page.getByTestId('cell-runtime-status')).toContainText(
    'Manual Run submits this exact saved snapshot for native Windows review',
  );
  expect(mockHost.prepareCount).toBe(0);

  // Queue mocked lifecycle: running -> completed with XSS-looking stdout + binary hex stderr
  mockHost.statusSequence.push(
    (snap) => ({
      body: { version: 1, ...snap, state: 'running' },
    }),
    (snap) => ({
      body: {
        version: 1,
        ...snap,
        state: 'completed',
        reason: 'completed',
        runtime: NATIVE_RUNTIME,
        exit_code: 0,
        duration_ms: 41,
        stdout: {
          encoding: 'utf8',
          data: '30\r\n<img src=x onerror="window.__pyXss=1"><script>window.__pyXss=1</script>',
        },
        stderr: { encoding: 'hex', data: 'ff00' },
        cleanup_confirmed: true,
        pipes_closed: true,
      },
    }),
  );

  // Deliberate manual Run click
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-output-state')).toHaveText('Completed', { timeout: 6000 });

  // Verify exact prepare correlation & SHA-256
  expect(mockHost.prepareCount).toBe(1);
  expect(mockHost.lastPrepared?.version).toBe(1);
  expect(mockHost.lastPrepared?.host_epoch).toBe(HOST_EPOCH);
  expect(mockHost.lastPrepared?.source).toBe(source);
  expect(mockHost.lastPrepared?.source_sha256).toBe(expectedSha);

  // Verify stdout/stderr rendered strictly as plain text with zero XSS execution + binary hex badge
  await expect(page.getByTestId('python-stdout')).toContainText('30');
  await expect(page.getByTestId('python-stdout')).toContainText('<img src=x onerror=');
  await expect(page.getByTestId('python-stderr-encoding')).toContainText('Binary (hex · 2 B)');
  await expect(page.getByTestId('python-stderr')).toContainText('ff 00');
  await expect(page.getByTestId('python-exit-code')).toHaveText('Exit 0');
  await expect(page.getByTestId('python-duration')).toHaveText('41 ms total (incl. review)');
  await expect(page.getByTestId('python-runtime-identity')).toContainText('CPython 3.13.18+20261026');
  await expect(page.getByTestId('python-cleanup-state')).toContainText(
    'Cleanup confirmed · Pipes closed',
  );
  const xssTriggered = await page.evaluate(
    () => (window as unknown as { __pyXss?: number }).__pyXss,
  );
  expect(xssTriggered).toBeUndefined();
  await expect(page.getByTestId('python-stdout').locator('img, script')).toHaveCount(0);

  // Collapse & expand output, then edit source -> output immediately becomes Stale result!
  await page.getByTestId('python-toggle-output-btn').click();
  await expect(page.getByTestId('python-stdout')).toHaveCount(0);
  await page.getByTestId('python-toggle-output-btn').click();
  await expect(page.getByTestId('python-stdout')).toBeVisible();

  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('print(999)');
  await expect(page.getByTestId('python-stale-badge')).toBeVisible();
  await expect(page.getByTestId('python-stale-banner')).toContainText(
    'Python cell source was edited after submission',
  );
  // Unsaved edit also blocks Run until saved
  await expect(page.getByTestId('python-run-btn')).toBeDisabled();

  // Save & export Backup v3 -> ZERO execution outputs or runtime fields persisted!
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click(),
  ]);
  const backupJson = await readFile((await download.path())!, 'utf8');
  expect(backupJson).not.toContain('__pyXss');
  expect(backupJson).not.toContain(HOST_EPOCH);
  expect(backupJson).not.toContain('stdout');
  expect(backupJson).not.toContain(CAPABILITY);

  expect(externalRequests).toEqual([]);
});

test('handles python_error, cancellation requested vs confirmed, mismatched responses, disconnect during run, diagnostic-only host, and responsive light/dark 390px layout', async ({
  page,
  baseURL,
}) => {
  test.skip(
    new URL(baseURL!).origin !== 'http://127.0.0.1:5173',
    'Local agent pairing enforces exact http://127.0.0.1:5173 loopback origin.',
  );

  const mockHost = await installMockExecutionHost(page);

  await page.goto('/');
  await pairLocalAgentFromHome(page);

  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Python Edge Cases');
  await page.getByRole('button', { name: '＋ Add Python', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('raise ValueError("boom")');
  await page.getByRole('button', { name: 'Add Lean 4 cell after 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lean 4 source 2', exact: true }).fill('theorem t : True := trivial');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // On a Python-only host, Lean 4 has ZERO Run buttons and Check Proof remains disabled
  await expect(
    page.locator('[data-cell-kind="lean"]').getByRole('button', { name: /\brun\b/i }),
  ).toHaveCount(0);
  await expect(page.getByTestId('lean-check-btn')).toBeDisabled();
  await expect(page.locator('[data-cell-kind="lean"]')).toContainText(
    /Diagnostic-only local host|Lean proof checker not connected/,
  );

  // 1. Python error outcome
  mockHost.statusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'python_error',
      reason: 'python_error',
      runtime: NATIVE_RUNTIME,
      exit_code: 1,
      duration_ms: 28,
      stdout: { encoding: 'utf8', data: '' },
      stderr: { encoding: 'utf8', data: 'ValueError: boom\n' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-output-state')).toHaveText('Python error', { timeout: 6000 });
  await expect(page.getByTestId('python-stderr')).toContainText('ValueError: boom');
  await expect(page.getByTestId('python-exit-code')).toHaveText('Exit 1');

  // 2. Cancellation requested vs confirmed
  mockHost.statusSequence.push(
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({
      body: {
        version: 1,
        ...snap,
        state: 'cancelled',
        reason: 'cancelled',
        runtime: NATIVE_RUNTIME,
        exit_code: null,
        duration_ms: 430,
        stdout: { encoding: 'utf8', data: '' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: true,
        pipes_closed: true,
      },
    }),
  );
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-cancel-btn')).toBeVisible();
  await page.getByTestId('python-cancel-btn').click();
  await expect(page.getByTestId('python-lifecycle-badge')).toHaveText(
    /Cancellation requested|Cancelled/,
  );
  await expect(page.getByTestId('python-output-state')).toHaveText('Cancelled', { timeout: 8000 });

  // 3. Foreign host_epoch mismatch rejected cleanly (never attaches forged stdout)
  mockHost.statusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      host_epoch: '9'.repeat(32),
      state: 'completed',
      reason: 'completed',
      runtime: NATIVE_RUNTIME,
      exit_code: 0,
      duration_ms: 10,
      stdout: { encoding: 'utf8', data: 'FORGED_OUTPUT' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-lifecycle-badge')).toHaveText('Failed', { timeout: 6000 });
  await expect(page.getByTestId('python-lifecycle-banner')).toContainText(/correlation/i);
  await expect(page.getByText('FORGED_OUTPUT')).toHaveCount(0);

  // 4. Disconnect during active execution -> Host disconnected (termination unconfirmed)
  mockHost.disconnectNextStatus = true;
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-lifecycle-badge')).toHaveText('Host disconnected', {
    timeout: 8000,
  });
  await expect(page.getByTestId('python-lifecycle-banner')).toContainText(/unconfirmed/i);
  mockHost.disconnectNextStatus = false;

  // 5. Dark theme + 390px mobile zero horizontal overflow
  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBeLessThanOrEqual(1);

  // 6. Diagnostic-only host reports honest reason and keeps Run disabled
  await page.setViewportSize({ width: 1440, height: 900 });
  mockHost.capabilitiesMode = 'diagnostic_only';
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: /^Local agent ·/ }).click();
  await page.getByRole('button', { name: 'Disconnect agent', exact: true }).click();
  await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
  await expect(page.getByTestId('agent-state')).toContainText('Agent connected', { timeout: 8000 });
  await page.getByRole('button', { name: 'Close connection', exact: true }).click();
  await page.getByRole('button', { name: /Python Edge Cases/i }).first().click();

  await expect(page.getByTestId('python-host-status')).toContainText('Diagnostic-only host');
  await expect(page.getByTestId('python-run-btn')).toBeDisabled();
});

test('handles denied, timed_out, output_limit, incoming data-edge guard, notebook switch isolation, and cell deletion cleanup', async ({
  page,
  baseURL,
}) => {
  test.skip(
    new URL(baseURL!).origin !== 'http://127.0.0.1:5173',
    'Local agent pairing enforces exact http://127.0.0.1:5173 loopback origin.',
  );

  const mockHost = await installMockExecutionHost(page);

  await page.goto('/');
  await pairLocalAgentFromHome(page);

  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Python Limits And Isolation');
  await page.getByRole('button', { name: '＋ Add Python', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('print("limit-check")');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // 1. Denied during native host review (nullable runtime & cleanup before dispatch)
  mockHost.statusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'denied',
      reason: 'not_approved',
      runtime: null,
      exit_code: null,
      duration_ms: 120,
      stdout: { encoding: 'utf8', data: '' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: null,
      pipes_closed: null,
    },
  }));
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-output-state')).toHaveText('Denied', { timeout: 6000 });
  await expect(page.getByTestId('python-termination-detail')).toContainText('declined');

  // 1b. Pending native review expired (cancelled with reason: review_expired)
  mockHost.statusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'cancelled',
      reason: 'review_expired',
      runtime: null,
      exit_code: null,
      duration_ms: 60010,
      stdout: { encoding: 'utf8', data: '' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: null,
      pipes_closed: null,
    },
  }));
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-output-state')).toHaveText('Cancelled', { timeout: 6000 });
  await expect(page.getByTestId('python-termination-detail')).toContainText('expired');

  // 2. Timed out
  mockHost.statusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'timed_out',
      reason: 'timed_out',
      runtime: NATIVE_RUNTIME,
      exit_code: null,
      duration_ms: 5020,
      stdout: { encoding: 'utf8', data: 'partial stdout before timeout\n' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-output-state')).toHaveText('Timed out', { timeout: 6000 });
  await expect(page.getByTestId('python-stdout')).toContainText('partial stdout before timeout');

  // 3. Output limit
  mockHost.statusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'output_limit',
      reason: 'output_limit',
      runtime: NATIVE_RUNTIME,
      exit_code: null,
      duration_ms: 54,
      stdout: { encoding: 'utf8', data: 'truncated stream sample' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('python-output-state')).toHaveText('Output limit', {
    timeout: 6000,
  });

  // 4. Switching to a second notebook never leaks output from the first notebook
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Second Python Notebook');
  await page.getByRole('button', { name: '＋ Add Python', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('print("notebook-2")');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');
  await expect(page.getByTestId('python-output-panel')).toHaveCount(0);

  // 5. Adding an upstream Markdown cell + incoming data dependency blocks Run
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill('# Upstream input');
  await page.getByRole('button', { name: 'Toggle dependency inspector', exact: true }).click();
  const inspector = page.locator('#dependency-inspector-panel');
  await expect(inspector).toBeVisible();
  const sourceSelect = inspector.locator('#inspector-data-source');
  const targetSelect = inspector.locator('#inspector-data-target');
  const depOptions = await sourceSelect.locator('option').evaluateAll((els) =>
    els.map((el) => ({ value: (el as HTMLOptionElement).value, text: el.textContent ?? '' })),
  );
  const upstreamOption = depOptions.find((o) => o.text.includes('Upstream input'));
  const pythonOption = depOptions.find((o) => o.text.includes('notebook-2'));
  expect(upstreamOption).toBeTruthy();
  expect(pythonOption).toBeTruthy();
  await sourceSelect.selectOption(upstreamOption!.value);
  await targetSelect.selectOption(pythonOption!.value);
  await inspector.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(inspector).toContainText('Linked data dependency');
  await page.getByRole('button', { name: 'Toggle dependency inspector', exact: true }).click();
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  await expect(page.getByTestId('python-run-btn')).toBeDisabled();
  await expect(page.getByTestId('cell-runtime-status')).toContainText(
    'Standalone Python cells only',
  );

  // 6. Returning to first notebook retains its transient output, and deleting the cell clears it
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: /Python Limits And Isolation/i }).first().click();
  await expect(page.getByTestId('python-output-panel')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete cell 1', exact: true }).click();
  await expect(page.getByTestId('python-output-panel')).toHaveCount(0);
});
