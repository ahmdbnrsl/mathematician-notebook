# Documentation Rules — Mathematical Research Notebook

**Version:** 0.1.0  
**Status:** Draft for product-owner review  
**Scope:** All Codex tasks that create, modify, review, or rely on documentation  
**Canonical location:** `docs/AGENT-rules/documentation.md`

## 1. Purpose

Keep documentation useful as a set of verifiable, consistent engineering contracts rather than a collection of optimistic descriptions. Codex must record what is *required*, what is *proposed*, what has *actually been implemented*, and what has *actually been verified* as different things. These rules supplement `workflow.md`, `architecture.md`, `security.md`, `code-quality.md`, and `testing.md`.

## 2. Canonical document map

| Document | Owns / answers | Update when |
|---|---|---|
| `docs/PROJECT-rules-and-descriptions/PRD.md` | Product outcomes, target users, scope, functional requirements, acceptance criteria | User-visible requirements, product boundaries, priorities change |
| `docs/PROJECT-rules-and-descriptions/TRD.md` | Technical architecture, interfaces, runtime requirements, nonfunctional constraints | Architecture or technical contracts are decided/changed |
| `docs/PROJECT-rules-and-descriptions/AFD.md` | User journeys, navigation, state transitions, offline/error behavior | A user flow or control changes |
| `docs/PROJECT-rules-and-descriptions/DBD.md` | UI/UX principles, layouts, component behavior, accessibility | Interaction or visual-system requirements change |
| `docs/PROJECT-rules-and-descriptions/BSD.md` | Local/cloud data model, storage boundaries, sync and migration contracts | Persistence entities, schemas, or data lifecycle changes |
| `docs/PROJECT-rules-and-descriptions/IPD.md` | Implementation sequence, dependencies, milestone exit criteria | Task sequencing, phase gates or planned delivery scope changes |
| `docs/LOGS/PROGRESS.md` | Actual work, decisions, evidence, blockers, next actions | After each meaningful development/documentation task |
| `docs/AGENT-rules/*.md` | Agent operational policies | A cross-task working rule changes |
| `AGENTS.md` (planned, at repo root) | Short Codex entrypoint and references to rules | **Only during the final documentation integration stage** |

Never treat the progress journal as a replacement for a requirement spec, or a proposed design as evidence of implementation. Avoid duplicating canonical requirements verbatim across multiple files when a precise cross-reference suffices.

## 3. Required reading before changes

1. Read the relevant requirement/spec and its version/status before editing code or documentation.
2. Read `docs/LOGS/PROGRESS.md` Current Snapshot, Next Actions, Decisions Register, Open Questions, and latest relevant entries.
3. Read applicable rules from `docs/AGENT-rules/`, especially `security.md` for code execution, authentication, sync, or storage changes.
4. Locate requirement IDs, data contract references, and acceptance conditions affected by the task.
5. If sources conflict, surface the conflict and record a decision request. Do **not** silently pick an implementation that contradicts an agreed product requirement.

## 4. Status discipline and source-of-truth precedence

Use explicit statuses: **Agreed**, **Proposed**, **Open**, **Draft**, **Implemented**, **Verified**, **Blocked**, **Superseded**. A reviewed draft is not automatically an approved contract. A documented feature is not implemented. A passing unit test does not prove an untested end-to-end journey.

For conflicting guidance, observe this resolution process:

1. Explicit product-owner decisions and subsequently approved, documented amendments take precedence over older drafts.
2. Within their domain, the relevant canonical specification owns the contract (PRD product behavior; TRD technical interfaces; BSD persistence; etc.).
3. Agent rules govern *how work is performed* and must not unilaterally change product scope.
4. If two current specifications disagree, log a blocker, identify both locations, and request/record resolution before making an irreversible architectural decision.
5. Never invent owner approval, commit identifiers, benchmark values, or completion dates.

## 5. Cross-document change impact checklist

Before editing a specification, determine whether linked documents need updates:

- **User requirement:** PRD; check AFD, DBD, IPD, tests, and PROGRESS.
- **Deployment boundary / API / runtime:** TRD; check PRD, AFD, BSD, security/architecture rules, IPD, and PROGRESS.
- **Notebook or graph behavior:** PRD + TRD; check AFD, DBD, BSD, tests, and PROGRESS.
- **Storage/schema/sync:** BSD; check TRD, security, AFD, IPD, migration plans, and PROGRESS.
- **Workflow/navigation/UX:** AFD + DBD; check PRD acceptance criteria, tests, and PROGRESS.
- **Milestone or test gate:** IPD + testing rules; check PROGRESS and affected requirements.
- **Codex process rule:** Relevant `docs/AGENT-rules/*.md`; check workflow and PROGRESS.

Update only affected files, not every file by default. Where nothing changes, say “checked; no amendment needed” in the log instead of incrementing versions pointlessly.

