# Development Progress Log — Mathematical Research Notebook

**Document version:** 0.3.10
**Last updated:** 2026-11-03
**Project status:** Phase 0 feasibility — bounded Rust experiment implemented and verified
**Implementation phase:** SPIKE-08A/08B and fixed Windows SPIKE-02A/03A verified; full SPIKE-01/02/03/08 and Phase 0 remain incomplete
**Maintainer:** Product owner and contributors, including Codex agents  
**Repository documentation layout:** `docs/PROJECT-rules-and-descriptions/` (specifications), `docs/LOGS/` (journal), `docs/AGENT-rules/` (seven drafted topic-specific agent policies).
**Related specifications:** `docs/PROJECT-rules-and-descriptions/PRD.md`, `docs/PROJECT-rules-and-descriptions/TRD.md` (draft), `docs/PROJECT-rules-and-descriptions/AFD.md` (draft), `docs/PROJECT-rules-and-descriptions/DBD.md` (draft), `docs/PROJECT-rules-and-descriptions/BSD.md` (draft), `docs/PROJECT-rules-and-descriptions/IPD.md` (draft)

> **Purpose:** This is the operational journal for project delivery. Keep current status easy to scan and maintain an evidence-backed history of decisions, progress, changes, testing, blockers, and next steps. This is **not** an end-user notebook execution log.

## 1. Current Snapshot

| Area | State | Evidence / Notes |
|---|---|---|
| Product requirements | Draft for review | `docs/PROJECT-rules-and-descriptions/PRD.md` v0.1.7; Google sign-in only for optional cloud features; guest local mode remains available |
| Technical requirements | Native-first decision approved; remaining proposals draft | TRD §6.0 / DEC-019; no required Docker/Podman/WSL2/VM; per-platform native validation remains required |
| Application flows | Draft for review | `docs/PROJECT-rules-and-descriptions/AFD.md` v0.1.2 drafted; awaiting review |
| Design brief | Draft for review | `docs/PROJECT-rules-and-descriptions/DBD.md` v0.1.1 created; product-owner review pending |
| Backend schema | Draft for review | `docs/PROJECT-rules-and-descriptions/BSD.md` v0.1.1; Neon PostgreSQL + Neon Object Storage; no migrations executed |
| Implementation plan | SPIKE-08A/08B/02A/03A approved; broader plan draft | Fixed native Lean core experiment complete; pinned Mathlib integration requires separate planning/approval |
| Source implementation | SPIKE-08A/08B verified on Windows x64 MSVC | Default: 2 unit + 15 integration; subprocess feature: 3 unit + 16 loopback + 13 lifecycle tests after handle-identity regression correction. Six Edge smoke groups pass; LOG-023 and LOG-025 |
| Runtime feasibility | Trusted fixed CPython and Lean core fixtures verified on Windows x64 | Lean 4.35.0 exact theorem/empty-axiom checks under unchanged job limits; CPython scalar 385 preserved. Final all-feature suite: 46 tests pass, release/Edge/default exclusion pass; LOG-025. No arbitrary notebook code, Mathlib, sandbox, installer or cross-platform claim |
| Cloud collaboration | Planned for later phase | Not a Phase 0 / first prototype blocker |

**Current phase objective:** SPIKE-03B Gate A.5a extraction pilot complete: four archives decoded on Windows into isolated package layouts, 60 files / 15,575,342 expanded bytes; truncated-input cleanup check passed (LOG-2026-11-03-031). All 709 original archives preserved. Full targeted extraction, loadability and proof execution remain unverified and require separate approval. DEC-019 and proof-execution limits unchanged; no complete Mathlib installation or Phase 0 claim.

## 2. Next Actions (Ordered)

- [x] **NEXT-012** — Implement and verify approved SPIKE-08A after reconciling IPD sequencing. **Evidence:** LOG-2026-11-01-022. This targeted approval supersedes earlier blanket statements that implementation had not been authorized; broader specification review remains pending.
- [x] **NEXT-013** — Implement and verify owner-approved SPIKE-08B using fixed Rust workers, before Python/Lean integration. **Evidence:** LOG-2026-11-02-023. No subprocess HTTP route.
- [x] **NEXT-014** — Plan, implement and verify owner-approved SPIKE-02A fixed managed-native-CPython fixture. **Evidence:** LOG-2026-11-02-024. No HTTP Python route or arbitrary notebook execution.
- [x] **NEXT-015** — Plan, implement and verify separately owner-approved SPIKE-03A fixed native Lean core proof fixtures. **Evidence:** LOG-2026-11-02-025; exact Lean pin and original resource limits preserved. This does not complete SPIKE-03 or authorize arbitrary Lean execution.
- [ ] **NEXT-016** — Owner approval of Gate A.5b: preflight all remaining archive member paths, then incremental isolated extraction of the targeted closure with measured growth and unchanged operational thresholds; stop on unexpected members or budget pressure. Full footprint has no proven upper bound from the four-sample pilot. Keep loadability/proof execution separate. LOG-2026-11-03-031; previous gate history preserved.

- [ ] **NEXT-001** — Review and approve `docs/PROJECT-rules-and-descriptions/PRD.md` v0.1.7 with product owner. **Owner:** Product owner. **Done when:** scope/priorities are explicitly accepted or edits recorded.
- [ ] **NEXT-002** — Review draft `docs/PROJECT-rules-and-descriptions/TRD.md` against PRD, including open architecture decisions, runtime security, and local-to-cloud boundaries. **Owner:** Product owner + Codex. **Dependency:** NEXT-001 review; no implementation authorized.
- [x] **NEXT-003** — Draft `docs/PROJECT-rules-and-descriptions/AFD.md` v0.1.2 for guest research, Google sign-in, syncing, graph failures, and collaboration phase boundaries. **Draft completed; owner review pending; no implementation authorized.**
- [x] **NEXT-004** — Draft `docs/PROJECT-rules-and-descriptions/DBD.md` v0.1.1 for document-first workspace, canvas, desktop host manager and accessibility. **Draft completed; owner review pending; no implementation authorized.**
- [x] **NEXT-005** — Draft `docs/PROJECT-rules-and-descriptions/BSD.md` with local/cloud domain model and schema migrations. **Draft complete; review and SQL details pending.**
- [x] **NEXT-006** — Draft `docs/PROJECT-rules-and-descriptions/IPD.md` with acceptance gates, spikes, dependencies, and test evidence requirements. **Draft completed; owner review pending; no implementation authorized.**
- [ ] **NEXT-007** — Review topic-specific agent rules in `docs/AGENT-rules/`. **Progress:** Seven policies exist and were read for SPIKE-08A; broader owner review remains pending. Root `AGENTS.md` already exists. No skill installation.

- [x] **NEXT-008** — Inspect supplied Karpathy guidelines ZIP and determine whether installation is needed. **Result:** One skill; principles already adapted into agent rules. See `docs/LOGS/SKILLS-EVALUATION.md`. No installation performed.
- [x] **NEXT-009** — Run cross-document consistency audit and reconcile outdated references. **Status:** Historical static audit completed; see `docs/LOGS/CONSISTENCY-AUDIT.md`. Root entrypoint exists; additional stale references found during SPIKE-08A planning are recorded in LOG-2026-11-01-022.

- [x] **NEXT-010** — Write root `AGENTS.md` and package the canonical documentation tree. **Status:** Documentation distribution prepared; product/technical draft approvals remain pending.
- [ ] **NEXT-011** — Review/approve broader draft specifications and unresolved technical decisions. **Status:** Broader review pending; targeted SPIKE-08A approval is recorded separately and does not authorize unrelated implementation.

## 3. Decisions Register

Use stable IDs. Record new decisions here and in the authoritative specification. A change to a previous decision creates a new entry that **supersedes** the old one; do not erase history.

| ID | Date | Decision | Status | Source of truth |
|---|---|---|---|---|
| DEC-001 | 2026-11-01 | Product is open-source, research-first, and local-first. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §§1, 3, 6 |
| DEC-002 | 2026-11-01 | Four cell types: Markdown/LaTeX, interactive Plot, Python, Lean 4. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §8 |
| DEC-003 | 2026-11-01 | Document view is default; canvas is an alternative view of the same cells. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §8 |
| DEC-004 | 2026-11-01 | Data dependencies are directed and cycle-free; conceptual references may be bidirectional. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §§6–8 |
| DEC-005 | 2026-11-01 | Parent changes mark descendants stale; no automatic downstream execution. Deletion preserves downstream cells. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §8 |
| DEC-006 | 2026-11-01 | Guest usage and core execution work offline after first-time provisioning; cloud sync is opt-in. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §§3, 8 |
| DEC-007 | 2026-11-01 | Google is the only cloud sign-in provider; no email/password registration. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §8 |
| DEC-008 | 2026-11-01 | Real-time collaboration is a later beta milestone, not required for the first prototype. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §12 |
| DEC-009 | 2026-11-01 | Maintain `docs/LOGS/PROGRESS.md` for every meaningful development change. | Agreed | `docs/PROJECT-rules-and-descriptions/PRD.md` §17 |
| DEC-010 | 2026-11-01 | Documentation lives under `docs/PROJECT-rules-and-descriptions/`, `docs/LOGS/`, and `docs/AGENT-rules/`; root `AGENTS.md` will later serve as Codex entrypoint. | Agreed | Project documentation layout |
| DEC-011 | 2026-11-01 | Deliver two deployables: installed Desktop Local Host (localhost notebook/runtimes) and independent optional Cloud Server (REST plus real-time transport at P2); P1 launcher required, P0 manual startup permitted. | Agreed | PRD product deliverables; TRD §2; AFD §1A |
| DEC-012 | 2026-11-01 | Desktop launcher owns only local service controls, basic sanitized logs, runtime setup/status, and Open Notebook; localhost web UI owns Google login, guest entry, local/cloud notebook lists and selection, sync and research interactions. | Agreed | PRD product boundary; TRD §2; AFD §1A; DBD §3 |
| DEC-013 | 2026-11-01 | P2 cloud data platform: Neon PostgreSQL + private Neon Object Storage; local SQLite/files unchanged; auth provider still open. | Agreed (platform), validation pending (limits/pricing) | PRD §17 addendum; TRD §16; BSD §§1–2, 9 |
| DEC-014 | 2026-11-01 | Adopt one monorepo with `apps/desktop`, `apps/web`, `apps/local-agent`, `apps/server` and shared `packages`; ship two artifacts (desktop bundle + independently deployed cloud server). | Agreed | TRD, IPD, architecture.md |
| DEC-015 | 2026-11-01 | Start with one private Neon Object Storage bucket `notebook-assets`; organize content by prefixes, authorize through cloud API. | Agreed (initial topology) | BSD, TRD, cloud env example |
| DEC-016 | 2026-11-01 | Rust is the approved language for the local runtime agent; Python remains the mathematical execution kernel. Tauri/launcher implementation remains to be validated. | Agreed | TRD, IPD, PRD, agent architecture rules |
| DEC-017 | 2026-11-01 | Authorize SPIKE-08A only: Rust IPv4 loopback service, OS-random in-memory session capability, exact request authorization, harmless probe, resource limits and verification. Windows is the experiment platform; diagnostic capability handoff is not production authentication. | Agreed; slice verified | Owner instruction; IPD SPIKE-08A; LOG-2026-11-01-022 |
| DEC-018 | 2026-11-01 | Authorize SPIKE-08B: opt-in native Windows supervisor and fixed Rust workers, bounded lifecycle/output/resources, explicit Job Object ownership and cleanup evidence; preserve SPIKE-08A, no HTTP execution or real notebook runtimes. | Agreed; bounded slice verified on 2026-11-02 | Owner approval and resume instructions; IPD; LOG-2026-11-02-023 |
| DEC-019 | 2026-11-02 | Native-first Rust agent with managed native Python/Lean. No mandatory Docker Desktop, Podman, WSL2 or Linux VM. Windows/Linux/macOS Intel/Apple Silicon targets need separate native supervisors/artifact tests; Windows-only implementation now. Portable contracts, OS modules, browser UI; no custom GPU abstraction. Supersedes prior container-first proposals; optional development/CI Docker remains allowed. | Agreed; architecture requirement, not cross-platform implementation evidence | Owner resume decision; TRD §6.0; IPD; architecture.md; LOG-2026-11-02-023 |

**DEC-020 (2026-11-02, agreed):** Owner approved SPIKE-02A's pinned, project-local managed CPython fixture, strict JSONL and reuse of the Windows supervisor. Exact artifact availability/checksum is a prerequisite; no silent version or resource-limit changes, arbitrary notebook code, HTTP Python endpoint or global installation. Source: owner approval/resume instructions, TRD §6.2, IPD and LOG-024.

**DEC-021 (2026-11-02, agreed):** Owner approved SPIKE-03A using existing `leanprover/lean4:v4.35.0`, exact trusted theorem, strict source/toolchain/statement/axiom/process acceptance and the reused Windows supervisor. Resolve memory compatibility without silently changing limits; preserve `--trust=0`. Minimal explicit core imports passed the 128 MiB job gate. Empty-axiom policy is fixture-specific; Mathlib and arbitrary proof execution are excluded. Source: owner approval/resume instructions, TRD §6.3, IPD and LOG-025.

## 4. Open Questions and Blockers

