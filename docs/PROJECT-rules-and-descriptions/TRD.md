# Technical Requirements Document (TRD)

**Product:** Mathematical Research Notebook (working title)  
**Document version:** 0.1.19 — Trusted input byte reproducibility; execution constraints retained
**Date:** 2026-11-14
**Status:** Proposed technical specification; decisions flagged as proposed are not implementation approvals  
**Source:** `docs/PROJECT-rules-and-descriptions/PRD.md` v0.1.7
**Progress journal:** `docs/LOGS/PROGRESS.md`

> **Document boundary:** The PRD controls *what users need*. This TRD proposes *how to satisfy those requirements* and specifies engineering constraints and verification methods. UI screen flows belong in AFD, visual styling in DBD, complete persistent schemas in BSD, and task sequencing in IPD. Avoid treating technology candidates as approved decisions without an evidence-backed spike or owner decision.

## 1. Architectural objectives and invariants

1. **Offline core:** After provisioning, local editing, persistence, plotting, Python execution, Lean checking, and notebook reopening must work without cloud connectivity. (`LO-02`)
2. **No mandatory account:** Guest local mode never calls Google identity services for core work. Google is the only future cloud sign-in option. (`LO-03`, `CL-01`)
3. **One logical notebook:** Document view and canvas reference the same stable cell IDs, edges, and content. (`NB-03`, `NB-04`)
4. **Explicit, cycle-free execution graph:** Only `data` edges affect execution ordering and staleness; `reference` edges may be bidirectional. (`GR-01`–`GR-08`)
5. **Manual execution:** No auto-run on load, import, edit, sync, or collaborator changes. (`GR-03`, `PY-05`)
6. **Proof boundary:** Numerical or symbolic outputs are *not* Lean proofs. Only successful Lean elaboration/checking of the appropriate declarations counts as formal verification. (`LE-01`, `LE-06`)
7. **Execution is local and attributable:** Execution records are device/user-specific; shared outputs require an explicit publishing action in collaboration phase. (`CL-04`, `CL-05`)
8. **Recoverability:** Missing dependencies do not destroy downstream cells; interrupted writes must not routinely destroy research notes. (`GR-04`, `LO-04`)

## 2. System context and runtime boundaries

```text
+---------------------------------------------------------------+
| Local device (works offline after setup)                       |
|                                                               |
| Desktop Host launcher/manager -> localhost browser UI                  |
|   Document view | Canvas view | Editors | Plot renderer       |
|                   | localhost API / events                    |
| Local runtime agent (loopback-bound, authenticated)           |
|   Notebook validation | graph engine | execution scheduler    |
|   Python process manager | Lean project/LSP manager           |
|   Local notebook store | assets | SQLite metadata | sync queue|
+----------------------------+----------------------------------+
                             | optional secure sync
+----------------------------v----------------------------------+
| Cloud services (later phase)                                  |
| Google OIDC | notebook membership | doc sync | object storage  |
| collaboration transport | revisions | access checks           |
+---------------------------------------------------------------+
```

**Approved product boundary:** Two separately deployable outputs: **(A) Desktop Local Host** (installed bootstrap/launcher, start/stop/status controls, localhost notebook UI, local agent, provisioned runtimes, offline persistence) and **(B) Cloud Server** (separately hosted REST/HTTPS service for Google identity integration, opt-in sync/storage, access control, and later real-time collaboration transport such as WebSocket). The cloud is never required for local execution.

**UI/service boundary clarification (agreed):** The desktop executable is a thin local host manager: service start/stop, health, minimal sanitized logs, provisioning and Open Notebook. The localhost-served web UI owns Google OAuth entry, guest mode, notebook library, local-vs-cloud notebook selection, explicit sync consent, and editing. Remote cloud server implements APIs/auth/sync but does not own the local launcher UI. Do not add account login or notebook navigation to the desktop host. Credentials/tokens must not be printed in launcher logs.


**Phase distinction:** The P0 technical spike may launch the localhost agent manually. The P1 distributable **must** ship a desktop host/launcher and installer; this does **not** imply an embedded Electron/Tauri notebook shell. Users may continue to open the UI in their normal browser. Rust native-first execution and compatibility targets are approved (§6.0); release rollout order, desktop framework and untrusted-code isolation remain open.

### Boundaries

- UI is **not** a privileged authority for file access, process execution, or permission checks. The local agent validates every request.
- Python executes as a managed child process, not within the frontend JavaScript runtime.
- Lean toolchain is managed locally and isolated from Python's execution environment. One logical Lean project/toolchain context must be defined before multi-cell reuse is promised.
- Cloud never receives notebook contents by default: explicit account sign-in **and notebook selection/consent** are required before upload.
- Cloud is **not** the canonical execution engine; no central execution infrastructure is assumed.

### Deployment and API boundaries

- **Local host API:** loopback-only notebook and runtime management API; never exposed publicly as the cloud API. The desktop host starts/stops and monitors the local server. Origin/Host checks, per-session authorization, and process cleanup remain mandatory.
- **Cloud REST API:** remote HTTPS endpoints for accounts, notebook records, access control and sync metadata/assets, deployed and versioned independently of the desktop application.
- **Real-time collaboration:** P2 requires a bidirectional channel (candidate: WebSocket) alongside REST; REST alone is insufficient for interactive presence and concurrent edits.
- **Version compatibility:** explicitly negotiate local host, notebook format and cloud API protocol versions before syncing. Offline users can continue locally on older compatible builds, subject to documented upgrade rules.
- **Security:** cloud credentials stay in secure local storage; cloud server cannot issue arbitrary local code execution commands; imported/shared notebook code always requires user-controlled execution.

## 3. Architecture decision proposals (ADRs to validate)

| ID | Proposal | Status | Evidence needed |
|---|---|---|---|
| ADR-001 | Localhost agent + browser-based TypeScript UI | Proposed | Browser↔agent security spike and packaging on chosen OS |
| ADR-002 | React-based editor app; evaluate Vite against Next.js for local offline packaging | Proposed | Build/output size, offline startup, update model |
| ADR-003 | Monaco or CodeMirror editor for Python/Lean; Lean LSP bridge | Proposed | Diagnostics, goals, editor lifecycle feasibility |
| ADR-004 | SQLite metadata + local asset directory + versioned portable notebook format | Proposed | Crash/recovery/export proof of concept |
| ADR-005 | CPython in managed per-environment installation | Proposed | Start/stop/resource-limit/package interoperability tests |
| ADR-006 | Elan/Lake-managed Lean4 toolchain and pinned Mathlib project | Proposed | Offline proof checking and useful diagnostics/proof-state spike |
| ADR-007 | Prototype 2D plotting engine selected by comparative spike | Open | Pan/zoom, expressions, numeric inputs, slider path |
| ADR-008 | Collaborative document layer may use a CRDT (e.g., Yjs); never blindly merge executable graph validity | Deferred P2 | Offline conflict/convergence/replay tests |
| ADR-009 | Single portable JSON-derived `.mathnb` is a *working hypothesis*, not the approved extension | Open | Schema evolution and asset packaging assessment |

No decision should be interpreted as 'approved' merely because a preferred candidate is named.

## 4. Frontend and notebook model

### 4.1 Logical store

