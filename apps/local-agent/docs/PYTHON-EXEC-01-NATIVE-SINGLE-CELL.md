# PYTHON-EXEC-01 · Windows native single-source execution

Engineering review, 2026-11-24. Branch `feature/python-exec-01-native-single-cell`, base `c0e3f4b859f6a97c1edf45a09ff6bf27d3350527`. A release run of the three-line addition example returned four stdout bytes (`30\r\n`), exit 0, with confirmed process cleanup and pipe closure.

## Run the demonstration

From the repository root on the interactive Windows x64 desktop, verify the managed interpreter and build the opt-in CLI. The installation and input paths are relative to the workspace used at compile time. Moving the executable alone does not relocate them.

```powershell
& .\apps\local-agent\scripts\provision-python-spike.ps1 -VerifyOnly
cargo build --manifest-path apps/local-agent/python-exec/Cargo.toml --release --locked --offline --features manual-python --target-dir apps/local-agent/target/python-exec-build
$inputDir = [IO.Directory]::CreateDirectory("$PWD/apps/local-agent/target/manual-python-input")
$sample = [IO.File]::Open((Join-Path $inputDir.FullName 'sum.py'), [IO.FileMode]::CreateNew)
try {
    $bytes = [Text.Encoding]::UTF8.GetBytes("a = 10`nb = 20`nprint(a + b)")
    $sample.Write($bytes, 0, $bytes.Length)
} finally { $sample.Dispose() }
& .\apps\local-agent\target\python-exec-build\release\sigmath-python-run.exe --review sum.py
```

For a subsequent review of the same sample, run only the last command. Read the escaped source, filename and digest in the native window. Select **Run reviewed source** to dispatch, or **Cancel** to decline. Closing or cancelling after dispatch requests tree termination. The caller receives one versioned JSON line. CLI exit codes are 0 for completion, 1 for a structured non-success and 2 for invalid invocation.

## Authority, runtime and results

- Accept exactly one ASCII basename ending in `.py`, up to 64 bytes, and up to 8,192 bytes of UTF-8 source from the fixed input directory. Reject traversal, devices, reparse points and non-local drives. Escape control and non-ASCII characters for review. Editing between display and Run invalidates the request if the final bytes differ.
- Generate a fresh 128-bit invocation ID and request ID. Hash the process-token user SID. Bind the IDs, actor, filename, byte digest, runtime/distribution pin, flags and policy in the review fingerprint. HOST-04A prepares and reserves the one-unit snapshot against the final read. Hold a deny-write/delete source handle through completion. The adapter rechecks the digest and CPython independently checks the bytes it compiles. The in-memory revision 1 belongs to this invocation alone. Notebook IDs, canonical notebook revisions and dependency provenance remain unknown.
- Use the existing private Windows supervisor from a separate opt-in binary crate. Its existing Python launch hook accepts a reserved source unit in this binary. The normal host and fixed-fixture binaries retain their original adapters. The native button is the only public Run action. Pairing grants no execution authority.
- The managed runtime is Astral python-build-standalone CPython **3.13.18+20261026**, standard GIL, Windows x64. Archive SHA-256 `7369f7a35f261222a6ac8b3a87c1c88eeebee8af945d85346202591a64038dd3`. Verify the build marker, file presence, and the pinned hashes of `python.exe` and `python313.dll`; retain read handles to both pinned files. The child checks implementation, version and word size. This worktree reused the verified cached archive offline. The archive lacked uv's installation marker. After checking the existing same-build installation, its marker was copied into the new ignored installation and `-VerifyOnly` passed.
- Launch by absolute path, with fixed `-I -S -B -u -X utf8`, embedded bootstrap, closed stdin, restricted standard handle inheritance and OS-checked `SystemRoot`. The source path and digest are data arguments. The adapter uses the fixed, initially empty `target/manual-python-work`. Source-created files remain the owner's responsibility. A nonempty working directory blocks a later launch. Multiple independent CLI invocations have separate jobs and may share the working directory.
- The supervisor assigns the suspended child to its job before resuming. Windows limit readback confirmed kill-on-close, 134,217,728 bytes job commit, 20,000,000 × 100 ns aggregate user CPU, and three active processes. The supervisor applies a five-second execution deadline and a 65,536-byte cap per output stream. Setup, review and cleanup add time to the overall request. Cleanup checks job accounting, process exit and pipe draining. Killing the CLI can preclude any JSON response.
- The result includes the request and host IDs, actor and source digests, review fingerprint, validated runtime, policy, state, elapsed durations, root PID/exit code, effective job limits, peak committed bytes, CPU accounting, cleanup and pipe flags. Unavailable measurements are null. Each stream has an explicit UTF-8 or hexadecimal encoding. Consumers must render its data as text. The CLI emits the result to its caller and writes no execution history. A traceback or user output may itself contain sensitive data.
- This is **trusted, owner-reviewed local source**. The process retains the Windows user's filesystem and network access. Same-user processes can automate the review UI or tamper with the wider runtime environment. The two pinned image hashes do not attest every installed library. Job accounting covers members of the job. A child inducing work through an external service is outside that boundary. There is no machine-wide execution quota or hostile-code isolation claim.

