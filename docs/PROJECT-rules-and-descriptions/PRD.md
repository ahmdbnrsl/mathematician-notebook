# Product Requirements Document (PRD)

**Product:** Mathematical Research Notebook (working title)  
**Document version:** 0.1.7 — Draft for review  
**Date:** 2026-11-01  
**Status:** Proposed; not an implementation authorization  
**Audience:** Product owner, contributors, designers, and Codex implementation agents
**Development journal:** `docs/LOGS/PROGRESS.md` (project-maintenance document; not an end-user feature)

> **Document boundary:** This PRD specifies user problems, expected behavior, scope, priorities, and acceptance criteria. Architecture, libraries, APIs, persistence schemas, and delivery tasks belong to TRD, BSD, and IPD. Codex must not infer that a proposed implementation detail is an approved requirement.

## 1. Executive Summary

Mathematical Research Notebook is an open-source, local-first research workspace that brings mathematical writing, interactive visualization, Python computation, and Lean 4 formal proving into one notebook. Researchers can organize work in a document-oriented view or an optional free-form canvas, connect cells explicitly, and retain a traceable path from exploration to hypotheses and proof attempts.

The initial technical prototype proves that all four cell types work locally and that a small, deliberate set of cross-cell relationships is useful. Cloud synchronization and real-time collaboration are subsequent milestones, **not blockers for the first prototype**.

### Product deliverables and deployment boundary

The product comprises **two separately deployable deliverables**:

1. **Desktop Local Host (required):** a user-installed launcher/manager, comparable in user experience to XAMPP, that starts/stops the localhost notebook web UI and authenticated local runtime agent, manages provisioned Python/Lean/Mathlib environments, and supports local file persistence and offline research. A native notebook window is optional; the installed desktop **host/launcher is not optional** in the intended distributed product. The initial P0 feasibility prototype may run the agent manually, but the P1 distributable must include the launcher/installer.
2. **Cloud Server (optional remote service, P2):** independently deployed backend offering Google-only identity integration, opt-in notebook storage/sync, access control, sharing and collaboration. A REST/HTTPS API supports account and notebook operations, with a real-time transport (e.g. WebSocket) for live collaboration. **The cloud does not execute Python or Lean notebooks.**

The local product must function without any cloud server after runtime provisioning; cloud downtime must not prevent local usage. These are **two deployables**, not two independent notebook data models.

**UI ownership (agreed):** The installed Desktop Local Host is a minimal service-control utility only (start/stop local server, status, basic logs, runtime setup/health, open localhost). **All end-user workflows live in the localhost web application:** Google sign-in/sign-out, guest identity, local/cloud notebook library and selection, notebook creation, cloud-link/sync decisions, and research workspace. The desktop launcher must not present account login, notebook lists or local/cloud notebook pickers. Cloud functionality is accessed from localhost UI via the remote cloud API.

## 2. Problem Statement

Mathematical researchers often switch between disconnected applications for notes and LaTeX, plotting, numerical/symbolic experiments, and formal proofs. Moving between tools fragments context, encourages manual copying, and makes it harder to reproduce and communicate the progression of a research idea.

The product aims to reduce this fragmentation **without claiming that computation automatically constitutes a formal proof**.

## 3. Product Goals

1. Enable a researcher to document a question, experiment with mathematics, visualize results, and check a Lean proof without leaving one workspace.
2. Preserve understandable links between cells while allowing cells to remain independent.
3. Support local execution and local persistence with full core functionality after first-time setup, including offline use.
4. Keep the research notebook portable, recoverable, and reproducible as far as practical.
5. Evolve toward optional cloud sync and collaborative editing with Google-only cloud sign-in, without forcing an account for local research.
6. Build an open-source product that can be piloted with university mathematics and computer-science communities before broader adoption.

## 4. Non-goals

### Initial technical prototype

- Real-time multi-user editing, cloud accounts, hosting, or cloud execution.
- Full Desmos/GeoGebra feature parity.
- Arbitrary bidirectional semantic conversion between Python, plotting, and Lean.
- Automatically generating certified Lean proofs from Python results.
- AI-driven cell recommendations.
- Automatic execution of downloaded notebooks or downstream cells.
- Mobile-native app or simultaneous first-class support for every desktop OS.
- Production-grade marketplace, billing, or commercial licensing flow.

