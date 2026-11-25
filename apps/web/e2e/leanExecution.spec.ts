/**
 * LEAN-EXEC-01B — Mocked Protocol v1 Playwright E2E Suite.
 *
 * NOTE: These tests verify the frontend Lean 4 checking & diagnostics interface against
 * mocked same-origin protocol fixtures (`LEAN-EXEC-01 / Protocol v1`, aligned with
 * captured native fixtures from ASTRA-0002 / ASTRA-0003). They do NOT constitute live
 * Windows browser-to-Lean end-to-end verification (which runs after LEAN-EXEC-01A merges).
 */

import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const PAIR_REQ_ID = 'a'.repeat(32);
const SESSION_ID = 'b'.repeat(64);
const CAPABILITY = 'c'.repeat(64);
const HOST_EPOCH = '5203a7593d561cfeae6088ef28b5cdfc';
const LEAN_RUNTIME = {
  arch: 'x86_64-w64-windows-gnu',
  build: 'eb6cafb7290e8bd5f2937522d8d804f58f02bafc',
  implementation: 'Lean',
  version: '4.35.0',
};
const PYTHON_RUNTIME = {
  arch: 'windows-x86_64',
  build: '20261026',
  implementation: 'CPython',
  version: '3.13.18',
};

interface Snap {
  host_epoch: string;
  request_id: string;
  notebook_id: string;
  notebook_revision: number;
  cell_id: string;
  source_sha256: string;
}

interface MockDualHostController {
  leanMode: 'ready' | 'diagnostic_only' | 'runtime_unavailable';
  pythonMode: 'ready' | 'diagnostic_only';
  leanStatusSequence: Array<(req: Snap) => { status?: number; body: Record<string, unknown> }>;
  pythonStatusSequence: Array<(req: Snap) => { status?: number; body: Record<string, unknown> }>;
  lastLeanPrepared: Record<string, unknown> | null;
  leanPrepareCount: number;
  pythonPrepareCount: number;
  disconnectNextLeanStatus: boolean;
}

async function installMockDualHost(page: Page): Promise<MockDualHostController> {
  const ctrl: MockDualHostController = {
    leanMode: 'ready',
    pythonMode: 'ready',
    leanStatusSequence: [],
    pythonStatusSequence: [],
    lastLeanPrepared: null,
    leanPrepareCount: 0,
    pythonPrepareCount: 0,
    disconnectNextLeanStatus: false,
  };

  let activeLean: Snap | null = null;
  let activePython: Snap | null = null;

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

  // Python endpoints
  await page.route('**/host/execution/capabilities', (route) => {
    if (ctrl.pythonMode === 'diagnostic_only') {
      return route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'invalid_request' }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, host_epoch: HOST_EPOCH, python_available: true }),
    });
  });

  await page.route('**/host/execution/python/prepare', (route) => {
    ctrl.pythonPrepareCount += 1;
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    activePython = {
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
      body: JSON.stringify({ version: 1, ...activePython, state: 'awaiting_review' }),
    });
  });

  await page.route('**/host/execution/python/status', (route) => {
    if (!activePython) {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unknown_request' }),
      });
    }
    const next = ctrl.pythonStatusSequence.shift();
    if (!next) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, ...activePython, state: 'running' }),
      });
    }
    const res = next(activePython);
    return route.fulfill({
      status: res.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(res.body),
    });
  });

  await page.route('**/host/execution/python/cancel', (route) => {
    if (!activePython) {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unknown_request' }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, ...activePython, state: 'cancel_requested' }),
    });
  });

  // Lean endpoints
  await page.route('**/host/execution/lean/capabilities', (route) => {
    const capHeader = route.request().headers()['x-session-capability'];
    if (capHeader !== CAPABILITY) {
      return route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unauthorized' }),
      });
    }
    if (ctrl.leanMode === 'diagnostic_only') {
      return route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'invalid_request' }),
      });
    }
    if (ctrl.leanMode === 'runtime_unavailable') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, host_epoch: HOST_EPOCH, lean_available: false }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, host_epoch: HOST_EPOCH, lean_available: true }),
    });
  });

  await page.route('**/host/execution/lean/prepare', (route) => {
    ctrl.leanPrepareCount += 1;
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    ctrl.lastLeanPrepared = body;
    activeLean = {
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
      body: JSON.stringify({ version: 1, ...activeLean, state: 'awaiting_review' }),
    });
  });

  await page.route('**/host/execution/lean/status', (route) => {
    if (ctrl.disconnectNextLeanStatus) {
      return route.abort('connectionreset');
    }
    if (!activeLean) {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unknown_request' }),
      });
    }
    const next = ctrl.leanStatusSequence.shift();
    if (!next) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, ...activeLean, state: 'running' }),
      });
    }
    const res = next(activeLean);
    return route.fulfill({
      status: res.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(res.body),
    });
  });

  await page.route('**/host/execution/lean/cancel', (route) => {
    if (!activeLean) {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ version: 1, code: 'unknown_request' }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, ...activeLean, state: 'cancel_requested' }),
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

