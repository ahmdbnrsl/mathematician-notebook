# SPIKE-08A / SPIKE-08B — Rust local-agent experiments

The default build implements the accepted SPIKE-08A loopback boundary. The opt-in
`subprocess-spike` feature adds SPIKE-08B's fixed Rust diagnostic workers, with no
HTTP execution endpoint. Neither slice completes SPIKE-01, full SPIKE-08, runtime
isolation or Phase 0. No Python, Lean, notebook, database, cloud or launcher
operations exist. Existing `.env` files are not loaded. Windows x64 MSVC is the
only verified platform; native Linux/macOS targets require separate supervisors
and build/test evidence (TRD §6.0).

## Reproduce

From the repository root in PowerShell, using the existing Rust/MSVC installation:

```powershell
cargo fetch --manifest-path apps/local-agent/Cargo.toml --locked
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets -- -D warnings
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release
powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1
```

Only `cargo fetch` requires package-network access after checkout; the remaining
Rust commands use the cache. Tests need permission to connect to local sockets.
The browser smoke uses installed Node.js 22+ and Edge, built-in Node modules, and
an isolated headless browser profile under this package, removed on completion.
It installs nothing and changes no global settings. No browser security flags
are disabled. Windows may take additional time to report connection refusal;
shutdown drain timing is measured separately.

To start without the test harness:

```powershell
& ./apps/local-agent/target/release/notebook-local-agent.exe
# Optional explicit port (occupied port fails; no fallback):
& ./apps/local-agent/target/release/notebook-local-agent.exe --port 4174
```

Normal startup reports only a nonsecret diagnostic URL on stderr. Ctrl+C stops
accepting connections, drains active requests, then closes stalled connections.
The capability is deliberately unavailable in ordinary terminal mode. You can
open the diagnostic page and observe a rejected probe with an empty capability;
use the smoke harness for an authorized action. No operation runs on page load.

## Boundary contract

- Bind only `127.0.0.1`; default port `0`. No configurable interface, proxy, IPv6
  listener, remote service, or environment override.
- Derive Host as `127.0.0.1:<actual bound port>` and Origin as
  `http://127.0.0.1:<actual bound port>`. Compare exact single header values after
  HTTP parsing; reject duplicate values, aliases, different ports/schemes,
  missing/null/malformed Origins, absolute-form targets and queries.
- `POST /probe` requires the exact Host, Origin, a 64-character lowercase hex
  `X-Session-Capability`, `Content-Type: text/plain`, and body `probe`.
- Generate 32 bytes using the OS cryptographic random source once at agent
  startup. Fail closed on entropy failure. Never accept a caller-selected token.
  Every process restart creates a fresh session. The capability has no `Debug`
  implementation and never appears in HTTP responses or application logs.
- Validate authorization and fully validate the bounded body before incrementing
  the in-memory invocation counter. Success returns only `probe_ok`.
- Reject preflights and unsupported methods. No CORS allow headers or cookies.
  Error responses expose fixed categories, never submitted data.
- Immutable `GET /`, `/diagnostic.js`, and `/diagnostic.css` are public diagnostic
  assets, with Host validation but no Origin/capability requirement. This explicit
  exception allows browser navigation, which normally omits Origin. Assets contain
  no secrets or protected operations. All other routes are absent.
