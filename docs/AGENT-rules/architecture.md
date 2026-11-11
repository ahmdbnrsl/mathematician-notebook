# Architecture Rules — Mathematical Research Notebook

**Version:** 0.1.2
**Status:** Draft for owner review  
**Scope:** All Codex changes affecting modules, interfaces, storage, execution, networking, and deployment  
**Canonical location:** `docs/AGENT-rules/architecture.md`

## 1. Purpose and authority

These rules protect the architectural boundaries described in `docs/PROJECT-rules-and-descriptions/PRD.md`, `TRD.md`, `AFD.md`, `DBD.md`, `BSD.md`, and `IPD.md`. The project is research-first, local-first, and open source. Treat product decisions as binding, but do not turn proposals in the TRD into settled implementation choices. If this document conflicts with an approved requirement, identify the conflict rather than silently overriding it. Record approved architecture decisions in `docs/LOGS/PROGRESS.md` and the relevant specification.

## 2. Deployment boundaries: two deliverables, three responsibilities

**Deliverable A — Desktop Local Host:** An installed launcher/bootstrapper plus locally served notebook UI, local agent, runtime provisioning and local persistence. The *desktop launcher* only starts/stops the local service, shows state and minimal sanitized logs, handles setup/status, and opens the localhost notebook in the system browser. It must not implement Google login, notebook library, editor, or local/cloud selection.

**Localhost Notebook Web UI:** Served by the local host. Owns guest entry, Google sign-in entry, notebook library (local and cloud), consent to sync, document and canvas views, four cell editors, graph interaction, run controls, and future collaboration experiences. Browser UI is unprivileged: it requests capabilities through the local agent rather than reading arbitrary files or starting processes directly.

**Deliverable B — Cloud Server:** Independently deployed HTTPS REST API for identity/session integration, access control, notebook records and synchronization, backed by Neon PostgreSQL and private Neon Object Storage. Later real-time collaboration uses a dedicated bidirectional transport (for example WebSocket), not REST polling masquerading as collaborative editing. No cloud execution engine is implied or permitted as a silent fallback.

## 3. Non-negotiable boundaries

1. Core notebook editing, persistence, plotting, Python execution, and Lean proof checking must work offline **after first-time provisioning**. Cloud outage must not block local work.
2. Never require Google login to open or work on a local guest notebook. Google is the sole planned cloud sign-in provider; do not create email/password auth without explicit requirement change.
3. No runtime execution from cloud messages, notebook open/import, sync merges, collaborator activity, ghost recommendations, or graph edits. Python/Lean runs require an explicit local-user action.
4. Treat the local agent as a privileged boundary. Bind local APIs to loopback, authenticate state-changing requests, validate Host/Origin and paths, and follow `security.md` for trust and sandboxing constraints.
5. Neon database credentials, service roles, and object-storage secrets remain on the cloud server. Desktop/browser clients use authorized API calls or scoped short-lived upload/download URLs.
6. Changes must preserve existing notebook data across app restarts and compatible schema upgrades. Never equate a successful edit with durable persistence until verified.
7. Be explicit about protocol and schema version compatibility between older offline clients and newer cloud APIs.

## 4. Separate product state domains

Keep separate models and lifecycle management for:

- **Document state:** notebook identity, cell source, cell order, canvas coordinates, typed ports and graph links; shared/syncable only with user consent.
- **Execution state:** local kernel sessions, process status, outputs, errors, actor identity, input revisions, toolchain fingerprint, and stale status. Local/private by default; published snapshots are explicitly shared artifacts.
- **Sync/collaboration state:** account identity, device cache, revision cursor, queued operations, permissions, presence, merge/conflict diagnostics. Sync never owns Python/Lean process control.
- **Desktop host state:** service process status, bootstrap/provisioning, health, sanitized logs; distinct from notebook/session state.

Do not store these domains in a single mutable global store or duplicate source-of-truth records across views without reconciliation rules.

## 5. Notebook model and two views

- Document view is the default, Canvas view is an alternate projection of the **same** stable cell IDs and document model.
- View reordering/position changes cannot silently alter computational dependencies or cell identity.
- Four initial cell kinds: Markdown+LaTeX, Plot, Python, Lean 4. New kinds need a documented cell contract and migration strategy.
- Validate imported notebook schemas and limit resource-heavy payloads before parsing/rendering. Treat notebooks and attached assets as untrusted input.
- A portable `.mathnb`-like schema is **proposed**, not a finalized file extension or serialization standard. Preserve versioning and future import/export compatibility; don't hard-code assumptions before ADR approval.

## 6. Graphs are not all the same graph

