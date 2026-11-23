# HOST-03B — Trusted native browser consent on Windows

Engineering review, 2026-11-23. Branch `feature/host-03b-trusted-native-consent`, base `85703c332359e68e823279c1b89807c973ef0cf4`. This milestone authorizes diagnostic status and probe access on the trusted local installation.

## Operator flow

1. Start the notebook host in Sigmath Host Manager. Open the notebook at `http://127.0.0.1:5173`. Starting, opening and focusing either window leave consent inactive.
2. Click **Connect Local Agent** in the browser. Compare its complete 32-character public reference with the native **Browser connection approval** panel. Check the origin, diagnostics scope and countdown.
3. Click **Approve** or **Deny** for that request. A successful approval leaves the private browser claim outstanding. The browser displays Connected after it consumes the claim and authenticates a status request. Denial disables the controls and the matching claim receives HTTP 410.
4. The console remains available for `approve <public-code>`, `deny <public-code>`, `revoke` and `stop`. A managed channel failure ends the managed host. Standalone console operation remains available on a fresh host.

## Process identity and handle ownership

The manager calls `CreateProcessW` with the fixed sibling executable and its private console. At creation it assigns the kill-on-close Job and passes an exact handle list of four entries comprising the ready event, stop event, command reader and reply writer. Each unidirectional anonymous pipe has a 4 KiB requested buffer. The manager keeps the opposite, non-inheritable ends and the original process handle. It clears temporary inheritance and drops both copies of the child pipe ends before returning to the message loop. Only handle-table numbers appear in the managed argument list. Ready and stop carry lifecycle signals.

