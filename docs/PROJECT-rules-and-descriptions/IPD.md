# Implementation Plan Documentation (IPD)

**Product:** Mathematical Research Notebook (working title)  
**Document version:** 0.1.17 — RUNTIME-REPRO-01 verified; remaining prototype plan draft
**Date:** 2026-11-14
**Status:** Proposed delivery plan; planning is not implementation or approval to deploy  
**Canonical path:** `docs/PROJECT-rules-and-descriptions/IPD.md`  
**Progress journal:** `docs/LOGS/PROGRESS.md`

> **Document boundary:** PRD owns product outcomes, TRD technical constraints, AFD user journeys, DBD UX/design, BSD persistence contracts. This IPD owns work sequencing, dependencies, deliverables, gates, verification, and Codex task granularity. If a requirement conflicts across documents, stop and log the conflict rather than quietly inventing a resolution. No application code, deployment, schema migration, or security test is claimed completed by this plan.

## 1. Mission, scope, and nonnegotiable invariants

Deliver a **local-first mathematical research notebook** for research writing with Markdown/LaTeX, interactive plotting, Python computation, and Lean 4 proof checking. The installed desktop **Local Host Manager** is a *small service control panel* (start/stop, health, safe logs, runtime setup, open browser). The `localhost` **web UI** owns guest entry, Google sign-in, local/cloud notebook library, notebook editing, document/canvas views, and cloud actions. The separately deployed **Cloud API/server** handles authenticated cloud storage, sync, sharing, and later real-time collaboration. The cloud **does not execute notebooks**.

Immutable product invariants for all phases:

1. Offline guest usage and Python/Lean execution must work after first-time runtime provisioning; the cloud must never become a local research dependency.
2. New notebooks default to Document view. Canvas is a second view of the *same* cell IDs and content, not a second document.
3. Four cell types: Markdown/LaTeX, Plot, Python, Lean 4; plotting uses Desmos/GeoGebra as UX references, not a feature-parity commitment.
4. Only explicit directed `data` edges affect execution/staleness, and cycles are rejected; `reference` relations may be bidirectional without implying execution.
5. Editing a parent marks dependent results stale; executing code is always a **manual user action**. A missing parent preserves the child and shows a recoverable error. Never cascade-delete dependent research content by default.
6. Local execution runs are device/actor-owned. Cloud collaboration does not make a collaborator's output universally authoritative.
7. No execution merely from opening, import, sync, collaborator edits, or ghost-cell recommendations. Imported code is untrusted.
8. Cloud login is **Google only**; no email/password registration. Guest mode remains fully functional locally.
9. Local data: SQLite + local assets; cloud data: Neon PostgreSQL + private Neon Object Storage (subject to operational validation). No Neon credentials shipped to clients.
10. Record meaningful work, decisions, tested outcomes, and next actions in `docs/LOGS/PROGRESS.md`.

## 2. Delivery structure and ownership

| Deliverable | Included | Not included |
|---|---|---|
| Desktop Local Host Manager | Install/bootstrap; start/stop local services; status; sanitized diagnostic logs; open localhost notebook | Google login, notebook list, editing, cloud selection |
| Localhost Notebook UI | Guest; notebook library; four cell editors; manual execution; document/canvas; cloud sign-in/sync UI later | Direct Neon database/storage credentials; remote execution |
| Local Agent / runtime | Loopback service, execution orchestration, environment manager, file access, local persistence | Public network exposure; executing untrusted imports automatically |
| Cloud Server (P2) | Google identity session, REST, permissions, sync, Neon persistence, signed asset access; later real-time transport | Executing Python or Lean for user notebooks |

**Ownership:** Product owner approves scope and open decisions; Codex implements *approved and bounded tasks*, records evidence, and surfaces unresolved trade-offs. Contributors review security and cross-document changes. Infrastructure selection not already agreed requires comparative evidence and a decision log.

## 3. Phase and priority terminology

Use the product phase labels from PRD as authoritative:

- **Phase 0 / feasibility:** disposable spikes with reproducible evidence; not a shippable feature.
- **Phase 1 / P0 local prototype:** four cells, document workflow, local save/reopen, explicit basic dependency, no cloud blocker.
- **Phase 2 / P1 local-first alpha:** polished installer/control panel, offline reliability, canvas, typed-port refinement, ghost suggestions and proof UX.
- **Phase 3 / P2 cloud and collaboration beta:** Google account, Neon sync, offline reconciliation, permissions, real-time co-editing, actor-tagged runs.
- **Phase 4 / P3 research expansion:** richer plots, interoperable mathematical objects, portability and research extensions.

**Critical dependency:** Cloud and collaboration must not block acceptance of local research features. Alpha UI may show disabled cloud entry points only when clearly labelled; do not invent mock functionality.

## 4. Work breakdown and dependency graph

```mermaid
flowchart TD
    A[Phase 0: feasibility spikes] --> B[Phase 1: local notebook kernel]
    B --> C[Document UI and 4 cells]
    B --> D[Local persistence and graph rules]
    C --> E[Reference research workflow]
    D --> E
    E --> F[Phase 2: local-first alpha]
    F --> G[Desktop installer and runtime manager]
    F --> H[Canvas and ghost cells]
    G --> I[Offline recovery and quality gate]
    H --> I
    I --> J[Phase 3: cloud sync and auth]
    J --> K[Offline conflict handling]
    K --> L[Realtime collaboration beta]
    L --> M[Community pilot and Phase 4 backlog]
```