- **Data dependency edges** are directional, typed, and acyclic. Validate on mutation, file load and collaborative merge. A cycle is rejected; it is not resolved by arbitrary execution order.
- **Conceptual/reference edges** may be reciprocal, do not participate in execution sorting, and cannot trigger runtime changes.
- A parent change marks relevant downstream execution results **stale**; never auto-execute descendants. On deletion, preserve dependent cells and report broken dependencies. Explicit cascade delete, if ever implemented, requires clear confirmation.
- Maintain distinction among stale result, missing dependency, blocked execution and runtime error.
- Use graph algorithms in the domain layer, independent of React/Canvas components and SQL-specific semantics.

## 7. Runtime adapters and proof correctness

- Expose narrow local runtime adapter contracts rather than wiring editor components directly to CPython, Lean, shell commands or process APIs.
- Python runs in a managed, isolated environment with controlled inputs/outputs, cancellation, bounded resources and explicit process cleanup; specifics must be validated per supported OS.
- Lean uses a pinned compatible Lean/Mathlib toolchain. Multi-cell Lean import/scope is **unresolved** until the feasibility spike chooses a model. Do not pretend individual cells are independent or notebook-global without testing.
- Lean verification is valid only when a real Lean checker accepts the proof for the recorded revision and toolchain; Python numerics/SymPy transformations are never themselves proof certificates.
- Plot values must cross a validated typed-data boundary. Do not use `eval`, arbitrary imported expressions, or unsafe string interpolation to join Python and plot engines.
- Ghost-cell suggestions start as deterministic, advisory UI; they may not mutate source, create edges or run code without consent.

## 8. Local persistence and cloud data boundaries

**Local:** SQLite plus local file/asset storage for notebooks, cached execution data, runtime manifests, and offline operation queue. Protect against partial writes and recover after crash; use stable IDs and migrations.

**Cloud:** Neon PostgreSQL for accounts, notebook metadata/access, revisions and sync indices; private Neon Object Storage for snapshots and larger assets, with authorized metadata mapping and integrity checks. Storage and database operations are not one atomic transaction: plan staging, finalize and orphan cleanup.

- Sync is opt-in per user/notebook. Do not upload all guest notebooks automatically after Google sign-in.
- Cloud notebook access requires local availability for offline use. Show whether a notebook is fully cached before promising offline readiness.
- Define merge semantics explicitly (especially concurrent delete/edit and graph cycles); a CRDT alone does not enforce graph validity or authorization.
- Do not expose local files, runtime environment variables or user home directories in sync payloads or diagnostic logs.

## 9. Interface contracts and repository organization

- Maintain a clear interface between **UI ↔ local agent**, **local agent ↔ runtime adapters**, **local persistence ↔ sync client**, and **sync client ↔ cloud API**. Name ownership and validation on each boundary.
- Prefer versioned request/response DTOs with runtime validation and structured errors. API consumers should not depend on internal ORM models or subprocess output formats.
- Keep shared domain types and validators reusable without forcing the cloud deployment to import desktop-only or runtime-specific code.
- Avoid cyclical package dependencies and cross-layer imports. Do not choose a monorepo tool, framework, language or database ORM solely because this document shows a logical boundary; those remain implementation choices under TRD/IPD evaluation.
- Explicitly document permissions at the cloud API and filesystem/process capabilities at the local agent; UI controls are not authorization.

## 10. Architecture change protocol for Codex

Before a cross-boundary change:
1. Read current `PROGRESS.md`, the relevant PRD/TRD/BSD/IPD sections, `workflow.md`, `security.md`, and this file.
2. Identify the affected deliverables, state domains, trust boundaries and compatibility contracts.
3. Distinguish **agreed constraint**, **proposal**, and **open technical decision**. Use a small feasibility spike when evidence is missing; treat the Rust local agent as approved; do not prematurely cement its framework/transport, first supported OS, Lean scope, plotting stack or collaboration engine.
4. Present the smallest compliant design, alternatives, rollout/migration impact and failure modes. Request owner approval for material product/architecture changes.
5. Implement with tests for boundaries, offline behavior, errors, data migration and security where applicable.
6. Update the authoritative specification and append evidence-based change details to `docs/LOGS/PROGRESS.md`; do not rewrite historical logs.

## 11. Architecture acceptance checklist

A task changing architecture is not complete until its applicable checks have evidence:

- [ ] Desktop host remains a service manager; notebook/account UX remains in localhost web UI.
- [ ] Local notebook remains functional offline without Google or Neon.
- [ ] No remote command can silently initiate Python/Lean execution.
- [ ] Graph data edges remain DAG-valid and reference edges remain non-executing.
- [ ] Python output isn't mislabeled as Lean-verified proof.
- [ ] Cloud/storage secrets never enter client bundles or launcher logs.
- [ ] Data serialization, migrations and sync compatibility are considered and tested where applicable.
- [ ] Test results and limitations are logged accurately in `PROGRESS.md`.

