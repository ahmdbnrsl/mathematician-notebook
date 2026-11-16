# SPIKE-08A / SPIKE-08B / SPIKE-02A — local-agent experiments

The default build implements the accepted SPIKE-08A loopback boundary. The opt-in
`subprocess-spike` feature adds SPIKE-08B's fixed Rust diagnostic workers, with no
HTTP execution endpoint. The separate opt-in `python-spike` adds only a fixed
managed CPython fixture. These slices do not complete SPIKE-01/02/08, runtime
isolation or Phase 0. No arbitrary notebook Python, Lean, database, cloud or launcher
operations exist. Existing `.env` files are not loaded. Windows x64 MSVC is the
only verified platform; native Linux/macOS targets require separate supervisors
and build/test evidence (TRD §6.0).

## Trusted input byte reproducibility (RUNTIME-REPRO-01)

Trusted fixture and manifest identities are SHA-256 hashes of exact file bytes,
not Git object IDs or hashes of parsed/normalized text. Verification accepts one
identity per input. Do not normalize input at runtime or add alternate hashes to
accommodate checkout conversion.

Package `.gitattributes` pins the Mathlib proof and import fixtures to LF; the
existing nested Lean attributes already pin core fixtures to LF. The two legacy
manifests use `-text` to retain their approved opaque bytes, including the core
manifest's mixed endings (179 CRLF, one LF). Manifest-only `cr-at-eol` whitespace
attributes preserve ordinary trailing-space checks without flagging pinned CRs.

| Input (relative to this package) | Bytes | Approved SHA-256 |
|---|---:|---|
| `lean-spike-manifest.json` | 5950 | `42590b9cef70fda0ed3951887fd5f0e82a0e575b3f32ff1fdb5aa80fcd6438cc` |
| `mathlib-import-manifest.json` | 9010 | `fa33544bb5fd4415ceecdc493b8ecea1a1c9131a5633876843781fe9206e3df2` |
| `tests/fixtures/mathlib-proof/Square.lean` | 151 | `e427835d13ecaf7c077c49bcb437c140d8159f69ccee4fd5cdf0569452ce9adf` |
| `tests/fixtures/mathlib/Import.lean` | 33 | `39b6ad78052da6f6d1c03ad54506c91a82596465dde4e4bfecdf51b084d75f36` |

Run these offline checks from the repository root with Node.js and Git:

```powershell
node apps/local-agent/scripts/check-trusted-inputs.mjs
node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-features --lib -- --skip retained_environment_has_only_fixed_candidate_and_core_paths --skip subprocess::approval::tests
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-features --doc
git diff --check
```

The checker verifies these four identities, their existing Rust pin references,
and all ten core fixtures after verifying the exact manifest. It rejects missing,
changed, oversized or substituted inputs without repair. Rust reference checks
are development consistency checks; they are not a source parser or a new trust
authority. No runtime, approval, provisioning or network API is invoked.

Nine Node tests include clean index-to-checkout matrices for `core.autocrlf=true`,
`false`, and `input`, comparing all 14 files with staged blobs. They reproduce
the original missing-attributes defect and reject tampering/newline variants.
Temporary repositories stay under ignored `target/`; they do not modify the
real index, worktrees, global Git settings, installations or receipts. These
Windows tests establish checkout-policy consistency, not cross-platform runtime
support. Attributes do not repair already dirty files automatically: inspect
local changes before any separate checkout repair; never reset them blindly.

The selected Rust library command includes both original failing proof identity
tests without executing Python/Lean/Mathlib. It deliberately excludes retained
installation preflight and approval tests that create synthetic receipt files;
the ignored native observation remains ignored. This is not the complete live
runtime suite. Historical receipts remain consumed; successful identity checks
do not authorize any new execution. See LOG-059 for actual verification evidence.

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

## SPIKE-02A — managed native CPython fixture

`python-spike` depends on `subprocess-spike` and optional exact `serde` 1.0.228 /
`serde_json` 1.0.145. One private `LaunchSpec` feeds the existing Windows supervisor;
there is no second process manager, shell, HTTP execution route, pip, Jupyter,
network runtime service, or caller-supplied path/source/environment interface.
Normal builds exclude `spike-python.exe` as well as the Rust diagnostic binaries.

