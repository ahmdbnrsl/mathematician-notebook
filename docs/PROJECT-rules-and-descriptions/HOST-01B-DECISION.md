# HOST-01B architecture decision memo — Windows prototype

Date: 2026-11-15. Status: **§9 approved explicitly by the owner, including trusted-machine and listener-replacement residual risk. Implemented and locally verified for owner review; see LOG-063.**
Baseline: origin/main `83692d8`, containing HOST-01A (PR #11), BACKUP-UI-01 (PR #10), RUNTIME-REPRO-01 (PR #9) and UI-006 (PR #7). References: DEC-019, NEXT-020, TRD runtime boundary, IPD November 30 plan, LOG-062.

## 1. One recommendation

Use an opt-in **Rust-hosted built notebook at `http://127.0.0.1:5173`**, with the existing agent's protected diagnostic operation on that same origin. Start it manually from a trusted local console for this prototype. Authorize each browser session by comparing a public pairing request code in the browser and console, then typing `approve <code>` into that running agent. No secret is displayed or manually copied. Keep the existing random-port diagnostic mode unchanged. No desktop launcher is required for this slice.

This refines and supersedes the tentative HOST-01A README proposal to display/enter a secret grant. Console approval of a public challenge avoids putting the grant or session capability into terminal scrollback or clipboard. It is a proposed prototype ceremony, not production authentication or a signed installer.

| Approach | Security and browser boundary | Discovery/lifecycle | Data continuity | Effort and test/distribution implications |
|---|---|---|---|---|
| **Stable same-origin Rust host — recommended** | Exact single Host/Origin, no CORS; native approval still required. Exclusive bind is needed; fixed port alone proves no identity. | Trusted console starts one listener, shows URL only after successful bind; collision fails with no fallback. | Existing same-profile HTTP/127.0.0.1/5173 IndexedDB remains accessible. Other origins need explicit copy migration. | Moderate: static bundle serving, pairing/session state and small client. Real packaged-asset/agent E2E; manual trusted launch now, installer later. |
| Dynamic agent + separate stable web origin | Requires a new exact-origin cross-origin policy, authenticated discovery and pairing; preflight and browser local-network policies become extra dependencies. No wildcard solution. | Must convey random port securely on every restart; cached URLs become stale; two local services. | Web IndexedDB can stay stable, but depends on the web host lifecycle. | Higher for this deadline: discovery broker/extra transport and two-service deployment. Existing diagnostic pipe is not a web discovery API. Reject for this slice. |
| Vite development host + proxy to dynamic agent | Proxy would hold/forward authority and needs authenticated upstream discovery; weak proxying could bypass the agent Origin boundary. | Two processes and dev tooling; HMR/proxy behavior complicates review. | Keeps dev origin but cannot establish installed hosting. | Keep Vite for UI development only. No proxy, CORS exception or working runtime client in Vite is proposed. Reject as demonstration architecture. |

Installed production should eventually retain same-origin hosting but needs trusted package delivery, service ownership and bootstrap UX review. This memo does not select a launcher framework or promise a production installer.

## 2. Evidence and host trust

Current facts: main.tsx composes the notebook controller and backup dialog; storage.ts uses IndexedDB `research-notebooks`, version 1, store `notebooks`. The controller keeps drafts in React memory and warns on unsaved navigation. The agent exposes immutable diagnostic assets plus authenticated POST /probe; body status returns five bounded fields. There is no built-notebook asset server, browser client, pairing endpoint or session-revocation operation. Current agent secrets are per-bound-session immutable values; changes below must be opt-in and regression-tested.

Proposed launch: build/copy the trusted Vite production output beside the release executable as `notebook-web/`, then run `notebook-local-agent.exe --notebook-host` from its known trusted local build directory. This opt-in mode is compiled with a new `notebook-host` feature, requires an interactive console, and refuses `--port` and `--diagnostic-pipe`. It binds exactly 127.0.0.1:5173; no auto-opening on failure, fallback, listener takeover or process killing. User checks both the native startup success and exact browser address. It is acceptable to type the nonsecret URL manually; no new launcher is built.

Before binding on Windows, set and read back SO_EXCLUSIVEADDRUSE on the socket; fail closed if unavailable. Test second listeners with ordinary bind and SO_REUSEADDR. Retain the existing listener/timeouts and isolate Windows socket setup in its own module. Microsoft documents exclusive binding and the risks of port reuse; this is a containment measure while the process is alive, **not server authentication after it exits**. [Microsoft socket guidance](https://learn.microsoft.com/en-us/windows/win32/winsock/using-so-reuseaddr-and-so-exclusiveaddruse).

A malicious process occupying 5173 first prevents startup. Do not visit its page. A process replacing the server after shutdown can serve malicious same-origin JavaScript and potentially access that origin's IndexedDB: pairing cannot solve this. Strong same-user process isolation/impersonation resistance is explicitly outside this prototype. Owner acceptance of trusted local machine/browser assumptions is a blocking approval; if it is unacceptable, use the separate HOST-01A demonstration and design an authenticated native broker later. Never label this residual risk solved by Host checks, a session ID or exclusive bind.

## 3. Pairing and session protocol (proposed exact behavior)

Only notebook-host mode installs these routes. Default diagnostics, pipe handoff, probe and shutdown semantics stay intact. No pairing starts on notebook load, file import or render. All secret-bearing requests/responses use no-store, no redirects, no-referrer and sanitized fixed errors. No request bodies/headers are logged, traced or persisted. Disable credential capture in browser test traces. Browser fetch uses credentials:omit and redirect:error.

Every pairing/revocation POST must first pass the existing canonical target/Host rules, exact Origin `http://127.0.0.1:5173`, single `Content-Type: application/json`, no Content-Encoding, and `Sec-Fetch-Site: same-origin`. Missing/duplicate/null/noncanonical values fail. Fetch metadata is defense in depth, not proof against native clients that can forge headers. [Fetch metadata reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Fetch-Site).

1. **User intent:** Browser Connect click generates a 32-byte cryptographic random claim secret (64 lowercase hex) in a private client closure. POST `/host/pair/start` with exact JSON `{version:1,claim_secret:<hex>}`. Server creates a 16-byte random public request code (32 lowercase hex), records secret/code/monotonic deadline, and returns `{version:1,request_id:<code>,expires_in_ms:60000}`. The public code appears in browser and trusted console; secrets do not. A code alone is not authority.
2. **Native consent:** User verifies the exact address and full matching code, then enters `approve <code>` at the already-running agent's console. No shell command execution: a bounded line parser recognizes approve/deny/revoke/stop only. Wrong/stale codes fail. EOF or stop shuts down the host. No broad 'approve next request' behavior. `deny <code>` clears that pending request. No unsolicited console prompts from other origins.
3. **Claim:** While pending and visible, browser polls POST `/host/pair/claim` every two seconds (at most 30 attempts), exact JSON `{version:1,request_id:<code>,claim_secret:<hex>}`. Pending returns 202 `{version:1,state:"pending"}`. After native approval, the first valid claim atomically consumes the record and rotates the single active capability and public status session ID under one lock. Return 200 `{version:1,session_id:<64hex>,capability:<64hex>,expires_in_ms:600000}`. Never put secrets in public component props or notebook state. Validate all response fields before installing credentials. Failed/expired claims receive fixed errors; a second claim cannot retrieve the result. Lost successful response requires a new explicitly approved pair, never replay delivery.
4. **Bounds:** One pending request per process; three start attempts per rolling 60 seconds, max 30 claim calls per request, ten incorrect-secret claims invalidate that request. A pending request cannot be replaced by another start (409 pair_busy); TTL is 60 seconds including approval. Request records disappear on expiry/deny/claim/shutdown; no queues. Request body <=1024 bytes, response <=512 bytes; existing eight-connection/five-second/two-second drain limits unchanged. Monotonic deadlines; no raw errors. Rate limiting mitigates nuisance, not malicious local denial of service.
5. **Session:** One active browser session, ten-minute absolute lifetime; no refresh token. A new approved claim invalidates the old one. Authentication compares the secret fully and checks expiry inside the same synchronized state; status snapshots observe a consistent generation. Protected POST /probe remains text/plain with body status and existing capability header. Only status/probe and authenticated revocation are possible. A valid status response is diagnostic availability, never Python/Lean readiness.
6. **Disconnect:** Explicit Disconnect sends POST `/host/session/revoke` with capability header and exact `{version:1}`, receives 204 on atomic invalidation, then clears local references. Always clear local references on failure too; report 'Disconnected locally; server revocation unconfirmed' if no acknowledgment. Failed revocation cannot be claimed successful; server expiration or native `revoke`/shutdown ends it. A request authenticated before revocation may finish; no subsequent request may use it. Browser refresh loses credentials and returns to unpaired; there is no reliable unload revocation. Native restart erases pending/session state and creates new entropy; all old claims and capabilities fail.
7. **Errors:** Fixed enum codes only: invalid_request, forbidden_origin, unauthorized, pair_busy, rate_limited, pair_expired, pair_denied, pairing_required, agent_stopping, internal_error. Valid input cannot reveal filesystem/host/runtime details. Error bodies are exact JSON {version:1,code:<enum>} with no extra fields; statuses are 400 invalid_request, 403 forbidden_origin, 401 unauthorized/pairing_required, 409 pair_busy, 429 rate_limited, 410 pair_expired/pair_denied, 503 agent_stopping and 500 internal_error. Unknown response/error codes are protocol mismatch. Browser Cancel clears secrets and polling; server pending state expires within 60 seconds (or native deny), with no status credential issued. Do not silently start a replacement attempt.

JSON requests use strict Serde structs, deny unknown/duplicate fields, exact version=1 and lowercase hex/length validation. The client also rejects unknown/duplicate JSON keys (bounded duplicate-aware JSON decoding), missing fields, wrong types, invalid enum/range values and trailing non-whitespace. A normal JSON.parse followed only by shape validation is insufficient for duplicate-member rejection. Implement a small audited bounded decoder for these shallow fixed objects/string arrays, not a generic notebook parser. Decoder depth <=4 and record bytes <=512; malformed UTF-8 fails. Browser reads the response stream with an actual byte counter and aborts on overflow; Content-Length alone is not trusted.

## 4. Static assets and threat model

At packaging, use a trusted script to generate an exact path/length/SHA-256 manifest for index.html and Vite-produced assets. At startup, load only that executable-relative bundle, reject links/reparse points, missing/unexpected files, unsupported MIME/extensions and hash/size mismatches; cap each asset at 2 MiB and aggregate at 16 MiB. Load verified bytes once, never perform request-path filesystem traversal. This manifest detects mismatched builds; it is not signed provenance or protection against same-user replacement of both files and manifest. Fail startup rather than serve partial/mixed assets. No source maps, dev proxy, arbitrary directory root, SPA unknown-route fallback or runtime configuration secret injection.

Exact allowlisted GET assets only; immutable in-memory bytes, fixed MIME, nosniff, no-store for HTML. Separate notebook asset CSP from existing diagnostic CSP: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'. Inline styles are needed by current KaTeX/React presentation. Current apps/web/index.html also contains one inline theme bootstrap: packaging must record the SHA-256 CSP hash of that exact trusted script and add only that hash to script-src. Reject unexpected inline scripts at packaging/startup; no unsafe-inline script or eval permission. This preserves early theme initialization without changing protected presentation or pretending the existing HTML has no inline script. Test actual compiled assets/KaTeX. Do not weaken the existing diagnostic fixture's CSP. External Markdown links are still explicit user navigation, not automatic execution.

| Threat | Required mitigation / remaining boundary |
|---|---|
| Malicious website, localhost CSRF, cross-port localhost page | Exact Host/Origin, fetch metadata on pairing, JSON-only shape, no CORS, native approval, no automatic pairing/status. Forged native headers alone still cannot grant consent. |
| DNS rebinding/proxy/aliases | Literal 127.0.0.1 host:5173; no localhost aliases, forwarded headers, absolute targets or query credentials. |
| Replay/concurrent claim/stale restart | Atomic single consumption, finite pending lifetime, single active session, rotation/revocation under lock. Loser gets no capability. |
| Local process collision/impersonation | Exclusive bind/fail closed plus trusted startup and public-code comparison. Same-user compromise, traffic interception and replacement after exit remain outside assurance; cannot be solved by browser origin checks. |
| Capability leakage | Closure/process memory only; never URL/argv/console/clipboard/log/cookie/localStorage/sessionStorage/IndexedDB. Sanitized errors and no secret test artifacts. JS memory cannot promise secure zeroization against debugger/memory inspection. |
| Same-origin XSS/untrusted assets | Existing SafeMarkdown/KaTeX, fixed verified assets and CSP. XSS can use page authority; no claim pairing protects a compromised same-origin app. |
| DoS and shutdown | Fixed state/attempt/byte/time limits, no subprocess creation, existing shutdown drain. Already in-flight diagnostic results can outlive sampled state. |

## 5. IndexedDB preservation

Default recommendation deliberately keeps http://127.0.0.1:5173. Same browser profile and exact scheme/host/port retain access to the existing `research-notebooks` store; no schema/open/delete/reset changes. Merely changing the serving executable does not create a new browser origin. Conversely 5174, localhost, HTTPS and another profile are distinct storage contexts; no automatic transfer. [Origin and storage boundaries](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy).

Before stopping Vite, explicitly Save drafts if desired, export saved notebooks with BACKUP-UI-01, and verify the downloaded file. Stop Vite; launch the agent only after confirming 5173 is free. Do not clear site data. For records from another origin, return to its trusted old server/profile, export there, then select/preview/confirm Import copies at 5173. Copies get new IDs; existing records are never overwritten. Reopen copies and compare saved content before considering cleanup. Do not import a backup unnecessarily at the same origin, since that intentionally creates duplicate copies. Keep the old origin's data and backup. Declining migration leaves old data untouched; an empty library must explain possible origin/profile mismatch. Unsaved drafts require explicit save or separate preservation before reload/shutdown; export never silently saves them.

## 6. Minimal browser application contract

Proposed types (design only):

```ts
type AgentStatus = Readonly<{
  protocol_version: 1; agent_version: string; session_id: string;
  lifecycle: 'running'; capabilities: readonly ['probe', 'status'];
}>;
type ConnectionState =
  | {kind:'unpaired'}
  | {kind:'pairing'; requestId:string; deadline:number}
  | {kind:'checking'}
  | {kind:'connected'; status:AgentStatus; checkedAt:number}
  | {kind:'disconnected'; reason:'network'|'expired'|'revoked'|'stopping'|'cancelled'; revocationConfirmed?:boolean}
  | {kind:'incompatible'; reason:'version'|'schema'}
  | {kind:'error'; code:'busy'|'denied'|'rate_limited'|'unavailable'};
// Secrets never appear in this public state.
interface AgentClient {
  pair(): Promise<void>;
  cancelPairing(): void;
  checkStatus(): Promise<void>;
  disconnect(): Promise<void>;
  dispose(): void;
}
```

Private client validates expected origin before any request, never scans ports, and lives outside notebook persistence. Existing status: exact five keys, protocol_version=1, agent_version <=32 ASCII version characters, session_id exactly 64 lowercase hex, exact capabilities/order and running enum; no unknown fields. Unsupported version is incompatible, not available. Each network operation has a five-second abort deadline. Connected requires a current authenticated status with the established session ID; paired alone is not connected. Status polling at ten-second intervals only after explicit pairing and while visible; stale after 15 seconds becomes checking/unknown. First fetch failure clears the connected indication; at most two read-only retries at one and two seconds, then stop until explicit retry. No retry on 401, 403, malformed/version mismatch or session ID change: clear credentials and require pairing. No credential replay across navigation/reload; pagehide clears local state, and pageshow from back/forward cache returns unpaired. Client expiry uses server lifetime minus elapsed claim time conservatively. New pairing or disconnection cancels outstanding fetches and increments a local generation so late responses cannot restore stale state.

Expose functional Connect/Cancel/Check status/Disconnect and honest messages in a separate application-owned control beside BackupControls via main.tsx. No changes to NotebookWorkspace, mapped CSS or shared view props. Vite dev origin alone must never imply a connected host: no automatic request; unsupported route on explicit connect produces unavailable. No Python/Lean API or generic command method. No background execution or account logout implementation: Disconnect is local-agent logout and leaves guest notebook data intact.

## 7. Exact planned implementation files

| Files | Planned change |
|---|---|
| apps/local-agent/Cargo.toml | Opt-in notebook-host feature; reuse pinned Serde; narrowly enable Windows socket API feature. No mathematical features by default. |
| apps/local-agent/src/lib.rs | Shared authorization hooks, mode-specific routes, consistent status snapshot; retain diagnostic path behavior. |
| apps/local-agent/src/main.rs | Strict --notebook-host startup and bounded console approve/deny/revoke/stop parser; no secret output. |
| apps/local-agent/src/notebook_host/mod.rs | New pairing/session state machine, strict request/response structs, finite limits. |
| apps/local-agent/src/notebook_host/assets.rs | New verified allowlist/static-byte loader and notebook-only response headers. |
| apps/local-agent/src/notebook_host/windows.rs | New exclusive socket setup/readback before binding; isolated Win32 calls/ownership. |
| apps/local-agent/scripts/package-notebook.mjs | New trusted bundle manifest/copy tool, including the sole approved inline theme script CSP hash, to fixed target/release/notebook-web; containment-checked staging/promotion, no global installation. |
| apps/local-agent/tests/notebook_host.rs; tests/loopback_boundary.rs | New pairing/static/lifecycle tests and shared security regressions. |
| apps/web/src/application/agentClient.ts; agentClient.test.ts | New private client, typed state, strict bounded decoder and cancellation/retry tests. |
| apps/web/src/application/AgentConnectionControls.tsx; apps/web/src/main.tsx | Application controls/composition only; no view contract or UI Lab migration. |
| apps/web/e2e/agent.spec.ts; apps/web/playwright.agent.config.ts | Real built-assets/Rust-host suite, separate from existing Vite suite; no secret traces. |
| apps/local-agent/README.md; apps/web/README.md; docs/PROJECT-rules-and-descriptions/TRD.md; IPD.md; docs/LOGS/PROGRESS.md | Contract, startup/data recovery and exact evidence. |

No storage.ts, backup.ts, proof fixtures, supervisor, approval or trusted-byte changes. Cargo.lock only if adding a genuinely necessary dependency requires separately justified review; prefer existing pinned crates. No new general-purpose service framework. Asset/state limits above are proposed new host limits; existing execution budgets stay unchanged.

## 8. Acceptance/test matrix

All rows below are **planned**, not results. Existing HOST-01A/default/subprocess and backup tests remain baseline historical evidence.

| Scenario | Required observation | Feasible infrastructure |
|---|---|---|
| Authorized pairing | Matching code + console approval + correct claim yields one token; authenticated status enables diagnostic-connected only | Native Rust + real Edge/Chromium built-host test |
| Missing/forged code or secret; unknown/duplicate/versioned fields | Fixed rejection, zero grant/status invocation, bounded outputs | Rust unit/socket; TS decoder corpus |
| Malicious site, null/missing/duplicate Origin, Host tricks, preflight | No pending creation/grant, no CORS, unchanged handler counts | Loopback + actual foreign-origin browser |
| Two simultaneous claims/start attempts | One pending slot; exactly one successful claim; no queue/secret recovery/replay | Barrier-controlled state and socket tests |
| Expiry/revoke/new pairing/restart | Old token/claim fails; late client result cannot reconnect | Injectable monotonic clock unit tests plus real restart |
| Collision and socket exclusivity | Host exits before serving/printing ready; no fallback or UI opening; reuse-address second bind rejected | Real Windows socket tests |
| Unavailable/clean shutdown/retry | Visible disconnected/unknown; bounded retries; completion only after tasks close; drafts retained | Native host + browser |
| Refresh/back-forward cache/hidden tab | Credentials not restored; explicit pairing required; no active hidden polling | Browser navigation and synthetic clock tests; document BFCache support outcome |
| Existing origin/profile | Preseed actual schema-1 records at 5173, replace dev host with Rust host, reopen identical IDs/content | Controlled sequential local servers; backup before test, isolated profile |
| Other origin migration | 5174 empty/different store remains; explicit export/preview/cancel/confirm copies to 5173; no overwrite | Existing backup workflow extended in isolated browser profile |
| Static bundle boundary | Unknown paths, traversal, symlinks/reparse points, changed assets rejected; CSP/KaTeX/fonts work | Packaging unit + Windows filesystem + built browser |
| Resource/secret discipline | Body/response/concurrency/TTL limits; no secret in URL/log/storage/trace; sockets recover | Unit/socket/browser; disable traces for credentials |
| No math launch | Build/test feature graph excludes Python/Lean; only agent/fixed Rust lifecycle workers spawn | Cargo metadata/process inventory/test command review |
| Signed delivery, trusted GUI launch, hostile same-user protection | Not established by this slice | Requires later installer/native broker/security work |

Proposed commands after implementation: pnpm --dir apps/web typecheck; pnpm --dir apps/web test; pnpm --dir apps/web build; node apps/local-agent/scripts/package-notebook.mjs; cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check; cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings; cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features notebook-host; cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike; cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --features notebook-host; pnpm --dir apps/web exec playwright test --config playwright.agent.config.ts; PW_PORT=5174 pnpm --dir apps/web test:e2e; rebuild default release and run existing browser-smoke.ps1; node tools/ui-lab/check.mjs; node apps/local-agent/scripts/check-trusted-inputs.mjs; git diff --check. Run suites sequentially so Vite and Rust never compete for 5173. No all-feature runtime test command or approval-consuming experiment.

## 9. Delivery estimate and approval

Estimate from the actual single-file HTTP service, existing Serde, Vite bundle and Playwright coverage: **5–7 focused engineering days**, not measured throughput: one day exclusive socket/static bundle, two days pairing/revocation with negative tests, one day typed client/controls, one to two days real-host migration/browser regressions, one day integration buffer. No launcher means an achievable manual-console demonstration, not installed-product readiness. Unknowns: Windows exclusive binding API behavior in the current stack, built CSP/KaTeX behavior and real browser retry/navigation edge cases. Stop on failed trust assumptions; do not loosen security to recover time.

Must-have if approved: real built notebook, explicit native pairing, bounded authenticated diagnostic status, data continuity and safe disconnect. Aim to have the secure slice verified by Nov 23; reserve Nov 24–27 for fixes and Nov 28–29 freeze. If blocked, demonstrate existing HOST-01A CLI/Edge separately and show no Connected status in the notebook. Defer arbitrary Python/Lean, cloud/sync, multi-OS distribution, launcher/installer, hostile-code isolation and unverified security claims.

Owner approval requested as one package: (1) stable 127.0.0.1:5173 and explicit other-origin copy migration; (2) interactive console approval, single session, 60-second pending/10-minute session and the bounded routes above; (3) trusted-machine/local-process residual risk, including same-origin data theft after malicious replacement; (4) app-owned functional controls and build bundle rather than a launcher. If any element is rejected, revise this memo before implementation. No approval is inferred from the architecture-review request.

## 10. Single bounded implementation task prompt

> Implement HOST-01B exactly as this memo after owner approval of §9. Fetch/verify the merged baseline and use a dedicated engineering branch. Add opt-in notebook-host mode serving the fixed verified bundle at 127.0.0.1:5173 with exclusive Windows binding and no fallback. Implement native public-code consent, atomic one-use claim, memory-only expiring/revocable single-session authority and strict bounded routes/client described in §§3–6. Preserve default diagnostics and supervisor semantics. Compose application-owned connection controls; keep persistence, backup, Markdown rendering, UI Lab presentation and mathematical adapters unchanged. Verify the full §8 matrix, including real packaged-host browser/data migration, collision, no secret leakage and zero math execution. Record exact results, failures and limitations; update relevant documentation and append PROGRESS without changing history. Stop on unresolved security or storage assumptions. No provisioning, consumed approval reuse, execution-limit change, launcher, cloud, arbitrary runtime endpoint, commit/push/PR/merge/deploy. Deliver an owner-reviewable diff and truthful diagnostic demonstration only; use the separate HOST-01A fallback if acceptance cannot be met.

## 11. Implementation record (2026-11-15)

The original proposal sections above retain their design context. Owner approval of §9 was explicit before coding. LOG-063 records the checkpoint-preserving implementation and current verification. Public pairing code, protocol/attempt/TTL/resource bounds and exact origin remain as approved. Native deny removes the pending record; later claims receive pair_expired without retaining secret/denial history. UI-007A (UI Lab d843326) clarifies Close/Escape versus Cancel and keeps the dialog/trigger application-owned beside backup controls; synchronized presentation and contracts remain unchanged.

Implementation details required by actual output: the fixed bundle allowlist includes public fonts and their licenses/readme; Vite emits all fonts as local files to retain the exact self-only font CSP. Router integration tests live in src/notebook_host/http_tests.rs to inspect private state without a production test API. A Windows-only ConPTY helper drives the real release binary in browser tests; it is excluded from the served bundle and does not replace the Rust runtime supervisor. No new dependency versions or mathematical runtime changes.

The acceptance matrix is exercised by Rust unit/socket tests, the separate real-host Chromium suite, existing Vite regressions and default Edge smoke. Real BFCache reuse was not observed; synthetic persisted-pageshow coverage is explicitly distinguished from actual refresh/back-navigation. Ten-minute expiry is checked with injected/synthetic monotonic time, not a ten-minute browser soak. This evidence establishes the bounded Windows diagnostic scope only, not production bootstrap assurance or Phase 0 completion.
