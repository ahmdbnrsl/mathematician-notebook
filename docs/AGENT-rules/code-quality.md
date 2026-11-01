# Code Quality Rules for Coding Agents

**Version:** 0.1.0  
**Status:** Draft — product-owner review pending  
**Canonical path:** `docs/AGENT-rules/code-quality.md`  
**Scope:** All application code, shared packages, scripts, migrations, and tests in Mathematical Research Notebook.

> **Purpose:** Produce small, readable, correct, maintainable changes without speculative architecture. This policy complements `workflow.md` (task process), `security.md` (safety), future `testing.md` (test strategy), and the six project specifications. It does not authorize implementation or settle open stack decisions.

## 1. Core principles

1. **Understand before editing:** Inspect actual code, its callers, tests, and relevant PRD/TRD/AFD/DBD/BSD/IPD requirements. Ask only when a decision is materially blocking; otherwise use the smallest reversible, documented assumption.
2. **Simplicity first:** Prefer the simplest design that satisfies observable requirements. No speculative abstractions, distributed infrastructure, or plugins for hypothetical use cases.
3. **Surgical changes:** Make the smallest coherent change. Avoid incidental rewrites, bulk formatting, dependency upgrades, unrelated renames, or undocumented schema changes.
4. **Demonstrable correctness:** Tie behavior to acceptance tests and report what actually ran. A clean diff, type check, and tests are evidence, not blanket proof of production readiness.
5. **Respect existing conventions:** Prefer established code style, language and tooling already present. Never invent a package or framework choice while the corresponding IPD feasibility decision remains open.

*Provenance:* These principles are adapted from the user-provided `andrej-karpathy-skills-main.zip` (think before coding, simplicity, surgical changes, goal-driven execution), not a verbatim copy and not an installed plugin.

## 2. Maintain architecture boundaries

- **Desktop Local Host Manager:** Start/stop/status/logging/runtime provisioning/open browser only. Do not put Google login, notebook library, notebook editor, or cloud notebook selection here.
- **Localhost Web UI:** Guest and Google-account UX, local/cloud notebook library, document-first workspace, canvas alternative, explicit cell Run, sync status.
- **Local Agent:** Authorized loopback APIs, local persistence, process orchestration, Python/Lean runtimes, file operations. No implicit remote execution.
- **Cloud Server:** Identity/session, cloud REST endpoints, sharing/permissions, sync, Neon PostgreSQL and private Object Storage, later collaboration transport. No user notebook execution in cloud.
- **Shared contracts:** Pure typed notebook, cell, edge, port, environment, and execution-result schemas where feasible. Avoid importing UI/server/runtime internals into shared schema modules.
- A feature belongs to exactly one primary owner; use explicit interfaces across boundaries. Do not bypass cloud authorization or local agent controls for convenience.

## 3. Type safety and validation

- Use strict type checking and idiomatic static types in languages that support them; avoid `any`, unchecked casts, blanket `except`, or suppressed diagnostics without a narrowly justified reason.
- Validate untrusted input at entry boundaries (imports, API requests, filesystem reads, sync payloads, collaborator changes); types alone are not runtime validation.
- Use versioned schemas and deterministic serialization for portable notebook documents. Preserve stable cell IDs when reordering between document and canvas views.
- Distinguish **data dependency** edges (directed, acyclic) from **research reference** edges (may be bidirectional). Validate cycles on attempted graph mutations and after cloud merges.
- Model missing dependencies, stale outputs, runtime failure, and cancellation distinctly; do not collapse these into a single `error` boolean.
- Mathematical interchange must use explicitly typed, validated values. Numerical evidence and symbolic text are **not** accepted as Lean proof certificates.

## 4. Functional design and state ownership

- Keep pure transformations (validation, graph algorithms, serialization, stale propagation) separated from side effects (process spawn, networking, disk, UI rendering).
- Prefer explicit state machines for local host lifecycle, execution runs, sync status, and authorization transitions. Reject invalid state transitions and preserve error detail safely.
- Keep notebook **document state** separate from each user's **runtime state** and output runs. Do not silently overwrite collaborators' results or treat a published run as current for every device.
- Re-running downstream cells must be **manual** by default. Changes mark affected descendant results stale; never auto-execute on open, import, sync, preview, or collaborator edit.
- Deleting a parent preserves downstream cells with missing-dependency diagnostics; destructive cascade operations require deliberate action and confirmation.
- Offline editing and local execution must not depend on a cloud call after successful provisioning.

