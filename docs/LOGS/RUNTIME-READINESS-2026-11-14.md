# Phase 0 runtime readiness and November 30 demonstration plan

Date: 2026-11-14 (Asia/Jakarta). Status: **audit complete; implementation proposals await approval**. Baseline: `62659eb43241336bbdd45eca0f38f11c74698e18`, fetched `origin/main`. Audit branch: `codex/runtime-readiness-audit`. No application, runtime, UI Lab, approval or resource-policy changes.

The Windows notebook is demonstrable; a notebook-to-runtime execution path is not implemented. There is substantial fixed-worker evidence, but it does not establish arbitrary notebook execution, a sandbox, or Phase 0 completion. A fresh checkout identity defect now blocks reproducible Mathlib proof preparation.

## 1. Evidence and readiness matrix

Paths below are repository-relative. **Current** means checks actually run on the baseline in this audit; **historical live** means an earlier real process result; **synthetic** means test data/model behavior. Code inspection alone is not live verification.

| Capability | Actual implementation/evidence | Readiness and gap |
|---|---|---|
| Markdown notebook | `apps/web/src/application/useNotebookController.tsx`, `storage.ts`, `SafeMarkdown.tsx`; current 27 unit and 16 Chromium tests pass | Usable bounded Markdown/KaTeX shell; ordered stable IDs, explicit Save, optimistic transaction conflicts, drafts and single editor. No Python/Lean/plot cell schema or run control |
| Backup | `apps/web/src/application/backup.ts`, `backup.test.ts`, `apps/web/BACKUP.md`; current 12 backup tests included in 27 | Headless prepare/export/prepare-import/atomic-copy-commit ready for UI integration. No download, picker or confirmation UI. Saved records only; not unsaved drafts or general four-cell interchange |
| Loopback authorization | `apps/local-agent/src/lib.rs`, `main.rs`, `tests/loopback_boundary.rs`; current default 17 tests, feature loopback 16, six Edge smoke groups | Reusable boundary experiment: exact actual-port Host/Origin, random 256-bit in-memory session capability; unauthorized requests never reach harmless `/probe`. No runtime/status/notebook HTTP routes |
| Windows supervision | `src/subprocess/mod.rs`, `windows.rs`, `tests/subprocess_lifecycle.rs`; current 13 native lifecycle tests | Reuse single supervisor for trusted adapters. Creation-time Job assignment, explicit handle list, no inherited job handle/breakaway, limit readback, bounded capture, cancellation/tree cleanup. Not filesystem/network isolation |
| Python SPIKE-02A | `src/python_spike.rs`, `tests/python_fixture.rs`, `python-spike-manifest.json`; LOG-024 historical live identity/math/error/timeout/tree/cancel tests; current parser/negative installation units pass | Fixed CPython fixture returns integer 385. No notebook runner or authoritative cell-bound result. Runtime integration not rerun: managed install absent from this checkout; no provisioning authorized |
| Lean core SPIKE-03A | `src/lean_spike.rs`, `lean_spike/windows.rs`, `tests/lean_fixture.rs`; LOG-025 historical valid/invalid/sorry/admit/custom-axiom/resource/lifecycle evidence | Fixed `spike_add : (2 : Nat) + 3 = 5`, empty axiom set. Current 23 installed runtime-file hashes and 10 existing core fixture hashes match; parser/identity units pass. No Lean process launched by audit |
| Mathlib B.1/B.2 | `src/lean_spike/mathlib.rs`, `mathlib/proof.rs`; LOG-040/042 and retained matching raw-result hashes | Historical fixed import and `spike_square` proof succeeded with exceptional approved budget. Current proof identity tests fail on checkout bytes; retained candidate not fully revalidated here. No current live-proof claim |
| B.3B/C | `src/lean_spike/lifecycle.rs`, `lifecycle/orchestration.rs`; current synthetic tests | Private environment/admission/provenance model; only test doubles implement orchestration Effects. Ready/model completion cannot authorize a process or certify a theorem |
| B.3D | `lifecycle/preflight.rs`; LOG-046 historical native read-only check; current synthetic checks pass | Private fresh validation/capacity/non-consuming receipt inspection. No public runtime status API. Historical successful validation is not current readiness or execution permission |
| B.3E | `lifecycle/cell.rs`, `mathlib/proof.rs`; current binding tests and two compile-fail doctests | Private non-cloneable BoundRun creates/owns its ProofRun; sealed Checked completion, stale/foreign/duplicate rejection. Fixed `spike-square`/process-local revision only, no CLI/HTTP/browser caller and no live bound-cell completion evidence |
| Host/distribution | `main.rs`, Cargo feature gates | Manual CLI start and Ctrl+C/diagnostic pipe shutdown; no `apps/desktop`, installer or product service manager. Current fresh default release directory contains only `notebook-local-agent.exe` |
| Shared/platform/cloud | Git tree and web contract inspection | No shared `packages` implementation; server only `.env.example`; no SQLite migrations, graph engine, plotting, LSP or non-Windows supervisor. Planned architecture is not implemented scaffolding |

