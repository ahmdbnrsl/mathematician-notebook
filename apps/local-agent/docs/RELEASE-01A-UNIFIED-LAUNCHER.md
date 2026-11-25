# RELEASE-01A / RELEASE-01A-R1 — Unified Windows Launcher & Relocatable Packaging

**Engineering review, 2026-11-26.** Branch `feature/release-01a-unified-windows-launcher` (PR #65), baseline `origin/main` `ba5b999df472188ce9f9a4ddf05efee918de6fb5` (PR #64 / NEXT-052 merged), corrective hardening atop `65f76ecf7aa20b37f0dd84a96b94fa8369422f0c`.

> **Ownership note:** Executed by Gemini Neon under bounded, temporary owner-authorized native ownership while GPT-6.2 Astra is inactive. Astra retains permanent ownership of `apps/local-agent/**`. Zero Protocol v1 wire contracts or N01 artifacts were modified.

---

## 1. Relocatable Windows x64 Release Layout

`node apps/local-agent/scripts/stage-windows-release.mjs --out "<dir outside repo>"` builds and stages a self-contained, relocatable `Sigmath/` folder:

```text
Sigmath/
  sigmath-host-manager.exe      (Win32 GUI launcher & native pairing consent)
  notebook-local-agent.exe      (Diagnostic-only loopback host; execution routes rejected)
  sigmath-python-host.exe       (Opt-in experimental Python 3 + Lean 4 host; built with `--features execution-transport,release-layout`)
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
| `sigmath-host-manager.exe` | `249,856` | `e3e960703fb6f24700ae265acff4d93aac5203305cc624fec0b5a3faa24d41f3` |
| `notebook-local-agent.exe` | `1,326,592` | `be3db7e3f489ae83d1a72b0d4a65e08cfdfb312d37e4df0216f976d15c3e6893` |
| `sigmath-python-host.exe` (`execution-transport,release-layout`) | `1,769,984` | `4e179faccd141d41be1e5bf9a514893a056ae63da92f20d39b3e33b534e340a9` |
| `notebook-web/manifest.json` (80 assets, 3,129,057 B) | `11,251` | `c6e70cb6796df51fb3f77241ad61fe08bee62b24db1715d743b2ca6b34d444ea` |
| `release-manifest.json` (84 artifacts total) | — | Reproducible per build timestamp; final verified run: `b39d89a538a813910cfaa244c5c85460623877728c9e27a0b32ee79a7dca80ca` |

### Transactional Staging & Rollback Safety (`P0-B`)

`apps/local-agent/scripts/stage-windows-release.mjs` enforces transactional guarantees for both application bundles and runtime staging (`--stage-runtimes-into`):
- Refuses any `--out` or `--stage-runtimes-into` path inside the repository checkout.
- Rejects symlinks, junctions, and Windows reparse points on ancestors, inputs, and destinations.
- **Runtime staging (`stageTransactionalRuntime`):**
  - Never deletes an existing destination before staging and verifying a replacement.
  - Reuses an already-valid pinned runtime in place (`status: 'reused'`, zero delete/re-copy).
  - Refuses unknown or unmanaged non-empty destinations unconditionally.
  - Refuses damaged managed destinations (identified by `.sigmath-managed-runtime.json`) unless `--recover-managed-runtimes` is explicitly passed.
  - Refuses to proceed if an interrupted `.backup-*` recovery remnant exists.
  - Stages into a fresh sibling `.staging-<key>-<hex>` directory, verifies every manifest SHA-256, byte size, companion file, canonical containment, and Windows x64 PE header before atomic promotion with backup and rollback on promotion failure.
- **Application bundle `--force-replace` (`assertStrictOwnedAppBundle` + `stageAppBundle`):**
  - Never treats the mere presence of `release-manifest.json` as permission to delete a directory.
  - Walks every file/directory in an existing `Sigmath/` target, rejects any symlink/junction, and refuses `--force-replace` if any unknown or unowned file exists outside `release-manifest.json`.
  - Promotes via atomic swap (`Sigmath` -> `Sigmath-previous-<hex>`, `Sigmath-stage-<hex>` -> `Sigmath`) with rollback on failure and bounded cleanup of `Sigmath-previous-<hex>` only after promotion succeeds.
- Covered by **5/5** automated regression tests in `apps/local-agent/scripts/stage-windows-release.test.mjs`.

---

## 2. Unified Native Manager & Truthful Runtime Status (`P0-A`, `P1-B`)

Extended `apps/local-agent/host-manager/src/{service,process,window,service_tests}.rs` with two explicit, mutually exclusive host modes:

| Mode | Default? | Fixed Sibling Executable | Execution Routes | Pairing Scope Notice |
|---|---|---|---|---|
| **Diagnostic only** (`HostMode::Diagnostic`) | **Yes** | `notebook-local-agent.exe` | Disabled (rejected with HTTP 400) | `http://127.0.0.1:5173 · Diagnostics only` |
| **Experimental execution** (`HostMode::ExperimentalExecution`) | Opt-in only | `sigmath-python-host.exe` | Enabled (Protocol v1 Python + Lean) | `http://127.0.0.1:5173 · Pairing only — code runs require separate review` |

Truthful runtime overview (`RuntimePresence` in `host-manager/src/process.rs`, zero Protocol v1 changes):
- **Diagnostic mode:** `Disabled in diagnostic mode` (regardless of files on disk).
- **Experimental Execution mode:**
  - `Not found in LocalAppData` when the fixed pinned executable is absent or traversed via a symlink/junction.
  - `Present — validation pending` when the plain non-reparse executable exists at the fixed `%LOCALAPPDATA%\Sigmath\runtimes\...` path (explicitly **never** claiming cryptographic verification prior to host-side manifest validation).
  - Mathlib remains `Not configured`.
- Preserved invariants: fixed plain-file sibling executables only, mode selection locked while `owns_child()`, unchanged `http://127.0.0.1:5173`, `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, exact 4-handle allowlist, private consent pipe (`Approve`/`Deny`), and separate per-run `SigmathManualPythonReview` dialogs.

---

## 3. Explicit Release Isolation & Unavailable-Checkout Proof (`P1-A`)

Implemented an explicit compile-time boundary in `apps/local-agent/python-exec/{Cargo.toml,src/paths.rs}` and `apps/local-agent/execution-host/Cargo.toml`:
- Distributed release builds **always** compile with `--features execution-transport,release-layout`.
- Under `feature = "release-layout"`, `CARGO_MANIFEST_DIR`, `target/python-managed`, and `%USERPROFILE%\.elan` are **excluded at compile time** (`runtime_mode()` unconditionally returns `RuntimeMode::Release`). It is structurally impossible for a distributed release binary to downgrade to developer mode or probe a build checkout.
- Binary ASCII scan of final staged `sigmath-python-host.exe` confirmed `hasElan=False`, `hasPythonManaged=False`, and zero `CARGO_MANIFEST_DIR` runtime path logic (the only 7 checkout-path strings present are Rust compiler panic source-file diagnostics).
- Deterministic release paths (fixed drive, non-reparse chain, canonical containment, embedded manifest SHA-256 + Windows x64 PE checks, zero `PATH` fallback):
  - Python 3.13.18+20261026: `%LOCALAPPDATA%\Sigmath\runtimes\python\cpython-3.13.18-windows-x86_64-none`
  - Lean 4.35.0 (`eb6cafb7290e8bd5f2937522d8d804f58f02bafc`): `%LOCALAPPDATA%\Sigmath\runtimes\lean\leanprover--lean4---v4.35.0`
  - Private per-request staging/work: `%LOCALAPPDATA%\Sigmath\work` (SDDL `D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)`, `FILE_FLAG_DELETE_ON_CLOSE` on `source.py`)
- **Unavailable build checkout demonstration:**
  - Built all three binaries (`sigmath-python-host.exe` with `execution-transport,release-layout`) inside a fresh disposable build checkout outside active worktrees (`%TEMP%\Sigmath Disposable Build R1`), staged into `%TEMP%\Sigmath Relocated NoCheckout R1\Sigmath`, **deleted the entire disposable build checkout from disk** (`unavailable_checkout_deleted: true`), then launched the relocated manager and executed both real CPython `3.13.18+20261026` (`[1, 4, 9, 16]\r\n30\r\n`, exit `0`, `cleanup: true`, `pipes: true`) and real Lean `4.35.0` (`sum_first_four`, exit `0`, `2,105 ms`, `cleanup: true`, `pipes: true`).
  - **Honest path-length note:** In an earlier deep-nested scratch directory (~240-character path to `.olean` files), `x86_64-w64-windows-gnu` `lean.exe` returned `lean_error` (exit `1`), whereas standard Windows `%LOCALAPPDATA%` lengths (~35–110 chars) succeeded cleanly. Keep `%LOCALAPPDATA%` well below Windows `MAX_PATH` (260 chars).

---

## 4. Native Handle-Count Forensic Investigation & Resolution (`P0-A`)

Reproduced unmodified baseline `ba5b999df472188ce9f9a4ddf05efee918de6fb5` (exported to a disposable directory outside active worktrees) side-by-side against `65f76ecf7aa20b37f0dd84a96b94fa8369422f0c` in the same Windows 11 desktop session:

| Build | Profile | `before` (after 1 warmup) | `after` (+6 runs) | Delta |
|---|---|---:|---:|---:|
| Baseline `ba5b999` (unmodified) | Debug | `277` | `402` | `+125` |
| Baseline `ba5b999` (unmodified) | Release | `274` | `399` | `+125` |
| Current `65f76ec` | Debug | `274` | `399` | `+125` |
| Current `65f76ec` | Release | `270` | `395` | `+125` |

Per-iteration Windows kernel handle-table profiling (`NtQueryInformationProcess(ProcessHandleInformation)` + `NtQueryObject(ObjectTypeInformation)`) across 10 consecutive runs on unmodified baseline `ba5b999`:

```text
iter=init total=86
iter=01 ms=  90 total=278 (+192: EtwRegistration +84, Event +42, Key +12, Section +9, IoCompletion +9, File +9, ALPC Port +6, ...)
iter=02 ms=  88 total=403 (+125: Event +56, Key +20, EtwRegistration +16, WaitCompletionPacket +12, IoCompletion +4, Thread +4, File +3, Mutant +3, IRTimer +2, Semaphore +2, ALPC Port +1, Section +1, TpWorkerFactory +1)
iter=03 ms=2081 total=403 diffs={}
iter=04 ms=2088 total=403 diffs={}
iter=05 ms=2084 total=403 diffs={}
iter=06 ms=2084 total=403 diffs={}
iter=07 ms=2093 total=403 diffs={}
iter=08 ms=2084 total=403 diffs={}
iter=09 ms=2076 total=403 diffs={}
iter=10 ms=2145 total=403 diffs={}
```

**Root cause:** Zero handle leak in Sigmath code (zero `Process` handles, zero `Job` handles, and zero handle delta across every kernel object type from `iter=03` through `iter=10`). The `+125` jump is a one-time bounded Windows 11 `TextInputFramework`/`UAC_InputIndicatorOverlayWnd` lazy shell initialization triggered on the second Win32 GUI window; the original test sampled `before` after only 1 warm-up run.

**Corrective measurement fix (strengthened, not weakened):** Updated `repeated_native_approvals_release_process_and_pipe_handles` in `apps/local-agent/python-exec/src/tests.rs` to perform bounded GUI warm-up until consecutive runs stabilize (capped at 4 runs, failing if it fails to stabilize), preserve the strict `assert!(after <= before + 1)` bound across 6 subsequent runs, **and** assert kernel object-type bounds (`Process == 0`, `Job == 0`, `File <= before`, `Thread <= before`, `Event <= before`). Observed final run: `before=403 after=403; Process=0->0 Job=0->0 File=28->28 Thread=8->8 Event=107->107` (**PASS**, **7/7** `python-exec` tests passing).

---

## 5. Nested Windows Job Object Enforcement Evidence (`P0-B`, `P1-C`)

```text
sigmath-host-manager.exe
  └─ Parent Job Object: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (NO breakaway flags)
       └─ sigmath-python-host.exe (assigned atomically via PROC_THREAD_ATTRIBUTE_JOB_LIST)
            └─ Child Job Object: KILL_ON_JOB_CLOSE | ACTIVE_PROCESS(3) | JOB_MEMORY | JOB_TIME
                 └─ python.exe (128 MiB / 2 s CPU / 5 s wall) OR lean.exe (512 MiB / 5 s CPU / 10 s wall)