test('manual Lean Check Proof lifecycle, honest mathematical semantics, warning/error diagnostics, untrusted plain-text fallback, stale detection, Backup v3 exclusion, and zero cloud traffic', async ({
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

  const mockHost = await installMockDualHost(page);

  await page.goto('/');
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Lean Exec 01B Verification');
  await page.getByRole('button', { name: '＋ Add Lean 4', exact: true }).click();

  const modusSource =
    'theorem modus_ponens (P Q : Prop)\n    (h₁ : P → Q) (h₂ : P) : Q := by\n  exact h₁ h₂';
  const expectedSha = createHash('sha256').update(Buffer.from(modusSource, 'utf8')).digest('hex');
  await page.getByRole('textbox', { name: 'Lean 4 source 1', exact: true }).fill(modusSource);

  // Before pairing: Check Proof disabled, zero automatic prepare calls
  await expect(page.getByTestId('lean-check-btn')).toBeDisabled();
  await expect(page.getByTestId('cell-runtime-status')).toContainText(
    'Lean proof checker not connected',
  );
  expect(mockHost.leanPrepareCount).toBe(0);

  // Save notebook, pair Local Agent, reopen notebook
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await pairLocalAgentFromHome(page);
  await page.getByRole('button', { name: /Lean Exec 01B Verification/i }).first().click();

  await expect(page.getByTestId('lean-host-status')).toContainText('Local Lean host ready');
  await expect(page.getByTestId('lean-check-btn')).toBeEnabled();
  expect(mockHost.leanPrepareCount).toBe(0);

  // 1. Accepted by Lean (zero warnings, honest non-certification disclaimer)
  mockHost.leanStatusSequence.push(
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({
      body: {
        version: 1,
        ...snap,
        state: 'completed',
        reason: 'completed',
        runtime: LEAN_RUNTIME,
        exit_code: 0,
        duration_ms: 1251,
        stdout: { encoding: 'utf8', data: '' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: true,
        pipes_closed: true,
      },
    }),
  );

  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-output-state')).toHaveText('Accepted by Lean', {
    timeout: 6000,
  });
  expect(mockHost.leanPrepareCount).toBe(1);
  expect(mockHost.lastLeanPrepared?.source_sha256).toBe(expectedSha);
  await expect(page.getByTestId('lean-exit-code')).toHaveText('Exit 0');
  await expect(page.getByTestId('lean-duration')).toHaveText('1.25 s total (incl. review)');
  await expect(page.getByTestId('lean-runtime-identity')).toContainText('Lean 4.35.0+eb6cafb7');
  await expect(page.getByTestId('lean-cleanup-state')).toContainText(
    'Cleanup confirmed · Pipes closed',
  );
  await expect(page.getByTestId('lean-certification-disclaimer')).toContainText(
    'does not establish theorem-level proof certification',
  );
  await expect(page.locator('[data-cell-kind="lean"]')).not.toContainText(/Verified theorem|Fully proven/i);

  // 2. Sorry warning -> Accepted with warnings + validated location + XSS-safe plain text + raw fallback
  const sorryDiag = JSON.stringify({
    caption: '',
    data: 'declaration uses `sorry` <img src=x onerror="window.__leanXss=1">',
    endPos: { column: 7, line: 1 },
    fileName: 'Cell.lean',
    isSilent: false,
    keepFullRange: false,
    kind: 'hasSorry',
    pos: { column: 0, line: 1 },
    severity: 'warning',
  });
  mockHost.leanStatusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'completed',
      reason: 'completed',
      runtime: LEAN_RUNTIME,
      exit_code: 0,
      duration_ms: 910,
      stdout: { encoding: 'utf8', data: `${sorryDiag}\nnon-json diagnostic fallback line\n` },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-output-state')).toHaveText('Accepted with warnings', {
    timeout: 6000,
  });
  await expect(page.getByTestId('lean-diagnostic-warning')).toContainText('declaration uses `sorry`');
  await expect(page.getByTestId('lean-diagnostic-location')).toContainText('Line 1, Col 0');
  await expect(page.getByTestId('lean-stdout')).toContainText('non-json diagnostic fallback line');
  const xss = await page.evaluate(() => (window as unknown as { __leanXss?: number }).__leanXss);
  expect(xss).toBeUndefined();
  await expect(page.getByTestId('lean-diagnostics-list').locator('img, script')).toHaveCount(0);

  // 3. Invalid proof -> Lean error with validated error diagnostic
  const errorDiag = JSON.stringify({
    caption: '',
    data: 'Tactic `rfl` failed: Expected the goal to be a binary relation',
    endPos: { column: 15, line: 3 },
    fileName: 'Cell.lean',
    isSilent: false,
    keepFullRange: false,
    kind: '[anonymous]',
    pos: { column: 2, line: 3 },
    severity: 'error',
  });
  mockHost.leanStatusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'lean_error',
      reason: 'lean_error',
      runtime: LEAN_RUNTIME,
      exit_code: 1,
      duration_ms: 1234,
      stdout: { encoding: 'utf8', data: `${errorDiag}\n` },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-output-state')).toHaveText('Lean error', { timeout: 6000 });
  await expect(page.getByTestId('lean-diagnostic-error')).toContainText('Tactic `rfl` failed');
  await expect(page.getByTestId('lean-exit-code')).toHaveText('Exit 1');

  // 4. Editing source marks result stale and disables Check Proof until saved
  await page.getByRole('textbox', { name: 'Lean 4 source 1', exact: true }).fill('example : True := trivial');
  await expect(page.getByTestId('lean-stale-badge')).toBeVisible();
  await expect(page.getByTestId('lean-stale-banner')).toContainText(
    'Lean cell source was edited after submission',
  );
  await expect(page.getByTestId('lean-check-btn')).toBeDisabled();

  // 5. Save & export Backup v3 -> ZERO diagnostics/runtime/capability persisted
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click(),
  ]);
  const backupJson = await readFile((await download.path())!, 'utf8');
  expect(backupJson).not.toContain(HOST_EPOCH);
  expect(backupJson).not.toContain('eb6cafb7290e8bd5f2937522d8d804f58f02bafc');
  expect(backupJson).not.toContain('Tactic `rfl` failed');
  expect(backupJson).not.toContain(CAPABILITY);

  expect(externalRequests).toEqual([]);
});