| ID | Topic | Status | Required resolution | Blocking |
|---|---|---|---|---|
| OQ-001 | Native artifact release order/minimum OS versions | Targets decided; delivery validation open | Windows/Linux/macOS Intel/Apple Silicon separate builds, supervisors and tests; Windows spike evidence only | Packaging feasibility |
| OQ-002 | Local agent/backend | Resolved — Rust | Validate Rust process orchestration, security and packaging in Phase 0 | Runtime design |
| OQ-003 | Lean cell execution scope | Open | Notebook-scoped, isolated, or hybrid | Lean integration |
| OQ-004 | Plotting engine and minimum feature subset | Open | Time-box feasibility experiment | Plot cell spec |
| OQ-005 | Portable notebook format | Open | Choose extension/schema/asset packaging | Export/import design |
| OQ-006 | License and commercialization strategy | Open | Decide before public release | Public distribution |

**Known blockers:** None for the bounded SPIKE-08A/08B experiments. Native worker and loopback/browser verification used authorized tool permissions without system changes. All process creation in a parent using this diagnostic supervisor must coordinate temporary inheritable handles; unknown cleanup prevents further runs. Production browser bootstrap, hostile-code isolation and Linux/macOS supervisors are not established. Open decisions above still apply to subsequent work.

## 5. Progress Log (Append New Entries Here)

### LOG-2026-11-01-021 — Lock Rust local agent and synchronize documentation
- **Date:** 2026-11-01
- **Type:** Architecture decision / documentation
- **Status:** Completed (documentation only)
- **Goal:** Align PRD, TRD, IPD and architecture rules with the approved Rust local agent.
- **Changes:** Updated language choice, converted SPIKE-08 into a Rust integration validation, retained Python and Lean as execution runtimes, and kept launcher GUI framework open. Repackaged the complete documentation set.
- **Files affected:** PRD.md, TRD.md, IPD.md, architecture.md, PROGRESS.md.
- **Verification:** Static file checks and ZIP CRC checks only; no application build or runtime tests executed.
- **Next action:** Complete Windows C++ Build Tools installation, run Rust MSVC smoke test, then start Phase 0.


### LOG-2026-11-01-001 — Establish project progress tracking
- **Date:** 2026-11-01
- **Type:** Documentation / process
- **Status:** Completed (documentation change only)
- **Goal:** Create a consistent journal for Codex and human contributors and align the PRD.
- **Changes:** Created `PROGRESS.md` blueprint; updated `PRD.md` to v0.1.3 with development traceability and logging requirements.
- **Files affected:** `PROGRESS.md`, `PRD.md`
- **Related requirements / decisions:** DEC-009; PRD §17
- **Verification:** File creation and content consistency can be checked locally; no application tests were executed.
- **Decisions / rationale:** Record engineering progress separately from user-facing product requirements and execution history.
- **Risks / blockers:** PRD is a draft awaiting product-owner review; implementation state is not verified.
- **Next action:** NEXT-001 — Review `PRD.md` v0.1.7, then draft `TRD.md`.

### LOG-2026-11-01-002 — Adopt docs layout and draft TRD

- **Date:** 2026-11-01
- **Type:** Documentation / architecture proposal
- **Status:** Completed (documentation deliverables only; technical choices remain proposed)
- **Goal:** Align paths with the approved three-folder `docs/` structure and create the next specification.
- **Changes:** Relocated PRD and progress log to canonical paths; updated internal links and progress instructions; drafted `TRD.md` v0.1.4 for review; kept `docs/AGENT-rules/` reserved for later work.
- **Files affected:** `docs/PROJECT-rules-and-descriptions/PRD.md`, `docs/PROJECT-rules-and-descriptions/TRD.md`, `docs/LOGS/PROGRESS.md`
- **Related requirements / decisions:** DEC-010; PRD §§17–18
- **Verification:** Markdown files written and path references checked; no app code, runtime integration, or test suite executed.
- **Decisions / rationale:** Keep technical requirements separate from product requirements; no agent skill installation at this stage.
- **Risks / blockers:** PRD/TRD require product-owner review. Technical choices requiring spikes are not approved architecture.
- **Next action:** Review TRD v0.1.0, then draft AFD only after approval.

### LOG-2026-11-01-003 — Draft application flows

- **Date:** 2026-11-01
- **Type:** Documentation / user journey design
- **Status:** Completed (draft only; acceptance review pending)
- **Goal:** Specify research, recovery, offline, and later collaboration flows aligned with product and technical requirements.
- **Changes:** Created `AFD.md` v0.1.2; documented F-01 through F-12, navigation, states, error-recovery matrix, and phase-specific acceptance checklist. Updated current snapshot and next actions.
- **Files affected:** `docs/PROJECT-rules-and-descriptions/AFD.md`, `docs/LOGS/PROGRESS.md`
- **Related requirements / decisions:** DEC-003 through DEC-009; PRD §§8–10; TRD §1.
- **Verification:** Markdown document created and reviewed for PRD/TRD alignment; no source code, integration, or runtime tests executed.
- **Decisions / rationale:** Retain document-first UX; keep runtime execution manual, local and attributable; distinguish planned P2 from P0 features.
- **Risks / blockers:** Owner review needed; open UX decisions remain in AFD §18.
- **Next action:** Review AFD v0.1.0; draft DBD when AFD content is accepted.

### LOG-2026-11-01-004 — Clarify two-application deployment
- **Date:** 2026-11-01
- **Type:** Documentation / Decision
- **Status:** Completed (documentation only)
- **Goal:** Ensure requirements unambiguously specify desktop localhost host plus separate cloud REST/server deliverable.
- **Changes:** Updated PRD v0.1.4, TRD v0.1.1, AFD v0.1.1 and this log. Explicit desktop launch/start/stop experience and cloud API/real-time boundary; retained phased rollout.
- **Files affected:** `docs/PROJECT-rules-and-descriptions/PRD.md`, `TRD.md`, `AFD.md`, `docs/LOGS/PROGRESS.md`.
- **Related requirements / decisions:** DEC-006, DEC-007, DEC-008, DEC-011.
- **Verification:** Documentation paths and terms checked locally; no executable code or integration tests performed.
- **Risks / blockers:** OS target, launcher framework, and cloud API schema remain open; cloud remains P2.
- **Next action:** Review deployment boundary; proceed to DBD.md.

### LOG-2026-11-01-005 — Draft visual and interaction design brief
- **Date:** 2026-11-01
- **Type:** Documentation / UX specification
- **Status:** Completed (draft only; owner review pending)
- **Goal:** Define design requirements for the two product surfaces without prematurely locking branding or implementation choices.
- **Changes:** Created `docs/PROJECT-rules-and-descriptions/DBD.md` v0.1.1; specified Desktop Local Host Manager, document-first notebook, alternate canvas, shared cell anatomy, Python/Lean/Plot/Markdown treatment, state vocabulary, accessibility and design acceptance scenarios. Updated progress snapshot and next actions.
- **Files affected:** `docs/PROJECT-rules-and-descriptions/DBD.md`, `docs/LOGS/PROGRESS.md`.
- **Related requirements / decisions:** DEC-002 through DEC-008, DEC-011; PRD, TRD, AFD.
- **Verification:** Markdown generated and checked against current documentation; no UI mockups, executable code, integration tests or usability tests were performed.
- **Decisions / rationale:** Preserve document-first UX and independent installed launcher; defer brand palette, plotting library and Lean infoview sizing until validated.
- **Risks / blockers:** Design requires product-owner approval; Lean IDE integration and plot scope are technically unverified.
- **Next action:** Review DBD v0.1.0, then draft BSD with local and cloud schema boundaries.

### LOG-2026-11-01-006 — Correct desktop versus localhost UI ownership
- **Date:** 2026-11-01
- **Type:** Documentation / Decision
- **Status:** Completed (documentation only)
- **Goal:** Enforce thin XAMPP-style desktop manager and user-facing localhost notebook web UI.
- **Changes:** Updated PRD v0.1.5, TRD v0.1.2, AFD v0.1.2, DBD v0.1.1; assigned login, local/cloud notebook lists and sync choices exclusively to localhost web UI. Desktop limited to service controls, basic sanitized logs, setup/health and Open Notebook.
- **Files affected:** `docs/PROJECT-rules-and-descriptions/PRD.md`, `TRD.md`, `AFD.md`, `DBD.md`; `docs/LOGS/PROGRESS.md`.
- **Related requirements / decisions:** DEC-011, DEC-012.
- **Verification:** Document boundaries checked by text inspection; no app code or runtime tests performed.
- **Risks / blockers:** P2 authentication flow and final desktop packaging remain to be validated.
- **Next action:** Review revised docs, then draft BSD.md.

### LOG-2026-11-01-007 — Draft cloud/local schema and cross-document consistency audit
- **Status:** Completed (documentation only); awaiting product-owner review.
- **Goal:** Specify persistence boundaries and ensure prior documents agree on the selected Neon cloud data platform.
- **Changes:** Added `docs/PROJECT-rules-and-descriptions/BSD.md` v0.1.1; updated PRD to v0.1.6 and TRD to v0.1.3 for Neon PostgreSQL + private Neon Object Storage; refreshed AFD/DBD source-version references; updated this journal and DEC-013. Preserved desktop-launcher versus localhost UI ownership.
- **Files affected:** `docs/PROJECT-rules-and-descriptions/{PRD,TRD,AFD,DBD,BSD}.md`; `docs/LOGS/PROGRESS.md`.
- **Related decisions:** DEC-004, DEC-005, DEC-006, DEC-007, DEC-011, DEC-012, DEC-013.
- **Verification:** Text-level consistency audit completed across five specification files; documentation checks only. No source code, SQL migrations, integration tests or cloud credentials were used. External Neon storage capability checked against current Neon documentation.
- **Open risks:** OAuth implementation, exact sync/CRDT protocol, Neon region/pricing/quotas, real schema DDL, first OS and local agent remain pending.
- **Next action:** Review BSD then draft IPD with implementation gates and migration tests.

### LOG-2026-11-01-008 — Draft implementation plan and verify phase alignment

- **Objective:** Produce the sixth core specification without starting implementation; keep phase ordering consistent across documents.
- **Changes:** Created `docs/PROJECT-rules-and-descriptions/IPD.md` v0.1.1, with dependency-ordered work items, Phase 0 spikes, gates, Codex task template, local/cloud ownership and later agent-rules workflow. Updated this PROGRESS journal to v0.1.7 and marked NEXT-006 drafted.
- **Files touched:** `docs/PROJECT-rules-and-descriptions/IPD.md`, `docs/LOGS/PROGRESS.md`.
- **Verification performed:** Compared phase boundaries and nonnegotiable product invariants against PRD v0.1.6, TRD v0.1.3, AFD v0.1.2, DBD v0.1.1 and BSD v0.1.0; static content audit only. No tests or runtime operations performed.
- **Unresolved:** First OS, agent language, Lean cell module semantics, plotting engine, export format, auth implementation; document versions embedded in older cross-references may be stale and should be refreshed during final documentation review.
- **Next step:** Owner review of IPD; then plan topic-specific files for `docs/AGENT-rules/`; create root `AGENTS.md` last; package ZIP after all documents are approved.

### LOG-2026-11-01-009 — Draft Codex agent workflow rules

- **Date:** 2026-11-01
- **Type:** Documentation / Agent policy
- **Status:** Completed (draft only; product-owner review pending)
- **Goal:** Establish a bounded, verifiable task workflow for Codex without creating root `AGENTS.md` or installing skills.
- **Changes:** Created `docs/AGENT-rules/workflow.md` v0.1.0; defined task preparation, scope limits, progress logging, verification and handoff. Adapted four behavioral themes from user-supplied `andrej-karpathy-skills-main.zip` without copying its plugin setup. Refreshed progress snapshot and NEXT-007.
- **Files affected:** `docs/AGENT-rules/workflow.md`, `docs/LOGS/PROGRESS.md`.
- **Related requirements / decisions:** DEC-009, DEC-010, DEC-011, DEC-012; IPD §1–4.
- **Verification:** Checked source ZIP contents and existing IPD/PROGRESS text; reviewed generated Markdown for required sections. No code tests, installs or deployments performed.
- **Decisions / rationale:** One rules file at a time, workflow first. Companion rules and root `AGENTS.md` deferred; avoid duplicating detailed security/testing policy.
- **Risks / blockers:** Companion rules not drafted; owner review pending; historical cross-document version references still need final audit.
- **Next action:** Review `workflow.md` and draft `security.md` as the next agent policy. (Historical planned next step; completed in LOG-2026-11-01-010.)

### LOG-2026-11-01-010 — Draft Codex security rules

- **Date:** 2026-11-01
- **Type:** Documentation / Security policy
- **Status:** Completed (draft only; owner review pending)
- **Goal:** Define security requirements for local execution and browser-to-local-agent boundary, Google sign-in and separately deployed Neon cloud services.
- **Changes:** Created `docs/AGENT-rules/security.md` v0.1.0 covering trust boundaries, untrusted notebook execution, loopback API hardening, identity, storage, sync, collaboration, supply chain, and phase-specific gates. Updated progress summary and next actions.
- **Files affected:** `docs/AGENT-rules/security.md`, `docs/LOGS/PROGRESS.md`.
- **Related decisions:** DEC-006, DEC-007, DEC-008, DEC-009, DEC-011, DEC-012, DEC-013; TRD security section and IPD feasibility requirements.
- **Verification:** Static review against canonical TRD/BSD/workflow and file existence; checked presence of key boundary and acceptance sections. No code, cloud integrations, penetration tests, or installations performed.
- **Security caveat:** Documentation is not proof of secure process sandboxing or deployed protection; operating-system isolation needs validation.
- **Next action:** Review `security.md`, then draft `code-quality.md`. Defer root `AGENTS.md` and final ZIP.

### LOG-2026-11-01-011 — Draft Codex code quality rules

