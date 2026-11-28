#!/usr/bin/env node
/**
 * RELEASE-01A — Opt-In Relocated Windows x64 Live Acceptance Harness (22 Required Checks).
 *
 * Explicitly SEPARATE from mocked Playwright E2E (`pnpm --dir apps/web test:e2e`) and CI.
 * Runs ONLY when `SIGMATH_LIVE_RELEASE_ACCEPTANCE=1` is set on Windows x64.
 *
 * - Stages the real release layout (`Sigmath/`) into a fresh disposable directory
 *   containing spaces strictly outside the repository checkout.
 * - Stages verified pinned CPython 3.13.18+20261026 and Lean 4.35.0 into a fresh
 *   disposable `%LOCALAPPDATA%` directory containing spaces outside the repository.
 * - Launches the real relocated `sigmath-host-manager.exe` (NEVER directly launching
 *   the hosts or using developer target paths).
 * - Uses ZERO mocked HTTP routes in Chromium; passive observation only.
 * - Verifies ALL 22 Section 12 live acceptance checks including nested Job Object
 *   containment, unexpected manager termination during active execution, tampered
 *   runtime & bundle fail-closed checks, and zero leakage into IndexedDB / Backup v3.
 *
 * Usage:
 *   $env:SIGMATH_LIVE_RELEASE_ACCEPTANCE='1'
 *   node apps/web/scripts/live-release-acceptance.mjs [--skip-build] [--screenshots-dir <path>]
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONTROL_TEXT_MAX_CHARS,
  DEFAULT_CONTROL_TEXT_TIMEOUT_MS,
  WIN32_CONTROL_READER_CSHARP,
} from './win32-control-reader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(WEB_DIR, '..', '..');
const LOCAL_AGENT_DIR = path.join(REPO_ROOT, 'apps', 'local-agent');

const ORIGIN = 'http://127.0.0.1:5173';
const CTRL = {
  START: 101,
  STOP: 102,
  OPEN: 103,
  APPROVE: 104,
  DENY: 105,
  MODE_DIAGNOSTIC: 106,
  MODE_EXECUTION: 107,
  STATUS: 201,
  DIAGNOSTICS: 202,
  CONSENT: 203,
  MODE_NOTICE: 204,
  CONSENT_SCOPE: 205,
  RUNTIME_PYTHON: 206,
  RUNTIME_LEAN: 207,
  RUNTIME_MATHLIB: 208,
};

const DEMO_PYTHON_SOURCE =
  'values = [n**2 for n in range(1, 5)]\nprint(values)\nprint(sum(values))';
const DEMO_LEAN_SOURCE =
  'theorem sum_first_four :\n    (1 : Nat)^2 + 2^2 + 3^2 + 4^2 = 30 := by\n  decide';
const LEAN_ERROR_SOURCE = 'example : False := by rfl';
const EXPECTED_PYTHON_RUNTIME = 'CPython 3.13.18+20261026 (windows-x86_64)';
const EXPECTED_LEAN_RUNTIME =
  'Lean 4.35.0+eb6cafb7290e8bd5f2937522d8d804f58f02bafc (x86_64-w64-windows-gnu)';

function parseArgs(argv) {
  let skipBuild = false;
  let screenshotsDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--skip-build') {
      skipBuild = true;
    } else if (argv[i] === '--screenshots-dir' && argv[i + 1]) {
      screenshotsDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { skipBuild, screenshotsDir };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sha256Hex(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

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
    await delay(60);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`,
  );
}

/**
 * Persistent PowerShell Win32 automation helper scoped strictly to the PIDs
 * launched by this acceptance harness. Communicates via newline JSON on stdio.
 */