### Longer-term non-goals unless explicitly revisited

- Treating a plot or numerical experiment as a proof.
- Deleting descendants by default when a source cell is deleted.
- Requiring an internet connection to perform core research after setup.

## 5. Target Users and Validation

**Primary product audience:** Mathematical researchers (pure/applied), including researchers using formal methods.  
**Initial pilot audience:** Advanced mathematics students, mathematics education students, computer-science students, and a local campus mathematics community/club. These groups are convenient validation partners, **not automatically representative of professional researchers**.

### Jobs to be done

- **Explore:** “I want to test a mathematical idea computationally and visualize patterns.”
- **Reason:** “I want notes, examples, counterexamples, and conjectures together in context.”
- **Verify:** “I want to check a mathematical statement using Lean and see proof diagnostics.”
- **Revisit:** “I want to reopen my notebook offline and understand how a conclusion was reached.”
- **Collaborate (later):** “I want to co-edit research notes while keeping execution provenance explicit.”

## 6. Product Principles

1. **Research-first:** Optimize for a research process, not a generic programming notebook.
2. **Local-first:** Local notebook editing, execution, and saving do not depend on a cloud account.
3. **Explicit dependencies:** Users create/remove cross-cell data dependencies; unconnected cells remain valid.
4. **No implicit trust:** Imported/shared executable content never runs automatically.
5. **Proof integrity:** Experimental output and formal verification remain semantically distinct.
6. **Preserve research artifacts:** Broken references must not silently destroy downstream work.
7. **One document, multiple views:** Document and canvas render the same underlying notebook and stable cell IDs.
8. **Progressive complexity:** Core research experience precedes online collaboration.

## 7. Core Product Objects

- **Notebook:** A portable research document containing cell definitions, their order, view layout, links, and relevant environment descriptors.
- **Cell:** A stable-ID research block with one of four types, source, configuration, and optional explicit links.
- **Data dependency:** Directed link indicating that a target cell consumes a source output; the dependency graph must be acyclic.
- **Research/reference link:** Conceptual association between cells, including bidirectional links, with **no execution-order semantics**.
- **Execution run:** An attempt to execute a runnable cell, with status and provenance; results may be local to a specific user/device.
- **Environment:** Versioned runtime context required for reproducible local Python and Lean behavior.
- **Ghost cell suggestion:** A non-intrusive, rule-based suggestion for a new cell or link that requires user confirmation.

## 8. Functional Requirements

Priority labels: **P0** = first local technical prototype; **P1** = local-first alpha; **P2** = cloud/collaborative beta; **P3** = later enhancements.

### 8.1 Notebook creation, editing, and views

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NB-01 | P0 | Create, rename, open, and save a notebook locally. | Notebook survives closing and reopening without losing source or cell order. |
| NB-02 | P0 | Add, edit, reorder, and remove four supported cell types. | Stable cell IDs persist through edits and reorder operations. |
| NB-03 | P0 | Open by default in **Document view** (linear narrative). | New notebook starts in Document view. |
| NB-04 | P1 | Switch to free-form Canvas view without creating a duplicate document. | Both views show the same cell content and IDs; canvas positions persist. |
| NB-05 | P1 | Recover accidentally deleted cells or restore a prior saved state. | Deleted work can be recovered through a documented recovery mechanism. |
| NB-06 | P1 | Export/import a portable native notebook representation. | Importing a valid export preserves IDs, structure, and recognized links. |
| NB-07 | P3 | Import/export Jupyter `.ipynb` with documented feature-loss warnings. | Unsupported links/layout are not silently claimed to be preserved. |

### 8.2 Markdown and LaTeX cell

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| MD-01 | P0 | Edit and render Markdown. | Headings, paragraphs, code, lists, and links display correctly. |
| MD-02 | P0 | Render inline and display LaTeX. | Valid LaTeX examples render; invalid markup displays a recoverable error. |
| MD-03 | P1 | Add references to other cells. | Clicking a valid reference navigates to the target; missing targets are indicated. |