- `Notebook`: stable ID, title, format version, ordered cell IDs, cell map, graph edges, view metadata, environment references.
- `Cell`: stable ID, type (`markdown`, `plot`, `python`, `lean`), source, typed configuration, ports, content revision.
- `DataEdge`: source cell+port → target cell+port; unidirectional, type checked, DAG invariant.
- `ReferenceEdge`: non-executing conceptual relationship; undirected or two directed references as explicitly represented.
- `ExecutionRun`: actor/device ID, cell ID, source revision, input revision fingerprint, runtime identity, status, outputs and diagnostics.

**Storage note:** This section defines entities/contracts, not a production relational schema. BSD will specify tables, constraints, foreign keys, migrations, tombstones, and synchronization records.

### 4.2 Views

- Document view is the default for a *new* notebook; cells are presented in ordered reading sequence.
- Canvas is an alternative presentation over the *same* cells, with persistent layout positions; moving a node does not reorder execution or mutate data edges.
- Switching views must not create duplicate cells or different document IDs.
- Cross-cell linking is optional, user-controlled, and visually distinguishable by edge kind.

### 4.3 Cell contracts and type safety

Use discriminated union schemas per cell type rather than unrestricted arbitrary config. Define versioned port types for the initial subset: `scalar.real`, `scalar.int`, `vector.real`, `dataset.tabular`, and limited `expression.polynomial` only after validator implementation. **P0 interoperability minimum:** explicit export of a finite numeric scalar from Python to a plotting parameter.

Each inbound connection validates source/target existence, compatible port types, and absence of execution cycles. No implicit arbitrary-code evaluation of plot expressions or external serialized data.

## 5. Graph engine and scheduling semantics

### 5.1 Execution graph

- Data edges form a directed acyclic graph; cycle introduction is rejected at edit time and checked again after loading/merging a document.
- Reference edges never affect execution order, staleness, or scheduling and can be mutual.
- Topological ordering is computed over the *necessary data dependency subgraph* when the user explicitly runs prerequisites.
- Editing source or changing an input value invalidates prior downstream outputs (`stale`) but does **not** execute anything.
- Runs record a fingerprint of their source revision, input values/revisions, and runtime environment; the user can distinguish an old successful run from an up-to-date one.
- Deleting a parent leaves the child and edge metadata available for a `missing_dependency` diagnostic/relink action; deleting a child leaves upstream cells unchanged.

### 5.2 State model

`idle | queued | running | succeeded | failed | cancelled | blocked` is **execution state**. `fresh | stale | missing_dependency` is a **separate freshness/dependency dimension**. Avoid treating `stale` as if it meant a failed run.

### 5.3 Determinism constraints

The DAG controls order but does **not** guarantee deterministic output from arbitrary Python (randomness, filesystem, global interpreter state, network, side effects). P0 should use a simple, clearly documented kernel lifetime policy. Environment hashes and input revisions support reproducibility but do not constitute a proof of deterministic execution. Never automatically publish run results to collaborators.

## 6. Runtime interface and process management

### 6.0 Approved native-first execution (2026-11-02, DEC-019)

- Rust is the native agent for Windows, Linux, macOS Intel and macOS Apple Silicon. Python and Lean run through managed native toolchains. Normal installation and execution MUST NOT require Docker Desktop, Podman, WSL2 or a Linux VM. Ship required runtimes or provision them through a guided installer; preserve offline execution after setup.
- Keep HTTP, execution orchestration, runtime management and notebook logic platform-agnostic where practical. OS process supervisors implement a narrow portable lifecycle contract; Win32 handles and Job Object details stay in Windows-specific modules selected with conditional compilation. Do not invent working Linux/macOS implementations before separately implementing and validating them.
- Windows uses Job Objects for lifecycle management. SPIKE-08B implements and verifies only trusted diagnostic Rust workers on Windows x64 MSVC. Its `Scenario`, `Run`, `Outcome` and supervisor operations expose ordinary Rust values; Windows test observers are explicitly separate. No HTTP execution route or Python/Lean integration is authorized by this slice.
- Build and test native artifacts separately for each supported OS/architecture. The compatibility targets above are requirements, not current support claims; minimum OS versions and rollout order still need packaging evidence.
- Job Objects are process-management/resource controls, not a security sandbox. Filesystem/network access, same-user attacks and hostile notebook isolation require separate threat modeling and validation. Never auto-execute imported, downloaded or synchronized notebooks.
- Docker may be used in development, CI or separately approved future experiments; it is not an end-user execution dependency. This decision supersedes prior container-first proposals. The UI remains browser-based; no custom GPU rendering abstraction.

SPIKE-08B bounds and reproducible Windows checks are in `apps/local-agent/README.md`; actual verification belongs in `docs/LOGS/PROGRESS.md`. Diagnostic executables require the opt-in `subprocess-spike` feature and are excluded from normal distribution inputs.

### 6.1 Local agent API (illustrative, not final URLs)

| Command / event | Inputs | Expected result |
|---|---|---|
| `notebook.open` | local document ref | Validated notebook or actionable validation error |
| `notebook.save` | document revision | Durable save acknowledgment or failure |
| `cell.execute` | notebook ID, cell ID, expected revisions | Run ID; queued/running/result events |
| `cell.cancel` | run ID | Cancellation attempt and final state |
| `graph.validate` | cells, edges | Validity and cycle/type diagnostics |
| `environment.inspect` | runtime reference | Available/missing toolchain and version info |
| `runtime.provision` | approved package/toolchain manifest | Progress/failure events; user-consented install |

Requirements: request validation, protocol versioning, bounded payload size, cancellation, structured error codes, and correlation IDs. Avoid streaming arbitrary HTML from Python as trusted UI; escape or sandbox rendered outputs. The agent must reject stale edit/run revisions where applicable.

### 6.2 Python

**Approved SPIKE-02A diagnostic contract:** Fixed managed-native CPython 3.13.18 Windows x64 from python-build-standalone 20261026, provisioned explicitly by uv 0.13.6 into ignored project-local storage. A private trusted launch specification reuses SPIKE-08B's Windows supervisor and unchanged limits. Validate installation/identity before fixed mathematics; use `-I -S -B -u`, absolute paths and minimal environment. Version 1 JSONL requires typed ready then one scalar integer result (385), bounded output, strict fields/duplicate rejection, successful exit and confirmed cleanup. Exact protocol, provenance and commands are in `apps/local-agent/README.md`. This is a trusted-worker experiment, not a general Python kernel, HTTP runtime API or hostile-code isolation.

- Use an isolated, managed CPython environment (avoid depending on system-wide Python installations).
- Support stdout/stderr, errors/tracebacks, and a typed value export adapter; do not implicitly serialize arbitrary Python objects.
- Implement run cancellation and resource/time limits for P0 feasibility. Stronger sandboxing/permissions are required before executing untrusted shared code in a public pilot.
- Dependency installation must be explicit and governed by a versioned environment definition; no silent package installation from notebook content.

### 6.3 Lean 4

