/**
 * RELEASE-QA-01D-HARNESS — Cross-Process Win32 Child-Control Reader Regression Suite.
 *
 * Explicitly separates:
 * 1. Cross-platform unit & source-contract tests (run on all platforms).
 * 2. Genuine Windows cross-process native GUI fixture tests (executed on Windows `win32`;
 *    explicitly skipped on non-Windows platforms — never reported as executed passes).
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONTROL_TEXT_MAX_CHARS,
  DEFAULT_CONTROL_TEXT_TIMEOUT_MS,
  HARD_CONTROL_TEXT_MAX_CHARS,
  HARD_CONTROL_TEXT_TIMEOUT_MS,
  WIN32_CONTROL_READER_CSHARP,
  startControlReaderSession,
  validateControlReadOptions,
} from './win32-control-reader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IS_WIN32 = process.platform === 'win32';
const WIN32_SKIP_REASON = IS_WIN32
  ? false
  : 'Requires Windows (win32) for live cross-process Win32 GUI fixture execution';

const FIXTURE_CTRL = {
  READONLY_EDIT: 202,
  STATIC_LABEL: 201,
  BUTTON_ACTION: 101,
  UNICODE_EDIT: 203,
  EMPTY_EDIT: 204,
  EMPTY_STATIC: 205,
  LONG_EDIT: 206,
  EXACT_25_EDIT: 207,
  MISSING_ID: 9999,
};

const EXPECTED_READONLY_EDIT_TEXT =
  'Port 5173 is already in use by another process.\r\nClose the conflicting listener and retry Start.';
const EXPECTED_STATIC_TEXT = 'Error';
const EXPECTED_BUTTON_TEXT = 'Start Host';
// Includes em-dash, arrow, math summation, double-struck R/Z, accented Latin, CJK, and UTF-16 surrogate pair (U+1D54F).
const EXPECTED_UNICODE_TEXT = 'Sigmath — ∑ k² → ℝ/ℤ · café · 数学 · \u{1D54F}';
const EXPECTED_LONG_TEXT =
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const EXPECTED_EXACT_25_TEXT = 'ABCDEFGHIJKLMNOPQRSTUVWXY';

/**
 * Spawns a disposable native Win32 GUI child process exposing real cross-process
 * EDIT (read-only multiline, empty, Unicode, long, exact-boundary), STATIC, and BUTTON controls,
 * plus a `WM_USER + 77` handler that blocks the UI thread for 4000ms to test bounded timeout.
 */