**Order can change only with recorded rationale** and without bypassing prerequisite test gates. Implement the minimum vertical slice before building a general mathematical interchange layer.

## 5. Phase 0 — Feasibility spikes (must precede foundation lock-in)

Every spike requires a short report with exact commands, version/OS, inputs, actual output, failure cases, risk, decision recommendation and reproduction instructions. Do **not** claim a pass from screenshots or mock UI only.

| ID | Spike | Required demonstration | Gate/evidence |
|---|---|---|---|
| SPIKE-01 | Loopback/local agent security | Browser can call agent; cross-origin attempt cannot invoke execution; bind loopback only | Passing authorized and failing unauthorized requests, logs without secrets |
| SPIKE-02 | Native Python runtime | CPython executes math, captures stdout/stderr/errors; cancel and timeout work; typed scalar export | Automated smoke tests and cancellation evidence |
| SPIKE-03 | Lean 4 + Mathlib | Pinned toolchain; valid proof succeeds, invalid proof reports error, operates offline after setup | Recorded toolchain versions, diagnostics, and offline test |
| SPIKE-04 | Lean editor UX | Language server responds with diagnostics/proof goals via proposed transport | Live editor integration demonstration, documented limits |
| SPIKE-05 | Plot engine shortlist | 2D plot + pan/zoom + parameter input from typed Python result, without unsafe arbitrary JS evaluation | Benchmark usability, expression safety, bundle size |
| SPIKE-06 | Notebook serialization | Four cell sources/order, stable IDs, edge round-trip; reject cyclic graph | Golden fixture + round-trip/corruption tests |
| SPIKE-07 | Packaging and offline | Fresh-machine bootstrap, local launcher path and download/cache of Python/Lean/Mathlib on target OS | Setup log, disk/network footprint, offline regression |
| SPIKE-08 | Rust local-agent feasibility | Implement a minimal Rust loopback service and validate Python/Lean subprocess lifecycle, cancellation, stdout/stderr, safe path handling and Windows MSVC packaging | Reproducible integration smoke tests, security boundary checks and documented limitations; Rust is already approved |

### Approved first work unit: SPIKE-08A (2026-11-01)

Implement only the Rust loopback service and request-authorization foundation of SPIKE-08. This precedes SPIKE-01/02/03 integration and supplies partial boundary evidence to SPIKE-01. Windows MSVC is the experiment platform, not a decision on distribution OS support. A single Cargo package in the existing `apps/local-agent` is experiment setup, not CORE-001 monorepo scaffolding.

Acceptance: bind exclusively to `127.0.0.1`, default port zero; derive exact Host/Origin from the actual bound address; generate a cryptographically secure process-session capability retained only in memory; validate Host, Origin and capability before a harmless protected handler; reject missing/null/malformed/unapproved Origins; bound request bodies, connection/request duration and concurrency. Automated real-socket negative tests must prove zero protected invocations for rejected requests, including cross-origin, DNS-rebinding-style Host, oversized input, old sessions and malformed input. Verify shutdown and browser behavior where available. Opening a diagnostic fixture must not invoke protected operations. No capability in URLs, arguments, application logs or persistent browser storage. Any in-memory diagnostic capability exchange is explicitly not production authentication.

Required verification: formatting, Clippy, unit/integration tests, release build, browser smoke when available, and a factual PROGRESS entry. Rust HTTP dependencies remain provisional and narrowly scoped. No Python/Lean execution, filesystem API, notebook model, database, launcher, cloud work or unrelated scaffolding. SPIKE-08A completion does not complete SPIKE-01, SPIKE-08, runtime security or Phase 0. Subsequent bounded runtime work requires its own task scope.

### Approved next work unit: SPIKE-08B

**Approved SPIKE-08B (2026-11-01):** Following accepted SPIKE-08A, implement an opt-in Windows diagnostic supervisor and fixed compiled Rust worker. No HTTP execution route, Python/Lean, shell, arbitrary command/path, cloud or persistence. Use creation-time Job Object assignment, explicit handle inheritance, kill-on-close, bounded output/concurrency/deadlines, resource queries and controlled limit fixtures. Verify descendant cleanup, supervisor failure and enclosing-job compatibility; fail closed on unsupported containment. Job Objects are process management, not a hostile-code sandbox. Completion of this slice does not complete SPIKE-01, SPIKE-08 or Phase 0.

**Native-first amendment (2026-11-02, DEC-019):** Preserve a portable supervisor contract and conditional OS modules. Windows Job Objects are the only implementation in SPIKE-08B. Linux/macOS supervisors require separate implementation and verification; do not add placeholders. Future native distributions target Windows, Linux, macOS Intel and Apple Silicon, each built and tested separately. Docker/Podman/WSL2/VMs are not installation or execution prerequisites; managed Python/Lean toolchains are shipped or provisioned by guided setup. Development/CI Docker use remains optional. See TRD §6.0.

