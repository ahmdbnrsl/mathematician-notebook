/**
 * Shared bounded cross-process Win32 child-control text reader for Windows QA harnesses.
 *
 * Why this exists (RELEASE-QA-01D-HARNESS):
 * - Win32 `GetDlgItemTextW` / `GetWindowTextW` does NOT send `WM_GETTEXT` across process
 *   boundaries; it reads the kernel window caption buffer only, which works for STATIC/BUTTON
 *   controls but silently returns 0 characters for cross-process EDIT controls (such as
 *   Sigmath Host Manager diagnostics control 202 and Runtime Provisioner detail controls 202/204/207).
 * - This helper resolves the child via `GetDlgItem`, verifies parent and child process ownership
 *   via `GetWindowThreadProcessId`, and retrieves Unicode text using bounded `SendMessageTimeoutW`
 *   with `WM_GETTEXTLENGTH` + `WM_GETTEXT` and `SMTO_ABORTIFHUNG` into an explicitly bounded
 *   unmanaged UTF-16 buffer.
 * - Valid empty text (`ok: true, text: ""`) is cleanly distinguished from missing controls,
 *   invalid windows, PID mismatches, process termination, timeouts, and buffer truncation.
 */

import { spawn } from 'node:child_process';

export const DEFAULT_CONTROL_TEXT_MAX_CHARS = 16384;
export const HARD_CONTROL_TEXT_MAX_CHARS = 65536;
export const DEFAULT_CONTROL_TEXT_TIMEOUT_MS = 2000;
export const HARD_CONTROL_TEXT_TIMEOUT_MS = 30000;

/**
 * Shared C# implementation embedded into PowerShell `Add-Type` blocks by both
 * `live-release-acceptance.mjs` and `live-installer-acceptance.mjs`, and tested
 * directly via `startControlReaderSession()` against real cross-process Windows GUI fixtures.
 */
