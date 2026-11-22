# Sigmath Host Manager for Windows

Engineering handoff, 2026-11-22. Branch `feature/host-03a-native-manager`, base `40eee9a`, retained WIP `fced22f`. Start, Open Notebook, Stop, restart and manager-exit cleanup passed on a real Windows desktop. Three existing browser scenarios still need frontend test-owner review.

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

Windows x64, Cargo 1.99.1, Node 22.14.0. The initial pnpm invocation attempted a network dependency check. The verified build used a staged archive of the branch's frontend, existing dependencies with a matching lockfile, TypeScript and Vite 7.2.2. The packager produced **80 assets, 2,757,253 bytes**. No dependency installation was needed. Final locally tested SHA-256 identities:

| Artifact | SHA-256 |
|---|---|
| sigmath-host-manager.exe | `83693ffedb4e53a8563474f5442d9685dbb680fb173917402cca5d18cecec9ee` |
| notebook-local-agent.exe | `e86d5fb86eba0250bf0e923d4a0a8e853d3e4525f12c28588dc065ba679df83f` |
| notebook-web/manifest.json | `e786ae5a5b2e5e7477bb3119775313779c46e9152632b840e0f91edbc4b945e9` |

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
powershell.exe -NoProfile -File apps/local-agent/scripts/host-manager-smoke.ps1 -OpenNotebook -VerifyBrowser
node apps/local-agent/scripts/check-trusted-inputs.mjs
git diff --check 40eee9a
```

| Check | Observed result |
|---|---|
| Rust | Formatting, checks, focused Clippy and both release builds passed. **6/6** manager tests, **19/19** final host library tests, **18/18** loopback tests. The sandbox initially prevented test-junction creation. The real Windows junction regression subsequently passed. |
| Windows GUI and process ownership | Stopped initially, Open disabled. The smoke harness's exclusive listener survived the conflict. Start succeeded after releasing it. Verified one exact owned child, Running, fixed URL handoff, index, brand MIME, Stop with child exit 0, restart, window-close drain with exit 0, and owned child exit after forced manager termination. Missing executable and missing package each produced the expected error. |
| Managed Chromium | Fresh profile rendered Research Home and the 1,227-pixel-wide brand asset. No automatic POST or external request. Explicit pairing received HTTP 202 pending console approval. Cancel and reload returned to Unpaired. One new local notebook survived editor refresh and reopening Home with complete IndexedDB record equality. The editor, its settings, library and global settings returned HTTP 200. |
| Canonical route correction | Before the approved change, actual editor refresh returned HTTP 404. Positive HTTP tests now compare response body and CSP with the verified index. Negative tests exercise methods, ID bounds, noncanonical spellings, extra segments, queries and unrelated paths. |
| Memory | One final Running sample measured **30,343,168 bytes** of manager working set and **10,612,736 bytes** for its host. These are point observations. Compiler peak RAM was unmeasured. Cargo used two jobs and occasionally copied incremental files when hard-linking was unavailable. |

**Existing frontend browser suite:** 4 passed, 3 failed in an isolated checkout of the branch frontend. Used the unchanged `apps/web/e2e/agent.spec.ts`, real ordinary host, disposable Chromium, one worker, zero retries and a 35-second case deadline. Ran the six non-Vite cases and the Vite continuity case separately with `node node_modules/@playwright/test/cli.js test --config playwright.agent.config.ts --timeout 35000` and complementary `--grep-invert` / `--grep 'same-origin Vite-to-Rust'` filters. Foreign-origin/collision, refresh/back with genuine console approval, delayed revoke and lost revoke passed.

| Failed case | Last observed wait in the notebook editor |
|---|---|
| Consent and credential persistence | The second **New notebook** action |
| Restart and unsaved draft | The global **Local agent** trigger |
| Vite continuity and backup copies | The global **Backup and import** trigger, before the host handoff |

These controls are on other surfaces in the current frontend. The unmet assertions remain open. A supplemental test in ignored staging used current navigation and the existing ConPTY helper. It saved a Markdown notebook on Vite, reopened the same editor URL on the final Rust host, confirmed complete record equality and KaTeX rendering, paired through the console, restarted the host, and observed session expiry without automatic pairing. **1/1 passed.** The supplemental test does not cover all backup-copy or unsaved-draft assertions in the failed cases. The default-browser handoff and the disposable Chromium DOM checks were separate observations.

## Safety and review

The read-only audit matched both LOG-076 records, all three retained N01 binaries, and all 19 worker/probe and 21 observer source entries in both the checkout and retained export. The actual owner ledger and approval directory contained only their respective owner-issued files. The audit listed filenames without opening private authorization records. The trusted-input checker verified all 14 files. Zero N01 or mathematical-runtime launches, rebuilds of retained candidates, or authorization writes occurred.

**Changed-file inventory** (paths relative to `apps/local-agent/`):

- `host-manager/Cargo.toml`, `host-manager/Cargo.lock`, `host-manager/src/{main,window,process,service,service_tests}.rs`
- `src/{main,managed_host,manager_protocol}.rs`, `src/notebook_host/{mod,assets,http_tests}.rs`
- `scripts/{package-notebook.mjs,host-manager-smoke.ps1,host-manager-browser.cjs}`
- `docs/HOST-03A-WIP-CHECKPOINT.md` (historical checkpoint), this handoff, and `docs/host-03a/{stopped,running}.png`

**Engineering recommendation.** Review the native milestone and the narrowly scoped routing exception. Resolve the three frontend harness failures with its owner before a green integration sign-off. HOST-03B needs a separate decision on how a trusted native action binds one browser to one host session, plus expiry, replay, cancellation and restart evidence. The existing lifecycle events are unsuitable as credentials.

Suggested commit: `feat(host): add Windows Sigmath Host Manager`. Proposed PR: **HOST-03A — Manage the packaged notebook host from Windows**.