**Verification for SPIKE-08B:** Fixed worker startup/failure; bounded dual-stream output; normal/nonzero exits; cancel/timeout; two concurrent runs with excess rejection; recovery; graceful shutdown; root exits before descendants; actual queried memory/process/user-CPU limits and controlled violation fixtures; explicit handle/environment inheritance; compatible and incompatible enclosing jobs; supervisor termination both before resume and with a ready descendant tree. Cleanup requested is not cleanup confirmed. Retain the full SPIKE-08A suite and browser smoke. Normal builds exclude diagnostic binaries; no claim of production packaging or isolation.

**Sequencing:** Accepted SPIKE-08B precedes the approved fixed CPython SPIKE-02A below. Following accepted SPIKE-02A, the owner approved SPIKE-03A's fixed native Lean experiment. Validate toolchain identity, actual proof diagnostics and unchanged Job Object limits before completing integration. No HTTP or arbitrary notebook execution is implied; SPIKE-01 production bootstrap and untrusted-code threat modeling remain separate gates.

**SPIKE-03B adaptive diagnostic sequencing (2026-11-05):** Owner adopts workflow.md §10 in place of separately authored gate prompts. Recover evidence and propose the next exact sub-execution; stop for explicit resource approval. Owner-approved D-03B-CPU-001 groups private CPU policy/one-use guard implementation, validation/regressions and one fixed import attempt at 5 GiB / 30-second user CPU / 60-second wall. Implementation and tests pass; execution is blocked before invocation by insufficient available physical RAM (LOG-039). The one approved attempt remains unconsumed. Recheck capacity after owner-directed host relief, without reprovisioning or repeating successful checks unless source/environment changes warrant them. Guard tests must prove missing/mismatched/consumed approval prevents launch; default limits and prior adapters remain unchanged. No further import until approval plus execution-path enforcement; no Mathlib theorem, provisioning or general approval framework.
**SPIKE-03B Gate B.1c (2026-11-04):** Owner-approved single import at 5 GiB / 60-second wall / two-second user CPU performed after capacity/identity checks. It terminated with CPU-quota evidence, confirmed cleanup and no successful import (LOG-037). Private diagnostic wall policy and regression checks completed; next is a separately approved bounded CPU-feasibility decision. No retry, CPU increase, sustainable product budget or Gate B.2 theorem is authorized by this gate.

**SPIKE-03B Gate B.1b (2026-11-04):** Conditional single 5 GiB diagnostic policy implemented and regression-tested. Host physical-memory capacity preflight failed; zero import attempts, no new runtime measurement or loadability evidence (LOG-035). Execution remains blocked. Safest next step is owner-directed reduction of concurrent memory usage, then an explicitly resumed capacity check before considering the still-unperformed fixed attempt. Do not change pagefile/global configuration, infer demand from the ceiling, or proceed to Gate B.2 proofs.

**SPIKE-03B Gate B.1a (2026-11-03):** The owner-approved single release-mode 512 MiB diagnostic attempt has been executed, with original non-memory limits and normal 128 MiB behavior preserved. The import failed; cleanup and pipe closure were confirmed (LOG-034). The bounded probe/report is complete, while import feasibility remains blocked. Next is an owner resource-budget decision before any further import attempt. No automatic escalation or Gate B.2 theorem execution is authorized.

**SPIKE-03B sequencing (2026-11-03):** Accepted provisioning Gates A.3–A.5b established metadata, retrieval and extraction evidence only (LOG-029–032). Owner-approved Gate B.1 adds a fixed, feature-gated import-only adapter with validated explicit candidate/core library paths and unchanged Job Object limits. The single import attempt failed the memory gate with confirmed cleanup (LOG-033); B.1 is blocked, not complete. Next is a separately approved bounded resource-feasibility probe. Gate B.2 fixed mathematical proof checking remains unauthorized until import feasibility succeeds. Preserve the approved future foundational axiom ceiling `{propext, Classical.choice, Quot.sound}`; no axiom policy is exercised by an import-only result.

**Approved SPIKE-03A (2026-11-02):** Reuse installed Lean `leanprover/lean4:v4.35.0` and the existing supervisor under opt-in `lean-spike`. Lean core only, exact fixed theorem `theorem spike_add : (2 : Nat) + 3 = 5 := rfl`, explicit minimal imports, `--trust=0 --threads=1 --json`. Pin source/runtime fingerprints and validate strict observed statement/axiom diagnostics, real process outcome and cleanup together. Test invalid proof, sorry/admit/incomplete goals, used custom axiom, syntax/import failures, forged/malformed evidence, missing/mismatched toolchain, resource failure, timeout/cancel/recovery. Preserve limits, loopback security, Python/Rust lifecycle behavior, release/browser smoke and default artifact exclusion. No Mathlib download, arbitrary source, HTTP execution, second process manager or broader product scaffolding. Core-only evidence is a partial SPIKE-03 slice; pinned Mathlib/offline provisioning and full SPIKE-01/03/08, sandboxing and Phase 0 remain open. See TRD §6.3 and LOG-025.

### Phase 0 exit gate

**Approved SPIKE-02A (2026-11-02):** Reuse SPIKE-08B's supervisor for a repository-owned CPython fixture under opt-in `python-spike`. Pin uv 0.13.6 and managed CPython 3.13.18 Windows x64, python-build-standalone 20261026; verify the exact artifact/checksum before provisioning. No substitutions, system Python fallback or global PATH/registry changes. Explicit absolute paths, `-I -S -B -u`, minimal environment, strict versioned ready/result JSONL, and mathematical result 385. Preserve existing limits and all SPIKE-08A/08B regressions; prove cleanup, failure handling, offline repeatability and diagnostic artifact exclusion. No HTTP execution, arbitrary notebook code, pip, kernel, cloud, persistence, Lean or UI. Evidence in LOG-2026-11-02-024; full SPIKE-02/01/08 and Phase 0 remain incomplete.

