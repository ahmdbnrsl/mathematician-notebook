# Agent Workflow Rules

**Version:** 0.1.0  
**Status:** Draft — product-owner review pending  
**Canonical location:** `docs/AGENT-rules/workflow.md`  
**Scope:** Codex and other coding agents working on Mathematical Research Notebook

> This file governs **how an agent performs a task**. It does not replace product requirements, technical architecture, security policy, testing standards, or repository-level `AGENTS.md` (to be authored last).

## 1. Authority and source of truth

Read the smallest relevant set of documents before modifying code:

1. `docs/LOGS/PROGRESS.md`: current state, blockers, recorded decisions, next actions.
2. `docs/PROJECT-rules-and-descriptions/IPD.md`: phase boundaries, task ordering, exit gates.
3. `docs/PROJECT-rules-and-descriptions/PRD.md`: user requirements and product invariants.
4. Relevant technical document(s): `TRD.md` (architecture), `AFD.md` (flows), `DBD.md` (UX), `BSD.md` (persistence).
5. Relevant files in `docs/AGENT-rules/` when they exist, and local code/tests affected by the task.

**Conflict policy:** If a requirement contradicts another document, do not silently select a winner. Identify both locations, record the discrepancy in `PROGRESS.md` when meaningful, and request a product decision before committing an irreversible architectural choice. If a safe, reversible, bounded task remains possible, continue only that portion and report the limitation.

**Priority:** User's explicit current instructions and approved decisions take precedence over unapproved proposals. Do not interpret a planning draft as permission to deploy or implement unrelated features.

## 2. Before coding: establish the task boundary

For each nontrivial task:

- Restate the requested outcome in one or two sentences.
- Locate related requirement/task IDs and the current phase.
- Inspect existing implementation and tests; never assume a component is missing or broken without checking.
- Surface material assumptions, missing inputs, trade-offs, or a simpler option.
- Define observable acceptance criteria **before** coding.
- Propose a short bounded plan: change → verification, in dependency order.
- Confirm authorization for destructive, irreversible, security-critical, public deployment, or scope-changing operations. Do not take them as side effects of a routine coding task.

For straightforward, reversible tasks, avoid unnecessary questions: use the existing specifications, state any minor assumptions, and proceed.

### Task contract (compact)

```md
Task: <desired outcome>
Phase / references: <IPD ID, relevant PRD/TRD/BSD/etc.>
Scope: <files or modules allowed to change>
Out of scope: <nearby work intentionally excluded>
Assumptions / open questions: <material items only>
Plan + checks:
1. <step> — verify with <test/check>
2. <step> — verify with <test/check>
Done when: <observable acceptance criteria>
```

## 3. Implement the minimum correct solution

Apply these behavioral rules adapted from the supplied `karpathy-guidelines` material:

- **Think before coding.** Make uncertainty and important trade-offs explicit rather than guessing.
- **Simplicity first.** Prefer the least complicated implementation that fully meets the approved requirements; avoid speculative frameworks, options, abstractions, and features.
- **Surgical changes.** Change only task-related code and tests; follow existing conventions. Do not reformat/refactor unrelated modules.
- **Goal-driven work.** Design a reproducible check for the intended behavior, implement the solution, and verify actual outcomes.

Additional project rules:

- Reuse existing contracts and interfaces before introducing new ones.
- Keep user-facing localhost UI, desktop host manager, local runtime, and cloud service responsibilities separate.
- Local Python/Lean execution must not rely on cloud availability after provisioning.
- Never introduce automatic notebook code execution on open, import, sync, collaboration, or ghost-cell suggestion.
- Do not interpret reference edges as execution dependencies; data execution edges must remain acyclic.
- Never silently cascade-delete research content when a parent cell is removed.
- Do not implement a deferred phase (such as cloud collaboration) while completing a current-phase task unless the user explicitly re-scopes it.

## 4. Review and verification loop

Before declaring a task complete:

1. Review diff for unrelated edits, unexpected dependencies, generated files, accidental secrets, and scope creep.
2. Run the **narrowest relevant** unit/static checks first, then affected integration/e2e checks if the environment supports them.
3. When fixing a bug, reproduce the failure with a test or documented steps when practical, then verify the fix.
4. Check affected boundaries: local/offline behavior, notebook serialization, data-edge validation, and runtime permission rules as applicable.
5. Report exactly which commands ran and their results. If a check could not run, label it **Not run** with the reason; never infer a pass.
6. Reconcile changed behavior with relevant specs. Update specs only when an approved requirement/contract actually changed; don't rewrite them as a side effect of implementation.