## 12. Related documents

- Product decisions: `docs/PROJECT-rules-and-descriptions/PRD.md`
- Technical contracts and open ADRs: `docs/PROJECT-rules-and-descriptions/TRD.md`
- User flow/ownership: `docs/PROJECT-rules-and-descriptions/AFD.md`
- UI boundaries: `docs/PROJECT-rules-and-descriptions/DBD.md`
- Local/cloud schema: `docs/PROJECT-rules-and-descriptions/BSD.md`
- Phase gates: `docs/PROJECT-rules-and-descriptions/IPD.md`
- Other agent rules: `docs/AGENT-rules/workflow.md`, `security.md`, `code-quality.md`, `testing.md`
- Work journal: `docs/LOGS/PROGRESS.md`

**Out of scope for this file:** Detailed API definitions, concrete DB migrations, final framework selection, UI tokens, skill installation, and root `AGENTS.md` (created at the end of documentation preparation).

## Mandatory initial monorepo and bucket boundaries

The repository contains `apps/desktop/` (service-only launcher), `apps/web/` (localhost notebook UI), `apps/local-agent/` (local computation/persistence API), and `apps/server/` (independently deployed cloud API), with versioned contracts under `packages/`. **Only two artifacts are distributed:** desktop bundle = desktop + web + local agent; cloud deployment = server. No login or notebook-list UI in desktop launcher, no Python/Lean execution on cloud server, and no Neon secret in desktop/client builds.

Use **one private Neon Object Storage bucket initially**, named by the server-only variable `S3_BUCKET_NOTEBOOK_ASSETS` (suggested `notebook-assets`). Prefixes organize notebook snapshots, assets, datasets and published outputs, but **never replace access-control checks** in `apps/server/`. Additional buckets require a documented isolation/retention need. Local SQLite and filesystem assets remain available offline.

Put secrets only in `apps/server/.env` or a cloud secret manager; local configuration belongs to `apps/local-agent/.env` or local app settings. `.env.example` files contain placeholders only. Before changes to boundaries, reconcile PRD, TRD, BSD, IPD and update `docs/LOGS/PROGRESS.md`.


## Approved implementation language — Rust

`apps/local-agent` uses **Rust** for the localhost API, subprocess management and local orchestration. Keep Python as the mathematical computation runtime and Lean as the proof-checking runtime. Do not confuse Rust agent selection with a final decision to use Tauri for the launcher; that remains a separate GUI/packaging question.

## Approved native-first execution — DEC-019 (2026-11-02)

Use managed native Python/Lean toolchains with the Rust agent. Normal installation and execution must not depend on Docker Desktop, Podman, WSL2 or a Linux VM. Distribute runtimes or provision them through guided setup; optional Docker development/CI use does not change this requirement. This supersedes earlier container-first proposals.

Keep shared HTTP, orchestration, runtime management and notebook logic portable. Isolate OS supervision behind ordinary Rust lifecycle values/operations and conditional modules; no Win32 handles or Job Object types in the portable interface. Windows uses Job Objects; Linux/macOS supervisors must be separately implemented and validated. SPIKE-08B is Windows-only and must not supply fake cross-platform implementations or imply hostile-code isolation.

Maintain Windows, Linux, macOS Intel and Apple Silicon compatibility targets and build/test each native distribution separately. Target support is not established by a Windows test. Keep the browser-based UI; do not introduce a custom GPU abstraction. Untrusted-code isolation remains a separate security requirement; import/open/sync never executes code.

## Approved contributor boundary — UI Lab V1 (2026-11-12)

AI Studio owns presentation and visual QA in the separate sibling UI Lab; Codex owns application/storage/contracts/security/runtime/integration in the authoritative product repository. Use the actual `apps/web/src/ui` view with readonly `src/contracts/notebook-view.ts` data/events. Keep persistence, theme preference effects, unsaved-change handling and safe Markdown rendering in application-owned code. Never export runtime clients or manufacture proof status in fixtures.

Only exact `tools/ui-lab/sync-manifest.json` mappings may enter product code through a reviewed integration PR. Protected contracts/packages/workflows/backend files are not synced. The privileged manual workflow executes trusted product tooling only; imported code builds/tests in separate secret-free CI. No main push, forced overwrite, automatic merge or unconditional reverse mirror. Follow `tools/ui-lab/README.md` for baseline refresh and owner-managed remote setup. This development collaboration does not implement notebook collaboration, a second production frontend or the future portal.