- **Date:** 2026-11-01
- **Type:** Documentation / Agent policy
- **Status:** Completed (draft only; owner review pending)
- **Goal:** Define code-level quality and review discipline for Codex without settling open platform or architecture decisions.
- **Changes:** Created `docs/AGENT-rules/code-quality.md` v0.1.0 covering design simplicity, minimal changes, typed boundaries, graph invariants, runtime separation, errors, review checks, and technical debt. Updated this journal snapshot and NEXT-007.
- **Files affected:** `docs/AGENT-rules/code-quality.md`, `docs/LOGS/PROGRESS.md`.
- **Related requirements / decisions:** DEC-001 to DEC-013 where relevant; IPD Phase 0–2, TRD, workflow.md and security.md.
- **Verification:** Checked canonical Markdown file existence, expected sections, and document references; no application tests, deployment, dependency install, or runtime integration performed.
- **Decisions / rationale:** Adapt useful behavioral themes from provided Karpathy skills ZIP without copying tool-specific configuration; reserve testing specifics for `testing.md`.
- **Risks / blockers:** Product-owner review pending; first OS, local agent implementation, Lean scope and plotting engine unresolved.
- **Next action:** Review `code-quality.md`, then draft `testing.md`. Root `AGENTS.md` and ZIP deferred.

### LOG-2026-11-01-012 — Draft Codex testing and verification rules

- **Date:** 2026-11-01
- **Type:** Documentation / Agent policy
- **Status:** Completed (draft only; owner review pending)
- **Goal:** Define evidence-based testing expectations across notebook core, local runtimes, local host, cloud, offline sync, and later collaboration.
- **Changes:** Created `docs/AGENT-rules/testing.md` v0.1.0 with test levels, graph invariants, Python/Lean verification, security, recovery, cloud integration, milestone gates, and reporting expectations. Updated NEXT-007.
- **Files affected:** `docs/AGENT-rules/testing.md`, `docs/LOGS/PROGRESS.md`.
- **Related requirements:** PRD, TRD, BSD, IPD milestone exit criteria; `workflow.md`, `security.md`, `code-quality.md`.
- **Verification:** Static check of file creation and required sections. No application, runtime, network, CI, or security tests performed; project implementation remains unverified.
- **Decisions / rationale:** Require real runtime evidence when claiming Python or Lean correctness; avoid locking test frameworks before Phase 0.
- **Risks / blockers:** OS/platform/tool selection and real runtime feasibility remain open; draft awaits owner review.
- **Next action:** Review `testing.md`; draft `architecture.md`. Root `AGENTS.md` and final ZIP remain deferred.

### LOG-2026-11-01-013 — Draft Codex architecture rules

- **Date:** 2026-11-01
- **Type:** Documentation / Agent policy
- **Status:** Completed (draft only; owner review pending)
- **Goal:** Define explicit boundaries among desktop service launcher, localhost notebook UI, local Python/Lean runtimes, and independently deployed cloud API.
- **Changes:** Created `docs/AGENT-rules/architecture.md` v0.1.0; updated NEXT-007 and document version. Preserved unresolved implementation choices and phase boundaries.
- **Files affected:** `docs/AGENT-rules/architecture.md`, `docs/LOGS/PROGRESS.md`.
- **Related decisions:** DEC-001–DEC-013; PRD, TRD, AFD, DBD, BSD, IPD.
- **Verification:** Static cross-document review and existence/content checks only. No application code, integration tests, security tests or deployments were performed.
- **Open issues:** OS target, local agent implementation, Lean multi-cell scope, detailed sync protocol, plotting stack.
- **Next action:** Review `architecture.md`, then draft `docs/AGENT-rules/documentation.md`; defer root `AGENTS.md` and final ZIP.

### LOG-2026-11-01-014 — Draft Codex documentation rules

- **Date:** 2026-11-01
- **Type:** Documentation / Agent policy
- **Status:** Completed (draft only; owner review pending)
- **Goal:** Define canonical document ownership, cross-document consistency, change-impact review, and evidence-backed progress logging.
- **Changes:** Created `docs/AGENT-rules/documentation.md` v0.1.0 and updated the agent-rule snapshot. No product requirements or implementation contracts changed.
- **Files affected:** `docs/AGENT-rules/documentation.md`, `docs/LOGS/PROGRESS.md`.
- **Related requirements / decisions:** DEC-001–DEC-013 where applicable; PRD, TRD, AFD, DBD, BSD, IPD; workflow, testing, architecture, and security rules.
- **Verification:** Verified canonical file paths and Markdown sections, plus updated progress log placement. No application, runtime, security, network, or CI tests performed.
- **Risks / blockers:** All documents remain drafts pending product-owner review; open technical choices remain unresolved.
- **Next action:** Review `documentation.md`, then draft `docs/AGENT-rules/definition-of-done.md`; do not create root `AGENTS.md` or final ZIP yet.


### LOG-2026-11-01-015 — Draft Codex definition-of-done rules

- **Date:** 2026-11-01
- **Type:** Documentation / Agent policy
- **Status:** Completed (draft only; owner review pending)
- **Goal:** Define objective task completion, blocked/partial states, and evidence requirements for Codex.
- **Changes:** Created `docs/AGENT-rules/definition-of-done.md` v0.1.0. Updated current agent-rule tracking; relocated the previously misplaced historical LOG-013 into chronological order without changing its contents.
- **Files affected:** `docs/AGENT-rules/definition-of-done.md`, `docs/LOGS/PROGRESS.md`.
- **Related requirements:** PRD acceptance criteria, IPD exit gates, testing/security/documentation/workflow rules.
- **Verification:** Verified Markdown file exists, mandatory sections and status vocabulary appear, log entries remain present and ordered. No application tests, cloud integrations, or runtime execution performed.
- **Decisions:** Completion must be evidenced; documentation draft completion is distinct from approval and implemented behavior.
- **Risks / blockers:** Seven agent-rule drafts still require owner review and a final consistency audit; technical choices remain open.
- **Next action:** Review agent-rule set, assess ZIP skills, run final document consistency audit. Defer root `AGENTS.md` and ZIP packaging.

### LOG-2026-11-01-016 — Evaluate supplied Karpathy coding skill

- **Date:** 2026-11-01
- **Type:** Research / Documentation
- **Status:** Completed (evaluation only)
- **Goal:** Determine which instructions from the supplied archive are appropriate for Codex.
- **Changes:** Reviewed ZIP structure and the sole `karpathy-guidelines/SKILL.md`; documented principles, existing rule mappings, platform-specific installation caveats, and recommendation in `docs/LOGS/SKILLS-EVALUATION.md`.
- **Files affected:** `docs/LOGS/SKILLS-EVALUATION.md`, `docs/LOGS/PROGRESS.md`.
- **Verification:** ZIP entries inspected and mapped to existing `workflow.md`, `code-quality.md`, `testing.md`, and `definition-of-done.md`. No skill installed; no application tests run.
- **Decisions:** Avoid redundant skill installation; keep project-specific rules canonical.
- **Risks / blockers:** Full documentation audit still pending; package metadata and upstream licensing should be rechecked if redistributing verbatim materials.
- **Next action:** Audit all documents and rules for consistency before writing final root `AGENTS.md`.

### LOG-2026-11-01-017 — Final static documentation consistency audit
- **Date:** 2026-11-01
- **Type:** Documentation audit / metadata correction
- **Status:** Completed (static text/path audit only)
- **Goal:** Verify canonical docs layout, agreed product boundaries, release phases, rules alignment and progress metadata before root agent entrypoint authoring.
- **Changes:** Created `docs/LOGS/CONSISTENCY-AUDIT.md`; corrected outdated PRD version in snapshot, updated drafted agent-rule folder description, sorted DEC-010/DEC-011 row ordering, and updated next actions. Historical progress entries retained unchanged.
- **Files affected:** `docs/LOGS/PROGRESS.md`, `docs/LOGS/CONSISTENCY-AUDIT.md`.
- **Verification:** Confirmed canonical 6 specification files, 7 agent-rule files, and log documents exist; checked referenced `docs/...md` files; compared key product invariants and phase boundaries. No source code, app tests, database migrations, runtime setup, deployment or security penetration tests were run.
- **Risks / blockers:** Specifications and agent rules are still drafts; technical choices and threat mitigations require implementation validation.
- **Next action:** Product owner reviews audit findings; afterward author root `AGENTS.md` and build final ZIP.

### LOG-2026-11-01-018 — Root Codex entrypoint and documentation distribution
- **Date:** 2026-11-01
- **Type:** Documentation / Packaging
- **Status:** Completed (documentation only)
- **Goal:** Add a concise root instruction router and distribute the canonical documentation tree.
- **Changes:** Created root `AGENTS.md` pointing to the six project specs, seven agent policies, and the development journal. Packaged the root entrypoint and canonical `docs/` tree; reconciled next-action statuses.
- **Files affected:** `AGENTS.md`, `docs/LOGS/PROGRESS.md`, distribution ZIP.
- **Verification:** Checked archive membership, required file names, duplicate paths, and archive integrity; no application/runtime tests performed.
- **Decisions:** Preserve topic-specific rules as canonical; root entrypoint contains concise routing and safety invariants rather than duplicating full policy documents.
- **Risks / blockers:** Specifications remain drafts; OS, local agent, Lean scope, plotting engine, OAuth implementation, license and other open choices require validation.
- **Next action:** Product owner reviews the package, then authorizes Phase 0 feasibility work and resolves only decisions required for that phase.

### LOG-2026-11-01-019 — Environment template and third-party setup guidance
- **Date:** 2026-11-01
- **Type:** Documentation / Configuration
- **Status:** Completed (template only)
- **Goal:** Provide one safe reference `.env.example` for the installed localhost host and separately deployed cloud API.
- **Changes:** Created root `.env.example` with annotated development values; documented Google Cloud OAuth client, Neon PostgreSQL connection string, and Neon Object Storage setup and branch-scoped S3 credentials. Intentionally omitted unsettled auth-session secrets and collaboration configuration.
- **Files affected:** `.env.example`, `docs/LOGS/PROGRESS.md`.
- **Verification:** Checked template was created and has expected variable names; no credentials were provisioned, no app was run, and no third-party connectivity was tested.
- **Risks / blockers:** Runtime env var names and OAuth callback route must be confirmed against actual implementation in relevant phases; cloud secrets must never be shipped with desktop binaries.
- **Next action:** Review the proposed environment contract when selecting implementation stack and cloud auth provider.

### LOG-2026-11-01-020 — Monorepo and Neon bucket contract
- **Date:** 2026-11-01
- **Type:** Architecture / documentation / configuration
- **Status:** Completed (documentation only)
- **Decisions:** DEC-014 (four app workspaces, two distributed outputs), DEC-015 (one initial private Neon bucket).
- **Changed files:** `PRD.md` v0.1.7; `TRD.md` v0.1.4; `BSD.md` v0.1.1; `IPD.md` v0.1.1; `docs/AGENT-rules/architecture.md` v0.1.1; `docs/LOGS/PROGRESS.md` v0.2.9; root `.env.example` (index); new `apps/local-agent/.env.example` and `apps/server/.env.example`.
- **Verification:** Paths and expected text checked; no application execution, live Neon bucket creation or deployment performed.
- **Next:** Review proposed path/config variable names with Codex during Phase 0; test Neon integration in cloud phase.

### LOG-2026-11-01-022 — SPIKE-08A Rust loopback service and authorization