Merged engineering PR #5 (`dac09e4`) and UI sync PR #6 (`62659eb`, import `390f1e4`) supersede LOG-057's then-correct publication-pending status. `tools/ui-lab/sync-state.json` records source `a361363f8f95f3674d3621f217dd1d6f88e731d7`, baseline `9fa631f2bb240cdc9b7c3686b9ed6ac95e3aed6e75ee41bbbe34676267db2986`, and exact imported hashes. Current baseline checker passes. Remote Actions job details were not independently queried; Git merge/provenance and fresh local checks are the evidence here. Do not rerun the old pinned refresh generator against this newer lab source.

## 2. Runtime boundaries and integration risks

**Agent/browser.** The agent binds only `127.0.0.1`, default OS-assigned port; public GETs serve diagnostic assets. Protected POST accepts exactly `probe`, not code. Limits: 1 KiB body, eight connections, five-second connection lifetime, two-second shutdown drain. Host/Origin/capability validation precedes the handler; no permissive CORS. Diagnostic inherited-pipe capability exchange/manual browser input is not a production bootstrap. Vite's notebook origin is different from the agent origin and cannot simply call it. Do not relax CORS, store capabilities in URLs/localStorage, or reinterpret Google login as local runtime authorization.

**Ownership.** Agent HTTP shutdown does not own a Supervisor today; they are separate experiments. A future composition must retain one trusted supervisor, coordinate all inheritable-handle creation in the parent, close admission, cancel active jobs, wait for confirmed tree/pipe cleanup and fail closed if cleanup is unknown. Run drop requests cancellation; only outcome accounting confirms it. Late cancellation returns false after committed outcome. Two-run admission is per Supervisor, not a global process-wide quota across newly created supervisors. Raw waits are blocking and must not be placed directly on an asynchronous HTTP executor. No general launch/path/argument/environment API should be exposed.

**Limits.** Normal trusted launches retain 128 MiB committed Job memory, two seconds aggregate user CPU, five-second wall, three processes and 65,536 bytes per stream (fixed Rust CPU test alone has 15-second wall tolerance). Resource usage is Job accounting, not RSS. Job close kills descendants, and tests include supervisor death, root-first exit, enclosing jobs and uncertain-cleanup poisoning. Arbitrary user filesystem/network access and same-user replacement races are not contained. Windows command-line construction only handles fixed trusted arguments; it is not an arbitrary source/argument escaping interface.

**Python.** Pin is managed CPython 3.13.18 x64, Astral python-build-standalone 20261026, uv 0.13.6 for explicit setup, not a python.org Windows installer or PATH Python. Archive identity is in `python-spike-manifest.json`. Fixed launch uses absolute interpreter/script/cwd and `-I -S -B -u`, with minimal SystemRoot environment. Runtime validation checks containment, required files, BUILD, PE x64 and strict reported identity; unlike provisioning, the launch adapter does not rehash the installed interpreter against the recorded distribution hashes. These are trusted-fixture assumptions, not an authenticity boundary against same-user changes.