### 8.3 Interactive plot cell

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| PL-01 | P0 | Plot simple 2D real-valued functions. | Users can render, pan, and zoom a basic function. |
| PL-02 | P0 | Support a limited typed numerical parameter supplied from another cell. | A connected numerical value can update the plot after explicit run/refresh. |
| PL-03 | P1 | Provide parameter sliders and controlled plot settings. | Adjusting a local slider updates the plot interactively. |
| PL-04 | P3 | Expand to implicit, parametric, or 3D plots after evaluation. | Scope must be separately approved. |

**Reference UX:** Desmos/GeoGebra are inspiration for usability; feature parity is not promised.

### 8.4 Python cell

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| PY-01 | P0 | Run Python locally and display stdout, errors, and basic structured values. | A sample symbolic/numerical calculation executes without cloud access. |
| PY-02 | P0 | Stop or cancel a running execution where possible. | User has a visible cancel control and execution status. |
| PY-03 | P0 | Make explicitly exported supported results available as typed outputs. | A scalar result can be consumed by a connected plot cell. |
| PY-04 | P1 | Track runtime/environment versions and required packages. | Notebook can display the runtime definition used for a run. |
| PY-05 | P1 | Require explicit user action/approval before running imported untrusted code. | Opening an imported notebook never automatically executes Python. |

### 8.5 Lean 4 cell

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| LE-01 | P0 | Edit and check Lean 4 code using a local toolchain. | A simple valid proof checks locally; an invalid proof reports diagnostics. |
| LE-02 | P0 | Display meaningful proof errors/diagnostics. | The user can locate the failing line or relevant diagnostic. |
| LE-03 | P1 | Display proof state/goals (Infoview-like behavior). | A sample tactic proof displays goal information where supported. |
| LE-04 | P1 | Allow Mathlib imports in a version-compatible environment. | A pinned sample Mathlib proof succeeds offline after setup. |
| LE-05 | P1 | Define Lean scope/dependency semantics across cells. | Import/reuse rules are documented and deterministic. |
| LE-06 | P3 | Translate a supported subset of typed mathematical expressions into Lean statements. | Translated code remains subject to Lean checking; no unproved result is labeled proven. |

### 8.6 Cell relationships and execution lifecycle

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| GR-01 | P0 | Connect/disconnect cells with explicit **data** dependencies. | Only compatible supported input/output connections can be activated. |
| GR-02 | P0 | Reject cycles in the execution dependency graph. | Attempting A→B→A is rejected with a clear explanation. |
| GR-03 | P0 | Keep execution manual; changing a parent marks dependent results **stale**. | No dependent code runs until user requests it. |
| GR-04 | P0 | Keep children when a parent is removed. | Child remains visible and shows a missing-dependency state. |
| GR-05 | P0 | Removing a child does not delete upstream source cells. | Parent persists unchanged. |
| GR-06 | P1 | Support bidirectional **reference** links independent of execution. | A↔B references are valid and never cause automatic execution. |
| GR-07 | P1 | Provide a clear way to run selected upstream prerequisites in valid order. | Requested execution respects the directed graph or reports blockers. |
| GR-08 | P1 | Show distinct states for error, stale, blocked, and missing dependency. | Users can tell why a cell cannot produce a current result. |
| GR-09 | P1 | Suggest ghost cells using deterministic rules only. | Suggestions are visually subtle and create nothing without acceptance. |

**Authentication decision:** Google is the only supported sign-in provider for cloud accounts (P2). Guest local mode remains available without authentication. Google OAuth/OIDC implementation and token/session protections are TRD concerns.

**Open product detail:** Exact treatment of stale propagation across mixed cell types, including markdown/reference-only relationships, must be specified in TRD. The default is that **only data dependencies affect execution freshness**.

### 8.7 Local-first installation and persistence

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| LO-01 | P1 | Offer a small bootstrap installer that provisions managed runtimes. | User can perform guided setup without manually installing Python/Lean. |
| LO-02 | P1 | Run all core notebook features offline after initial provisioning. | Create/edit/save/run Python/check Lean/plot works with network disabled. |
| LO-03 | P1 | Offer guest-local use without account creation. | New user can start a local notebook without login. |
| LO-04 | P1 | Persist notebooks and assets locally, with backup/recovery path. | An interrupted session does not routinely destroy work. |
| LO-05 | P1 | Communicate setup size, progress, failures, and recovery. | User receives actionable errors for missing/corrupt runtime dependencies. |