**Adaptive trusted diagnostics (2026-11-05, approved workflow; new resources pending):** Follow workflow.md §10: evidence → exact proposal → explicit owner approval → one guarded sub-execution → retained measurements. Diagnostic budgets are separate from normal runtime defaults and security protections. Before the next attempt, require a private fixed profile bound to the existing import/toolchain/manifest identities, an owner-approval receipt and atomic one-use consumption in the execution path; reject mismatches/replay before child creation and verify Windows job limits. D-03B-CPU-001 now implements this guard (LOG-039); it is task-local replay prevention, not owner authentication against same-user modification. Current host auto-review cannot substitute for an explicit owner resource decision; use conversation approval. No custom popup, general approval service, arbitrary resource API or extra supervisor. Existing Job Objects do not themselves restrict filesystem/network access; this workflow adds no privilege or claim of hostile-code isolation. The owner approved D-03B-CPU-001 after LOG-038: one fixed 5 GiB / 30-second CPU / 60-second wall attempt, unchanged process/output/capacity bounds. The feature-gated private CpuPolicy requires a non-cloneable permit issued only after strict receipt validation and atomic durable consumption. Windows CPU readback compares against the selected policy; the adapter checks the matching expected CPU. Implementation/regressions pass, but final host capacity failed before invocation: zero attempts and no effective 30-second job readback (LOG-039). Normal runtime budgets remain unchanged.
**SPIKE-03B Gate B.1c wall-time diagnostic (2026-11-04):** Exact opt-in `probe-5120-60s` selects a closed crate-private WallPolicy permitting 60 seconds only for the fixed MathlibImport with the existing 5 GiB policy. Normal Mathlib/Rust/Python/Lean-core starts retain five seconds; earlier diagnostic commands retain their budgets (the pre-existing fixed Rust CPU-limit fixture retains its 15-second tolerance). No numeric resource API. Job CPU stays two seconds, process count three and output 65,536 bytes per stream; existing capacity gate, limit readback and cleanup remain. CLI outer wait is 180 seconds only for this command to include artifact revalidation/cleanup without truncating the child deadline. At most 12 parent-side job-accounting observations at five-second intervals are allowed. The approved single attempt ended at CPU quota after about 6.35 seconds, not at the wall deadline; import remains incomplete (LOG-037). No permanent execution budget is changed.

**SPIKE-03B Gate B.1b conditional diagnostic (2026-11-04):** The owner authorized at most one fixed import at 5,368,709,120 bytes, conditional on host capacity. The existing opt-in diagnostic feature adds exact `probe-5120` selection and a closed private policy restricted to MathlibImport. Existing 128/512 MiB selections remain unchanged. Windows GetPerformanceInfo supplies available physical pages and system commit headroom separately; immediately before child creation, require at least 7 GiB of each (5 GiB potential job plus 2 GiB operational reserve), failing closed on query/counter failure or insufficient capacity. This snapshot is not a reservation or a hard host-memory guarantee. Existing job-limit readback, CPU/wall/process/output controls and cleanup apply. Initial capacity failed, so zero import attempts were performed; no effective 5 GiB job readback or loadability result exists (LOG-035). No permanent runtime-budget increase or theorem execution is authorized.

**SPIKE-03B Gate B.1a diagnostic exception (2026-11-03):** Owner approved exactly one 512 MiB import-only probe. The additional opt-in `mathlib-memory-probe` feature and exact `probe-512` diagnostic command select a closed private policy, restricted to the fixed Mathlib import. Normal supervisor launches, including the normal Mathlib command with all features enabled, retain 128 MiB. No public numeric resource configuration is added. Windows limit readback must match the selected policy before child creation; CPU, wall, process, output, creation synchronization and cleanup controls remain unchanged. The measured single probe also failed with resource-limit evidence (LOG-034); this exception does not adopt a larger normal runtime budget or authorize further attempts/proofs.

**SPIKE-03B Gate B.1 bounded contract (2026-11-03):** Opt-in `mathlib-spike` adds only the fixed `import Mathlib.Tactic.Ring.Basic` fixture through the existing private LaunchSpec and Windows supervisor. Reuse Lean 4.35.0 and the A.5b candidate for Mathlib commit `56a005855ea17e0b0958f73ec801ae140b0a1679`; fingerprint the downstream manifest, nine detached source HEADs, 45 extraction receipts and all 10,635 candidate files before launch. Reject unexpected candidate files; construct LEAN_PATH only from the eight candidate package library directories plus the pinned installed Lean core. The child environment contains only this validated LEAN_PATH and SystemRoot. Fixed cwd/source/arguments, original checking flags and all execution limits remain unchanged. No Lake invocation, network provisioning, source build, HTTP consumer or arbitrary path/environment API. Version-1 results report import loadability, never proof verification. The one measured attempt failed the unchanged memory gate; loadability remains unverified (LOG-033). A separate owner-approved resource probe is required before another attempt; no limit increase is implied.

**SPIKE-03A bounded contract (2026-11-02):** Opt-in `lean-spike` reuses the Windows Job Object supervisor for trusted repository fixtures only. Reuse installed `leanprover/lean4:v4.35.0`, commit `eb6cafb7290e8bd5f2937522d8d804f58f02bafc`, Windows x64; validate executable/runtime/source fingerprints and canonical paths. Invoke the actual executable with `--trust=0 --threads=1 --json`, fixed cwd and SystemRoot-only environment. No Elan shim, shell, HTTP route or runtime installation. Proof fixtures use `prelude` and explicit `Init.Prelude`, `Init.Notation`, `Init.Tactics` imports to fit the unchanged 128 MiB job-memory limit; default `Init` is a controlled resource-failure fixture.

For the exact trusted theorem `theorem spike_add : (2 : Nat) + 3 = 5 := rfl`, versioned Rust results require validated source identity, expected declaration/statement evidence, exactly one statement check followed by one empty transitive axiom audit, no errors/warnings, successful process exit, unchanged limit readback and confirmed cleanup/pipe closure. Strictly parse the observed pinned Lean diagnostic schema; unknown/duplicate fields, malformed UTF-8/JSON, missing/trailing evidence or mismatched positions/paths fail closed. Only the private receipt plus actual supervised run can produce an adapter result; printed text alone is not a proof certificate. Reject `sorryAx` and used custom axioms. This empty-axiom policy is specific to SPIKE-03A, not future Mathlib proofs. Preserve distinct rejection, incomplete/untrusted, execution/toolchain/protocol failure, timeout, cancellation, resource-limit and cleanup-failure states.

The lifecycle-only fixed `--stdin` wait exposes no source-writing API and cannot produce `Verified`; its PID handshake establishes process creation, not Lean/proof readiness. Job Object memory/CPU measurements and cleanup evidence remain Windows-only. Mathlib compatibility, arbitrary source execution, LSP/Infoview, notebook scope, hostile-code isolation and other native platforms remain separate gates. See package README and LOG-2026-11-02-025 for actual verification and limitations.

- Manage toolchain versions through a pinned Lean environment, with Lake and Mathlib compatibility checked during provisioning.
- Support `lean` diagnostics during P0 and prove feasibility of language-server diagnostics/goals before approving Infoview-like UX for P1.
- **Unresolved scope model:** notebook-scoped logical Lean project vs isolated per-cell modules vs hybrid; investigate naming, ordering, imports, compilation and incremental checks in a spike.
- Mark a proof verified only against specific Lean/toolchain/environment and document revision; revisions invalidate previous verification status.
- Preserve actual error messages and locations; never infer proof validity from Python results or lack of UI errors.

### 6.4 Plot

- P0: 2D scalar functions, pan/zoom, one typed numeric parameter from Python.
- Plot expression parsing, evaluation bounds, singularities, nonfinite values, and performance must be tested. Don't evaluate notebook-provided expressions with unrestricted JavaScript `eval`.
- P1: interactive local slider, linked parameter refresh, error state, accessible labeling. Additional 3D/implicit/parametric plots are out of scope until separately approved.