- **Date:** 2026-11-01
- **Type:** Feature / Test / Documentation
- **Status:** Done — only the approved SPIKE-08A scope
- **Goal:** Prove a bounded Rust localhost authorization boundary before integrating executable runtimes.
- **Authorization and sequencing:** Owner approved implementation with a service-generated cryptographic capability, superseding the earlier planning suggestion of a supplied token. Reconciled IPD before writing application code: SPIKE-08A precedes SPIKE-01/02/03 integration; Rust remains approved; no production OS/framework decision or general monorepo scaffolding.
- **Implementation:** Bind only `127.0.0.1`, default ephemeral port; derive Host/Origin from the actual listener. Generate 256 bits of OS entropy per service instance. Validate exact single Host/Origin/capability headers and fully validate the body before incrementing a harmless in-memory probe counter. Reject CORS preflights, unsupported methods, malformed inputs, oversized bodies and stale session capabilities. Bounds: 1 KiB body, 32 headers/8 KiB HTTP buffer, eight active connections, five-second connection deadline, two-second shutdown drain then abort/join. No runtime, filesystem, notebook or cloud endpoint.
- **Diagnostic exchange:** Normal startup never reveals the capability. Explicit Windows diagnostic mode checks stdin/stdout are pipes, sends capability only through the trusted harness's in-memory IPC, and keeps application logs on stderr. Browser fixture contains no secret, runs only on explicit activation, clears its password field and uses no persistent web storage. The harness simulates manual entry over an isolated browser's in-memory DevTools connection. This is not a production authentication design.
- **Dependencies:** Five exact direct crates plus Cargo.lock: Hyper 1.12.0, hyper-util 0.1.21 (Tokio IO adapter), http-body-util 0.1.5, Tokio 1.54.1, getrandom 0.4.3. Hyper is used directly to bound connections before HTTP routing; no Axum layer, npm dependencies or global installs. Targeted upstream API/RustSec review is linked in the package README; no exhaustive transitive dependency audit was run.
- **Changed files:** `.gitignore`; `apps/local-agent/Cargo.toml`, `Cargo.lock`, `README.md`, `src/lib.rs`, `src/main.rs`, `tests/loopback_boundary.rs`, `tests/fixtures/diagnostic.html`, `diagnostic.js`, `diagnostic.css`, `scripts/browser-smoke.ps1`, `browser-smoke.mjs`; `docs/PROJECT-rules-and-descriptions/IPD.md`; this journal. Existing local `.env` was not read, loaded or modified.
- **Requirements:** IPD SPIKE-08A/SPIKE-08 and partial SPIKE-01 evidence; TRD §§2, 9, 12 and DECIDED-T02; security.md §3; DEC-016/017. Future PY-01, LE-01, GR-03 and LO-02 remain unfulfilled by this probe.
- **Environment:** Windows x64 build 26200; Rust/Cargo 1.99.1, `x86_64-pc-windows-msvc`, installed MSVC linker; Node 22.14.0; actual Edge smoke reported `Edg/156.0.4314.58`. No system configuration changed.
- **Verification — PASS:** `cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check` (exit 0); `cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets -- -D warnings` (exit 0; Cargo emitted a filesystem hard-link/cache-copy fallback warning, no Clippy findings); `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline` with loopback access (2 unit + 15 integration passed, 0 failed/ignored); `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release` (exit 0); `git diff --check` (exit 0 after removing a newly introduced Markdown trailing space).
- **Verification — browser PASS:** `powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1` (exit 0). Six reported groups: opening causes zero invocations; explicit action succeeds and clears input with empty local/session storage and cookies; missing capability adds zero invocations; hostile-origin preflight/simple fetch/form add zero; explicitly opaque data-page origin adds zero; actual process restart rejects previous capability and exits gracefully with sanitized logs. Temporary browser profile cleanup succeeded. No capability values were captured in evidence.
- **Initial failures and corrections:** Sandbox `cargo check` failed resolving crates.io; authorized network access downloaded dependencies and compilation succeeded. Sandboxed tests initially passed 2 unit tests but blocked 13 integration cases with Windows socket error 10013; the same suite was rerun with loopback access. One subsequent test incorrectly measured Windows delayed connection refusal inside shutdown-drain timing; separated that check and all 17 Rust tests passed. Browser startup polling was bounded to avoid lingering polling on failure, then the final browser smoke passed.
- **Security scope and residual risk:** Protect the browser-to-local-service request boundary; no claim of process sandboxing, safe arbitrary notebook execution, same-user malware resistance, locked/zeroized memory, guaranteed constant-time machine code or production bootstrap. A trusted harness can read its own IPC; users must never tee/persist that channel. Connection limits bound resource use but do not defeat repeated local denial of service. Browser restrictions can reject requests before the service, so raw TCP negative tests independently assert zero handler invocations. DNS rebinding was simulated with hostile Host values on real loopback sockets, not external DNS changes.
- **Not verified:** Python/Lean/Mathlib, subprocess lifecycle, filesystem containment, installer/package distribution, cross-platform parity, full offline notebook workflow, entropy failure injection, interactive Ctrl+C, product visual/accessibility acceptance, sustained adversarial load and full transitive dependency audit. These are outside this slice.
- **Documentation review:** DBD §§7.1–7.6 retained for future UI; no product design changed. Historical LOG-021's Build Tools next step is superseded by owner-reported prior smoke success and this actual release build. Some older policy text still describes Rust as undecided despite DEC-016; approved Rust decisions govern. AFD F-08's `GC-*` reference should eventually map to GR-09; theme rollout timing and old source-version metadata remain broader documentation follow-ups. Historical root `.env.example` references describe a file absent from this checkout; per-app templates exist. Historical entries remain intact.
- **Next action:** Propose and obtain scope approval for the next minimal Rust subprocess-lifecycle experiment; keep SPIKE-01, full SPIKE-08, runtime security and Phase 0 incomplete.

### LOG-2026-11-02-023 — Resume and complete SPIKE-08B; native-first decision

- **Date:** 2026-11-02 (Asia/Jakarta)
- **Type:** Feature / Fix / Test / Architecture decision / Documentation
- **Status:** Done — only the approved trusted-worker Windows SPIKE-08B experiment. SPIKE-01, full SPIKE-08, native sandboxing, cross-platform support and Phase 0 remain incomplete.
- **Recovery evidence:** Read repository entrypoint/rules, PRD, TRD, IPD and journal; inspected source, tests, Git status/diff. Checkout began clean at `0f79c91`; despite its SPIKE-08A commit title it already contained partial SPIKE-08B code, feature/dependency wiring and the IPD scope paragraph. Preserved that work. No durable SPIKE-08B test evidence existed in the journal, so current verification was executed anew. Historical LOG-022 is unchanged.
- **Decisions:** DEC-018 records the existing scoped approval. DEC-019 records the owner's finalized native-first architecture, explicitly superseding earlier container-first proposals. No container-first canonical requirement was found in the inspected TRD/IPD; the new decision is recorded without inventing or rewriting a historical log. No Docker/Podman/WSL2/VM dependency, cloud, SQLite, Python/Lean execution or product UI was added.
- **Implementation:** Fixed worker scenarios, Windows creation-time Job Object assignment and membership check before resume, non-inherited job handle, explicit stdio whitelist, sanitized `SystemRoot`-only worker environment, no-window descendants, bounded alternating output reads, two-run concurrency admission, cooperative EOF/forced cancellation, wall/CPU/memory/process limits, immutable terminal outcomes, shutdown join and admission closure. Root exit always cleans descendants. Cleanup requires zero job activity, retained process handles signaled, root exited and pipe writers closed; uncertainty poisons admission. Setup failure before creation is recoverable; post-creation uncertainty remains fail-closed.
- **Bounds:** 64 KiB per stream; 4 KiB reads and no output queues; two concurrent runs; three worker-process job limit; 128 MiB committed-memory job limit; two seconds aggregate user CPU; five seconds wall time after creation (15 seconds CPU fixture); 250 ms cooperative grace; two-second cleanup observation; bounded PID query capacity 16. These are diagnostic parameters, not production SLAs or hostile-code isolation.
- **Changed files this resumed session:** `AGENTS.md` (correct stale documentation-only status); `apps/local-agent/README.md`; `src/subprocess/mod.rs`, `src/subprocess/windows.rs`, `src/bin/spike-worker.rs`, `src/bin/spike-supervisor.rs`, `tests/subprocess_lifecycle.rs`, `tests/loopback_boundary.rs` under `apps/local-agent`; `docs/PROJECT-rules-and-descriptions/TRD.md`, `IPD.md`; `docs/AGENT-rules/architecture.md`; this journal. PRD/DBD product boundaries checked; no product UI amendment needed.
- **Preserved slice wiring/dependencies:** Existing `apps/local-agent/Cargo.toml`, `Cargo.lock` and `src/lib.rs` already contained `subprocess-spike`, required-feature diagnostic targets and optional Windows `windows-sys = 0.61.2`. No new package/global install or system setting changes during resumption. Direct Win32 bindings avoid an extra process framework. Microsoft API/provenance references are linked in README; no exhaustive dependency audit performed.
- **Environment:** Windows x64 10.0.26200.0; Rust 1.99.1 (`58cf8f9c3`), Cargo 1.99.1, stable `x86_64-pc-windows-msvc`; Node 22.14.0; Edge `156.0.4314.58`. Linux/macOS not run.
- **Verification PASS — formatting/lint:** `cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check`; `cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings`. Exit 0. Cargo emitted filesystem hard-link/cache-copy fallback warnings, no Clippy findings.
- **Verification PASS — SPIKE-08A normal features:** `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline`: 2 unit + 15 loopback integration tests passed, zero failures/ignored; feature-gated lifecycle file ran zero tests as intended.
- **Verification PASS — combined feature suite:** `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike`: 2 unit + 16 loopback + 13 lifecycle tests passed, zero failures/ignored. Includes authorization during a live diagnostic worker, missing HTTP execution route, precise raw output/nonzero exit, queried limits and actual memory/process/CPU fixtures, concurrent admission/recovery, root/descendant teardown and pipe closure, idempotent/late cancellation, cooperative vs forced shutdown, fail-closed setup/cleanup failures, enclosing jobs, environment/handle inheritance, unknown arguments, and external supervisor kill before resume and with a ready three-process tree. No fake Python/Lean evidence.
- **Verification PASS — release:** `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --features subprocess-spike`; `& ./apps/local-agent/target/release/spike-supervisor.exe smoke`. Exit 0; eight fixed scenarios: Emit 0, Fail 7, Flood OutputLimit/3758096385, RootExit 0, Memory 23, ProcessLimit 25, Cpu 3221225540, Inheritance 0; all report confirmed cleanup. CPU integration fixture additionally checks actual job user-time accounting at least 20,000,000 ticks, not only a nonzero exit.
- **Verification PASS — default artifact exclusion:** `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --no-default-features --bins --target-dir apps/local-agent/target/default-feature-check` exited 0. `Get-ChildItem apps/local-agent/target/default-feature-check/release/*.exe` listed only `notebook-local-agent.exe`. Future staging must allowlist this executable; old opt-in binaries in another target directory are not removed by Cargo. No installer/release package was created.
- **Verification PASS — browser:** `powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1` exited 0. All six groups passed: no auto-invocation on open; explicit success with input cleared/no persistent storage; missing capability; hostile preflight/simple/form; opaque Origin; restart invalidation, graceful shutdown and sanitized logs. Existing diagnostic manual exchange remains non-production authentication.
- **Verification PASS — diff:** `git diff --check` exited 0; Git reports expected LF-to-CRLF conversion notices. No application secrets were read or logged; no existing local `.env` was loaded.
- **Failures discovered and corrected:** First resumed serial lifecycle run passed 10/11; cancellation could not confirm cleanup because `JobObjectBasicProcessIdList` returned Windows error 234 with assigned=4/count=3. Bounded enumeration gained headroom and all descendant fixtures explicitly use no-window creation; tests then passed 11/11. Expanded parallel suite initially failed 7/13 lifecycle cases (a diagnostic rerun failed 5/13): terminated workers still had open pipe writers. Unrelated broad-inheritance test-parent process launches raced temporary inheritable stdio handles. Added a shared creation-only mutex for all such parent launches, retaining actual parallel execution; the full 13 tests passed. No test was removed, ignored, or changed to accept unconfirmed cleanup. RootExit's unfinished EOF handshake was completed; failure paths now RAII-clean disposable test supervisors. Prior interrupted-session test claims are not promoted to evidence here.
- **Windows API limitations:** The handle-list API requires inheritable handles; uncoordinated broad-inheritance spawning by future libraries could leak temporary stdio handles. All parent spawns must use the creation lock or a reviewed alternative. Job accounting alone does not establish signaled processes/closed pipes. Bounded PID query or observation failure remains unconfirmed. Nested-job compatibility was tested with one compatible and one restrictive enclosing fixture, not every launcher/security product. Creation-time job-list support requires Windows 10+ APIs; only the listed build was tested. Synchronous OS creation/join calls cannot guarantee hard deadlines against a stuck kernel/driver. Memory is committed virtual memory; CPU is aggregate user time, not a rate cap. Post-creation setup errors request cleanup through RAII and poison the supervisor; not every Win32 failure point was injected.
- **Residual scope/security:** Trusted workers only; no filesystem/network sandbox, same-user malware defense, anti-tampering/signature guarantee, arbitrary descendant-churn proof, disk quota, production browser bootstrap or packaging validation. Worker path is fixed to a trusted executable directory. Linux/macOS supervisors and native per-architecture artifacts are future work. Job Objects must never be represented as secure hostile notebook isolation; no Docker workaround was introduced.
- **Next action:** NEXT-014 — propose the smallest fixed managed-native-CPython fixture under SPIKE-02 / remaining SPIKE-08, with explicit interpreter path/environment/provisioning and typed-output contract before implementation. Keep HTTP execution and arbitrary notebook code outside that first proposed slice.

### LOG-2026-11-02-024 — Complete fixed managed-native CPython SPIKE-02A