The child requires distinct handles, inherited pipe flags and matching nonzero OS-reported client/server creator PIDs on both pipes. It pins that process object, checks that it is live, predates the child and resolves to the canonical sibling manager image. It clears inheritance on all four handles. The command thread takes ownership of the pipe ends. A private duplicate of each supports synchronous liveness checks under the pairing lock. Dropping the manager Job kills its owned host. The manager observes the retained process object before enabling actions and never adopts a listener by port or PID. [Windows anonymous pipes](https://learn.microsoft.com/en-us/windows/win32/api/namedpipeapi/nf-namedpipeapi-createpipe) · [Windows server process identity](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getnamedpipeserverprocessid).

## Wire and state transitions

Each frame is a two-byte big-endian length of 46, followed by version 1, kind, 64-bit sequence, 16-byte host instance, 16-byte public request ID and 32-bit milliseconds remaining. All numeric fields use big-endian encoding. Hello uses sequence zero and a fresh OS-random, nonzero instance. Each poll or decision has one matching reply. Readers validate length before reading into fixed storage. Direction, sequence, instance, request identity, reserved zero fields and TTL are checked. Unknown, malformed and out-of-order messages terminate the channel. A stale decision receives Rejected and leaves any newer pending request available.

| Event | Host effect |
|---|---|
| Explicit browser start | Generate a public request ID and retain the browser-supplied secret in memory. Apply the existing start, claim and wrong-secret limits. |
| Pending poll or unapproved claim | Report the public countdown to the manager or HTTP 202 to the matching browser. |
| First matching approve or deny | Under the pairing mutex, expire old work, check the exact request and apply the decision once. Console and native actions share this transition. |
| Approved claim | Compare the original browser secret, consume the pending approval and rotate the session under the same lock. One concurrent claimant can succeed. A lost successful response leaves the claim spent. |
| Expiry, cancellation or restart | Pending work expires after 60 seconds. Session expiry is absolute at ten minutes. Closing the browser dialog preserves a pending attempt. Browser Cancel discards its secret locally. The host can still display or approve that request until expiry. Restart creates a new instance with empty state. |
| Broken IPC | Fence new starts, discard pending and session authority and signal managed shutdown. The code checks the input with `PeekNamedPipe` and the output with a zero-byte write on the nonblocking Windows byte pipe. A missing heartbeat or incomplete command times out after five seconds. |

The manager exchanges frames on a dedicated thread. It holds one snapshot and a one-entry decision queue. The window uses nonblocking state access, a 100 ms UI timer, a conservative deadline measured from poll send and a two-second freshness cutoff. It binds a posted click to the displayed request generation, rechecks the owned process and suppresses repeat submission. The host checks identity and expiry again when it takes the lock. Native status uses the public reference and decision only. Claim secrets, session IDs and capabilities stay out of native consent messages.

## Threat boundary

Exact Host, Origin, Fetch Metadata and content checks, exclusive loopback binding, CSP and the browser's private claim still apply. A forged same-origin Fetch Metadata field cannot compensate for an incorrect Origin. The native channel has no HTTP route or public discovery step. An unrelated listener replacing a stopped host cannot inherit its consent channel. A malicious same-user process can still manipulate windows, inspect memory, modify an installation or impersonate a localhost page after shutdown. The prototype trusts the machine, installation and interactive desktop. It does not identify a particular browser executable. Browser refresh, local cancellation or lost delivery can require fresh pairing. Native approval grants no mathematical execution authority.

## Verification on Windows x64

| Check | Observed result |
|---|---|
| Rust | Both crates passed formatting, locked/offline release builds and Clippy with warnings denied. Host library **24/24**, managed argument/peer checks **2/2**, loopback **18/18**, manager **9/9**. The two shared codec tests run in each crate. |
| Pairing and IPC | Truncated, oversized, invalid type/version/fields, sequence replay, wrong epoch/ID, duplicate decisions, wrong secret, concurrent claim, abandoned approval, replacement and expiry passed. A real Windows pipe test independently closed each direction with both a session and approved request outstanding. Subsequent claim and status failed and managed disconnect was signalled. |
| Real Win32 and Chromium | The harness read the actual native control text, compared the exact public reference and clicked the owned window's buttons. Approve led to claim 200, authenticated status 200 and revoke 204. Deny produced 410 and the browser showed “Pairing declined.” Cancellation before approval left an abandoned approval to expire after the real TTL. Cancellation after approval, with claim delivery held, returned to Not paired. |
| Lifecycle | Exclusive-port collision, missing binary/bundle, repeated normal Stop, restart and window-close drain passed. The harness queued an actual approval and killed the pinned child, temporarily occupied the port with a replacement listener and verified Open/Approve/Deny disabled. The restarted host rejected the old claim with 410. Killing the manager with a pending prompt terminated the owned child. Queueing a click and killing the host exercises the race without assuming which wins scheduling. |
| Process observations | Final GUI run sampled **11,509,760 bytes** manager working set and **10,567,680 bytes** host working set. The same manager had **130** handles at both stopped observations across another Start/Stop. These are point samples. |
| Browser compatibility | Reused the validated HOST-03A.1 web bundle after checking the frontend tree against its baseline. All **80** manifest entries matched by length and SHA-256, totaling **2,856,120 bytes**. Manifest SHA-256 `7f297826c24f918c339fbcbb5857d1c9ada185245b53c0f528f39b7197147e3b`. Disposable Chromium verified branding, local fonts/scripts/styles, displayed KaTeX, canonical URLs and full notebook-record equality after reload/navigation. IndexedDB v3 had the expected four stores and indexes. Cloud links, outbox and bootstrap attempts stayed empty. |
| Existing browser security suite | Executed the seven unchanged cases against the packaged release host with one worker and zero retries. Final result **7/7 in 35.2 seconds**. Coverage includes actual console fallback, authenticated status, revocation, lost/delayed delivery, restart, foreign origin, port collision and same-origin data continuity. |

The staging preflight detected a line-ending difference in the archived Playwright config. Only the ignored staging copy was refreshed from the checkout. SHA-256 equality of the test and config was required before running. The browser harness keeps traces, credential logging and screenshots of active requests disabled. QA uses disposable profiles. It omits the optional shell handoff into the owner's default browser. Service tests exercise the owned-ready-child gate for that fixed URL. Desktop assistive technology, long-duration handle growth, and actual Chromium back/forward-cache restoration remain unverified.

### Reproduction

From the repository root, with the verified package installed beside the release binaries:

```powershell
$agent = 'apps/local-agent/Cargo.toml'
$manager = 'apps/local-agent/host-manager/Cargo.toml'
$target = 'apps/local-agent/target'
cargo fmt --manifest-path $agent -- --check
cargo fmt --manifest-path $manager -- --check
cargo clippy --manifest-path $agent --locked --offline --features notebook-host --lib --bin notebook-local-agent --tests -- -D warnings
cargo clippy --manifest-path $manager --locked --offline --target-dir $target --all-targets -- -D warnings
cargo test --manifest-path $agent --locked --offline --features notebook-host --lib --bin notebook-local-agent --test loopback_boundary -- --test-threads=1
cargo test --manifest-path $manager --locked --offline --target-dir $target -- --test-threads=1
cargo build --manifest-path $agent --locked --offline --release --features notebook-host --bin notebook-local-agent
cargo build --manifest-path $manager --locked --offline --release --target-dir $target
powershell.exe -NoProfile -File apps/local-agent/scripts/host-manager-smoke.ps1 -VerifyBrowser
node apps/local-agent/scripts/check-trusted-inputs.mjs
git diff --check
```

The native smoke requires an interactive Windows desktop, port 5173 available and the installed Playwright Chromium. For this run, `NODE_PATH` pointed to the existing lock-matched staging installation. Run `pnpm exec playwright test -c playwright.agent.config.ts` from staged `apps/web` with the same tested release host and package in staged `apps/local-agent/target/release`. The suite also needs port 5174.

## Changed files

Paths below are relative to `apps/local-agent/`.

| Area | Files |
|---|---|
| Host entry and peer verification | `src/main.rs`, `src/managed_host.rs` |
| Consent and HTTP regression | `src/notebook_host/mod.rs`, `src/notebook_host/native_consent.rs`, `src/notebook_host/consent_wire.rs`, `src/notebook_host/http_tests.rs` |
| Windows manager | `host-manager/Cargo.toml`, `host-manager/src/main.rs`, `host-manager/src/process.rs`, `host-manager/src/service.rs`, `host-manager/src/window.rs`, `host-manager/src/consent.rs` |
| Native/browser QA | `scripts/host-manager-smoke.ps1`, `scripts/host-manager-browser.cjs` |
| Engineering handoff | `docs/HOST-03B-TRUSTED-NATIVE-CONSENT.md` |

## Release identity and preservation audit

| Tested release executable | SHA-256 |
|---|---|
| `sigmath-host-manager.exe` | `6dba56cfc7dddf2a18d3ef5dc432fc1485cc91eeb6149af63bd89dca68c1d688` |
| `notebook-local-agent.exe` | `0d3bf007fd26c55848e127b3ca92f7865c1ce7dbd79184cc3aa77f423f7f4e7e` |

The trusted-input checker matched **14/14**. Both retained LOG-076 build records matched their approved SHA-256. The audit matched all 19 worker/probe and 21 observer source entries against both the checkout and the retained export, and matched all three retained executable sizes and hashes. Filename-only checks found only the expected owner-issued grant and receipt in their respective locations. No authorization record was opened or written. No N01 or mathematical runtime ran.

## Append-ready progress entry

**2026-11-23 · HOST-03B · Windows native consent ready for engineering review.** The manager approves or denies an exact, expiring public pairing request on its owned host over inherited private pipes. The browser still needs its claim secret and authenticated status. Both locked/offline Rust releases, formatting and Clippy passed. Rust passed 24 host library, 2 managed launch, 18 loopback and 9 manager cases. The packaged real-host browser suite passed 7/7 with zero retries. Native GUI smoke passed consent, denial, expiry, cancellation, crash/restart, replacement-listener refusal, manager-death cleanup and IndexedDB v3 continuity. All 14 trusted inputs and the retained N01 inventories matched. Scope remains diagnostics on a trusted Windows desktop. Next action is owner engineering review.

Suggested commit `feat(host): authorize browser pairing from the native Windows manager`. Suggested PR title **HOST-03B — Bind native consent to the owned host and browser request**.