## 7. Local persistence and portable files

- Durable local save must use an atomic-write strategy or transactional equivalent, with schema version checks before replacing saved content.
- Keep notebook source and graph metadata portable; store large assets separately with stable manifest/hash references.
- Maintain local revision history or recovery checkpoint/tombstone path by P1; undo alone is not a substitute for recoverable persistent state.
- The database indexes working copies, app preferences and sync queues; it should not become the sole undocumented storage format.
- Do not change a user's file format silently; provide explicit versioned migrations and an import-failure recovery path.
- Notebook import must validate schema and links; do not execute imported cells on load.

## 8. Identity and later cloud synchronization (P2)

- Guest local mode has a local identity, not a fake Google account.
- Google OAuth 2.0 / OpenID Connect is the **only** cloud sign-in route. Use a suitable flow for public/native clients (authorization code + PKCE and external/system browser where applicable); do not embed client secrets into distributed installers.
- Keep credentials/tokens out of notebook documents, logs, frontend-readable long-term storage, and repo. Store device credentials in an OS-secure store if needed.
- Signing in must not upload all local notebooks automatically; show explicit selection and destination/ownership behavior.
- For live collaboration, use document changes as synchronized source of truth; local execution runs remain actor/device-scoped. Publishing a run snapshot is a separate permissioned action.
- Permission checks apply server-side to notebook reads, writes, shares, events, and assets. Verify revoked access and sync edge cases.
- Conflict resolution must distinguish source text convergence from semantic graph validation, deletions, and file/assets. No universal last-write-wins guarantee.

## 9. Security and trust model

### Threats

Untrusted notebook source, malicious plotting expressions, local server requests from third-party websites, path traversal, code execution through dependency setup, hostile cloud collaborators, and denial of service by large outputs or infinite loops.

### Required controls

1. **Explicit execution consent:** imported/shared executable content is inert until the user runs/approves it; never run code on open, sync, or collaborator edit.
2. **Localhost agent access:** bind to loopback, check Origin/Host, block DNS rebinding patterns, require per-session auth for state-changing APIs, mitigate CSRF, and never enable permissive CORS to arbitrary origins.
3. **Least privilege:** process isolation where practical; protect filesystem paths and prevent notebook-controlled agent API calls from gaining elevated privileges. A local process is not automatically a strong sandbox.
4. **Resource limits:** wall-clock timeout, memory/CPU limits where supported, bounded logs/output size, cancellation and child-process cleanup.
5. **Dependency supply chain:** pin versions, integrity verification of downloaded runtimes/packages, safe updating, and fail-safe recovery from partial downloads.
6. **Document sanitization:** safely render Markdown/LaTeX, sanitize any HTML, validate file/asset refs and plot expression ASTs.
7. **Cloud controls (later):** OIDC state/nonce/PKCE, secure session handling, rate limits, server-side authorization, audit sensitive account actions, encrypted transport/storage.
8. **No sensitive log leakage:** redact tokens, notebook contents, secrets, personally identifiable information and private file paths when publishing diagnostics.

**Public-pilot gate:** commission explicit threat-model review of local agent and imported notebook execution; a simple subprocess timeout is insufficient to claim safe sandboxing.

## 10. Packaging, offline support, and updates

- Small bootstrap installer should communicate download size, required disk space, progress, and recovery options. Lean/Mathlib may be substantially larger than the installer.
- Runtime manager provisioned toolchains are pinned and reusable. Offline availability applies **after** provisioning and download of the required notebook dependencies; new packages may require connectivity.
- The UI and agent must not depend on live CDN fonts/scripts or cloud authentication to open local notebooks.
- Updates must preserve notebooks, environment manifests, and migration integrity. Incompatible toolchain updates must not silently modify previously validated proofs.
- Maintain Windows, Linux, macOS Intel and macOS Apple Silicon compatibility targets; validate and publish each native artifact separately. Release order and minimum versions require SPIKE-07 evidence. No mandatory container/VM runtime.

## 11. Quality attributes and verification

| Quality | Verification plan | Gate |
|---|---|---|
| Local offline reliability | Disable network after provisioning, create/edit/run/reopen workflow | P0/P1 |
| Data integrity | Crash during save, reload, verify source/edges; corrupt import tests | P1 |
| Graph correctness | Property-based/randomized edge insert/remove and DAG checks | P0 |
| Runtime correctness | Python stdout/error/cancel, Lean valid/invalid proof | P0 |
| Security baseline | Local agent loopback/origin/auth checks; no auto-run import | P0 before sharing test builds |
| Plot robustness | Nonfinite values, singularities, large input limits | P0/P1 |
| Accessibility | Keyboard navigation, diagnostics, labels, focus order | P1 pilot gate |
| Sync correctness | Offline diverging edit/merge, permission revocation, asset conflict | P2 |
| Collaboration | Two-user concurrent edit, actor run identity, output publishing permission | P2 |

**Performance:** Instrument time-to-first-cell, notebook open/save latency, 2D plot responsiveness, Python startup, Lean elaboration and RAM/disk footprint. Numeric targets require empirical baselines; none are declared met here.

## 12. Phase 0 spikes and expected evidence

1. **Agent/browser security:** demonstrate a minimal UI calling a loopback-bound authenticated agent; show forbidden origins cannot invoke execution.
2. **Python integration:** run controlled CPython script and capture stdout/stderr, error, cancel and scalar export.
3. **Lean integration:** provision pinned Lean+Mathlib; check valid/invalid proof offline, capture diagnostics; test LSP goals separately.
4. **Plot engine comparison:** render a 2D mathematical function with pan/zoom and consume a scalar from Python without arbitrary eval.
5. **Minimal notebook persistence:** round-trip 4 cells, source, order and edge IDs; verify invalid/cyclic graphs are rejected.
6. **Packaging experiment:** fresh-machine bootstrap to an offline working notebook on a nominated OS; record size and setup failures.

For each spike: capture exact environment versions, command(s), observed result, limitations, and a decision recommendation. Update `docs/LOGS/PROGRESS.md`. A spike passing is not equivalent to shipping a production feature.

## 13. Traceability map

| PRD requirement family | TRD section(s) |
|---|---|
| `NB-*`, `MD-*` | §§4, 7 |
| `PL-*` | §§4, 6.4 |
| `PY-*` | §§4–6.2, 9 |
| `LE-*` | §§4, 6.3, 10 |
| `GR-*` | §§4–5 |
| `LO-*` | §§2, 7, 9–10 |
| `CL-*` | §§2, 8–9 |

## 14. Open decisions / approval gate

- **DECIDED-T01:** Native compatibility targets are Windows, Linux, macOS Intel and macOS Apple Silicon (DEC-019). SPIKE-08B verification is Windows-only; release order/minimum versions remain open.
- **DECIDED-T02:** Rust is the local-agent implementation language. Validate its loopback HTTP transport, Python/Lean child-process orchestration, cancellation, lifecycle, permissions and packaging in Phase 0. Python remains the **mathematical execution runtime**, not the local-agent service language.
- **OPEN-T03:** Lean cell module/project scope and import semantics.
- **OPEN-T04:** Plot engine selection and minimum feature set.
- **OPEN-T05:** Editor and LSP transport implementation.
- **OPEN-T06:** Portable file extension, serialization and asset packaging.
- **OPEN-T07:** Managed environment lifecycle and resource isolation by OS.
- **OPEN-T08:** Collaboration protocol, sync metadata and cloud infrastructure (deferred until P2).