### 8.8 Cloud synchronization and collaboration

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| CL-01 | P2 | Support **Google Sign-In as the only cloud account authentication method**. | A user can sign in with Google to access cloud features; no email/password registration or other sign-in providers are offered. |
| CL-01a | P2 | Keep guest-local mode available without Google sign-in. | Guests can create, edit, save, and execute local notebooks offline; signing in is optional for local research. |
| CL-01b | P2 | Let a guest explicitly associate selected local notebooks with their Google-authenticated cloud account. | Guest notebooks are never uploaded automatically upon sign-in; the user chooses what to sync. |
| CL-02 | P2 | Queue offline changes and reconcile after reconnection. | Offline changes are not silently discarded on sync. |
| CL-03 | P2 | Multi-user real-time editing of notebook source. | Two users see supported text edits converge. |
| CL-04 | P2 | Assign owner/device provenance to execution runs. | Results clearly identify which participant executed them. |
| CL-05 | P2 | Allow explicit publication of execution snapshots. | A local result is not silently treated as a shared canonical result. |
| CL-06 | P2 | Enforce notebook access permissions. | Unauthorized users cannot read or edit private cloud notebooks. |
| CL-07 | P2 | Validate graph invariants after concurrent edits. | Invalid merged dependencies are flagged rather than executed. |

## 9. Key User Flows

Detailed screens and transitions belong to `AFD.md`. The product must support these high-level journeys:

1. **Local research:** Install → open app → continue as guest → create notebook → add Markdown/Python/Plot/Lean cells → connect supported outputs → manually execute → save → reopen offline.
2. **Hypothesis exploration:** Write question → define computation → plot results → document conjecture → attempt Lean proof → revise notes based on diagnostics.
3. **Dependency failure:** Link source to target → remove source → target remains and reports missing dependency → restore/relink source → run target manually.
4. **Cloud collaboration (P2):** Sign in with Google → choose local notebook(s) to sync → invite participant → co-edit source → independently execute local code → optionally publish a provenance-labeled result.

## 10. Research Workflow Reference Scenario

**Scenario:** Investigate the number of distinct real roots of `f_a(x) = x³ − 3ax` depending on `a`.

- Markdown describes the research question.
- Python computes sample roots or symbolic expressions.
- A plot explores the function with a chosen parameter value.
- Markdown records a conjecture and observations.
- Lean checks a related formal mathematical statement.
- The notebook preserves notes, connections, and recorded execution state without falsely asserting that a Python result is a Lean proof.

**Prototype acceptance:** A researcher can complete the basic scenario on one machine, offline after setup, with manual execution and durable local save/reopen. Advanced cross-language automatic proof translation is not required.

## 11. Experience and Quality Requirements

- **Clarity:** Users can distinguish source edits, current results, stale results, failed runs, and missing dependencies.
- **User control:** No surprise code execution, dependency cascade deletion, or invisible graph rewrites.
- **Safety:** Imported/shared notebook code is untrusted; execution requires intentional user action. Runtime isolation requirements will be elaborated in TRD.
- **Portability:** Notebook data has a versioned, documented native representation; users can export their work.
- **Recoverability:** The app must provide a practical mechanism for recovery from accidental deletion and interrupted saves.
- **Accessibility:** Keyboard-accessible primary actions and readable diagnostics; accessibility tests must be defined before public pilot.
- **Performance:** Interactions should remain responsive for a representative research notebook; quantitative targets must be established using prototype benchmarks, not invented now.
- **Reproducibility:** Runtime version information and relevant execution provenance are retained or exportable.
- **Privacy:** Local notebooks remain local unless users opt into cloud synchronization.

## 12. Phased Release Boundaries

### Phase 0 — Technical feasibility spike

Validate local Python execution, Lean+Mathlib checking, editor diagnostics, a minimal plot from a typed result, and basic local packaging. Disposable prototype code is acceptable.

### Phase 1 — Local notebook core (P0)

Four cell types, Document view, local save/open, manual execution, basic directed dependencies, cycle detection, stale/missing states, and the reference research scenario. **No cloud or live collaboration.**

### Phase 2 — Local-first alpha (P1)

Canvas view, typed ports refinement, rule-based ghost suggestions, polished runtime setup, offline robustness, recoverability, and Lean proof-state UX.