- **Date:** 2026-11-02 (Asia/Jakarta)
- **Type:** Feature / Fix / Test / Documentation
- **Status:** Done — approved Windows trusted-fixture scope only. Full SPIKE-02, SPIKE-01, SPIKE-08, sandbox isolation, cross-platform support and Phase 0 remain incomplete.
- **Recovery:** Resumed clean checkpoint `74a6dcf` after the usage-limit interruption; preserved the existing feature/dependency wiring, private launch specification, parser and tests. Re-read current instructions, applicable runtime/security/testing/DoD requirements and latest journal. Initial state contained a reproducible Python descendant-readiness failure; no final SPIKE-02A verification was assumed from the checkpoint. Earlier progress entries are unchanged.
- **Availability/provenance gate (prior session, revalidated locally):** uv 0.13.6 (`329bf9448`, Windows x64) listed `cpython-3.13.18-windows-x86_64-none` with python-build-standalone release 20261026, standard GIL, `install_only_stripped`. Exact archive: `https://releases.astral.sh/github/python-build-standalone/releases/download/20261026/cpython-3.13.18%2B20261026-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`. GitHub asset digest, release SHA256SUMS and downloaded archive agreed on `7369f7a35f261222a6ac8b3a87c1c88eeebee8af945d85346202591a64038dd3`. The cached archive hash was checked again on resume; BUILD is 20261026 and installed executable/DLL hashes match the new manifest. This is Astral's binary distribution, distinct from the official python.org 3.13.18 security source release and its source checksums. No version substitution.
- **Provisioning already performed:** `uv python install cpython-3.13.18-windows-x86_64-none --install-dir B:/mathematician-notebook/apps/local-agent/target/python-managed --no-bin --no-registry --no-config --cache-dir B:/mathematician-notebook/apps/local-agent/target/uv-cache` succeeded in the interrupted session. Installation was reused on resume, with no duplicate download/install. Added a reproducible script that validates catalog/archive before a new installation and reuses an existing validated installation; `-VerifyOnly` performs no execution/network/install. No global PATH, registry, system Python, execution policy or uv configuration changes. No pip/package installation.
- **Implementation:** `python-spike` depends on `subprocess-spike`; private trusted LaunchSpec feeds the existing Job Object supervisor, creation synchronization, bounded capture, cancel/timeout, cleanup and admission logic. No second manager or HTTP route. Canonical fixed interpreter/install containment, required runtime files, BUILD marker and x64 PE validation precede process launch; the trusted fixture checks actual CPython implementation/version/64-bit/executable identity/isolation before math. Absolute script path contains a space. Only `SystemRoot` enters the worker environment. Flags `-I -S -B -u`; no runtime PATH/uv discovery. All previous limits remain unchanged.
- **Protocol:** Strict UTF-8 JSONL v1: required ready then exactly one scalar.int result 385; identity probe is ready-only. Exact field/type/value checks, signed 64-bit scalar range, nonzero u32 PID, unknown/duplicate fields/events rejection, missing/reordered/trailing/malformed/invalid-UTF-8 rejection. Maximum record 4096 bytes excluding LF; stdout/stderr 65536 each. Result acceptance requires exit zero, Exited reason, confirmed cleanup and pipe closure. Parsing happens after bounded capture; no incremental product execution protocol. A valid printed result followed by exit 7 is rejected.
- **Tests:** Positive identity/repeated math; space-containing fixture path; missing executable/startup recovery; private-validator missing/outside/mismatched-build/invalid-PE/wrong-architecture cases; synthetic wrong-version and protocol-negative cases; environment canaries, local json/sitecustomize traps; cancellation, timeout, output overflow, two-run admission and recovery; root-before-descendant exit; supervisor kill with retained Python process handles. Existing Rust-worker handle/limit/nested-job and HTTP authorization tests remain, with an explicit `/python` 404 check. Negative validation fixtures never execute their fake binaries; wrong-version rejection is synthetic, not an installed alternate Python.
- **Changed files across this slice:** Preserved checkpoint changes to `apps/local-agent/Cargo.toml`, `Cargo.lock`, `src/lib.rs`, `src/subprocess/mod.rs`; completed `src/subprocess/windows.rs`, `src/python_spike.rs`, `src/bin/spike-python.rs`, `tests/python_fixture.rs`, `tests/loopback_boundary.rs`; moved Python worker to `tests/fixtures/python/fixed worker.py`, added `json.py` and `sitecustomize.py` import traps; added `python-spike-manifest.json`, `scripts/provision-python-spike.ps1`; updated package README, TRD, IPD and this journal. Existing target ignore already covers runtime/cache/build artifacts; no unrelated scaffolding.
- **Dependencies:** Optional exact serde 1.0.228 / serde_json 1.0.145, lockfile committed in checkpoint; serde derive supplies duplicate-field checks and strict typed schemas. Initial offline build lacked serde; authorized Cargo fetch/build obtained the approved dependencies in the prior session. No dependency downloads on resume and no exhaustive advisory/transitive audit claimed.
- **Environment:** Windows x64 build 26200; Rust/Cargo 1.99.1 MSVC; uv 0.13.6; Node 22.14.0; Edge 156.0.4314.58. No Linux/macOS verification.
- **PASS — provisioning verification:** `powershell -NoProfile -File apps/local-agent/scripts/provision-python-spike.ps1 -VerifyOnly` and the same command without `-VerifyOnly` both exited 0 and reused/checked installed hashes without launching Python or downloading. The fresh-install branch of the new wrapper was not rerun because the approved installation already exists; the exact underlying uv provisioning command above was actually executed. No claim of clean-machine installer validation.
- **PASS — format/lint:** `cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check`; `cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings` exited 0.
- **PASS — default regressions:** `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline`: 2 unit + 15 loopback tests, no failures/ignored; diagnostic test files correctly run zero tests without their features.
- **PASS — SPIKE-08B regressions:** `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features subprocess-spike`: 2 unit + 16 loopback + 13 lifecycle tests, no failures/ignored; Python tests correctly feature-excluded.
- **PASS — complete Python feature:** `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --features python-spike`: 4 unit + 16 loopback + 5 Python integration + 13 Rust lifecycle tests = 38, no failures/ignored. Python provisioning is required; enabled Python tests do not silently skip missing runtimes.
- **PASS — release/measurement:** `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --features python-spike`; `& ./apps/local-agent/target/release/spike-python.exe smoke`. Exit 0; final measured identity 131 ms / 781250 user-CPU ticks, math 99 ms / 625000 ticks, both exit 0/confirmed cleanup. Earlier interrupted-session 81/74 ms probes are historical observations, not final measurements. One tick is 100 ns; these are local samples, not performance SLAs. No resource-limit increase.
- **PASS — default artifact exclusion:** `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --no-default-features --target-dir apps/local-agent/target/default-python-exclusion` exited 0. `Get-ChildItem apps/local-agent/target/default-python-exclusion/release/*.exe` lists only `notebook-local-agent.exe`. Explicit staging allowlists remain necessary; Cargo does not delete old feature-built binaries elsewhere.
- **PASS — browser/diff:** `powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1` exited 0; all six prior groups passed (idle/no auto-invocation, explicit success/storage clearing, missing capability, hostile cross-origin requests, opaque Origin, restart invalidation/shutdown/sanitized logs). `git diff --check` exited 0 with only Git LF-to-CRLF notices.
- **Failures/corrections:** Reproduced Python readiness failure; tracing showed it was specifically RootExit with a live descendant and no second ready event. Explicit stdout/stderr redirection alone did not resolve it. Giving the leaf its own NUL stdin instead of the root's shared pipe resolved startup blocking while root awaited EOF. All descendant cancellation/root-exit tests then passed; temporary trace markers were removed, bounded failure diagnostics retained. Clippy identified one needless borrow, corrected. Sandboxed PowerShell refused the verification script with AuthorizationManager; the same read-only command passed with authorized tool permissions, without execution-policy changes. Previous session's final diagnostic command was not executed because automatic approval review hit a usage limit, not because the action was determined unsafe; verification has now resumed successfully.
- **Limitations:** Trusted repository fixture and installation only. Hash/build checks do not eliminate same-user tampering/TOCTOU; no filesystem/network sandbox, arbitrary notebook execution, general kernel, production browser bootstrap, runtime-update mechanism, clean-machine installer or cross-platform support. Offline means runtime tests performed no provisioning/download or uv invocation; system networking was not disabled. The checkout is required at runtime, so diagnostics are not relocatable production packages. Existing synchronous OS-call and shared-parent creation-lock limitations from LOG-023 remain. No claim of all Win32 failures injected or every Windows build supported.
- **Next action:** NEXT-015 — review this evidence and plan a separately approved fixed native Lean valid/invalid-proof slice under SPIKE-03. Keep broader execution security and Phase 0 gates open.

### LOG-2026-11-02-025 — Complete trusted native Lean core proof SPIKE-03A

- **Date:** 2026-11-02 (Asia/Jakarta)
- **Type:** Feature / Fix / Test / Documentation
- **Status:** Done — approved Windows trusted-fixture scope only. Full SPIKE-03/01/08, Mathlib integration, arbitrary proof execution, runtime sandboxing, cross-platform support and Phase 0 remain incomplete.
- **Recovery:** Resumed from `68dd6fa` with ten untracked Lean fixture/pin files and an ignored minimal preflight file; no staged/tracked application changes or Lean checkpoint commit. Preserved valid work and prior CPython/Rust behavior. Reused the installed toolchain; no installation, download, global PATH/registry/configuration change or ignored-target artifact committed. Replaced the preliminary IO.sleep fixture only after its measured resource failure, retaining timeout/cancellation coverage via a fixed stdin wait.
- **Pin and identity:** `leanprover/lean4:v4.35.0`, commit `eb6cafb7290e8bd5f2937522d8d804f58f02bafc`, Release `x86_64-w64-windows-gnu`, PE machine 0x8664. Existing Elan 4.2.4; matching Lake 5.0.0-src+eb6cafb inspected during planning, not used for execution/builds. Executable location is the fixed Elan toolchain's `bin/lean.exe`, resolved in the parent, never via runtime PATH/shim. Executable SHA-256 `ec7a472d1c12a09b0c0c718f7427c2be527b3f5f07810fdbe076c2507c7a91ea`. `lean-spike-manifest.json` SHA-256 `42590b9cef70fda0ed3951887fd5f0e82a0e575b3f32ff1fdb5aa80fcd6438cc`; it records 23 runtime-file identities and ten fixture sources. Local hashes are reproducible installation fingerprints, not independently authenticated upstream archive provenance.
- **Direct preflight:** Invoked the actual installed executable with `--trust=0 --threads=1 --json` on valid, invalid, sorry and custom-axiom sources before implementing the parser. Valid exits 0 with statement and empty-axiom messages; invalid exits 1 with errors but also recovery declaration/sorryAx; sorry exits 0 with `hasSorry` warning and sorryAx; used custom axiom exits 0 with no warning and `[spike_assumption]`. Observed complete JSONL field/types/positions were used for the strict parser. No success inferred from exit zero alone.
- **Memory investigation and enforced gate:** Default Init standalone minimal-environment samples: valid 455,909,376 bytes peak paged/commit, 842 ms wall / 281.25 ms user CPU; invalid 453,025,792 / 818 ms / 218.75 ms; sorry 454,443,008 / 792 ms / 187.5 ms; custom axiom 453,992,448 / 817 ms / 203.125 ms. These process metrics were preliminary, not asserted equivalent to job enforcement. `prelude` plus Init.Prelude alone lacked `+` notation; adding Init.Notation preserved the exact theorem and yielded 24,780,800–25,387,008 process bytes in three samples. Final proof fixtures also import Init.Tactics for negative tactic cases. Using the existing Job Object, the first compact enforced measurements for valid/invalid/sorry/custom were respectively 38,273,024 / 38,465,536 / 38,420,480 / 38,502,400 peak job bytes; 136 / 129 / 115 / 126 ms wall; 937500 / 781250 / 625000 / 1406250 user-CPU ticks (100 ns). All had confirmed cleanup. Limits remain 134,217,728 job bytes, 20,000,000 user-CPU ticks, three processes, five-second runtime and 65536 bytes per stream.
- **Lifecycle fixture correction:** Init.System.IO for IO.sleep failed under the same job cap, with import-read error and peak job readings 135,172,096–135,270,400 bytes. The final fixed `--stdin` scenario keeps stdin open, exposes no API to write source, and is never proof-eligible. PID handshake confirms job assignment/resume only, not elaboration readiness. Timeout/cancel tests retain process handles, confirm termination and closed pipes, test admission/shutdown/recovery and kill-on-close after supervisor death. Lean fixtures do not spawn descendants; actual descendant/root-exit/enclosing-job coverage remains the inherited Rust/Python suites and is not labeled Lean-specific.
- **Implementation:** Feature-gated Lean adapter/CLI reuses private LaunchSpec, existing creation mutex, job assignment, explicit stdio handles, SystemRoot-only environment, bounded capture, cancellation, cleanup and two-run admission. Added job peak-memory queries and process-creation PID observation as ordinary Rust values. Windows CNG streaming SHA-256 is isolated in the adapter's Windows module, using one extra feature of existing windows-sys; no new crate/version or second process manager. Runtime/source byte identity and canonical containment are checked before launches. Offline verifier script does no execution/network/provisioning. Default distribution excludes all diagnostic binaries.
- **Acceptance contract:** Version 1 results carry fixture digest, pinned toolchain/commit, semantic status, optional exact theorem/statement/empty-axiom evidence and bounded Outcome. Only the fixed Valid fixture can produce Verified through a private validated receipt plus actual Run. Require expected statement/check positions and exactly one following empty transitive axiom audit, no warning/error/stderr, exit zero, successful lifecycle, original limit readback and confirmed cleanup/pipe closure. UTF-8 JSONL: exact observed fields, duplicate/unknown rejection, required nullable endPos, u32 positions, maximum record 4096 bytes, at most 16 records, maximum stdout 65536 bytes. Missing/reordered/duplicate/trailing/malformed/forged evidence fails closed. Zero-axiom policy is specific to this theorem; ordinary messages alone are not a proof certificate.
- **Regression found/corrected:** Python-feature regression twice exposed an existing inheritance test assumption: `GetHandleInformation` on a parent's numeric handle could succeed in the child, which is not by itself proof of inheritance. Added bounded worker failure diagnostics, reproduced the assertion and replaced the invalid-number heuristic with DuplicateHandle/CompareObjectHandles in the parent while the child is suspended. Positive controls confirm stdio object identity; negative controls reject actual job/sentinel identity. Copies are non-inheritable, owned/closed only in the parent. Added a deterministic valid-number/different-object unit regression. No containment limit or inheritance whitelist was weakened. Final subprocess/Python/Lean/all-feature suites pass.
- **PASS — installation verification:** `powershell -NoProfile -File apps/local-agent/scripts/verify-lean-spike.ps1`: 23 runtime and ten fixture fingerprints, exact pin/commit and x64 PE; no execution/download. Initial sandboxed PowerShell attempt failed AuthorizationManager; authorized execution passed without changing policy.
- **PASS — format/lint:** `cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check`; `cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --all-targets --all-features -- -D warnings`. Both exit 0. Cargo emitted environment-specific incremental-cache hard-link fallback warnings (copying instead); no Clippy finding remained.
- **PASS — tests:** `cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline`: 2 unit + 15 loopback = 17. With `--features subprocess-spike`: 3 unit + 16 loopback + 13 lifecycle = 32. With `--features python-spike`: 5 unit + 16 loopback + 5 Python + 13 lifecycle = 39. With `--features lean-spike`: 6 unit + 4 Lean + 16 loopback + 13 lifecycle = 39. With `--all-features`: 8 unit + 4 Lean + 16 loopback + 5 Python + 13 lifecycle = 46. All final runs exit 0, no failures or ignored tests. Feature-excluded diagnostic files intentionally run zero tests. Missing/wrong binary fingerprints and architecture are tested without executing fake binaries; wrong version is synthetic, not an alternate installed Lean run. Malformed-output/lifecycle-override tests are synthetic; proof, axiom, timeout, cancellation, memory failure and cleanup tests use real processes.
- **Environment failures:** Initial sandboxed default/subprocess runs failed localhost connections with Windows 10013; authorized reruns passed. A sandboxed isolated inheritance rerun timed out; authorized isolated run passed, while full authorized Python runs reproduced the separate numeric-handle assertion described above. Final corrected feature matrix used authorized local socket/process access. No test was skipped or security configuration relaxed.
- **PASS — release:** `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --all-features`; `& ./apps/local-agent/target/release/spike-lean.exe smoke`. All 13 fixed scenarios matched expected states. Valid: Verified, exit 0, confirmed cleanup, 38,264,832 peak job bytes, 625000 CPU ticks, 507 ms including validation. Invalid: Rejected, 38,428,672 bytes / 1406250 ticks / 496 ms. Sorry: IncompleteOrUntrusted, 38,535,168 / 1093750 / 540 ms. Custom: IncompleteOrUntrusted, 38,576,128 / 625000 / 441 ms. Memory fixture: ResourceLimit, exit 1, 146,280,448 peak job bytes and confirmed cleanup; peak accounting may exceed the configured cap in the failure case and is reported honestly, not treated as a guaranteed RSS ceiling. Hold: Timeout after 5314 ms including validation, confirmed cleanup, 13,021,184 bytes. Measurements are local samples, not performance SLAs.
- **PASS — default artifact exclusion:** `cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --release --bins --no-default-features --target-dir apps/local-agent/target/default-lean-exclusion`; `Get-ChildItem apps/local-agent/target/default-lean-exclusion/release/*.exe`. Only `notebook-local-agent.exe` is present. Existing other feature-build directories are not production staging directories.
- **PASS — browser/diff:** `powershell -NoProfile -File apps/local-agent/scripts/browser-smoke.ps1`: Edge 156.0.4314.58, all six groups pass, including no automatic invocation, explicit authorized action/storage clearing, missing capability, hostile cross-origin, opaque Origin and restart invalidation/shutdown/sanitized logs. `git diff --check` exits 0 (only Git line-ending notices). No browser/UI functionality was added.
- **Changed files:** `apps/local-agent/Cargo.toml`, `README.md`, `src/lib.rs`, `src/subprocess/mod.rs`, `src/subprocess/windows.rs`, `src/bin/spike-supervisor.rs`, `src/bin/spike-worker.rs`, `tests/loopback_boundary.rs`; new `lean-spike-manifest.json`, `scripts/verify-lean-spike.ps1`, `src/lean_spike.rs`, `src/lean_spike/windows.rs`, `src/bin/spike-lean.rs`, `tests/lean_fixture.rs`, and `tests/fixtures/lean/{.gitattributes,lean-toolchain,Valid.lean,Invalid.lean,Sorry.lean,Admit.lean,Incomplete.lean,CustomAxiom.lean,MissingImport.lean,SyntaxError.lean,Forged.lean,Memory.lean}`; TRD, IPD and this journal. No lockfile change or ignored target artifacts included.
- **Limitations and next action:** Windows x64 build 26200, Rust/Cargo 1.99.1 MSVC only. Trusted installed Lean/core libraries and repository source; no same-user tampering/TOCTOU protection, filesystem/network sandbox or arbitrary program safety. Synchronous parent validation/OS calls retain prior deadline limitations. Offline means no download, Elan invocation or provisioning during execution; system networking was not disabled. Upstream distribution authenticity, relocation/clean-machine setup, Mathlib, alternate platforms and production packaging remain unverified. NEXT-016: owner review, then planning-only pinned Mathlib availability/offline/resource scope; no automatic download or limit increase authorized.