JSONL v1 is ready then one `scalar.int` 385 record (identity-only mode just ready), max 4096 bytes/record and 64 KiB/stream, strict fields/types/order/UTF-8/duplicates/trailing data. `Run/Outcome` expose actual lifecycle separately; `result(&Outcome, bool)` returns `Result<Option<i64>, &'static str>` and collapses execution failures. Its public Outcome input is not sealed proof/provenance authority. A future adapter needs a private run-bound result and safe typed error mapping before UI consumption. User-authored Python additionally needs an approved threat model for filesystem/network/credentials, isolated workspaces, code materialization and package policy, quotas, stale-source binding and recovery tests. Isolation flags and Job Objects alone do not satisfy that gate. No such endpoint is proposed for November 30.

**Lean/Mathlib.** Lean pin `leanprover/lean4:v4.35.0`, commit `eb6cafb7290e8bd5f2937522d8d804f58f02bafc`; Mathlib `56a005855ea17e0b0958f73ec801ae140b0a1679`. The Rust agent is MSVC; installed Lean identifies as x86_64-w64-windows-gnu. Fixed flags remain `--trust=0 --threads=1 --json`. The candidate validator checks downstream manifest/source HEADs, 45 inventories/10,635 files and explicit library paths; no Lake build during execution. The current audit verifies tracked pins and retained result hashes, not that entire installed candidate.

Fixed proof acceptance depends on trusted source bytes defining the exact theorem, validated toolchain/environment, actual supervised checking, strict diagnostic evidence, zero exit, approved limits and confirmed cleanup/pipes. Parsing a believable log is not a certificate. The Mathlib axiom ceiling remains `{propext, Classical.choice, Quot.sound}`; actual historical result used `{propext}`. `sorryAx`, custom axioms, malformed/ambiguous evidence and unknown warnings reject. Lean-core's empty-axiom rule is fixture-specific. Synthetic invalid-output tests are not a live invalid Mathlib proof, and no explicit disconnected Mathlib acceptance has been established.

Historical results independently matched read-only against retained `target/mathlib-managed` evidence in the B: checkout:

| Earlier approved run | Measured outcome | Limits/interpretation |
|---|---|---|
| D-03B-CPU-001, LOG-040 | Imported, exit 0, 2,162,032,640 bytes peak Job commit; 2.296875 user CPU seconds; 8.724 seconds observed creation-to-result | 5 GiB / 30 CPU seconds / 60 wall seconds; cleanup/pipes confirmed |
| D-03B-PROOF-001, LOG-042 | Verified `spike_square (x : Nat) : (x + 1) * (x + 1) = x * x + 2 * x + 1`, `ring1`, `{propext}`; exit 0; 2,163,814,400 bytes; 2.5625 CPU seconds | Same exceptional profile; 40.978 seconds total including validation, child-only wall **unknown**; cleanup/pipes confirmed |

Raw result SHA-256: import `4b482b330a31201638c736f65a655578ccc608fc887caae5658ae70580b6ba49`; proof `d864008a882496283226a5995d1ae5e49df6177d93d3cbf9fd6e5777f9339b1a`. Each original approval/consumed pair still has identical bytes; both are consumed. No receipt was created, reset or reused. Hash consistency is not independent upstream authentication. Parent validation costs are outside child budgets; two validation passes and timing instrumentation do not establish a measured performance breakdown. These one-off results exceed normal memory/CPU policy; they do not authorize sustainable defaults or another run.

## 3. New blocker: checkout-dependent trusted bytes

Current all-feature library run: **46 passed, 2 failed, 1 ignored, 1 explicitly filtered**. The two failures are `lean_spike::mathlib::proof::tests::{fixed_identity_and_no_unguarded_start,changed_or_missing_fixture_is_rejected_without_execution}`, both at the initial trusted fixture check. No Lean was launched.

