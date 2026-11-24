# PYTHON-EXEC-02A · Windows experimental execution host

Engineering handoff for Astra and Neon, 2026-11-25. Branch `feature/python-exec-02a-host-transport`, baseline `b26509e63a6e504382b1533818cf07360db7d900`. Disposable Chromium submitted `print(10 + 20)`, the QA driver operated the real Windows Run control, and the paired browser received four bytes of real CPython stdout, `30\r\n`. Three separate approvals returned exit 0 with cleanup and pipes confirmed.

## Build and start

From the repository root, on Windows x64 with the provisioned developer interpreter and a packaged notebook web bundle:

```powershell
& .\apps\local-agent\scripts\provision-python-spike.ps1 -VerifyOnly
cargo build --manifest-path apps/local-agent/execution-host/Cargo.toml --features execution-transport --release --locked --offline --target-dir apps/local-agent/target/transport
# On first setup, copy the complete existing verified bundle beside the experimental executable.
Copy-Item -LiteralPath apps/local-agent/target/release/notebook-web -Destination apps/local-agent/target/transport/release/notebook-web -Recurse
& .\apps\local-agent\target\transport\release\sigmath-python-host.exe --notebook-host
```

Use an interactive native console and the fixed origin `http://127.0.0.1:5173`. Stop any *owned* competing host before launch. The host verifies the web bundle and requires exclusive binding. Console-approved pairing establishes a session. Native source approval is separate. The standalone manifest compiles the existing listener, HTTP boundary and consent implementation with an additional transport module. The ordinary host manifest has no execution feature or runner dependency.

## Protocol v1 for Neon

Use POST, same-origin fetch, `redirect: "error"`, `Content-Type: application/json` and the memory-only `X-Session-Capability` header. All four routes require exact Host and Origin, and browser `Sec-Fetch-Site: same-origin`. Requests have strict typed fields. Duplicate or unknown keys, invalid JSON/UTF-8 or unpaired surrogates are invalid. Error responses have exactly `version: 1` and string `code`. Successful response shapes follow below. Use a fresh random request ID for each explicit manual request.

| Route | Body | Success |
| --- | --- | --- |
| `/host/execution/capabilities` | `{"version":1}` | 200, `{version,host_epoch,python_available}`. Epoch is 32 lowercase hex characters. Availability caches the installation check for this host instance and is false during quarantine. Actual dispatch independently revalidates the runtime. |
| `/host/execution/python/prepare` | Prepare example below | 202, correlation fields plus `state:"awaiting_review"`. Processing continues independently of delivery. |
| `/host/execution/python/status` | `{version,host_epoch,request_id}` | 200, current or terminal record. |
| `/host/execution/python/cancel` | Same key as status | 200, `cancel_requested` while settling or the original terminal record. Repeated calls preserve the terminal result. |

Version is the integer 1. Request IDs are exactly 32 lowercase hex characters. Notebook and cell identifiers are 1–128 ASCII letters, digits, underscores or hyphens. Notebook revision is a positive JSON integer up to 9,007,199,254,740,991. Source is a scalar Unicode string limited to 8,192 UTF-8 bytes. Compute lowercase SHA-256 over that exact encoding, preserving newlines. Prepare bodies are limited to 50,176 bytes, other bodies to 1,024. Serialized execution responses are limited to 819,200 bytes, allowing six-byte JSON escapes for every captured byte in both streams plus metadata.

### Captured addition exchange

Prepare body for the first successful request in the final browser run:

```json
{"version":1,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","request_id":"483a46068d9d79a3d2dd67066bf0f832","notebook_id":"demo","notebook_revision":1,"cell_id":"cell_1","source":"print(10 + 20)","source_sha256":"bcf3697ef0b803c81f58c3d3d1f19e4550fe1650031d500ee870ad15b00d6fd9"}
```

Matching protocol fixtures for capabilities, accepted prepare, and a duplicate prepare (three separate responses):

```jsonl
{"version":1,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","python_available":true}
{"version":1,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","request_id":"483a46068d9d79a3d2dd67066bf0f832","notebook_id":"demo","notebook_revision":1,"cell_id":"cell_1","source_sha256":"bcf3697ef0b803c81f58c3d3d1f19e4550fe1650031d500ee870ad15b00d6fd9","state":"awaiting_review"}
{"version":1,"code":"duplicate_request"}
```

Status/cancel request:

```json
{"version":1,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","request_id":"483a46068d9d79a3d2dd67066bf0f832"}
```

Terminal status received by Chromium:

```json
{"cell_id":"cell_1","cleanup_confirmed":true,"duration_ms":517,"exit_code":0,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","notebook_id":"demo","notebook_revision":1,"pipes_closed":true,"reason":"completed","request_id":"483a46068d9d79a3d2dd67066bf0f832","runtime":{"arch":"windows-x86_64","build":"20261026","implementation":"CPython","version":"3.13.18"},"source_sha256":"bcf3697ef0b803c81f58c3d3d1f19e4550fe1650031d500ee870ad15b00d6fd9","state":"completed","stderr":{"data":"","encoding":"utf8"},"stdout":{"data":"30\r\n","encoding":"utf8"},"version":1}
```

All records carry `version,host_epoch,request_id,notebook_id,notebook_revision,cell_id,source_sha256,state`. Active values are `awaiting_review`, `running` (dispatch reserved), and `cancel_requested`. Terminal records add `reason,runtime,duration_ms,exit_code,stdout,stderr,cleanup_confirmed,pipes_closed`. Duration includes staging, review and settlement. Exit code is an unsigned Windows exit code or null. Runtime is the identity object above or null before validation. Each stream has `encoding: "utf8" | "hex"` and string `data`, representing at most 65,536 captured bytes. Cleanup fields are booleans or null when unavailable.

Terminal states are `completed`, `python_error`, `denied` (native decline), `cancelled` (includes pending expiry with reason `review_expired`), `timed_out`, `output_limit`, `resource_limit` (native CPU quota evidence) and `failed` (includes missing/invalid interpreter, failed launch, or unconfirmed cleanup). A Python exception alone cannot establish a memory quota breach. Lost HTTP delivery gives the client an unknown outcome. Poll the same request while the epoch and session remain valid. Never retry prepare automatically.

| HTTP | Execution error codes |
| --- | --- |
| 400 | `invalid_request`, `digest_mismatch` |
| 401 / 403 | `unauthorized` / `forbidden_origin` or outer router `invalid_host_or_target` |
| 404 | `unknown_request`, including foreign records |
| 409 | `stale_epoch`, `duplicate_request`, `busy` |
| 429 | `session_history_full` |
| 500 / 503 | `internal_error` / `agent_stopping`, `cleanup_unconfirmed` |

## Execution boundary and limitations

One active slot is shared by all sessions in the experimental host. Review expires after 60 seconds. A session retains at most 32 request records including terminal output, in RAM. Further admissions fail closed for that session. A new session cannot inspect old records. Old history is discarded on the next new-session admission. Host shutdown clears the session, cancels outstanding work and joins its worker. A hard process kill cannot return a terminal HTTP record.

The host generates the epoch and derives the native actor from the Windows token. The final admission checks the current pairing session, request ownership, deadline and cancellation under locks shared with HTTP handlers. Native Run is required before the supervisor accepts the immutable snapshot. The runner rechecks the source digest and pinned runtime. Review uses escaped source and shows the request ID, digest, runtime, limits, and the owner's filesystem/network authority. Each request has an exclusively created, unpredictable directory with a protected owner/SYSTEM DACL, a delete-on-close source file and its own working directory. Graceful settlement removes the directory. A hard kill can leave directories and files created by the reviewed code. The crash QA checks source deletion and removes only its own empty directories.

The existing job retains the five-second execution deadline, 128 MiB committed-memory limit, three-process ceiling, kill-on-close, and two-second aggregate user CPU setting. CPU termination latency can exceed two seconds. Windows job membership does not prevent same-user filesystem or network access. Other same-user processes can automate consent. Browser notebook and cell IDs and the revision are correlation metadata. Neon must restrict Run to the approved saved, unlinked, standalone Python scope and compare the live editor identity, revision and exact source digest again before associating any result. Persistent source/config schema and the diagnostic browser capability grant no execution authority.

## Verification and integration

The browser suite uses the real release executable, ConPTY pairing, disposable Chromium, and a Windows helper bound to the test-owned host PID, request ID, source digest and fixed QA sources. It checks real native decline and Run, absence of a child before Run, stale epoch, bad digest/session/origin, duplicate/busy prepare, malformed inputs, pending cancellation and expiry, terminal immutability, and session isolation. It captures real Python exception and syntax diagnostics, wall timeout, a 65,536-byte flood, authenticated cancellation of a live two-process tree and forced host termination. The three completed additions each left 175 quiescent host handles. Normal terminal cases left no new staging directories. On an early development run the harness wrote to an already-closed console after successful crash checks; the final harness waits for that host's exit. Initial crash testing also exposed residual staged source; Windows deletion-on-close was added and the initial fixed QA file was cleaned up.