**Approval policy:** PRD and this TRD must be reviewed before project-wide architecture is fixed. Time-boxed isolated feasibility spikes can proceed with written assumptions. Detailed database schema must be specified in BSD; implementation ordering in IPD.

## 15. Documentation and agent conventions

- Requirements: `docs/PROJECT-rules-and-descriptions/PRD.md`.
- Technical proposal: `docs/PROJECT-rules-and-descriptions/TRD.md` (this file).
- Future user/app flows: `docs/PROJECT-rules-and-descriptions/AFD.md`.
- Future visual brief: `docs/PROJECT-rules-and-descriptions/DBD.md`.
- Future backend schemas: `docs/PROJECT-rules-and-descriptions/BSD.md`.
- Future implementation plan: `docs/PROJECT-rules-and-descriptions/IPD.md`.
- Mandatory working log: `docs/LOGS/PROGRESS.md`.
- Future detailed Codex rules: `docs/AGENT-rules/`; root `AGENTS.md` will provide discovery/routing for agent work.

Codex must read the PRD, relevant specifications and the current log before implementing; after completing a meaningful task, it must record actual outcomes and tests. No AI agent rules or third-party skills are installed as part of this documentation step.


## 16. Selected cloud persistence and BSD contract (P2)

Cloud persistence uses **Neon PostgreSQL + private Neon Object Storage**. The cloud REST/API layer owns authorization and scoped object access; neither the distributed desktop host nor localhost static UI receives Neon database connection strings or unrestricted object-storage credentials. Keep cloud object access behind server-authorized requests or short-lived scoped URLs, with staged uploads, checksum verification, idempotent sync operations and orphan cleanup. SQLite/local asset files remain authoritative for disconnected guest work. This is a platform selection, **not** a decision to use Neon Auth or Neon Functions, nor a change to explicit local execution. Schema, metadata and migration details are in `docs/PROJECT-rules-and-descriptions/BSD.md`; provider limits, region and pricing need validation.


## Monorepo and artifact boundaries (agreed)

Maintain **one repository with two separately distributed outputs**:

- **Desktop distribution:** bundle the small `apps/desktop/` Host Manager, the `apps/web/` localhost research UI, and the `apps/local-agent/` service. The launcher only controls local services, runtime provisioning, sanitized logs, and opening the browser. Guest, Google sign-in, notebook lists, local/cloud selection and editing remain in `apps/web/`.
- **Cloud distribution:** deploy `apps/server/` independently. It owns OAuth backend callbacks/session handling, REST API, Neon PostgreSQL, private Neon Object Storage, notebook sync, and later real-time transport. It **never** executes notebook Python or Lean jobs.
- **Shared libraries:** keep versioned notebook schema, cell engine, mathematical data formats and API contracts in `packages/`; do not import server secrets into client-facing packages. Explicit protocol/version compatibility is required.
- **Physical separation:** separate build artifacts and environment files. Neither the desktop binary nor the localhost browser bundle may contain Neon connection strings, S3 secret keys or Google client secrets.

These folder names are the **agreed initial repository layout**, subject to documented migration if Phase 0 proves a technical blocker; specific frameworks/runtime languages remain open.

**Cloud storage contract:** start with **one private Neon Object Storage bucket**, `notebook-assets` (configurable by `S3_BUCKET_NOTEBOOK_ASSETS`). Use object-key prefixes (`notebooks/{notebookId}/snapshots/`, `/assets/`, `/datasets/`, `/published-outputs/`). Prefixes do not grant authorization. All access must be validated against notebook membership in the cloud server, with short-lived scoped access where suitable. Bucket count can change when access or retention policies demonstrably require separation. For production, use separate Neon environments/branches and credentials; do not mix test objects with production assets.


## Rust local-agent implementation decision (2026-11-01)

The `apps/local-agent` service **MUST be implemented in Rust**. It owns the loopback HTTP boundary, local data access, execution orchestration and process lifecycle. It invokes CPython and Lean/Lake as separately managed runtimes. Do not replace Python cells with Rust or embed cloud secrets in local binaries. The desktop launcher remains a separate deliverable; the GUI framework and sandbox design still require feasibility checks.

### Gate B.2 preparation — D-03B-PROOF-001 pending approval

The opt-in mathlib-proof-spike feature adds only the fixed Square.lean proof and diagnostic binary. Source SHA-256 e427835d13ecaf7c077c49bcb437c140d8159f69ccee4fd5cdf0569452ce9adf binds the exact spike_square statement, ring1 proof and line-7 axiom audit. Reuse pinned Lean 4.35.0, Mathlib 56a005855ea17e0b0958f73ec801ae140b0a1679, existing artifact validation/LEAN_PATH and Job supervisor. No caller source/path/resource input or HTTP route.

Verified requires validated source/environment, a real supervised exit zero, matching limits, no stderr/errors/warnings, one strict JSON diagnostic auditing exactly spike_square, and confirmed cleanup/pipes. Accept only a duplicate-free subset of {propext, Classical.choice, Quot.sound}, including empty; reject sorryAx/custom axioms, missing/extra/truncated/malformed evidence. The fixed source plus successful checking binds the expected declaration and statement; no additional #check is inserted into the owner-specified fixture. Actual proof diagnostics are unobserved: the existing Lean-core schema is a fail-closed expectation, not verified Mathlib output compatibility.

A separate proof receipt/atomic consumed marker is required; the consumed import approval cannot substitute. Proposed one-attempt envelope: 5 GiB job memory, 30 s aggregate user CPU, 60 s wall, three processes, 65,536 bytes per stream, fresh 7 GiB physical and commit headroom each. Normal defaults unchanged. No proof receipt or real execution until explicit owner approval. Local receipts prevent accidental replay, not same-user tampering. See LOG-041 for verification and the pending decision.

### Gate B.3A performance assessment (2026-11-05)

B.1 fixed import and B.2 fixed theorem are verified in LOG-040/042. This supersedes earlier pending/blocked status prose above without changing historical evidence. Full SPIKE-03 (IPD table) still requires a real invalid Mathlib proof reporting error and explicit offline-after-setup evidence. Synthetic parser rejection and Lean-core negative tests do not establish the former; runs without provisioning traffic do not prove enforced offline operation. Gate B.3A adds performance analysis, not a new milestone-completion claim. Interactive editing/LSP, notebook state semantics, untrusted-source isolation and native non-Windows support remain separate, unverified work; they must not be silently added as already-approved SPIKE-03B acceptance gates.

Known costs: fixed import 2,162,032,640 bytes peak Job commit, 2.296875 s user CPU, 8.724 s observed creation-to-result; proof 2,163,814,400 bytes, 2.5625 s CPU, 40.978 s total including validation. These are different runs, not a controlled comparison. Do not subtract import time from proof total to estimate validation or tactic cost. User CPU is not elapsed time; job committed memory is not resident working set.

Source inspection shows proof::start validates before admission, then Child::spawn calls the fixed launch adapter and repeats validation. Each pass verifies installed runtime and 10,635 candidate files / 709 archive identities. Repeated hashing/disk access is a plausible latency contributor, not a measured dominant bottleneck. Source/path preparation, process creation, startup, polling, output and cleanup also contribute.