## Verification on Windows

| Check | Observed result |
| --- | --- |
| New crate, Rust tests | 4/4. Missing installation, wrong build and wrong image rejected on disk. Source syntax for names, length, UTF-8 and deny-write lock checked. After warm-up, six more approved runs in one process left its handle count at 160 before and 160 after. |
| Release CLI and native window, fixed QA samples | 13/13. Test automation addressed its own review window and checked correlation. Every ordinary launched run confirmed cleanup and pipe closure. Direct `--run sum.py` separately returned usage exit 2. |
| Three-line addition | `completed`, exit 0, actual stdout `30\r\n`, 41 ms dispatch through result, 7,905,280 peak job bytes. |
| Exception and syntax error | Real stderr contained `ValueError: fixed-test` and `SyntaxError` respectively. Both returned `python_error` and exit 1. |
| Time and output | Sleeping loop timed out at 5,019 ms. Flood retained 65,536 bytes and returned `output_limit`. Invalid UTF-8 output round-tripped as `ff00`. |
| CPU quota timing | An earlier busy-loop run exited with Windows quota status `0xc0000044` at 3,252 ms. A later test expecting CPU termination first failed: the wall deadline won at 5,018 ms with 49,062,500 user ticks. Final run also hit the wall at 5,019 ms with 44,843,750 ticks. The QA now checks the winning limit. CPU attribution requires quota exit plus accounting at/above the configured threshold. A precise two-second kill was **not** demonstrated. A Python exception alone cannot attribute a memory-limit termination. |
| Denial, stale source and launch failure | No child PID, exit code or job limits on decline, edit-before-Run, or an invalid SystemRoot supplied to the test CLI. |
| Tree lifetime | Cancel returned `cancelled` at 434 ms. Root-exit-first also cleaned up its descendant. On forced CLI termination, both retained Python process handles signalled. |
| Existing local-agent regressions | 90/90: 27 library, 2 main, 24 admission/binding, 19 loopback, 5 managed Python fixture and 13 subprocess lifecycle. Host manager 9/9. |
| Integrity and packaging | Trusted-input checker 14/14 and its tests 9/9. Both Rust manifests passed format and focused Clippy. Locked/offline release builds passed. Building the new package without its feature produced no runner. |