### Phase 3 — Cloud and collaborative beta (P2)

Accounts, sync, offline reconciliation, access control, concurrent editing, execution ownership, optional shared snapshots. Cloud functionality is optional for local use.

### Phase 4 — Research expansion (P3)

Plotting sophistication, richer mathematical interchange, `.ipynb` interoperability, advanced reproducibility, and additional integrations informed by pilot feedback.

## 13. Success Metrics and Research Validation

Metrics are hypotheses to measure, not promises of achieved outcomes.

- **End-to-end completion:** Pilot participant completes the reference workflow without leaving the notebook for core activities.
- **Time to first notebook:** Measure guided installer → first saved/working notebook.
- **Offline reliability:** Tested workflow succeeds with networking disabled after provisioned setup.
- **Recovery reliability:** Users can restore a deleted cell or recover from interrupted persistence.
- **Comprehension:** Users can correctly explain what a stale result, failed proof, and missing dependency mean.
- **Usability:** Observe confusion, unnecessary app switching, and failed task attempts during pilot sessions.
- **Retention signal:** Some testers choose to use the tool again for a subsequent real task; this should be observed, not assumed.

Do not select numerical thresholds until representative baseline measurements and pilot conditions exist.

## 14. Risks and Assumptions

| Risk / assumption | Impact | Product mitigation |
|---|---|---|
| Lean editor experience is much harder than executing Lean CLI | High | Validate diagnostics/proof state during feasibility spike. |
| Plotting ambition grows toward full Desmos parity | High | Restrict P0 to supported 2D plotting and limited typed parameters. |
| Python/Lean runtime provisioning is large or OS-sensitive | High | Pilot installer on one chosen OS before cross-platform promises. |
| Local runtime executes untrusted code | Critical | Never auto-run imports; design isolation/permissions in TRD. |
| Shared editing diverges from local execution state | High | Separate document sync from per-user execution run provenance. |
| Bi-directional links create execution cycles | High | Permit bidirectional reference links, reject execution graph cycles. |
| Pilot students do not represent professional researchers | Medium | Include at least one research-oriented validation scenario and recruit broader participants later. |
| Open-source and future monetization are conflated | Medium | Decide license and commercial support strategy separately, before public release. |

## 15. Open Decisions (Do Not Silently Resolve)

1. **Product name and branding** — working title only.
2. **First supported desktop OS** — Windows-first vs multi-platform is not approved.
3. **Runtime packaging details** — Rust is approved for the local agent; launcher framework, isolation, and packaging details remain TRD validation tasks.
4. **Lean cell scope** — notebook-level shared project, isolated cells, or selectable model.
5. **Plot engine and exact feature subset** — feasibility test required.
6. **Native notebook file extension and storage packaging** — `.mathnb` is only a placeholder.
7. **Execution environment constraints** — limits, filesystem permissions, sandboxing, and dependency lock strategy.
8. **Cloud hosting, Google OAuth/OIDC integration details, session storage, and CRDT design** — planned for later phase; Google is the approved exclusive cloud sign-in provider.
9. **Open-source license and business model** — not settled.
10. **Numeric performance and usability targets** — to be established by measurement.

**Decision rule for Codex:** If a task depends on an unresolved item, propose options and request a decision rather than inventing product scope. For independently testable Phase 0 spikes, use isolated experiments and record assumptions explicitly.

## 16. Product Acceptance Gate for First Local Prototype

The P0 prototype is accepted only when all conditions are demonstrated:

- [ ] User can create, save, close, and reopen a notebook locally.
- [ ] Document view supports the four specified cell types.
- [ ] Markdown renders LaTeX.
- [ ] Python executes a simple symbolic/numeric task locally.
- [ ] Plotting renders a 2D function and can consume one supported typed Python value.
- [ ] Lean validates one correct proof and reports a useful error for an incorrect proof.
- [ ] User can create/remove data dependencies, and cycles are rejected.
- [ ] Editing a parent marks dependent output stale without automatic re-execution.
- [ ] Removing a parent preserves the child and marks the dependency missing.
- [ ] Notebook works without internet after initial runtime provision.
- [ ] Imported notebook content is not executed automatically.
- [ ] End-to-end research reference scenario is demonstrable.