For reproduction, build both the transport and original CLI, then run `node apps/local-agent/scripts/test-execution-transport.cjs` on an interactive Windows desktop with the existing Playwright Chromium. Run `apps/local-agent/scripts/test-native-python.ps1` for the independent CLI regression. The final notebook frontend Run control remains a Neon integration task.

Suggested commit: `feat(local-agent): transport owner-reviewed Python runs over authenticated loopback`

Suggested PR: **PYTHON-EXEC-02A — authenticated local Python prepare, status and cancellation**

## Changed files

All paths below are under `apps/local-agent/`.

- Experimental build and transport: `execution-host/.gitignore`, `execution-host/Cargo.toml`, `execution-host/Cargo.lock`, `execution-host/src/transport.rs`.
- Existing host integration: `src/main.rs`, `src/notebook_host/mod.rs`, `src/notebook_host/execution.rs`, `src/notebook_host/http_tests.rs`.
- Shared reviewed runner and staging: `python-exec/Cargo.toml`, `python-exec/src/lib.rs`, `python-exec/src/main.rs`, `python-exec/src/manual.rs`, `python-exec/src/review.rs`, `python-exec/src/python_spike.rs`, `python-exec/src/bootstrap.py`, `python-exec/src/staging.rs`.
- QA and handoff: `scripts/test-execution-transport.cjs`, `scripts/test-transport-window.ps1`, `docs/PYTHON-EXEC-02A-HOST-TRANSPORT.md`.

Retained N01 manifests were checked read-only against 19 and 21 listed source identities and three retained executables, all matching. No N01, Lean or Mathlib launch occurred. No frontend, global progress journal, notebook storage or backup changes are part of this branch.

### Final check counts

| Check | Result |
| --- | --- |
| Release Chromium execution harness | 12 accepted requests, 9 approved launches, 11 terminal HTTP records, 1 intentional host death verified by external process handles. All final assertions passed. |
| Ordinary host Chromium security/connection regressions | 6/6. The separate Vite-to-Rust storage continuity case was excluded to keep frontend tooling/cache writes out of the read-only frontend tree. |
| Experimental Rust host | 25 library and 2 main tests passed, plus 2 dedicated session/lease regressions. The artifact boundary test was independently repeated against both manifests. |
| Original Rust agent, features `notebook-host,python-spike` | 91/91: 28 library, 2 main, 24 admission, 19 loopback, 5 Python fixtures, 13 subprocess lifecycle. |
| Manager and original native Python | 9/9 manager, 4/4 runner Rust tests, 13/13 native CLI smoke cases. |
| Trusted inputs | 14/14 file identities and 9/9 verifier tests. |
| Build and hygiene | Locked/offline release builds of both hosts and the CLI, format checks, focused Clippy with warnings denied and Git diff checks passed. |

The filesystem sandbox initially prevented an existing test from creating its temporary NTFS junction (24/25 experimental library tests passed there). The same test passed on Windows with junction creation available. On the first ordinary-host Chromium run all six cases stopped at host startup before browser assertions. The uninstrumented ordinary release rebuilt on the native desktop passed all six on rerun. The generic initial startup error did not establish a root cause. The new transport's live browser evidence is independent of those ordinary-host tests.

### Append-ready journal entry for Neon

**2026-11-25 · PYTHON-EXEC-02A · Native transport ready for owner review.** On base `b26509e`, an opt-in Windows execution host reused local pairing, exact native source review and the existing Job Object runner. Disposable Chromium received actual CPython 3.13.18 stdout `30\r\n`, exit 0, cleanup and pipe closure confirmed. Twelve accepted requests exercised review, expiry, denial, cancellation, errors, bounded output and process death. Three addition runs each left 175 host handles. Forced host termination killed both observed Python processes and removed staged source bytes. Abrupt termination can leave working directories and owner-created files. The ordinary host rejected all four execution routes even with a valid session. Counts, earlier harness/environment failures, file inventory and protocol fixtures are in the native handoff. Next: reconcile Neon's implementation against the captured v1 exchange, then verify the final frontend Run and stale-result handling against this host.