The pinned runtime is standard-GIL CPython **3.13.18**, Windows x64 MSVC, Astral
python-build-standalone **20261026**, `install_only_stripped`. It is an Astral
binary distribution, not a python.org Windows installer. The official Python
security release and its source hashes are separate from this archive:
[Python release](https://www.python.org/downloads/release/python-31318/),
[binary release/checksums](https://github.com/astral-sh/python-build-standalone/releases/tag/20261026).
The exact URL, archive SHA-256 and installed executable/DLL hashes are recorded in
`python-spike-manifest.json`. Archive SHA-256:
`7369f7a35f261222a6ac8b3a87c1c88eeebee8af945d85346202591a64038dd3`.

Provision explicitly, once; uv 0.13.6 is required for new provisioning:

```powershell
powershell -NoProfile -File apps/local-agent/scripts/provision-python-spike.ps1
# Read-only validation of an existing installation; no network or Python launch:
powershell -NoProfile -File apps/local-agent/scripts/provision-python-spike.ps1 -VerifyOnly
```

The script verifies the exact uv catalog entry and cached/downloaded archive hash
before `uv python install`, with `--no-bin --no-registry --no-config`. uv manages
only `apps/local-agent/target/python-managed`; its cache/archive also remain in
ignored `target`. Existing valid installations are reused, not reinstalled.
An invalid existing installation fails rather than being replaced. No PATH,
registry, system Python, global uv configuration or execution policy changes.
The script resolves uv during explicit setup only. Rust never invokes uv or
searches PATH; offline execution needs only the provisioned files.

Rust canonicalizes the fixed installation and checks containment, required DLLs,
encoding module, BUILD marker and x64 PE header before launch. The trusted fixture
checks actual CPython version, implementation, pointer width, executable identity
and isolation flags before doing mathematics. `SystemRoot` is the only inherited
worker environment entry; the fixture asserts this and tests supply nonsecret
credential/Python-variable canaries to the parent. Launch flags are `-I -S -B -u`.
The working directory is the repository fixture directory; the absolute script
`tests/fixtures/python/fixed worker.py` deliberately contains a space. Local
`json.py` and `sitecustomize.py` traps prove current-directory imports/site hooks
are excluded. Paths are trusted fixed adapter outputs, not user parameters.

All SPIKE-08B bounds remain unchanged: two runs, three job processes, 128 MiB
committed memory, two seconds user CPU, five-second runtime deadline, 250 ms
cancellation grace, two-second cleanup observation and 64 KiB per stream.
Root-exit fixtures use an explicit EOF handshake. Fixed descendants get NUL stdin:
a pending parent read on a shared Windows pipe was observed to block descendant
startup. Output handles are explicitly redirected and `close_fds=True` is used.
No runtime limit was increased to fix that failure.

### JSON Lines contract, version 1

Bytes must be valid UTF-8, end in LF, and contain exactly one JSON object per
record. A record is at most **4096 bytes excluding LF** (including any CR); total
stdout and stderr are independently bounded at 65536 bytes. Whitespace inside a
JSON record is allowed; blank/trailing records or non-JSON trailing content fail.
Validation occurs on bounded captured output after process completion; there is
no partial-result publication or incremental notebook protocol in this spike.

| Order | Required fields, no others | Valid values |
|---|---|---|
| First: ready | `version`, `event`, `implementation`, `python`, `bits`, `pid` | Integer `1`, string `ready`, string `cpython`, string `3.13.18`, integer `64`, nonzero unsigned 32-bit process ID |
| Second: result | `version`, `event`, `type`, `value` | Integer `1`, string `result`, string `scalar.int`, signed 64-bit integer exactly `385` for this fixed fixture |

The identity-only probe requires ready and EOF, with no result. The mathematical
fixture requires ready then exactly one result. Fields are required and typed;
null, booleans/floats as integers, out-of-range numbers, duplicate keys, unknown
fields/events/versions, missing/reordered/duplicate events, malformed JSON and
invalid UTF-8 all fail. Success additionally requires `Exited`, exit code zero,
confirmed process cleanup and closed pipes. A printed 385 never overrides a
nonzero exit, cancellation, timeout, output limit or cleanup failure. Lifecycle
fixtures intentionally do not produce valid mathematical results (tree probes
emit multiple ready records); they are assessed only as lifecycle tests.

```powershell
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features python-spike
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --features python-spike
& ./apps/local-agent/target/release/spike-python.exe smoke
powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1
git diff --check
```

Required Python integration tests fail if provisioning is absent; they are not
silently skipped with the feature enabled. Default-feature tests deliberately
exclude diagnostics. See PROGRESS for actual commands/results and initial failures.
`hold-tree` is a fixed disposable-supervisor test mode; all other CLI arguments
except `smoke` are rejected. The source checkout is required at runtime; this is
not relocatable production packaging. Existing default artifact verification and
explicit distribution allowlisting remain mandatory.

These checks trust the executable directory and fixture source. The manifest
does not make the filesystem immutable or eliminate same-user replacement races.
No filesystem/network sandbox or arbitrary-code safety is established. Offline
tests execute without fetching or invoking uv; they do not change system network
configuration. Python/stdlib loading expands the trusted computing base beyond
the Rust worker. Linux/macOS, real notebook inputs, environment installation UX,
runtime updates, safe production bootstrap and full dependency auditing remain
separate work. No Docker/Podman/WSL2/VM fallback is used.

## SPIKE-03A: trusted native Lean proof fixtures (Windows only)

Opt-in `lean-spike` reuses the existing supervisor. No HTTP execution, arbitrary
source/command/path API, Mathlib, Lake build, toolchain download or second process
manager. The approved pin is `leanprover/lean4:v4.35.0`, commit
`eb6cafb7290e8bd5f2937522d8d804f58f02bafc`, `x86_64-w64-windows-gnu`.
The parent resolves the fixed installation below `%USERPROFILE%/.elan/toolchains/`;
workers receive only SystemRoot and execute the actual absolute `bin/lean.exe`,
not a PATH lookup or Elan shim. Existing installation is required; enabled tests
fail rather than skip if it is absent. Nothing changes global PATH or registry.

`lean-spike-manifest.json` records local SHA-256 fingerprints for the executable,
seven runtime binary files in total, the imported core-module closure's compiled
artifacts, and ten fixed sources. Rust embeds that manifest, checks canonical
containment, byte lengths, streaming hashes and x64 PE identity before launch.
Windows CNG provides hashing through the existing windows-sys dependency; no new
crate is required. The verification-only PowerShell script checks the same pins
without executing Lean or downloading anything. These locally measured hashes
are not independently authenticated upstream release provenance. Fixtures use LF
checkout rules so their byte identities remain stable.

### Checking configuration and memory gate

The exact valid declaration is:

```lean
prelude
import Init.Prelude
import Init.Notation
import Init.Tactics
theorem spike_add : (2 : Nat) + 3 = 5 := rfl
#check spike_add
#print axioms spike_add
```

All proof fixtures use `--trust=0 --threads=1 --json`. The explicit prelude avoids
the default large Init import; it preserves actual elaboration, kernel checking
and the transitive axiom audit. The first enforced-job measurements for the four
primary fixtures were 38,273,024–38,502,400 bytes of peak job commit. The original
default-Init standalone samples were approximately 432–435 MiB; those standalone
metrics are not substituted for Job Object measurements. `Memory.lean` retains
the default import as a controlled failure case under the original limit.

Limits remain three processes, 128 MiB aggregate job commit, two seconds aggregate
user CPU, five seconds execution wall time and 64 KiB per output stream. Job peak
commit is queried from `JobObjectExtendedLimitInformation.PeakJobMemoryUsed` after
termination; CPU comes from job accounting. Peak accounting can exceed
the configured cap on a failed memory allocation; it is not an RSS measurement.
No resource limit was increased. Startup validation/hashing happens in the parent
and is outside the child execution clock; synchronous filesystem/Win32 calls do
not have hard wall-clock deadlines.

### Proof evidence contract v1

`lean_spike::start` accepts only fixed fixture IDs. `LeanRun::wait` produces a
versioned result with source digest, toolchain/commit, status, optional proof
identity/statement/axioms and bounded process diagnostics. There is no public
parser or classification function accepting caller-supplied process output. A generic
supervisor Outcome is not sufficient to create a verified adapter result.

Observed Lean JSONL fields are exactly `caption`, `data`, `endPos`, `fileName`,
`isSilent`, `keepFullRange`, `kind`, `pos`, `severity`. Positions contain u32 `line`
and `column`; endPos is required but may be null for errors. Strings, booleans and
positions are strictly typed; duplicate/unknown fields fail. UTF-8, complete LF
records, 4096-byte maximum records, at most 16 records and the 64 KiB stdout limit
are checked before accepting evidence. Invalid JSON/UTF-8, omitted fields,
truncation, duplicate/reordered/trailing proof records and incorrect paths,
positions, kinds or statements cannot produce Verified.

For Valid.lean, require exactly two information records, at lines 6 and 7:

- `spike_add : 2 + 3 = 5`
- `'spike_add' does not depend on any axioms`

The source hash identifies the exact theorem statement and proof, rather than
merely its name or pretty-printed text. Verified additionally requires the pinned
runtime, no errors/warnings/stderr, exit zero, successful process completion,
original limit readback/measurements and confirmed process cleanup/pipe closure.
Only Verified carries proof evidence. The ordinary messages are not an independent
proof certificate: the fixed source, trusted toolchain and supervised run are all
part of the acceptance boundary.

False equality produces errors and exit 1; Lean can also emit a recovery declaration
with sorryAx after that error. Explicit sorry/admit exit 0 with a warning and sorryAx.
An unfinished goal exits 1; a used custom axiom can exit 0 without a warning.
These remain Rejected or IncompleteOrUntrusted, never Verified. The empty-axiom
policy is specific to this theorem, not a future Mathlib axiom policy. A different
fixed source with valid-looking audit messages is also rejected. Other states
include IdentityConfirmed, ToolchainError, ExecutionFailed, ProtocolError, Timeout,
Cancelled, ResourceLimit and CleanupFailed. Cleanup failure outranks proof evidence;
unknown failure attribution remains an execution failure, not assumed resource exhaustion.

### Lifecycle and inherited coverage

The fixed Hold scenario runs Lean `--stdin` and keeps its input pipe open, with no
source-writing API. Its PID handshake confirms creation-time job assignment and
ResumeThread, not Lean elaboration readiness. This avoids the large Init.System.IO
closure needed by an IO.sleep fixture, which failed the unchanged memory limit.
Hold is never eligible for Verified. Tests retain process handles, check timeout,
idempotent/late cancellation, admission recovery, shutdown and supervisor death.

The existing Rust fixtures still verify descendant trees, root-before-descendant
exit, enclosing jobs, inherited handles, resource enforcement and unconfirmed-cleanup
poisoning. Lean fixtures themselves do not spawn descendants; those inherited
regressions are not mislabeled as Lean-specific descendant experiments. The
inheritance diagnostic now compares kernel object identity while the child is
suspended, with positive stdio controls. A valid numeric child handle can refer
to an unrelated object, so numeric validity alone was an unreliable leak test.
See [CompareObjectHandles](https://learn.microsoft.com/en-us/windows/win32/api/handleapi/nf-handleapi-compareobjecthandles).
Copies are made only into the parent, owned and closed there; no job handle is
given to the child by this diagnostic.

### Reproducible verification

From the repository root, with the approved existing Python installation for
Python/all-feature regressions:

```powershell
powershell -NoProfile -File apps/local-agent/scripts/verify-lean-spike.ps1
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features python-spike
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features lean-spike
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-features
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --all-features
& ./apps/local-agent/target/release/spike-lean.exe smoke
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --no-default-features --target-dir apps/local-agent/target/default-lean-exclusion
Get-ChildItem apps/local-agent/target/default-lean-exclusion/release/*.exe
powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1
git diff --check
```

Only `notebook-local-agent.exe` belongs in that separate default output directory.
The diagnostic CLI accepts only `smoke` and disposable-test `hold`; it is not a
production package. Source checkout and installed Elan tree remain required.
Tests/commands operate offline without invoking Elan or provisioning. System
networking is not disabled; no filesystem/network sandbox, same-user tampering
resistance, hostile-code safety, Mathlib compatibility, installer or cross-platform
support is claimed. Full SPIKE-03/01/08 and Phase 0 remain incomplete. See LOG-025
for actual execution evidence, including environment failures and corrections.

## SPIKE-03B Gate B.1 — trusted import diagnostic (blocked)

Opt-in `mathlib-spike` adds `spike-mathlib-import`; its normal command accepts no arguments. It
reuses the supervisor and unchanged 128 MiB job / two-second user CPU / five-second
wall / three-process / 64 KiB-stream limits. It executes exactly the repository's
one-line `tests/fixtures/mathlib/Import.lean` with `--trust=0 --threads=1 --json`.
There is no theorem, proof result, HTTP endpoint, shell or caller-supplied path.

Preflight requires the retained ignored `target/mathlib-managed` A.5b environment.
`mathlib-import-manifest.json` pins 45 extraction inventories, the downstream Lake
manifest and nine detached Git HEAD files. All 10,635 candidate artifacts are
rehashed; missing, mismatched or extra files fail closed. The eight fixed candidate
package paths (`aesop`, `batteries`, `importGraph`, `LeanSearchClient`, `mathlib`,
`plausible`, `proofwidgets`, `Qq`) use `.lake/packages/<package>/.lake/build/lib/lean`.
The validated installed toolchain's `lib/lean` follows them. Cli has no artifact in
this closure and supplies no search path. Only LEAN_PATH and SystemRoot enter the
child environment. No parent PATH, LEAN_PATH, rc3 workspace or Lake resolution is
used. The fixture directory must contain only the exact source. Existing SPIKE-03A
runtime/PE fingerprints are reused; this does not hash the entire installed Lean
core library or provide resistance to same-user replacement races. Receipt hashes
are local consistency evidence, not independent upstream provenance.

Version-1 `ImportResult` separates imported, execution/environment failure,
resource limit, timeout, cancellation and cleanup failure. Imported requires an
actual supervised fixed launch, exit zero, no output/diagnostics, original limit
readback and confirmed cleanup/pipe closure. It is never a proof certificate.
Unit/preflight tests do not launch Mathlib; they require retained provisioning
artifacts when this opt-in feature is tested.

```powershell
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-features
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --all-features
# One diagnostic attempt; do not repeat after reaching the resource decision gate:
& ./apps/local-agent/target/release/spike-mathlib-import.exe
```

LOG-033 records the one release attempt: ResourceLimit, exit 1, Job Object peak
146,280,448 bytes against 134,217,728, CPU 156,250 ticks, approximately 216 ms from
observed creation to completion; cleanup and pipes confirmed. Lean reported a
failed read of `Init/Data/BitVec/Lemmas.olean.private`, which exists and was readable
outside the capped job. Classification uses queried job accounting; the diagnostic
alone does not identify allocation denial. No unrestricted peak or successful
Mathlib loadability is established. Do not rerun with increased limits without
separate owner approval. Diagnostic binaries remain excluded from default builds;
packaging must allowlist the normal agent, not glob old target directories.

### Gate B.1a — completed single 512 MiB diagnostic probe

An additional `mathlib-memory-probe` feature permits only the exact `probe-512`
command on the diagnostic. The private memory policy is restricted to the fixed
Mathlib import; there is no numeric limit, executable, source or path argument.
Normal Rust/Python/Lean-core/Mathlib starts still select 128 MiB, including builds
with all features enabled. Actual Windows limit readback is checked before child
creation, and result acceptance also checks the expected profile. All other
limits and supervision behavior are unchanged.

The approved one-time command was:

```powershell
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --features mathlib-memory-probe
& ./apps/local-agent/target/release/spike-mathlib-import.exe probe-512
```

Do not repeat this consumed approval. LOG-034 records ResourceLimit / exit 1,
configured and effective 536,870,912 bytes, queried job peak 536,907,776 bytes,
0.09375 s user CPU and approximately 1.655 s observed creation-to-result time.
The diagnostic reported a read failure for `Lean/Elab/InfoTree/Types.olean`, which
exists and is readable outside the capped run. Cleanup and pipes were confirmed.
No successful target import, unrestricted peak requirement or theorem is established.
Further execution or resource changes require separate owner approval.

### Gate B.1b — capacity-gated 5 GiB option (execution blocked)

The existing `mathlib-memory-probe` feature also recognizes only the exact
`probe-5120` diagnostic command, selecting 5,368,709,120 bytes for the fixed import.
No numeric resource setting, source, executable or search-path argument is accepted.
Normal starts remain 128 MiB and `probe-512` retains 512 MiB, including all-feature
builds. Both diagnostic policies reject other worker scenarios.

The 5 GiB path reads Windows GetPerformanceInfo immediately before CreateProcessW.
Available physical RAM and system commit headroom must **each** be at least 7 GiB:
5 GiB potential job plus 2 GiB reserved operational headroom for concurrent host
activity. Query/counter errors and insufficient capacity fail closed. This is a
point-in-time admission check, not an OS reservation or a hard safety guarantee.
Existing pre-creation Job Object limit readback and all other limits are unchanged.
The extra windows-sys ProcessStatus API feature adds no package/version dependency.

On 2026-11-04, external host preflight found only 1,482,194,944 available physical
bytes despite 13,194,297,344 bytes of available system commit. The native read-only
capacity test also found insufficient physical RAM. **No probe command or import
was executed.** Configured policy is implemented; effective 5 GiB readback, runtime
peak/CPU/wall, diagnostics and cleanup are unmeasured. See LOG-035.

Build (without execution):

```powershell
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --features mathlib-memory-probe
```

The unexecuted command would be `spike-mathlib-import.exe probe-5120`. Do not invoke
it after a failed host-capacity preflight. Resume only on owner instruction with a
fresh sufficient capacity check and the existing CreateNew attempt-marker procedure.
No automatic retry, pagefile/system change or Mathlib theorem is part of this gate.

### Gate B.1c — single 60-second import diagnostic (CPU limit reached)

The exact `probe-5120-60s` command, under `mathlib-memory-probe`, selects only the
fixed Mathlib import with the existing 5 GiB memory policy and a private 60-second
execution wall deadline. Normal commands keep their existing five-second deadline;
the established Rust CPU-limit fixture's 15-second diagnostic tolerance is unchanged.
CPU remains two seconds, processes three, streams 65,536 bytes each, and the same
7 GiB physical/commit capacity gate and pre-creation job readback apply.

The CLI's outer completion wait is 180 seconds for this command only, including
artifact revalidation and cleanup; it does not enlarge the 60-second child budget.
At most 12 diagnostic parent-side progress lines query job peak/CPU every five
seconds, independently of the bounded Lean streams. There is no numeric resource
argument, source/path input or HTTP execution route.

The approved single command was `spike-mathlib-import.exe probe-5120-60s` after a
release build with `--features mathlib-memory-probe`. Do not repeat this consumed
approval. LOG-037 records ResourceLimit, exit `0xC0000044` (STATUS_QUOTA_EXCEEDED),
2.21875 seconds aggregate user CPU against two seconds, 2,144,776,192 peak job bytes
and 6.349 seconds observed creation-to-result. Lean output was empty; cleanup and
pipes were confirmed. The import did not succeed. A separate owner CPU-feasibility
decision is required before further attempts; no full memory/CPU demand or sustainable
Mathlib budget is established by this incomplete run.

### D-03B-CPU-001: one approved CPU-feasibility diagnostic

The opt-in mathlib-memory-probe feature recognizes the exact argument D-03B-CPU-001. It selects only the existing trusted import with 5 GiB job memory, 30 seconds aggregate user CPU, 60 seconds execution wall, three processes and 64 KiB per stream. Other starts retain their previous limits. This is not a normal runtime budget or permission to run arbitrary Lean.

Before launch, the adapter revalidates the pinned environment and manifest. The supervisor requires the exact version-1 approval receipt in target/mathlib-managed/d-03b-cpu-001/approval.json and atomically creates consumed.json with create_new, writes the receipt and syncs it. Missing, malformed, mismatched or already-consumed state fails closed. A failed launch after consumption exhausts the attempt; do not remove/reset the marker. The receipt records the owner's conversation decision; it is not a signature or protection against same-user modification.

The existing native 7 GiB physical/commit-capacity guard and Windows job-limit readback apply before process creation. Normal handle ownership, creation synchronization, bounded capture, cancellation and cleanup remain in the same supervisor. No new dependencies, paths/arguments supplied by callers, HTTP routes or provisioning.

The command is not a general reproduction instruction: the owner's single execution authorization is consumed when its guard succeeds. See the latest PROGRESS entry for the actual outcome and whether any execution remains authorized.
D-03B-CPU-001 implementation checks passed on 2026-11-05, but the final capacity gate failed (6,818,238,464 physical bytes available versus 7,516,192,768 required). Zero import attempts; approval.json is retained and consumed.json is absent. Do not infer an effective 30-second job readback or import result. Resume only after fresh capacity admission; see LOG-039.

### Gate B.2 preparation — D-03B-PROOF-001 pending approval

The opt-in mathlib-proof-spike feature adds only the fixed Square.lean proof and diagnostic binary. Source SHA-256 e427835d13ecaf7c077c49bcb437c140d8159f69ccee4fd5cdf0569452ce9adf binds the exact spike_square statement, ring1 proof and line-7 axiom audit. Reuse pinned Lean 4.35.0, Mathlib 56a005855ea17e0b0958f73ec801ae140b0a1679, existing artifact validation/LEAN_PATH and Job supervisor. No caller source/path/resource input or HTTP route.

Verified requires validated source/environment, a real supervised exit zero, matching limits, no stderr/errors/warnings, one strict JSON diagnostic auditing exactly spike_square, and confirmed cleanup/pipes. Accept only a duplicate-free subset of {propext, Classical.choice, Quot.sound}, including empty; reject sorryAx/custom axioms, missing/extra/truncated/malformed evidence. The fixed source plus successful checking binds the expected declaration and statement; no additional #check is inserted into the owner-specified fixture. Actual proof diagnostics are unobserved: the existing Lean-core schema is a fail-closed expectation, not verified Mathlib output compatibility.

A separate proof receipt/atomic consumed marker is required; the consumed import approval cannot substitute. Proposed one-attempt envelope: 5 GiB job memory, 30 s aggregate user CPU, 60 s wall, three processes, 65,536 bytes per stream, fresh 7 GiB physical and commit headroom each. Normal defaults unchanged. No proof receipt or real execution until explicit owner approval. Local receipts prevent accidental replay, not same-user tampering. See LOG-041 for verification and the pending decision.


## HOST-01A — authorized diagnostic status (2026-11-15)

Use the existing protected POST /probe with exact text/plain body `status` (six bytes). The original body `probe` still returns probe_ok. Status passes the same exact Host, Origin, single in-memory X-Session-Capability, media/encoding/body/header/connection checks. No new public endpoint or CORS grant exists. Request body remains capped at 1024 bytes, eight concurrent connections, five-second connection deadline and two-second shutdown drain. Normal CLI startup still prints only the diagnostic URL; obtaining a capability remains diagnostic pipe/manual fixture behavior, not production bootstrap.

Status uses typed Serde serialization, reusing the already pinned serde/serde_json versions in the default build (no new package versions or lockfile changes). JSON is capped at 512 bytes and has exactly five fields: protocol_version (1), agent_version (package version), session_id (independent random 64-character lowercase hex correlation value), lifecycle (running), capabilities ([probe,status]). The ID is not an OS PID, host fingerprint, authorization token or derivative of the secret. It renews with each bound Agent session. No paths, environment, notebook data or mathematical runtime inventory appears. Strict schema decoding tests reject unknown/duplicate/missing fields, wrong types and unknown enum values; the HTTP input is an exact byte command, not JSON.

A successful response proves this diagnostic handler was serving at the sampled instant. It cannot promise future availability, mathematical readiness or shutdown completion. Bind failures are still sanitized by main; normal startup/shutdown notifications are unchanged. On shutdown, listener closure and bounded connection drain remain authoritative. Pending status requests completing after shutdown begins receive 503 agent_stopping; already sampled responses may finish draining. The harmless probe retains its established drain behavior. Aborted tasks/connection failure produce no successful status. No HTTP shutdown operation is added. Restart requires fresh capability handoff; old capabilities fail even with correct new Host/Origin. Session lifetime has no time-based expiry or revocation API; do not describe it as expiring on a timer.

Verification: cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check; cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings; cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features; cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike; cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --no-default-features; powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1. The subprocess feature executes fixed Rust test workers only; do not run all-feature mathematical tests. LOG-061 contains actual counts. The repeated-status test checks 64 identical bounded responses, zero probe calls and return to zero active connections each time; this is bounded regression evidence, not a heap leak profiler.

## Historical HOST-01B proposal — superseded by approved implementation below

**2026-11-15 design revision:** The implementation-ready recommendation is now [HOST-01B-DECISION.md](../../docs/PROJECT-rules-and-descriptions/HOST-01B-DECISION.md). It supersedes the tentative secret-entry ceremony below with native console approval of a public request code, fixes the proposed origin to 127.0.0.1:5173, and specifies bounded pairing/revocation and migration tests. The following text records the earlier proposal, not approved or implemented behavior.

No reviewed production browser bootstrap exists. Vite's origin differs from the random agent port, and IndexedDB is origin-specific. HOST-01A therefore does not connect the notebook UI or claim Connected/Ready.

Proposed bounded prototype design for review:

1. Serve the built notebook assets and protected diagnostics from one stable, installation-selected IPv4 loopback origin owned by the trusted local host process. Reserve an explicit port; fail visibly if occupied rather than silently fall back. Discovery is the trusted host's Open Notebook action using its verified listener, never browser port scanning or a remote directory. Asset serving, path traversal/CSP review and host ownership are new work, not existing functionality.
2. Preserve the user's current notebook origin before adoption. Existing development stores on 127.0.0.1:5173 and :5174 are distinct. Owner must select the stable prototype port; if it differs from an existing store, explicitly export there and import at the new origin using BACKUP-UI-01. Do not pretend storage moves automatically or change the port on restart. Stop Vite before binding the same port. Multiple installations/port collisions require an explicit decision.
3. First-session pairing must have a trusted local user gesture. Candidate prototype ceremony: the trusted host displays a short-lived, one-use high-entropy pairing grant for manual entry in a password field at the exact notebook origin. Keep it only in process/browser memory; no URL, argv, logs, clipboard/history or persistent browser storage. A dedicated pairing POST must verify Host/Origin, request size, rate/concurrency and expiration, atomically consume the grant, then return a fresh session capability over the same-origin response. Clear the input immediately. No publicly callable unauthenticated capability minting or automatic authorization on page load. Grant length/entry usability, lifetime/rate budgets, host display and recovery UX need owner/security review before implementation. This proposal does not promote the existing diagnostic manual-capability fixture into a production design.
4. Subsequent requests use the capability header, never ambient cookie authorization; exact stable Origin/Host and no CORS remain required. The UI holds the capability only in memory, validates bounded/versioned status and knows only diagnostic availability. Pairing does not run notebook code. Fresh startup rotates session ID/capability/grant and invalidates every old credential; reload needs re-pairing unless a separately reviewed secure broker is introduced.
5. Disconnect sets unknown/disconnected immediately; never leave a cached Ready state. Retry read-only status with a short deadline and bounded backoff while the page is active. On 401 or changed session ID, discard the capability and require pairing again. Do not resend grants or execution requests automatically. Persisting credentials to simplify retry is excluded.

Security review assumptions/blockers: cross-origin sites, DNS rebinding, stale sessions and unintended auto-execution must fail negative tests. Stable loopback HTTP does not authenticate a replacement process against malicious same-user software; native host ownership checks and the trusted launch ceremony address accidental collisions only. Stronger same-user impersonation resistance would require a separately designed authenticated native broker/transport. Same-origin XSS can access in-memory credentials, so current safe Markdown and strict asset policy remain essential. Production launcher/installer, native credential display and pairing authorization are not yet implemented or approved. Owner must approve stable-origin/storage transition and bootstrap threat model before HOST-01B coding. No new resource ceilings or mathematical execution are proposed here.

## HOST-01B — approved Windows notebook host

The owner approved HOST-01B-DECISION.md §9, including its trusted-machine and listener-replacement limitations. The earlier proposal above is historical. This opt-in mode serves the built notebook and authenticated diagnostics at **http://127.0.0.1:5173**. It provides no mathematical execution endpoint, installer or public-release security assurance.

From the repository root, using the installed tools:

```powershell
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build
node apps/local-agent/scripts/package-notebook.mjs
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --features notebook-host
.\apps\local-agent\target\release\notebook-local-agent.exe --notebook-host
```

Run the last command in an interactive trusted console. First save desired drafts, export a backup, and stop the trusted Vite instance using port 5173. A collision, missing/changed bundle, or non-console launch fails closed; there is no port fallback. Do not visit an unknown listener that prevented startup. The verified bundle lives beside the executable in `notebook-web/`; do not copy old diagnostic executables or the test console helper into a distribution.

Open the exact address printed after successful startup. Choose **Local agent**, then **Connect Local Agent**. Compare the full 32-character lowercase hexadecimal public code and origin with the native console. Enter `approve <code>` there, or `deny <code>` to decline. Only the public code is displayed; private claim/session secrets stay in memory. A public code alone cannot claim a session. The browser displays Connected only after an authenticated diagnostic status response.

- One pending request, at most 60 seconds; three starts per rolling minute, 30 claims per request, ten incorrect claims invalidate it. Denial removes the pending request; a subsequent claim receives `pair_expired` (no retained denial/secret record).
- One active session, ten-minute absolute lifetime. An approved replacement claim invalidates the previous session. No automatic pairing or reconnection. Refresh, navigation, cancellation and disposal clear browser authority; page unload cannot guarantee server revocation.
- **Close/Escape** dismiss the dialog while pairing can continue. **Cancel pairing** clears pending browser authority and polling; the native request expires or can be declined. It does not silently start another request.
- **Disconnect** immediately clears Connected and browser credentials, then requests revocation once. Only HTTP 204 confirms it. Otherwise the UI reports revocation unconfirmed, with the absolute expiry/restart boundary. Native `revoke` invalidates the active session; `stop`, EOF or Ctrl+C shuts down the host.
- Exact Host/Origin; same-origin fetch metadata for pairing/revocation; strict versioned JSON; no CORS, cookies or URL tokens. 1024-byte request, 512-byte response, eight connections, five-second connection/client deadlines, two-second shutdown drain. Client status polling is visible-only every ten seconds; samples become stale at 15 seconds; network failures get at most two read-only retries at one/two seconds. No retries on authentication/protocol failure.

Packaging validates a path/length/SHA-256 manifest, rejects reparse points and unexpected/missing files, and loads immutable bytes before binding. Limits: 255 assets, 2 MiB each, 16 MiB total; 64 KiB manifest. Vite emits fonts as local files (`assetsInlineLimit:0`) to preserve `font-src 'self'`; the sole trusted inline theme script receives an exact CSP hash. Public `fonts/` licenses/readme are explicitly allowlisted. The manifest is an integrity check, **not signed provenance** or protection from same-user replacement.

Same origin and browser profile preserve schema-1 IndexedDB records without migration. Other origins/profiles stay separate: export from the old trusted origin, then explicitly preview and confirm **Import copies** at the new origin. Cancelling leaves both stores unchanged. Preserve the old data and backup; never clear site data to fix connectivity. Local editing and backup do not require agent pairing. Server-stopped reload remains unavailable without a local server; no offline asset cache is added.

Verification (Windows; see LOG-063 for actual counts and limitations):

```powershell
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features notebook-host
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike
pnpm --dir apps/web exec playwright test --config playwright.agent.config.ts
$env:PW_PORT='5174'
pnpm --dir apps/web test:e2e
Remove-Item Env:PW_PORT
node tools/ui-lab/check.mjs
node apps/local-agent/scripts/check-trusted-inputs.mjs
node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs
```

Run the suites sequentially, with 5173/5174 free. The host suite uses the real release binary, packaged assets and a test-only ConPTY console adapter (`scripts/NotebookHostConsole.cs` / `notebook-host-console.ps1`). It compares public codes and sends the same native commands; no test HTTP route or production console bypass exists. It has bounded console capture and a five-minute fixture deadline, and tears down its owned process. It is test infrastructure, not a replacement runtime supervisor. Browser traces, screenshots, video and storage-state exports are disabled for this secret-bearing suite.

For default-mode regression, build with `--no-default-features --release --bins`, run `node apps/local-agent/scripts/browser-smoke.mjs`, then rebuild with `--features notebook-host` before running host E2E again. Default build artifact metadata must list only `notebook-local-agent` with no enabled features. `cargo test --all-features` is **not** part of this verification: mathematical fixture execution remains unauthorized. All-feature Clippy compiles only.

Residual risks: malicious same-user processes, listener replacement after shutdown, compromised same-origin script/browser, unsigned bundle replacement, denial of service and JavaScript memory inspection are outside this prototype's assurance. Real refresh/back navigation is tested; actual BFCache reuse was not observed, so its restoration branch has synthetic unit coverage. Windows Chromium/Edge evidence does not establish other platforms, browser certification, hostile-code isolation or Phase 0 completion. Owner review is required before any merge or release.

## HOST-02B: private synthetic coordinator and framed control prototype

The opt-in `runtime-coordinator-spike` feature compiles a private module with no
production caller, executable, HTTP route, process launch or new dependency.
It implements only the synthetic portion of HOST-02A §8. The narrower single-active
execution requirement in the HOST-02B task supersedes the draft's two-global
admission experiment for this slice. No change to existing supervisor limits.

`Ready -> Starting -> Idle -> Running -> Stopping` models admission, matching
readiness, fixed `sum_squares` dispatch and provisional completion. Results commit
as `Completed`, `Stopped` or `Failed` only after synthetic exit/cleanup evidence.
Exactly one scalar integer `385` or one exception must precede matching completion.
Nonzero exit overrides success. Missing exit status (except failed startup with no
child), surviving-tree evidence or open pipes quarantines admission. Acknowledging
a clean terminal outcome releases ownership; consumed request IDs remain recorded.
Cancellation is idempotent, may supersede provisional success, cannot conceal a
recorded failure and cannot change a committed outcome. Shutdown closes admission.

Ownership is a synthetic owner/request identity, **not authentication or execution
consent**. Execution/kernel IDs combine a random 64-bit instance namespace with a
monotonic counter: unique within an instance, probabilistic across instances, never
authorization secrets. Tests inject deterministic instance IDs. No expiry, lease,
OS deadline, sandbox, kernel persistence or browser integration is implemented.

The private `python-exec/1` subset uses four-byte big-endian lengths and strict
UTF-8 JSON. Envelope fields are exactly `protocol`, `kind`, `request_id`,
`execution_id`, `kernel_id`, `seq`, `payload`. IDs are 32 lowercase hex digits;
digests are 64. Message kinds are `init`, `ready`, `execute`, `result`, `exception`,
`complete`, `cancel`. Only the fixed fixture identity is accepted in execute;
there are no source strings, paths, commands or environment overrides. Unknown,
duplicate, missing, mistyped, reordered, mismatched and trailing records fail.
Integer results use canonical signed-64 decimal strings. Cancel reasons are only
`user` and `shutdown`; other HOST-02A proposal variants remain unimplemented.

Provisional synthetic limits (not production policy):

| Bound | Prototype value |
|---|---|
| JSON body / nesting depth | 4,096 bytes / 8 |
| Incoming control stream including headers | 16,384 bytes, 32 records |
| Per-direction sequence values | 0 through 31 |
| Exception name / message / traceback | 128 / 512 / 1,024 UTF-8 bytes |
| Active execution / remembered owner-request pairs | 1 / 64; no eviction |

One fixed decoder buffer per admission handles fragmented/coalesced input and
returns at most one record per call; the caller must consume the remaining suffix.
No unbounded queue exists. Oversized lengths fail before body allocation; typed
JSON allocations are bounded by frame size. Encoding validates bounded fields,
then checks escaped JSON size (temporary encoding can exceed the frame cap).
Malformed input poisons the decoder and marks protocol failure; partial EOF cannot
commit success. Outgoing messages are individually bounded; this prototype's state
machine emits at most init, execute and cancel, with no general outbound queue.

Tests use a dedicated in-memory control stream, never stdout/stderr. **Physical
channel separation, handle inheritance, real cancellation, pipe closure and
process-tree cleanup are not demonstrated here.** Synthetic cleanup flags are
not a security boundary. A separately approved fixed trusted Rust worker experiment
should reuse the existing Windows supervisor and private launch interface, verify
dedicated inherited pipes, bounded draining, malformed/partial control, cancellation,
root/descendant exit and shutdown with actual Job/pipe evidence. No second manager
or Python execution is authorized by this slice. Consent, isolation, new resource
policy and eventual result persistence still require owner review.

Focused commands (Windows; loopback/junction tests need local OS access):

```powershell
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo check --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --features runtime-coordinator-spike --all-targets
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --features runtime-coordinator-spike,notebook-host --all-targets -- -D warnings
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --features runtime-coordinator-spike,notebook-host --lib -- --test-threads=1
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --features runtime-coordinator-spike,notebook-host --test loopback_boundary -- --test-threads=1
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --lib -- --test-threads=1
node tools/ui-lab/check.mjs
git diff --check
```

See LOG-071 for actual results. Do not use all-feature tests for this task: they
can launch mathematical fixtures. This prototype is not HOST-02A's full acceptance,
Python integration, hostile-code isolation or Phase 0 completion.
