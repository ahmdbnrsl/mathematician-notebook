# Testing and Verification Rules for Coding Agents

**Version:** 0.1.0  
**Status:** Draft — product-owner review pending  
**Canonical path:** `docs/AGENT-rules/testing.md`  
**Scope:** Local Host Manager, localhost web UI, local runtime agent, notebook core, cloud API, and later collaboration.

> **Purpose:** Make every completion claim evidence-based. This policy complements `workflow.md`, `security.md`, `code-quality.md`, and acceptance gates in `docs/PROJECT-rules-and-descriptions/IPD.md`. It specifies test obligations, not a mandated testing framework or an authorization to begin implementation.

## 1. Core testing contract

1. **Start from requirements.** Identify applicable PRD acceptance criteria, TRD safety constraints, BSD invariants, AFD user flow, and IPD milestone before writing tests. Prefer behavioral assertions over tests coupled to implementation details.
2. **Test the smallest useful layer first.** Unit-test pure invariants; integration-test process, persistence, API and adapter boundaries; run E2E only for cross-component workflows. Add regression tests for confirmed bugs.
3. **No invented evidence.** Report the exact command, environment, exit status, and observed results. `Not run`, `Blocked`, `Failing`, and `Passing` are distinct. Never mark tests passing merely because test files exist.
4. **Test before declaring done.** Run the relevant targeted tests plus affected lint/type checks; use full suite or platform tests at release gates. Document any unavailable platform, runtime, service, or tool.
5. **Tests must be reproducible.** Pin required versions, isolate fixtures, avoid global machine state, and make cleanup explicit. Network-dependent tests must be separately classified.
6. **Security failures block release.** Do not waive a critical trust-boundary test without documented review and a contained mitigation.

## 2. Test levels and ownership

| Level | Focus | Representative checks |
|---|---|---|
| Unit | Pure schema/graph/state transformations | Notebook serialization, cycle detection, stale propagation |
| Component | Editor and individual UI states | Cell toolbar, missing dependency warning, run state, keyboard access |
| Integration | Real module/service boundaries | Browser ↔ loopback agent, runtime adapter ↔ process, SQLite ↔ filesystem |
| Contract | Versioned payload and API compatibility | Local agent request validation, cloud REST auth, notebook format migration |
| E2E | User-visible local research workflow | Install/provision → launch → guest → edit/run → save/reopen → offline |
| Security | Trust boundaries and abuse cases | Drive-by localhost requests, command injection, untrusted imports |
| Recovery | Failures and interrupted operations | Process crash, disk full, corrupted snapshot, interrupted sync |
| Performance | Usability under defined workloads | Large notebook render, bounded graph update and execution cancellation |

Select the level that supplies reliable evidence with minimum setup. Do not replace required integration tests with mocks and then describe a real runtime as verified.

## 3. Notebook document and graph invariants

- Round-trip serialization preserves stable notebook/cell/edge IDs, document order, canvas positions, source text, and schema version. Reject or migrate malformed/unsupported documents with actionable messages; do not silently discard research data.
- Data-dependency edges form a directed acyclic graph. Test self-edge, two-node cycle, longer cycle, duplicate edge, deleted node, cross-notebook edge, and post-merge validation. Reference edges may be reciprocal and must not participate in execution sorting.
- A parent source/input change marks affected downstream **run results** stale; no downstream code executes without explicit user action.
- Deleting a parent retains child cells and surfaces missing-dependency state. Deleting a child leaves upstream nodes intact. Restore and explicit destructive operations require dedicated tests.
- Reordering in Document view or moving nodes in Canvas view must not alter cell identity or dependency semantics.
- Execution runs carry actor, cell revision, environment identity, status, and reproducibility metadata; a stale run cannot masquerade as current.

## 4. Python and Lean runtime verification

- Execute representative Python numeric and symbolic cases with a real, provisioned local interpreter. Verify stdout/stderr, structured outputs, failed imports, errors, timeouts, cancellation, and process cleanup.
- Execute a representative Lean 4 proof with the selected pinned toolchain and Mathlib configuration. Verify compile success, a deliberately invalid proof, diagnostics, goals/Infoview adapter as supported by the milestone, and toolchain mismatch handling.
- Verify that opening, importing, syncing, receiving collaborative edits, or previewing a notebook **does not automatically execute** Python or Lean.
- Exercise runtime unavailability, restart, interrupted installation, environment lock mismatch, and offline execution after successful provisioning.
- Never describe a mocked Lean response or synthetic Python output as actual mathematical verification.
- Numerical/symbolic Python output may generate candidate Lean statements, but verification succeeds only if Lean independently accepts a proof under the recorded toolchain.

## 5. Localhost service and desktop launcher

