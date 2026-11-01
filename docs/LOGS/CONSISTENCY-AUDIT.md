# Documentation Consistency Audit — Mathematical Research Notebook

**Audit date:** 2026-11-01  
**Status:** Static documentation audit completed; owner review and engineering validation pending  
**Scope:** Six specifications, seven topic-based Codex rules, development log, and Karpathy skill assessment.

## 1. Canonical folder inventory

- `docs/PROJECT-rules-and-descriptions/`: `PRD.md`, `TRD.md`, `AFD.md`, `DBD.md`, `BSD.md`, `IPD.md` — all present.
- `docs/AGENT-rules/`: `workflow.md`, `security.md`, `code-quality.md`, `testing.md`, `architecture.md`, `documentation.md`, `definition-of-done.md` — all present.
- `docs/LOGS/`: `PROGRESS.md`, `SKILLS-EVALUATION.md`, `CONSISTENCY-AUDIT.md` — all present.
- Root `AGENTS.md` intentionally **not yet created**. ZIP distribution intentionally **not yet packaged**.

## 2. Agreement checks

| Topic | Status | Canonical treatment |
|---|---|---|
| Product deliverables | Consistent | Desktop Local Host + independently deployed Cloud Server (planned P2). |
| Desktop manager UI | Consistent | Service start/stop, local logs/health, runtime setup, Open Notebook. No Google login or notebook library here. |
| Localhost browser UI | Consistent | Guest/local/cloud library, account UI, document-first editor, canvas, four cells. |
| Authentication | Consistent | Guest local; Google is only cloud sign-in option. Implementation of OAuth session provider remains undecided. |
| Execution | Consistent | Python and Lean local only; no implicit code execution on import, edit, open, or sync. |
| Graph semantics | Consistent | Data-dependency DAG, no cycles; conceptual references may be bidirectional; stale marking and manual rerun; preserve children after parent deletion. |
| Data storage | Consistent | SQLite and local assets; Neon PostgreSQL and private Neon Object Storage for cloud. Never ship privileged Neon credentials to clients. |
| Collaboration | Consistent | Later-phase beta; each collaborator executes locally and owns own run results. |
| Phase structure | Consistent | Phase 0 feasibility, P0 core, P1 local alpha, P2 cloud/collaboration, P3 future expansion. |
| Codex rules | Consistent at principle level | Seven subject-specific files; skills archive not installed; root entrypoint deferred. |

## 3. Findings and corrections

- **AUD-001 — Stale progress snapshot version (fixed):** `PROGRESS.md` referred to `PRD.md` v0.1.5 although its canonical header is v0.1.6. Snapshot corrected.
- **AUD-002 — Obsolete agent-policy folder label (fixed):** progress header still described `AGENT-rules` as future; updated to acknowledge seven existing drafts.
- **AUD-003 — Decision register ID order (fixed):** `DEC-011` preceded `DEC-010`. Rows reordered without changing decision text or historical entries.
- **AUD-004 — Open review gates (not an error):** Some document references describe earlier versions inside historical log entries. These are preserved as history, not silently rewritten. All six specs and seven rules are still drafts and should not be described as engineering-proven.
- **AUD-005 — Pending design validation (not an inconsistency):** Supported OS, local agent implementation, Lean scope, plotting engine, portable notebook format, public license, OAuth provider, CRDT conflict handling and Neon operational limits remain open. Do not silently resolve in Codex.

## 4. Follow-up review before engineering

1. Approve product scope and phase gates; resolve decisions needed for Phase 0 only.
2. Validate critical local-security controls (loopback authentication/origin checks, no auto-execution, process isolation) with executable tests.
3. Prototype Lean/LSP/Mathlib and Python↔plot data interfaces before committing to deep adapters or packaging assumptions.
4. Design consistency validation for collaborative graph merges and storage upload commits during P2.
5. Create root `AGENTS.md` as short routing/index instructions **after** review of drafts, then package the canonical tree without legacy duplicate files.

## 5. Audit method and limitations

Checked canonical file inventory, Markdown header versions, internal `docs/*.md` references, key decision statements, phase sequencing, and policy overlap. This is a **static textual audit**; it does not prove security, correctness, external service availability, runtime compatibility, or application behavior. No application code was inspected or executed. The original ZIP was treated as untrusted reference material and not installed.
