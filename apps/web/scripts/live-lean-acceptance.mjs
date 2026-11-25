/**
 * NEXT-051 / LEAN-EXEC-01 — Opt-In Reproducible Windows Live Editor Acceptance Harness.
 *
 * Explicitly SEPARATE from mocked Playwright E2E (`pnpm --dir apps/web test:e2e`) and CI.
 * Runs ONLY when `SIGMATH_LIVE_LEAN_ACCEPTANCE=1` is set on Windows x64.
 *
 * - Launches the real compiled `sigmath-python-host.exe` (and ordinary `notebook-local-agent.exe`)
 *   on `http://127.0.0.1:5173` via Astra's documented `NotebookHostConsole.cs` ConPTY bridge.
 * - Uses disposable Chromium browser contexts and notebooks (never modifies user research data).
 * - Uses ZERO mocked HTTP routes; passive request/response listeners only.
 * - Submits ONLY fixed harmless QA sources from `apps/local-agent/scripts/lean-transport-samples.json`
 *   plus `print(10 + 20)`.
 * - Approves/declines ONLY through the real native Windows review dialog via Astra's documented
 *   `apps/local-agent/scripts/test-transport-window.ps1` (which verifies host PID, review title,
 *   SHA-256 digest, and zero child process before approval).
 *
 * Usage (from repo root, after building & packaging `notebook-web` + release hosts):
 *   $env:SIGMATH_LIVE_LEAN_ACCEPTANCE='1'
 *   node apps/web/scripts/live-lean-acceptance.mjs [--screenshots-dir <path>]
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WEB_DIR, '..', '..');
const LOCAL_AGENT_DIR = path.join(REPO_ROOT, 'apps', 'local-agent');

const ORIGIN = 'http://127.0.0.1:5173';
const PYTHON_ADD_SOURCE = 'print(10 + 20)';
const DEMO_PYTHON_SOURCE =
  'values = [n**2 for n in range(1, 5)]\nprint(values)\nprint(sum(values))';
const DEMO_LEAN_SOURCE =
  'theorem sum_first_four :\n    (1 : Nat)^2 + 2^2 + 3^2 + 4^2 = 30 := by\n  decide';
const EXPECTED_LEAN_RUNTIME_TEXT =
  'Lean 4.35.0+eb6cafb7290e8bd5f2937522d8d804f58f02bafc (x86_64-w64-windows-gnu)';
const EXPECTED_PYTHON_RUNTIME_TEXT = 'CPython 3.13.18+20261026 (windows-x86_64)';

function parseArgs(argv) {
  let screenshotsDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--screenshots-dir' && argv[i + 1]) {
      screenshotsDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { screenshotsDir };
}

function sha256Hex(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(fn, timeoutMs = 20_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await delay(50);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`,
  );
}

function spawnNativeHost(exePath) {
  const consoleCs = path.join(LOCAL_AGENT_DIR, 'scripts', 'NotebookHostConsole.cs');
  const escapedCs = consoleCs.replace(/'/g, "''");
  const escapedExe = exePath.replace(/'/g, "''");
  const psCmd =
    `$ErrorActionPreference='Stop'; ` +
    `Add-Type -Path '${escapedCs}'; ` +
    `exit [NotebookHostConsole]::Run('${escapedExe}')`;
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
    cwd: REPO_ROOT,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let log = '';
  let ready = false;
  proc.stdout.on('data', (chunk) => {
    log = (log + chunk.toString('utf8')).slice(-8192);
    if (log.includes('notebook_host_ready')) ready = true;
  });
  proc.stderr.on('data', (chunk) => {
    log = (log + chunk.toString('utf8')).slice(-8192);
  });
  return {
    proc,
    isReady: () => ready,
    getLog: () => log,
    async stopGracefully() {
      if (proc.exitCode !== null) return proc.exitCode;
      try {
        proc.stdin.write('stop\n');
      } catch {
        // stdin already closed
      }
      try {
        await until(() => proc.exitCode !== null, 10_000, 'native host graceful exit');
        return proc.exitCode;
      } catch {
        proc.kill();
        await until(() => proc.exitCode !== null, 5_000, 'native host forced exit').catch(() => {});
        return proc.exitCode;
      }
    },
  };
}

function spawnReviewDriver({ bridgePid, requestId, sourceSha256, action, language }) {
  const scriptPath = path.join(LOCAL_AGENT_DIR, 'scripts', 'test-transport-window.ps1');
  const proc = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      String(bridgePid),
      requestId,
      sourceSha256,
      action,
      language,
    ],
    {
      cwd: REPO_ROOT,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (b) => {
    stdout += b.toString('utf8');
  });
  proc.stderr.on('data', (b) => {
    stderr += b.toString('utf8');
  });
  const exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
  return {
    proc,
    getStdout: () => stdout,
    getStderr: () => stderr,
    exited,
  };
}

/**
 * Fixed-digest native Windows review approver exclusively for the two canonical
 * NEXT-052 Demo Notebook QA snippets (`DEMO_PYTHON_SOURCE` and `DEMO_LEAN_SOURCE`),
 * enforcing the exact same PID, title, digest, and zero-child-before-click invariants
 * as `apps/local-agent/scripts/test-transport-window.ps1` without modifying tracked native source.
 */