`git ls-files --eol` reports `Square.lean` as index LF / worktree CRLF; system Git `core.autocrlf=true`; no repository `.gitattributes`. Exact evidence:

| Input | Approved/retained identity | Current checkout / Git blob |
|---|---|---|
| `tests/fixtures/mathlib-proof/Square.lean` | `e427835d13ecaf7c077c49bcb437c140d8159f69ccee4fd5cdf0569452ce9adf`, 151 bytes LF | Working tree: `192ea2fcb625a7efab711eb7d649b2c3c463b1e6a8ae03027fdf4c92ae95f59b`, 158 bytes CRLF; Git blob matches approved LF |
| `mathlib-import-manifest.json` | `fa33544bb5fd4415ceecdc493b8ecea1a1c9131a5633876843781fe9206e3df2`, CRLF | Current CRLF matches; Git LF blob is `e9f1059e417aa18f12fbe5ef478907cdcecbae4f244f29f3f37f45377f955340` |
| `lean-spike-manifest.json` | B.3 environment reference and retained B: file: `42590b9cef70fda0ed3951887fd5f0e82a0e575b3f32ff1fdb5aa80fcd6438cc` (179 CRLF + one LF) | Current all-CRLF: `1f9447f73810615a08cd12ae774d8804fd897eb06ff4360cd207999e0abd78d4`; Git all-LF: `f9ac7288194d66ac4a110e1c75fec4f8e359f9a3c83cecfc4e11ce82be7fd85b`; parsed JSON equals retained JSON |

This is a reproducibility defect, not evidence that an earlier successful proof was false. Native preflight currently constructs the fixed Environment after validation; it does not independently compare every returned fingerprint field to the serialized bytes it just read. Do not advertise those hardcoded environment references as fresh measurements. Merely changing global autocrlf or accepting both fixture hashes would hide the defect. No normalization, pin edits or security-policy changes were made in this audit.

## 4. Missing notebook integration and proposed contracts

```mermaid
flowchart LR
  UI[Notebook presentation] --> C[Application controller]
  C --> S[IndexedDB Markdown records]
  C -. missing authenticated transport .-> A[Loopback diagnostic agent]
  A -. no execution routes or supervisor owner .-> R[Trusted Windows supervisor]
  R --> F[Fixed Python / Lean adapters]
  F -. no external cell-bound result contract .-> O[Run state and provenance]
  O -. no controller or view consumer .-> UI
```

Additional gaps: production session bootstrap/discovery; stable web origin; service/runtime status; server-side fixed-target admission; request/run ownership and cancellation; bounded result polling/retention; cross-restart identity; draft revision versus saved revision; notebook result storage policy; safe diagnostics UI; offline delivery and packaging. Agent random-port origin must not silently relocate origin-bound IndexedDB notebooks. Keep the current notebook origin/data until an explicit backup/migration design is approved. No SQLite migration is needed for this deadline demonstration.

The following is a **proposal**, not an existing API or permission to implement routes. Preserve separate source, transient execution and host state. No generic code/path/arguments/environment/resource fields:

| Contract v1 | Minimum fields and meaning |
|---|---|
| RuntimeStatus | `agentSessionId`, `runtime: python\|lean-core\|mathlib`, `state: unavailable\|unvalidated\|validating\|ready\|busy\|invalidated\|closed`, safe `reasonCode`, optional validated `environmentId`, `observedAt`; `execution: disabled\|requires-approval\|trusted-fixture-only`. Ready means inspected, never authorized or proven |
| RunBinding | agent-issued session-scoped `runId`, `notebookId`, `cellId`, `draftRevision`, `sourceSha256`, `environmentId`, fixed `fixtureId`, fixed `profileId`. Saved notebook revision alone misses unsaved edits; agent must compare fixed source/hash, never trust browser-supplied Verified or approval flags |
| RunState | `pending` (bounded admission, no unbounded queue), `running`, or immutable terminal `completed\|failed\|cancelled`; `cancelRequested` is an acknowledgement only. Restart/disconnect yields `unknown` until observed, not a guessed success/cancellation |
| Terminal result | exact binding, `kind: python-scalar\|lean-proof`, exit code, `cleanup: confirmed\|unconfirmed`, `pipesClosed`, bounded measurements; success payload is either typed scalar `385` or exact theorem/statement/axioms plus `proofStatus`. Completed process does not imply Verified |
| Failure | discriminated code: `unavailable\|busy\|identity-mismatch\|approval-required\|stale-source\|spawn-failed\|timeout\|resource-limit\|protocol-invalid\|proof-rejected\|incomplete-or-untrusted\|cleanup-failed\|disconnected`; bounded plain-text message, no host paths, tokens, raw environment or trusted HTML |

