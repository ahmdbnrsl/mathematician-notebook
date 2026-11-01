# Definition of Done — Coding Agent Completion Rules

**Version:** 0.1.0  
**Status:** Draft — product-owner review pending  
**Canonical path:** `docs/AGENT-rules/definition-of-done.md`  
**Applies to:** All Codex tasks across documentation, local host manager, localhost notebook UI, local runtimes, and cloud backend.

> **Purpose:** Establish evidence-based conditions for declaring work complete. A drafted design is not implemented functionality; code that compiles is not necessarily verified behavior; a passing unit test is not production readiness. This policy supplements `workflow.md`, `testing.md`, `security.md`, `documentation.md`, and the milestone gates in `docs/PROJECT-rules-and-descriptions/IPD.md`.

## 1. Completion status vocabulary

Use exactly one primary status per task:

| Status | Meaning | May be described as “done”? |
|---|---|---|
| `Done` | All applicable acceptance criteria and required verification gates satisfied; evidence recorded. | Yes, for the **specified task scope only**. |
| `Partially completed` | Some deliverables exist, but one or more required criteria are incomplete. | No. |
| `Blocked` | An external decision, unavailable prerequisite, missing access, or safety gate prevents safe continuation. | No. |
| `Not verified` | Work exists, but required checks were not run or results are unavailable. | No. |
| `Not started` | No work performed on the task. | No. |

A completed *documentation draft* may be called “draft created,” never “feature implemented” or “requirements approved.” Distinguish implementation status from review/approval status.

## 2. Preconditions before implementation

- Identify the task boundary, affected modules, and requirement/acceptance references from PRD, TRD, AFD, DBD, BSD, or IPD as applicable.
- Read the Current Snapshot, pending decisions, and latest relevant log entries in `docs/LOGS/PROGRESS.md`.
- Identify security-sensitive trust boundaries, platform dependencies, integration points, and related tests.
- Clarify or log unresolved decisions before permanent changes; an exploratory spike may proceed with explicitly documented temporary assumptions.
- Confirm the task belongs to the current phase. Do not quietly implement cloud collaboration as a prerequisite to the local-first prototype.

## 3. Universal completion checklist

All applicable boxes must be true before assigning `Done`:

- [ ] **Scope:** The requested behavior/deliverable exists within the agreed task boundary; no unrelated product behavior was silently changed.
- [ ] **Acceptance:** Every applicable acceptance condition is met or explicitly excluded by an approved scope adjustment.
- [ ] **Correctness:** Edge cases, error states, and failure recovery appropriate to the task are handled.
- [ ] **Boundaries:** Local manager, localhost UI, local execution/storage, and cloud API responsibilities remain separated.
- [ ] **Security:** Relevant controls from `security.md` are implemented and verified; secrets are absent from client bundles, commits, and logs.
- [ ] **Tests:** Relevant automated tests and static checks were actually run, with commands, environment, and outcomes recorded; failures are not hidden.
- [ ] **Regression:** Nearby behavior and invariants affected by the change were checked.
- [ ] **Documentation:** Affected canonical specifications, user/developer instructions, and migration notes were updated only where necessary.
- [ ] **Progress:** Current Snapshot and Next Actions are accurate, and a factual log entry was added within Section 5 of `docs/LOGS/PROGRESS.md`.
- [ ] **Report:** Final summary states what changed, verified evidence, remaining limitations, and the next action.

A checkbox is not evidence by itself. Link or quote test output, file paths, or observed steps when available. Never invent CI runs, approvals, screenshots, commits, or deployment outcomes.

## 4. Task-specific completion gates

### 4.1 Documentation and planning

- The file exists at the canonical path and renders as valid Markdown.
- Claimed decisions are supported by user-approved scope; proposals and open questions are labeled.
- References to other documents are accurate and paths resolve within the intended repository structure.
- Changed contracts are checked against neighboring specs; conflicts are recorded rather than silently rewritten.
- A draft's `Done` means **draft authored and checked**, not approved or implemented.

### 4.2 Notebook model, editor, and graph

- Notebook save/reopen preserves stable cell IDs, sources, document order, canvas positions, typed connections, and schema version.
- Document and canvas views edit one underlying notebook; switching views cannot create duplicate or divergent cell identities.
- Execution dependencies form a DAG; attempts to create cycles are rejected with actionable feedback.
- Conceptual/reference links can be bidirectional without triggering automatic execution.
- Parent edits mark dependent outputs stale. Parent deletion retains child research content and exposes missing dependencies. Child deletion does not delete parents.
- Importing/opening/syncing a notebook does not execute its code.

### 4.3 Python, Lean, plotting, and execution runs

