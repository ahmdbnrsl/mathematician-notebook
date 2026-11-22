# Sigmath Host Manager for Windows

**PR-ready for owner review, 2026-11-23.** Branch `feature/host-03a-native-manager`, integration HEAD `6637f82240a61ffeb134222e9793c11c49c3edd6`, including main `d79cbcf12bca5f844eb88042a92f5be782f05fd8` (PR #49 / NEXT-045B). The original native-manager branch started at `40eee9a`. All seven reconciled browser regressions and all 43 focused Rust tests passed. The native GUI smoke also passed on the packaged integrated build.

## Launch and use

From the product repository root, with the locked frontend dependencies already available:

```powershell
$env:CARGO_BUILD_JOBS = '2'
pnpm --dir apps/web build
node apps/local-agent/scripts/package-notebook.mjs
cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --features notebook-host --bin notebook-local-agent
cargo build --manifest-path apps/local-agent/host-manager/Cargo.toml --locked --offline --release --target-dir apps/local-agent/target
.\apps\local-agent\target\release\sigmath-host-manager.exe
```

Keep the two executables and the packaged `notebook-web/` directory together. **Start** opens the trusted host console. Once the manager shows **Running**, **Open Notebook** opens `http://127.0.0.1:5173` in the default browser. Guest editing works immediately. For authenticated diagnostics, compare the browser's public pairing code and origin with the console, then enter `approve <code>` there. **Stop** requests shutdown and waits for the owned process to exit. A port conflict requires resolving the conflict or closing the occupying service separately.

| Stopped | Running |
|---|---|
| ![Native manager before startup](host-03a/stopped.png) | ![Owned host running after recovery from a port conflict](host-03a/running.png) |

The runtime overview shows **Not configured** for Python, Lean and Mathlib. HOST-03A has no runtime inventory or execution integration. The panel retains three fixed diagnostic messages and never captures the console.

## Ownership and trust

```mermaid
flowchart LR
    M[Win32 manager] -->|CreateProcessW with new console| H[Rust Notebook Host]
    M -->|Owns kill-on-close Job and process handle| H
    H -->|Ready event after validation and exclusive bind| M
    M -->|Stop event| H
    M -->|ShellExecuteW with fixed URL| B[Default browser]
    H -->|Verified HTML and immutable assets| B
    C[User at host console] -->|Approve or deny public code| H
    B -->|Same-origin pairing and authenticated status| H
```

The separate Win32 crate uses the existing pinned `windows-sys 0.61.2` and native controls. Its release build neither embeds a browser engine nor requires Node at runtime. Separating its Cargo graph preserves the reviewed N01 build inputs.

- **Start.** Resolve the fixed sibling executable, create two unnamed manual-reset events, then create the process directly with its own visible console. The creation-time attribute list assigns a non-inheritable Job and restricts inheritance to the two event handles. The manager clears their inheritance flags immediately after creation and retains the original process handle. Duplicate Start actions cannot create another child while it owns one.
- **Running.** The child checks interactive stdin/stdout, loads and validates the bundle, and binds the fixed loopback port exclusively before signalling readiness. The manager checks process exit before reading readiness and again before handing the constant URL to Windows. No PID lookup, port discovery, shell command or external URL participates in the production path.
- **Stop.** The event feeds the same bounded server drain as the console Stop command. The manager observes the process exit before reporting Stopped. Startup and graceful-stop deadlines are 12 and 5 seconds. Timeout or an observation failure closes the owned Job and displays Error. The window-close path requests a drain and bounds its wait at eight seconds. Abrupt manager termination closes its last Job handle. Deadlines depend on OS scheduling.
- **Pairing.** The events carry lifecycle signals only. The managed host uses the existing HOST-01B console approval, one-use claim, 60-second pairing lifetime, ten-minute absolute session lifetime, revocation, Host/Origin checks and memory-only credentials. Restart invalidates the previous session. The trusted-machine assumption still applies to executable replacement and to another listener taking the port after shutdown.
- **Navigation.** The owner approved serving the verified in-memory index for canonical GETs to `/library`, `/settings`, `/notebooks/<id>` and `/notebooks/<id>/settings`. IDs are 1–128 ASCII letters, digits, underscores or hyphens. No ID is passed to a filesystem or storage operation. Unknown routes, extra path segments, encoded alternatives and queries still fail. Non-GET navigation requests receive no shell. The existing asset validation and the same index CSP apply. The package adds exactly seven fixed `brand/` image names, with the image CSP restricted to the fixed local brand directory.

## Verification

Windows x64, Cargo 1.99.1, Node 22.14.0, pnpm 12.16.1. A fresh Git archive of the integrated frontend and existing host harness was built in ignored agent staging with dependencies from an identical pnpm lockfile. From staged `apps/web`, `node node_modules/typescript/bin/tsc --noEmit` passed and `node node_modules/vite/bin/vite.js build` completed in 4.42 s. From the staged repo root, `node apps/local-agent/scripts/package-notebook.mjs` reported **80 assets, 2,807,926 bytes**. Independently compared every manifest entry's size and SHA-256 with both fresh dist and installed release bytes, the complete file inventory, the manifest itself and all seven brand assets against the integrated public sources. The prior package was retained in ignored staging.

The integrated CSS is `assets/index-Bk6TW8pB.css` and the JS is `assets/index-C-OPmmev.js`. These local SHA-256 identities identify the tested release:

| Artifact | SHA-256 |
|---|---|
| sigmath-host-manager.exe | `83693ffedb4e53a8563474f5442d9685dbb680fb173917402cca5d18cecec9ee` |
| notebook-local-agent.exe | `e86d5fb86eba0250bf0e923d4a0a8e853d3e4525f12c28588dc065ba679df83f` |
| notebook-web/manifest.json | `cdbdcb48e0e6c1abbff43ef8387cbbe4a9c9d0935508a82ac70427d075c4a4e9` |

From the repo root, the focused regression commands are:

```powershell
$agent = 'apps/local-agent/Cargo.toml'
$manager = 'apps/local-agent/host-manager/Cargo.toml'
cargo fmt --manifest-path $agent -- --check
cargo fmt --manifest-path $manager -- --check
cargo check --manifest-path $agent --locked --offline --features notebook-host --bin notebook-local-agent
cargo check --manifest-path $manager --locked --offline --target-dir apps/local-agent/target
cargo clippy --manifest-path $agent --locked --offline --features notebook-host --lib --bin notebook-local-agent -- -D warnings
cargo clippy --manifest-path $manager --locked --offline --target-dir apps/local-agent/target --all-targets -- -D warnings
cargo test --manifest-path $manager --locked --offline --target-dir apps/local-agent/target -- --test-threads=1
cargo test --manifest-path $agent --locked --offline --features notebook-host --lib --test loopback_boundary -- --test-threads=1
pnpm --dir apps/web exec playwright test -c playwright.agent.config.ts
powershell.exe -NoProfile -File apps/local-agent/scripts/host-manager-smoke.ps1 -OpenNotebook -VerifyBrowser
node apps/local-agent/scripts/check-trusted-inputs.mjs
git diff --check d79cbcf
```

| Check | Observed result |
|---|---|
| Rust | Both crates passed formatting, locked/offline checks, focused Clippy with warnings denied, and release builds. Manager **6 passed**, host library **19 passed**, loopback **18 passed**, zero failed/ignored. An initial PowerShell wrapper split the release argument before Cargo could build. Both explicit release commands above subsequently succeeded. |
| Native lifecycle | Stopped initially with Open disabled. The manager reported a port conflict while the smoke harness retained its own exclusive listener. After release, Start reached Running, Open handed the exact URL to Windows, and Stop and window-close each drained the owned host to exit 0. Forced exit of the positively identified test host produced Error and disabled Open. Restart succeeded, then terminating the manager ended the owned child. Missing executable and missing package produced distinct errors. |
| Packaged Chromium | In a disposable profile, Research Home and the 1,227-pixel-wide brand mark rendered. Loaded JS, stylesheet and font responses returned 200. A saved display equation rendered through KaTeX with matching TeX annotation and block layout after editor refresh. Full IndexedDB v2 records matched across refresh and Home navigation. The notebook settings page displayed Cloud Synchronization. Editor, library and settings routes returned 200. Zero console errors, page errors or external requests. |
| Authorization | Opening Home and the agent dialog sent zero POSTs. Explicit Connect produced a pending 202 claim until console approval. Cancel and reload returned to Unpaired. The separate real-host suite exercised affirmative console approval, authenticated diagnostics, revocation, expiry across restarts and credential non-persistence. |
| Resources and screenshots | Running sample: manager **30,236,672 bytes**, owned host **10,526,720 bytes** working set. Compiler peak RAM was unmeasured. Cargo used two jobs and sometimes copied incremental files when hard-linking was unavailable. Both actual GUI captures above were visually inspected. |

### Browser regression closure

Exclusive test binds on 5173 and 5174 succeeded and were released before Playwright started. Ran the exact pnpm command above from staging against the existing Windows console harness. The spec and config matched the integrated Git blobs. One Chromium worker, zero retries, original assertions and timeouts. **7 passed (36.6s).**

| Real-host case | Time |
|---|---:|
| Native consent, Close versus Cancel, authenticated status, revoke and credential non-persistence | 4.3 s |
| Restart invalidation, unavailable status and unsaved draft preservation | 6.7 s |
| Foreign-origin rejection and exclusive-port collision | 0.8 s |
| Same-origin Vite-to-Rust continuity and explicit other-origin backup copies | 11.5 s |
| Refresh/back invalidation without automatic reconnect | 5.8 s |
| Delayed revoke response without retry | 3.1 s |
| Lost revoke response without retry | 3.1 s |

At the previous checkpoint, 4/7 passed and three cases timed out on obsolete editor navigation. PR #49 reconciled those tests. No frontend files were edited during this closure. The manager-owned QA helper now reads the existing IndexedDB version and asserts v2. The Windows smoke harness also pins and rechecks the owned child's identity before its crash test. No production Rust change was required.

The Vite-only migration fixture warned about KaTeX font paths resolving outside its staged dev-server allowlist through dependency junctions. The fixture passed, and the independent packaged Rust run fetched fonts and rendered display math without console errors. Chromium reported BFCache restoration **false**; reload and back-navigation invalidation were observed. The default-browser URL handoff and disposable Chromium DOM checks were separate observations.

## Safety and review

The read-only audit matched both LOG-076 records, all three retained N01 binaries, and all 19 worker/probe and 21 observer source entries in both the checkout and retained export. The actual owner ledger and approval directory contained only their respective owner-issued files. The audit listed filenames without opening private authorization records. The trusted-input checker verified all 14 files. Zero N01 or mathematical-runtime launches, rebuilds of retained candidates, or authorization writes occurred.

**Changed-file inventory** (paths relative to `apps/local-agent/`):

- `host-manager/Cargo.toml`, `host-manager/Cargo.lock`, `host-manager/src/{main,window,process,service,service_tests}.rs`
- `src/{main,managed_host,manager_protocol}.rs`, `src/notebook_host/{mod,assets,http_tests}.rs`
- `scripts/{package-notebook.mjs,host-manager-smoke.ps1,host-manager-browser.cjs}`
- `docs/HOST-03A-WIP-CHECKPOINT.md` (historical checkpoint), this handoff, and `docs/host-03a/{stopped,running}.png`

**Engineering recommendation.** Submit HOST-03A for owner review. The prototype assumes a trusted Windows machine, ships unsigned, and still requires explicit console pairing. HOST-03B needs a separately approved design for binding a trusted native action to one browser and host session, with expiry, replay, cancellation and restart evidence. The lifecycle events convey no browser authorization.

The final integration pass changed only this handoff, the Running screenshot and the two manager smoke scripts. The new Stopped capture matched the retained screenshot byte-for-byte. The inventory above covers the entire feature relative to the integrated main branch.

Suggested commit: `feat(host): add Windows Sigmath Host Manager`. Proposed PR: **HOST-03A — Manage the packaged notebook host from Windows**.
