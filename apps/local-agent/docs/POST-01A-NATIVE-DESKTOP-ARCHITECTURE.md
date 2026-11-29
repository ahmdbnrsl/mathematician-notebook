# POST-01A · provisional Windows shell architecture

Keep React/Vite as the document presentation and Rust as the local authority. Propose amending the manager-only presentation boundary to allow a native frame to embed the workspace. The notebook library, editor and login still belong to the web layer. Owner ratification is required.

Host-manager/src/service.rs models readiness, error and stop; process.rs launches a known sibling with limited inherited handles and a job. managed_host.rs checks pipe provenance. manager_protocol.rs distinguishes verified readiness from mere process creation. Today the window opens the fixed external browser URL after readiness. notebook_host/assets.rs verifies packaged assets; native_consent.rs and host-manager/src/consent.rs keep browser pairing native. The execution host separately reviews immutable execution requests. Preserve these production paths; synthetic coordinator and N01 experiments are outside the shell.

| Approach | Tradeoff |
|---|---|
| Direct WebView2 COM in the existing Win32 window | Maximum HWND, DPI, focus and lifecycle control, lowest wrapper cost; maintain COM callbacks, navigation policy and disposal locally. Windows-specific. |
| Wry + Tao (preferred spike) | Existing system WebView2, isolated Rust graph and same React UI. Less custom COM glue. Browser subprocess memory and startup still apply. Other platforms need separate engine, storage and accessibility validation. |
| Tauri | Wry plus broader packaging, command and permission machinery; no need for this additional integration surface yet. |
| Existing external browser | Verified installation, familiar accessibility and original notebook profile. Preserve as explicit fallback when WebView2 is missing or migration is declined. |

Evergreen runtime available locally. A future installer must check availability, offer consent for provisioning or browser fallback; bundling a fixed runtime increases download and patch responsibility. Neither approach requires a network page after setup. Benchmark a packaged frontend and test screen readers and high DPI before ratification. Future Google OAuth should use the system browser with separately reviewed callback/state handling.

## Proposed ownership and transitions

The shell owns the top-level HWND, WebView profile, lifecycle state and service handles. The embedded page owns document editing, save conflicts, routing and IndexedDB transactions. The child host still owns verified asset serving and authenticated sessions. Keep the provisioner as a separately supervised operation using runtime-provisioner/src/lib.rs, ownership.rs, journal.rs and transaction.rs. Separate native approval UI from page content with persistent native chrome; untrusted markup must never impersonate the approval control. Retain exact-source native per-run review.

| From / event | Action and next state |
|---|---|
| Closed / open | Acquire shared AppLock. Start known sibling in Diagnostic mode under existing job. Show native Starting until expected readiness event and child identity are verified. |
| Starting / ready or error | Navigate to canonical workspace only on verified readiness. A timeout, foreign listener or child exit enters native recovery; never navigate to an unidentified listener. |
| Workspace / install, repair or switch modes | Collect operation ID and host epoch. Quiesce new runs. UI saves or prompts; a draft, revision conflict, pending consent or active run blocks shutdown until explicitly resolved. Record notebook ID and route after commit. Aborted quiescence resumes workspace. |
| Quiesced / stop | Invalidate old session; signal managed stop, await child exit and pipe closure. Unconfirmed cleanup enters recovery with mutations disabled. Never terminate a foreign PID. |
| Stopped / provision | Native service surface remains responsive without the localhost server. Follow lifecycle_lock.rs: manager shared AppLock, active host shared AppLock then shared RuntimeLock; mutation shared AppLock then exclusive RuntimeLock. Installer/uninstaller exclusive AppLock then exclusive RuntimeLock. Release in reverse. Busy returns a reason; no force-unlock. |
| Provisioning / cancel or failure | Signal intent idempotently. Wait for journaled transaction outcome and cleanup; an unconfirmed rollback remains in native recovery. No automatic repair or relaunch into execution mode. |
| Completed / restart | Release mutation lock, restart host in Diagnostic, verify new readiness and epoch, reopen saved route with existing profile; missing notebook returns to library. Require fresh pairing and manual execution consent. |
| Any / close or crash | Resolve drafts/active work; stop owned jobs and release locks. On unexpected exit show independently rendered native recovery, retain data and inspect journal before another mutation. |

Do not rely on localhost HTML to display provisioning while the host is down. Keep a minimal native status/cancel surface within the frame. No web request should be interpreted as approval to install software.

## Storage continuity and recovery

Stable origin alone cannot cross browser profiles. Keep the external browser's research-notebooks v3 stores intact. A dedicated product UDF has its own browser partition and IndexedDB. Never point it at Chrome or Edge profile files. The spike's synthetic origin and database are separate from both. Use a stable per-user UDF for the eventual shell; allow only one writer during migration.

