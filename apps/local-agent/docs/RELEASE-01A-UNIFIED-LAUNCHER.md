# RELEASE-01A — Unified Windows Launcher & Relocatable Packaging

**Engineering review, 2026-11-26.** Branch `feature/release-01a-unified-windows-launcher`, baseline `ba5b999df472188ce9f9a4ddf05efee918de6fb5` (PR #64 / NEXT-052 merged).

> **Ownership note:** Executed by Gemini Neon under bounded, temporary owner-authorized native ownership while GPT-6.2 Astra is inactive. Astra retains permanent ownership of `apps/local-agent/**`. Zero Protocol v1 wire contracts or N01 artifacts were modified.

---

## 1. Relocatable Windows x64 Release Layout

`node apps/local-agent/scripts/stage-windows-release.mjs --out "<dir outside repo>"` builds and stages a self-contained, relocatable `Sigmath/` folder:

```text
Sigmath/
  sigmath-host-manager.exe      (Win32 GUI launcher & native pairing consent)
  notebook-local-agent.exe      (Diagnostic-only loopback host; execution routes rejected)
  sigmath-python-host.exe       (Opt-in experimental Python 3 + Lean 4 execution host)
  notebook-web/
    manifest.json               (80 verified assets, theme script hash, exact inventory)
    index.html
    assets/
    brand/
    fonts/
  release-manifest.json         (Sizes, SHA-256 hashes, x86_64-pc-windows-msvc, pins, git provenance)
```

### Verified Final Release Artifacts (`x86_64-pc-windows-msvc`)

| Artifact | Size (bytes) | SHA-256 |
|---|---:|---|
| `sigmath-host-manager.exe` | `256,512` | `ed8bcd4e02082f6812aed69d495dbed61fe94c9d4e326221c50473d9ec830b3e` |
| `notebook-local-agent.exe` | `1,326,592` | `be3db7e3f489ae83d1a72b0d4a65e08cfdfb312d37e4df0216f976d15c3e6893` |
| `sigmath-python-host.exe` | `1,773,056` | `53e3303b9a3e1b337014a5c6ec81f0d7e5594dff81477090e9221f5d37e7831a` |
| `notebook-web/manifest.json` (80 assets, 3,129,057 B) | `11,251` | `c6e70cb6796df51fb3f77241ad61fe08bee62b24db1715d743b2ca6b34d444ea` |
| `release-manifest.json` (84 artifacts total) | — | Reproducible per build timestamp; example verified run: `56182352b25ff4ef3b84153b33123502d538d0bf2a9a9c0c55dba8703caab3cb` |

Staging safety guards in `stage-windows-release.mjs`:
- Refuses any `--out` or `--stage-runtimes-into` path inside the Git repository checkout.
- Rejects symlinks, junctions, and Windows reparse points on ancestors, inputs, and destinations.
- Refuses to overwrite unknown non-empty target directories (requires empty directory or explicit `--force-replace` on a prior `release-manifest.json` directory).
- Reuses `apps/local-agent/scripts/package-notebook.mjs` and independently re-verifies every `notebook-web` asset by byte length, SHA-256, and exact inventory, plus Windows x64 PE (`MZ` + `PE\0\0\x64\x86`) headers on all three executables.
- Explicitly checks that zero N01/spike/Mathlib/user-data files enter the release directory.

---

## 2. Unified Native Manager (`sigmath-host-manager.exe`)

Extended `apps/local-agent/host-manager/src/{service,process,window,service_tests}.rs` with two explicit, mutually exclusive host modes:

| Mode | Default? | Fixed Sibling Executable | Execution Routes | Pairing Scope Notice |
|---|---|---|---|---|
| **Diagnostic only** (`HostMode::Diagnostic`) | **Yes** | `notebook-local-agent.exe` | Disabled (rejected with HTTP 400) | `http://127.0.0.1:5173 · Diagnostics only` |
| **Experimental execution** (`HostMode::ExperimentalExecution`) | Opt-in only | `sigmath-python-host.exe` | Enabled (Protocol v1 Python + Lean) | `http://127.0.0.1:5173 · Pairing only — code runs require separate review` |

Preserved invariants:
- Fixed sibling executables only; `is_plain_regular` rejects symlinks/junctions/reparse points on the manager folder and target executable before `CreateProcessW`.
- No simultaneous modes: mode selector controls (`MODE_DIAGNOSTIC=106`, `MODE_EXECUTION=107`) are disabled and `Service::select_mode` refuses updates while `service.owns_child()` (`Starting`, `Running`, `Stopping`, or unexited timeout error). Switching modes requires a completed stop and confirmed process exit.
- Unchanged fixed loopback origin `http://127.0.0.1:5173` (preserving IndexedDB `research-notebooks` v3 continuity across restarts and mode switches).
- Preserved `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, exact 4-handle `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`, `PROC_THREAD_ATTRIBUTE_JOB_LIST`, `CREATE_NEW_CONSOLE | EXTENDED_STARTUPINFO_PRESENT`, immediate `HANDLE_FLAG_INHERIT` clearing, private binary consent pipe (`Approve`/`Deny`), and `Open Notebook` gated strictly on owned `Status::Running`.
- Pairing consent in the manager still grants **zero** code execution authority; every Python run or Lean proof check continues to require its own per-request `SigmathManualPythonReview` Windows native dialog.

---

## 3. Nested Windows Job Object Compatibility (P0-B)

### Hierarchy Verified Without Weakening Containment

```text
sigmath-host-manager.exe
  └─ Parent Job Object: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (NO breakaway flags)
       └─ sigmath-python-host.exe (assigned atomically via PROC_THREAD_ATTRIBUTE_JOB_LIST)
            └─ Child Job Object: KILL_ON_JOB_CLOSE | ACTIVE_PROCESS(3) | JOB_MEMORY | JOB_TIME
                 └─ python.exe (128 MiB / 2s CPU / 5s wall) OR lean.exe (512 MiB / 5s CPU / 10s wall)
```

Windows 8/10/11 supports nested Job Objects natively when the enclosing parent Job sets only `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (no conflicting limits and **no** `JOB_OBJECT_LIMIT_BREAKAWAY_OK`).

Verified by BOTH a dedicated Rust Windows test (`nested_job_object_supports_child_resource_limits_and_recursive_kill_on_close` in `python-exec/src/tests.rs`) and live relocated acceptance (`live-release-acceptance.mjs` checks #10, #11, #13, #15, #21):
1. **Normal completion:** CPython 3.13.18 (`[1, 4, 9, 16]\r\n30\r\n`, exit `0`) and Lean 4.35.0 (`sum_first_four`, exit `0`, `2,227 ms`) completed with `cleanup_confirmed: true`, `pipes_closed: true`.
2. **Cancellation:** `cancel_requested` -> `cancelled` terminated sleeping `python.exe` cleanly under the nested Job.
3. **Wall timeout:** 5s Python wall timeout returned `timed_out` with `cleanup_confirmed: true` and live `/probe` unaffected.
4. **Resource & output limits:** `QueryInformationJobObject` readback confirmed exact child limits (`128 MiB`, `3` processes, `20,000,000` ticks) inside the parent Job, and 200 KB stdout flood returned `output_limit` with clean teardown.
5. **Graceful manager shutdown:** Clicking `Stop` or closing the manager drains the host cleanly to exit `0`.
6. **Unexpected manager termination:** Forcibly killing `sigmath-host-manager.exe` (`TerminateProcess`) while `python.exe` was actively sleeping inside `sigmath-python-host.exe` recursively terminated **both** `sigmath-python-host.exe` (`hostPid=26368`) and `python.exe` (`pythonPid=20248`) within 3 seconds via Windows nested Job `KILL_ON_JOB_CLOSE`.

---

## 4. Release Runtime & Work Path Resolution (P0-D Security Review)

Implemented in `apps/local-agent/python-exec/src/paths.rs` and wired into `python_spike.rs`, `lean_spike.rs`, and `staging.rs`:

- **Explicit mode separation (`paths::mode_for`):**
  - **Release mode** (any executable outside `<agent_dir>/target`, or whenever the compile-time checkout does not exist): resolves **exclusively** under `%LOCALAPPDATA%\Sigmath\`. Never reads `CARGO_MANIFEST_DIR`, never accesses `apps/local-agent/target/`, never falls back to `%USERPROFILE%\.elan`, and never searches `PATH`.
  - **Developer checkout mode** (only when `current_exe().canonicalize()` is inside `<agent_dir>/target`, e.g., `cargo test` or developer target runs): preserves the existing developer layout (`apps/local-agent/target/python-managed`, `%USERPROFILE%\.elan\toolchains\leanprover--lean4---v4.35.0`, `apps/local-agent/target/review-*`).
- **Deterministic release paths:**
  - Python 3.13.18+20261026: `%LOCALAPPDATA%\Sigmath\runtimes\python\cpython-3.13.18-windows-x86_64-none`
  - Lean 4.35.0 (`eb6cafb7290e8bd5f2937522d8d804f58f02bafc`): `%LOCALAPPDATA%\Sigmath\runtimes\lean\leanprover--lean4---v4.35.0`
  - Private per-request staging/work: `%LOCALAPPDATA%\Sigmath\work` (created with owner+SYSTEM SDDL `D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)`, per-request `review-<id>` subdirectories with `FILE_FLAG_DELETE_ON_CLOSE` on `source.py`)
- **Security checks enforced before any runtime is reported available or launched:**
  - Fixed local disk drive (`GetDriveTypeW == DRIVE_FIXED`), zero relative/`..` components, zero symlinks/junctions/reparse points (`FILE_ATTRIBUTE_REPARSE_POINT`) along the entire ancestor and file path.
  - Canonical containment (`canonical_child.starts_with(canonical_root)`).
  - Embedded compile-time pinned manifests (`python-spike-manifest.json`, `lean-spike-manifest.json`): exact `BUILD` marker, exact file sizes and SHA-256 hashes (2 pinned Python files + 4 required companion files; all 23 pinned Lean runtime files), plus Windows x64 PE header verification on `python.exe` and `bin/lean.exe`.
  - Fail-closed behavior live-verified: empty disposable `%LOCALAPPDATA%` returns `python_available: false` and `lean_available: false` even when developer checkout runtimes exist on the same machine; tampered `python.exe`, tampered `bin/lean.exe`, junctioned `work`/toolchain directories, and tampered `notebook-web/index.html` all fail closed.

---

## 5. Verification Summary

### Build, Stage & Relocated 22-Check Live Acceptance (Real Windows x64, Zero Mocked Routes)

```powershell
# Stage release layout outside repository:
node apps/local-agent/scripts/stage-windows-release.mjs --out "C:\Path\To\Stage Root"

# Run opt-in 22-check relocated live acceptance (stages into path with spaces + disposable LocalAppData with spaces):
$env:SIGMATH_LIVE_RELEASE_ACCEPTANCE = '1'
node apps/web/scripts/live-release-acceptance.mjs --skip-build
```

- **Relocated 22-check live acceptance:** **22/22 PASS** (including relocated directory with spaces, disposable `%LOCALAPPDATA%` with spaces, Diagnostic default & disabled execution, Experimental opt-in mode, real Win32 GUI `Approve` pairing, Sum of Squares four-cell Demo Notebook with KaTeX + `x^2` Plot + CPython 3.13.18 `[1, 4, 9, 16]`/`30` + Lean 4.35.0 `sum_first_four` exit `0` + Lean error diagnostic, decline, cancel, 5s wall timeout, output limit, bidirectional Python/Lean single-slot `409 busy`, isolated `%LOCALAPPDATA%\Sigmath\work` staging with zero developer-checkout writes, stop/restart, IndexedDB v3 continuity at `http://127.0.0.1:5173`, mode switching without concurrent listeners, missing/tampered runtime & tampered bundle fail-closed checks, port 5173 collision without disturbing unrelated listener, unexpected manager `Kill()` recursively terminating both host and active `python.exe` child via nested Job Object, and zero leakage into IndexedDB v3 or Backup v3).

### Targeted Native Rust, N01 Integrity & Frontend Regressions

- `host-manager`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`: **10/10 PASS**.
- `execution-host` (`--features execution-transport`): `cargo clippy -- -D warnings`, `cargo test --lib --bin`: **27 lib + 2 bin PASS**.
- `notebook-local-agent` (`--features notebook-host`): `cargo fmt --check`, `cargo test --lib --bin --test loopback_boundary`: **25 lib + 2 bin + 18 loopback PASS**.
- `python-exec` (`--features manual-python`): `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`: **6/7 PASS** (`release_path_resolution_separates_checkout_and_rejects_junctions`, `nested_job_object_supports_child_resource_limits_and_recursive_kill_on_close`, `missing_or_mismatched_installation_never_returns_a_launchable_runtime`, `only_bounded_local_source_names_and_utf8_are_accepted`, and both Windows handle-object tests PASS).
  - **Honest environmental observation on existing `repeated_native_approvals_release_process_and_pipe_handles`:** In this Windows 11 desktop session where `UAC_InputIndicatorOverlayWnd` / `TextInputFramework` injects shell indicator overlays into GUI processes, the existing CLI test observed `before=282 after=407` (+125 OS shell handles across 6 runs). A bare PowerShell control test (`CreateWindowExW("STATIC")` + `ShowWindow` + `DestroyWindow` with zero Rust code) reproduced the same Windows 11 shell handle pool jump (`565 -> 768`) and confirmed stabilization (`768, 768, 768, 768`). Existing test assertions in `tests.rs` lines 1–149 were intentionally left untouched (not weakened).
- **N01 integrity (before and after edits):** `node apps/local-agent/scripts/check-trusted-inputs.mjs` (**14/14** verified) and `node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs` (**9/9 PASS**); zero edits to any of the 19/21 N01 retained source files, retained binaries, grant, or receipt; zero N01 executions.
- **Frontend & UI Lab regressions (port `5173` free):** `pnpm --dir apps/web typecheck`, `lint`, `test` (`32/32` files, `279/279` tests), `build`, `test:e2e` (**106/106 PASS**), `node tools/ui-lab/check.mjs` (`9` mappings, `25` files), and `tools/ui-lab/*.test.mjs` (**16/16 PASS**).

---

## 6. Boundaries & RELEASE-01B Dependencies

RELEASE-01A delivers a verified, relocatable Windows x64 application layout and unified launcher, **not** yet a clean-machine end-user installer. Deferred to **RELEASE-01B**:
- Clean-machine Windows installer / archive distribution, Start Menu / Desktop shortcuts, and uninstaller.
- End-user automated provisioning / verification wizard for pinned CPython `3.13.18+20261026` and pinned Lean `4.35.0` into `%LOCALAPPDATA%\Sigmath\runtimes\{python,lean}`.
- Authenticode code signing / SmartScreen reputation and clean-VM fresh-user acceptance.
- Protocol v1 remains unchanged; `NEON-0004` optional pre-run runtime identity metadata remains a separate future contract item for Astra.