### LOG-2026-11-03-026 — Mathlib Gate A.1 stopped at budget-enforcement preflight

- **Date:** 2026-11-03 (Asia/Jakarta)
- **Type:** Research
- **Status:** Blocked — discovery provisioning not started; no SPIKE-03B completion claim.
- **Authorization:** Gate A accepted; Gate A.1 authorizes at most 256 MiB cumulative downloaded response bodies, 2 GiB combined project-local staging/source/cache/utility/temp files, 15 minutes discovery time and 2 GiB provisioning process-tree committed memory. Its section 2 explicitly requires stopping before potentially unbounded operations if reliable enforcement is unavailable. These are separate from unchanged proof-execution limits.
- **Recovery / identities:** Initial working tree clean at accepted commit `189ebee`. Re-read current state, relevant policies/specification sections and supervisor launch/limit implementation. Direct installed executables report Lean 4.35.0, x86_64-w64-windows-gnu, commit `eb6cafb7290e8bd5f2937522d8d804f58f02bafc`, and Lake 5.0.0-src+eb6cafb. Approved Mathlib `56a005855ea17e0b0958f73ec801ae140b0a1679` and eight dependency pins remain the Gate A baseline; no new remote or checkout verification was performed.
- **Enforcement finding:** Existing Windows supervisor hard-codes 128 MiB job memory, two seconds user CPU and three processes, selects fixed Rust/Python/Lean scenarios, and supplies SystemRoot-only environment. It is not an exposed provisioning runner. Existing provisioning scripts do not establish this probe's aggregate response-body cap or combined staging-size cap. Directory polling would only observe overshoot; tool-call deadlines do not prove descendant termination. No suitable hard storage boundary or complete budget-enforcing provisioning mechanism was established. No runtime adapter or second process manager was introduced.
- **Actual checks:** `git status --short` initially empty; source/script inspection with `Get-Content`/`rg`; direct `lean.exe --version` and `lake.exe --version`; `Get-PSDrive B` reported 649,736,810,496 free bytes. `Get-Volume -DriveLetter B` failed with Access denied; no system/configuration changes or privilege escalation attempted. The allowed `apps/local-agent/target/mathlib-managed/` staging path did not exist; ignore-rule check confirmed target coverage.
- **Resource evidence:** Zero network response-body bytes downloaded by this turn; zero probe staging bytes created; no provisioning process tree launched, so provisioning peak committed memory/build time are not measured. Only local read-only preflight and this journal update occurred. No incomplete or complete Mathlib installation was created.
- **Not run:** Dependency fetching/update, downstream manifest generation, checkout revision validation, closure/cache-key enumeration, local exact-key hit matching, remote cache probes, sample extraction, cache utility compilation, mathematical execution or regression suites. Closure counts, current artifact availability, compressed transfer and extracted sizes remain unknown, not inferred from rc3 caches.
- **Files affected:** Only `docs/LOGS/PROGRESS.md`; historical entries preserved. Application source, execution limits, toolchains and global environment unchanged.
- **Next action:** Approve a narrowly scoped provisioning-control design/implementation before retrying downloads: cumulative byte-accounted transfer without hidden fetches, bounded extraction/writes and a verified storage boundary for compiler outputs, plus job-contained provisioning with deadline/tree-cleanup evidence. Validate controls using local synthetic fixtures first. Do not silently relax hard caps into polling thresholds or proceed to Mathlib execution.

### LOG-2026-11-03-027 — Gate A.2 pinned sources validated; cache utility stopped at memory threshold

- **Date:** 2026-11-03 (Asia/Jakarta)
- **Type / status:** Research / Partially completed — provisioning stopped; not a complete Mathlib installation.
- **Policy:** Owner explicitly replaced A.1 hard provisioning caps with monitored operational targets: 256 MiB transfer, 2 GiB combined staging, 15 minutes and 2 GiB observed provisioning process-tree committed memory. No hard enforcement or sandbox guarantee. LOG-026 is unchanged historical evidence. Runtime execution limits remain 128 MiB / two user-CPU seconds / five wall seconds / three processes / 64 KiB per stream.
- **Storage / tools:** Only ignored `apps/local-agent/target/mathlib-managed/` used for staging, cache, TEMP and TMP. One-off PowerShell command scripts and evidence files reside there, not application source. Explicit installed Git/Lake paths; child-process PATH includes installed Lean bin, Git cmd and System32. `MATHLIB_NO_CACHE_ON_UPDATE=1`; no global PATH/configuration, installed toolchain or unrelated workspace changes. Initial repository HEAD `e8674cd`, working tree clean.
- **Commands actually run:** `git init`, `git remote add` (Mathlib retry used `remote set-url`), `git -c core.autocrlf=false fetch --depth=1 origin <approved SHA>`, `git -c core.autocrlf=false checkout --detach FETCH_HEAD` for nine repositories; `git rev-parse HEAD` for each. Direct installed `lake.exe --keep-toolchain --no-cache update` succeeded. `lake.exe --no-cache build cache` started and was terminated by the operational monitor. Automatic cache hook was suppressed; no cache retrieval command, Mathlib library build, proof or Rust integration ran.
- **Verified exact revisions:** mathlib `56a005855ea17e0b0958f73ec801ae140b0a1679`; plausible `dfa4f38190d07c37e315953e08b90fe2d95b3c24`; LeanSearchClient `d6b4c7be5be75ec4917c873ac50c756dc1436372`; importGraph `a41f0e9a4dea23188ea9cc1c41ac9f8bbafe0b93`; proofwidgets `df72b022e558978a1c50264cfc4d7fec86fa8e04`; aesop `4a174c490d8707121c4a9290800489f105d85e07`; Qq `dce0ad79c486cb1fb504af04f953c3466b0c6db8`; batteries `66e469188fe07963e5cf666c7d4433f45b8131c5`; Cli `c24fe6078c630e89b489bffe59b3e20ac30d12c8`. Each generated manifest revision and checkout HEAD matched an explicit approved-revision map.
- **Downstream manifest:** Generated by Lake, not copied upstream; root `spike03b`, nine packages, direct Mathlib `inherited=false`, eight transitive entries `inherited=true`. Root toolchain file is `leanprover/lean4:v4.35.0`; Mathlib source was not patched. Revision report saved as ignored `revisions.txt`.
- **Measurements:** Initial Mathlib pack 28,552,607 bytes; total retained Git pack files 31,912,619 bytes; final Git object files including loose objects 32,450,942 bytes. These are disk/payload proxies, NOT exact downloaded-byte measurements (protocol, retries, headers and loose-object recompression differ). Header-only Git curl tracing did not expose body-byte counts; an initial zero counter must not be interpreted as zero transfer. No cache artifact bodies downloaded. Final sampled combined staging 152,865,977 bytes (~145.8 MiB), including source, Git metadata, logs, utility outputs and temp files. Post-stop elapsed 219.5 seconds from staging start; no 15-minute or 2-GiB disk threshold reached.
- **Memory / stop:** CIM parent-process enumeration was access-denied. Monitor instead sampled aggregate PrivateMemorySize64 of named provisioning tools every approximately 500 ms plus scan time; this may include unrelated instances and miss short-lived peaks, and is not job accounting. Source-fetch sampled peak up to 144,650,240 bytes. Lake update succeeded in 6.70 seconds with sampled peak 1,055,469,568 bytes. Utility build triggered the stop branch after about three seconds; disk/time were below thresholds, identifying the memory condition. The stopping value was not persisted before throwing, so exact peak and strict process-tree attribution are unavailable. No claim of a measured minimum memory requirement.
- **Termination evidence:** `taskkill /PID 3740 /T /F` reported terminating Lake PID 3740 and children 6692/19420. Subsequent `Get-Process` found none of those PIDs and no remaining named provisioning tools. This is PID/process-list evidence, not supervisor handle-based cleanup verification. Partial build artifacts are retained as incomplete: Cache.Cli, Cache.Env and Cache.Lean `.olean`/IR/interface outputs; no Mathlib mathematical module output observed and no completed cache executable.
- **Failures / corrections:** First sandboxed fetch failed to connect; authorized network retry then hit staging repository ownership mismatch. Used an exact-path process-only Git safe.directory exception, never global configuration. Corrected UTC/local elapsed-time subtraction before dependency fetches/Lake commands. A manifest-check PowerShell syntax error occurred before execution; corrected check validated all nine entries. Monitor failed to persist the stopping memory sample; correction is required before a retry, not concealed as precise evidence.
- **Unfinished discovery:** Existing shared cache inventory remains 8,938 files / 452,123,469 bytes, read only. Exact Ring.Basic closure, cache keys, matching local hits, remote availability, remaining compressed transfer and extraction footprint were not established because the utility build stopped. No rc3 artifact was reused as a stable installation. No regression suite run for this provisioning-only gate.
- **Changed files / verification:** Only tracked change is `docs/LOGS/PROGRESS.md`; ignored staging contains reproducible commands, pinned sources, downstream manifest, logs and incomplete utility build products. `git diff --check` and final status inspection performed after this entry; no prior log entry rewritten.
- **Next proposed step (requires approval):** Cache-utility-only retry with a proposed 4 GiB monitored provisioning memory threshold, retaining all other targets and original proof limits. Persist every sample/stop reason and improve process attribution before retry; assess supported build concurrency reduction. Four GiB is a proposed operating ceiling, not a measured requirement or guarantee. Then calculate the closure and probe metadata only; no automatic artifact retrieval or mathematical execution.