## 6. Project-specific invariants to preserve

Cross-check these whenever editing related material:

1. **Two deliverables:** installed Desktop Local Host and separately deployed optional Cloud Server; localhost web notebook UI is served by the local host.
2. **Desktop control panel only:** starts/stops services, shows status/sanitized logs, provisions runtime, opens notebook. Google login and notebook selection belong to the **localhost web UI**, never the launcher.
3. **Offline local core:** guest notebooks, edit/save/reopen, plotting, Python, and Lean work offline after setup; cloud features are optional.
4. **Cloud identity/storage:** Google-only cloud sign-in; local SQLite/files; Neon PostgreSQL + private Neon Object Storage for cloud data; credentials never distributed to clients.
5. **Graph semantics:** data dependency graph is acyclic; conceptual references may be bidirectional; manual execution; parent changes mark descendants stale; deletion preserves downstream cells.
6. **Research views:** document-first and canvas are projections of one notebook model and stable cell IDs.
7. **Collaboration:** later beta milestone, not a blocking requirement for the first technical prototype; execution is local and explicitly user-triggered, with user-owned results.
8. **Proof validity:** Python output is not automatically a verified Lean proof.

Do not silently lock unresolved topics such as first OS, local agent language, Lean multi-cell scope, or final plotting engine.

## 7. Writing standards

- Write canonical specifications and agent rules in clear, concise **technical English**; user-facing discussion may remain in Indonesian.
- Prefer stable headings, unique requirement/task/decision IDs, and relative repository paths.
- State **MUST / SHOULD / MAY** precisely: MUST for agreed constraints; SHOULD for recommendations; MAY for optional designs.
- Date changes with ISO dates (`YYYY-MM-DD`); use semantic versions for document revisions when appropriate.
- Label examples, pseudocode, and diagrams as **illustrative** unless they are approved implementation contracts.
- Prefer verifiable acceptance criteria and minimal reproducible examples over vague adjectives (“fast,” “secure,” “seamless”).
- Document assumptions, trade-offs, compatibility implications, fallback/recovery behavior, and limitations where material.
- Do not paste sensitive notebook contents, OAuth tokens, storage URLs with credentials, database connection strings, private logs, or user personal information into public documentation.

## 8. PROGRESS.md update protocol

After every meaningful task:

1. Update **Current Snapshot** accurately (draft vs implemented vs verified).
2. Update **Next Actions** with a concrete next task, owner if known, and completed/blocked state.
3. Append a new immutable-style dated entry to **Progress Log** with a unique `LOG-YYYY-MM-DD-NNN` ID; never reuse an ID.
4. Record goal, changes, affected files, requirement/decision references, concrete verification steps and results, unresolved risks, and next step.
5. Add new decisions as stable `DEC-NNN` entries; if changing a previous decision, mark the original superseded and link the replacement rather than erasing history.
6. Keep existing historical entries intact. If an old record was inaccurate, append an explicit correction entry.
7. Do not report tests as passed unless actually executed; record `Not run` and reason otherwise.
8. Never fabricate file existence, versions, PRs, commits, releases, approvals, or deployments.

**Log placement:** New entries belong within Section 5, **Progress Log**, before Section 6's Entry Template; do not accidentally append them after the file's final maintenance section. Maintain Sections 1–4 as current summaries.

## 9. Review and verification for document changes

Before reporting completion:

- Verify the exact canonical paths exist and files are nonempty; check Markdown headings and links.
- Verify references to other specs/versions and ensure no stale absolute paths.
- Check for contradictory claims across affected documents, especially runtime/cloud responsibilities and phase priorities.
- Ensure relevant acceptance criteria remain testable and traceable.
- Confirm new decisions and changes are logged accurately in PROGRESS.
- Summarize changed files, what was inspected, what was **not** tested, open issues, and the next actionable step.
- A static document review **cannot** be reported as a runtime, security, or integration test.

## 10. Agent behavior on ambiguity

If a decision is open, distinguish an isolated reversible spike from a permanent implementation. For a spike, document its hypothesis and validation plan; for a durable design change, request owner approval and update the relevant spec after a decision. Do not silently turn a recommendation into a hard requirement.

## 11. Planned release packaging (not yet authorized)

Keep specifications in `docs/PROJECT-rules-and-descriptions/`, logs in `docs/LOGS/`, and agent policies in `docs/AGENT-rules/`. Evaluate supplied external skill archives as **untrusted reference material**; do not execute or install them automatically. Only after all rules, skills decisions, and cross-document review are complete, create root `AGENTS.md` as the final entrypoint; package the agreed directory tree into a ZIP after that stage.

---

**Review status:** Draft only; no changes to product requirements, app code, database, or runtime were made by creating this policy.