## 17. Development Traceability and Progress Logging

Project development must maintain `docs/LOGS/PROGRESS.md` as an auditable, human-readable record of work. This is an **engineering process requirement**, not a user-facing notebook feature or notebook execution log.

- At the end of every meaningful implementation session or cohesive change, record what changed, why, files affected, tests run with their actual results, blockers, decisions, and the next concrete action.
- Keep the current project status and immediate next actions at the top of `docs/LOGS/PROGRESS.md`; preserve dated historical entries below in append-only order.
- Distinguish **completed**, **in progress**, **blocked**, **planned**, and **unverified**. Never report tests, commits, releases, or functionality as complete without evidence.
- Link entries to requirement IDs (e.g., `NB-01`) and to TRD/BSD/IPD decisions once those documents exist. Decisions or scope changes must identify impacted documents and update the authoritative specifications, not just the journal.
- Record important product decisions in the relevant specification and reference them from `docs/LOGS/PROGRESS.md`; the journal is not a substitute for the PRD or future technical docs.
- Document AI-agent work under the same rules; Codex should read `docs/LOGS/PROGRESS.md` before planning a task and update it after finishing the task. Tool-specific enforcement belongs in root `AGENTS.md` and detailed files under `docs/AGENT-rules/`, not this PRD.
- Never include credentials, access tokens, personal data, or unredacted sensitive logs.

## 18. Documentation Relationships

**Repository layout:** Product specifications live in `docs/PROJECT-rules-and-descriptions/`, development logs in `docs/LOGS/`, and future agent-specific policies in `docs/AGENT-rules/`. Root `AGENTS.md` (planned) will tell Codex which documents to read; it will not duplicate every specification. All relative paths are repository-root-relative.


- `docs/PROJECT-rules-and-descriptions/PRD.md` (this file): **what and why**; priorities and acceptance criteria.
- `docs/PROJECT-rules-and-descriptions/TRD.md`: technical architecture, runtime constraints, integration protocols, and nonfunctional engineering requirements.
- `docs/PROJECT-rules-and-descriptions/AFD.md`: user journeys, navigation, view states, and UX transitions.
- `docs/PROJECT-rules-and-descriptions/DBD.md`: design principles, interaction patterns, layout, typography, accessibility, and visual direction.
- `docs/PROJECT-rules-and-descriptions/BSD.md`: persistent entities, schemas, sync model, IDs, provenance, and migration rules.
- `docs/PROJECT-rules-and-descriptions/IPD.md`: milestone-by-milestone implementation tasks, dependencies, testing, and delivery gates.
- `docs/LOGS/PROGRESS.md`: current progress, evidence-backed work log, decisions, blockers, and next actions; does not supersede specifications.

---

**Change policy:** A new product requirement must identify its priority, testable acceptance criterion, and the roadmap phase it changes. Architectural solutions should not be added to this PRD unless they change observable product behavior. Engineering documentation/process changes must be recorded in `docs/LOGS/PROGRESS.md` and reflected in the documents they affect.


### Cloud data platform decision (2026-11-01)

The optional P2 cloud uses **Neon PostgreSQL** for relational notebook/account/sync metadata and **Neon Object Storage** for large assets and versioned notebook snapshots. Local-only usage continues to rely on SQLite and local files; no cloud login is necessary. This infrastructure choice does not change product behavior, move Python/Lean computation to the cloud, or mandate a particular auth provider. Exact schema and storage lifecycle are owned by `docs/PROJECT-rules-and-descriptions/BSD.md`.


## Distribution and cloud asset decision (approved)

Deliver two outputs from one monorepo: (1) an installed **Desktop Local Host** bundling the service manager, localhost notebook UI and native Python/Lean execution agent; and (2) an independently deployed **Cloud Server**, providing Google identity integration, optional notebook sync/sharing, Neon PostgreSQL and **one initial private** Neon Object Storage bucket (`notebook-assets`). The desktop launcher does not contain notebook lists, login or local/cloud selection; these belong in the localhost web UI. Cloud never runs user Python/Lean code. Bucket prefixes separate snapshots, assets, datasets and explicitly published outputs; cloud authorization is enforced per notebook and not by prefix. The cloud data provider is a selected platform; operational quotas and deployment constraints still require verification.