```

| Enforcement Scenario | Configured Limit | Observed Live / Native Result | Cleanup & Notes |
|---|---|---|---|
| Nested limit readback (Rust test) | Python `128 MiB / 2 s / 3 proc`; Lean `512 MiB / 5 s / 3 proc` | Both profiles read back exact values inside parent `KILL_ON_JOB_CLOSE` Job; closing parent Job terminates child | Verified in `python-exec` (`nested_job_object_supports_child_resource_limits_and_recursive_kill_on_close`) |
| Python memory limit | `128 MiB` job commit | `bytearray(160 MiB)` -> `python_error` with `MemoryError` | `cleanup_confirmed: true`, `pipes_closed: true` |
| Active process limit | `3` active processes in child Job | Root `python.exe` + 4 spawn attempts -> `spawned=2 denied=2 errs=[1816, 1816]` (`ERROR_NOT_ENOUGH_QUOTA`) | `cleanup_confirmed: true`, `pipes_closed: true`, 0 leftover children |
| Aggregate CPU quota | `2 s` user CPU (`5 s` wall backstop) | Tight busy loop -> `resource_limit` / `cpu_limit` in `2,971 ms` | `cleanup_confirmed: true`, `pipes_closed: true` (Windows Job CPU quantum is approximate; 5 s wall remains backstop) |
| Output stream limit | `65,536` bytes per stream | `print("A" * 200000)` -> `output_limit` | `cleanup_confirmed: true`, `pipes_closed: true` |
| Python cancellation & wall timeout | Cancel / `5 s` wall | `cancel_requested` -> `cancelled`; sleep -> `timed_out` | `cleanup_confirmed: true`, `pipes_closed: true` |
| Lean resource profile | `512 MiB / 5 s CPU / 10 s wall` | `sum_first_four` -> `completed` (`2,235 ms`); `#eval IO.sleep 20000` -> `timed_out` (`10,410 ms`) | `cleanup_confirmed: true`, `pipes_closed: true`, 0 leftover `lean.exe` |
| Unexpected manager `Kill()` (Python & Lean) | `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` | Killing manager during active `python.exe` (`pyHost=14304/py=25844`) and active `lean.exe` (`leanHost=3672/lean=5204`) terminated both host and runtime child within 3 s | `source.py` auto-deleted via `FILE_FLAG_DELETE_ON_CLOSE` (abrupt kill can still leave an empty `review-*` directory or user-created files) |

