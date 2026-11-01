# Codex Agent Entry Point — Mathematical Research Notebook

This file is the repository-level entry point for coding agents. Detailed, topic-specific guidance lives under `docs/AGENT-rules/`. **Do not treat design drafts as implemented features or approved technical choices.**

## Before any task

1. Read `docs/LOGS/PROGRESS.md` (current snapshot, open questions, latest entries, and next actions).
2. Read `docs/PROJECT-rules-and-descriptions/PRD.md` and `IPD.md` for scope and implementation phase; open only other specifications relevant to the task:
   - `TRD.md` — technical architecture and runtime requirements.
   - `AFD.md` — application flows and failures.
   - `DBD.md` — interaction and visual design.
   - `BSD.md` — storage, schema, and synchronization model.
3. Read `docs/AGENT-rules/workflow.md`, then the relevant policy files below. Apply `security.md` whenever changing execution, localhost, authentication, storage, networking, sync, or imported notebooks.
4. Check existing code and tests before proposing changes. Define narrow acceptance criteria; identify unresolved decisions instead of silently choosing a permanent architecture.

## Topic-specific policies

- [`workflow.md`](docs/AGENT-rules/workflow.md) — scope, task planning, implementation process, reporting.
- [`security.md`](docs/AGENT-rules/security.md) — threat boundaries, untrusted code, authentication, secrets and cloud safety.
- [`code-quality.md`](docs/AGENT-rules/code-quality.md) — minimal changes, types, validation, maintainability.
- [`testing.md`](docs/AGENT-rules/testing.md) — testing strategy and honest evidence.
- [`architecture.md`](docs/AGENT-rules/architecture.md) — component boundaries and invariants.
- [`documentation.md`](docs/AGENT-rules/documentation.md) — traceability and synchronized documentation changes.
- [`definition-of-done.md`](docs/AGENT-rules/definition-of-done.md) — completion gates and reporting statuses.

## Non-negotiable product boundaries

- The desktop manager controls **local services** (start/stop, status, logs, runtime setup, opening the browser). It is **not** the notebook library, login UI, or editor.
- The **localhost web app** hosts Google sign-in, guest mode, local/cloud notebook library, editor, document/canvas views, and cell interactions.
- Python and Lean execute on the **user's device**. Offline notebook editing and execution must remain available after initial setup; cloud is optional for guest users.
- The separate cloud API handles Google sign-in/session services, synchronization, access controls and future collaboration with Neon PostgreSQL and private object storage. Never expose privileged Neon credentials in local software.
- Execution dependencies form an acyclic directed graph; conceptual reference links may be bidirectional. Downstream outputs become stale when upstream inputs change; execution is **manual by default**. Removing a parent must not silently delete descendants.
- Never auto-execute notebook code when importing, opening, editing, or synchronizing a document. Never claim numeric computation is a Lean-verified proof.
- Collaboration is a **later milestone**, not a Phase 0 gate. Keep per-user execution history distinct from shared source data.

## During and after a task

- Prefer the smallest safe change that meets the approved requirement. Verify it with applicable tests, and report exactly what was or was not run.
- After meaningful work, update `docs/LOGS/PROGRESS.md`: current snapshot, next actions, dated append-only log entry, changed files, verification evidence, risks, and next step. Update impacted specifications only when the requirements or design actually change.
- If documents conflict or a blocking decision is unresolved, surface the conflict; do not invent approval. Do not perform destructive or production-affecting operations without explicit authorization.
- Avoid embedding secrets, private datasets, sensitive logs, or credentials in documentation, code, or progress entries.

## Status

This repository contains **Phase 0 Rust experiments**. See `docs/LOGS/PROGRESS.md` for actual verification evidence. These slices do not establish mathematical runtime integration, hostile-code isolation, cross-platform support, database migrations or release readiness.

> **Approved architecture decision:** `apps/local-agent` uses Rust. Python is the math kernel and Lean is the proof runtime. See TRD, IPD and `docs/AGENT-rules/architecture.md` for the detailed constraints.