export const WIN32_CONTROL_READER_CSHARP = `
public sealed class ControlTextReadResult {
  public bool Ok;
  public string Code;
  public string Error;
  public string Text;
  public int Length;
  public long ReportedLength;
  public bool Truncated;
  public int ControlId;
  public uint TargetPid;
  public uint ActualPid;
  public int Win32Error;

  public string FormatError() {
    return string.Format(
      "Win32 control read failed [code={0}, controlId={1}, targetPid={2}, actualPid={3}, win32Error={4}]: {5}",
      Code ?? "unknown",
      ControlId,
      TargetPid,
      ActualPid,
      Win32Error,
      Error ?? "unknown error"
    );
  }

  public string FormatTruncationError(int maxChars) {
    return string.Format(
      "Win32 control text truncated [controlId={0}, targetPid={1}, maxChars={2}, returnedLength={3}, reportedLength={4}]",
      ControlId,
      TargetPid,
      maxChars,
      Length,
      ReportedLength
    );
  }
}

public static class Win32ControlReader {
  public const uint WM_GETTEXT = 0x000Du;
  public const uint WM_GETTEXTLENGTH = 0x000Eu;
  public const uint SMTO_ABORTIFHUNG = 0x0002u;
  public const int ERROR_TIMEOUT = 1460;
  public const int DefaultMaxChars = ${DEFAULT_CONTROL_TEXT_MAX_CHARS};
  public const int HardMaxChars = ${HARD_CONTROL_TEXT_MAX_CHARS};
  public const uint DefaultTimeoutMs = ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}u;
  public const uint HardTimeoutMs = ${HARD_CONTROL_TEXT_TIMEOUT_MS}u;

  [DllImport("user32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsWindow(IntPtr hWnd);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr GetDlgItem(IntPtr hDlg, int nIDDlgItem);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr SendMessageTimeoutW(
    IntPtr hWnd,
    uint msg,
    UIntPtr wParam,
    IntPtr lParam,
    uint fuFlags,
    uint uTimeout,
    out UIntPtr lpdwResult
  );

  private static ControlTextReadResult Fail(
    string code,
    string error,
    int controlId,
    uint targetPid,
    uint actualPid,
    int win32Error
  ) {
    return new ControlTextReadResult {
      Ok = false,
      Code = code,
      Error = error,
      Text = null,
      Length = 0,
      ReportedLength = -1,
      Truncated = false,
      ControlId = controlId,
      TargetPid = targetPid,
      ActualPid = actualPid,
      Win32Error = win32Error
    };
  }

  private static ControlTextReadResult ClassifyMessageFailure(
    string stage,
    IntPtr ctrl,
    int controlId,
    uint targetPid,
    int win32Error,
    uint timeoutMs
  ) {
    uint postPid = 0;
    bool stillValid = IsWindow(ctrl);
    if (stillValid) {
      GetWindowThreadProcessId(ctrl, out postPid);
    }
    if (!stillValid || postPid == 0) {
      return Fail(
        "target_gone",
        stage + " failed because target control window disappeared or target process terminated",
        controlId,
        targetPid,
        postPid,
        win32Error
      );
    }
    if (postPid != targetPid) {
      return Fail(
        "control_pid_mismatch",
        stage + " aborted because control HWND ownership changed to unexpected process",
        controlId,
        targetPid,
        postPid,
        win32Error
      );
    }
    if (win32Error == ERROR_TIMEOUT || win32Error == 0) {
      return Fail(
        "timeout",
        stage + " timed out or target window was hung after " + timeoutMs + "ms",
        controlId,
        targetPid,
        postPid,
        win32Error
      );
    }
    return Fail(
      stage == "WM_GETTEXTLENGTH" ? "wm_gettextlength_failed" : "wm_gettext_failed",
      stage + " failed with Win32 error " + win32Error,
      controlId,
      targetPid,
      postPid,
      win32Error
    );
  }

  public static bool TrySendMessageTimeout(
    IntPtr ctrl,
    uint msg,
    UIntPtr wParam,
    IntPtr lParam,
    uint expectedPid,
    uint timeoutMs,
    out IntPtr result,
    out string error
  ) {
    result = IntPtr.Zero;
    error = null;
    if (timeoutMs == 0 || timeoutMs > HardTimeoutMs) {
      error = "Invalid timeoutMs " + timeoutMs + " (allowed 1.." + HardTimeoutMs + ")";
      return false;
    }
    if (ctrl == IntPtr.Zero || !IsWindow(ctrl)) {
      error = "Invalid or missing control window handle";
      return false;
    }
    uint actualPid = 0;
    GetWindowThreadProcessId(ctrl, out actualPid);
    if (actualPid == 0) {
      error = "Control window has no owning process";
      return false;
    }
    if (expectedPid != 0 && actualPid != expectedPid) {
      error = "Control PID mismatch: expected " + expectedPid + ", actual " + actualPid;
      return false;
    }
    UIntPtr rawOut;
    IntPtr ret = SendMessageTimeoutW(ctrl, msg, wParam, lParam, SMTO_ABORTIFHUNG, timeoutMs, out rawOut);
    if (ret == IntPtr.Zero) {
      int err = Marshal.GetLastWin32Error();
      bool stillValid = IsWindow(ctrl);
      if (!stillValid) {
        error = "Target control window disappeared during message send (win32=" + err + ")";
      } else if (err == ERROR_TIMEOUT || err == 0) {
        error = "Message 0x" + msg.ToString("X") + " timed out or target hung after " + timeoutMs + "ms (win32=" + err + ")";
      } else {
        error = "Message 0x" + msg.ToString("X") + " failed with Win32 error " + err;
      }
      return false;
    }
    result = unchecked((IntPtr)(long)rawOut.ToUInt64());
    return true;
  }

  public static ControlTextReadResult ReadControlText(
    IntPtr parentHwnd,
    int controlId,
    uint expectedPid,
    int maxChars = DefaultMaxChars,
    uint timeoutMs = DefaultTimeoutMs
  ) {
    if (maxChars <= 0 || maxChars > HardMaxChars) {
      return Fail(
        "invalid_arguments",
        "maxChars must be between 1 and " + HardMaxChars + " (got " + maxChars + ")",
        controlId,
        expectedPid,
        0,
        0
      );
    }
    if (timeoutMs == 0 || timeoutMs > HardTimeoutMs) {
      return Fail(
        "invalid_arguments",
        "timeoutMs must be between 1 and " + HardTimeoutMs + " (got " + timeoutMs + ")",
        controlId,
        expectedPid,
        0,
        0
      );
    }
    if (parentHwnd == IntPtr.Zero || !IsWindow(parentHwnd)) {
      return Fail(
        "invalid_parent_window",
        "Parent window handle is null or not a valid window",
        controlId,
        expectedPid,
        0,
        Marshal.GetLastWin32Error()
      );
    }

    uint parentPid = 0;
    GetWindowThreadProcessId(parentHwnd, out parentPid);
    if (parentPid == 0) {
      return Fail(
        "invalid_parent_window",
        "Parent window has no owning process",
        controlId,
        expectedPid,
        0,
        Marshal.GetLastWin32Error()
      );
    }
    if (expectedPid != 0 && parentPid != expectedPid) {
      return Fail(
        "parent_pid_mismatch",
        "Parent window belongs to PID " + parentPid + ", expected PID " + expectedPid,
        controlId,
        expectedPid,
        parentPid,
        0
      );
    }
    uint targetPid = expectedPid != 0 ? expectedPid : parentPid;

    IntPtr ctrl = GetDlgItem(parentHwnd, controlId);
    if (ctrl == IntPtr.Zero || !IsWindow(ctrl)) {
      int err = Marshal.GetLastWin32Error();
      if (!IsWindow(parentHwnd)) {
        return Fail(
          "target_gone",
          "Parent window disappeared while resolving control " + controlId,
          controlId,
          targetPid,
          0,
          err
        );
      }
      return Fail(
        "missing_control",
        "Child control ID " + controlId + " not found in target window",
        controlId,
        targetPid,
        parentPid,
        err
      );
    }

    uint ctrlPid = 0;
    GetWindowThreadProcessId(ctrl, out ctrlPid);
    if (ctrlPid == 0) {
      return Fail(
        "invalid_control_window",
        "Child control ID " + controlId + " has no owning process",
        controlId,
        targetPid,
        0,
        Marshal.GetLastWin32Error()
      );
    }
    if (ctrlPid != targetPid) {
      return Fail(
        "control_pid_mismatch",
        "Child control ID " + controlId + " belongs to PID " + ctrlPid + ", expected PID " + targetPid,
        controlId,
        targetPid,
        ctrlPid,
        0
      );
    }

    UIntPtr lenResult;
    IntPtr lenRet = SendMessageTimeoutW(
      ctrl,
      WM_GETTEXTLENGTH,
      UIntPtr.Zero,
      IntPtr.Zero,
      SMTO_ABORTIFHUNG,
      timeoutMs,
      out lenResult
    );
    if (lenRet == IntPtr.Zero) {
      int err = Marshal.GetLastWin32Error();
      return ClassifyMessageFailure("WM_GETTEXTLENGTH", ctrl, controlId, targetPid, err, timeoutMs);
    }

    ulong reportedLength = lenResult.ToUInt64();
    // Allocate one sentinel UTF-16 slot beyond maxChars (+ 1 NUL terminator = maxChars + 2)
    // so an exact maxChars string is never confused with a (maxChars + 1)-char truncated string.
    ulong maxBufferUnits = (ulong)maxChars + 2UL;
    int bufferUnits;
    if (reportedLength == 0UL) {
      bufferUnits = (int)Math.Min(maxBufferUnits, 16UL);
    } else if (reportedLength > (ulong)maxChars) {
      bufferUnits = (int)maxBufferUnits;
    } else {
      bufferUnits = (int)Math.Min(reportedLength + 2UL, maxBufferUnits);
    }
    if (bufferUnits < 2) {
      bufferUnits = 2;
    }

    int byteCount = checked(bufferUnits * 2);
    IntPtr unmanagedBuf = Marshal.AllocHGlobal(byteCount);
    try {
      Marshal.WriteInt16(unmanagedBuf, 0, 0);
      Marshal.WriteInt16(unmanagedBuf, (bufferUnits - 1) * 2, 0);

      UIntPtr copiedResult;
      IntPtr getRet = SendMessageTimeoutW(
        ctrl,
        WM_GETTEXT,
        new UIntPtr((uint)bufferUnits),
        unmanagedBuf,
        SMTO_ABORTIFHUNG,
        timeoutMs,
        out copiedResult
      );
      if (getRet == IntPtr.Zero) {
        int err = Marshal.GetLastWin32Error();
        return ClassifyMessageFailure("WM_GETTEXT", ctrl, controlId, targetPid, err, timeoutMs);
      }

      uint postCtrlPid = 0;
      bool stillValid = IsWindow(ctrl);
      if (stillValid) {
        GetWindowThreadProcessId(ctrl, out postCtrlPid);
      }
      if (stillValid && postCtrlPid != 0 && postCtrlPid != targetPid) {
        return Fail(
          "control_pid_mismatch",
          "Child control ID " + controlId + " changed owning PID to " + postCtrlPid + " during WM_GETTEXT",
          controlId,
          targetPid,
          postCtrlPid,
          0
        );
      }

      ulong copied = copiedResult.ToUInt64();
      if (copied > (ulong)(bufferUnits - 1)) {
        return Fail(
          "invalid_length_response",
          "WM_GETTEXT returned out-of-range character count " + copied + " for buffer capacity " + bufferUnits,
          controlId,
          targetPid,
          ctrlPid,
          0
        );
      }

      string rawText = copied == 0UL
        ? string.Empty
        : (Marshal.PtrToStringUni(unmanagedBuf, (int)copied) ?? string.Empty);

      bool truncated = false;
      string finalText = rawText;
      if (copied > (ulong)maxChars) {
        truncated = true;
        finalText = rawText.Substring(0, maxChars);
      } else if (copied == (ulong)(bufferUnits - 1)) {
        // The buffer filled to its exact non-NUL limit (either > maxChars or grew after WM_GETTEXTLENGTH).
        truncated = true;
        if (finalText.Length > maxChars) {
          finalText = finalText.Substring(0, maxChars);
        }
      } else if (reportedLength > (ulong)maxChars && copied == (ulong)maxChars) {
        truncated = true;
      }

      return new ControlTextReadResult {
        Ok = true,
        Code = "ok",
        Error = null,
        Text = finalText,
        Length = finalText.Length,
        ReportedLength = (long)Math.Min(reportedLength, (ulong)long.MaxValue),
        Truncated = truncated,
        ControlId = controlId,
        TargetPid = targetPid,
        ActualPid = ctrlPid,
        Win32Error = 0
      };
    } finally {
      Marshal.FreeHGlobal(unmanagedBuf);
    }
  }

  public static string ReadControlTextStrict(
    IntPtr parentHwnd,
    int controlId,
    uint expectedPid,
    int maxChars = DefaultMaxChars,
    uint timeoutMs = DefaultTimeoutMs,
    bool rejectTruncation = true
  ) {
    ControlTextReadResult res = ReadControlText(parentHwnd, controlId, expectedPid, maxChars, timeoutMs);
    if (!res.Ok) {
      throw new InvalidOperationException(res.FormatError());
    }
    if (rejectTruncation && res.Truncated) {
      throw new InvalidOperationException(res.FormatTruncationError(maxChars));
    }
    return res.Text;
  }
}
`;