New diagnostic-only monotonic spans expose runtime-validation/base-environment, candidate validation, path/environment assembly, proof launch validation total, spawn including revalidation, child polling until exit/stop, and cleanup/pipe drain. Nested spans overlap and must not be summed. Drop reports partial elapsed intervals on early returns as well; timing is not completion evidence. Parent stderr timing does not enter child proof diagnostics and does not control limits. No new real measurements collected. Spawn residual includes creation-lock/OS setup; Lean startup/import/tactic work and polling overhead remain inseparable without a trusted readiness/progress protocol. Child interval starts after spawn returns, not at the OS creation instant. Timing output is small/fixed per run, not an unbounded queue.

| Lifecycle option | Benefits | Costs and constraints |
|---|---|---|
| New process per cell | Simple provenance, fresh state, existing per-job accounting and tree cancellation | Repeated imports/validation/startup; multi-cell context needs explicit source materialization; memory peak repeats |
| Persistent worker | Potential reuse of imported environment and warm state | Benefit unmeasured; long-lived memory/state, accumulated CPU, stale environments, cancellation can destroy session; crash needs replay; unsafe source remains unsafe |
| Managed hybrid | Retain short-lived supervised checks as reference; later bound worker lifetime to notebook/environment with explicit run records | Requires session invalidation, serial admission, recovery/replay and enforceable per-run accounting before persistence; not implemented |

Recommendation: hybrid as a proposed destination, starting with the existing short-lived supervisor and explicit environment/run lifecycle. Do not adopt a permanent daemon or validation cache yet. Future workers must restart on dependency/toolchain change, uncertain cleanup or failed cancellation; partition notebook state and retain only trusted reconstruction data. All options can be local/offline once artifacts are provisioned. Persistence does not confer source isolation: notebook Lean may access filesystem/network through runtime features. Job Objects do not remove those privileges.

Resource strategy: preserve named closed Lean-core profile (128 MiB / 2 CPU s / 5 wall s), and keep the current Mathlib 5 GiB / 30 CPU s / 60 wall s as an exceptional diagnostic profile, not a proven sustainable default. Both successful Mathlib runs exceeded 2 GiB job commit and two CPU seconds; measured import elapsed exceeded five seconds. Thus current normal limits cannot be assumed adequate. Future Mathlib/session profiles need separate owner approval and capacity/concurrency admission. A session requires both a finite lifetime budget and per-request enforcement; lifetime cumulative Job CPU cannot simply be relabeled per-cell CPU. Per-request deltas are observations, not hard resettable limits. Keep OS memory/process containment, wall watchdogs and kill-on-close independent of UI controls; no public numeric limits.

Exactly one next proposed implementation slice: **B.3B trusted environment/run lifecycle contract**, no real Lean execution. Define a private environment identity (toolchain + manifest + candidate generation), explicit validate/ready/busy/invalidated/closed states, and per-run source/environment provenance around the current supervisor. Continue full validation; do not cache hashes or bypass either pass in this slice. Acceptance: synthetic tests prove changed environment invalidates admission, only ready state admits one request, cancellation/unknown cleanup prevents reuse, crash closes the session, and results retain exact source/environment identity. No persistent process, arbitrary source, new resource profile or HTTP route. This prepares notebook lifecycle semantics without another artificial proof demonstration. Owner decision: approve this bounded contract slice; persistence/real workload profiling/isolation each remain separate decisions.

### B.3B trusted lifecycle contract (2026-11-05)

Implemented privately in lean_spike/lifecycle.rs under mathlib-proof-spike, deliberately not wired to live execution. Scoped dead-code allowance documents this prepared contract; no supervisor/approval/proof behavior changes. It is bookkeeping, not another process manager.

Identity associates Lean toolchain/commit, downstream dependency-manifest SHA-256, runtime-manifest SHA-256, candidate receipt-manifest SHA-256, fixed source SHA-256 and closed resource-profile identity. The fixed constructor reuses LOG-040/042 identities and current lean-spike-manifest hash 42590b9cef70fda0ed3951887fd5f0e82a0e575b3f32ff1fdb5aa80fcd6438cc; it performs no filesystem validation or caching. Identity alone is not evidence of present artifact validity or an unconsumed resource approval.

| From | Event | To |
|---|---|---|
| Unvalidated / Invalidated, no active run | Begin validation | Validating, unique validation token |
| Validating | Exact current token succeeds / fails | Ready / Invalidated |
| Ready | Matching identity/source admission | Busy, unique request token |
| Any non-Closed | Environment changes | Invalidated; retain active origin for cleanup attribution |
| Busy | Exact run completes normally, cleanup and continuity confirmed | Ready |
| Busy / Invalidated with active run | Confirmed cancellation/timeout/resource stop or changed environment completion | Invalidated; validation required |
| Busy / Invalidated with active run | Crash, supervisor failure or uncertain cleanup | Closed |
| Any | Explicit close | Closed (idempotent) |

All other transitions reject. Closed is terminal; a new independently validated instance is required. Revalidation while an invalidated run is outstanding is forbidden. Stale validation tokens cannot restore Ready, including after identity changes back. Foreign/duplicate/inconsistent results are rejected; an observed current-environment mismatch invalidates admission, preserving the outstanding request until reconciled. A matching completion after an identity change records the original environment and never transfers results to the new environment.

A single Mutex serializes state transitions; no validation/process/IO callbacks run under it. Process-local nonwrapping atomic IDs identify validations/runs, not PIDs. IDs are unique within this process only; no cross-restart persistence or authenticated token claim. Poisoned locks reject all operations. Typed provenance retains request ID, origin environment/source, completion classification and cleanup confirmation. Completed (even exit zero) is execution metadata, not Verified; the existing proof adapter remains sole mathematical acceptance path. Trusted future orchestration must distinguish normal nonzero exit from actual crash and supply observed cleanup; the model cannot independently establish OS facts. Explicit close does not kill a process.

No runtime admission wiring, approval reuse, validation shortcut, numeric resource API, HTTP, persistent worker, source execution, default-budget or platform-isolation change. Exactly one proposed next slice: B.3C synthetic orchestration bridge connecting full-validator, approval and supervisor-outcome interfaces to this model through test doubles only. Acceptance: preserve order of independent validation/approval/resource gates, roll back failed spawn without Ready on unknown cleanup, carry exact provenance, and never allow model Ready to bypass a gate. No real Lean or persistent process; owner approval required.

### B.3C synthetic orchestration contract (2026-11-06)

Implemented and synthetically verified (LOG-045); supersedes the preceding pending B.3C proposal. Private `lifecycle::orchestration` inherits the `mathlib-proof-spike` gate. Only tests implement its effects interface; it has no live backend.

- Require Ready, then full trusted-environment validation, capacity admission, approval inspection matching environment/resource profile, atomic lifecycle admission, one-use consumption, synthetic launch, and exact report acceptance. Ready never bypasses independent gates. No lifecycle mutex is held across effects.
- Failed prerequisites produce zero simulated consumptions/launches. Validation mismatch invalidates; capacity/approval denial leaves Ready retryable. Admission makes Busy. Consumption failure closes conservatively; consumed authorization is never refunded after spawn failure. A pending guard closes bookkeeping on an error/unwind after admission; it does not clean OS processes.
- Exact run, fixture and environment provenance is required. Foreign, stale, mismatched or duplicate reports reject and close. Confirmed normal completion (including nonzero exit) can return Ready; cancellation, timeout or resource stop with confirmed cleanup invalidates; crash, supervisor failure or unconfirmed cleanup closes. These are execution outcomes, never mathematical Verified results.
- Barrier-controlled tests demonstrate one admission per busy environment and one synthetic atomic consumption across competing environments. Real receipt atomicity, fresh filesystem validation, host admission, native precreation checks and actual process cleanup remain obligations of future live wiring, not claims established by mocks.