Use strict decoding, unknown-field rejection, bounded strings/arrays and safe-integer numeric limits. Serialize large numeric measurements as bounded decimal strings if needed rather than silently losing precision in JavaScript. Process-local u64 lifecycle IDs need an agent-session namespace before external use. Cap result retention and polling; reject foreign session/run cancellation. Current fixed proof binding cannot simply adopt arbitrary notebook cells; a separately reviewed adapter must create the binding and owned run together. Keep derived results in memory initially, outside IndexedDB/backup source records, with stale labels on edit/delete/environment change; no auto-runs. Cancellation/cleanup uncertainty blocks further admission. Only the trusted owned adapter can construct a successful result; public DTOs and imported historical logs remain informational.

Smallest safe live proof path later: repair byte identity → approve a single fixed-target application adapter around existing BoundRun → separately approve a fresh proposal/profile/attempt → verify one owned completion with fresh host/environment gates → display that bound result. Prefer a clearly labeled diagnostic pane/companion to schema expansion. If authenticated browser bootstrap is not approved in time, demonstrate the existing supervised CLI beside the notebook, not a fake notebook Run button. No reuse of consumed D-03B-PROOF-001, no arbitrary source, no promise of interactive latency.

## 5. November 14–30 backlog and dependency map

These are planning windows, not delivery guarantees or execution approvals. The owner/AI Studio retains presentation ownership. Deadline scope is narrower than PRD P0 and IPD DEMO-001: plotting, graph and four runnable cells stay incomplete; none of those gates is redefined as passed.

| Window | Priority / work | Acceptance or cutoff |
|---|---|---|
| Nov 14–16 | P0 enabling: RUNTIME-REPRO-01 below | Deterministic trusted bytes and negative identity tests; zero math executions. Gate all new mathematical demos on this repair |
| Nov 14–19 | P0: browser backup UI on existing core, owner-approved design/contract handoff | Size-before-read, escaped preview, explicit confirm/cancel, atomic copies, no overwrite/auto-run; download/reimport/reload E2E; preserve dirty drafts and explain saved-only export |
| Nov 16–20 | P0: reproducible Windows manual demo runbook | Start notebook at stable origin; start default agent separately; show harmless authorized probe, rejection and clean stop. Explicitly label diagnostic handoff, absent runtime integration and unsupported controls |
| Nov 18–23 | Conditional P0: one narrowly approved trusted Python/Lean demonstration | Choose fixed fixture(s), new authorization where required, no user source/HTTP execution. Verify actual launch/identity/result/cleanup, display computation versus proof distinctly. If prerequisite/approval absent by Nov 23, omit live math and label historical evidence |
| Nov 20–25 | P1: runtime status UX; formula readability by AI Studio; restart/offline acceptance expansion | Read-only status must separate unavailable/unvalidated/denied from ready; any new HTTP/bootstrap surface needs approval. Formula changes retain safe renderer and ownership. Real browser restart and disconnected local-server rehearsal, not CDN-blocking alone |
| Nov 24–27 | P0 acceptance: combined demo and recovery rehearsal | Fresh browser profile, create/edit/save/export/import/reopen, stale-tab failure, local server stop/restart, truthful agent unavailable/restart state; no new runtime privilege |
| Nov 28–29 | P0 freeze and fallback rehearsal | Freeze demonstrable scope; final regressions and backup; remove unsupported claims, not security checks. Leave failed/unverified capabilities visibly unavailable |
| Nov 30 | P0 demo | Notebook/KaTeX/persistence + backup UI + truthful agent diagnostic. Trusted mathematical output only if separately approved and actually verified; no phase-completion claim |