/**
 * Validates reader options in JS before dispatching to the PowerShell Win32 helper.
 */
export function validateControlReadOptions({
  maxChars = DEFAULT_CONTROL_TEXT_MAX_CHARS,
  timeoutMs = DEFAULT_CONTROL_TEXT_TIMEOUT_MS,
} = {}) {
  if (!Number.isInteger(maxChars) || maxChars <= 0 || maxChars > HARD_CONTROL_TEXT_MAX_CHARS) {
    throw new RangeError(
      `maxChars must be an integer between 1 and ${HARD_CONTROL_TEXT_MAX_CHARS} (got ${maxChars}).`,
    );
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > HARD_CONTROL_TEXT_TIMEOUT_MS) {
    throw new RangeError(
      `timeoutMs must be an integer between 1 and ${HARD_CONTROL_TEXT_TIMEOUT_MS} (got ${timeoutMs}).`,
    );
  }
  return { maxChars, timeoutMs };
}

/**
 * Starts a persistent Windows PowerShell session embedding `WIN32_CONTROL_READER_CSHARP`
 * for focused cross-process QA reader testing. Fails explicitly on non-Windows platforms.
 */
export function startControlReaderSession() {
  if (process.platform !== 'win32') {
    throw new Error('Win32 cross-process control reader requires Windows (win32).');
  }

  const psScript = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
${WIN32_CONTROL_READER_CSHARP}
"@
while ($null -ne ($line = [Console]::ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $req = $line | ConvertFrom-Json
  $resp = @{ ok = $true }
  try {
    $hwnd = [IntPtr][long]$req.hwnd
    $controlId = [int]$req.controlId
    $expectedPid = if ($null -ne $req.expectedPid) { [uint32]$req.expectedPid } else { [uint32]0 }
    $maxChars = if ($null -ne $req.maxChars) { [int]$req.maxChars } else { ${DEFAULT_CONTROL_TEXT_MAX_CHARS} }
    $timeoutMs = if ($null -ne $req.timeoutMs) { [uint32]$req.timeoutMs } else { ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS} }
    if ($req.strict -eq $true) {
      $rejectTrunc = if ($null -ne $req.rejectTruncation) { [bool]$req.rejectTruncation } else { $true }
      $resp.text = [Win32ControlReader]::ReadControlTextStrict($hwnd, $controlId, $expectedPid, $maxChars, $timeoutMs, $rejectTrunc)
    } else {
      $r = [Win32ControlReader]::ReadControlText($hwnd, $controlId, $expectedPid, $maxChars, $timeoutMs)
      $resp.result = @{
        ok = $r.Ok
        code = $r.Code
        error = $r.Error
        text = $r.Text
        length = $r.Length
        reportedLength = $r.ReportedLength
        truncated = $r.Truncated
        controlId = $r.ControlId
        targetPid = $r.TargetPid
        actualPid = $r.ActualPid
        win32Error = $r.Win32Error
      }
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
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buffer = '';
  let stderr = '';
  const pending = [];

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const next = pending.shift();
      if (next) {
        try {
          next.resolve(JSON.parse(line));
        } catch (err) {
          next.reject(new Error(`Invalid control reader JSON: ${line} (${err.message})`));
        }
      }
    }
  });
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  proc.on('exit', () => {
    while (pending.length > 0) {
      pending.shift().reject(new Error(`Win32 control reader session exited prematurely. ${stderr}`));
    }
  });

  function send(payload) {
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
      proc.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  return {
    async readControlText({ hwnd, controlId, expectedPid = 0, maxChars, timeoutMs }) {
      const validated = validateControlReadOptions({ maxChars, timeoutMs });
      const res = await send({
        hwnd: Number(hwnd),
        controlId,
        expectedPid,
        maxChars: validated.maxChars,
        timeoutMs: validated.timeoutMs,
        strict: false,
      });
      if (!res.ok) {
        throw new Error(res.error || 'Control reader IPC failure');
      }
      return res.result;
    },
    async readControlTextStrict({
      hwnd,
      controlId,
      expectedPid = 0,
      maxChars,
      timeoutMs,
      rejectTruncation = true,
    }) {
      const validated = validateControlReadOptions({ maxChars, timeoutMs });
      const res = await send({
        hwnd: Number(hwnd),
        controlId,
        expectedPid,
        maxChars: validated.maxChars,
        timeoutMs: validated.timeoutMs,
        strict: true,
        rejectTruncation,
      });
      if (!res.ok) {
        throw new Error(res.error || 'Strict control read failed');
      }
      return res.text;
    },
    async close() {
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      await new Promise((resolve) => {
        if (proc.exitCode !== null) return resolve();
        const t = setTimeout(() => {
          try {
            proc.kill();
          } catch {
            // ignore
          }
          resolve();
        }, 1500);
        proc.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    },
    getStderr: () => stderr,
  };
}