- [ ] Reference workflow can be demonstrated using local Python, plot, Markdown, and Lean; temporary integration/manual steps are recorded.
- [ ] Two or more critical runtime risks have measurable mitigations, including execution safety and offline toolchain availability.
- [ ] Target OS, agent language, Lean module semantics, plotting minimum subset, and file format strategy have explicit decisions or blockers.
- [ ] Source artifacts and test results are committed or linked; PROGRESS is updated; owner accepts moving to Phase 1.

## 6. Phase 1 — P0 notebook core and end-to-end research slice

### 6.1 Foundation tasks

| Task ID | Work item | Prerequisites | Acceptance |
|---|---|---|---|
| CORE-001 | Repo/workspace scaffolding and standard test commands | Phase 0 gate | Local UI/agent tests run reproducibly; no deployment secrets committed |
| CORE-002 | Versioned notebook schema and shared validation | SPIKE-06 | Valid fixture round-trips; invalid schema/version detected, no silent rewrite |
| CORE-003 | Local persistence transaction + safe save/reopen | CORE-002 | Crash/interrupted-save tests preserve last committed notebook |
| CORE-004 | Cell registry, stable IDs and source/config model | CORE-002 | Add/update/reorder/delete each of four types and reopen |
| CORE-005 | Execution-run records and state machine | CORE-004 | Run statuses, actor/device identity, cancellation and provenance retained |
| CORE-006 | Local agent API + process isolation controls | SPIKE-01/02/03 | Authorized execute/cancel/status works; unsafe origins/inputs rejected |

### 6.2 Four cells and one workflow

| Task ID | Work item | Prerequisites | Acceptance |
|---|---|---|---|
| CELL-001 | Markdown/LaTeX edit/render | CORE-004 | Inline/display math survives save/reopen, source never executed |
| CELL-002 | Python cell/editor and result capture | CORE-005/006 | Numerical/symbolic example executes manually; error, timeout, cancel visible |
| CELL-003 | Minimal interactive Plot cell | SPIKE-05, CORE-004 | Plot a parameterized function; pan/zoom; typed input; invalid expression handled |
| CELL-004 | Lean cell and diagnostic view | SPIKE-03/04, CORE-005 | Valid/invalid theorem checks, goal/diagnostics accessible; clear module scope |
| GRAPH-001 | `data`/`reference` edges and validation | CORE-002/004 | Reject execution cycle; permit bidirectional references; deterministic error |
| GRAPH-002 | Staleness, broken link and manual run order | GRAPH-001, CORE-005 | Descendants become stale on change; child retained on delete; run only on click |
| UX-001 | Document-first notebook UI + local library | CORE-003, CELL-001..004 | Guest opens, creates, saves, reopens; UI has status/errors and keyboard basics |
| DEMO-001 | Polynomial exploration + Lean verification | CELL-001..004, GRAPH-002, UX-001 | One notebook demonstrates question → Python result → plot → Lean attempt → research notes |

**Explicitly excluded from P0:** cloud account, Neon, CRDT collaboration, polished canvas, fully general Python↔Lean proof conversion, Desmos feature parity, automatic execution, code-running AI.

### Phase 1 exit gate

- [ ] `DEMO-001` passes on supported local OS with internet disconnected after provisioning.
- [ ] Open/import notebook does not execute code; guest mode needs no cloud account.
- [ ] Changing parent marks descendants stale; missing parent does not delete children; cycle rejected.
- [ ] Save/reopen retains ordered cells, IDs, edges, environment/provenance pointers.
- [ ] Manual tests and automated regressions recorded in PROGRESS, including known limitations.

## 7. Phase 2 — P1 local-first alpha

| ID | Workstream | Deliverable | Gate |
|---|---|---|---|
| ALPHA-001 | Installer/bootstrap | Small installer provisioner with download verification, retry/resume, version pinning | Clean install and offline-after-setup tests |
| ALPHA-002 | Desktop Host Manager | Start/stop/status/safe logs/open browser/setup only | Never shows login or notebook library; failed service has diagnosable state |
| ALPHA-003 | Canvas + document consistency | Same notebook model, free positioning and save/reopen layout | Editing in one view immediately coherent in the other |
| ALPHA-004 | Typed ports and graph UX | Explicit data flow, references, visual broken/stale edges | Edges validated, no accidental execution cycles |
| ALPHA-005 | Ghost recommendations | Rule-driven suggestion, explicit accept/dismiss | No AI dependency; no automatic creating/linking/executing without confirmation |
| ALPHA-006 | Lean/plot UX | Proof goals, readable errors, smooth basic plotting | Researcher can understand failure and recover |
| ALPHA-007 | Recovery/export/backup | Notebook snapshot/export, undo/recovery and assets | Restore after interrupted save; migrated format opens safely |
| ALPHA-008 | Quality and accessibility | Navigation, focus, labels, error diagnostics and performance budgets | Evaluated with representative notebooks and keyboard navigation |