function spawnDemoReviewDriver({ bridgePid, requestId, sourceSha256, language }) {
  const allowedDigests = new Set([sha256Hex(DEMO_PYTHON_SOURCE), sha256Hex(DEMO_LEAN_SOURCE)]);
  assert.ok(allowedDigests.has(sourceSha256), 'Unapproved demo QA digest');
  assert.match(requestId, /^[a-f0-9]{32}$/);
  assert.ok(language === 'Python' || language === 'Lean');

  const psScript = `
$ErrorActionPreference='Stop'
$Bridge=${bridgePid}
$Request='${requestId}'
$Digest='${sourceSha256}'
$Language='${language}'
$agent=(Resolve-Path './apps/local-agent').Path
$exe=(Resolve-Path "$agent/target/transport/release/sigmath-python-host.exe").Path
$runtime=if($Language -eq 'Lean'){(Resolve-Path "$env:USERPROFILE/.elan/toolchains/leanprover--lean4---v4.35.0/bin/lean.exe").Path}else{(Resolve-Path "$agent/target/python-managed/cpython-3.13.18-windows-x86_64-none/python.exe").Path}
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class DemoOwnedReview {
 [DllImport("user32",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c,string t);
 [DllImport("user32")] public static extern uint GetWindowThreadProcessId(IntPtr w,out int pid);
 [DllImport("user32",CharSet=CharSet.Unicode)] public static extern int GetDlgItemText(IntPtr w,int id,StringBuilder b,int cap);
 [DllImport("user32")] public static extern IntPtr GetDlgItem(IntPtr w,int id);
 [DllImport("user32")] public static extern bool PostMessage(IntPtr w,int msg,IntPtr a,IntPtr b);
}
"@
function SameImage($actual,$expected){
 if(!$actual){return $false}
 return $actual.Replace('\\\\?\\','').Replace('/','\\') -eq $expected.Replace('\\\\?\\','').Replace('/','\\')
}
$found=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$Bridge" | Where-Object {SameImage $_.ExecutablePath $exe})
if($found.Count -ne 1){throw 'Expected host process missing'}
$hostPid=$found[0].ProcessId
$title="Sigmath $Language review "+[char]0x2014+' '+$Request
$timer=[Diagnostics.Stopwatch]::StartNew()
do {
 $window=[DemoOwnedReview]::FindWindow('SigmathManualPythonReview',$title)
 if($window -eq [IntPtr]::Zero){Start-Sleep -Milliseconds 25}
}while($window -eq [IntPtr]::Zero -and $timer.Elapsed.TotalSeconds -lt 8)
$ownerPid=0
if(!$window -or ![DemoOwnedReview]::GetWindowThreadProcessId($window,[ref]$ownerPid) -or $ownerPid -ne $hostPid){throw 'Wrong review window'}
$text=[Text.StringBuilder]::new(1024)
$null=[DemoOwnedReview]::GetDlgItemText($window,201,$text,1024)
if(!$text.ToString().Contains($Digest)){throw 'Wrong digest'}
if(@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$ownerPid" | Where-Object {SameImage $_.ExecutablePath $runtime}).Count){throw 'Runtime started before Run'}
$button=[DemoOwnedReview]::GetDlgItem($window,101)
if(!$button -or ![DemoOwnedReview]::PostMessage($button,245,0,0)){throw 'Click failed'}
`;

  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    cwd: REPO_ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (b) => {
    stderr += b.toString('utf8');
  });
  const exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
  return { getStderr: () => stderr, exited };
}