test('handles shared Python/Lean admission, cross-language mismatch, decline, cancellation, timeout, disconnect, diagnostic-only host, and dark/390px layout', async ({
  page,
  baseURL,
}) => {
  test.skip(
    new URL(baseURL!).origin !== 'http://127.0.0.1:5173',
    'Local agent pairing enforces exact http://127.0.0.1:5173 loopback origin.',
  );

  const mockHost = await installMockDualHost(page);

  await page.goto('/');
  await pairLocalAgentFromHome(page);

  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Shared Python Lean Admission');
  await page.getByRole('button', { name: '＋ Add Python', exact: true }).click();
  await page.getByRole('textbox', { name: 'Python source 1', exact: true }).fill('print(10 + 20)');
  await page.getByRole('button', { name: 'Add Lean 4 cell after 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lean 4 source 2', exact: true }).fill('example : True := trivial');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // 1. Shared admission: active Lean check disables Python Run with honest reason, then Cancel settles cleanly
  mockHost.leanStatusSequence.push(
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
        runtime: LEAN_RUNTIME,
        exit_code: null,
        duration_ms: 480,
        stdout: { encoding: 'utf8', data: '' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: true,
        pipes_closed: true,
      },
    }),
  );
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-cancel-btn')).toBeVisible();
  await expect(page.getByTestId('python-run-btn')).toBeDisabled();
  await expect(page.locator('[data-cell-kind="python"]')).toContainText(
    'A Lean check is currently active',
  );
  await page.getByTestId('lean-cancel-btn').click();
  await expect(page.getByTestId('lean-output-state')).toHaveText('Cancelled', { timeout: 8000 });
  await expect(page.getByTestId('python-run-btn')).toBeEnabled();

  // 2. Reverse shared admission: active Python run disables Lean Check Proof
  mockHost.pythonStatusSequence.push(
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({
      body: {
        version: 1,
        ...snap,
        state: 'completed',
        reason: 'completed',
        runtime: PYTHON_RUNTIME,
        exit_code: 0,
        duration_ms: 55,
        stdout: { encoding: 'utf8', data: '30\r\n' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: true,
        pipes_closed: true,
      },
    }),
  );
  await page.getByTestId('python-run-btn').click();
  await expect(page.getByTestId('lean-check-btn')).toBeDisabled();
  await expect(page.locator('[data-cell-kind="lean"]')).toContainText(
    'A Python execution request is currently active',
  );
  await expect(page.getByTestId('python-output-state')).toHaveText('Completed', { timeout: 6000 });
  await expect(page.getByTestId('lean-check-btn')).toBeEnabled();

  // 3. Cross-language mismatch (python_error on Lean endpoint) rejected cleanly
  mockHost.leanStatusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'python_error',
      reason: 'python_error',
      runtime: PYTHON_RUNTIME,
      exit_code: 1,
      duration_ms: 20,
      stdout: { encoding: 'utf8', data: 'FORGED_PYTHON_ON_LEAN' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-lifecycle-badge')).toHaveText('Failed', { timeout: 6000 });
  await expect(page.getByText('FORGED_PYTHON_ON_LEAN')).toHaveCount(0);

  // 4. Native decline & timeout
  mockHost.leanStatusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'denied',
      reason: 'not_approved',
      runtime: null,
      exit_code: null,
      duration_ms: 95,
      stdout: { encoding: 'utf8', data: '' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: null,
      pipes_closed: null,
    },
  }));
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-output-state')).toHaveText('Denied', { timeout: 6000 });

  mockHost.leanStatusSequence.push((snap) => ({
    body: {
      version: 1,
      ...snap,
      state: 'timed_out',
      reason: 'timed_out',
      runtime: LEAN_RUNTIME,
      exit_code: null,
      duration_ms: 10020,
      stdout: { encoding: 'utf8', data: '' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    },
  }));
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-output-state')).toHaveText('Timed out', { timeout: 6000 });

  // 5. Disconnect during active Lean check -> Host disconnected (unconfirmed termination)
  mockHost.disconnectNextLeanStatus = true;
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-lifecycle-badge')).toHaveText('Host disconnected', {
    timeout: 8000,
  });
  await expect(page.getByTestId('lean-lifecycle-banner')).toContainText(/unconfirmed/i);
  mockHost.disconnectNextLeanStatus = false;

  // 6. Dark theme + 390px mobile zero horizontal overflow
  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBeLessThanOrEqual(1);

  // 7. Diagnostic-only host keeps Check Proof disabled
  await page.setViewportSize({ width: 1440, height: 900 });
  mockHost.leanMode = 'diagnostic_only';
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: /^Local agent ·/ }).click();
  await page.getByRole('button', { name: 'Disconnect agent', exact: true }).click();
  await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
  await expect(page.getByTestId('agent-state')).toContainText('Agent connected', { timeout: 8000 });
  await page.getByRole('button', { name: 'Close connection', exact: true }).click();
  await page.getByRole('button', { name: /Shared Python Lean Admission/i }).first().click();

  await expect(page.getByTestId('lean-host-status')).toContainText('Diagnostic-only host');
  await expect(page.getByTestId('lean-check-btn')).toBeDisabled();
});