No real approval consumption, runtime execution, validation caching, persistent process, resource-policy change, public API or HTTP route. Proposed next milestone B.3D: private read-only preflight wiring for the existing fixed proof path, using fresh validation, host admission and non-consuming approval inspection with denial tests. Preserve the existing live guarded path; no consume/launch in this slice. Separate owner scope approval required.
### B.3D read-only trusted preflight (2026-11-06)

Implemented privately under `mathlib-proof-spike` (LOG-046). `lifecycle::preflight` returns separate environment, physical/commit capacity, approval-inspection and lifecycle-eligibility observations. Native validation reuses the complete fixed proof preparation (pinned runtime, manifests, extracted candidate, source and search paths), discards LaunchSpec, and never creates a child. No caller-provided paths, source, budgets or cached validation. Lifecycle Ready is checked independently and is never established or mutated by preflight.

Approval inspection shares the bounded strict receipt parser with consumption, checks for any consumed marker before and after reading, and returns no Permit. Missing, malformed, mismatched and consumed receipts deny. The existing live guard independently reads and atomically creates its marker; inspection never calls it or modifies receipts. Historical CPU/proof approvals remain consumed. Capacity reuses GetPerformanceInfo and the unchanged independent 7 GiB physical/commit requirements.

A successful first environment check is repeated after capacity/approval inspection, with exact identity continuity required; an initial failure is never retried into success. Failed/missing/changed inputs deny environment validation; other IO kinds are retained. Existing validators use coarse `io::ErrorKind::Other` for identity and some internal validation failures; those conservatively report invalid/changed, not a precise forensic diagnosis. No observation is permission, a reservation, a mathematical result or an execution token. Two full scans detect persistent changes, not same-user change-and-restore attacks or changes after return. Future execution must repeat all validation, capacity, authorization, native precreation checks and actual proof checking. Private test-only entry exercises real read-only validation; no operator CLI or HTTP endpoint added.
### B.3E fixed cell run ownership (2026-11-06)

LOG-048 implements the approved LOG-047 repair privately under `mathlib-proof-spike`. One `spike-square` cell has a process-local revision generation bound to the exact fixed source hash and pinned Environment, including the closed resource-profile identity. Revision advancement supports only the same trusted fixture; arbitrary editing remains unsupported. A record is current only for the exact originating cell/revision/environment.

A non-Clone BoundRun admits the lifecycle request, captures the immutable cell/request before invoking the unchanged guarded proof start, and owns that actual ProofRun. It accepts neither a supplied run nor a public Result/Outcome. Completion consumes the handle, obtains an opaque Checked envelope from the owned run's existing verifier, checks consistency, and commits matching lifecycle provenance once. No conversion from the informational public DTO to Checked exists. The record retains the envelope, all existing proof-status distinctions, permitted verified axioms, bounded diagnostics and available Outcome measurements, plus exact originating cell and request. No new proof parser or proof criterion replaces the existing classifier.

Foreign/stale cell, revision, source hash, environment, profile or request identity rejects. Duplicate completion is prevented by ownership and lifecycle admission. Verified requires successful actual adapter classification and confirmed cleanup/pipe closure; cleanup-failure records remain failures. A failed start or abandoned/pending completion closes bookkeeping; abandonment requests cancellation through the owned run, but does not claim termination or cleanup. The existing supervisor remains the sole cleanup owner and must be retained/shut down by its caller. No preflight evidence or Ready state replaces real start gates; historical receipts remain consumed.

No CLI/HTTP caller is wired to this private path. Synthetic consistency tests return no trusted record or mathematical certificate; compilation and ownership establish the interface boundary, while new end-to-end execution remains unverified and unauthorized. Process-local IDs are not persistent notebook identities, filesystem replacement races are not solved, and child-only wall duration is not invented when unavailable.
### Notebook Shell V0 provisional frontend (2026-11-06)

With no prior frontend scaffold, apps/web uses pinned React 19, Vite 7 and TypeScript 5 for this bounded localhost Markdown slice. This provisionally exercises ADR-002; it is not final approval of Vite over Next.js. Benefits are a small static client and no server-side framework requirement; deployment, offline asset delivery and desktop packaging remain unresolved. Plain CSS follows document-first workspace guidance; no Tailwind migration is implied.

IndexedDB database research-notebooks version 1 stores versioned notebook records with stable notebook/cell IDs, timestamps, ordered Markdown cells and optimistic revision. A readwrite transaction compares the expected revision before replacing a record; conflicts preserve the editor draft. Unsupported records remain stored but hidden. This browser-local experiment is the owner-authorized exception for Shell V0, not a replacement for the planned SQLite local runtime layer. Storage is origin/profile-bound and not a filesystem backup. React Markdown skips raw HTML and filters URL protocols; no execution API exists. Local reload needs the server; offline asset caching is not implemented.

### Collaboration Architecture V1 — UI Lab (2026-11-12)

Owner-approved development topology: the product repository remains authoritative; a separate sibling `mathematician-notebook-ui-lab` hosts actual shared React/Vite presentation with clearly labeled in-memory fixtures. AI Studio owns visual implementation/QA; Codex owns application state, storage, contracts, security, backend/runtime and integration. This is contributor tooling, not product cloud collaboration or a third distributed application. No portal or account-flow change is implemented or decided by this task; future portal placement still requires reconciliation with existing localhost boundaries.

`apps/web/src/main.tsx` composes `application/useNotebookController.tsx` with `ui/NotebookWorkspace.tsx` using readonly `contracts/notebook-view.ts` props/callbacks. The application owns save/revision/conflict/unsaved navigation/theme behavior and injects `SafeMarkdown`; UI code does not access persistence or execution. The lab exports only this view, CSS/fonts, protected props and a simulation harness. No trusted proof records or runtime clients are exported.

`tools/ui-lab/sync-manifest.json` defines nine exact approved mappings (one TSX, two CSS, six WOFF2), protected paths and contract version 1. Bootstrap refuses existing/unsafe output and preserves font notices. A trusted baseline pins every exported file; Git source identity, strict file set/types, no links/traversal/deletions and product hash checks gate import. UI journal edits are explicit lab-only changes. New files/dependencies/contracts require a coordinated reviewed refresh; there is no bidirectional mirror. Path checks are not hostile-code isolation; imported React/CSS needs review and unprivileged tests.

Manual trusted product workflow reads lab main, validates without executing lab scripts, publishes only permitted blobs/provenance to a dedicated integration branch and opens/updates a PR. Repository-scoped GitHub App tokens separate source-read from product-write; no main push, forced overwrite, auto-merge or `pull_request_target`. Secret-free frontend CI runs separately. Remote configuration and real PR/CI remain owner setup, not locally verified operation. See `tools/ui-lab/README.md` for credential settings, commands, baseline/conflict recovery and controlled reverse refresh; LOG-052 records local evidence. No normal runtime/security budget changes.

### Mathematical Typesetting V0 (2026-11-13)