---

## 6. Full Verification Totals (`RELEASE-01A-R1`)

- **Relocated 22-check Windows x64 live acceptance (`SIGMATH_LIVE_RELEASE_ACCEPTANCE=1 node apps/web/scripts/live-release-acceptance.mjs`):** **22/22 PASS** (including P1-B truthful labels + P1-C memory/process/CPU/Lean-profile/Python+Lean manager-kill checks).
- **Unavailable-checkout experiment:** **PASS** (real CPython `3.13.18` + real Lean `4.35.0` after deleting disposable build checkout).
- **Transactional staging tests (`node --test apps/local-agent/scripts/stage-windows-release.test.mjs`):** **5/5 PASS**.
- **Native Rust & Clippy (`--locked --offline`, warnings denied, zero `--all-features`):**
  - `host-manager`: **11/11 PASS**
  - `python-exec` (`--features manual-python`): **7/7 PASS** (`before=403 after=403`, `Process=0->0`, `Job=0->0`, `File=28->28`, `Thread=8->8`, `Event=107->107`)
  - `python-exec` (`--features manual-python,release-layout`): **6/6 PASS**
  - `execution-host` (`--features execution-transport` & `--features execution-transport,release-layout`): **27 lib + 2 bin PASS** (each profile)
  - `notebook-local-agent` (`--features notebook-host`): **25 lib + 2 bin + 18 loopback PASS**
- **Protected N01 integrity (pre- and post-correction):** `check-trusted-inputs.mjs` (**14/14**) + `check-trusted-inputs.test.mjs` (**9/9 PASS**); zero N01 edits or executions.
- **Frontend & UI Lab regressions (port `5173` free):** `typecheck`, `lint`, Vitest (`32/32` files, `279/279` tests), `build`, mocked Playwright E2E (**106/106 PASS**), UI Lab `check.mjs` (`9` mappings, `25` files) + `16/16` tests PASS.

---

## 7. Remaining Boundaries & RELEASE-01B Dependencies

RELEASE-01A / RELEASE-01A-R1 establishes the verified, relocatable Windows x64 launcher and staging foundation. Still deferred to **RELEASE-01B**:
- End-user Windows installer/archive packaging, Start Menu/Desktop shortcuts, and uninstaller.
- User-facing automated provisioning/verification of pinned CPython `3.13.18+20261026` and pinned Lean `4.35.0` into `%LOCALAPPDATA%\Sigmath\runtimes\`.
- Authenticode code signing / SmartScreen reputation and clean-VM fresh-user acceptance.
- Protocol v1 remains unchanged (`NEON-0004` optional pre-run runtime identity metadata remains deferred).
