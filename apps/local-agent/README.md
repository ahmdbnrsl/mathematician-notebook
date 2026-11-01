# SPIKE-08A — Rust loopback authorization experiment

This package implements only the first, owner-approved slice of IPD SPIKE-08.
It supplies partial boundary evidence to SPIKE-01; it does not complete either
spike, runtime security, or Phase 0. It has no notebook, filesystem, command,
Python, Lean, database, cloud, or launcher operations. Existing `.env` files are
not loaded. Windows x64 MSVC is the tested platform, not a distribution decision.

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
bootstrap/CSRF design, process sandboxing, subprocess cancellation, filesystem
containment, installers, Python/Lean/Mathlib and offline notebook workflows.
Next: separately scope Rust subprocess lifecycle feasibility before adding any
real execution route; retain all authorization checks when integrating SPIKE-01.