test('preserves active Lean checking across routine 10s /probe keepalive, enforces incoming data-edge guard, and isolates notebook switching & cell deletion', async ({
  page,
  baseURL,
}) => {
  test.skip(
    new URL(baseURL!).origin !== 'http://127.0.0.1:5173',
    'Local agent pairing enforces exact http://127.0.0.1:5173 loopback origin.',
  );

  const mockHost = await installMockDualHost(page);

  await page.goto('/');
  await pairLocalAgentFromHome(page);

  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Lean Keepalive And Isolation');
  await page.getByRole('button', { name: '＋ Add Lean 4', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lean 4 source 1', exact: true }).fill('example : 1 + 1 = 2 := by rfl');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  // 1. Trigger a real /probe keepalive ('connected' -> 'checking' -> 'connected') mid-check and verify
  //    active Lean checking is NOT aborted and settles cleanly to Accepted by Lean.
  let probeCount = 0;
  await page.route('**/probe', (route) => {
    probeCount += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        protocol_version: 1,
        agent_version: '0.2.0',
        session_id: SESSION_ID,
        lifecycle: 'running',
        capabilities: ['probe', 'status'],
      }),
    });
  });

  mockHost.leanStatusSequence.push(
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({ body: { version: 1, ...snap, state: 'running' } }),
    (snap) => ({
      body: {
        version: 1,
        ...snap,
        state: 'completed',
        reason: 'completed',
        runtime: LEAN_RUNTIME,
        exit_code: 0,
        duration_ms: 820,
        stdout: { encoding: 'utf8', data: '' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: true,
        pipes_closed: true,
      },
    }),
  );
  await page.getByTestId('lean-check-btn').click();
  await expect(page.getByTestId('lean-lifecycle-badge')).toHaveText('Checking', { timeout: 6000 });
  const beforeProbe = probeCount;
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => probeCount, { timeout: 4000 }).toBeGreaterThan(beforeProbe);
  await expect(page.getByTestId('lean-output-state')).toHaveText('Accepted by Lean', {
    timeout: 8000,
  });

  // 2. Switching to a second notebook never leaks Lean output, and incoming data edge blocks Check Proof
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('Second Lean Notebook');
  await page.getByRole('button', { name: '＋ Add Lean 4', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lean 4 source 1', exact: true }).fill('example : True := trivial');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill('# Upstream');
  await page.getByRole('button', { name: 'Toggle dependency inspector', exact: true }).click();
  const inspector = page.locator('#dependency-inspector-panel');
  await expect(inspector).toBeVisible();
  const srcSelect = inspector.locator('#inspector-data-source');
  const dstSelect = inspector.locator('#inspector-data-target');
  const opts = await srcSelect.locator('option').evaluateAll((els) =>
    els.map((el) => ({ value: (el as HTMLOptionElement).value, text: el.textContent ?? '' })),
  );
  await srcSelect.selectOption(opts.find((o) => o.text.includes('Upstream'))!.value);
  await dstSelect.selectOption(opts.find((o) => o.text.includes('trivial'))!.value);
  await inspector.getByRole('button', { name: 'Link data dependency', exact: true }).click();
  await expect(inspector).toContainText('Linked data dependency');
  await page.getByRole('button', { name: 'Toggle dependency inspector', exact: true }).click();
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status').first()).toContainText('Saved locally');

  await expect(page.getByTestId('lean-output-panel')).toHaveCount(0);
  await expect(page.getByTestId('lean-check-btn')).toBeDisabled();
  await expect(page.getByTestId('cell-runtime-status')).toContainText('Standalone Lean cells only');

  // 3. Returning to first notebook retains its output, and deleting the Lean cell clears it cleanly
  await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
  await page.getByRole('button', { name: /Lean Keepalive And Isolation/i }).first().click();
  await expect(page.getByTestId('lean-output-panel')).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete cell 1', exact: true }).click();
  await expect(page.getByTestId('lean-output-panel')).toHaveCount(0);
});