Reproduction commands, from the root (the new crate's tests and smoke require an interactive desktop):

```powershell
$agent = 'apps/local-agent/Cargo.toml'
$cli = 'apps/local-agent/python-exec/Cargo.toml'
$build = 'apps/local-agent/target/python-exec-build'
cargo fmt --manifest-path $agent -- --check
cargo fmt --manifest-path $cli -- --check
cargo clippy --manifest-path $agent --locked --offline --features notebook-host,python-spike --all-targets -- -D warnings
cargo clippy --manifest-path $cli --locked --offline --features manual-python --all-targets --target-dir $build -- -D warnings
cargo test --manifest-path $cli --locked --offline --features manual-python --target-dir $build -- --test-threads=1 --nocapture
cargo test --manifest-path $agent --locked --offline --features notebook-host,python-spike --lib --bin notebook-local-agent --test execution_admission --test loopback_boundary --test python_fixture --test subprocess_lifecycle -- --test-threads=1
cargo test --manifest-path apps/local-agent/host-manager/Cargo.toml --locked --offline --target-dir apps/local-agent/target -- --test-threads=1
cargo build --manifest-path $agent --locked --offline --features notebook-host --release --bin notebook-local-agent
& .\apps\local-agent\scripts\test-native-python.ps1
node apps/local-agent/scripts/check-trusted-inputs.mjs
node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs
git diff --check
```

The N01 audit was read-only. The retained candidate and observer manifest digests matched the reviewed pins (`f1c0f405bd882cfa97372dfdc2e75b5d110c523e64f1a0a770a1b0896b8560a7`, `60e1577087499396acdca3854f5aa3c0b9248ba53a2169040f826febf483e004`). All 19 and 21 listed source identities matched in both trees, and all three retained executables matched byte length and SHA-256. Filename-only inspection found the grant and worker receipt in their expected directories, with no attempt markers there. No authorization contents were read or used. Lean, Mathlib, N01 and browser tests were outside this native Python run.

## Proposed PYTHON-EXEC-02 contract for separate review

1. **Review.** An authenticated owner explicitly selects one Python cell and Run. Send a request ID, host/session epoch, notebook ID and revision, cell ID and source revision, exact UTF-8 bytes and SHA-256. The future host needs a trusted source of canonical revision and ownership facts. A browser assertion or diagnostic pairing session alone cannot supply those facts.
2. **Authorize and dispatch.** Show the bound snapshot, runtime and limits on the trusted local approval surface. Validate owner, capability scope, epoch, current revisions and exact digest again at one-use reservation. Reject stale, repeated, expired and unapproved requests before dispatch. Opening, importing, editing or reconnecting grants no Run intent.
3. **Observe and cancel.** Expose bounded, owner-scoped status and idempotent cancellation keyed to the original request. Retain a single terminal outcome. Surface requested cancellation separately from confirmed cleanup. Never interpret lost transport as successful termination.
4. **Display.** Return bounded text/binary streams and execution metadata. Before attaching a result, match the host epoch, request, notebook, cell, revisions and digest to the current state. Label a mismatch stale. Keep execution history separate from Schema v3 source/config. Transport, authorization lifetime and persistence require their own review.

## Change inventory

Paths relative to `apps/local-agent/`:

- `python-exec/.gitignore`, `python-exec/Cargo.toml`, `python-exec/Cargo.lock`
- `python-exec/src/main.rs`, `python-exec/src/manual.rs`, `python-exec/src/python_spike.rs`, `python-exec/src/review.rs`, `python-exec/src/bootstrap.py`, `python-exec/src/tests.rs`
- `src/execution_admission.rs` (module description), `src/execution_binding.rs` (module description and crate-private access to the shared SHA-256 module)
- `scripts/test-native-python.ps1`, `docs/PYTHON-EXEC-01-NATIVE-SINGLE-CELL.md`

Suggested commit: `feat(local-agent): run one owner-reviewed Python source unit on Windows`

Suggested PR: **PYTHON-EXEC-01 — supervised native Run for one reviewed Python source unit**

## Append-ready progress entry for Neon

**2026-11-24 · PYTHON-EXEC-01 · Windows native developer slice, owner review pending.** Based on `c0e3f4b`, the opt-in Rust CLI bound a native Run action to an immutable local source snapshot and launched managed CPython 3.13.18+20261026 under the existing Job Object supervisor. The three-line addition produced `30\r\n`, exit 0, with cleanup and pipe closure confirmed. Verification: 4 CLI Rust tests, 13 release smoke cases, 90 local-agent regressions, 9 manager tests, 9 trusted-input tests and 14 trusted file identities passed. Retained N01 source and artifact identities matched in a read-only audit. The busy-loop wall deadline can win after more than two seconds of accounted user CPU despite correct job limit readback. Scope and changed files are listed in this handoff. Next: review the native slice and separately design authenticated notebook revision binding and Run/status/cancel transport for PYTHON-EXEC-02.
