# Development Progress Log — Mathematical Research Notebook

**Document version:** 0.3.1
**Last updated:** 2026-11-01  
**Project status:** Phase 0 feasibility — bounded Rust experiment implemented and verified
**Implementation phase:** SPIKE-08A verified; SPIKE-01, full SPIKE-08 and Phase 0 remain incomplete
**Maintainer:** Product owner and contributors, including Codex agents  
**Repository documentation layout:** `docs/PROJECT-rules-and-descriptions/` (specifications), `docs/LOGS/` (journal), `docs/AGENT-rules/` (seven drafted topic-specific agent policies).
**Related specifications:** `docs/PROJECT-rules-and-descriptions/PRD.md`, `docs/PROJECT-rules-and-descriptions/TRD.md` (draft), `docs/PROJECT-rules-and-descriptions/AFD.md` (draft), `docs/PROJECT-rules-and-descriptions/DBD.md` (draft), `docs/PROJECT-rules-and-descriptions/BSD.md` (draft), `docs/PROJECT-rules-and-descriptions/IPD.md` (draft)

> **Purpose:** This is the operational journal for project delivery. Keep current status easy to scan and maintain an evidence-backed history of decisions, progress, changes, testing, blockers, and next steps. This is **not** an end-user notebook execution log.

## 1. Current Snapshot

| Area | State | Evidence / Notes |
|---|---|---|
| Product requirements | Draft for review | `docs/PROJECT-rules-and-descriptions/PRD.md` v0.1.7; Google sign-in only for optional cloud features; guest local mode remains available |
| Technical requirements | Draft for review | TRD revised to record Rust local agent as approved; awaiting owner review |
| Application flows | Draft for review | `docs/PROJECT-rules-and-descriptions/AFD.md` v0.1.2 drafted; awaiting review |
| Design brief | Draft for review | `docs/PROJECT-rules-and-descriptions/DBD.md` v0.1.1 created; product-owner review pending |
| Backend schema | Draft for review | `docs/PROJECT-rules-and-descriptions/BSD.md` v0.1.1; Neon PostgreSQL + Neon Object Storage; no migrations executed |
| Implementation plan | SPIKE-08A approved; broader plan draft | IPD v0.1.2 reconciles Rust prerequisite sequencing; no full workspace scaffolding |
| Source implementation | SPIKE-08A implemented and verified on Windows x64 MSVC | One Rust package; 2 unit and 15 integration tests passed; release build and Edge browser smoke passed |
| Runtime feasibility | Boundary slice verified; mathematical runtimes not tested | No Python, Lean + Mathlib, plotting, process isolation or packaging claims |
| Cloud collaboration | Planned for later phase | Not a Phase 0 / first prototype blocker |

**Current phase objective:** Review SPIKE-08A evidence and separately scope the next Rust subprocess-lifecycle experiment. The owner explicitly authorized only the loopback/authorization slice on 2026-11-01. Broader draft approvals, production bootstrap, runtime isolation and Phase 0 exit gates remain pending. DBD visual-quality requirements apply to future product UI; the current page is a diagnostic fixture.

## 2. Next Actions (Ordered)

- [x] **NEXT-012** — Implement and verify approved SPIKE-08A after reconciling IPD sequencing. **Evidence:** LOG-2026-11-01-022. This targeted approval supersedes earlier blanket statements that implementation had not been authorized; broader specification review remains pending.
- [ ] **NEXT-013** — Propose the next bounded SPIKE-08 runtime-lifecycle task (controlled Python process, stdout/stderr, cancellation/timeouts and cleanup), preserving the authorization boundary. **Owner:** Codex + product owner. No runtime integration is authorized merely by completion of SPIKE-08A.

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

## 4. Open Questions and Blockers

| ID | Topic | Status | Required resolution | Blocking |
|---|---|---|---|---|
| OQ-001 | First supported desktop OS | Open | Windows-first or other target | Packaging feasibility |
| OQ-002 | Local agent/backend | Resolved — Rust | Validate Rust process orchestration, security and packaging in Phase 0 | Runtime design |
| OQ-003 | Lean cell execution scope | Open | Notebook-scoped, isolated, or hybrid | Lean integration |
| OQ-004 | Plotting engine and minimum feature subset | Open | Time-box feasibility experiment | Plot cell spec |
| OQ-005 | Portable notebook format | Open | Choose extension/schema/asset packaging | Export/import design |
| OQ-006 | License and commercialization strategy | Open | Decide before public release | Public distribution |

**Known blockers:** None outstanding for the bounded SPIKE-08A slice. Sandbox restrictions initially blocked dependency access and local TCP connections; authorized tool escalation allowed verification without system configuration changes. Open decisions above still apply to subsequent work. A secure production browser bootstrap and runtime isolation have not been established.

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