Offer external-browser fallback first. For owner-selected local notebooks, save drafts, export portable backup, preview in destination, display record/edge counts, confirm import, then reopen and compare representative Markdown, Plot, Python and Lean data without execution. application/backup.ts validates schema, imports selected copies with new notebook/cell IDs, remaps edges and resets revision/timestamps. It is not identity-preserving migration. Reject unsupported types before transaction; failed imports retain the original backup and browser library. Leave source data and ability to return to the original browser. Never copy live IDB files.

Backup does not establish cloud ownership, credentials, sync cursors, pending edits/outbox, execution outputs or retained session state. Inventory linked records and unsynced work separately; require explicit owner choice of detached copy or continued browser use. Preserve pending sync in source. Future identity-preserving transfer needs a versioned manifest, conflict policy, explicit scoped authorization and independent verification before switching. No automatic upload, link restoration or source deletion.

## Draft interaction contract for Neon (no wire format)

| Intent | Native response / prerequisites | Web responsibility |
|---|---|---|
| Observe status / inventory | Return epoch, state revision, availability and verification status; status is read-only. Reject obsolete session. | Show unavailable/unknown explicitly; never infer execution readiness from inventory. |
| Prepare transition | Bind expected epoch/revision, target mode and operation ID; reject busy or foreign operations. Native confirmation names mutation and download. | Report dirty state, persist selected notebook and revision; acknowledgement only after transaction commit. |
| Observe progress / cancel | Same owner and operation; monotonic progress sequence, idempotent cancellation intent, immutable terminal result, recoverable vs unconfirmed cleanup. | Ignore stale events; display actual terminal outcome. Reattach only to an authenticated current operation. |
| Recover / restore | After lock/readiness checks return new epoch and validated route hint. Repair requires separate native confirmation. | Resolve notebook locally, handle deletion/conflict, re-pair explicitly. |

Future bridge must bind top-level exact trusted origin, frame and current host generation; never export secrets to URLs or trust a renderer claim of user gesture. Deny redirects, popups, downloads and unapproved navigation. External links need native user confirmation and system browser; no bridge there. On host loss detach the renderer immediately. Same-user listener replacement remains a residual risk; origin checks alone do not authenticate a replacement. No generic IPC/filesystem/command API. Use existing HTTP authorization unchanged until a separate reviewed design exists.

## Reproduction and ratification

From apps/local-agent/experiments/post01a run cargo build --locked, cargo test --locked and cargo run --locked. Wry 0.58.2 (MIT or Apache-2.0), Tao 0.38.0 (Apache-2.0), Rust 1.99.1, installed WebView2 158.0.4370.45. Isolated lockfile and target/experimental-profile. The custom protocol returns a compiled HTML fixture; Windows maps it to http://post01a.localhost/. No listener, production service, runtime, native command bridge or external page assets. Closing and reopening should increment a committed synthetic IndexedDB visit. Tab/Enter exercises a button and a denied external link. Keep this diagnostic outside release packaging.

Owner decisions: amendment to the desktop role; engine/runtime distribution and browser fallback; stable UDF path, migration scope for linked records, OAuth return policy, process-loss handling and consent chrome. Proposed sequence: ratify boundaries, validate recovery and profile continuity with synthetic mixed-cell data, prototype read-only host readiness, then separately review quiescence/provisioning and restoration. Real runtime integration, cross-platform work and POST-02 require their own approvals.

## Measured evidence · 2026-11-29

Baseline 31a1aa5e0979f076608ef0f69c636476dac014ee matched fetched main on the required clean feature branch. Actual Windows GUI ran twice. From Start-Process to observed committed IndexedDB title in redirected stdout, sampled every 100 ms: 375 and 440 ms. Host-only PrivateMemorySize64 samples were 3,928,064 and 3,891,200 bytes; neither includes the WebView process tree or measures peak memory. Visit 1 then visit 2 committed across ordinary close/reopen. Resizing to 680×460 produced a 664×421 viewport, Enter activated the focused button, Tab/Enter attempted the external link and both runs reported blocked navigation. Both ordinary window-close requests exited within five seconds. Independent closing inventory found zero prototype processes and zero WebView processes with the experimental UDF command line. No machine-offline, screen reader, DPI matrix, OAuth, production-host or real-data migration test. Wry/Tao first dependency resolution used the network; subsequent locked build/test used offline Cargo.

Cargo fmt check and locked offline build passed; one focused navigation test passed. Trusted inputs 14/14 at entry and close, verifier tests 9/9. Retained QA-01E Setup digest still e829a18467875d7a5048ca724be43f8bdbdd2a90ad1e6d19fa6d25adb85033e1. Free bytes before/after: C 75,753,713,664 / 74,918,842,368; B 504,321,269,760 both; F 181,732,220,928 both. No production graph or release definition changed.