**P1 exit:** fresh install on supported OS; restart notebook while offline; all local features survive failure/restart; no credential or network dependency for core research.

## 8. Phase 3 — P2 cloud sync and collaboration beta

**Cloud architecture:** independent server + REST API, optional WebSocket/CRDT collaboration transport, Neon PostgreSQL, private Neon Object Storage. Local localhost UI owns Google sign-in and local/cloud notebook selection. Native execution remains local, never cloud-hosted.

| ID | Workstream | Deliverable | Gate |
|---|---|---|---|
| CLOUD-001 | Google-only authentication | OAuth/OIDC integration + secure server session | Guest remains separate; no email/password; expired/revoked sessions handled |
| CLOUD-002 | Authorization and tenancy | Owner/member permissions, RLS or equivalent validated at API boundary | Cross-user read/write access tests fail as expected |
| CLOUD-003 | Metadata and asset storage | Neon migrations, object metadata, private bucket, presigned access | No client DB credentials; checksum and orphan cleanup tested |
| CLOUD-004 | Explicit local ↔ cloud linking | Selective notebook upload/download and identities | Never silently upload guest notebooks |
| CLOUD-005 | Offline sync queue | Durable revisions, idempotency, retry, conflict surfacing | Simulated offline divergent edits converge or safely require resolution |
| CLOUD-006 | Real-time doc coediting | Per-notebook membership, connection health, cursor/presence | Concurrent edit and disconnect/reconnect tests |
| CLOUD-007 | Execution attribution | Per-user/device run metadata, opt-in output snapshots | No other user's runtime result silently becomes canonical |
| CLOUD-008 | Operational resilience | Restore, rate limits, audit/observability, budget monitoring | Restore drill and security review prior to pilot |

**P2 gate:** two devices edit the same notebook, one goes offline and reconnects, document remains recoverable, permission rules apply, both users can separately run local Python/Lean; shared results are explicitly published. The live-collaboration engine must enforce semantic graph constraints after merges rather than assuming CRDT merge guarantees DAG correctness.

## 9. Phase 4 — P3 research expansion (prioritized using pilot evidence)

Potential backlog: extended 2D/implicit/parametric/3D plotting; richer mathematical intermediate representation; guarded Python-to-Lean proposition generation (never treat numeric evidence as proof); `.ipynb` import/export with documented losses; notebook branching, citation/export, reproducibility tooling, research template gallery, additional language support. No P3 item is approved for P0 by its mere appearance here.

## 10. Codex task protocol and acceptance contract

Each Codex assignment should be **small, vertically testable and reversible**, with:

1. **Task ID and objective** (one of the IDs above); link to authoritative PRD requirement(s) and relevant TRD/AFD/DBD/BSD section(s).
2. **Allowed files/scope** and clear non-goals; avoid unrelated refactors or speculative infrastructure.
3. **Prerequisites and design decisions**; if unresolved and blocking, implement only an isolated spike and request a decision.
4. **Expected behavior and failure modes**, including offline, no-auto-execute, cancellation, permission checks as applicable.
5. **Verification commands** and observable acceptance evidence, plus a negative test.
6. **Security checklist** relevant to touched surface (untrusted code, secrets, auth, data isolation, file paths, origin, ports).
7. **Documentation impact**: update the owning specification for approved behavior changes; append PROGRESS entry after doing the work.

Recommended task status vocabulary: `planned` → `in_progress` → `implemented` → `verified` or `blocked`. `implemented` is **not** `verified`. No claim that tests ran unless commands were run and results captured.

### Suggested Codex work-unit template

```markdown
Task: CORE-002 — Versioned notebook schema
Goal: Implement versioned schema validation and deterministic serialization.
Source: PRD notebook portability requirements; TRD notebook model; BSD portable schema.
Scope: schema types, parser/validator, fixture tests.
Out of scope: cloud sync, UI polish, migrations not requested.
Acceptance:
- Valid fixture round-trip preserves four cells, order, stable IDs and edges.
- Unknown schema version and cyclic data graph are rejected safely.
- Import never invokes Python or Lean execution.
Tests: [fill with repository commands after scaffolding]
Deliver: code, test evidence, design deltas, PROGRESS log entry.
```

## 11. Quality, safety and release gates

**Every change:** formatting/lint (when configured), typecheck, relevant unit tests, no secrets committed, scoped diff review, update PROGRESS after meaningful work. Test claims must distinguish `not run`, `passed`, `failed`, and `blocked`.

**Runtime execution:** assert explicit user-triggered execution, allow cancellation/resource limits, isolate file/process access where practical and document remaining risks, block cross-origin API abuse, validate paths, never render unsanitized active HTML from notebook output.

**Persistence and syncing:** versioned serialization, backup/restore rehearsal, idempotency, defined owner for records, migration verification and safe downgrade/failure behavior. Explicit permission model for cloud assets and signed URLs.

**Lean semantics:** record toolchain versions, fail visibly on unsupported imports, distinguish successful elaboration from a proof containing incomplete placeholders where policy forbids them. Preserve actual proof diagnostics in results, not only a green badge.

**Accessibility/performance:** evaluate with representative notebook and basic keyboard/assistive use; baselines and targets require measurement. Do not invent performance SLAs before profiling.

**Public release:** product-owner approval, security review, clear license/contribution policy, reproducible packaging, tested backup/restore, and a published known-issues list.

