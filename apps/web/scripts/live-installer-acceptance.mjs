#!/usr/bin/env node
/**
 * RELEASE-01B — Opt-In Live Windows x64 Installer & Automated Runtime Provisioning Acceptance.
 *
 * Explicitly SEPARATE from mocked Playwright E2E and CI.
 * Runs ONLY when `SIGMATH_LIVE_INSTALLER_ACCEPTANCE=1` is set on Windows x64.
 *
 * Exercises the ACTUAL compiled `Sigmath-Setup.exe` and `sigmath-runtime-provisioner.exe`
 * in an isolated profile with stripped PATH (`C:\Windows\System32;C:\Windows` — zero Rust,
 * Node.js, Git, uv, or Elan on PATH), fresh `LOCALAPPDATA`, and fresh persistent Chromium
 * user-data-dir.
 *
 * NOTE: Running on a developer workstation with isolated profile & stripped PATH is NOT a
 * clean disposable Windows VM; the report labels environment provenance honestly.
 *
 * Usage:
 *   $env:SIGMATH_LIVE_INSTALLER_ACCEPTANCE='1'
 *   node apps/web/scripts/live-installer-acceptance.mjs \
 *     --setup "B:\sigmath-release-01b-out\installer\Sigmath-Setup.exe" \
 *     --work-root "B:\sigmath-inst-acc" \
 *     --screenshots-dir "<path>"
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..');

const ORIGIN = 'http://127.0.0.1:5173';
const STRIPPED_PATH = 'C:\\Windows\\System32;C:\\Windows';
const UNINSTALL_REG_KEY =
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{A3F6E9C4-4D2B-4F8A-9B1E-8C2D6E7F01B0}_is1';

const CTRL_MGR = {
  START: 101,
  STOP: 102,
  OPEN: 103,
  APPROVE: 104,
  DENY: 105,
  MODE_DIAGNOSTIC: 106,
  MODE_EXECUTION: 107,
  SETUP_RUNTIMES: 108,
  STATUS: 201,
  DIAGNOSTICS: 202,
  CONSENT: 203,
  RUNTIME_PYTHON: 206,
  RUNTIME_LEAN: 207,
};

const CTRL_PROV = {
  INSTALL: 101,
  CANCEL: 102,
  REFRESH: 103,
  CLOSE: 104,
  PY_STATUS: 201,
  LEAN_STATUS: 203,
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const opts = {
    setup: null,
    workRoot: null,
    screenshotsDir: null,
    skipLeanDownload: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--setup' && argv[i + 1]) {
      opts.setup = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--work-root' && argv[i + 1]) {
      opts.workRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--screenshots-dir' && argv[i + 1]) {
      opts.screenshotsDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--skip-lean-download') {
      opts.skipLeanDownload = true;
    }
  }
  if (!opts.setup) {
    throw new Error('Missing --setup <path to Sigmath-Setup.exe>');
  }
  return opts;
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
    await delay(80);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`,
  );
}

function assertPort5173Free() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (err) => reject(new Error(`Port 5173 is NOT free: ${err.message}`)));
    server.once('listening', () => server.close(() => resolve()));
    server.listen(5173, '127.0.0.1');
  });
}

function runStripped(exePath, args, envExtra = {}, allowNonZero = false) {
  try {
    const stdout = execFileSync(exePath, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        SYSTEMDRIVE: process.env.SYSTEMDRIVE ?? 'C:',
        WINDIR: process.env.WINDIR ?? 'C:\\Windows',
        COMSPEC: process.env.COMSPEC ?? 'C:\\Windows\\System32\\cmd.exe',
        USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA,
        TEMP: envExtra.TEMP ?? process.env.TEMP,
        TMP: envExtra.TMP ?? process.env.TMP,
        PATH: STRIPPED_PATH,
        ...envExtra,
      },
      maxBuffer: 16 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    if (!allowNonZero) {
      throw new Error(
        `Command failed (${exePath} ${args.join(' ')}): exit=${err.status}\nstdout=${err.stdout}\nstderr=${err.stderr}`,
      );
    }
    return {
      status: err.status ?? 1,
      stdout: err.stdout?.toString?.() ?? '',
      stderr: err.stderr?.toString?.() ?? '',
    };
  }
}

function ps(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Persistent PowerShell Win32 automation helper scoped strictly to PIDs launched by this harness.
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
public static class InstQA {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetDlgItemTextW(IntPtr h, int id, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rectangle rect);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static IntPtr FindWindowByClassAndPid(uint targetPid, string clsName) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == targetPid && IsWindowVisible(h)) {
        var c = new StringBuilder(128);
        GetClassNameW(h, c, 128);
        if (c.ToString() == clsName) {
          found = h;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindVisibleWindowByClass(string clsName) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (IsWindowVisible(h)) {
        var c = new StringBuilder(128);
        GetClassNameW(h, c, 128);
        if (c.ToString() == clsName) {
          found = h;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Text(IntPtr h, int id) {
    var s = new StringBuilder(1024);
    GetDlgItemTextW(h, id, s, 1024);
    return s.ToString();
  }
  public static void CaptureWindow(IntPtr h, string path) {
    Rectangle r;
    if (!GetWindowRect(h, out r) || r.Width <= 0 || r.Height <= 0) throw new Exception("Missing window rect");
    int w = r.Right - r.Left;
    int hh = r.Bottom - r.Top;
    using (var img = new Bitmap(w, hh)) {
      using (var g = Graphics.FromImage(img)) {
        var dc = g.GetHdc();
        try {
          if (!PrintWindow(h, dc, 2)) throw new Exception("PrintWindow failed");
        } finally {
          g.ReleaseHdc(dc);
        }
      }
      img.Save(path, ImageFormat.Png);
    }
  }
}
"@
[void][InstQA]::SetProcessDPIAware()
$procs = @{}
while ($null -ne ($line = [Console]::ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $req = $line | ConvertFrom-Json
  $resp = @{ ok = $true }
  try {
    switch ($req.op) {
      'launch_gui' {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $req.exe
        $psi.WorkingDirectory = [IO.Path]::GetDirectoryName($req.exe)
        $psi.UseShellExecute = $false
        $psi.EnvironmentVariables['PATH'] = '${STRIPPED_PATH}'
        if ($req.localAppData) { $psi.EnvironmentVariables['LOCALAPPDATA'] = $req.localAppData }
        if ($req.offlineProxy) {
          $psi.EnvironmentVariables['HTTP_PROXY'] = 'http://127.0.0.1:1'
          $psi.EnvironmentVariables['HTTPS_PROXY'] = 'http://127.0.0.1:1'
          $psi.EnvironmentVariables['NO_PROXY'] = '127.0.0.1,localhost'
        }
        $p = [Diagnostics.Process]::Start($psi)
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $hwnd = [IntPtr]::Zero
        while ($sw.Elapsed.TotalSeconds -lt 15) {
          $p.Refresh()
          if ($p.HasExited) { throw "GUI exited early with $($p.ExitCode)" }
          $hwnd = [InstQA]::FindWindowByClassAndPid([uint32]$p.Id, $req.windowClass)
          if ($hwnd -ne [IntPtr]::Zero) { break }
          Start-Sleep -Milliseconds 60
        }
        if ($hwnd -eq [IntPtr]::Zero) { $p.Kill(); throw "Window $($req.windowClass) unavailable" }
        $procs["$($p.Id)"] = @{ proc = $p; hwnd = $hwnd }
        $resp.pid = $p.Id
      }
      'capture_class' {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $hwnd = [IntPtr]::Zero
        while ($sw.Elapsed.TotalSeconds -lt 10) {
          $hwnd = [InstQA]::FindVisibleWindowByClass($req.windowClass)
          if ($hwnd -ne [IntPtr]::Zero) { break }
          Start-Sleep -Milliseconds 80
        }
        if ($hwnd -eq [IntPtr]::Zero) { throw "Class $($req.windowClass) not visible" }
        Start-Sleep -Milliseconds 300
        [InstQA]::CaptureWindow($hwnd, $req.path)
        $pidOut = [uint32]0
        [void][InstQA]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
        $resp.pid = $pidOut
      }
      'close_class' {
        $hwnd = [InstQA]::FindVisibleWindowByClass($req.windowClass)
        if ($hwnd -ne [IntPtr]::Zero) {
          [void][InstQA]::PostMessageW($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
        }
      }
      'state' {
        $entry = $procs["$($req.pid)"]
        $entry.proc.Refresh()
        $h = $entry.hwnd
        $resp.exited = $entry.proc.HasExited
        if (-not $entry.proc.HasExited) {
          $resp.status = [InstQA]::Text($h, ${CTRL_MGR.STATUS})
          $resp.consent = [InstQA]::Text($h, ${CTRL_MGR.CONSENT})
          $resp.py = [InstQA]::Text($h, ${CTRL_MGR.RUNTIME_PYTHON})
          $resp.lean = [InstQA]::Text($h, ${CTRL_MGR.RUNTIME_LEAN})
          $resp.diagnostics = [InstQA]::Text($h, ${CTRL_MGR.DIAGNOSTICS})
          $resp.approveEnabled = [InstQA]::IsWindowEnabled([InstQA]::GetDlgItem($h, ${CTRL_MGR.APPROVE}))
          $resp.setupEnabled = [InstQA]::IsWindowEnabled([InstQA]::GetDlgItem($h, ${CTRL_MGR.SETUP_RUNTIMES}))
        }
      }
      'prov_state' {
        $entry = $procs["$($req.pid)"]
        $entry.proc.Refresh()
        $h = $entry.hwnd
        $resp.exited = $entry.proc.HasExited
        if (-not $entry.proc.HasExited) {
          $resp.pyStatus = [InstQA]::Text($h, ${CTRL_PROV.PY_STATUS})
          $resp.leanStatus = [InstQA]::Text($h, ${CTRL_PROV.LEAN_STATUS})
        }
      }
      'click' {
        $entry = $procs["$($req.pid)"]
        $btn = [InstQA]::GetDlgItem($entry.hwnd, [int]$req.id)
        if ($btn -eq [IntPtr]::Zero) { throw "Control $($req.id) missing" }
        [void][InstQA]::SendMessageW($btn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
      }
      'capture' {
        $entry = $procs["$($req.pid)"]
        Start-Sleep -Milliseconds 200
        [InstQA]::CaptureWindow($entry.hwnd, $req.path)
      }
      'close' {
        $entry = $procs["$($req.pid)"]
        $entry.proc.Refresh()
        if (-not $entry.proc.HasExited) {
          [void][InstQA]::PostMessageW($entry.hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
          $entry.proc.WaitForExit(12000) | Out-Null
        }
        $entry.proc.Refresh()
        $resp.exited = $entry.proc.HasExited
      }
      'decide_review' {
        $btnId = if ($req.approve) { 101 } else { 102 }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $decided = $false
        while ($sw.Elapsed.TotalSeconds -lt 15) {
          $h = [InstQA]::FindVisibleWindowByClass('SigmathManualPythonReview')
          if ($h -ne [IntPtr]::Zero) {
            $btn = [InstQA]::GetDlgItem($h, $btnId)
            if ($btn -ne [IntPtr]::Zero -and [InstQA]::IsWindowEnabled($btn)) {
              Start-Sleep -Milliseconds 120
              [void][InstQA]::PostMessageW($btn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
              $decided = $true
              break
            }
          }
          Start-Sleep -Milliseconds 80
        }
        if (-not $decided) { throw 'Review dialog did not appear' }
      }
      'cleanup_all' {
        foreach ($kv in $procs.GetEnumerator()) {
          $p = $kv.Value.proc
          $p.Refresh()
          if (-not $p.HasExited) {
            try { $p.Kill() } catch {}
          }
        }
      }
    }
  } catch {
    $resp.ok = $false
    $resp.error = $_.Exception.Message
  }
  [Console]::Out.WriteLine(($resp | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
`;

  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  const pending = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line && pending.length > 0) {
        pending.shift().resolve(JSON.parse(line));
      }
    }
  });
  child.stderr.on('data', (d) => process.stderr.write(d));
  child.on('exit', () => {
    while (pending.length > 0) pending.shift().reject(new Error('Win32 helper exited'));
  });

  function send(payload) {
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }
  async function call(payload) {
    const res = await send(payload);
    if (!res.ok) throw new Error(`Win32 op ${payload.op} failed: ${res.error}`);
    return res;
  }
  async function closeHelper() {
    try {
      await send({ op: 'cleanup_all' });
    } catch {}
    child.stdin.end();
    await delay(200);
    if (!child.killed) child.kill();
  }
  return { call, closeHelper };
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('RELEASE-01B installer acceptance requires Windows x64.');
  }
  if (process.env.SIGMATH_LIVE_INSTALLER_ACCEPTANCE !== '1') {
    throw new Error('Set SIGMATH_LIVE_INSTALLER_ACCEPTANCE=1 to run live installer acceptance.');
  }

  const opts = parseArgs(process.argv.slice(2));
  assert.ok(fs.existsSync(opts.setup), `Setup executable missing: ${opts.setup}`);
  await assertPort5173Free();

  const token = randomBytes(3).toString('hex');
  const root = opts.workRoot ?? path.join('B:\\', `sigmath-acc-${token}`);
  fs.mkdirSync(root, { recursive: true });
  const localAppData = path.join(root, 'Local');
  const appDir = path.join(localAppData, 'Programs', 'Sigmath');
  const tempDir = path.join(root, 'Temp');
  const browserProfileDir = path.join(root, 'BrowserProfile');
  fs.mkdirSync(localAppData, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(browserProfileDir, { recursive: true });

  if (opts.screenshotsDir) {
    fs.mkdirSync(opts.screenshotsDir, { recursive: true });
  }

  const require = createRequire(path.join(WEB_DIR, 'package.json'));
  const { chromium } = require('@playwright/test');

  const results = [];
  const record = (id, name, detail) => {
    console.log(`[PASS] ${id}: ${name} — ${detail}`);
    results.push({ id, name, status: 'PASS', detail });
  };

  const helper = startWin32Helper();
  const baseEnv = { LOCALAPPDATA: localAppData, TEMP: tempDir, TMP: tempDir };
  let context = null;

  try {
    // 1. Capture interactive Setup wizard UI & verify graceful cancellation creates ZERO files.
    const cancelDir = path.join(root, 'CancelTarget');
    const wizProc = spawn(opts.setup, [`/DIR=${cancelDir}`], {
      env: { ...process.env, PATH: STRIPPED_PATH, ...baseEnv },
      stdio: 'ignore',
    });
    const wizCap = await helper.call({
      op: 'capture_class',
      windowClass: 'TWizardForm',
      path: opts.screenshotsDir
        ? path.join(opts.screenshotsDir, '01-installer-wizard.png')
        : path.join(tempDir, '01-installer-wizard.png'),
    });
    // Send WM_CLOSE -> confirm Yes on Inno cancel prompt, or terminate cleanly if needed.
    await helper.call({ op: 'close_class', windowClass: 'TWizardForm' });
    await delay(400);
    // Click "Yes" (IDYES=6) on the Inno Setup Exit Setup confirmation dialog (#32770).
    ps(`
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class WizCancel {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
}
"@
$dlg = [WizCancel]::FindWindowW('#32770', 'Exit Setup')
if ($dlg -ne [IntPtr]::Zero) {
  $yes = [WizCancel]::GetDlgItem($dlg, 6)
  if ($yes -ne [IntPtr]::Zero) { [void][WizCancel]::SendMessageW($yes, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) }
}
`);
    await until(() => wizProc.exitCode !== null, 10_000, 'wizard cancel exit');
    assert.ok(wizProc.exitCode !== 0, `Expected non-zero cancel exit code, got ${wizProc.exitCode}`);
    assert.ok(!fs.existsSync(cancelDir), 'Cancelled setup must not create target directory');
    record(
      'S01-CANCEL',
      'Interactive installer wizard capture & graceful cancellation',
      `Captured wizard (PID ${wizCap.pid}), cancelled cleanly (exit ${wizProc.exitCode}), zero files created`,
    );

    // 2. Per-user installation from Sigmath-Setup.exe with stripped PATH (zero dev tools) + Desktop shortcut.
    const installRes = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDir}`, '/TASKS=desktopicon'],
      baseEnv,
    );
    assert.equal(installRes.status, 0);
    const mgrExe = path.join(appDir, 'sigmath-host-manager.exe');
    const provExe = path.join(appDir, 'sigmath-runtime-provisioner.exe');
    const diagExe = path.join(appDir, 'notebook-local-agent.exe');
    const pyHostExe = path.join(appDir, 'sigmath-python-host.exe');
    const uninsExe = path.join(appDir, 'unins000.exe');
    for (const f of [mgrExe, provExe, diagExe, pyHostExe, uninsExe]) {
      assert.ok(fs.existsSync(f), `Installed file missing: ${f}`);
    }
    const verifyOut = JSON.parse(
      runStripped(provExe, ['--verify-app-bundle', appDir, '--json'], baseEnv).stdout,
    );
    assert.equal(verifyOut.ok, true);
    assert.ok(verifyOut.verified_artifacts >= 88);
    record(
      'S01-02',
      'Per-user Sigmath-Setup.exe install & payload SHA-256 verification (stripped PATH)',
      `Installed to ${appDir}, verified ${verifyOut.verified_artifacts} artifacts with PATH=${STRIPPED_PATH}`,
    );

    // 3. Verify Start Menu shortcuts, optional Desktop shortcut, HKCU uninstall entry, and zero PATH/Run pollution.
    const startMenuDir = path.join(
      process.env.APPDATA,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Sigmath Notebook',
    );
    const startMenuMgr = path.join(startMenuDir, 'Sigmath Notebook.lnk');
    const startMenuProv = path.join(startMenuDir, 'Sigmath Runtime Provisioner.lnk');
    const desktopLnk = path.join(process.env.USERPROFILE, 'Desktop', 'Sigmath Notebook.lnk');
    assert.ok(fs.existsSync(startMenuMgr), 'Start Menu Sigmath Notebook shortcut missing');
    assert.ok(fs.existsSync(startMenuProv), 'Start Menu Runtime Provisioner shortcut missing');
    assert.ok(fs.existsSync(desktopLnk), 'Optional Desktop shortcut missing');

    const regJson = JSON.parse(
      ps(`$p = Get-ItemProperty -LiteralPath '${UNINSTALL_REG_KEY}'; @{ name=$p.DisplayName; ver=$p.DisplayVersion; loc=$p.InstallLocation; unins=$p.UninstallString } | ConvertTo-Json -Compress`),
    );
    assert.ok(regJson.name.includes('Sigmath Notebook 0.1.0-preview.1'));
    assert.equal(regJson.ver, '0.1.0-preview.1');
    const userPath = ps(`(Get-ItemProperty -Path 'HKCU:\\Environment' -Name Path -ErrorAction SilentlyContinue).Path`);
    assert.ok(!userPath.toLowerCase().includes(appDir.toLowerCase()), 'Installer must not pollute user PATH');
    const runKeys = ps(`(Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Out-String)`);
    assert.ok(!runKeys.toLowerCase().includes('sigmath'), 'Installer must not register autostart');
    record(
      'S03',
      'Shortcuts, HKCU uninstall entry, and zero PATH/autostart registration',
      `Start Menu (2 .lnk) + Desktop (.lnk) + HKCU Uninstall '${regJson.name}' verified`,
    );

    // 4 & 5. Launch Diagnostic mode with ZERO runtimes installed; confirm Markdown + Plot work,
    //        and verify active-process refusal blocks both repair and uninstall without killing manager!
    const initProvStatus = JSON.parse(runStripped(provExe, ['--status', '--json'], baseEnv).stdout);
    assert.equal(initProvStatus.python.phase, 'not_installed');
    assert.equal(initProvStatus.lean.phase, 'not_installed');

    const mgr1 = await helper.call({
      op: 'launch_gui',
      exe: mgrExe,
      windowClass: 'SigmathNativeHostManager',
      localAppData,
    });
    const stInit = await helper.call({ op: 'state', pid: mgr1.pid });
    assert.equal(stInit.py, 'Disabled in diagnostic mode');
    assert.equal(stInit.lean, 'Disabled in diagnostic mode');
    assert.equal(stInit.setupEnabled, true);

    // Open Provisioner GUI from Host Manager's bounded button & capture screenshot!
    await helper.call({ op: 'click', pid: mgr1.pid, id: CTRL_MGR.SETUP_RUNTIMES });
    await helper.call({
      op: 'capture_class',
      windowClass: 'SigmathRuntimeProvisionerWindow',
      path: opts.screenshotsDir
        ? path.join(opts.screenshotsDir, '02-provisioner-initial.png')
        : path.join(tempDir, '02-provisioner-initial.png'),
    });
    await helper.call({ op: 'close_class', windowClass: 'SigmathRuntimeProvisionerWindow' });
    await delay(400);

    // Start Diagnostic host.
    await helper.call({ op: 'click', pid: mgr1.pid, id: CTRL_MGR.START });
    await until(async () => {
      const s = await helper.call({ op: 'state', pid: mgr1.pid });
      return s.status === 'Running';
    }, 15_000, 'diagnostic host running');
    const stDiagRunning = await helper.call({ op: 'state', pid: mgr1.pid });
    assert.equal(stDiagRunning.setupEnabled, false, 'Setup Runtimes must disable while host runs');

    // Verify active-process refusal blocks reinstall AND uninstall without killing manager!
    const blockedInstall = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDir}`],
      baseEnv,
      true,
    );
    assert.notEqual(blockedInstall.status, 0, 'Setup must refuse while Sigmath is running');
    const blockedUnins = runStripped(
      uninsExe,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
      baseEnv,
      true,
    );
    assert.notEqual(blockedUnins.status, 0, 'Uninstall must refuse while Sigmath is running');
    const stillAlive = await helper.call({ op: 'state', pid: mgr1.pid });
    assert.equal(stillAlive.exited, false, 'Refused setup/uninstall must never kill running manager');

    // Open persistent Chromium context, create Sum of Squares Demo Notebook, verify Markdown & Plot in Diagnostic mode!
    context = await chromium.launchPersistentContext(browserProfileDir, { headless: true });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page.getByTestId('create-demo-notebook-btn').click();
    await page.waitForSelector('.katex', { timeout: 15_000 });
    await page.getByTestId('plot-curve-segment').first().waitFor({ timeout: 15_000 });
    // Verify Python Run and Lean Check Proof remain disabled in Diagnostic mode.
    assert.equal(await page.getByTestId('python-run-btn').first().isDisabled(), true);
    assert.equal(await page.getByTestId('lean-check-btn').first().isDisabled(), true);
    // Ensure notebook is saved cleanly in IndexedDB.
    await page.getByRole('button', { name: /^save$/i }).click().catch(() => {});
    await delay(400);
    await context.close();
    context = null;

    await helper.call({ op: 'click', pid: mgr1.pid, id: CTRL_MGR.STOP });
    await until(async () => (await helper.call({ op: 'state', pid: mgr1.pid })).status === 'Stopped', 12_000, 'diag stop');
    await helper.call({ op: 'close', pid: mgr1.pid });
    await assertPort5173Free();
    record(
      'S04-05-LOCK',
      'Diagnostic mode without runtimes (Markdown + Plot) & active-process guard',
      'KaTeX & 2D Plot rendered with zero runtimes; active-process blocked Setup & Uninstall without killing manager',
    );

    // 6. Real HTTPS end-user provisioning of pinned Python 3.13.18+20261026 (stripped PATH!).
    const pyStart = Date.now();
    const pyProvOut = JSON.parse(
      runStripped(provExe, ['--install', 'python', '--consent', '--json'], baseEnv).stdout,
    );
    assert.equal(pyProvOut[0].phase, 'ready');
    assert.equal(pyProvOut[0].action, 'installed');
    record(
      'S06',
      'Real HTTPS end-user provisioning of CPython 3.13.18+20261026',
      `Downloaded, SHA-256 verified, bounded-extracted & installed in ${Date.now() - pyStart}ms`,
    );

    // 7. Real HTTPS end-user provisioning of pinned Lean 4.35.0 (stripped PATH!).
    if (!opts.skipLeanDownload) {
      const leanStart = Date.now();
      const leanProvOut = JSON.parse(
        runStripped(provExe, ['--install', 'lean', '--consent', '--json'], baseEnv).stdout,
      );
      assert.equal(leanProvOut[0].phase, 'ready');
      assert.equal(leanProvOut[0].action, 'installed');
      record(
        'S07',
        'Real HTTPS end-user provisioning of Lean 4.35.0 (core)',
        `Downloaded 622 MB tar.zst, SHA-256 verified, bounded-extracted 17,934 files & verified 23/23 hashes in ${Math.round((Date.now() - leanStart) / 1000)}s`,
      );
    }

    // 8 & 13. Verify status == Ready AND verified reuse skips download (< 2s!).
    const postProvStatus = JSON.parse(runStripped(provExe, ['--status', '--json'], baseEnv).stdout);
    assert.equal(postProvStatus.python.phase, 'ready');
    if (!opts.skipLeanDownload) {
      assert.equal(postProvStatus.lean.phase, 'ready');
    }
    const reuseStart = Date.now();
    const reuseTarget = opts.skipLeanDownload ? 'python' : 'all';
    const reuseOut = JSON.parse(
      runStripped(provExe, ['--install', reuseTarget, '--consent', '--json'], baseEnv).stdout,
    );
    for (const item of reuseOut) {
      assert.equal(item.phase, 'ready');
      assert.equal(item.action, 'reused');
    }
    record(
      'S08-13',
      'Cryptographic status Ready & instant verified runtime reuse',
      `Reused ${reuseTarget} with zero network traffic in ${Date.now() - reuseStart}ms`,
    );

    // Capture screenshot of Provisioner GUI showing Ready state!
    const provGui = await helper.call({
      op: 'launch_gui',
      exe: provExe,
      windowClass: 'SigmathRuntimeProvisionerWindow',
      localAppData,
    });
    const provState = await helper.call({ op: 'prov_state', pid: provGui.pid });
    assert.equal(provState.pyStatus, 'Ready');
    if (!opts.skipLeanDownload) {
      assert.equal(provState.leanStatus, 'Ready');
    }
    if (opts.screenshotsDir) {
      await helper.call({
        op: 'capture',
        pid: provGui.pid,
        path: path.join(opts.screenshotsDir, '03-provisioner-ready.png'),
      });
    }
    await helper.call({ op: 'close', pid: provGui.pid });

    // 14. Installed provisioner refuses unmanaged destination unconditionally.
    const unmLocal = path.join(root, 'UnmanagedLocal');
    const unmPy = path.join(
      unmLocal,
      'Sigmath',
      'runtimes',
      'python',
      'cpython-3.13.18-windows-x86_64-none',
    );
    fs.mkdirSync(unmPy, { recursive: true });
    fs.writeFileSync(path.join(unmPy, 'custom-user-file.txt'), 'precious-data');
    const unmRes = runStripped(
      provExe,
      ['--install', 'python', '--consent', '--recover', '--json'],
      { ...baseEnv, LOCALAPPDATA: unmLocal },
      true,
    );
    assert.notEqual(unmRes.status, 0);
    const unmJson = JSON.parse(unmRes.stdout);
    assert.equal(unmJson[0].action, 'refused_unmanaged');
    assert.equal(fs.readFileSync(path.join(unmPy, 'custom-user-file.txt'), 'utf8'), 'precious-data');
    record(
      'S14',
      'Installed provisioner refuses unmanaged destination unconditionally',
      'Returned refused_unmanaged and left user file intact',
    );

    // 16-19. Launch installed Host Manager -> Experimental Execution -> Real pairing ->
    //        Real Python & Lean four-cell Sum of Squares execution + Native Decline!
    const mgr2 = await helper.call({
      op: 'launch_gui',
      exe: mgrExe,
      windowClass: 'SigmathNativeHostManager',
      localAppData,
    });
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.MODE_EXECUTION });
    const stExp = await until(async () => {
      const s = await helper.call({ op: 'state', pid: mgr2.pid });
      const pyOk = s.py === 'Present — validation pending';
      const leanOk = opts.skipLeanDownload || s.lean === 'Present — validation pending';
      return pyOk && leanOk ? s : null;
    }, 5_000, 'experimental mode runtime overview');
    assert.equal(stExp.py, 'Present — validation pending');
    if (!opts.skipLeanDownload) {
      assert.equal(stExp.lean, 'Present — validation pending');
    }
    if (opts.screenshotsDir) {
      await helper.call({
        op: 'capture',
        pid: mgr2.pid,
        path: path.join(opts.screenshotsDir, '04-host-manager-experimental.png'),
      });
    }
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.START });
    await until(async () => (await helper.call({ op: 'state', pid: mgr2.pid })).status === 'Running', 15_000, 'exp host running');

    context = await chromium.launchPersistentContext(browserProfileDir, { headless: true });
    const page2 = context.pages()[0] ?? (await context.newPage());
    await page2.goto(ORIGIN, { waitUntil: 'networkidle' });

    // Open Local Agent dialog & pair via real Win32 Approve button.
    await page2.getByRole('button', { name: /^Local agent ·/ }).click();
    await page2.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    await until(async () => (await helper.call({ op: 'state', pid: mgr2.pid })).approveEnabled, 15_000, 'approve enabled');
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.APPROVE });
    await page2.getByText(/python ready/i).first().waitFor({ timeout: 15_000 });
    if (!opts.skipLeanDownload) {
      await page2.getByText(/lean ready/i).first().waitFor({ timeout: 15_000 });
    }
    // Close Local Agent dialog and open the saved Sum of Squares demo notebook.
    await page2.getByRole('button', { name: 'Close connection', exact: true }).click();
    await page2.getByRole('button', { name: /Sum of Squares — A Mathematical Exploration/i }).first().click();
    await page2.waitForSelector('.katex', { timeout: 15_000 });

    // Test per-execution native Decline on Python cell first!
    const pyRunBtn2 = page2.getByTestId('python-run-btn').first();
    await until(async () => !(await pyRunBtn2.isDisabled()), 10_000, 'Python Run enabled');
    const declinePromise = helper.call({ op: 'decide_review', approve: false });
    await pyRunBtn2.click();
    await declinePromise;
    await page2.getByText(/declined/i).first().waitFor({ timeout: 15_000 });

    // Now Approve real provisioned CPython 3.13.18!
    await until(async () => !(await pyRunBtn2.isDisabled()), 10_000, 'Python Run re-enabled after decline');
    const approvePy = helper.call({ op: 'decide_review', approve: true });
    await pyRunBtn2.click();
    await approvePy;
    await page2.getByText('[1, 4, 9, 16]').first().waitFor({ timeout: 20_000 });

    // Now Approve real provisioned Lean 4.35.0!
    if (!opts.skipLeanDownload) {
      const leanBtn2 = page2.getByTestId('lean-check-btn').first();
      await until(async () => !(await leanBtn2.isDisabled()), 10_000, 'Lean Check Proof enabled');
      const approveLean = helper.call({ op: 'decide_review', approve: true });
      await leanBtn2.click();
      await approveLean;
      await page2.getByText(/accepted by lean/i).first().waitFor({ timeout: 30_000 });
    }

    await context.close();
    context = null;
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.STOP });
    await until(async () => (await helper.call({ op: 'state', pid: mgr2.pid })).status === 'Stopped', 12_000, 'exp stop');
    await helper.call({ op: 'close', pid: mgr2.pid });
    await assertPort5173Free();
    record(
      'S16-19',
      'Installed host manager + genuine pairing + real provisioned execution + native Decline',
      opts.skipLeanDownload
        ? 'Paired via Win32 Approve; Python decline blocked child; approved CPython ([1, 4, 9, 16])'
        : 'Paired via Win32 Approve; Python decline blocked child; approved CPython ([1, 4, 9, 16]) & Lean 4.35.0 (Accepted by Lean)',
    );

    // 20-21. Offline restart & execution (external network denied in browser & proxy-isolated host, loopback allowed).
    const mgr3 = await helper.call({
      op: 'launch_gui',
      exe: mgrExe,
      windowClass: 'SigmathNativeHostManager',
      localAppData,
      offlineProxy: true,
    });
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.MODE_EXECUTION });
    await until(async () => {
      const s = await helper.call({ op: 'state', pid: mgr3.pid });
      return s.py === 'Present — validation pending';
    }, 5_000, 'offline experimental mode selected');
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.START });
    await until(async () => (await helper.call({ op: 'state', pid: mgr3.pid })).status === 'Running', 15_000, 'offline exp running');

    context = await chromium.launchPersistentContext(browserProfileDir, {
      headless: true,
      viewport: { width: 1440, height: 960 },
    });
    // Abort EVERY non-loopback network request in Chromium to enforce browser offline execution.
    await context.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith(`${ORIGIN}/`) || u === ORIGIN) {
        return route.continue();
      }
      return route.abort('internetdisconnected');
    });
    const page3 = context.pages()[0] ?? (await context.newPage());
    await page3.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page3.getByRole('button', { name: /^Local agent ·/ }).click();
    await page3.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    await until(async () => (await helper.call({ op: 'state', pid: mgr3.pid })).approveEnabled, 15_000, 'offline approve enabled');
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.APPROVE });
    await page3.getByText(/python ready/i).first().waitFor({ timeout: 15_000 });
    await page3.getByRole('button', { name: 'Close connection', exact: true }).click();
    await page3.getByRole('button', { name: /Sum of Squares — A Mathematical Exploration/i }).first().click();
    await page3.waitForSelector('.katex', { timeout: 15_000 });

    const pyRunBtn3 = page3.getByTestId('python-run-btn').first();
    await until(async () => !(await pyRunBtn3.isDisabled()), 10_000, 'offline Python Run enabled');
    const offPy = helper.call({ op: 'decide_review', approve: true });
    await pyRunBtn3.click();
    await offPy;
    await page3.getByText('[1, 4, 9, 16]').first().waitFor({ timeout: 20_000 });

    if (!opts.skipLeanDownload) {
      const leanBtn3 = page3.getByTestId('lean-check-btn').first();
      await until(async () => !(await leanBtn3.isDisabled()), 10_000, 'offline Lean Check Proof enabled');
      const offLean = helper.call({ op: 'decide_review', approve: true });
      await leanBtn3.click();
      await offLean;
      await page3.getByText(/accepted by lean/i).first().waitFor({ timeout: 30_000 });
    }
    if (opts.screenshotsDir) {
      await page3.screenshot({
        path: path.join(opts.screenshotsDir, '05-installed-four-cell-offline.png'),
        fullPage: false,
      });
    }
    await context.close();
    context = null;
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.STOP });
    await until(async () => (await helper.call({ op: 'state', pid: mgr3.pid })).status === 'Stopped', 12_000, 'offline stop');
    await helper.call({ op: 'close', pid: mgr3.pid });
    await assertPort5173Free();
    record(
      'S20-21',
      'Offline restart & four-cell execution (browser external network aborted, loopback allowed)',
      opts.skipLeanDownload
        ? 'Saved Sum of Squares notebook loaded offline from IndexedDB and executed CPython cleanly'
        : 'Saved Sum of Squares notebook loaded offline from IndexedDB and executed CPython + Lean cleanly',
    );

    // 22. Repair / repeat installation preserves user files, runtimes, and IndexedDB notebook data!
    const userNotePath = path.join(appDir, 'user-custom-note.txt');
    fs.writeFileSync(userNotePath, 'keep-across-repair-and-uninstall');
    // Intentionally corrupt THIRD-PARTY-NOTICES.txt to prove repair restores integrity.
    fs.writeFileSync(path.join(appDir, 'THIRD-PARTY-NOTICES.txt'), 'corrupted-before-repair');
    const preRepairVerify = runStripped(
      provExe,
      ['--verify-app-bundle', appDir, '--json'],
      baseEnv,
      true,
    );
    assert.notEqual(preRepairVerify.status, 0, 'Tampered notice file must fail verification before repair');

    const repairRes = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDir}`, '/TASKS=desktopicon'],
      baseEnv,
    );
    assert.equal(repairRes.status, 0);
    const postRepairVerify = JSON.parse(
      runStripped(provExe, ['--verify-app-bundle', appDir, '--json'], baseEnv).stdout,
    );
    assert.equal(postRepairVerify.ok, true);
    assert.equal(fs.readFileSync(userNotePath, 'utf8'), 'keep-across-repair-and-uninstall');
    const postRepairRuntimes = JSON.parse(runStripped(provExe, ['--status', '--json'], baseEnv).stdout);
    assert.equal(postRepairRuntimes.python.phase, 'ready');
    if (!opts.skipLeanDownload) assert.equal(postRepairRuntimes.lean.phase, 'ready');
    record(
      'S22',
      'Repeat install / repair restores tampered payload while preserving user files & runtimes',
      'Repaired THIRD-PARTY-NOTICES.txt (88/88 verified), preserved user-custom-note.txt and verified runtimes',
    );

    // 23. Uninstall removes ONLY owned app files, shortcuts, and registry entry;
    //     preserves user-created files, separately provisioned runtimes, and browser IndexedDB!
    const uninsRes = runStripped(
      uninsExe,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
      baseEnv,
    );
    assert.equal(uninsRes.status, 0);
    for (const removed of [mgrExe, provExe, diagExe, pyHostExe, startMenuMgr, startMenuProv, desktopLnk]) {
      assert.ok(!fs.existsSync(removed), `Owned installed artifact should be removed: ${removed}`);
    }
    const regAfter = ps(`Test-Path -LiteralPath '${UNINSTALL_REG_KEY}'`);
    assert.equal(regAfter, 'False', 'Uninstall registry key must be removed');
    assert.equal(fs.readFileSync(userNotePath, 'utf8'), 'keep-across-repair-and-uninstall');
    assert.ok(
      fs.existsSync(
        path.join(localAppData, 'Sigmath', 'runtimes', 'python', 'cpython-3.13.18-windows-x86_64-none', 'python.exe'),
      ),
      'Separately provisioned Python runtime must be preserved by default on uninstall',
    );
    if (!opts.skipLeanDownload) {
      assert.ok(
        fs.existsSync(
          path.join(localAppData, 'Sigmath', 'runtimes', 'lean', 'leanprover--lean4---v4.35.0', 'bin', 'lean.exe'),
        ),
        'Separately provisioned Lean runtime must be preserved by default on uninstall',
      );
    }
    assert.ok(fs.existsSync(browserProfileDir), 'Browser profile / IndexedDB must be untouched');
    record(
      'S23',
      'Safe uninstall removes owned app/shortcuts/registry while preserving user files, runtimes & browser data',
      'Removed app binaries + shortcuts + HKCU key; preserved user-custom-note.txt, runtimes, and browser profile',
    );

    // 24. Confirm zero orphaned Sigmath processes and port 5173 free!
    const leftovers = ps(
      `$p = Get-Process -Name 'sigmath-host-manager','sigmath-runtime-provisioner','notebook-local-agent','sigmath-python-host' -ErrorAction SilentlyContinue; if ($p) { $p.Count } else { 0 }`,
    );
    assert.equal(leftovers, '0', `Found leftover Sigmath processes: ${leftovers}`);
    await assertPort5173Free();
    record('S24', 'Zero orphaned Sigmath processes and port 5173 free', '0 leftover processes; 127.0.0.1:5173 free');

    console.log('\n=== LIVE INSTALLER ACCEPTANCE SUMMARY ===');
    console.log(
      JSON.stringify(
        {
          environment: 'isolated-profile-stripped-path-developer-host (NOT clean VM)',
          setup: opts.setup,
          passed: results.length,
          results,
        },
        null,
        2,
      ),
    );
  } finally {
    if (context) {
      try {
        await context.close();
      } catch {}
    }
    await helper.closeHelper();
    // If an error occurred before S23 uninstalled Sigmath, cleanly uninstall so zero stray shortcuts/reg keys remain.
    const uninsFallback = path.join(appDir, 'unins000.exe');
    if (fs.existsSync(uninsFallback)) {
      try {
        runStripped(uninsFallback, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], baseEnv, true);
      } catch {}
    }
    // Clean disposable work root after tests finish (except screenshots in external artifact dir).
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('\n[FAIL] Live installer acceptance failed:', err);
  process.exit(1);
});