PRD MD-02 is implemented inside the trusted application SafeMarkdown renderer using pinned remark-math/rehype-katex/KaTeX; the renderMarkdown callback is unchanged. Raw HTML disabled, safe URLs retained, automatic Markdown images replaced with text, KaTeX trust:false/maxExpand:200/maxSize:20. Invalid math yields escaped readable fallback, not a certificate. Literal code fences remain code. Standard CSS/fonts are Vite-local assets. See apps/web/README.md for dollar/currency syntax and boundedness limitations. UI-owned files and storage/runtime policies remain untouched; UI Lab simulation parity is separate work.

### Headless Notebook Backup V0 (2026-11-13)

Owner-approved engineering service provides validated version-1 JSON library export, write-free import preparation and explicit atomic copy commit. Existing IndexedDB schema and revision save path remain; add-only batch import initializes revision 1 with fresh notebook/cell UUIDs. Unsupported records make full export fail. Exact-key validation, bounded inputs and inert Markdown precede writes. See apps/web/BACKUP.md for format, limits, API, concurrent changes, transaction/crash semantics and future confirmation UI requirements. No presentation props, import buttons, renderer, runtime or cloud changes.

### UI-005 controller integration (2026-11-13)

Existing notebooks open in reading mode. One editor at a time; opening another preserves the preceding draft without Save. Edit selected opens selected/first cell and Preview all closes editors; empty action no-ops. Owner explicitly approved this replacement for bulk editing. Existing v1 props suffice; rendering, persistence, backup and runtime boundaries unchanged. UI005 nonvisual toolbar event-order repair is proposed in the reviewed lab patch, not directly imported. See tools/ui-lab/RECOVERY-UI005.md for exact pins and engineering-first → protected lab refresh → existing sync PR publication order. Developer drawer deferred to avoid an additional baseline migration.

### Current integration status and readiness audit (2026-11-14)

Main 62659eb includes engineering PR #5 and UI-005 presentation PR #6; the final UI-005 paragraph's proposed-patch status is now superseded. Rendering/controller behavior is merged and freshly checked. Earlier historical pending import/proof prose is superseded by LOG-040/042, with approvals consumed; none authorizes repetition. The default HTTP service remains a harmless diagnostic, not the illustrative §6.1 runtime API. Notebook cell schema is still Markdown-only, storage is provisional IndexedDB, and B.3's private proof binding has no live notebook caller.

LOG-058 and docs/LOGS/RUNTIME-READINESS-2026-11-14.md document the current checkout-byte identity failure, measured versus historical evidence, missing transport/bootstrap/result boundaries and proposed minimal typed status/run contracts. These are planning artifacts, not an approved API or resource-profile change. Preserve exact source/manifest acceptance and historical receipts; proposed RUNTIME-REPRO-01 must establish deterministic pinned bytes before further mathematical integration. Windows Job Objects still do not isolate hostile filesystem/network access. No runtime execution or security architecture changed in this audit.

**RUNTIME-REPRO-01 completion (2026-11-14, LOG-059):** The audit's checkout defect is repaired in the engineering branch. Package/nested Git attributes preserve LF trusted fixtures and the two manifests' original opaque byte representations; no runtime normalization or alternate accepted identity is introduced. The offline checker verifies four pinned inputs, existing Rust pin references and ten manifest-pinned core fixtures. Windows clean index/checkout tests cover `core.autocrlf=true/false/input`, including tampering and missing-attribute rejection. Exact hashes and safe non-executing verification commands are in `apps/local-agent/README.md`. Both original proof identity tests now pass. Toolchain pins, approval guards/consumed receipts, execution limits and production code remain unchanged. This establishes byte reproducibility only, not a new proof, execution authorization, installed runtime validation or cross-platform support.


### HOST-01A diagnostic readiness (2026-11-15)

LOG-061 records the authorized read-only status operation: exact text/plain body status on existing protected POST /probe, capped typed JSON with protocol/package version, independent session ID, running lifecycle and probe/status capabilities only. All Host/Origin/capability and resource checks remain; no runtime readiness, new subprocess path or UI integration. Existing probe behavior and Windows supervisor contracts are preserved. The already pinned Serde dependencies now support default-build status serialization. BACKUP-UI-01 is merged through PR #10 in main d257f85; its implementation and UI-006 are unchanged by HOST-01A.

**Historical HOST-01B proposal (superseded by the approved implementation record below):** apps/local-agent/README.md originally proposed stable same-origin local asset/service hosting, explicit IndexedDB origin transition where required, trusted local one-use pairing ceremony, memory-only credentials, rotation on restart and bounded read-only retries. Current random port/Vite cross-origin/diagnostic handoff cannot be called production bootstrap. Stable-port choice, first-session trust/credential UI, same-user impersonation assumptions and migration UX must be reviewed before implementing it. No launcher, integration, new proof execution or Phase 0 completion is authorized by this proposal.


### HOST-01B decision proposal (2026-11-15; historical)

HOST-01A is merged in main 83692d8 (PR #11). [HOST-01B decision memo](HOST-01B-DECISION.md) is the current recommendation, superseding the tentative README secret-entry proposal: one stable Rust-hosted notebook origin at http://127.0.0.1:5173; exclusive Windows bind; public-code comparison and explicit native console approval; one-use private claim; memory-only expiring/revocable single session. Exact routes, bounds, client state, static bundle policy, file plan and acceptance matrix are specified there. This introduces a proposed authorization/bootstrap boundary requiring owner approval, not an extension already authorized by HOST-01A.

Same-origin/profile IndexedDB is retained without schema changes; other origins require explicit BACKUP-UI-01 copy migration. Host/Origin checks cannot authenticate a malicious local replacement after exit; trusted-machine assumptions and stable-origin exposure need explicit owner acceptance. No launcher, application or runtime change was made in this architecture review. LOG-062 records documentation-only evidence. Owner approval of the complete memo precedes the single bounded implementation task in its final section; fallback remains the separate HOST-01A diagnostic demonstration.

### HOST-01B approved Windows diagnostic implementation (2026-11-15)

The owner approved HOST-01B-DECISION.md §9 as a package, including trusted-machine and listener-replacement risk. The notebook-host feature now serves a verified executable-relative build at exactly 127.0.0.1:5173 with SO_EXCLUSIVEADDRUSE/readback and no fallback. Native console approval of a 32-character public request code precedes one-use claiming; secrets remain memory-only. Pairing is capped at 60 seconds, sessions at ten minutes absolute; strict Host/Origin/fetch-metadata/capability checks and original bounded HTTP limits apply. No new mathematical execution route or runtime budget is introduced.

Application-owned controls require authenticated status before Connected, distinguish Close from Cancel, clear stale/revoked authority, and report unconfirmed revocation. UI-007A is a reference only; synchronized UI contracts/styles remain unchanged. The fixed built assets retain CSP, including an exact theme-script hash and local external font files. Same-origin schema-1 IndexedDB continuity and explicit other-origin backup-copy migration are verified without changing persistence/backup implementations.

LOG-063 records 34 notebook-host/loopback tests, 21 default tests, 36 fixed-Rust lifecycle tests, 56 frontend unit tests, five real-host browser scenarios, 19 existing browser regressions and seven default Edge smoke groups. All-feature Clippy compiles only. Actual BFCache reuse, other operating systems/browser engines, signed delivery, hostile same-user protection and server-stopped offline reload remain unverified/outside scope. Review the engineering diff before merge; no automatic commit, push, PR, deployment or mathematical execution is authorized. Full Phase 0 remains incomplete.