## 5. Code organization and naming

- Prefer clear, domain-based names (`CellEdge`, `ExecutionRun`, `NotebookRevision`) over generic terms (`Manager`, `Helper`, `Data`) when they hide meaning.
- Keep modules cohesive and interfaces narrow. Introduce a shared abstraction only after at least one concrete integration demonstrates the common contract.
- Keep UI editor code distinct from graph semantics, runtime adapters, and persistence. Avoid UI code invoking OS process APIs directly.
- Group environment-specific configuration per deployment target; do not hardcode localhost ports, cloud URLs, filesystem roots, or OS paths.
- Avoid circular module imports, unbounded shared mutable state, and untyped cross-process payloads. Prefer explicit dependency injection at runtime boundaries when it improves testability.
- Prefer standard-library or already-approved dependencies. New production dependencies need purpose, maintenance/security review, bundle/setup impact, and a compatibility note.

## 6. Error handling, observability, and resource discipline

- Return useful, structured errors with clear source (schema, dependency, kernel, Lean diagnostics, storage, sync, permission). Do not disguise exceptions with success defaults.
- Give Python and Lean runs execution IDs, cancellation, bounded time/resource behavior, and sanitized diagnostic output. No unbounded background subprocesses or orphan processes.
- Log lifecycle transitions and failure categories, not secrets, raw private notebook content, OAuth tokens, signed URLs, or uncontrolled stdout dumps.
- Preserve source data on recoverable failures. Partial uploads and writes need explicit recovery/cleanup paths where supported by the chosen design.
- Include platform limitations and reproducibility information (runtime/toolchain versions) in relevant manifests and test records.

## 7. Review-friendly change discipline

Before submitting a change, check:

- [ ] The task fits the current IPD phase and related requirement IDs.
- [ ] Only relevant files changed; no unrelated cleanup or surprise formatting.
- [ ] New code follows current repository conventions and has clear boundaries.
- [ ] User input, file import, sync messages, and runtime outputs are validated at their trust boundaries.
- [ ] Graph invariants, source/runtime separation, offline constraints, and manual-run behavior remain intact when applicable.
- [ ] Tests, type checks, and lint/format checks **actually run** are listed with outcomes; skipped checks have reasons.
- [ ] No sensitive information was added to code, fixtures, logs, or documentation.
- [ ] Public contract/schema changes are reflected in the authoritative spec and migration/compatibility considerations.
- [ ] `docs/LOGS/PROGRESS.md` records files changed, verification, unresolved issues, and next action.

## 8. Refactoring and technical debt

- Refactor only to make the current task correct, safe, or materially simpler; otherwise propose a separate tracked item.
- For shared schema/API changes, identify consumers and compatibility risk before modifying them. Supply migrations or adapters where needed.
- Do not silently downgrade security, accessibility, error handling, or test coverage to satisfy a deadline.
- If a shortcut is necessary for a **technical spike**, label it spike-only, document its failure modes, and prohibit treating it as production-ready without its own acceptance gate.

## 9. Rule precedence and future companion files

- The user's current approved decisions and relevant project specifications define **what** must happen; this file governs code quality **while implementing it**.
- `workflow.md`: task sequencing, scope, status reporting. `security.md`: required security invariants. Future `testing.md`: test pyramid, fixtures, CI gates. Future `architecture.md`: deeper layering/contracts. Future `documentation.md`: document update rules. Future `definition-of-done.md`: release gate checklist.
- On conflicts, report exact document sections and record the discrepancy in `docs/LOGS/PROGRESS.md`; do not silently override or assume a draft is final.

**Non-goals:** This file does not select Rust vs Python local agent, Windows-first vs cross-platform, a plotting engine, Lean cell module semantics, auth provider, or cloud collaboration implementation. Those decisions remain subject to the IPD feasibility and review process.