- The correct local runtime is invoked with appropriate isolation/limits and clear cancellation/error behavior.
- Output is tied to cell ID, source revision, environment/version, execution run, and actor/device where applicable.
- A successful numerical/symbolic result is never mislabeled as a Lean-verified proof.
- Lean proof success is derived from actual Lean checking, not fabricated output or a simple text heuristic.
- Plot links consume declared, validated data types; unsupported mathematical conversions fail clearly.
- Tests cover at least a normal execution path, a failure path, and stale/re-run behavior where applicable.

### 4.4 Desktop Local Host Manager and offline behavior

- Host Manager implements only service operations: start, stop, health/status, sanitized logs, runtime setup, and open-localhost actions.
- Guest login, local/cloud notebook selection, Google sign-in, and research editing remain in localhost web UI.
- Local services listen on loopback and validate authorized origins/requests; external websites cannot silently command local execution.
- After initial provisioning, core notebook work and local Python/Lean execution remain usable without the cloud or internet.
- Start/stop failure, port conflict, missing runtime, and interrupted install paths have clear status and recovery guidance.

### 4.5 Cloud API, sync, and collaboration (later phases only)

- Google-only cloud authentication and guest-local behavior remain separate; cloud is optional for local work.
- Backend alone holds Neon PostgreSQL/Object Storage credentials; authorization applies to every notebook and asset operation.
- Uploads, downloads, metadata commits, checksums, and orphan cleanup handle failure without asserting cross-service atomicity.
- Offline changes reconcile without silently discarding valid edits; protocol/schema compatibility is tested.
- Collaborative edits never trigger another participant's local code execution; each published result has clear provenance.
- Release claims require isolated integration tests for cloud access control and collaboration safety.

## 5. Test evidence requirements

For every verification step record:

1. **Check:** command or manual scenario, with relevant arguments.
2. **Environment:** platform, relevant runtime/tool versions, and whether service access was available.
3. **Result:** `PASS`, `FAIL`, `NOT RUN`, or `BLOCKED`, with actual observed output summarized faithfully.
4. **Coverage/limitations:** what this check does and does not establish.
5. **Follow-up:** owner or next action for failures and omissions.

Do not substitute a linter, mock, compilation, or screenshot for a real Python/Lean runtime integration test when the task acceptance requires actual execution. Tests not run cannot be reported as passed.

## 6. When a task is blocked or only partly complete

- Preserve safe, useful work already finished; do not discard it to make the final report look clean.
- Mark unresolved acceptance conditions explicitly, with the reason and impact.
- If a safety-critical requirement fails, stop risky rollout and report the blocker. Do not weaken protection solely to pass tests.
- State whether changes were left as a documented spike, partial implementation, or draft proposal.
- Update `PROGRESS.md` with the honest status and a concrete next action; do not move the milestone to complete.
- Seek a product-owner decision before making permanent choices among unresolved major architecture alternatives.

## 7. Milestone and release gates

A task's `Done` status does **not** complete its phase automatically. Phase completion requires the distinct exit criteria in IPD, product acceptance checks in PRD, applicable security/regression checks, and product-owner review when mandated. Never infer release authorization from passing local tests.

Keep the agreed order: technical feasibility → notebook core → local-first alpha → cloud sync and collaborative beta → community validation. A demo of one research flow does not imply full Desmos/GeoGebra parity, formal proof interoperability, or production-ready isolation.

## 8. Final response template for Codex

```text
Task: <ID and short title>
Status: Done | Partially completed | Blocked | Not verified | Not started
Scope delivered: <observable behavior or completed document>
Files changed: <canonical paths>
Acceptance results: <criterion -> met/not met with evidence>
Verification: <command/scenario + actual PASS/FAIL/NOT RUN/BLOCKED>
Security / regressions: <what was checked and what remains>
Documentation + progress: <paths, progress entry ID>
Risks / outstanding decisions: <honest limitations>
Next step: <smallest actionable follow-up>
```

## 9. Anti-patterns — never mark done because…

- The code was generated, merged, formatted, or compiled, but behavior was not verified.
- A mocked Lean result looks like a successful proof.
- A notebook UI works online while offline-first acceptance was skipped.
- All tests are green except a relevant, unexplained critical failure.
- A documented feature was treated as an implemented feature.
- A collaborator's output is shown without its owner/run attribution.
- A progress entry or acceptance checkbox was updated without the underlying work.
- A security-sensitive test was skipped without reporting its impact.

## 10. Policy maintenance

This file defines cross-task completion discipline, not the precise acceptance test of every feature. Requirement-specific criteria belong in PRD/IPD and detailed verification practices in `testing.md`. When changing this policy, update `docs/LOGS/PROGRESS.md` and check for contradictions with workflow, security, testing, and documentation rules. Do not create the root `AGENTS.md` until the final documentation-integration stage.