## 12. Agreed monorepo structure (initial contract)

```text
math-notebook/
├── AGENTS.md
├── .env.example                   # documented index, no credentials
├── apps/
│   ├── desktop/                   # launcher/control panel, shipped in desktop distribution
│   ├── web/                       # localhost notebook UI, shipped in desktop distribution
│   ├── local-agent/               # local Python/Lean API, shipped in desktop distribution
│   └── server/                    # independently deployed cloud API
│       └── .env.example           # cloud-only secrets documented as placeholders
├── packages/
│   ├── notebook-core/            # notebook format + domain model
│   ├── shared-types/             # cross-app schemas
│   ├── math-protocol/            # typed math data exchange
│   └── api-contracts/            # versioned local/cloud contracts
└── docs/
    ├── AGENT-rules/
    ├── PROJECT-rules-and-descriptions/
    └── LOGS/
```

Create the desktop-side example as `apps/local-agent/.env.example` (the launcher/UI consume only required public local configuration); **never** copy cloud `.env` into desktop packaging. `apps/server/` holds Google OAuth backend secrets, Neon `DATABASE_URL`, and S3 credentials. `apps/local-agent/` holds loopback host/port, local data directories and optional public cloud API URL. Concrete env variable naming and framework-specific auth keys must be validated before implementation.

**Cloud object storage:** begin with one private Neon bucket `notebook-assets`, logically partitioned using versioned object prefixes for snapshots, assets, datasets and published outputs; refer to BSD for authorization/lifecycle details. Do not create a bucket per notebook or user. Keep production separated from nonproduction environments.

**Build outcomes:** (1) native desktop installer/bundle containing desktop manager, web UI and local agent; (2) independent cloud-server deployment. They can be tested and released independently against versioned shared contracts. No cloud requirement for offline research. Rust native-first and compatibility targets are approved; Phase 0 validates frameworks, per-platform supervisors and artifact rollout. Do not add empty app scaffolds without a specific task.

## 13. Planned documentation and agent-policy work (after IPD review)

**No agent rules, skills installations, root AGENTS.md, or final ZIP are authorized by this IPD alone.** After six specifications are reviewed:

1. Design separate files under `docs/AGENT-rules/` for task workflow, code quality, security, testing, documentation/logging, architecture boundaries, and review/definition of done (exact filenames to be chosen during that phase).
2. Inspect and evaluate the user-provided `andrej-karpathy-skills-main.zip` as **untrusted reference material**, not as instructions to auto-execute or blindly install. Extract useful principles into *original, project-specific* agent policies with appropriate attribution where necessary. Reject contradictory or unsafe directives.
3. Check rules against PRD/TRD/AFD/DBD/BSD/IPD and resolve conflicts explicitly.
4. Create **root `AGENTS.md` last** as a concise index and Codex entrypoint referencing approved documentation and rules.
5. Only once content is finalized, package `docs/` plus agreed root `AGENTS.md` in one ZIP matching the prescribed layout.

## 14. Dependency/decision register and blockers

| Decision | Required before | Responsible gate |
|---|---|---|
| Native artifact rollout/minimum OS versions (Windows, Linux, macOS Intel/Apple Silicon targets approved) | Installer implementation and offline QA | SPIKE-07 / per-platform build and test evidence |
| Rust local-agent implementation (language approved) | Production agent architecture | SPIKE-08 lifecycle/security/packaging evidence |
| Lean multi-cell/module semantics | Lean cell integration contract | SPIKE-03/04 |
| Plotting library/minimum feature scope | Plot editor and renderer | SPIKE-05 |
| Notebook extension/schema packaging | Public export/import stability | SPIKE-06 / BSD review |
| OAuth session provider and callback strategy | CLOUD-001 | P2 security review |
| CRDT synchronization protocol and migration rules | CLOUD-005/006 | P2 conflict spike |
| Neon region, quotas, storage/API costs | Pilot deployment | P2 operational review |
| Licensing/commercialization | Public repository/release | Product owner + legal review where needed |

**When blocked:** do not silently replace a product invariant or hardcode a guess. Log blocker, viable options, reversible spike, required decision owner and next action in PROGRESS.

## 15. Traceability and status rules

- **PRD:** what users need and what each release promises.
- **TRD:** technical invariants and system boundaries; Phase 0 test cases.
- **AFD:** user flows, UI transitions, recoverability/error navigation.
- **DBD:** visual behavior, accessibility, desktop launcher and localhost ownership.
- **BSD:** domain data, local/cloud storage, persistence constraints and sync model.
- **IPD:** phased tasks, prerequisites, owners, acceptance gates, next implementation task.
- **PROGRESS:** *evidence of work actually performed*. It is not a speculative checklist disguised as completed implementation.

Avoid freezing specific source document version numbers in many cross-references: refer to canonical paths, and record version alignment when conducting a documentation audit. If semantic contract changes, inspect every dependent document and create a progress entry.

## 16. Readiness checklist for beginning Codex development

- [ ] All six core specifications reviewed by product owner; conflicting requirements resolved or explicitly deferred.
- [ ] Task-oriented agent rules independently reviewed and scoped to this repository.
- [ ] Root `AGENTS.md` created **after** rules are finalized; no duplicated conflicting instructions.
- [ ] Initial target OS and local agent experiments selected.
- [ ] Phase 0 spike tickets written with reproducible test commands.
- [ ] PROGRESS lists current decisions and first actionable task; historical entries retained.
- [ ] No cloud deployment, user data upload, or code execution triggered by documentation generation.