### LOG-2026-11-03-028 — Gate A.3 cache utility built and metadata discovery completed

- **Date / status:** 2026-11-03 (Asia/Jakarta); Research / Done for the approved cache-utility retry and metadata-only gate. Full SPIKE-03B/03 and Phase 0 remain incomplete.
- **Recovery:** Clean initial checkout at `977fa55`. Reused all nine staged repositories, the downstream manifest and valid incremental outputs; no refetch/update. Rechecked every HEAD against the exact nine revisions recorded in LOG-027 and staged `revisions.txt`; manifest root `spike03b`, nine pinned entries and Lean 4.35.0 remained unchanged. All package Git status checks were clean after work. Downstream manifest SHA-256 `0f059d47bfe8672e4d4e7907bfa32532e7d6107678e226ced732dff3877751f0`.
- **Scope / environment:** Only ignored `apps/local-agent/target/mathlib-managed/` scripts/evidence/helper and this journal changed. Explicit installed Lake/Lean/Git/curl paths; B:-local TEMP/TMP/cache, process-local PATH and `MATHLIB_NO_CACHE_ON_UPDATE=1`, `LEAN_NUM_THREADS=1`. Installed runtime binaries contain the LEAN_NUM_THREADS setting; Lake help/source exposed no separate general build-job switch. This setting is not claimed as a hard child-process concurrency limit. The pinned `cache` target is `Cache.Main`; import inspection showed cache/Lean/Lake tooling and Batteries.Tactic.OpenPrivate, not mathematical Mathlib imports. No global configuration or toolchain changes.
- **Monitoring correction:** Authorized out-of-sandbox CIM reads provided PID, parent PID, creation timestamp and executable path. Samples follow the specific root and recursively observed descendants, retain known identities after parent exit, and check process creation time before sampling/termination; no name-wide aggregation. Every sample persists timestamp, identity, PrivateMemorySize64, aggregate private bytes, elapsed time and staging bytes as JSONL. Stop reason/sample is written before termination if a threshold triggers. All roots ended normally, no threshold triggered. Final CIM identity checks found no remaining tracked descendants. Sampling (~500 ms plus enumeration/disk scans) can miss short-lived processes/peaks or descendants whose parent disappears before observation. Private bytes are not Job Object committed-memory accounting; cleanup is snapshot identity evidence, not retained-handle proof or hard containment. The stop branch was inspected, not failure-injected in this gate.
- **Single build retry:** Direct installed `lake.exe --no-cache build cache`, with LEAN_NUM_THREADS=1, succeeded: 41 build jobs, 31.0449 seconds monitored duration. It reused staging and rebuilt incomplete/untraced outputs as Lake required. Only cache utility modules, Batteries.Tactic.OpenPrivate and corresponding native objects/executable were built. No files under a compiled Mathlib library directory. Peak persisted build sample: 1,886,183,424 private bytes at 2026-11-02T22:40:56.1068218Z, elapsed 7.9923 s; Lake PID 22928 = 1,003,692,032 bytes, Lean PID 28068 = 880,771,072, console PID 14012 = 1,720,320. Cache executable SHA-256 `27d14312e2cefa4ad384e17be25b93e079b1386f1cbe2fa1c651e59b485a2d56`. This is a local build fingerprint, not an upstream signed artifact.
- **Metadata helper:** Fixed ignored `project/Discover.lean` imports only the built Cache.Hashing library; `lake.exe --no-build env lean --run Discover.lean` calls upstream getHashMemo/filterByRootModules and prints versioned JSON of module names, archive keys and cached import edges. It reads mathematical source headers without compiling/importing their modules or executing proofs. Exit 0 in 49.1062 s; peak sampled tree private bytes 1,981,636,608. Output SHA-256 `6f5d6a60a1e15a8b7be9922f3527e16864d264e817d028feb0b78282ffd825a8`, saved as `a3-discover.out`.
- **Closure / identities:** 709 unique cacheable modules and archive keys; zero unresolved edges within that cacheable graph. Breakdown: Mathlib 433, Aesop 132, Batteries 68, ImportGraph 35, Qq 14, Plausible 13, ProofWidgets 10, LeanSearchClient 4. Core Lean/Std/toolchain modules are excluded by upstream cache hashing; this count is not the full runtime-file inventory. Root key `db83ed080b199b5a.ltar`. Exact-name comparison against the existing 8,938 compressed cache files found zero hits; no incompatible rc3 files copied.
- **Read-only utility lookup:** `lake.exe --no-build exe cache --cache-from=master lookup Mathlib.Tactic.Ring.Basic` printed the same root key, then exited 1 because leantar `-k` could not open the absent local archive. This is recorded as an expected missing-local-file failure, not a successful lookup or remote-availability test. No retrieval occurred. Wrapper's generic 'Cache build failed' text on this step referred to lookup exit status; it was not a second build attempt.
- **Remote metadata:** Explicit Windows curl HEAD requests, eight concurrent transfers, 10-second connection / 20-second per-request timeouts, no redirects/retries configured, to `https://cache.mathlib.org/mathlib4-master/f/<exact-key>`. All 709 completed with HTTP 200 and Content-Length; total advertised compressed bodies 64,678,570 bytes (61.68 MiB), root 303,010 bytes. Curl reported 475,833 received HTTP-header bytes and zero downloaded body bytes; excludes TLS/TCP/request overhead. HEAD checks establish advertised availability at probe time, not archive integrity or extractability. Output/header evidence and per-artifact sizes retained in ignored staging. Probe took 33.9230 s, peak sampled private bytes 6,389,760, exit 0.
- **Resource totals / limitations:** Combined staging measured 278,302,929 bytes (~265.4 MiB); elapsed from A.3 build start through final resource check 214.94 s, below 15 minutes. Largest persisted sampled operation peak was 1,981,636,608 bytes (~1.85 GiB), below the 4 GiB operational threshold. A.3 downloaded no source or artifact bodies; prior A.2 transfer remains inexact (32,450,942 retained Git-object bytes as proxy), so exact cumulative wire transfer cannot be claimed. Extraction size, temporary extraction overhead and Windows cached-module loadability remain unknown. No runtime proof-memory conclusion follows from utility measurements.
- **Preservation / verification:** Original proof-execution limits and source untouched. No HTTP work, general provisioning framework, Rust backend, mathematical proof, artifact retrieval or broad regression suite. `git diff --check` and final tracked-file status checked; only journal tracked. Earlier LOG-026/027 unchanged.
- **Next gate proposal:** Approve only the identified 709 archives for measured retrieval (61.68 MiB currently advertised), then a bounded extraction-size assessment before any full extraction or proof-measurement approval. Keep source pins, master-only provenance, operational monitoring and unchanged 128 MiB proof limit. Do not treat the staging tree as a complete Mathlib installation.

### LOG-2026-11-03-029 — Finalize Gate A.3 from retained local evidence

- **Date / status:** 2026-11-03 (Asia/Jakarta); Research / Done for Gate A.3 evidence finalization only. SPIKE-03B, full SPIKE-03 and Phase 0 remain incomplete.
- **Recovery:** Initial `git status --short` clean at `7d871e0`; LOG-028 was already committed, not a partial edit. Preserved LOG-026/027/028 and all ignored staging. No rebuild, dependency update/refetch, network request, archive download/extraction, proof execution or Rust regression run.
- **Pin validation:** Re-ran local `git rev-parse HEAD` and `git status --porcelain` for all nine packages against an explicit approved-revision map. All clean and exactly matched LOG-027's Mathlib `56a005855ea17e0b0958f73ec801ae140b0a1679` plus eight dependency revisions. Downstream manifest root/count, direct/inherited flags and revisions passed. Toolchain file remains `leanprover/lean4:v4.35.0`. Recomputed SHA-256 values match LOG-028: downstream manifest `0f059d47bfe8672e4d4e7907bfa32532e7d6107678e226ced732dff3877751f0`; cache executable `27d14312e2cefa4ad384e17be25b93e079b1386f1cbe2fa1c651e59b485a2d56`; discovery output `6f5d6a60a1e15a8b7be9922f3527e16864d264e817d028feb0b78282ffd825a8`. Installed compatible Lake/Lean identity and process-local LEAN_NUM_THREADS=1 are retained build evidence, not new executions this turn.
- **Build / closure checks:** Saved build log ends with successful 41/41 cache executable build; metric exit 0. Validated discovery JSON version/root fields, module field sets, string/import-array types, 16-hex-digit archive names, unique module names and archive identities. Traversal from Mathlib.Tactic.Ring.Basic reaches all 709 entries with zero unresolved cache edges. Rechecked local exact-key matches: zero. This is the upstream cacheable closure, excluding core Lean/Std runtime files; mathematical module compilation is not implied.
- **Remote evidence checks (offline):** Parsed all 709 saved curl records, requiring method HEAD, exit 0, HTTP 200, zero redirects/body bytes, unique expected keys and exact `https://cache.mathlib.org/mathlib4-master/f/<key>` URLs. Cross-checked each saved HTTP 200 header file and its single Content-Length: sum 64,678,570 bytes (61.68 MiB). Received HTTP headers total 475,833 bytes; artifact body total zero. Staged cache directory contains zero archive files. No inference of present-day remote availability beyond the saved probe time, archive integrity, extracted size or Windows loadability.
- **Resource reconciliation:** Recomputed maxima from every persisted sample and checked each per-process private-byte sum, metric peak, stop reason and recorded remaining-descendant list. Build: 36 samples, peak 1,886,183,424 bytes, 31.0449 s, staging 276,169,233 bytes (~263.4 MiB). Discovery: 60 samples, peak 1,981,636,608 bytes, 49.1062 s. HEAD: 42 samples, peak 6,389,760 bytes, 33.9230 s. Lookup: ten samples, peak 1,036,939,264 bytes, 8.5920 s, exit 1 for the absent local archive as recorded in LOG-028. All stop reasons null and all final recorded tracked-descendant lists empty. Current staging measured 278,302,929 bytes (~265.4 MiB), matching the retained final measurement. Prior elapsed-through-final-check value 214.94 seconds is historical, not a newly timed run.
- **Corrections / limitations:** The resume prompt attributed 1,981,636,608 bytes to the build; local evidence assigns it to discovery. 'Approximately 276 MiB build staging' conflated decimal bytes with binary units; actual build staging was ~263.4 MiB. LOG-028 already retained the correct exact values. PrivateMemorySize64 sampling is not Job Object committed-memory accounting or hard enforcement; short-lived processes/peaks and unobserved descendants can escape sampling. Cleanup confirmation is retained PID/creation-time snapshot evidence, not a new historical-process or handle-based verification. Prior Git source-transfer accounting remains a payload/disk proxy; no exact cumulative wire-transfer total can be reconstructed. HEAD sizes are advertised compressed sizes only.
- **Documentation / verification:** Only `docs/LOGS/PROGRESS.md` changed: current snapshot, NEXT-016 and this append-only entry. Local PowerShell evidence/schema/graph/HEAD/metric consistency checks passed; `git diff --check` and final `git status` run. Full Rust regression intentionally not run for documentation/discovery finalization; runtime source and original proof limits unchanged.
- **Recommended Gate A.4 (not authorized here):** Measured retrieval of exactly these 709 master-cache archives, check response/length identities and record local hashes; retain pins and operational budgets. Determine extraction requirements before approving extraction or execution. No complete Mathlib installation, mathematical proof or milestone claim.

### LOG-2026-11-03-030 — Gate A.4 exact targeted archive retrieval verified