- Verify desktop launcher states: stopped, starting, running, stopping, failed; test repeated Start/Stop, crashed-agent detection, log redaction, and Open Notebook behavior when the service is unavailable.
- Bind local service to loopback only, and test rejection of unexpected Host/Origin requests and unauthorized state-changing API calls. Include browser-based drive-by request and malicious webpage scenarios.
- Validate command arguments and allowed filesystem paths; exercise traversal and injection attempts using harmless fixtures. Confirm safe defaults for imported or shared notebooks.
- Record OS-specific results separately. A successful test on one OS cannot establish Windows/Linux/macOS parity.

## 6. Local persistence, offline use, and recovery

- Create/edit/run/save/close/reopen a notebook without any cloud access; verify code, Markdown, references, layout, and local assets persist.
- Test atomic or recoverable writes, interrupted save, insufficient disk space, missing or corrupted attachments, and application crash during execution.
- Verify that local guest notebooks remain usable and unchanged when Google login, Neon, or internet access is unavailable.
- For local-to-cloud migration, test explicit notebook selection, ownership mapping, duplicate detection, cancellation, and rollback/recovery.

## 7. Cloud API, Neon database and object storage (Phase 3+)

- Use isolated test databases/buckets or disposable branches, not production. Apply and roll back migrations against a real PostgreSQL test instance where feasible; test constraints, indexes and authorization boundaries.
- Test Google sign-in/session flow with test credentials or provider-approved mocks for unit tests; run separate real integration verification before release. Validate state/PKCE where applicable, token handling, session expiry, and account switching.
- Authenticate and authorize every notebook and asset operation; verify one user cannot access another user's private notebook, snapshot, signed URL, or collaborator permissions.
- Test object upload/download with checksum, metadata commit, expired scoped URLs, orphan cleanup, interrupted upload, and eventual reconciliation. Never assume PostgreSQL and object storage participate in one atomic transaction.
- Simulate offline edits and reconnect. Verify queued mutations, retry/idempotency, duplicate delivery, revision conflicts, and clear user-visible sync state. Never silently discard competing valid edits.

## 8. Real-time collaboration (Phase 3+)

- Test concurrent edits to the same cell, cell creation, reordering, deletion, reconnect, and eventually consistent convergence with two or more clients.
- Validate graph after merge; quarantine/flag edges that introduce execution cycles or dangling references rather than running them.
- Shared document operations must not cause code execution on another participant's device.
- Attribute each execution run/output to its actor and environment. Published snapshots must not overwrite private local outputs without explicit choice.
- Test presence disconnections, permissions changing mid-session, and read-only collaborators.

## 9. UI and accessibility

- Exercise keyboard-only cell creation, navigation, Run, error inspection, focus restoration, switching Document/Canvas, and assistive labels for controls.
- Render representative Markdown + LaTeX, plots, and Lean diagnostics. Test loading/empty/error/offline/stale states, not just success screenshots.
- Check responsive behavior for intended viewport sizes and large content; keep performance thresholds evidence-based instead of invented.

## 10. Test data, tools, and CI

- Keep test notebooks, proof fixtures, and datasets small, deterministic, licensed appropriately, and free of personal or sensitive material.
- Separate fast offline CI checks from slower provisioned-runtime, network, and OS-matrix tests. Label and document environmental prerequisites.
- Use package-native testing tools selected by the eventual tech stack; do not prematurely require a specific runner, database framework, or hosted CI vendor.
- Use explicit timeouts and process teardown; ensure failed tests clean up spawned kernels and temporary servers.
- Avoid flaky sleeps when an observable readiness/health condition can be asserted.

## 11. Minimum verification by milestone

| Milestone | Minimum evidence required |
|---|---|
| Phase 0 feasibility | Real Python, Lean/Mathlib, plotting and agent integration spikes; OS and security assumptions recorded; failures documented |
| Phase 1 notebook core | Schema/graph unit tests, four-cell integration, manual execution, save/reopen and no-auto-execution E2E |
| Phase 2 local-first alpha | Installer, offline persistence, crash recovery, loopback hardening and chosen OS smoke tests |
| Phase 3 cloud/collaboration | Neon integration, object storage consistency, authorization, sync conflict and two-client concurrency tests |
| Phase 4 research expansion | Targeted mathematical interchange/plotting regression and benchmark evidence for new behavior |

Refer to IPD for the complete exit criteria. A milestone cannot be marked complete while a required test is unrun, unless an explicit blocker/exception is documented and the milestone is left incomplete.

## 12. Codex task completion report

At the end of each meaningful task, provide and log:

```text
Scope/requirement IDs:
Changed files:
Tests run: <exact commands or manual steps>
Results: <pass/fail/skipped/blocked counts when known>
Environment: <OS, runtimes, relevant versions>
Untested areas and reason:
Security implications:
Next action:
```

Update `docs/LOGS/PROGRESS.md` with a truthful dated entry. Never paste real credentials, access tokens, sensitive notebook data, or private logs into test reports.

## 13. Precedence and change control

If this policy conflicts with a documented product/architecture invariant, pause the conflicting operation and document the discrepancy rather than quietly redefining scope. New required test infrastructure or framework changes belong in TRD/IPD first, then this policy. This file does not substitute for `security.md`, code review, or actual execution evidence.