async function startDisposableWin32Fixture() {
  const fixtureSpec = {
    readonlyEdit: EXPECTED_READONLY_EDIT_TEXT,
    staticLabel: EXPECTED_STATIC_TEXT,
    buttonAction: EXPECTED_BUTTON_TEXT,
    unicodeEdit: EXPECTED_UNICODE_TEXT,
    longEdit: EXPECTED_LONG_TEXT,
    exact25Edit: EXPECTED_EXACT_25_TEXT,
  };
  const specB64 = Buffer.from(JSON.stringify(fixtureSpec), 'utf8').toString('base64');

  const psScript = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class QaGuiFixture {
  public const uint WS_OVERLAPPEDWINDOW = 0x00CF0000u;
  public const uint WS_CHILD = 0x40000000u;
  public const uint WS_VISIBLE = 0x10000000u;
  public const uint WS_VSCROLL = 0x00200000u;
  public const uint ES_MULTILINE = 0x0004u;
  public const uint ES_READONLY = 0x0800u;
  public const uint ES_AUTOVSCROLL = 0x0040u;
  public const uint WM_DESTROY = 0x0002u;
  public const uint WM_CLOSE = 0x0010u;
  public const uint WM_USER_HANG = 0x0400u + 77u;

  public delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct WNDCLASSEXW {
    public uint cbSize;
    public uint style;
    public IntPtr lpfnWndProc;
    public int cbClsExtra;
    public int cbWndExtra;
    public IntPtr hInstance;
    public IntPtr hIcon;
    public IntPtr hCursor;
    public IntPtr hbrBackground;
    public string lpszMenuName;
    public string lpszClassName;
    public IntPtr hIconSm;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MSG {
    public IntPtr hwnd;
    public uint message;
    public IntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public int ptX;
    public int ptY;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr GetModuleHandleW(string lpModuleName);

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern ushort RegisterClassExW(ref WNDCLASSEXW lpwcx);

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr CreateWindowExW(
    uint dwExStyle,
    string lpClassName,
    string lpWindowName,
    uint dwStyle,
    int X, int Y, int nWidth, int nHeight,
    IntPtr hWndParent,
    IntPtr hMenu,
    IntPtr hInstance,
    IntPtr lpParam
  );

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr DefWindowProcW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern void PostQuitMessage(int nExitCode);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

  [DllImport("user32.dll")]
  public static extern bool TranslateMessage(ref MSG lpMsg);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr DispatchMessageW(ref MSG lpMsg);

  [DllImport("user32.dll")]
  public static extern bool DestroyWindow(IntPtr hWnd);

  private static WndProcDelegate _proc;

  private static IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam) {
    if (msg == WM_USER_HANG) {
      int ms = wParam.ToInt32();
      if (ms <= 0) ms = 4000;
      System.Threading.Thread.Sleep(ms);
      return IntPtr.Zero;
    }
    if (msg == WM_CLOSE) {
      DestroyWindow(hWnd);
      return IntPtr.Zero;
    }
    if (msg == WM_DESTROY) {
      PostQuitMessage(0);
      return IntPtr.Zero;
    }
    return DefWindowProcW(hWnd, msg, wParam, lParam);
  }

  public static void Run(
    string readonlyEdit,
    string staticLabel,
    string buttonAction,
    string unicodeEdit,
    string longEdit,
    string exact25Edit
  ) {
    IntPtr hInst = GetModuleHandleW(null);
    _proc = new WndProcDelegate(WndProc);
    string cls = "SigmathQaCrossProcFixture_" + Guid.NewGuid().ToString("N");
    WNDCLASSEXW wc = new WNDCLASSEXW();
    wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEXW));
    wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_proc);
    wc.hInstance = hInst;
    wc.lpszClassName = cls;
    if (RegisterClassExW(ref wc) == 0) {
      throw new InvalidOperationException("RegisterClassExW failed: " + Marshal.GetLastWin32Error());
    }
    IntPtr hwnd = CreateWindowExW(
      0, cls, "Sigmath QA Fixture", WS_OVERLAPPEDWINDOW,
      -32000, -32000, 480, 320,
      IntPtr.Zero, IntPtr.Zero, hInst, IntPtr.Zero
    );
    if (hwnd == IntPtr.Zero) {
      throw new InvalidOperationException("CreateWindowExW failed: " + Marshal.GetLastWin32Error());
    }

    uint roEditStyle = WS_CHILD | WS_VISIBLE | ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | WS_VSCROLL;
    CreateWindowExW(0, "EDIT", readonlyEdit, roEditStyle, 10, 10, 440, 60, hwnd, (IntPtr)${FIXTURE_CTRL.READONLY_EDIT}, hInst, IntPtr.Zero);
    CreateWindowExW(0, "STATIC", staticLabel, WS_CHILD | WS_VISIBLE, 10, 80, 200, 20, hwnd, (IntPtr)${FIXTURE_CTRL.STATIC_LABEL}, hInst, IntPtr.Zero);
    CreateWindowExW(0, "BUTTON", buttonAction, WS_CHILD | WS_VISIBLE, 10, 110, 120, 28, hwnd, (IntPtr)${FIXTURE_CTRL.BUTTON_ACTION}, hInst, IntPtr.Zero);
    CreateWindowExW(0, "EDIT", unicodeEdit, roEditStyle, 10, 150, 440, 40, hwnd, (IntPtr)${FIXTURE_CTRL.UNICODE_EDIT}, hInst, IntPtr.Zero);
    CreateWindowExW(0, "EDIT", "", roEditStyle, 10, 195, 200, 24, hwnd, (IntPtr)${FIXTURE_CTRL.EMPTY_EDIT}, hInst, IntPtr.Zero);
    CreateWindowExW(0, "STATIC", "", WS_CHILD | WS_VISIBLE, 220, 195, 200, 24, hwnd, (IntPtr)${FIXTURE_CTRL.EMPTY_STATIC}, hInst, IntPtr.Zero);
    CreateWindowExW(0, "EDIT", longEdit, roEditStyle, 10, 225, 440, 30, hwnd, (IntPtr)${FIXTURE_CTRL.LONG_EDIT}, hInst, IntPtr.Zero);
    CreateWindowExW(0, "EDIT", exact25Edit, roEditStyle, 10, 260, 440, 24, hwnd, (IntPtr)${FIXTURE_CTRL.EXACT_25_EDIT}, hInst, IntPtr.Zero);

    Console.Out.WriteLine("READY " + System.Diagnostics.Process.GetCurrentProcess().Id + " " + hwnd.ToInt64());
    Console.Out.Flush();

    MSG msg;
    while (GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref msg);
      DispatchMessageW(ref msg);
    }
  }
}
"@
$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${specB64}'))
$spec = $json | ConvertFrom-Json
[QaGuiFixture]::Run($spec.readonlyEdit, $spec.staticLabel, $spec.buttonAction, $spec.unicodeEdit, $spec.longEdit, $spec.exact25Edit)
`;

  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for disposable Win32 GUI fixture:\nstdout=${stdout}\nstderr=${stderr}`));
    }, 15_000);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      stdout += chunk;
      const m = /READY\s+(\d+)\s+(-?\d+)/.exec(stdout);
      if (m) {
        clearTimeout(timer);
        resolve({ pid: Number.parseInt(m[1], 10), hwnd: Number.parseInt(m[2], 10) });
      }
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Disposable GUI fixture exited prematurely (${code}):\n${stderr}`));
    });
  });

  return {
    pid: ready.pid,
    hwnd: ready.hwnd,
    proc,
    async triggerHang(durationMs = 4000) {
      const postScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class HangTrigger {
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
}
"@
if (-not [HangTrigger]::PostMessageW([IntPtr][long]${ready.hwnd}, 0x044D, [IntPtr]${durationMs}, [IntPtr]::Zero)) {
  throw 'PostMessageW(WM_USER+77) failed'
}
`;
      await new Promise((resolve, reject) => {
        const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', postScript], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let err = '';
        p.stderr.on('data', (d) => {
          err += d.toString('utf8');
        });
        p.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(err || `exit=${code}`))));
      });
    },
    async terminate() {
      if (proc.exitCode === null) {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        await new Promise((resolve) => {
          if (proc.exitCode !== null) return resolve();
          const t = setTimeout(resolve, 4000);
          proc.once('exit', () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
    },
  };
}

// ============================================================================
// 1. Cross-Platform Unit & Source-Contract Checks (Not Native GUI Evidence)
// ============================================================================

test('[unit/contract] validateControlReadOptions enforces bounded maxChars and timeoutMs', () => {
  assert.deepEqual(validateControlReadOptions(), {
    maxChars: DEFAULT_CONTROL_TEXT_MAX_CHARS,
    timeoutMs: DEFAULT_CONTROL_TEXT_TIMEOUT_MS,
  });
  assert.deepEqual(validateControlReadOptions({ maxChars: 1, timeoutMs: 1 }), {
    maxChars: 1,
    timeoutMs: 1,
  });
  assert.deepEqual(
    validateControlReadOptions({
      maxChars: HARD_CONTROL_TEXT_MAX_CHARS,
      timeoutMs: HARD_CONTROL_TEXT_TIMEOUT_MS,
    }),
    {
      maxChars: HARD_CONTROL_TEXT_MAX_CHARS,
      timeoutMs: HARD_CONTROL_TEXT_TIMEOUT_MS,
    },
  );

  for (const badMax of [0, -1, HARD_CONTROL_TEXT_MAX_CHARS + 1, 1.5, Number.NaN]) {
    assert.throws(() => validateControlReadOptions({ maxChars: badMax }), RangeError);
  }
  for (const badTimeout of [0, -10, HARD_CONTROL_TEXT_TIMEOUT_MS + 1, 2.5, Number.NaN]) {
    assert.throws(() => validateControlReadOptions({ timeoutMs: badTimeout }), RangeError);
  }
});

test('[unit/contract] both maintained acceptance harnesses use shared bounded WM_GETTEXT reader, remove GetDlgItemTextW, and preserve all assertions', () => {
  const releaseSrc = fs.readFileSync(path.join(__dirname, 'live-release-acceptance.mjs'), 'utf8');
  const installerSrc = fs.readFileSync(path.join(__dirname, 'live-installer-acceptance.mjs'), 'utf8');

  // Shared C# implementation defines SendMessageTimeoutW + WM_GETTEXT + WM_GETTEXTLENGTH + SMTO_ABORTIFHUNG + GetWindowThreadProcessId
  assert.match(WIN32_CONTROL_READER_CSHARP, /SendMessageTimeoutW/);
  assert.match(WIN32_CONTROL_READER_CSHARP, /WM_GETTEXT\s*=\s*0x000Du/);
  assert.match(WIN32_CONTROL_READER_CSHARP, /WM_GETTEXTLENGTH\s*=\s*0x000Eu/);
  assert.match(WIN32_CONTROL_READER_CSHARP, /SMTO_ABORTIFHUNG\s*=\s*0x0002u/);
  assert.match(WIN32_CONTROL_READER_CSHARP, /GetWindowThreadProcessId/);
  assert.doesNotMatch(WIN32_CONTROL_READER_CSHARP, /GetDlgItemTextW/);

  // Neither maintained harness may still use defective GetDlgItemTextW
  assert.doesNotMatch(releaseSrc, /GetDlgItemTextW/);
  assert.doesNotMatch(installerSrc, /GetDlgItemTextW/);

  // Both import and embed the shared reader
  assert.match(releaseSrc, /from '\.\/win32-control-reader\.mjs'/);
  assert.match(releaseSrc, /\[Win32ControlReader\]::ReadControlText/);
  assert.match(installerSrc, /from '\.\/win32-control-reader\.mjs'/);
  assert.match(installerSrc, /\[Win32ControlReader\]::ReadControlTextStrict/);

  // Existing strict assertions remain intact in both harnesses
  assert.ok(releaseSrc.includes("collisionDiag.text.includes('Port 5173')"));
  assert.ok(releaseSrc.includes("bundleErr.text.includes('bundle missing or invalid')"));
  assert.ok(releaseSrc.includes("assert.equal(pyOverviewDiag.text, 'Disabled in diagnostic mode')"));
  assert.ok(releaseSrc.includes("assert.equal(pyOverviewExec.text, 'Present — validation pending')"));
  assert.ok(releaseSrc.includes("assert.equal(results.length, 22"));

  assert.ok(installerSrc.includes('assert.match(busySt.pyDetail, /active|running|host|another/i)'));
  assert.ok(installerSrc.includes('verifyLifecycleLockFiles'));
  assert.ok(installerSrc.includes('loadAndValidateInstallerManifest'));
  assert.ok(installerSrc.includes('resolveInstallerLockContract'));
  assert.ok(installerSrc.includes('safeCleanupRunRoot'));
});

// ============================================================================
// 2. Genuine Windows Cross-Process Native GUI Fixture Tests
// ============================================================================

test(
  '[windows-native-cross-process] reads read-only EDIT, STATIC, BUTTON, Unicode, valid empty, truncation, missing control, PID mismatch, timeout, and terminated process accurately',
  { skip: WIN32_SKIP_REASON },
  async () => {
    const reader = startControlReaderSession();
    const fixture = await startDisposableWin32Fixture();

    try {
      // 1. Read-only multiline EDIT from another process (exact Host Manager 202 / Provisioner 202 pattern)
      const roEdit = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.READONLY_EDIT,
        expectedPid: fixture.pid,
      });
      assert.equal(roEdit.ok, true);
      assert.equal(roEdit.code, 'ok');
      assert.equal(roEdit.text, EXPECTED_READONLY_EDIT_TEXT);
      assert.equal(roEdit.truncated, false);
      assert.equal(roEdit.actualPid, fixture.pid);
      assert.equal(roEdit.length, EXPECTED_READONLY_EDIT_TEXT.length);

      // 2. Ordinary STATIC and BUTTON text from another process
      const staticRes = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.STATIC_LABEL,
        expectedPid: fixture.pid,
      });
      assert.equal(staticRes.ok, true);
      assert.equal(staticRes.text, EXPECTED_STATIC_TEXT);
      assert.equal(staticRes.truncated, false);

      const buttonRes = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.BUTTON_ACTION,
        expectedPid: fixture.pid,
      });
      assert.equal(buttonRes.ok, true);
      assert.equal(buttonRes.text, EXPECTED_BUTTON_TEXT);
      assert.equal(buttonRes.truncated, false);

      // 3. Unicode text (including em-dash, math symbols, CJK, and UTF-16 surrogate pair)
      const unicodeRes = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.UNICODE_EDIT,
        expectedPid: fixture.pid,
      });
      assert.equal(unicodeRes.ok, true);
      assert.equal(unicodeRes.text, EXPECTED_UNICODE_TEXT);
      assert.equal(unicodeRes.truncated, false);

      // 4. Valid empty text on both EDIT and STATIC controls (distinct from failure!)
      const emptyEdit = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.EMPTY_EDIT,
        expectedPid: fixture.pid,
      });
      assert.equal(emptyEdit.ok, true);
      assert.equal(emptyEdit.code, 'ok');
      assert.equal(emptyEdit.text, '');
      assert.equal(emptyEdit.length, 0);
      assert.equal(emptyEdit.truncated, false);
      const emptyEditStrict = await reader.readControlTextStrict({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.EMPTY_EDIT,
        expectedPid: fixture.pid,
      });
      assert.equal(emptyEditStrict, '');

      const emptyStatic = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.EMPTY_STATIC,
        expectedPid: fixture.pid,
      });
      assert.equal(emptyStatic.ok, true);
      assert.equal(emptyStatic.text, '');
      assert.equal(emptyStatic.truncated, false);

      // 5. Missing control -> ok=false, code=missing_control, text=null, strict throws
      const missing = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.MISSING_ID,
        expectedPid: fixture.pid,
      });
      assert.equal(missing.ok, false);
      assert.equal(missing.code, 'missing_control');
      assert.equal(missing.text, null);
      await assert.rejects(
        () =>
          reader.readControlTextStrict({
            hwnd: fixture.hwnd,
            controlId: FIXTURE_CTRL.MISSING_ID,
            expectedPid: fixture.pid,
          }),
        /missing_control/i,
      );

      // 5b. Wrong expected PID & invalid parent HWND -> fail closed (never returns "")
      const wrongPid = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.READONLY_EDIT,
        expectedPid: fixture.pid + 12345,
      });
      assert.equal(wrongPid.ok, false);
      assert.equal(wrongPid.code, 'parent_pid_mismatch');
      assert.equal(wrongPid.text, null);

      const nullHwnd = await reader.readControlText({
        hwnd: 0,
        controlId: FIXTURE_CTRL.READONLY_EDIT,
        expectedPid: fixture.pid,
      });
      assert.equal(nullHwnd.ok, false);
      assert.equal(nullHwnd.code, 'invalid_parent_window');
      assert.equal(nullHwnd.text, null);

      // 6. Truncation handling + exact-boundary non-truncation
      const truncRes = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.LONG_EDIT,
        expectedPid: fixture.pid,
        maxChars: 25,
      });
      assert.equal(truncRes.ok, true);
      assert.equal(truncRes.truncated, true);
      assert.equal(truncRes.length, 25);
      assert.equal(truncRes.reportedLength, EXPECTED_LONG_TEXT.length);
      assert.equal(truncRes.text, EXPECTED_LONG_TEXT.slice(0, 25));

      await assert.rejects(
        () =>
          reader.readControlTextStrict({
            hwnd: fixture.hwnd,
            controlId: FIXTURE_CTRL.LONG_EDIT,
            expectedPid: fixture.pid,
            maxChars: 25,
            rejectTruncation: true,
          }),
        /truncated/i,
      );

      // Exact boundary: 25-char text with maxChars=25 MUST NOT report false truncation
      const exactRes = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.EXACT_25_EDIT,
        expectedPid: fixture.pid,
        maxChars: 25,
      });
      assert.equal(exactRes.ok, true);
      assert.equal(exactRes.truncated, false);
      assert.equal(exactRes.text, EXPECTED_EXACT_25_TEXT);

      // 7. Bounded timeout against an unresponsive/hung cross-process GUI thread
      await fixture.triggerHang(4000);
      await new Promise((r) => setTimeout(r, 80));
      const hangStart = Date.now();
      const timeoutRes = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.READONLY_EDIT,
        expectedPid: fixture.pid,
        timeoutMs: 250,
      });
      const hangElapsedMs = Date.now() - hangStart;
      assert.equal(timeoutRes.ok, false);
      assert.equal(timeoutRes.code, 'timeout');
      assert.equal(timeoutRes.text, null);
      assert.ok(
        hangElapsedMs < 2000,
        `Expected bounded timeout well below 4000ms fixture sleep, took ${hangElapsedMs}ms`,
      );
      await assert.rejects(
        () =>
          reader.readControlTextStrict({
            hwnd: fixture.hwnd,
            controlId: FIXTURE_CTRL.READONLY_EDIT,
            expectedPid: fixture.pid,
            timeoutMs: 250,
          }),
        /timeout/i,
      );

      // 8. Target process termination -> fails cleanly, never silently returns ""
      await fixture.terminate();
      const goneRes = await reader.readControlText({
        hwnd: fixture.hwnd,
        controlId: FIXTURE_CTRL.READONLY_EDIT,
        expectedPid: fixture.pid,
      });
      assert.equal(goneRes.ok, false);
      assert.ok(
        goneRes.code === 'invalid_parent_window' || goneRes.code === 'target_gone',
        `Expected invalid_parent_window or target_gone after termination, got ${goneRes.code}`,
      );
      assert.equal(goneRes.text, null);
      await assert.rejects(
        () =>
          reader.readControlTextStrict({
            hwnd: fixture.hwnd,
            controlId: FIXTURE_CTRL.READONLY_EDIT,
            expectedPid: fixture.pid,
          }),
        /invalid_parent_window|target_gone/i,
      );
    } finally {
      await fixture.terminate();
      await reader.close();
    }
  },
);