function startWin32Helper() {
  const psScript = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public static class ReleaseQA {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out Rectangle rect);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static IntPtr FindManagerWindow(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == targetPid && IsWindowVisible(h)) {
        var c = new StringBuilder(128);
        GetClassNameW(h, c, 128);
        if (c.ToString() == "SigmathNativeHostManager") {
          found = h;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static void Capture(IntPtr h, string path) {
    Rectangle r;
    if (!GetClientRect(h, out r) || r.Width <= 0 || r.Height <= 0) throw new Exception("Missing window rect");
    using (var img = new Bitmap(r.Width, r.Height)) {
      using (var g = Graphics.FromImage(img)) {
        var dc = g.GetHdc();
        try {
          if (!PrintWindow(h, dc, 3)) throw new Exception("PrintWindow failed");
        } finally {
          g.ReleaseHdc(dc);
        }
      }
      img.Save(path, ImageFormat.Png);
    }
  }
}
${WIN32_CONTROL_READER_CSHARP}
"@
[void][ReleaseQA]::SetProcessDPIAware()
$procs = @{}
$hwndToPid = @{}
while ($null -ne ($line = [Console]::ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $req = $line | ConvertFrom-Json
  $resp = @{ ok = $true }
  try {
    switch ($req.op) {
      'launch_manager' {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $req.exe
        $psi.WorkingDirectory = [IO.Path]::GetDirectoryName($req.exe)
        $psi.UseShellExecute = $false
        $psi.EnvironmentVariables['LOCALAPPDATA'] = $req.localAppData
        $p = [Diagnostics.Process]::Start($psi)
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $hwnd = [IntPtr]::Zero
        while ($sw.Elapsed.TotalSeconds -lt 15) {
          $p.Refresh()
          if ($p.HasExited) { throw "Manager exited early with $($p.ExitCode)" }
          $hwnd = [ReleaseQA]::FindManagerWindow([uint32]$p.Id)
          if ($hwnd -ne [IntPtr]::Zero) { break }
          Start-Sleep -Milliseconds 60
        }
        if ($hwnd -eq [IntPtr]::Zero) { $p.Kill(); throw 'Manager window unavailable' }
        $procs["$($p.Id)"] = @{ proc = $p; hwnd = $hwnd }
        $hwndToPid["$($hwnd.ToInt64())"] = [uint32]$p.Id
        $resp.pid = $p.Id
        $resp.hwnd = $hwnd.ToInt64()
      }
      'read_ctrl' {
        $h = [IntPtr][long]$req.hwnd
        $id = [int]$req.id
        $hKey = "$($h.ToInt64())"
        $expectedPid = if ($null -ne $req.pid) {
          [uint32]$req.pid
        } elseif ($hwndToPid.ContainsKey($hKey)) {
          [uint32]$hwndToPid[$hKey]
        } else {
          [uint32]0
        }
        $readRes = [Win32ControlReader]::ReadControlText(
          $h,
          $id,
          $expectedPid,
          ${DEFAULT_CONTROL_TEXT_MAX_CHARS},
          ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}
        )
        if (-not $readRes.Ok) { throw $readRes.FormatError() }
        if ($readRes.Truncated) { throw $readRes.FormatTruncationError(${DEFAULT_CONTROL_TEXT_MAX_CHARS}) }
        $ctrl = [ReleaseQA]::GetDlgItem($h, $id)
        if ($ctrl -eq [IntPtr]::Zero) { throw "Control $id missing after read" }
        $chkVal = [IntPtr]::Zero
        $chkErr = ''
        if (-not [Win32ControlReader]::TrySendMessageTimeout($ctrl, 0x00F0, [UIntPtr]::Zero, [IntPtr]::Zero, $readRes.ActualPid, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, [ref]$chkVal, [ref]$chkErr)) {
          throw ("BM_GETCHECK failed for control " + $id + ": " + $chkErr)
        }
        $resp.text = $readRes.Text
        $resp.truncated = $readRes.Truncated
        $resp.enabled = [ReleaseQA]::IsWindowEnabled($ctrl)
        $resp.checked = ($chkVal.ToInt64() -eq 1)
      }
      'click_ctrl' {
        $h = [IntPtr][long]$req.hwnd
        $id = [int]$req.id
        $ctrl = [ReleaseQA]::GetDlgItem($h, $id)
        if ($ctrl -eq [IntPtr]::Zero) { throw "Control $id is missing" }
        if (-not [ReleaseQA]::IsWindowEnabled($ctrl)) { throw "Control $id is disabled" }
        if (-not [ReleaseQA]::PostMessageW($ctrl, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) { throw "PostMessage failed for $id" }
      }
      'capture_window' {
        $h = [IntPtr][long]$req.hwnd
        [ReleaseQA]::Capture($h, $req.path)
      }
      'close_manager' {
        $entry = $procs["$($req.pid)"]
        if ($entry) {
          $p = $entry.proc
          $hwnd = $entry.hwnd
          if ($p -and -not $p.HasExited) {
            [void][ReleaseQA]::PostMessageW($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
            if (-not $p.WaitForExit(10000)) {
              $p.Kill()
              [void]$p.WaitForExit(3000)
            }
          }
          if ($hwnd -ne [IntPtr]::Zero) {
            $hwndToPid.Remove("$($hwnd.ToInt64())")
          }
        }
        $procs.Remove("$($req.pid)")
      }
      'kill_manager_and_verify_tree' {
        $mPid = [int]$req.managerPid
        $hPid = [int]$req.hostPid
        $rPid = [int]$req.runtimePid
        $entry = $procs["$mPid"]
        $mp = if ($entry) { $entry.proc } else { [Diagnostics.Process]::GetProcessById($mPid) }
        $hp = [Diagnostics.Process]::GetProcessById($hPid)
        $rp = [Diagnostics.Process]::GetProcessById($rPid)
        [void]$hp.Handle
        [void]$rp.Handle
        $resp.hostAliveBefore = (-not $hp.HasExited)
        $resp.runtimeAliveBefore = (-not $rp.HasExited)
        $mp.Kill()
        $resp.managerExited = $mp.WaitForExit(3000)
        $resp.hostExited = $hp.WaitForExit(3000)
        $resp.runtimeExited = $rp.WaitForExit(3000)
        if ($entry -and $entry.hwnd -ne [IntPtr]::Zero) {
          $hwndToPid.Remove("$($entry.hwnd.ToInt64())")
        }
        $procs.Remove("$mPid")
      }
      'children' {
        $ppid = [int]$req.ppid
        $items = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$ppid" | ForEach-Object {
          @{ pid = [int]$_.ProcessId; name = $_.Name; exe = $_.ExecutablePath }
        })
        $resp.children = $items
      }
      'review_action' {
        $hostPid = [int]$req.hostPid
        $title = "Sigmath $($req.language) review " + [char]0x2014 + " $($req.requestId)"
        $digest = [string]$req.digest
        $action = [string]$req.action
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $found = $false
        $lastMetaErr = $null
        while ($sw.Elapsed.TotalSeconds -lt 15) {
          $h = [ReleaseQA]::FindWindowW('SigmathManualPythonReview', $title)
          if ($h -ne [IntPtr]::Zero) {
            [uint32]$wpid = 0
            [void][ReleaseQA]::GetWindowThreadProcessId($h, [ref]$wpid)
            if ($wpid -eq $hostPid) {
              $metaRes = [Win32ControlReader]::ReadControlText(
                $h,
                201,
                [uint32]$hostPid,
                ${DEFAULT_CONTROL_TEXT_MAX_CHARS},
                ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}
              )
              if (-not $metaRes.Ok) {
                $lastMetaErr = $metaRes.FormatError()
              } elseif ($metaRes.Truncated) {
                throw $metaRes.FormatTruncationError(${DEFAULT_CONTROL_TEXT_MAX_CHARS})
              } elseif ($metaRes.Text.Contains($digest)) {
                # Verify zero runtime child exists before approval!
                $preChildren = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$hostPid" | Where-Object {
                  $_.Name -match '^(python|lean)\.exe$'
                })
                if ($preChildren.Count -ne 0) {
                  throw "Runtime child already existed before review action!"
                }
                $btnId = if ($action -eq 'approve') { 101 } else { 102 }
                $btn = [ReleaseQA]::GetDlgItem($h, $btnId)
                if ($btn -eq [IntPtr]::Zero -or -not [ReleaseQA]::IsWindowEnabled($btn)) {
                  throw "Review button $btnId unavailable"
                }
                if (-not [ReleaseQA]::PostMessageW($btn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) {
                  throw "Review click failed"
                }
                $found = $true
                break
              }
            }
          }
          Start-Sleep -Milliseconds 30
        }
        if (-not $found) {
          $suffix = if ($lastMetaErr) { " (lastControlReadError=$lastMetaErr)" } else { '' }
          throw "Review dialog not found for title=$title hostPid=$hostPid$suffix"
        }
      }
      default { throw "Unknown op: $($req.op)" }
    }
  } catch {
    $resp.ok = $false
    $resp.error = $_.Exception.Message
  }
  [Console]::Out.WriteLine(($resp | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}
`;
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    cwd: REPO_ROOT,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  let stderr = '';
  const pending = [];
  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const next = pending.shift();
      if (next) {
        try {
          const obj = JSON.parse(line);
          if (!obj.ok) next.reject(new Error(obj.error || 'Win32 helper error'));
          else next.resolve(obj);
        } catch (err) {
          next.reject(new Error(`Invalid helper JSON: ${line} (${err.message})`));
        }
      }
    }
  });
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  return {
    call(payload) {
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        proc.stdin.write(`${JSON.stringify(payload)}\n`);
      });
    },
    close() {
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (proc.exitCode === null) proc.kill();
      }, 1500);
    },
    getStderr: () => stderr,
  };
}

async function waitStatus(helper, hwnd, expected, timeoutMs = 15_000) {
  return until(async () => {
    const r = await helper.call({ op: 'read_ctrl', hwnd, id: CTRL.STATUS });
    return r.text === expected ? r : null;
  }, timeoutMs, `manager status=${expected}`);
}

async function waitHostChild(helper, managerPid, expectedExePath) {
  return until(async () => {
    const { children } = await helper.call({ op: 'children', ppid: managerPid });
    const list = Array.isArray(children) ? children : children ? [children] : [];
    const matches = list.filter(
      (c) => c.exe && c.exe.toLowerCase() === expectedExePath.toLowerCase(),
    );
    return matches.length === 1 ? matches[0] : null;
  }, 15_000, `owned host child ${path.basename(expectedExePath)}`);
}

async function pairViaManagerGui(page, helper, managerHwnd) {
  const agentBtn = page.getByRole('button', { name: /^Local agent ·/ });
  await agentBtn.click();
  const state = page.getByTestId('agent-state');
  const connectBtn = page.getByRole('button', { name: 'Connect Local Agent', exact: true });
  await connectBtn.click();
  const code = await until(async () => {
    const loc = page.getByTestId('pair-code');
    if ((await loc.count()) === 0) return null;
    const text = (await loc.textContent())?.trim();
    return text && /^[a-f0-9]{32}$/.test(text) ? text : null;
  }, 10_000, 'browser pairing code');

  // Verify manager displays exact matching public code in CONSENT control (203)
  await until(async () => {
    const r = await helper.call({ op: 'read_ctrl', hwnd: managerHwnd, id: CTRL.CONSENT });
    return r.text.startsWith(`Pending   ${code}   `);
  }, 10_000, `manager pending code ${code}`);

  // Click real native Approve button (104)
  await helper.call({ op: 'click_ctrl', hwnd: managerHwnd, id: CTRL.APPROVE });

  await state.filter({ hasText: 'Agent connected' }).waitFor({ timeout: 10_000 });
  const closeBtn = page.getByRole('button', { name: 'Close connection', exact: true });
  await closeBtn.click();
  return code;
}

async function readIdbSnapshot(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('research-notebooks');
        req.onupgradeneeded = () => req.transaction.abort();
        req.onerror = () => reject(new Error('IndexedDB unavailable'));
        req.onsuccess = () => {
          const db = req.result;
          const version = db.version;
          const tx = db.transaction('notebooks', 'readonly');
          const all = tx.objectStore('notebooks').getAll();
          all.onsuccess = () => {
            const notebooks = all.result;
            db.close();
            resolve({ version, notebooks });
          };
          all.onerror = () => {
            db.close();
            reject(new Error('Failed to read notebooks'));
          };
        };
      }),
  );
}

async function directHostPairAndToken(helper, managerHwnd) {
  const claimSecret = randomBytes(32).toString('hex');
  const headers = {
    Origin: ORIGIN,
    'Sec-Fetch-Site': 'same-origin',
    'Content-Type': 'application/json',
  };
  const startRes = await fetch(`${ORIGIN}/host/pair/start`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ version: 1, claim_secret: claimSecret }),
  });
  assert.equal(startRes.status, 200, 'pair/start failed');
  const { request_id } = await startRes.json();
  await until(async () => {
    const r = await helper.call({ op: 'read_ctrl', hwnd: managerHwnd, id: CTRL.CONSENT });
    return r.text.startsWith(`Pending   ${request_id}   `);
  }, 10_000, 'manager pending code (direct pair)');
  await helper.call({ op: 'click_ctrl', hwnd: managerHwnd, id: CTRL.APPROVE });
  await until(async () => {
    const r = await helper.call({ op: 'read_ctrl', hwnd: managerHwnd, id: CTRL.CONSENT });
    return r.text.startsWith('Approved');
  }, 10_000, 'manager approved state');
  const claimRes = await fetch(`${ORIGIN}/host/pair/claim`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ version: 1, request_id, claim_secret: claimSecret }),
  });
  assert.equal(claimRes.status, 200, 'pair/claim failed');
  const claimed = await claimRes.json();
  return claimed.capability;
}

async function postExec(pathname, token, bodyObj) {
  const res = await fetch(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
      'X-Session-Capability': token,
    },
    body: JSON.stringify(bodyObj),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function pollTerminal(pathname, token, hostEpoch, requestId, timeoutMs = 20_000) {
  return until(async () => {
    const { status, json } = await postExec(pathname, token, {
      version: 1,
      host_epoch: hostEpoch,
      request_id: requestId,
    });
    assert.equal(status, 200);
    if (!['awaiting_review', 'running', 'cancel_requested'].includes(json.state)) {
      return json;
    }
    return null;
  }, timeoutMs, `terminal outcome for ${requestId}`);
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('SKIP: RELEASE-01A live acceptance requires Windows x64.');
    return;
  }
  if (process.env.SIGMATH_LIVE_RELEASE_ACCEPTANCE !== '1') {
    console.log('SKIP: Set SIGMATH_LIVE_RELEASE_ACCEPTANCE=1 to run relocated live acceptance.');
    return;
  }

  const { skipBuild, screenshotsDir } = parseArgs(process.argv.slice(2));
  if (screenshotsDir) {
    fs.mkdirSync(screenshotsDir, { recursive: true });
  }

  const require = createRequire(import.meta.url);
  const { chromium } = require(require.resolve('@playwright/test', { paths: [WEB_DIR] }));

  const runId = randomBytes(4).toString('hex');
  const scratchBase = path.join(fs.realpathSync.native(os.tmpdir()), `Sigmath Release 01A ${runId}`);
  const stageRoot = path.join(scratchBase, 'Relocated App Dir');
  const localAppData = path.join(scratchBase, 'Disposable Local App Data');
  const releaseDir = path.join(stageRoot, 'Sigmath');
  const managerExe = path.join(releaseDir, 'sigmath-host-manager.exe');
  const diagExe = path.join(releaseDir, 'notebook-local-agent.exe');
  const execExe = path.join(releaseDir, 'sigmath-python-host.exe');

  const results = [];
  const pass = (num, label, detail = '') => {
    const entry = `[${String(num).padStart(2, '0')}/22] PASS — ${label}${detail ? ` (${detail})` : ''}`;
    console.log(entry);
    results.push({ num, label, detail });
  };

  // Record pre-existing review-* directories in developer checkout target/ (must stay 0 new)
  const devTargetDir = path.join(LOCAL_AGENT_DIR, 'target');
  const preDevReviewDirs = fs.existsSync(devTargetDir)
    ? fs.readdirSync(devTargetDir).filter((n) => n.startsWith('review-'))
    : [];

  const helper = startWin32Helper();
  const openManagers = new Set();
  let browser = null;
  let blockerServer = null;

  try {
    console.log(`Staging release into path with spaces: ${stageRoot}`);
    console.log(`Staging verified runtimes into LocalAppData with spaces: ${localAppData}`);
    const stageArgs = [
      path.join(LOCAL_AGENT_DIR, 'scripts', 'stage-windows-release.mjs'),
      '--out',
      stageRoot,
      '--stage-runtimes-into',
      localAppData,
    ];
    if (skipBuild) stageArgs.push('--skip-build');
    execFileSync(process.execPath, stageArgs, { cwd: REPO_ROOT, stdio: 'inherit' });

    assert.ok(fs.existsSync(path.join(releaseDir, 'release-manifest.json')));

    // --- CHECK 1: Launch sigmath-host-manager.exe from relocated directory with spaces ---
    const mgr = await helper.call({
      op: 'launch_manager',
      exe: managerExe,
      localAppData,
    });
    openManagers.add(mgr.pid);
    await waitStatus(helper, mgr.hwnd, 'Stopped');
    const diagRadioInit = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_DIAGNOSTIC });
    const execRadioInit = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_EXECUTION });
    const openBtnInit = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.OPEN });
    const pyOverviewDiag = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.RUNTIME_PYTHON });
    const leanOverviewDiag = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.RUNTIME_LEAN });
    assert.equal(diagRadioInit.checked, true, 'Diagnostic must be default');
    assert.equal(execRadioInit.checked, false, 'Experimental execution must be opt-in');
    assert.equal(openBtnInit.enabled, false, 'Open Notebook must be disabled while Stopped');
    assert.equal(pyOverviewDiag.text, 'Disabled in diagnostic mode');
    assert.equal(leanOverviewDiag.text, 'Disabled in diagnostic mode');
    if (screenshotsDir) {
      await helper.call({
        op: 'capture_window',
        hwnd: mgr.hwnd,
        path: path.join(screenshotsDir, '01-manager-stopped-diagnostic.png'),
      });
    }
    pass(1, 'Launched sigmath-host-manager.exe from relocated directory with spaces', releaseDir);

    // --- CHECK 20 (early, before starting Diagnostic, or cleanly while Stopped): Port 5173 collision ---
    blockerServer = net.createServer();
    await new Promise((resolve, reject) => {
      blockerServer.once('error', reject);
      blockerServer.listen({ host: '127.0.0.1', port: 5173, exclusive: true }, resolve);
    });
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.START });
    await waitStatus(helper, mgr.hwnd, 'Error');
    const collisionDiag = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.DIAGNOSTICS });
    assert.ok(collisionDiag.text.includes('Port 5173'), `Unexpected collision msg: ${collisionDiag.text}`);
    assert.equal(blockerServer.listening, true, 'Unrelated listener must remain undisturbed');
    await new Promise((resolve) => blockerServer.close(resolve));
    blockerServer = null;
    pass(20, 'Port 5173 collision failed cleanly without terminating unrelated listener');

    // --- CHECK 2: Start Diagnostic mode & verify Open Notebook enabled only when ready ---
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.START });
    await waitStatus(helper, mgr.hwnd, 'Running');
    const diagChild = await waitHostChild(helper, mgr.pid, diagExe);
    const openBtnDiag = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.OPEN });
    const execRadioLocked = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_EXECUTION });
    assert.equal(openBtnDiag.enabled, true, 'Open Notebook must be enabled when Running');
    assert.equal(execRadioLocked.enabled, false, 'Mode switching must be disabled while Running');
    pass(2, 'Started Diagnostic mode and verified Open Notebook gating', `pid=${diagChild.pid}`);

    // Launch disposable persistent-context Chromium to preserve IndexedDB across host restarts
    const userDataDir = path.join(scratchBase, 'Chromium Profile');
    browser = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const page = browser.pages()[0] || (await browser.newPage());
    page.setDefaultTimeout(15_000);

    // --- CHECK 3: Verify Python Run & Lean Check Proof disabled in Diagnostic mode ---
    await page.goto(ORIGIN, { waitUntil: 'networkidle' });
    await pairViaManagerGui(page, helper, mgr.hwnd);
    await page.getByTestId('create-demo-notebook-btn').click();
    await page.getByRole('button', { name: /Switch or rename notebook: Sum of Squares/i }).waitFor();
    const pyRunDiag = page.getByTestId('python-run-btn').first();
    const leanCheckDiag = page.getByTestId('lean-check-btn').first();
    assert.equal(await pyRunDiag.isDisabled(), true, 'Python Run must be disabled in Diagnostic mode');
    assert.equal(await leanCheckDiag.isDisabled(), true, 'Lean Check Proof must be disabled in Diagnostic mode');
    pass(3, 'Verified Python Run and Lean Check Proof stay disabled in Diagnostic mode');

    // --- CHECK 4: Stop Diagnostic mode cleanly ---
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.STOP });
    await waitStatus(helper, mgr.hwnd, 'Stopped');
    const openBtnAfterStop = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.OPEN });
    assert.equal(openBtnAfterStop.enabled, false);
    const execRadioUnlocked = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_EXECUTION });
    assert.equal(execRadioUnlocked.enabled, true, 'Mode selection must re-enable after Stopped');
    pass(4, 'Stopped Diagnostic mode cleanly');

    // --- CHECK 5: Explicitly select & start Experimental Execution mode ---
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_EXECUTION });
    await until(async () => {
      const r = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_EXECUTION });
      return r.checked === true;
    }, 5000, 'MODE_EXECUTION checked');
    const pyOverviewExec = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.RUNTIME_PYTHON });
    const leanOverviewExec = await helper.call({ op: 'read_ctrl', hwnd: mgr.hwnd, id: CTRL.RUNTIME_LEAN });
    assert.equal(pyOverviewExec.text, 'Present — validation pending');
    assert.equal(leanOverviewExec.text, 'Present — validation pending');
    assert.ok(!pyOverviewExec.text.toLowerCase().includes('verified'));
    assert.ok(!leanOverviewExec.text.toLowerCase().includes('verified'));
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.START });
    await waitStatus(helper, mgr.hwnd, 'Running');
    const execChild = await waitHostChild(helper, mgr.pid, execExe);
    const allKids = await helper.call({ op: 'children', ppid: mgr.pid });
    const kidList = Array.isArray(allKids.children) ? allKids.children : [allKids.children];
    assert.equal(
      kidList.filter((c) => c.exe && c.exe.toLowerCase().endsWith('notebook-local-agent.exe')).length,
      0,
      'Diagnostic host must not run concurrently with Experimental Execution host',
    );
    if (screenshotsDir) {
      await helper.call({
        op: 'capture_window',
        hwnd: mgr.hwnd,
        path: path.join(screenshotsDir, '02-manager-running-experimental.png'),
      });
    }
    pass(5, 'Selected and started Experimental Execution mode', `pid=${execChild.pid}`);

    // --- CHECK 6: Pair through real native manager GUI ---
    await page.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Research Home', exact: true }).waitFor();
    await pairViaManagerGui(page, helper, mgr.hwnd);
    pass(6, 'Paired browser with Experimental Execution host via real Win32 manager Approve button');

    // --- CHECK 7, 8, 9: Four-cell Sum of Squares Demo Notebook, Markdown/KaTeX, Cartesian Plot ---
    // Open the saved Sum of Squares demo notebook from Research Home
    await page.getByRole('button', { name: /Sum of Squares — A Mathematical Exploration/i }).first().click();
    await page.getByRole('button', { name: /Switch or rename notebook: Sum of Squares/i }).waitFor();
    pass(7, 'Opened four-cell Sum of Squares Demo Notebook');

    const katexCount = await page.locator('.katex .katex-html').count();
    assert.ok(katexCount >= 1, 'Expected rendered KaTeX math in demo notebook');
    pass(8, 'Verified Markdown and KaTeX rendering', `katexNodes=${katexCount}`);

    const plotCurve = page.getByTestId('plot-curve-segment').first();
    await plotCurve.waitFor({ timeout: 10_000 });
    const dAttr = await plotCurve.getAttribute('d');
    assert.ok(dAttr && dAttr.length > 20, 'Expected plotted Cartesian x^2 SVG curve');
    pass(9, 'Verified Cartesian x^2 Plot rendering', `pathLen=${dAttr.length}`);

    // --- CHECK 10: Approve and execute Python -> [1, 4, 9, 16] and 30 ---
    const pyDigest = sha256Hex(DEMO_PYTHON_SOURCE);
    let capturedPyReqId = null;
    let capturedPyTerminal = null;
    const pyWireListener = async (res) => {
      if (res.url() === `${ORIGIN}/host/execution/python/prepare` && res.status() === 202) {
        const body = await res.json().catch(() => null);
        if (body?.request_id) capturedPyReqId = body.request_id;
      } else if (res.url() === `${ORIGIN}/host/execution/python/status` && res.status() === 200) {
        const body = await res.json().catch(() => null);
        if (body && !['awaiting_review', 'running', 'cancel_requested'].includes(body.state)) {
          capturedPyTerminal = body;
        }
      }
    };
    page.on('response', pyWireListener);
    const pyRunBtn = page.getByTestId('python-run-btn').first();
    await until(async () => !(await pyRunBtn.isDisabled()), 10_000, 'Python Run enabled');
    await pyRunBtn.click();
    const pyReqId = await until(() => capturedPyReqId, 10_000, 'Python prepare request_id');

    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: pyReqId,
      digest: pyDigest,
      action: 'approve',
    });
    const pyTerm = await until(() => capturedPyTerminal, 15_000, 'Python demo terminal response');
    page.off('response', pyWireListener);
    assert.equal(pyTerm.state, 'completed');
    assert.equal(pyTerm.exit_code, 0);
    assert.equal(pyTerm.stdout.data, '[1, 4, 9, 16]\r\n30\r\n');
    assert.equal(pyTerm.cleanup_confirmed, true);
    assert.equal(pyTerm.pipes_closed, true);
    await until(async () => {
      const text = (await page.locator('body').textContent()) || '';
      return text.includes('[1, 4, 9, 16]') && text.includes('30');
    }, 10_000, 'Python demo stdout in DOM');
    pass(10, 'Executed real CPython 3.13.18 from relocated release', 'stdout=[1, 4, 9, 16] / 30');

    // --- CHECK 11: Approve and check Lean sum_first_four -> Accepted by Lean, exit 0, empty diagnostics ---
    const leanDigest = sha256Hex(DEMO_LEAN_SOURCE);
    let capturedLeanReqId = null;
    let capturedLeanTerminal = null;
    const leanWireListener = async (res) => {
      if (res.url() === `${ORIGIN}/host/execution/lean/prepare` && res.status() === 202) {
        const body = await res.json().catch(() => null);
        if (body?.request_id) capturedLeanReqId = body.request_id;
      } else if (res.url() === `${ORIGIN}/host/execution/lean/status` && res.status() === 200) {
        const body = await res.json().catch(() => null);
        if (body && !['awaiting_review', 'running', 'cancel_requested'].includes(body.state)) {
          capturedLeanTerminal = body;
        }
      }
    };
    page.on('response', leanWireListener);
    const leanCheckBtn = page.getByTestId('lean-check-btn').first();
    await until(async () => !(await leanCheckBtn.isDisabled()), 10_000, 'Lean Check Proof enabled');
    await leanCheckBtn.click();
    const leanReqId = await until(() => capturedLeanReqId, 10_000, 'Lean prepare request_id');

    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Lean',
      requestId: leanReqId,
      digest: leanDigest,
      action: 'approve',
    });
    const leanTerm = await until(() => capturedLeanTerminal, 20_000, 'Lean demo terminal response');
    page.off('response', leanWireListener);
    assert.equal(leanTerm.state, 'completed');
    assert.equal(leanTerm.exit_code, 0);
    assert.equal(leanTerm.stdout.data, '');
    assert.equal(leanTerm.stderr.data, '');
    assert.equal(leanTerm.cleanup_confirmed, true);
    assert.equal(leanTerm.pipes_closed, true);
    await until(
      async () =>
        ((await page.getByTestId('lean-output-state').first().textContent()) ?? '').includes(
          'Accepted by Lean',
        ),
      10_000,
      'Accepted by Lean in DOM',
    );
    if (screenshotsDir) {
      await page.screenshot({
        path: path.join(screenshotsDir, '03-relocated-demo-python-lean.png'),
        fullPage: true,
      });
    }
    pass(11, 'Checked real Lean 4.35.0 sum_first_four from relocated release', `Accepted by Lean, exit 0 (${leanTerm.duration_ms} ms)`);

    // Save notebook explicitly before restart/IndexedDB/Backup checks
    const saveBtn = page.getByRole('button', { name: 'Save notebook', exact: true });
    if (await saveBtn.isEnabled()) {
      await saveBtn.click();
      await page.getByRole('status').filter({ hasText: 'Saved locally' }).waitFor({ timeout: 10_000 });
    }

    // --- CHECK 12, 13, 14, 15 via direct authenticated session on the SAME relocated manager-owned host ---
    const token = await directHostPairAndToken(helper, mgr.hwnd);
    const pyCaps = await postExec('/host/execution/capabilities', token, { version: 1 });
    const leanCaps = await postExec('/host/execution/lean/capabilities', token, { version: 1 });
    assert.equal(pyCaps.status, 200);
    assert.equal(pyCaps.json.python_available, true);
    assert.equal(leanCaps.status, 200);
    assert.equal(leanCaps.json.lean_available, true);
    assert.equal(pyCaps.json.host_epoch, leanCaps.json.host_epoch);
    const epoch = pyCaps.json.host_epoch;

    // Also verify real Lean error diagnostic via relocated host
    const errReqId = randomBytes(16).toString('hex');
    const errDigest = sha256Hex(LEAN_ERROR_SOURCE);
    const errPrep = await postExec('/host/execution/lean/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: errReqId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'lean_err',
      source: LEAN_ERROR_SOURCE,
      source_sha256: errDigest,
    });
    assert.equal(errPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Lean',
      requestId: errReqId,
      digest: errDigest,
      action: 'approve',
    });
    const errTerm = await pollTerminal('/host/execution/lean/status', token, epoch, errReqId);
    assert.equal(errTerm.state, 'lean_error');
    assert.equal(errTerm.exit_code, 1);
    assert.equal(errTerm.cleanup_confirmed, true);
    assert.equal(errTerm.pipes_closed, true);

    // CHECK 12: Decline an execution request -> denied / not_approved, zero child
    const decReqId = randomBytes(16).toString('hex');
    const decSource = 'print("should_never_run")';
    const decDigest = sha256Hex(decSource);
    const decPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: decReqId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_dec',
      source: decSource,
      source_sha256: decDigest,
    });
    assert.equal(decPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: decReqId,
      digest: decDigest,
      action: 'decline',
    });
    const decTerm = await pollTerminal('/host/execution/python/status', token, epoch, decReqId);
    assert.equal(decTerm.state, 'denied');
    assert.equal(decTerm.reason, 'not_approved');
    assert.equal(decTerm.exit_code, null);
    pass(12, 'Declined execution request returned denied/not_approved with zero child');

    // CHECK 14: Global single-slot admission (Python <-> Lean)
    const slotPyId = randomBytes(16).toString('hex');
    const slotSrc = 'print(1)';
    const slotDigest = sha256Hex(slotSrc);
    const slotPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: slotPyId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_slot',
      source: slotSrc,
      source_sha256: slotDigest,
    });
    assert.equal(slotPrep.status, 202);
    const busyLean = await postExec('/host/execution/lean/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: randomBytes(16).toString('hex'),
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'lean_busy',
      source: DEMO_LEAN_SOURCE,
      source_sha256: leanDigest,
    });
    assert.equal(busyLean.status, 409);
    assert.equal(busyLean.json.code, 'busy');
    await postExec('/host/execution/python/cancel', token, {
      version: 1,
      host_epoch: epoch,
      request_id: slotPyId,
    });
    await pollTerminal('/host/execution/python/status', token, epoch, slotPyId);

    // Reverse direction: Lean occupies slot, Python receives 409 busy
    const slotLeanId = randomBytes(16).toString('hex');
    const slotLeanPrep = await postExec('/host/execution/lean/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: slotLeanId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'lean_slot',
      source: DEMO_LEAN_SOURCE,
      source_sha256: leanDigest,
    });
    assert.equal(slotLeanPrep.status, 202);
    const busyPy = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: randomBytes(16).toString('hex'),
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_busy',
      source: slotSrc,
      source_sha256: slotDigest,
    });
    assert.equal(busyPy.status, 409);
    assert.equal(busyPy.json.code, 'busy');
    await postExec('/host/execution/lean/cancel', token, {
      version: 1,
      host_epoch: epoch,
      request_id: slotLeanId,
    });
    await pollTerminal('/host/execution/lean/status', token, epoch, slotLeanId);
    pass(14, 'Verified bidirectional Python <-> Lean global single-slot admission (409 busy)');

    // CHECK 13: Cancellation (cancel_requested -> cancelled) AND Wall timeout (timed_out)
    const cancelId = randomBytes(16).toString('hex');
    const sleepSrc = 'import time\ntime.sleep(20)';
    const sleepDigest = sha256Hex(sleepSrc);
    const cancelPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: cancelId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_cancel',
      source: sleepSrc,
      source_sha256: sleepDigest,
    });
    assert.equal(cancelPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: cancelId,
      digest: sleepDigest,
      action: 'approve',
    });
    // Wait until real python.exe child is running AND staging dir exists inside disposable LOCALAPPDATA\Sigmath\work
    await until(async () => {
      const { children } = await helper.call({ op: 'children', ppid: execChild.pid });
      const list = Array.isArray(children) ? children : children ? [children] : [];
      return list.some((c) => c.name && c.name.toLowerCase() === 'python.exe');
    }, 10_000, 'running python.exe child for cancel');
    const workDir = path.join(localAppData, 'Sigmath', 'work');
    assert.ok(fs.existsSync(workDir), 'Expected release work directory under disposable LOCALAPPDATA');
    const activeReviews = fs.readdirSync(workDir).filter((n) => n.startsWith('review-'));
    assert.equal(activeReviews.length, 1, 'Expected active review staging dir under disposable LOCALAPPDATA\\Sigmath\\work');

    const cancelRes = await postExec('/host/execution/python/cancel', token, {
      version: 1,
      host_epoch: epoch,
      request_id: cancelId,
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.state, 'cancel_requested');
    const cancelTerm = await pollTerminal('/host/execution/python/status', token, epoch, cancelId);
    assert.equal(cancelTerm.state, 'cancelled');
    assert.equal(cancelTerm.cleanup_confirmed, true);
    assert.equal(cancelTerm.pipes_closed, true);

    // Wall timeout check (5s Python wall limit inside manager nested Job)
    const timeoutId = randomBytes(16).toString('hex');
    const timeoutPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: timeoutId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_timeout',
      source: sleepSrc,
      source_sha256: sleepDigest,
    });
    assert.equal(timeoutPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: timeoutId,
      digest: sleepDigest,
      action: 'approve',
    });
    const timeoutTerm = await pollTerminal('/host/execution/python/status', token, epoch, timeoutId, 15_000);
    assert.equal(timeoutTerm.state, 'timed_out');
    assert.equal(timeoutTerm.cleanup_confirmed, true);
    assert.equal(timeoutTerm.pipes_closed, true);
    pass(13, 'Verified cancellation (cancel_requested -> cancelled) and 5s wall timeout (timed_out)');

    // CHECK 15: Output limit + runtime process cleanup + pipe closure + nested Job supervision + zero dev checkout staging
    const floodId = randomBytes(16).toString('hex');
    const floodSrc = 'print("A" * 200000)';
    const floodDigest = sha256Hex(floodSrc);
    const floodPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: floodId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_flood',
      source: floodSrc,
      source_sha256: floodDigest,
    });
    assert.equal(floodPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: floodId,
      digest: floodDigest,
      action: 'approve',
    });
    const floodTerm = await pollTerminal('/host/execution/python/status', token, epoch, floodId);
    assert.equal(floodTerm.state, 'output_limit');
    assert.equal(floodTerm.cleanup_confirmed, true);
    assert.equal(floodTerm.pipes_closed, true);

    // 15b: Python memory limit enforcement (configured: 128 MiB job commit) inside manager nested Job
    const memId = randomBytes(16).toString('hex');
    const memSrc = 'data = bytearray(160 * 1024 * 1024)\nprint(len(data))';
    const memDigest = sha256Hex(memSrc);
    const memPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: memId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_mem',
      source: memSrc,
      source_sha256: memDigest,
    });
    assert.equal(memPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: memId,
      digest: memDigest,
      action: 'approve',
    });
    const memTerm = await pollTerminal('/host/execution/python/status', token, epoch, memId);
    assert.equal(memTerm.state, 'python_error');
    assert.ok(memTerm.stderr.data.includes('MemoryError'), `Expected MemoryError in stderr, got: ${memTerm.stderr.data}`);
    assert.equal(memTerm.cleanup_confirmed, true);
    assert.equal(memTerm.pipes_closed, true);

    // 15c: Active process limit enforcement (configured: 3 active processes) inside manager nested Job
    const procId = randomBytes(16).toString('hex');
    const procSrc = [
      'import subprocess, sys',
      'procs = []',
      'errs = []',
      'for _ in range(4):',
      "    try: procs.append(subprocess.Popen([sys.executable, '-I', '-S', '-c', 'import time; time.sleep(3)']))",
      "    except OSError as e: errs.append(getattr(e, 'winerror', e.errno))",
      "print(f'spawned={len(procs)} denied={len(errs)} errs={errs}')",
      'for p in procs:',
      '    p.terminate()',
      '    p.wait(timeout=2)',
    ].join('\n');
    const procDigest = sha256Hex(procSrc);
    const procPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: procId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_proc',
      source: procSrc,
      source_sha256: procDigest,
    });
    assert.equal(procPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: procId,
      digest: procDigest,
      action: 'approve',
    });
    const procTerm = await pollTerminal('/host/execution/python/status', token, epoch, procId);
    assert.equal(procTerm.state, 'completed');
    assert.ok(
      procTerm.stdout.data.includes('spawned=2 denied=2'),
      `Expected ActiveProcessLimit=3 (root + 2 children, 2 denied), got: ${procTerm.stdout.data}`,
    );
    assert.equal(procTerm.cleanup_confirmed, true);
    assert.equal(procTerm.pipes_closed, true);

    // 15d: Aggregate CPU quota / wall backstop enforcement (configured: 2 s user CPU / 5 s wall)
    const cpuId = randomBytes(16).toString('hex');
    const cpuSrc = 'x = 0\nwhile True:\n    x += 1';
    const cpuDigest = sha256Hex(cpuSrc);
    const cpuPrep = await postExec('/host/execution/python/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: cpuId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_cpu',
      source: cpuSrc,
      source_sha256: cpuDigest,
    });
    assert.equal(cpuPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Python',
      requestId: cpuId,
      digest: cpuDigest,
      action: 'approve',
    });
    const cpuTerm = await pollTerminal('/host/execution/python/status', token, epoch, cpuId, 15_000);
    assert.ok(
      cpuTerm.state === 'resource_limit' || cpuTerm.state === 'timed_out',
      `Expected resource_limit (cpu_limit) or timed_out, got state=${cpuTerm.state} reason=${cpuTerm.reason}`,
    );
    assert.equal(cpuTerm.cleanup_confirmed, true);
    assert.equal(cpuTerm.pipes_closed, true);

    // 15e: Lean-specific resource profile (configured: 512 MiB / 5 s CPU / 10 s wall) inside manager nested Job
    const leanTimeoutId = randomBytes(16).toString('hex');
    const leanSleepSrc = '#eval IO.sleep 20000';
    const leanSleepDigest = sha256Hex(leanSleepSrc);
    const leanTimeoutPrep = await postExec('/host/execution/lean/prepare', token, {
      version: 1,
      host_epoch: epoch,
      request_id: leanTimeoutId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'lean_wall',
      source: leanSleepSrc,
      source_sha256: leanSleepDigest,
    });
    assert.equal(leanTimeoutPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execChild.pid,
      language: 'Lean',
      requestId: leanTimeoutId,
      digest: leanSleepDigest,
      action: 'approve',
    });
    const leanTimeoutTerm = await pollTerminal('/host/execution/lean/status', token, epoch, leanTimeoutId, 20_000);
    assert.equal(leanTimeoutTerm.state, 'timed_out');
    assert.ok(leanTimeoutTerm.duration_ms >= 9500, `Expected Lean 10s wall profile, got ${leanTimeoutTerm.duration_ms}ms`);
    assert.equal(leanTimeoutTerm.cleanup_confirmed, true);
    assert.equal(leanTimeoutTerm.pipes_closed, true);

    const leftovers = await helper.call({ op: 'children', ppid: execChild.pid });
    const leftoverList = Array.isArray(leftovers.children) ? leftovers.children : leftovers.children ? [leftovers.children] : [];
    assert.equal(leftoverList.filter((c) => /python|lean/i.test(c.name || '')).length, 0);
    assert.equal(fs.readdirSync(workDir).filter((n) => n.startsWith('review-')).length, 0, 'Release work dir must be clean');
    const postDevReviewDirs = fs.existsSync(devTargetDir)
      ? fs.readdirSync(devTargetDir).filter((n) => n.startsWith('review-'))
      : [];
    assert.deepEqual(postDevReviewDirs, preDevReviewDirs, 'Zero staging dirs may be created in developer checkout');
    pass(
      15,
      'Verified nested Job resource limits (output, 128MiB mem, 3-proc, CPU/wall, Lean 10s wall), pipe closure, and isolated work dir',
      `mem=MemoryError proc=${procTerm.stdout.data.trim()} cpu=${cpuTerm.state}/${cpuTerm.reason}(${cpuTerm.duration_ms}ms) leanWall=${leanTimeoutTerm.duration_ms}ms`,
    );

    // --- CHECK 16 & 17: Stop/restart manager-managed host & verify IndexedDB persistence at 127.0.0.1:5173 ---
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.STOP });
    await waitStatus(helper, mgr.hwnd, 'Stopped');
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.START });
    await waitStatus(helper, mgr.hwnd, 'Running');
    const restartedExecChild = await waitHostChild(helper, mgr.pid, execExe);
    pass(16, 'Stopped and restarted manager-managed Experimental Execution host', `newPid=${restartedExecChild.pid}`);

    await page.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Research Home', exact: true }).waitFor();
    const idb = await readIdbSnapshot(page);
    assert.equal(idb.version, 3, 'Expected IndexedDB v3');
    assert.ok(idb.notebooks.some((n) => n.title.includes('Sum of Squares')), 'Expected persisted demo notebook');
    pass(17, 'Verified IndexedDB v3 notebook persistence at unchanged http://127.0.0.1:5173', `notebooks=${idb.notebooks.length}`);

    // --- CHECK 22: Zero execution secrets/outputs leak into canonical IndexedDB or Backup v3 ---
    const idbSerialized = JSON.stringify(idb.notebooks);
    assert.ok(!idbSerialized.includes('[1, 4, 9, 16]'), 'Python stdout must not persist in IndexedDB');
    assert.ok(!idbSerialized.includes('Accepted by Lean'), 'Lean status must not persist in IndexedDB');
    assert.ok(!idbSerialized.includes(token), 'Session capability must not persist in IndexedDB');
    assert.ok(!idbSerialized.includes(epoch), 'Host epoch must not persist in IndexedDB');

    await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click(),
    ]);
    const backupPath = await download.path();
    const backupText = fs.readFileSync(backupPath, 'utf8');
    const backupJson = JSON.parse(backupText);
    assert.equal(backupJson.version, 3, 'Expected Backup v3');
    assert.ok(!backupText.includes('[1, 4, 9, 16]'), 'Python stdout must not leak into Backup v3');
    assert.ok(!backupText.includes(token), 'Session capability must not leak into Backup v3');
    assert.ok(!backupText.includes(epoch), 'Host epoch must not leak into Backup v3');
    await page.keyboard.press('Escape');
    pass(22, 'Verified zero execution secrets or outputs leak into IndexedDB v3 or Backup v3');

    // --- CHECK 18: Mode switching without concurrent listeners ---
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.STOP });
    await waitStatus(helper, mgr.hwnd, 'Stopped');
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_DIAGNOSTIC });
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.START });
    await waitStatus(helper, mgr.hwnd, 'Running');
    const diagAgain = await waitHostChild(helper, mgr.pid, diagExe);
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.STOP });
    await waitStatus(helper, mgr.hwnd, 'Stopped');
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.MODE_EXECUTION });
    await helper.call({ op: 'click_ctrl', hwnd: mgr.hwnd, id: CTRL.START });
    await waitStatus(helper, mgr.hwnd, 'Running');
    const execForKill = await waitHostChild(helper, mgr.pid, execExe);
    pass(18, 'Verified mode switching Experimental -> Diagnostic -> Experimental with zero concurrent listeners', `diagPid=${diagAgain.pid} execPid=${execForKill.pid}`);

    // --- CHECK 21: Unexpected manager termination kills BOTH host AND active runtime child via Nested Job Object ---
    const killToken = await directHostPairAndToken(helper, mgr.hwnd);
    const killCaps = await postExec('/host/execution/capabilities', killToken, { version: 1 });
    const killEpoch = killCaps.json.host_epoch;
    const killReqId = randomBytes(16).toString('hex');
    const killSrc = 'import time\ntime.sleep(30)';
    const killDigest = sha256Hex(killSrc);
    const killPrep = await postExec('/host/execution/python/prepare', killToken, {
      version: 1,
      host_epoch: killEpoch,
      request_id: killReqId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'py_kill',
      source: killSrc,
      source_sha256: killDigest,
    });
    assert.equal(killPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: execForKill.pid,
      language: 'Python',
      requestId: killReqId,
      digest: killDigest,
      action: 'approve',
    });
    const activePy = await until(async () => {
      const { children } = await helper.call({ op: 'children', ppid: execForKill.pid });
      const list = Array.isArray(children) ? children : children ? [children] : [];
      return list.find((c) => c.name && c.name.toLowerCase() === 'python.exe') || null;
    }, 10_000, 'active python.exe child before manager kill');

    const killResult = await helper.call({
      op: 'kill_manager_and_verify_tree',
      managerPid: mgr.pid,
      hostPid: execForKill.pid,
      runtimePid: activePy.pid,
    });
    openManagers.delete(mgr.pid);
    assert.equal(killResult.hostAliveBefore, true, 'Host must be alive before manager kill');
    assert.equal(killResult.runtimeAliveBefore, true, 'Python child must be alive before manager kill');
    assert.equal(killResult.managerExited, true, 'Manager kill unconfirmed');
    assert.equal(killResult.hostExited, true, 'Host must terminate on manager Job close');
    assert.equal(killResult.runtimeExited, true, 'Active Python child must terminate recursively via nested Job Object');
    // Confirm FILE_FLAG_DELETE_ON_CLOSE removed source.py immediately upon abrupt host kill.
    const postKillFiles = fs
      .readdirSync(workDir)
      .filter((n) => n.startsWith('review-'))
      .flatMap((d) => fs.readdirSync(path.join(workDir, d)));
    assert.ok(!postKillFiles.includes('source.py'), `Staged source.py must auto-delete on close, found: ${postKillFiles}`);

    // 21b: Unexpected manager kill during active Lean 4 child also recursively terminates both host & lean.exe!
    const mgrLeanKill = await helper.call({
      op: 'launch_manager',
      exe: managerExe,
      localAppData,
    });
    openManagers.add(mgrLeanKill.pid);
    await waitStatus(helper, mgrLeanKill.hwnd, 'Stopped');
    await helper.call({ op: 'click_ctrl', hwnd: mgrLeanKill.hwnd, id: CTRL.MODE_EXECUTION });
    await helper.call({ op: 'click_ctrl', hwnd: mgrLeanKill.hwnd, id: CTRL.START });
    await waitStatus(helper, mgrLeanKill.hwnd, 'Running');
    const leanKillHost = await waitHostChild(helper, mgrLeanKill.pid, execExe);
    const leanKillToken = await directHostPairAndToken(helper, mgrLeanKill.hwnd);
    const leanKillEpoch = (await postExec('/host/execution/lean/capabilities', leanKillToken, { version: 1 })).json.host_epoch;
    const leanKillReqId = randomBytes(16).toString('hex');
    const leanKillSrc = '#eval IO.sleep 30000';
    const leanKillDigest = sha256Hex(leanKillSrc);
    const leanKillPrep = await postExec('/host/execution/lean/prepare', leanKillToken, {
      version: 1,
      host_epoch: leanKillEpoch,
      request_id: leanKillReqId,
      notebook_id: 'rel-qa',
      notebook_revision: 1,
      cell_id: 'lean_kill',
      source: leanKillSrc,
      source_sha256: leanKillDigest,
    });
    assert.equal(leanKillPrep.status, 202);
    await helper.call({
      op: 'review_action',
      hostPid: leanKillHost.pid,
      language: 'Lean',
      requestId: leanKillReqId,
      digest: leanKillDigest,
      action: 'approve',
    });
    const activeLean = await until(async () => {
      const { children } = await helper.call({ op: 'children', ppid: leanKillHost.pid });
      const list = Array.isArray(children) ? children : children ? [children] : [];
      return list.find((c) => c.name && c.name.toLowerCase() === 'lean.exe') || null;
    }, 10_000, 'active lean.exe child before manager kill');
    const leanKillResult = await helper.call({
      op: 'kill_manager_and_verify_tree',
      managerPid: mgrLeanKill.pid,
      hostPid: leanKillHost.pid,
      runtimePid: activeLean.pid,
    });
    openManagers.delete(mgrLeanKill.pid);
    assert.equal(leanKillResult.hostAliveBefore, true);
    assert.equal(leanKillResult.runtimeAliveBefore, true);
    assert.equal(leanKillResult.managerExited, true);
    assert.equal(leanKillResult.hostExited, true);
    assert.equal(leanKillResult.runtimeExited, true);

    pass(
      21,
      'Unexpected manager termination recursively killed host + active Python and Lean children via nested Job Object',
      `pyHost=${execForKill.pid}/py=${activePy.pid} leanHost=${leanKillHost.pid}/lean=${activeLean.pid} source.py_deleted=true`,
    );

    // --- CHECK 19: Missing, invalid, and tampered runtimes AND tampered notebook-web fail closed truthfully ---
    // 19a: Empty disposable LOCALAPPDATA -> both python_available & lean_available MUST be false (proves zero dev/Elan/PATH fallback!)
    const emptyLocalApp = path.join(scratchBase, 'Empty Local App Data');
    fs.mkdirSync(emptyLocalApp, { recursive: true });
    const mgrEmpty = await helper.call({
      op: 'launch_manager',
      exe: managerExe,
      localAppData: emptyLocalApp,
    });
    openManagers.add(mgrEmpty.pid);
    await waitStatus(helper, mgrEmpty.hwnd, 'Stopped');
    await helper.call({ op: 'click_ctrl', hwnd: mgrEmpty.hwnd, id: CTRL.MODE_EXECUTION });
    await helper.call({ op: 'click_ctrl', hwnd: mgrEmpty.hwnd, id: CTRL.START });
    await waitStatus(helper, mgrEmpty.hwnd, 'Running');
    const emptyToken = await directHostPairAndToken(helper, mgrEmpty.hwnd);
    const missingPy = await postExec('/host/execution/capabilities', emptyToken, { version: 1 });
    const missingLean = await postExec('/host/execution/lean/capabilities', emptyToken, { version: 1 });
    assert.equal(missingPy.json.python_available, false, 'Missing Python runtime must fail closed (zero checkout fallback)');
    assert.equal(missingLean.json.lean_available, false, 'Missing Lean runtime must fail closed (zero Elan fallback)');
    await helper.call({ op: 'close_manager', pid: mgrEmpty.pid });
    openManagers.delete(mgrEmpty.pid);

    // 19b: Tampered Python & Lean binaries under LOCALAPPDATA -> both MUST fail closed!
    const tamperLocalApp = path.join(scratchBase, 'Tampered Local App Data');
    const fakePyDir = path.join(tamperLocalApp, 'Sigmath', 'runtimes', 'python', 'cpython-3.13.18-windows-x86_64-none');
    const fakeLeanDir = path.join(tamperLocalApp, 'Sigmath', 'runtimes', 'lean', 'leanprover--lean4---v4.35.0', 'bin');
    fs.mkdirSync(fakePyDir, { recursive: true });
    fs.mkdirSync(fakeLeanDir, { recursive: true });
    fs.writeFileSync(path.join(fakePyDir, 'BUILD'), '20261026\n');
    fs.writeFileSync(path.join(fakePyDir, 'python.exe'), 'TAMPERED_PYTHON_BINARY');
    fs.writeFileSync(path.join(fakeLeanDir, 'lean.exe'), 'TAMPERED_LEAN_BINARY');
    const mgrTamperRt = await helper.call({
      op: 'launch_manager',
      exe: managerExe,
      localAppData: tamperLocalApp,
    });
    openManagers.add(mgrTamperRt.pid);
    await waitStatus(helper, mgrTamperRt.hwnd, 'Stopped');
    await helper.call({ op: 'click_ctrl', hwnd: mgrTamperRt.hwnd, id: CTRL.MODE_EXECUTION });
    await helper.call({ op: 'click_ctrl', hwnd: mgrTamperRt.hwnd, id: CTRL.START });
    await waitStatus(helper, mgrTamperRt.hwnd, 'Running');
    const tamperToken = await directHostPairAndToken(helper, mgrTamperRt.hwnd);
    const badPy = await postExec('/host/execution/capabilities', tamperToken, { version: 1 });
    const badLean = await postExec('/host/execution/lean/capabilities', tamperToken, { version: 1 });
    assert.equal(badPy.json.python_available, false, 'Tampered Python must fail closed');
    assert.equal(badLean.json.lean_available, false, 'Tampered Lean must fail closed');
    await helper.call({ op: 'close_manager', pid: mgrTamperRt.pid });
    openManagers.delete(mgrTamperRt.pid);

    // 19c: Tampered notebook-web bundle -> manager fails closed with bundle error!
    const tamperAppDir = path.join(scratchBase, 'Tampered Bundle Dir', 'Sigmath');
    fs.cpSync(releaseDir, tamperAppDir, { recursive: true });
    fs.appendFileSync(path.join(tamperAppDir, 'notebook-web', 'index.html'), '\n<!-- tampered -->\n');
    const mgrTamperBundle = await helper.call({
      op: 'launch_manager',
      exe: path.join(tamperAppDir, 'sigmath-host-manager.exe'),
      localAppData,
    });
    openManagers.add(mgrTamperBundle.pid);
    await waitStatus(helper, mgrTamperBundle.hwnd, 'Stopped');
    await helper.call({ op: 'click_ctrl', hwnd: mgrTamperBundle.hwnd, id: CTRL.START });
    await waitStatus(helper, mgrTamperBundle.hwnd, 'Error');
    const bundleErr = await helper.call({ op: 'read_ctrl', hwnd: mgrTamperBundle.hwnd, id: CTRL.DIAGNOSTICS });
    assert.ok(bundleErr.text.includes('bundle missing or invalid'), `Expected bundle error, got: ${bundleErr.text}`);
    await helper.call({ op: 'close_manager', pid: mgrTamperBundle.pid });
    openManagers.delete(mgrTamperBundle.pid);
    pass(19, 'Verified missing runtime, tampered Python/Lean, and tampered notebook-web all fail closed');

    assert.equal(results.length, 22, `Expected 22 completed checks, got ${results.length}`);
    console.log('\nALL 22/22 RELOCATED WINDOWS RELEASE ACCEPTANCE CHECKS PASSED.');
  } finally {
    if (blockerServer) {
      await new Promise((resolve) => blockerServer.close(resolve)).catch(() => {});
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
    for (const pid of [...openManagers]) {
      await helper.call({ op: 'close_manager', pid }).catch(() => {});
    }
    helper.close();
    // Clean up disposable scratch folder outside repo
    try {
      fs.rmSync(scratchBase, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  }
}

main().catch((err) => {
  console.error('\nRELEASE-01A LIVE ACCEPTANCE FAILED:', err);
  process.exitCode = 1;
});