**P2 deferred:** arbitrary/untrusted Python or Lean, full sandboxing, cross-platform certification, installer/fresh-machine release claims, cloud/auth/sync/collaboration, plotting engine, graph dependencies, LSP/Infoview, multi-cell Lean scope, general Jupyter kernel. SQLite remains the intended local layer, not secretly replaced by the provisional IndexedDB demo.

```mermaid
flowchart TD
  Audit[Audit and owner scope review] --> Fix[Runtime byte identity repair]
  Audit --> Backup[Backup UI logic and tests]
  Audit --> Design[AI Studio backup/status presentation contract]
  Design --> Backup
  Audit --> Agent[Existing agent diagnostic runbook]
  Fix --> Consent[Separate trusted fixture and attempt approval]
  Consent --> Math[Single supervised fixed math demonstration]
  Backup --> Rehearsal[Combined acceptance and freeze]
  Agent --> Rehearsal
  Math -. optional only if verified .-> Rehearsal
  Rehearsal --> Demo[November 30 demo]
```

Parallel work is safe across runtime identity files, application backup logic and AI Studio presentation proposals if ownership is explicit. Serialize shared contract/baseline updates and PROGRESS integration. Do not parallelize live memory-heavy Mathlib attempts with arbitrary runtime experiments; owner admission/attempt constraints still govern. This map is a staffing plan, not agent delegation or implementation authorization.

## 6. Exactly one next bounded slice: RUNTIME-REPRO-01

**Proposal:** make the existing approved trusted inputs reproducible across Windows checkouts, without executing any mathematical runtime or changing proof acceptance. References: SPIKE-03/08, TRD §6, DEC-019; current two failing identity tests.

**Smallest approach:** narrow `.gitattributes` rules force LF for the fixed Lean source fixtures/toolchain text. Store the two pinned JSON manifests as byte-exact trusted snapshots (`-text` for those paths), restoring the already retained approved bytes after proving parsed JSON equality. This preserves the existing Square `e427…`, Mathlib manifest `fa335…` and runtime reference `42590…` rather than expanding accepted hash sets or silently repinning approval identities. The legacy mixed newline runtime snapshot is intentionally opaque identity material; document that exception. A future canonical-format migration would be a separate reviewed identity revision, never automatic renewal of approval.

**Proposed changed files:** new root `.gitattributes`; byte-only `apps/local-agent/lean-spike-manifest.json` and `mathlib-import-manifest.json`; new bounded read-only `apps/local-agent/scripts/check-trusted-inputs.mjs` with its focused `.test.mjs`; package README, TRD/IPD links and PROGRESS. Existing fixed Lean tracked source semantics remain unchanged. No UI, storage, supervisor, parser, receipt/consumed marker, resource profile or dependency changes. The verifier should compare actual fixture/manifest bytes to the existing source/manifest identity references and report divergence, not rewrite them.

**Security/acceptance:** exact historical pins remain single-valued; all ten core fixtures, fixed import and proof match expected bytes; parsed JSON matches pre-change content; unexpected content, newline drift and hash-reference inconsistency reject. Both proof identity tests pass without runtime artifacts or a Lean process. Clean checkouts with autocrlf true and false produce the same approved inputs; no global Git configuration change. Real consumed receipts remain byte-identical; no test can create/reset them. Add regression coverage for the failed checkout case and the negative mismatches. No second hash fallback, normalization during acceptance, or forged positive preflight.