- **Date / status:** 2026-11-03 (Asia/Jakarta); Research / Done for approved download-only Gate A.4. No usable Mathlib installation, full SPIKE-03B or Phase 0 claim.
- **Recovery / pins:** Initial clean repository at `cc8b19d`. Reused all nine approved Git revisions, downstream manifest, cache utility and A.3 key/URL/size evidence. Monitor preflight rechecked nine checkout HEADs and manifest identities against retained approved revisions. Recomputed manifest SHA-256 `0f059d47bfe8672e4d4e7907bfa32532e7d6107678e226ced732dff3877751f0`, utility SHA-256 `27d14312e2cefa4ad384e17be25b93e079b1386f1cbe2fa1c651e59b485a2d56` and discovery SHA-256 `6f5d6a60a1e15a8b7be9922f3527e16864d264e817d028feb0b78282ffd825a8`; unchanged. No utility rebuild, source fetch or repeated HEAD probe.
- **Retrieval command / environment:** Fixed ignored `a4/retrieve.ps1` invoked explicit `C:\Windows\System32\curl.exe -q --parallel --parallel-max 4 --config <batch.conf>` in batches of at most 32 exact inventory entries. Each request: HTTPS only, 10 s connection / 45 s total timeout, retry 0, no redirect following, expected-size max-filesize, per-file temporary body and response headers. `-q` suppresses default curl configuration. Only `https://cache.mathlib.org/mathlib4-master/f/<approved-key>` URLs permitted and checked against A.3 evidence. TEMP/TMP/cache and all receipts on ignored B: staging; no global environment/configuration changes. Reused A.3 monitoring code for this specific download worker, not a new general-purpose process manager.
- **Validation / promotion:** Required one successful GET result per key, HTTP 200/curl exit 0, exact effective URL, zero redirects/retries, actual body/file length equal to saved and current Content-Length; rejected Location and textual/JSON/XML content indicators. Read 12-byte archive header and checked the pinned upstream parser's recognized LTAR/LTR2/LTR3 magic; all 709 were LTR3. Computed SHA-256 before same-directory-tree promotion from `a4/parts/<key>.part` to `cache/<key>`. Persisted key, URL, size, digest, magic, timestamp, HTTP status and retry count in `a4/verified.jsonl`. This is transport/size/header validation, not full archive decoding or independently authenticated upstream provenance. Archive-header dependency hash is distinct from the filename cache key and was not incorrectly equated with it.
- **Results / actual transfer:** Expected 709; downloaded/validated 709; failed/unavailable/missing 0; retries 0. Actual response bodies 64,678,570 bytes (61.68 MiB), exactly matching prior advertised total and final archive bytes. GET response headers 493,654 bytes. All 709 transfer records and all final SHA-256 values were independently rechecked locally after download. No partial files remain. `a4/verified.jsonl` SHA-256 `8e4c89cf9d887f03dafd587e18ef94f12528a95cb756b8c451566941a46a7848`; it contains every archive hash. Raw curl results, headers, batch configs and summary retained in ignored `a4/`.
- **Resume / failure behavior:** Re-ran the retrieval worker locally after completion: all 709 existing verified sizes/hashes passed, pending set empty and transfer-ledger hash unchanged, proving no redownload on completed resume. Unrecorded final files or changed recorded files fail closed rather than silently reuse; a crash between promotion and ledger append requires explicit reconciliation. Failed validation deletes only the specific temporary file and records its key/error; valid files from the batch remain. No automatic retries. Failure and abrupt-interruption paths were inspected, not fault-injected this turn; an interrupted curl record can leave in-flight body accounting incomplete, so partial-file bytes are monitored conservatively and must be reconciled before resume.
- **Operational monitoring:** 53 persisted samples with timestamps, PID/creation identities and descendant private bytes; no stop reason. Sampled peak 91,668,480 bytes (~87.42 MiB); download worker/monitor duration 45.6484 s. End-of-run tracked-descendant list empty, last sample processes empty. Combined final staging 347,721,425 bytes (~331.61 MiB), including sources, utility, archives and receipts. Four-GiB memory, two-GiB staging and 15-minute operational thresholds not approached. PrivateMemorySize64 sampling is not Job Object accounting or hard containment; short-lived processes/peaks and unobserved descendants remain limitations. Cleanup evidence is PID/creation-time snapshots, not retained-handle proof.
- **Accounting limits:** Completed curl body counts plus partial-file sizes were sampled, with 32,450,942 prior-source proxy bytes and 475,833 prior HEAD-header bytes included for conservative operational comparison; current parts may temporarily double-count completed but unpromoted responses. Prior source-fetch wire/body total remains unknown, so no exact cross-gate cumulative transfer claim. A.4 body bytes are measured exactly for the completed zero-retry transfers; TLS/TCP/request overhead is excluded. Current GET-header bytes recorded separately. No threshold escalation or fallback occurred.
- **Preservation / verification:** No extraction, compiled mathematical-module directory, proof execution, Rust/HTTP changes, source compilation or toolchain modification. Original 128 MiB proof limit unchanged. PowerShell script syntax checks, inventory/URL/length/hash checks, resume check and sample/metric consistency checks passed. Final `git diff --check` and status inspection performed; no broad Rust suite for download-only work. Only tracked change: this journal (snapshot, NEXT-016 and appended entry); ignored download scripts/data retained. Historical entries unchanged.
- **Recommended Gate A.5 (not started):** Separately approve bounded isolated extraction and footprint measurement, starting with archive inspection/sample extraction if needed before expanding to the complete targeted closure. Then an explicitly scoped import-only Windows loadability experiment under unchanged proof-execution resource limits; no theorem or source-build fallback. Compressed-size success does not establish extracted size, complete cache integrity or loadability.

### LOG-2026-11-03-031 — Gate A.5a isolated four-archive extraction pilot

- **Date / status:** 2026-11-03 (Asia/Jakarta); Research / Done for approved extraction preflight and small pilot only. No complete Mathlib installation, SPIKE-03B completion or loadability claim.
- **Recovery:** Clean initial HEAD `5a84191`; reused nine pinned source repositories and downstream manifest, cache utility, A.4 ledger and 709 archives. Existing monitor preflight checked source HEAD/manifest identities. Manifest/utility hashes unchanged from LOG-030; A.4 ledger hash remains `8e4c89cf9d887f03dafd587e18ef94f12528a95cb756b8c451566941a46a7848`. No downloads of archives, builds, dependency updates, global configuration changes or source-package output modifications.
- **Extractor / format preflight:** Installed `leantar --help` reports 0.1.20, SHA-256 `c7dbe74520f4c7fb132593f9f2bcd894618bf381b793961a4ab1bb37e13ba587`, matching prior fingerprint. Consulted version-tagged upstream [LTR decoder](https://raw.githubusercontent.com/digama0/leangz/v0.1.20/src/ltar.rs) and [CLI implementation](https://raw.githubusercontent.com/digama0/leangz/v0.1.20/src/tar.rs) through web source reads because decoder source was absent locally. This was additional source-metadata network access, not archive retrieval; browser-tool transfer bytes unavailable. Version/source correspondence and local executable identity are not an independently reproduced binary build.
- **Safety / decoder findings:** CLI offers extraction, comments and destination/thread controls, no member-list/dry-run flag. Stored paths are joined to extraction bases without containment validation. Decoder writes temporary regular files and commits after decoding; matching traces can skip decoding. Fresh bases avoid overwrites/skips. No symlink member type used; existing reparse ancestors still matter. Payload decoding is required to exercise compression; success alone is not independent cryptographic integrity or proof of exhaustive byte/checksum validation. All sample framing reached EOF before extraction. No sandbox/TOCTOU resistance claim.
- **Member preflight:** One-off ignored `a5a/inspect.ps1` reads only LTR3 framing and skips length-delimited payloads, rejects unsupported tags/base indices, invalid UTF-8, truncated spans, duplicate/unsafe member paths and unexpected layout/types. Bounded strings, 12-byte header, trace/output-hash records and bundled olean paths inspected. Initial workspace-relative layout assumption rejected the first valid `./.lake/build/...` member; corrected to package-relative layout after inspection, before extraction. Normalized one leading `./`; traversal/absolute/drive/ADS forms remain rejected. This narrow sample scanner is not a general archive library.
- **Sample selection (ascending compressed-size order; median index 354):** smallest Mathlib.Util.CodeActions `c2d35eb7519cad94.ltar`, 2,848 bytes, SHA-256 `1a1ddad1ebabda2fbf6d622a5550720acf75b56a69706fbcfa8d3a5160aaa822`; median Mathlib.Tactic.CongrM `27bf1bcd1e19c858.ltar`, 51,759 bytes, `ad1b952ab53096dcc455c581541afbdccdd6af39e941dbecd50612e0686be8a8`; largest Mathlib.Tactic.Translate.Core `cebaecb61acb3ba9.ltar`, 925,243 bytes, `f4acb41c0fcd52d3c5d73dd3d032d6eacc20d59fb8e3245f5e71d2588210aedd`; target Mathlib.Tactic.Ring.Basic `db83ed080b199b5a.ltar`, 303,010 bytes, `9707310160190a6fd5522a2fab81ba05cd4c03425b89effec599ff98470f7976`. Selected keys matched A.3 closure and A.4 ledger; hashes checked before and after decoding.
- **Commands / destinations:** Explicit installed `leantar.exe --jobs 1 -v -C <fresh-base> -x <verified-archive>`, one sample at a time. Bases are `apps/local-agent/target/mathlib-managed/a5a/output/<archive-key>/.lake/packages/mathlib/`. Member destinations become `.lake/build/lib/lean/<module>.*` and `.lake/build/ir/<module>.c[.hash]` beneath each mock package. Canonical destination prefix, every existing ancestor (no reparse points), fresh base and post-extraction member set checked. No `--delete-corrupted`, force overwrite or shared-package output used. Temporary files stayed under ignored B: staging.
- **Measured results:** Each archive exited 0 with exactly 15 expected files (trace; olean/server/private; ilean; IR/signature; C; hash sidecars). Expanded bytes / ratio / duration / peak directly sampled leantar private bytes: CodeActions 6,825 / 2.3964x / 0.2460 s / 1,257,472; CongrM 562,894 / 10.8753x / 0.2719 s / 1,765,376; Translate.Core 11,036,443 / 11.9282x / 0.2888 s / 17,305,600; Ring.Basic 3,969,180 / 13.0992x / 0.2269 s / 13,000,704. Total 1,282,860 compressed bytes -> 15,575,342 expanded bytes across 60 files. Results and output SHA-256 inventory in ignored `a5a/results.json`, hash `5189d6c8dd91c416fbfedd48d16fba7c716fb909d8b5a6d391cf22b1813eb649`. All trace dependency hashes matched archive headers; this is not a recomputation of every Lake content hash.
- **Failure / cleanup evidence:** Disposable copy of smallest archive truncated by one byte, with original member paths unchanged, extracted into a separate fresh failure-output directory. Decoder returned 1 with corruption diagnostic; zero output files remained, original unchanged, marked truncated input retained for evidence. No malicious path was passed to the native extractor. This tests one truncation/rollback case, not all corruptions or abrupt-kill recovery. Resume must verify actual output files: trace-only skipping is insufficient. Prefer fresh incomplete work directories and verified inventories before promoting a full environment.
- **Resources:** Existing PID/creation-time descendant monitor persisted samples/stop reasons and cleanup results. Main pilot sampled tree peak 27,222,016 private bytes, 3.8804 s; failure check 24,469,504 bytes, 1.7805 s. Both no stop, no remaining tracked descendants. Per-extractor 5 ms sampling retained 13/17/18/13 samples; short peaks can still be missed. PrivateMemorySize64 is not Job Object committed-memory containment. Final combined staging 363,364,860 bytes (~346.53 MiB), leaving 1,784,118,788 bytes (~1.66 GiB) below the two-GiB operational threshold. Original 128 MiB proof limit unchanged.
- **Final checks:** Rehashed all 709 original archives against A.4 ledger and all 60 extracted files against pilot inventory; passed. No reparse/unexpected output paths or source-package Mathlib build directory. Manifest and utility fingerprints unchanged. `git diff --check` and final status inspection; only tracked file changed is this journal (snapshot/NEXT-016/append-only entry). No Rust regression suite, mathematical compilation, import loadability or proof execution.
- **Feasibility / next gate:** Windows x64 extraction works for these four trusted samples. Their 15.58 MB expanded total is a measured lower bound for the full closure, not an extrapolated full footprint. Remaining storage makes continued incremental assessment plausible, but neither the largest compressed file nor sample ratios bound unsampled expansion/temporary peaks. No justified threshold increase yet. Gate A.5b proposal: preflight remaining members and incrementally extract only the approved closure into a new isolated environment with per-batch growth checks; stop/reassess if budget pressure appears. Full extraction/loadability/proofs require separate approval; do not automatically continue.

## 6. Entry Template (Copy and Append)

```md
### LOG-YYYY-MM-DD-NNN — Short descriptive title

- **Date:** YYYY-MM-DD
- **Type:** Feature | Fix | Refactor | Test | Documentation | Decision | Research | Release
- **Status:** Completed | In progress | Blocked | Unverified
- **Goal:** What outcome was intended?
- **Changes:** Exactly what changed; distinguish planned from implemented.
- **Files affected:** `path/to/file` or `None`
- **Related requirements / decisions:** `NB-01`, `DEC-010`, issue/PR if available
- **Verification:** Commands run, actual result, or `Not run` with reason.
- **Decisions / rationale:** What was decided and why (or `None`).
- **Risks / blockers:** Known limitations, regressions, outstanding questions.
- **Next action:** One concrete next action with owner if known.
```

## 7. Maintenance Rules for Humans and Codex

1. **Read first:** Before implementing, read `docs/PROJECT-rules-and-descriptions/PRD.md`, relevant specs, and the latest snapshot, next actions, and recent entries here.
2. **Log after work:** After each meaningful task or implementation session, update the snapshot, checklist, and append a dated entry. Don't claim to log work that has not happened.
3. **Keep history:** Never silently rewrite or delete earlier log entries. Correct an inaccurate entry with an explicitly linked correction.
4. **Evidence required:** Record exact test commands and outcomes when available. Never say “tests passed” if they were not run. Separate source changes from verified functionality.
5. **Traceability:** Link requirement IDs and affected spec sections. Changes to product behavior require PRD updates; architecture changes belong in TRD; data model changes in BSD; scheduling/dependencies in IPD.
6. **Scope and priority:** Do not quietly implement open decisions. Record assumptions for isolated technical spikes and obtain product decisions before committing to long-lived architecture.
7. **Keep concise:** Current snapshot and next steps should be scannable; detailed rationale belongs in dated entries or referenced documents.
8. **Secure the log:** Never write tokens, passwords, private notebook data, personal identifiers, or sensitive raw logs.
9. **One source of truth per concern:** `docs/LOGS/PROGRESS.md` records what happened; specs define what is required; issues/commits/tests (when present) provide supporting evidence.
10. **No invented activity:** No fake commits, benchmarks, approvals, deployments, or test results.

## 8. Release / Milestone Update Checklist

Before marking a phase complete, ensure all applicable items are checked:

- [ ] Phase exit criteria in `docs/PROJECT-rules-and-descriptions/IPD.md` are met and evidenced.
- [ ] User-visible behavior matches the applicable PRD acceptance criteria.
- [ ] Relevant regression/security checks have been run, or exceptions recorded.
- [ ] Documentation and migration/upgrade notes are updated where relevant.
- [ ] Open risks and follow-up work are documented.
- [ ] Current snapshot and next actions reflect the new state.

---

**Change policy:** Append new entries to Section 5; update Sections 1–4 as a live summary. Use stable IDs and preserve the meaning of prior decisions. This file is an audit trail, not a substitute for Git history or issue tracking.