- Responses use `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, nosniff,
  and a restrictive CSP. The password field disables autocomplete and is cleared
  on activation/page exit. No storage APIs, CDN assets, or network dependencies.

| Limit | Behavior |
|---|---|
| Body | 1,024 bytes, checked both by Content-Length and cumulative streamed bytes |
| Headers | 32 fields and 8 KiB HTTP read buffer |
| Connections | Eight active connections; excess sockets immediately closed without a task |
| Duration | Five seconds from accepted connection, including incomplete headers/body and response |
| Reuse | HTTP keep-alive disabled; one request per connection |
| Shutdown | Stop accepting immediately; drain for at most two seconds, then abort and join tasks |

## Diagnostic capability exchange (not production authentication)

`--diagnostic-pipe` is an explicit Windows-only test mode. Before binding or
generating a capability, it uses `GetFileType` to require inherited stdin/stdout
pipe handles, rejecting terminal/file/device redirection. Its stdout is a private
IPC protocol, **not a log stream**: two initial lines (port, capability), then
invocation counts in response to `count` on stdin. `stop` or EOF requests shutdown.
Application logs remain on stderr. Never capture, tee, or persist this IPC stream.

The supplied Node harness receives the capability in its anonymous pipe, passes
it in memory through the isolated browser's loopback DevTools connection to the
diagnostic password field, and explicitly activates the button. This simulates
manual entry without clipboard use, terminal display, argument/URL embedding,
or persistent browser storage. Its stdout contains only sanitized PASS/FAIL
lines. The same-process Rust test observer also accesses capability/counters
directly; these methods have no HTTP equivalent.

This is a trusted diagnostic-parent handoff, not a safe production login/bootstrap
flow. A hostile local parent could read or persist its own pipe; the application
cannot prevent that. The smoke harness opens a temporary DevTools port and must
not be used around untrusted local processes. A production bootstrap requires a
separate design review before execution endpoints are added.

## Tests and evidence

The Rust integration suite uses real TCP connections and checks invocation counts
after each rejection. Cases cover missing/wrong/duplicate capabilities; hostile,
missing, null, malformed and duplicate Origins; Host aliases and rebinding-style
domains; proxy-header tricks; absolute targets; preflight/forms; malformed HTTP;
oversized fixed/chunked bodies; trailers/encodings; idle/slow clients; concurrency
exhaustion/recovery; new sessions; occupied ports; IPv4-only binding; graceful
drain/forced cleanup; and refusal of non-pipe diagnostic export.

The Edge smoke verifies idle page load, explicit successful action, cleared input
and empty web storage, missing capability, hostile preflight/simple fetch/form,
opaque origin, actual process restart, sanitized logs and shutdown. Browser
rejections alone cannot prove server policy: raw socket tests exercise the server
independently of CORS/private-network browser restrictions. DNS rebinding is
simulated by hostile Host values sent to the real loopback socket; no external
DNS infrastructure is used.

Actual dated results and initial failures are recorded in
[`PROGRESS.md`](../../docs/LOGS/PROGRESS.md). This fixture is diagnostic UI only;
headless functional checks are not a product visual/accessibility acceptance.

## Dependencies and residual risks

Five direct dependencies, exact versions plus Cargo.lock:

- `hyper` 1.12.0: HTTP parser/server and explicit per-connection limits.
- `hyper-util` 0.1.21: Tokio IO adapter only.
- `http-body-util` 0.1.5: frame reading and fixed responses.
- `tokio` 1.54.1: sockets, task lifecycle, deadlines, signal/IO/synchronization.
- `getrandom` 0.4.3: OS-backed cryptographic entropy.

Hyper replaces the proposed Axum layer because the task needs connection-level
limits below routing. No routing framework, TLS stack, JSON serializer, CLI
framework, browser test package, or global tool installation is required. Feature
flags are limited to those used. Registry sources and checksums are locked;
third-party code has not received an exhaustive security audit.

Dependency screening on 2026-11-01 reviewed the Hyper/Tokio RustSec package pages
and the recent Tokio advisories. The pinned Tokio 1.54.1 is in the patched ranges
for [RUSTSEC-2026-0384](https://rustsec.org/advisories/RUSTSEC-2026-0384.html) and
[RUSTSEC-2026-0386](https://rustsec.org/advisories/RUSTSEC-2026-0386.html).
This targeted review is not a full transitive `cargo audit`; that tool was not
installed or run. Dependency provenance/API references:
[Hyper](https://docs.rs/hyper/1.12.0/hyper/),
[Tokio](https://docs.rs/tokio/1.54.1/tokio/),
[getrandom](https://docs.rs/getrandom/0.4.3/getrandom/).

Trust boundary: hostile websites/untrusted HTTP clients versus this user's local
agent. Controls mitigate cross-origin/Host abuse and bound application resources;
they do not stop a local attacker repeatedly occupying all eight slots. There is
no guarantee against same-user malware, extensions, debugging, process memory
inspection, OS paging/crash dumps, or a compromised trusted harness. The code
never intentionally persists capabilities; it does not provide locked/zeroized
secret memory or verified constant-time machine code.

Remaining unverified areas include non-Windows platforms, entropy-source failure
injection, interactive Ctrl+C/browser UX, sustained adversarial load, production
bootstrap/CSRF design, process sandboxing, real runtime cancellation, filesystem
containment, installers, Python/Lean/Mathlib and offline notebook workflows.
Retain all authorization checks when eventually integrating SPIKE-01.

## SPIKE-08B — opt-in native Windows lifecycle diagnostic

Requires the existing Windows MSVC toolchain and Windows support for creation-time
`PROC_THREAD_ATTRIBUTE_JOB_LIST` (Windows 10+ API). Verified OS/build is recorded
in PROGRESS, not inferred for every Windows version. Nothing installs globally.
The only added direct dependency is optional, Windows-targeted `windows-sys`
0.61.2, Microsoft's low-level bindings, already present transitively in the lock.
It supplies Job Objects, process/pipe/handle and fixture memory APIs; no shell,
process-management framework, extra async runtime or container dependency.

```powershell
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --features subprocess-spike
& ./apps/local-agent/target/release/spike-supervisor.exe smoke
powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1
git diff --check
```

Cargo builds the two diagnostic binaries alongside integration tests. The worker
is resolved only as `spike-worker.exe` beside the current executable (or the
parent of Cargo's `deps` directory). There is no caller-supplied path, command,
script, working directory or environment API. `Scenario` selects compiled,
trusted cases; unknown/extra CLI arguments fail. The executable directory must
remain trusted. This is not a signed-binary or same-user tampering defense.

`Supervisor::start` immediately rejects excess runs rather than queuing them.
`Run::cancel` is idempotent, closes stdin for cooperative EOF, then escalates to
whole-job termination after a grace period. `finish_input` sends only EOF for
the fixed root-exit handshake. Terminal outcomes are committed under a mutex;
late cancellation cannot change them. Dropping a run cancels it. Shutdown closes
admission, cancels all runs and joins supervisor threads. Output is raw bytes,
including invalid UTF-8; consumers must not render it as trusted HTML.

| Bound | Diagnostic policy |
|---|---|
| Concurrent runs | Two per supervisor, no waiting queue |
| Worker processes | Job active-process limit 3; no breakaway flags |
| Memory | 128 MiB aggregate committed virtual memory per job, not resident RAM |
| CPU | Two seconds aggregate user CPU time per job, not a percentage/rate cap |
| Wall time after creation | Five seconds; CPU fixture allows 15 seconds for scheduling tolerance |
| Cancellation grace | 250 ms cooperative EOF before forced job termination |
| Cleanup observation | Two seconds for zero job activity and signaled process handles |
| Output | 64 KiB each stdout/stderr; overflow terminates the job |
| Capture | Alternating reads of at most 4 KiB from finite anonymous pipes; no output queue or reader threads |
| PID query | Fixed capacity 16, allowing Windows auxiliary-process headroom; failure/overflow never implies cleanup |

Ownership and creation are explicit: an unnamed non-inheritable job is owned by
one supervisor thread. Limits are installed and queried before creating a worker.
`CreateProcessW` uses creation-time job assignment, suspended startup, an explicit
three-handle stdio inheritance list, fixed working directory and an environment
containing only `SystemRoot`. Job membership is checked before resume. The worker
cannot inherit the supervisor's session capability or cloud environment variables.
The test parent supplies nonsecret canaries; the worker checks the entire received
environment and checks that job/unrelated inheritable event handles are absent.
Job handles never enter the inheritance list. Descendants also use no-window
creation. Creation failures never retry without containment or request breakaway.

Win32 requires temporarily inheritable handles even with an explicit handle list.
All process creation in the diagnostic parent must coordinate through
`diagnostics::process_creation_guard`, including test harness `std::process::Command`
spawns. The guard covers creation only, allowing concurrent execution. An unrelated
library that performs broad-inheritance spawning without that lock could inherit
temporary pipe handles; integrating other process launchers requires review.

On normal root exit, cancellation, timeout or output overflow, terminate the
whole job and retain process handles from the bounded PID snapshot. Cleanup is
confirmed only after job accounting is zero, root/observed handles signal, and
both captured pipes report closure. A successful termination request alone is
insufficient. Unknown cleanup poisons the supervisor and prohibits new runs.
Pre-creation setup failure is recoverable because no worker exists. Failure after
creation closes the job via RAII, reports cleanup unconfirmed and fails closed.
`setup_error` contains only a numeric OS error. OS calls such as `CreateProcessW`
and thread joins are synchronous; this experiment does not promise hard real-time
deadlines under a stuck kernel/driver or resource-starved machine.

Tests hold process handles across cancellation and unexpected supervisor kill,
including a pre-resume checkpoint. A ready root/child/grandchild tree proves
kill-on-last-job-handle-close rather than relying on direct-child kill. Compatible
and restrictive enclosing-job fixtures run in disposable supervisors; incompatible
assignment fails closed. Actual limit readback, small/oversized memory allocations,
excess child creation, and measured job user CPU time verify the three resource
limits. A deliberately invalid cleanup query verifies that independently observed
teardown is never misreported as supervisor-confirmed cleanup. Root-exit handshakes
allow tests to retain handles before the root exits with live descendants.

### Build/distribution boundary and limitations

`subprocess-spike` has no default feature activation; both diagnostic binaries
have `required-features`. A separate default artifact check is reproducible with:

```powershell
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --no-default-features --bins --target-dir apps/local-agent/target/default-feature-check
Get-ChildItem apps/local-agent/target/default-feature-check/release/*.exe
```

The only normal executable must be `notebook-local-agent.exe`. Future distribution
staging must explicitly allowlist that binary and never glob an old `target/release`
directory: Cargo does not remove diagnostic executables from earlier opt-in builds.
No installer or production packaging system exists yet, and neither diagnostic
binary is a distribution input.

`subprocess/mod.rs` contains ordinary Rust lifecycle values/orchestration;
`subprocess/windows.rs` owns Win32 APIs. The whole experimental module is gated
by Windows and the feature. Windows-only test observers live under `diagnostics`,
outside the portable contract. Non-Windows diagnostic binaries exit unsupported;
there are no fake Linux/macOS supervisors or cross-platform support claims.

Job Objects do not restrict filesystem/network access, credential access through
other OS channels, process injection, or hostile same-user code. No secure sandbox,
untrusted notebook execution, hard disk quota or CPU-rate guarantee is established.
Only fixed trusted workers are authorized. Linux/macOS supervision, runtime
provisioning and native distributions require separate work; Docker is not a
fallback for missing isolation.

API/provenance references: [Microsoft windows-rs](https://github.com/microsoft/windows-rs),
[process attributes](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute),
[Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects),
[nested jobs](https://learn.microsoft.com/en-us/windows/win32/procthread/nested-jobs),
[job limits](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information).
Targeted API review is not an exhaustive dependency/security audit.