**Verification commands proposed:** `node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs`; `node apps/local-agent/scripts/check-trusted-inputs.mjs` in each disposable checkout; `cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check`; existing offline all-feature Clippy; the filtered library and doc-test commands in §7; `git diff --check`. Exercise Git checkout conversion with per-command `-c core.autocrlf=true` and `false` in disposable local checkouts of the reviewed candidate (temporary index if uncommitted), without fetches or global settings. Do not run `cargo test --all-features` unfiltered because it launches Lean/Python integration fixtures. No new live proof is part of acceptance.

Estimate: 1–2 engineering days including checkout regression verification; principal risk is changing a byte pin indirectly or accidentally converting unrelated files. Approval needed for this repair scope, not another execution approval. Retained exact manifests are available and matched; no download/provisioning prerequisite. If recovered bytes fail an expected pin, stop instead of reconstructing authority from JSON equivalence alone.

## 7. Commands and current verification

Windows x64; rustc 1.99.1, cargo 1.99.1, Node 22.14.0, pnpm 12.16.1. No dependencies installed/downloaded. Cargo commands used the existing cache with `--locked --offline`. Initial restricted Git fetch failed on B: worktree metadata; authorized fetch succeeded. Application inputs remained unchanged throughout tests.

| Exact command/check | Observed result on baseline |
|---|---|
| `cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check` | PASS |
| `cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings` | PASS |
| `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline` | PASS: 2 unit + 15 loopback = 17 |
| `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike` | Host rerun PASS: 3 unit + 16 loopback + 13 lifecycle = 32. Initial sandbox run: 3 unit passed, loopback 2 passed/14 failed with Winsock 10013; lifecycle not reached. No protection removed |
| `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-features --lib -- --skip retained_environment_has_only_fixed_candidate_and_core_paths` | FAIL: 46 passed, 2 identity failures (§3), 1 ignored native observation, 1 filtered retained-environment check. No Mathlib launch or real approval consumption |
| `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-features --doc` | PASS: 2 compile-fail authority-boundary tests |
| `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --no-default-features` | PASS; fresh release directory lists only `notebook-local-agent.exe`. Feature compilation also checked by Clippy; no all-feature release execution |
| `powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1` | PASS: 6 groups, Edge 157.0.4341.46; harmless probe only, session invalidation and sanitized shutdown tested |
| `pnpm --dir apps/web typecheck` | PASS, application and E2E TypeScript |
| `pnpm --dir apps/web test` | PASS: 27 tests in 5 files, including 12 backup tests |
| `pnpm --dir apps/web build` | PASS: 220 modules; JS 607.07 kB / gzip 186.14 kB; existing >500 kB warning |
| `$env:PW_PORT='5174'; pnpm --dir apps/web test:e2e` | PASS: 16/16 Chromium, 16.0 seconds, no skip; isolated browser records |
| `node tools/ui-lab/check.mjs` | PASS: 9 mappings, 25 baseline files |
| Git status/log/diff, byte hashes, retained result/receipt comparisons | Actual main/provenance confirmed; exact identity discrepancy recorded; all 57 historical dated entries preserved; one new LOG-058, no duplicate IDs |
| `git diff --check` | PASS after correcting amended TRD header whitespace; documentation-only tracked diff |

Not run: live Python, Lean-core, Mathlib import/theorem, unfiltered all-feature integration suite, retained-candidate full hash preflight/ignored native observation, new runtime provisioning, remote CI, full offline/browser-restart and assistive-technology acceptance. Python/Mathlib ignored installs are absent in this checkout; B: historical artifacts were read only, not copied or re-provisioned. A selected library skip avoids claiming those provisioned checks; it does not hide the two observed failures. No host security/global configuration changed. No proof execution, attempt consumption, runtime policy repair or UI changes are authorized by this audit.

Documentation commit suggestion: `docs: audit runtime readiness and plan November 30 prototype`. Stop at this audit and request owner scope approval before RUNTIME-REPRO-01 or any new execution surface.