**Approved first executable task:** `SPIKE-08A`, the bounded Rust loopback and authorization experiment above. Complete and review this slice before separately scoped SPIKE-01/02/03 runtime integration. No parallel runtime experiments are authorized by this task.

---

*End of IPD v0.1.0. All checkboxes above are planning criteria, not evidence of completed software.*


## Approved Phase 0 constraint — Rust agent

Before SPIKE-01/02/03 integration, use a minimal Rust `apps/local-agent` spike. SPIKE-08A verifies the MSVC build, loopback binding, authorization and sanitized logs. SPIKE-08B tests native Windows lifecycle controls using fixed Rust workers. Remaining SPIKE-08 work includes pinned native Python/Lean integration, safe paths, per-platform supervision and packaging. Python remains a computational kernel, not an alternative HTTP agent. Build Tools are relevant to Windows feasibility; WebView2 belongs to later launcher evaluation.

### Gate B.2 next action (2026-11-05)

Fixed proof adapter preparation is implemented; execution remains pending D-03B-PROOF-001 approval. See TRD Gate B.2 contract and LOG-041. Preserve consumed import authorization and normal budgets. After approval, at most one capacity-gated proof attempt; record the actual diagnostics/axioms/resource/cleanup evidence and stop on failure without retry or escalation. Preparation does not complete Gate B.2 or SPIKE-03B.

### B.3A assessment and proposed B.3B (2026-11-05)

LOG-042 confirms fixed Gate B.2 completion; earlier pending prose is superseded. Full SPIKE-03 still lacks actual invalid-Mathlib and explicit offline acceptance evidence; interactive runtime/isolation/platform work is distinct. See TRD B.3A assessment for measured versus unknown costs. Recommend only the B.3B trusted environment/run lifecycle contract next: synthetic state/provenance/admission tests around the existing short-lived supervisor, no caching, persistent worker, new limits or real Lean execution. Owner scope approval pending. No additional execution authorized by this plan.

### B.3B completion and next slice (2026-11-05)

LOG-044 verifies the private environment/run lifecycle model with synthetic tests. Runtime wiring remains intentionally absent; B.3A's proposed contract is now implemented, not an interactive runtime. Next proposed scope is B.3C synthetic orchestration bridge: validator/approval/supervisor test doubles with explicit ordering, failed-spawn recovery and provenance; no real Lean, caching, persistent worker or changed resource profile. Owner approval pending. Full SPIKE-03B and Phase 0 remain incomplete.

### B.3C completion and next slice (2026-11-06)

LOG-045 completes the approved private synthetic orchestration bridge and verification, superseding the preceding pending proposal. Eight orchestration, seven lifecycle, four approval-negative and two resource-policy tests pass; formatting and Clippy pass. Failed prerequisites cannot consume/launch, consumption is never refunded, concurrent admission/consumption is bounded, and exact provenance plus cleanup controls reuse. No live backend or mathematical verification is inferred.

Recommend only B.3D private read-only preflight wiring for the existing fixed proof path: fresh environment validation, host admission and non-consuming approval inspection, with denial tests and unchanged existing guarded execution. Acceptance must include zero consumption/launch on every preflight path; no cached validation, persistent worker, arbitrary source, new resource limits or HTTP route. Owner scope approval required before implementation; real execution needs separate authorization. This is a bounded next step toward the November 30 local prototype, not another proof demonstration. Full SPIKE-03B and Phase 0 remain incomplete.
### B.3D completed; next prototype slice (2026-11-06)

LOG-046 completes private read-only preflight wiring, superseding its pending proposal. Real retained environment validation and Windows capacity observation pass; consumed proof authorization denies. No execution was authorized or performed, no approval reset and no normal/diagnostic budget change. Negative/concurrency tests and inherited guard/lifecycle/resource checks pass; full SPIKE-03B and Phase 0 remain incomplete.

Recommend one next bounded owner-approved milestone: a single trusted fixed Lean cell run-record integration, connecting the existing manual-run path, lifecycle admission and unchanged guarded supervisor to a cell/source-revision result record (no arbitrary source, HTTP, persistent worker or storage expansion). Require fresh gates at execution, stale-result rejection and real parser-derived proof status. Implementation scope and any one-use live execution authorization must be separately approved; preflight observations cannot authorize that run. This moves toward an end-to-end notebook run without another standalone synthetic orchestration layer.
### B.3E ownership repair completed (2026-11-06)

LOG-048 resolves the LOG-047 result-only provenance blocker with a private creation-bound ProofRun owner and sealed completion, fixed cell/revision record, negative tests and compilation. It does not replay LOG-042 or establish a new real execution result. Full SPIKE-03B and Phase 0 remain incomplete; arbitrary Lean isolation and live end-to-end integration remain separate work.

Next proposed user-visible slice: a minimal local notebook shell with local storage and Markdown display, supporting create/open/edit/save/reopen for one document. Keep Run disabled and imported content inert; no cloud, arbitrary runtime execution or proof badge inferred from stored text. Obtain owner scope approval for that bounded UI/storage slice, following DBD and storage/security rules. Do not add another synthetic orchestration milestone as a prerequisite to displaying the notebook.
### Notebook Shell V0 verification (2026-11-06)