async function main() {
  if (process.platform !== 'win32') {
    console.error('SKIP/ABORT: Live Windows Lean acceptance requires win32.');
    process.exit(1);
  }
  if (process.env.SIGMATH_LIVE_LEAN_ACCEPTANCE !== '1') {
    console.error(
      'ABORT: Explicit opt-in required. Set SIGMATH_LIVE_LEAN_ACCEPTANCE=1 before running live-lean-acceptance.mjs.',
    );
    process.exit(1);
  }

  const { screenshotsDir } = parseArgs(process.argv.slice(2));
  if (screenshotsDir) {
    await mkdir(screenshotsDir, { recursive: true });
  }

  const execHostExe = path.join(
    LOCAL_AGENT_DIR,
    'target',
    'transport',
    'release',
    'sigmath-python-host.exe',
  );
  const diagHostExe = path.join(
    LOCAL_AGENT_DIR,
    'target',
    'release',
    'notebook-local-agent.exe',
  );
  const samplesPath = path.join(LOCAL_AGENT_DIR, 'scripts', 'lean-transport-samples.json');
  const leanExe = path.join(
    process.env.USERPROFILE ?? '',
    '.elan',
    'toolchains',
    'leanprover--lean4---v4.35.0',
    'bin',
    'lean.exe',
  );
  const pythonExe = path.join(
    LOCAL_AGENT_DIR,
    'target',
    'python-managed',
    'cpython-3.13.18-windows-x86_64-none',
    'python.exe',
  );

  for (const [label, filePath] of [
    ['experimental execution host binary', execHostExe],
    ['ordinary diagnostic host binary', diagHostExe],
    ['packaged notebook-web for execution host', path.join(path.dirname(execHostExe), 'notebook-web', 'index.html')],
    ['packaged notebook-web for diagnostic host', path.join(path.dirname(diagHostExe), 'notebook-web', 'index.html')],
    ['pinned Lean 4.35.0 executable', leanExe],
    ['managed CPython 3.13.18 executable', pythonExe],
    ['Astra fixed Lean samples', samplesPath],
  ]) {
    assert.ok(fs.existsSync(filePath), `Missing required ${label}: ${filePath}`);
  }

  const samples = JSON.parse(await readFile(samplesPath, 'utf8'));
  const require = createRequire(import.meta.url);
  const { chromium } = require(require.resolve('@playwright/test', { paths: [WEB_DIR] }));

  let passedChecks = 0;
  const recordPass = (name, detail = '') => {
    passedChecks += 1;
    console.log(`[PASS #${String(passedChecks).padStart(2, '0')}] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  const browser = await chromium.launch({ channel: 'chromium' });
  let activeHost = null;

  try {
    // =========================================================================
    // PHASE 1: Experimental Execution Host (sigmath-python-host.exe on 5173)
    // =========================================================================
    activeHost = spawnNativeHost(execHostExe);
    await until(() => activeHost.isReady(), 15_000, 'sigmath-python-host ready');

    const context = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: 'en-US',
      timezoneId: 'UTC',
      acceptDownloads: true,
    });
    const page = await context.newPage();

    // Passive network observers ONLY — zero route interception or mocking!
    const externalRequests = [];
    const wire = {
      pairStartReqIds: [],
      leanCaps: null,
      pythonCaps: null,
      leanPrepares: [],
      leanCancels: [],
      pythonPrepares: [],
      leanTerminals: [],
      pythonTerminals: [],
      probeOkCount: 0,
    };

    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        if (new URL(url).origin !== ORIGIN) {
          externalRequests.push(url);
        }
      }
    });

    page.on('response', async (res) => {
      try {
        const url = new URL(res.url());
        if (url.origin !== ORIGIN) return;
        const p = url.pathname;
        if (p === '/probe' && res.status() === 200) {
          wire.probeOkCount += 1;
          return;
        }
        if (p === '/host/pair/start' && res.status() === 200) {
          const data = await res.json();
          if (typeof data?.request_id === 'string') wire.pairStartReqIds.push(data.request_id);
          return;
        }
        if (p === '/host/execution/lean/capabilities' && res.status() === 200) {
          wire.leanCaps = await res.json();
          return;
        }
        if (p === '/host/execution/capabilities' && res.status() === 200) {
          wire.pythonCaps = await res.json();
          return;
        }
        if (p === '/host/execution/lean/prepare' && res.status() === 202) {
          wire.leanPrepares.push(await res.json());
          return;
        }
        if (p === '/host/execution/lean/cancel' && res.status() === 200) {
          wire.leanCancels.push(await res.json());
          return;
        }
        if (p === '/host/execution/python/prepare' && res.status() === 202) {
          wire.pythonPrepares.push(await res.json());
          return;
        }
        if (p === '/host/execution/lean/status' && res.status() === 200) {
          const rec = await res.json();
          if (!['awaiting_review', 'running', 'cancel_requested'].includes(rec.state)) {
            wire.leanTerminals.push(rec);
          }
          return;
        }
        if (p === '/host/execution/python/status' && res.status() === 200) {
          const rec = await res.json();
          if (!['awaiting_review', 'running', 'cancel_requested'].includes(rec.state)) {
            wire.pythonTerminals.push(rec);
          }
        }
      } catch {
        // Ignore aborted responses during host shutdown tests
      }
    });

    await page.goto(ORIGIN, { waitUntil: 'networkidle' });

    // Check #01: Real native pairing + exact 3-key capabilities & shared host epoch
    await page.getByRole('button', { name: /^Local agent ·/ }).click();
    await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    const pairReqId = await until(
      () => wire.pairStartReqIds[wire.pairStartReqIds.length - 1] ?? null,
      8_000,
      'pair start request ID',
    );
    activeHost.proc.stdin.write(`approve ${pairReqId}\n`);
    await page.getByTestId('agent-state').waitFor({ state: 'visible', timeout: 10_000 });
    await until(
      async () => ((await page.getByTestId('agent-state').textContent()) ?? '').includes('Agent connected'),
      10_000,
      'Agent connected UI state',
    );
    await until(() => wire.leanCaps && wire.pythonCaps, 8_000, 'Lean & Python capability responses');
    assert.deepEqual(Object.keys(wire.leanCaps).sort(), ['host_epoch', 'lean_available', 'version']);
    assert.deepEqual(Object.keys(wire.pythonCaps).sort(), ['host_epoch', 'python_available', 'version']);
    assert.equal(wire.leanCaps.version, 1);
    assert.equal(wire.leanCaps.lean_available, true);
    assert.equal(wire.pythonCaps.python_available, true);
    assert.equal(wire.leanCaps.host_epoch, wire.pythonCaps.host_epoch);
    assert.match(wire.leanCaps.host_epoch, /^[a-f0-9]{32}$/);
    await page.getByRole('button', { name: 'Close connection', exact: true }).click();
    recordPass(
      'Native pairing & capability discovery',
      `shared host_epoch=${wire.leanCaps.host_epoch}, lean_available=true, python_available=true`,
    );

    // Check #02: Create unlinked notebook with Markdown + KaTeX, Interactive Plot, and Lean 4
    await page.getByRole('button', { name: 'New notebook', exact: true }).click();
    await page.getByRole('textbox', { name: 'Notebook title' }).fill('Real Lean 4 Acceptance');
    await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Markdown source 1', exact: true })
      .fill(
        '# Modus Ponens Research Note\n\nVerify $\\forall P, Q : \\text{Prop}, (P \\to Q) \\to P \\to Q$ in standalone core Lean 4.',
      );
    await page.getByRole('button', { name: 'Done editing cell 1', exact: true }).click();
    await page.getByRole('button', { name: 'Add Plot cell after 1', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Plot expression 2', exact: true })
      .fill('sin(x) + 0.5 * cos(2*x)');
    await until(
      async () =>
        (await page.locator('.katex').count()) > 0 &&
        (await page.getByTestId('plot-curve-segment').count()) > 0,
      8_000,
      'KaTeX and Interactive Plot SVG rendering',
    );
    await page.getByRole('button', { name: 'Add Lean 4 cell after 2', exact: true }).click();
    const leanBox = page.getByRole('textbox', { name: 'Lean 4 source 3', exact: true });
    const saveBtn = page.getByRole('button', { name: 'Save notebook', exact: true });
    const leanCheckBtn = page.getByTestId('lean-check-btn').first();
    const leanCancelBtn = page.getByTestId('lean-cancel-btn').first();
    const leanPanel = page.locator('[data-testid^="lean-exec-panel-"]').first();
    const leanLifecycleBadge = page.getByTestId('lean-lifecycle-badge').first();
    const leanOutputState = page.getByTestId('lean-output-state').first();
    const leanDiagList = page.getByTestId('lean-diagnostics-list').first();
    recordPass('Four-cell editor continuity (Markdown + KaTeX + Plot)', 'KaTeX & SVG curve rendered');

    async function setLeanSourceAndSave(src) {
      await leanBox.fill(src);
      if (await saveBtn.isEnabled()) {
        await saveBtn.click();
        await until(async () => !(await saveBtn.isEnabled()), 5_000, 'notebook saved');
      }
    }

    async function runLeanSample(sampleText, action = 'run') {
      const prevPrepCount = wire.leanPrepares.length;
      const prevTermCount = wire.leanTerminals.length;
      await setLeanSourceAndSave(sampleText);
      await until(async () => await leanCheckBtn.isEnabled(), 5_000, 'lean-check-btn enabled');
      await leanCheckBtn.click();

      const prepared = await until(
        () => (wire.leanPrepares.length > prevPrepCount ? wire.leanPrepares.at(-1) : null),
        8_000,
        'lean prepare 202 response',
      );
      assert.equal(Object.keys(prepared).length, 8);
      assert.equal(prepared.state, 'awaiting_review');
      assert.equal(prepared.source_sha256, sha256Hex(sampleText));
      await until(
        async () => ((await leanLifecycleBadge.textContent()) ?? '').includes('Awaiting native approval'),
        5_000,
        'Awaiting native approval UI badge',
      );

      const driver = spawnReviewDriver({
        bridgePid: activeHost.proc.pid,
        requestId: prepared.request_id,
        sourceSha256: prepared.source_sha256,
        action,
        language: 'Lean',
      });
      const driverExit = await driver.exited;
      assert.equal(
        driverExit,
        0,
        `test-transport-window.ps1 (${action}) failed: ${driver.getStderr()}`,
      );

      const terminal = await until(
        () => (wire.leanTerminals.length > prevTermCount ? wire.leanTerminals.at(-1) : null),
        20_000,
        'lean terminal status response',
      );
      assert.equal(Object.keys(terminal).length, 16);
      assert.equal(terminal.request_id, prepared.request_id);
      assert.equal(terminal.source_sha256, prepared.source_sha256);
      return { prepared, terminal };
    }

    // Check #03: Mandatory Real Lean Acceptance — modus_ponens
    const modus = await runLeanSample(samples.valid, 'run');
    assert.equal(modus.terminal.state, 'completed');
    assert.equal(modus.terminal.exit_code, 0);
    assert.equal(modus.terminal.cleanup_confirmed, true);
    assert.equal(modus.terminal.pipes_closed, true);
    assert.equal(modus.terminal.stdout.data, '');
    assert.equal(modus.terminal.stderr.data, '');
    await until(
      async () => ((await leanOutputState.textContent()) ?? '').includes('Accepted by Lean'),
      5_000,
      'Accepted by Lean badge',
    );
    const modusPanelText = (await leanPanel.textContent()) ?? '';
    assert.ok(modusPanelText.includes('Exit 0'));
    assert.ok(modusPanelText.includes('Cleanup confirmed'));
    assert.ok(modusPanelText.includes('Pipes closed'));
    assert.ok(modusPanelText.includes(EXPECTED_LEAN_RUNTIME_TEXT));
    assert.ok(modusPanelText.includes('does not establish theorem-level proof certification'));
    assert.ok(!/Verified theorem|Fully proven|Proof certified/i.test(modusPanelText));
    if (screenshotsDir) {
      await leanPanel.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, '01-real-lean-modus-ponens-1440.png'),
        fullPage: false,
      });
    }
    recordPass(
      'Mandatory real Lean acceptance (modus_ponens)',
      `exit=0, duration_ms=${modus.terminal.duration_ms}, runtime=${EXPECTED_LEAN_RUNTIME_TEXT}`,
    );

    // Check #04: Invalid proof
    const invalid = await runLeanSample(samples.invalid, 'run');
    assert.equal(invalid.terminal.state, 'lean_error');
    assert.equal(invalid.terminal.exit_code, 1);
    assert.equal(invalid.terminal.cleanup_confirmed, true);
    assert.equal(invalid.terminal.pipes_closed, true);
    await until(
      async () => ((await leanOutputState.textContent()) ?? '').includes('Lean error'),
      5_000,
      'Lean error badge for invalid proof',
    );
    const invalidDiagText = (await leanDiagList.textContent()) ?? '';
    assert.ok(invalidDiagText.includes('Tactic `rfl` failed'));
    assert.ok(invalidDiagText.includes('Line 1, Col 22'));
    if (screenshotsDir) {
      await leanPanel.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, '02-real-lean-error-diagnostics-1440.png'),
        fullPage: false,
      });
    }
    recordPass(
      'Real Lean diagnostic — invalid proof',
      `state=lean_error, exit=1, Line 1 Col 22, duration_ms=${invalid.terminal.duration_ms}`,
    );

    // Check #05: Syntax error
    const syntax = await runLeanSample(samples.syntax, 'run');
    assert.equal(syntax.terminal.state, 'lean_error');
    assert.equal(syntax.terminal.exit_code, 1);
    assert.equal(syntax.terminal.cleanup_confirmed, true);
    assert.equal(syntax.terminal.pipes_closed, true);
    await until(
      async () =>
        ((await leanOutputState.textContent()) ?? '').includes('Lean error') &&
        (await page.getByTestId('lean-diagnostic-error').count()) >= 1,
      5_000,
      'Lean syntax error diagnostic',
    );
    recordPass(
      'Real Lean diagnostic — syntax error',
      `state=lean_error, exit=1, duration_ms=${syntax.terminal.duration_ms}`,
    );

    // Check #06: Missing import
    const missing = await runLeanSample(samples.missing, 'run');
    assert.equal(missing.terminal.state, 'lean_error');
    assert.equal(missing.terminal.exit_code, 1);
    assert.equal(missing.terminal.cleanup_confirmed, true);
    assert.equal(missing.terminal.pipes_closed, true);
    await until(
      async () =>
        ((await leanOutputState.textContent()) ?? '').includes('Lean error') &&
        ((await leanDiagList.textContent()) ?? '').includes('NoSuchSigmathModule'),
      5_000,
      'Lean missing import diagnostic',
    );
    recordPass(
      'Real Lean diagnostic — missing import',
      `state=lean_error, exit=1, duration_ms=${missing.terminal.duration_ms}`,
    );

    // Check #07: Declaration using sorry
    const sorry = await runLeanSample(samples.sorry, 'run');
    assert.equal(sorry.terminal.state, 'completed');
    assert.equal(sorry.terminal.exit_code, 0);
    assert.equal(sorry.terminal.cleanup_confirmed, true);
    assert.equal(sorry.terminal.pipes_closed, true);
    await until(
      async () => ((await leanOutputState.textContent()) ?? '').includes('Accepted with warnings'),
      5_000,
      'Accepted with warnings badge for sorry',
    );
    const sorryDiagText = (await leanDiagList.textContent()) ?? '';
    assert.ok(sorryDiagText.includes('sorry'));
    assert.ok(sorryDiagText.includes('Line 1, Col 0'));
    if (screenshotsDir) {
      await leanPanel.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, '03-real-lean-sorry-warning-1440.png'),
        fullPage: false,
      });
    }
    recordPass(
      'Real Lean diagnostic — sorry warning',
      `state=completed, exit=0, Accepted with warnings, duration_ms=${sorry.terminal.duration_ms}`,
    );

    // Check #08: Declaration using admit
    const admit = await runLeanSample(samples.admit, 'run');
    assert.equal(admit.terminal.state, 'completed');
    assert.equal(admit.terminal.exit_code, 0);
    assert.equal(admit.terminal.cleanup_confirmed, true);
    assert.equal(admit.terminal.pipes_closed, true);
    await until(
      async () =>
        ((await leanOutputState.textContent()) ?? '').includes('Accepted with warnings') &&
        ((await leanDiagList.textContent()) ?? '').includes('sorry'),
      5_000,
      'Accepted with warnings badge for admit',
    );
    recordPass(
      'Real Lean diagnostic — admit warning',
      `state=completed, exit=0, Accepted with warnings, duration_ms=${admit.terminal.duration_ms}`,
    );

    // Check #09: Custom axiom (exit 0, empty streams, non-certification preserved)
    const axiom = await runLeanSample(samples.axiom, 'run');
    assert.equal(axiom.terminal.state, 'completed');
    assert.equal(axiom.terminal.exit_code, 0);
    assert.equal(axiom.terminal.stdout.data, '');
    assert.equal(axiom.terminal.stderr.data, '');
    await until(
      async () => ((await leanOutputState.textContent()) ?? '').includes('Accepted by Lean'),
      5_000,
      'Accepted by Lean for custom axiom',
    );
    const axiomPanelText = (await leanPanel.textContent()) ?? '';
    assert.ok(axiomPanelText.includes('does not establish theorem-level proof certification'));
    assert.ok(!/Verified theorem|Fully proven|Proof certified/i.test(axiomPanelText));
    recordPass(
      'Real Lean diagnostic — custom axiom non-certification',
      `state=completed, exit=0, non-certification notice preserved`,
    );

    // Check #10: Stale result after source edit
    await leanBox.fill(`${samples.axiom}\n-- edited after check`);
    await until(
      async () =>
        (await page.getByTestId('lean-stale-banner').count()) > 0 && !(await leanCheckBtn.isEnabled()),
      5_000,
      'Stale result banner and disabled Check Proof',
    );
    recordPass('Stale result on edit', 'Stale banner visible & Check Proof disabled until save');

    // Check #11: Native decline launches no child
    const declined = await runLeanSample(samples.valid, 'deny');
    assert.equal(declined.terminal.state, 'denied');
    assert.equal(declined.terminal.reason, 'not_approved');
    assert.equal(declined.terminal.exit_code, null);
    await until(
      async () => ((await leanPanel.textContent()) ?? '').includes('declined in the native Windows review'),
      5_000,
      'Declined UI notice',
    );
    recordPass('Real native decline', 'state=denied, reason=not_approved, exit_code=null, zero Lean launch');

    // Check #12: Confirmed cancellation distinct from Cancellation requested
    {
      const prevPrepCount = wire.leanPrepares.length;
      const prevTermCount = wire.leanTerminals.length;
      await setLeanSourceAndSave(samples.sleep);
      await leanCheckBtn.click();
      const prepared = await until(
        () => (wire.leanPrepares.length > prevPrepCount ? wire.leanPrepares.at(-1) : null),
        8_000,
        'sleep prepare 202',
      );
      const watcher = spawnReviewDriver({
        bridgePid: activeHost.proc.pid,
        requestId: prepared.request_id,
        sourceSha256: prepared.source_sha256,
        action: 'watchLean',
        language: 'Lean',
      });
      await until(() => watcher.getStdout().includes('lean-ready'), 12_000, 'real lean.exe running');
      const prevCancelCount = wire.leanCancels.length;
      await leanCancelBtn.click();
      const cancelAck = await until(
        () => (wire.leanCancels.length > prevCancelCount ? wire.leanCancels.at(-1) : null),
        8_000,
        'lean cancel 200 response',
      );
      assert.equal(cancelAck.state, 'cancel_requested', 'Cancel must return cancel_requested before confirmed cancelled');
      const cancelTerminal = await until(
        () => (wire.leanTerminals.length > prevTermCount ? wire.leanTerminals.at(-1) : null),
        12_000,
        'cancelled terminal status',
      );
      assert.equal(await watcher.exited, 0, `watchLean exit failed: ${watcher.getStderr()}`);
      assert.equal(cancelTerminal.state, 'cancelled');
      assert.equal(cancelTerminal.cleanup_confirmed, true);
      assert.equal(cancelTerminal.pipes_closed, true);
      await until(
        async () => ((await leanPanel.textContent()) ?? '').includes('Cancellation confirmed'),
        5_000,
        'Cancellation confirmed UI text',
      );
      recordPass(
        'Real confirmed cancellation (watchLean)',
        `lean.exe observed & exited cleanly, cancel_requested -> cancelled, cleanup_confirmed=true`,
      );
    }

    // Check #13: Real 10-second wall deadline + routine 10-second /probe keepalive survival
    {
      const probesBefore = wire.probeOkCount;
      const timedOut = await runLeanSample(samples.sleep, 'run');
      assert.equal(timedOut.terminal.state, 'timed_out');
      assert.equal(timedOut.terminal.cleanup_confirmed, true);
      assert.equal(timedOut.terminal.pipes_closed, true);
      assert.ok(timedOut.terminal.duration_ms >= 9_500, `Unexpected short timeout: ${timedOut.terminal.duration_ms}ms`);
      await until(
        async () => ((await leanPanel.textContent()) ?? '').includes('wall-clock execution limit'),
        5_000,
        'Timed out UI message',
      );
      recordPass(
        'Real 10-second wall deadline & keepalive survival',
        `state=timed_out, duration_ms=${timedOut.terminal.duration_ms}, live /probe ticks during run=${wire.probeOkCount - probesBefore}`,
      );
    }

    // Re-run modus_ponens so Lean panel shows clean Accepted by Lean alongside real Python output for screenshot #4
    await runLeanSample(samples.valid, 'run');

    // Check #14: Real CPython regression (print(10 + 20) -> 30\r\n)
    await page.getByRole('button', { name: 'Add Python cell after 3', exact: true }).click();
    const pyBox = page.getByRole('textbox', { name: 'Python source 4', exact: true });
    await pyBox.fill(PYTHON_ADD_SOURCE);
    await saveBtn.click();
    await until(async () => !(await saveBtn.isEnabled()), 5_000, 'saved with Python cell');
    const pyRunBtn = page.getByTestId('python-run-btn').first();
    const pyPanel = page.locator('[data-testid^="python-exec-panel-"]').first();
    {
      const prevPrep = wire.pythonPrepares.length;
      const prevTerm = wire.pythonTerminals.length;
      await until(async () => await pyRunBtn.isEnabled(), 5_000, 'python-run-btn enabled');
      await pyRunBtn.click();
      const prepared = await until(
        () => (wire.pythonPrepares.length > prevPrep ? wire.pythonPrepares.at(-1) : null),
        8_000,
        'python prepare 202',
      );
      const driver = spawnReviewDriver({
        bridgePid: activeHost.proc.pid,
        requestId: prepared.request_id,
        sourceSha256: prepared.source_sha256,
        action: 'run',
        language: 'Python',
      });
      assert.equal(await driver.exited, 0, `python driver failed: ${driver.getStderr()}`);
      const terminal = await until(
        () => (wire.pythonTerminals.length > prevTerm ? wire.pythonTerminals.at(-1) : null),
        12_000,
        'python terminal status',
      );
      assert.equal(terminal.state, 'completed');
      assert.equal(terminal.exit_code, 0);
      assert.equal(terminal.stdout.data, '30\r\n');
      assert.equal(terminal.cleanup_confirmed, true);
      assert.equal(terminal.pipes_closed, true);
      await until(
        async () => ((await pyPanel.textContent()) ?? '').includes('30'),
        5_000,
        'Python output 30 in UI',
      );
      const pyText = (await pyPanel.textContent()) ?? '';
      assert.ok(pyText.includes(EXPECTED_PYTHON_RUNTIME_TEXT));
      if (screenshotsDir) {
        await pyPanel.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(screenshotsDir, '04-real-four-cell-python-and-lean-1440.png'),
          fullPage: false,
        });
      }
      recordPass(
        'Real CPython regression inside same Sigmath editor',
        `stdout=${JSON.stringify(terminal.stdout.data)}, exit=0, runtime=${EXPECTED_PYTHON_RUNTIME_TEXT}`,
      );
    }

    // Check #15: Shared admission both directions + deleting active cell retains native slot lock
    {
      // Direction A: Lean active blocks Python
      const prevPrep = wire.leanPrepares.length;
      const prevTerm = wire.leanTerminals.length;
      await leanCheckBtn.click();
      await until(() => wire.leanPrepares.length > prevPrep, 8_000, 'lean active prepare');
      assert.equal(await pyRunBtn.isEnabled(), false, 'Python Run must be disabled while Lean is active');
      await leanCancelBtn.click();
      const term = await until(
        () => (wire.leanTerminals.length > prevTerm ? wire.leanTerminals.at(-1) : null),
        10_000,
        'lean cancel settlement',
      );
      assert.equal(term.state, 'cancelled');
      await until(async () => await pyRunBtn.isEnabled(), 5_000, 'Python Run re-enabled after Lean cancel');

      // Direction B: Python active blocks Lean + deleting active Python cell does NOT falsely free native slot!
      await page.getByRole('button', { name: 'Add Python cell after 4', exact: true }).click();
      const pyBox2 = page.getByRole('textbox', { name: 'Python source 5', exact: true });
      await pyBox2.fill(PYTHON_ADD_SOURCE);
      await saveBtn.click();
      await until(async () => !(await saveBtn.isEnabled()), 5_000, 'saved with second Python cell');

      const pyRunBtn2 = page.getByTestId('python-run-btn').nth(1);
      const prevPyPrep = wire.pythonPrepares.length;
      const prevPyTerm = wire.pythonTerminals.length;
      await pyRunBtn2.click();
      const activePy2 = await until(
        () => (wire.pythonPrepares.length > prevPyPrep ? wire.pythonPrepares.at(-1) : null),
        8_000,
        'second python prepare',
      );
      assert.equal(await leanCheckBtn.isEnabled(), false, 'Lean Check Proof must be disabled while Python is active');

      // Delete the active second Python cell while its native review is STILL pending!
      page.once('dialog', (d) => d.accept());
      await page.getByRole('button', { name: 'Delete cell 5', exact: true }).click();
      await delay(300);
      assert.equal(
        await leanCheckBtn.isEnabled(),
        false,
        'Deleting an active Python cell must NOT falsely release the native slot while native review is pending',
      );
      // Even after saving the deletion, slot must remain occupied until native host settles
      await saveBtn.click();
      await until(async () => !(await saveBtn.isEnabled()), 5_000, 'saved deletion');
      assert.equal(
        await leanCheckBtn.isEnabled(),
        false,
        'Lean Check Proof must remain disabled until native host confirms termination of deleted cell request',
      );

      // Now deny the pending Python review on the native host -> background poller observes terminal & frees slot!
      const denyDriver = spawnReviewDriver({
        bridgePid: activeHost.proc.pid,
        requestId: activePy2.request_id,
        sourceSha256: activePy2.source_sha256,
        action: 'deny',
        language: 'Python',
      });
      assert.equal(await denyDriver.exited, 0, `deny deleted py cell failed: ${denyDriver.getStderr()}`);
      const settled = await until(
        () => (wire.pythonTerminals.length > prevPyTerm ? wire.pythonTerminals.at(-1) : null),
        10_000,
        'deleted cell native denial settlement',
      );
      assert.equal(settled.state, 'denied');
      await until(
        async () => await leanCheckBtn.isEnabled(),
        5_000,
        'Lean Check Proof re-enabled after native host confirms settlement',
      );
      recordPass(
        'Bidirectional shared admission & active-cell deletion slot integrity',
        'Lean->Python blocked, Python->Lean blocked, deleting active cell kept slot locked until native denial settled',
      );
    }

    // Check #16: Notebook switch isolation + IndexedDB & Backup v3 persistence audit + zero cloud traffic
    {
      await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
      await page.getByRole('button', { name: 'New notebook', exact: true }).click();
      await page.getByRole('textbox', { name: 'Notebook title' }).fill('Second Clean Notebook');
      await page.getByRole('button', { name: '＋ Add Lean 4', exact: true }).click();
      await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
      await until(
        async () => !(await page.getByRole('button', { name: 'Save notebook', exact: true }).isEnabled()),
        5_000,
        'second notebook saved',
      );
      assert.equal(
        await page.getByTestId('lean-output-panel').count(),
        0,
        'Lean outcomes from Notebook 1 must not bleed into Notebook 2',
      );

      // Inspect canonical IndexedDB `research-notebooks`
      const idbDump = await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('research-notebooks');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction('notebooks', 'readonly');
        const all = await new Promise((resolve, reject) => {
          const r = tx.objectStore('notebooks').getAll();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        db.close();
        return JSON.stringify(all);
      });
      for (const forbidden of [
        wire.leanCaps.host_epoch,
        'Lean 4.35.0',
        'CPython',
        '30\\r\\n',
        'Tactic `rfl` failed',
        'cleanup_confirmed',
        'pipes_closed',
      ]) {
        assert.ok(!idbDump.includes(forbidden), `IndexedDB leaked execution artifact: ${forbidden}`);
      }

      // Export Backup v3 via UI and audit JSON contents
      await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
      await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click(),
      ]);
      const backupPath = await download.path();
      assert.ok(backupPath, 'Expected Backup v3 download path');
      const backupJson = await readFile(backupPath, 'utf8');
      const parsedBackup = JSON.parse(backupJson);
      assert.equal(parsedBackup.version, 3, 'Expected lossless Backup v3 export');
      assert.ok(Array.isArray(parsedBackup.notebooks) && parsedBackup.notebooks.length >= 2);
      for (const forbidden of [
        wire.leanCaps.host_epoch,
        'Lean 4.35.0',
        'CPython',
        'Tactic `rfl` failed',
        'cleanup_confirmed',
        'pipes_closed',
      ]) {
        assert.ok(!backupJson.includes(forbidden), `Backup v3 leaked execution artifact: ${forbidden}`);
      }
      await page.keyboard.press('Escape');

      assert.deepEqual(externalRequests, [], `Unexpected external/cloud requests: ${externalRequests.join(', ')}`);
      recordPass(
        'Notebook switch isolation, IndexedDB/Backup v3 audit & zero cloud traffic',
        'Zero execution leakage into IndexedDB or Backup v3; 0 external requests',
      );
    }

    // Check #16b: Real four-cell Mathematical Demo Notebook (Sum of Squares) with actual CPython 3.13.18 & Lean 4.35.0
    {
      await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
      const prevPyPrep = wire.pythonPrepares.length;
      const prevLeanPrep = wire.leanPrepares.length;
      await page.getByTestId('create-demo-notebook-btn').click();
      await until(
        async () =>
          (await page.getByRole('textbox', { name: 'Notebook title' }).inputValue()) ===
          'Sum of Squares — A Mathematical Exploration',
        8_000,
        'demo notebook title loaded',
      );
      await until(
        async () =>
          (await page.locator('.katex').count()) > 0 &&
          (await page.getByTestId('plot-curve-segment').count()) > 0,
        8_000,
        'demo notebook KaTeX & x^2 plot rendered',
      );
      // Zero auto-execution on demo creation
      assert.equal(wire.pythonPrepares.length, prevPyPrep);
      assert.equal(wire.leanPrepares.length, prevLeanPrep);

      // Verify collapsible Plot settings stays transient (never dirties saved notebook)
      const demoPlotToggle = page.locator('[data-testid^="plot-config-toggle-"]').first();
      await demoPlotToggle.click();
      assert.equal(await demoPlotToggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.getByRole('button', { name: 'Save notebook', exact: true }).isEnabled(), false);

      if (screenshotsDir) {
        await page.screenshot({
          path: path.join(screenshotsDir, '05-real-demo-notebook-light-1440.png'),
          fullPage: false,
        });
      }

      // Run real Demo Python cell
      const prevPyTerm = wire.pythonTerminals.length;
      const demoPyBtn = page.getByTestId('python-run-btn').first();
      await until(async () => await demoPyBtn.isEnabled(), 5_000, 'demo python-run-btn enabled');
      await demoPyBtn.click();
      const demoPyPrep = await until(
        () => (wire.pythonPrepares.length > prevPyPrep ? wire.pythonPrepares.at(-1) : null),
        8_000,
        'demo python prepare 202',
      );
      const demoPyDriver = spawnDemoReviewDriver({
        bridgePid: activeHost.proc.pid,
        requestId: demoPyPrep.request_id,
        sourceSha256: demoPyPrep.source_sha256,
        language: 'Python',
      });
      assert.equal(await demoPyDriver.exited, 0, `demo python driver failed: ${demoPyDriver.getStderr()}`);
      const demoPyTerm = await until(
        () => (wire.pythonTerminals.length > prevPyTerm ? wire.pythonTerminals.at(-1) : null),
        12_000,
        'demo python terminal',
      );
      assert.equal(demoPyTerm.state, 'completed');
      assert.equal(demoPyTerm.exit_code, 0);
      assert.equal(demoPyTerm.stdout.data, '[1, 4, 9, 16]\r\n30\r\n');
      assert.equal(demoPyTerm.cleanup_confirmed, true);
      assert.equal(demoPyTerm.pipes_closed, true);

      // Run real Demo Lean cell (`theorem sum_first_four ... decide`)
      const prevLeanTerm = wire.leanTerminals.length;
      const demoLeanBtn = page.getByTestId('lean-check-btn').first();
      await until(async () => await demoLeanBtn.isEnabled(), 5_000, 'demo lean-check-btn enabled');
      await demoLeanBtn.click();
      const demoLeanPrep = await until(
        () => (wire.leanPrepares.length > prevLeanPrep ? wire.leanPrepares.at(-1) : null),
        8_000,
        'demo lean prepare 202',
      );
      const demoLeanDriver = spawnDemoReviewDriver({
        bridgePid: activeHost.proc.pid,
        requestId: demoLeanPrep.request_id,
        sourceSha256: demoLeanPrep.source_sha256,
        language: 'Lean',
      });
      assert.equal(await demoLeanDriver.exited, 0, `demo lean driver failed: ${demoLeanDriver.getStderr()}`);
      const demoLeanTerm = await until(
        () => (wire.leanTerminals.length > prevLeanTerm ? wire.leanTerminals.at(-1) : null),
        20_000,
        'demo lean terminal',
      );
      assert.equal(demoLeanTerm.state, 'completed');
      assert.equal(demoLeanTerm.exit_code, 0);
      assert.equal(demoLeanTerm.stdout.data, '');
      assert.equal(demoLeanTerm.stderr.data, '');
      assert.equal(demoLeanTerm.cleanup_confirmed, true);
      assert.equal(demoLeanTerm.pipes_closed, true);
      await until(
        async () =>
          ((await page.getByTestId('lean-output-state').first().textContent()) ?? '').includes(
            'Accepted by Lean',
          ),
        5_000,
        'demo lean Accepted by Lean',
      );

      if (screenshotsDir) {
        await page.getByTestId('lean-output-panel').first().scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(screenshotsDir, '06-real-demo-python-and-lean-1440.png'),
          fullPage: false,
        });

        // Capture dark-theme Runtime Dashboard showing observed CPython 3.13.18 + Lean 4.35.0
        await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
        await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
        await page.getByRole('button', { name: /^Local agent ·/ }).click();
        await until(
          async () =>
            ((await page.getByTestId('runtime-observed-python').textContent()) ?? '').includes(
              'CPython 3.13.18',
            ) &&
            ((await page.getByTestId('runtime-observed-lean').textContent()) ?? '').includes(
              'Lean 4.35.0',
            ),
          5_000,
          'observed runtime identities in dashboard',
        );
        await page.screenshot({
          path: path.join(screenshotsDir, '07-real-runtime-dashboard-dark-1440.png'),
          fullPage: false,
        });
        await page.getByRole('button', { name: 'Close connection', exact: true }).click();

        // Capture 390px mobile Demo Notebook screenshot (dark theme)
        await page.getByRole('button', { name: /Sum of Squares — A Mathematical Exploration/i }).first().click();
        await page.setViewportSize({ width: 390, height: 844 });
        await delay(150);
        const mobileOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        assert.ok(mobileOverflow <= 1, `Expected <= 1px mobile overflow, got ${mobileOverflow}`);
        await page.screenshot({
          path: path.join(screenshotsDir, '08-real-demo-mobile-dark-390.png'),
          fullPage: false,
        });
        await page.setViewportSize({ width: 1440, height: 960 });
        await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
      }

      recordPass(
        'Real four-cell Demo Notebook (Sum of Squares) — CPython 3.13.18 & Lean 4.35.0',
        `Python stdout=${JSON.stringify(demoPyTerm.stdout.data)}, Lean sum_first_four exit=0 (${demoLeanTerm.duration_ms} ms)`,
      );
      await page.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
    }

    // Check #17: Host disconnection while Lean check is active -> unconfirmed termination warning
    {
      await page.getByRole('button', { name: /Real Lean 4 Acceptance/i }).first().click();
      const prevPrep = wire.leanPrepares.length;
      await setLeanSourceAndSave(samples.sleep);
      await leanCheckBtn.click();
      const prepared = await until(
        () => (wire.leanPrepares.length > prevPrep ? wire.leanPrepares.at(-1) : null),
        8_000,
        'disconnect sleep prepare',
      );
      const watcher = spawnReviewDriver({
        bridgePid: activeHost.proc.pid,
        requestId: prepared.request_id,
        sourceSha256: prepared.source_sha256,
        action: 'watchLean',
        language: 'Lean',
      });
      await until(() => watcher.getStdout().includes('lean-ready'), 12_000, 'lean-ready before host stop');
      const exitCode = await activeHost.stopGracefully();
      activeHost = null;
      assert.equal(exitCode, 0, `Expected graceful host exit 0, got ${exitCode}`);
      assert.equal(await watcher.exited, 0, `watchLean expected lean.exe to exit on host stop: ${watcher.getStderr()}`);
      await until(
        async () => {
          const text = (await leanPanel.textContent()) ?? '';
          const badge = (await leanLifecycleBadge.textContent()) ?? '';
          return (text.includes('Host disconnected') || badge.includes('Host disconnected')) && /unconfirmed/i.test(text);
        },
        10_000,
        'Host disconnected unconfirmed termination UI state',
      );
      recordPass(
        'Host disconnection while active',
        'UI reported Host disconnected with unconfirmed-termination notice; lean.exe & host exited 0',
      );
    }

    await context.close();

    // =========================================================================
    // PHASE 2: Ordinary Diagnostic-Only Host (notebook-local-agent.exe on 5173)
    // =========================================================================
    activeHost = spawnNativeHost(diagHostExe);
    await until(() => activeHost.isReady(), 15_000, 'ordinary diagnostic host ready');

    const diagContext = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      locale: 'en-US',
      timezoneId: 'UTC',
    });
    const diagPage = await diagContext.newPage();
    const diagPairReqIds = [];
    diagPage.on('response', async (res) => {
      try {
        const url = new URL(res.url());
        if (url.origin === ORIGIN && url.pathname === '/host/pair/start' && res.status() === 200) {
          const data = await res.json();
          if (typeof data?.request_id === 'string') diagPairReqIds.push(data.request_id);
        }
      } catch {
        // ignore
      }
    });

    await diagPage.goto(ORIGIN, { waitUntil: 'networkidle' });
    await diagPage.getByRole('button', { name: /^Local agent ·/ }).click();
    await diagPage.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    const diagPairId = await until(() => diagPairReqIds.at(-1) ?? null, 8_000, 'diagnostic pair ID');
    activeHost.proc.stdin.write(`approve ${diagPairId}\n`);
    await until(
      async () => ((await diagPage.getByTestId('agent-state').textContent()) ?? '').includes('Agent connected'),
      10_000,
      'diagnostic host connected',
    );
    await diagPage.getByRole('button', { name: 'Close connection', exact: true }).click();

    await diagPage.getByRole('button', { name: 'New notebook', exact: true }).click();
    await diagPage.getByRole('textbox', { name: 'Notebook title' }).fill('Diagnostic Only Verification');
    await diagPage.getByRole('button', { name: '＋ Add Python', exact: true }).click();
    await diagPage.getByRole('textbox', { name: 'Python source 1', exact: true }).fill(PYTHON_ADD_SOURCE);
    await diagPage.getByRole('button', { name: 'Add Lean 4 cell after 1', exact: true }).click();
    await diagPage.getByRole('textbox', { name: 'Lean 4 source 2', exact: true }).fill(samples.valid);
    await diagPage.getByRole('button', { name: 'Save notebook', exact: true }).click();
    await until(
      async () => !(await diagPage.getByRole('button', { name: 'Save notebook', exact: true }).isEnabled()),
      5_000,
      'diagnostic notebook saved',
    );

    assert.equal(await diagPage.getByTestId('python-run-btn').first().isEnabled(), false);
    assert.equal(await diagPage.getByTestId('lean-check-btn').first().isEnabled(), false);
    const bodyText = (await diagPage.locator('body').textContent()) ?? '';
    assert.match(bodyText, /Diagnostic-only (local )?host/i);
    recordPass(
      'Ordinary diagnostic-only host disables both Python Run and Lean Check Proof',
      'notebook-local-agent.exe rejected execution endpoints cleanly',
    );

    await diagContext.close();
    const diagExit = await activeHost.stopGracefully();
    activeHost = null;
    assert.equal(diagExit, 0, `Expected diagnostic host exit 0, got ${diagExit}`);

    console.log(`\nALL ${passedChecks} REAL WINDOWS LIVE ACCEPTANCE CHECKS PASSED.`);
  } finally {
    if (activeHost) {
      await activeHost.stopGracefully();
    }
    await browser.close();
  }
}

main().catch((err) => {
  console.error('\nLIVE ACCEPTANCE FAILED:', err);
  process.exitCode = 1;
});