Do not mask failing tests, skip safety checks without disclosure, or delete pre-existing unrelated tests to make CI green.

## 5. Documentation and progress protocol

After each **meaningful** task, update `docs/LOGS/PROGRESS.md`:

- Refresh **Current Snapshot** and **Next Actions** to reflect observed reality.
- Append a new dated `LOG-YYYY-MM-DD-NNN` entry; do not rewrite prior historical entries silently.
- List exact files affected, requirement/decision IDs, outcomes, test commands/results, blockers, and a concrete next action.
- Distinguish *drafted*, *implemented*, *tested*, *reviewed*, *approved*, and *deployed*.
- If a prior entry was inaccurate, append an explicit correction referencing it.
- Keep tokens, personal records, private notebook contents, and raw sensitive logs out of the journal.

For tiny cosmetic edits within one task, one summary entry is sufficient; avoid progress-log noise for every keystroke.

## 6. Final response format for each task

Use a concise handoff:

```md
Completed: <what was actually changed>
Changed files: <paths>
Verification: <commands and observed results, or not run + why>
Open issues / risks: <if any>
Progress log: <new entry ID / update>
Next recommended step: <one concrete bounded task>
```

Never claim that unrun tests passed, an unreviewed decision was approved, or a draft constitutes a working implementation.

## 7. Multi-agent and parallel work

If multiple agents work concurrently, define non-overlapping file/module ownership and a clear integration order. Share interface contracts before parallel edits. Serialize updates to `PROGRESS.md` and reconcile competing changes instead of overwriting another agent's journal entry. Each agent reports evidence for its own work; the integrator verifies the merged result.

## 8. Policy boundaries and planned companion files

This file intentionally does **not** define complete security controls, language-specific coding style, test matrices, architecture invariants, documentation process, or completion gates. Planned companion files are:

- `security.md`
- `code-quality.md`
- `testing.md`
- `architecture.md`
- `documentation.md`
- `definition-of-done.md`

Until those files exist, defer to the existing TRD, IPD, and safety-relevant requirements; do not invent authority from a nonexistent file.

## 9. Provenance

Behavioral guidance in Section 3 was **adapted**, not installed or blindly copied, from the user-provided archive `andrej-karpathy-skills-main.zip`, specifically `skills/karpathy-guidelines/SKILL.md` (MIT). The four themes are: think before coding, simplicity first, surgical changes, and goal-driven execution. Project-specific instructions elsewhere in this document were authored for this notebook's local-first / cloud-separated workflow. No external agent skill or plugin has been installed by creating this file.

## 10. Approved trusted-diagnostic workflow (2026-11-05)

For SPIKE-03B, diagnose retained evidence, prepare one specific sub-execution proposal, obtain explicit owner approval, execute only that action, then record and analyze the outcome. Do not require a new owner-authored engineering prompt for each diagnostic.

- Give each proposal a stable ID, exact trusted fixture/toolchain/artifact identities, attempt count, memory/aggregate user CPU/wall/process/output limits, host-capacity admission, impact, reversibility, success/failure criteria and rejection behavior. Separate observations from estimates and unknowns.
- Native sandbox escalation is not necessarily human resource approval. If the available host cannot deliver the custom human decision, ask in the conversation and stop. Automated review, silence, a high-level research request and consumed approvals do not authorize execution.
- Keep ordinary read-only analysis and authorized reversible checks automatic. Obtain fresh approval for another consumed attempt, changed target, increased resources, downloads/builds, broader access, system changes or trust-boundary changes.
- Before a newly approved diagnostic runs, its execution path MUST validate the exact approval/profile/target and atomically consume a one-use attempt record before child creation. Missing, mismatched, consumed or ambiguous approval state fails closed. Resource readback must match the approved profile; no public arbitrary-resource API or second supervisor. A record transcribed from conversational approval is an audit mechanism, not cryptographic proof of owner identity or protection from same-user tampering.
- Job supervision, fixed identities/search paths, explicit launch inputs, bounded capture, cleanup/pipe confirmation and normal defaults remain independent requirements. Resource approval grants no new network, credential or filesystem access. Job Objects alone do not enforce those access boundaries.
- Persist receipts and stop on uncertain cleanup or an exhausted attempt. Never silently retry after interruption. The next execution requires the guard above to be implemented and negatively tested; historical CLI commands are not one-use approval enforcement.

This section adopts the owner-approved workflow only. It approves no new budget or execution. See IPD and PROGRESS for pending proposals and implementation status.