LOG-049 records the implemented provisional React/Vite Markdown shell and successful basic browser persistence/conflict smoke. Remaining acceptance includes manual unsaved-navigation dialog, browser restart/offline behavior and full desktop/mobile accessibility QA. Do not describe those checks as passed. Next proposed user-visible milestone, after closing the remaining smoke checks: explicit local notebook export/import backup with schema validation and inert content. No runtime or cloud integration is authorized by this proposal.

### Collaboration Architecture V1 — local preparation (2026-11-12)

Following LOG-051 V2, the owner approved a bounded contributor-workflow task before another notebook milestone: separate actual presentation from application logic; bootstrap a standalone sibling UI Lab; exact-path Git sync with conflict/provenance checks; prepare manual App-authenticated PR automation and secret-free frontend CI. Local acceptance requires bootstrap/sync negative tests, independent lab typecheck/build, product typecheck/eight unit/fourteen Chromium E2E checks, and diff validation. LOG-052 records actual results. AI Studio/owner owns subjective visual QA; Codex owns integration/security/application/runtime.

Next is owner-controlled remote validation: publish the reviewed preparation, create/connect private lab, verify AI Studio import/pull/push, configure scoped App/environment/main protection, run dry-run then a small reviewed presentation PR, observe real required frontend CI, and review/merge. Local mocked PR tests cannot mark remote integration complete. No automatic commits, pushes, credentials, merges or two-way mirror. Guide and exact mappings live under `tools/ui-lab/`; incompatible contracts require coordinated reviewed refresh. This does not authorize Notebook Backup V0, Next.js Portal V0, another proof execution or completion of Phase 0. Earlier Shell V0 limitations remain separately tracked.

### Engineering Sprint V0 — backup core

Owner authorized the headless backup core independently of UI-003 and clean-preview harness work. LOG-055 records verification. The earlier backup proposal is now implemented only as a service; browser file/download controls and shared UI props still need separate approved integration. Require explicit prepare/confirm/commit UI flow, escaped summaries and no execution. No broader notebook or Phase 0 completion.
### UI-005 controlled integration (2026-11-13)

LOG-057 records local controller integration and isolated verification against pinned UI Lab fd3ece02c22a04cd45430d8a09c0235597f095c7. Backup PR #4 is merged (a74f6dc); no backup UI is introduced. Engineering changes must be reviewed/published first, followed by the controlled three-file lab refresh and the existing dry-run → sync PR → review path. The refresh preserves all presentation styling and journal history; only the approved Edit selected label and a nonvisual toolbar event-order fix accompany the protected harness/origin update. Contract v1 and exact-path validation remain unchanged. No real refreshed commit, remote dry-run, new sync PR or merge has occurred in this task.

The collapsible QA drawer is deferred to a separate protected-harness revision because changing the baseline again would complicate this pending integration. Existing clean `/` plus opt-in `/?dev=1` is the current refresh target. Real mobile keyboard and assistive-technology verification remain pending. See tools/ui-lab/RECOVERY-UI005.md for identities and owner sequence.

### November 30 bounded demonstration plan (2026-11-14)

Engineering PR #5 and UI integration PR #6 are merged into main 62659eb; the November 13 publication-pending paragraph is historical and superseded. LOG-058 freshly audits main. See docs/LOGS/RUNTIME-READINESS-2026-11-14.md §§5–7 for the November 14–30 backlog, dependency map, current test failures and exactly one next bounded proposal: RUNTIME-REPRO-01 fixes trusted fixture/manifest byte reproducibility without executing code, expanding hash acceptance or renewing approvals. Owner scope approval is required before implementation. Backup UI can be separately approved and proceed independently through application/AI Studio ownership boundaries.

**RUNTIME-REPRO-01 implementation update (2026-11-14, LOG-059):** Owner approval supersedes the proposal-only status above. Branch `fix/runtime-reproducible-inputs` is based on main `32ea866` (audit PR #8 and UI-006 PR #7 included); checkpoint `636b30f` and final documentation await engineering review. Both proof identity regressions pass; nine trusted-byte tests cover all 14 identities, tampering and three Git checkout policies; selected non-executing Rust library tests pass 43/43, plus two compile-fail doctests. Formatting and all-feature/all-target Clippy pass. Six library tests are explicitly filtered and one remains ignored, as detailed in LOG-059; no live mathematical execution or receipt reuse. NEXT-019's bounded repair is complete for review. Next action is owner review of the engineering diff; backup UI remains independently scoped under NEXT-018. No automatic publication, new runtime authorization or broader milestone completion follows from this repair.

Deadline P0 means stable Markdown/KaTeX/local persistence, explicit backup UI and truthful Windows agent diagnostic, with narrow trusted Python/Lean demonstrations only if separately approved and actually verified. P1 adds status UX/formula readability/restart-offline evidence as capacity permits. P2 defers arbitrary execution, cross-platform release certification, cloud/collaboration, full plotting and graph systems. These deadline labels do not satisfy or replace PRD's broader P0/DEMO-001 or Phase 0 exit gates. Freeze Nov 28–29; if trusted execution prerequisites/authorization are absent by Nov 23, omit the live mathematical portion and clearly label historical evidence. Never weaken authorization or quotas to meet the date.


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
