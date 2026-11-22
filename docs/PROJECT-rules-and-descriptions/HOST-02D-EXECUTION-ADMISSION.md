# HOST-02D — Manual cell execution admission

Engineering review, 2026-11-22. Baseline `9321b66a329f05d088500fa75c5c22dd266056ec` on `feature/host-02d-execution-admission`. This milestone tests when a scheduler could reserve capacity for a manual cell request. A reservation grants no permission to start a process.

## Contract and trust boundary

The private model lives in `apps/local-agent/src/execution_admission.rs`. Only the dedicated integration test includes it by path. The production crate root, Cargo manifest and N01 build inputs retain their reviewed bytes. The model uses the standard library and immutable borrowed metadata. It has no source-code payload, executable, path, environment or command field.

An intent binds a request ID to an owner, notebook, cell, positive source revision, lowercase SHA-256 digest, typed language (Python or Lean), complete input revision list, trigger and requested budget. Identifiers contain 1–64 ASCII letters, digits, hyphens or underscores. Input IDs are notebook-local, sorted, unique, distinct from the target and paired with positive revisions. At most 16 inputs fit. Validating the digest representation cannot establish which bytes were hashed.

The host context separately supplies an authenticated owner, the exact manually reviewed intent, the authoritative current cell snapshot and runtime availability. A future trusted host must establish all four independently of caller assertions. A paired browser's diagnostic session alone supplies neither cell consent nor execution authority. Import, open, sync, collaboration, editing and dependency-change triggers each produce an explicit rejection.

| Operation | Preconditions and result |
|---|---|
| Prepare | A fresh valid ID and room in the history allow assessment. Matching identity, current source and all inputs, manual consent, available runtime and capacity yield `Prepared`. Assessment failures record a terminal reason. |
| Reserve | Only the owner can advance a prepared intent. Recheck the complete assessment against current observations. Success yields `Reserved`. A changed revision, digest, language or input list yields `Rejected(Stale)`. |
| Cancel | The owner may cancel prepared or reserved work. `Cancelled` releases any logical reservation and retains the request ID. |
| Observe changed cell | A valid updated snapshot invalidates matching prepared and reserved intents whose metadata differs. Unrelated cells retain their states. Restoring the old snapshot cannot reactivate a request. |

Unknown IDs and invalid transitions return errors. A foreign reserve or cancel leaves the original entry intact. Duplicate IDs cannot replace a prior decision. A valid rejected ID remains spent within this model instance. Invalid request IDs and requests beyond the history cap allocate no entry. The provisional cap is 64 decisions per instance with no eviction or persistence. Reservations allow at most two distinct cells and 1,024 aggregate synthetic units. Addition is checked for overflow. Prepared entries hold no units. These numbers exercise scheduling boundaries and have no effect on existing runtime limits.

## N01 preservation audit

LOG-072 through LOG-077 distinguish experiment design, fixed-worker implementation, synthetic verification, retained builds and readiness review. LOG-078 stopped before launch. LOG-079 records owner-attested prior non-execution, bounded history checks, NTFS ownership and ACL verification, grant and receipt issuance and byte readback. Historical absence outside those checks remains uncertain.

The retained export is `apps/local-agent/target/n01-ac/apps/local-agent/`. Under its `target/host02c/`, the two build records and three Windows x64 binaries matched LOG-076. The build records identify base `89d8d26f8610fbd33c5eb8ffddf3d7341420924a` plus its recorded source overlay.

| Retained file | Bytes | Observed SHA-256 |
|---|---:|---|
| proposed-manifest.json | 4,303 | `f1c0f405bd882cfa97372dfdc2e75b5d110c523e64f1a0a770a1b0896b8560a7` |
| observer-build.json | 4,406 | `60e1577087499396acdca3854f5aa3c0b9248ba53a2169040f826febf483e004` |
| spike-ipc-worker.exe | 468,992 | `186a6ec5ae8f6c3382a618d2dd2bb885978b26702d63a6ffa73009b55bebbcb8` |
| spike-ipc-probe.exe | 671,744 | `6405b9f1ce6ea033baddbe8a3024e1e637106ac097bb7247a8be99d20e6f1aa1` |
| spike-n01-observer.exe | 661,504 | `6fb1e4f3a740824b59cb3d570ae0ae345e389dea6a7f418154a4a612c022d0cf` |

All listed input lengths and SHA-256 values matched in both the worktree and retained export. The exact 19 project inputs for worker/probe, relative to the crate, are:

```text
Cargo.toml
Cargo.lock
src/lib.rs
tests/fixtures/diagnostic.{html,js,css}
src/subprocess/{mod,windows,ipc}.rs
src/runtime_coordinator/{mod,codec,native,identity,n01_claim,fixture,worker}.rs
src/bin/{spike-ipc-worker,spike-ipc-probe}.rs
scripts/record-ipc-build.mjs
```

The observer adds `src/subprocess/n01_observer.rs` and `src/bin/spike-n01-observer.rs` (21 inputs total). Changing a listed file's bytes would invalidate that checkout's match. Rebuilding creates a new candidate requiring identity review. Neither was necessary here.

Read-only enumeration in the actual owner's context found only the owner grant in the fixed ledger and the worker receipt in the retained approval directory. No launch claim, probe binding, consumed marker, captures or outcome appeared there. This pass checked presence and candidate bytes. The private authorization payloads, directory digest and ACL verification are evidenced by LOG-079.

Source review identified these conditions for a future attempt:

1. The observer validates its fixed identity, ledger and grant, then durably claims the one attempt before starting the probe. Windows attaches the suspended probe to the outer kill-on-close Job at process creation. Only its null stdin and two output write handles are inherited. The observer checks membership and binds the PID and process creation time before resume.
2. The probe checks the independent worker receipt and its own claim binding before consuming the receipt. The inner supervisor restricts inheritance to four endpoints (three standard handles and the dedicated control handle). Neither Job handle is delegated to the child. Neither layer requests breakaway.
3. The monotonic watchdog starts before validation. Its stop latch does not require the creation thread, ledger I/O or a pipe reader to make progress. A separate thread attempts Job termination. The watchdog can terminate the observer after the 15-second deadline and shared three-second grace. Windows scheduling and blocked kernel calls can delay observed cleanup.
4. Eligibility requires the strict framed handshake, result 385, completion and matching digests, both decoy streams, inner exit and cleanup evidence, signalled probe exit zero, both outer EOFs and exactly two total outer Job assignments with zero active. The operator must separately observe observer exit zero. The observer relies on the probe's aggregate inner evidence. This pass measured none of these native outcomes.

**Conditional GO for a separately owner-triggered N01 only.** Reconfirm the original one-attempt scope, the same trusted Windows machine and owner, candidate/ledger bindings and absence of contradictory attempt evidence immediately before use. A partial marker, ambiguous launch history, rollback, changed identity or missing cleanup evidence requires quarantine and owner reconciliation. Zero retries. This task made zero observer, probe, worker or mathematical-runtime launches and issued or consumed zero authorization records.

## Verification and next boundary

Sequential checks on Windows used process-local `CARGO_BUILD_JOBS=2` for compilation. The following commands ran from the repository root:

```powershell
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo check --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --lib
cargo test --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --test execution_admission -- --test-threads=1
cargo clippy --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --test execution_admission -- -D warnings
node apps/local-agent/scripts/check-trusted-inputs.mjs
git diff --check
```

The dedicated runner passed 12 tests with zero failures or ignored cases. Coverage includes identity syntax, exact manual review, both language tags, stale inputs and source, automatic triggers, duplicates, cancellation, ownership, terminal states, logical contention, inclusive bounds and arithmetic overflow. Formatting, compilation and focused Clippy passed. The trusted-input checker verified 14 files. Cargo fell back to copying some incremental cache files. Compiler peak RAM was unmeasured.

Only synthetic host observations and in-memory reservations were tested. Native Job nesting, pipe and writer settlement, actual memory and CPU, host death and kill-on-close remain pending for N01. The model uses portable Rust but only Windows was checked. Replay across restarts, authenticating a human action, scheduling across processes, resolving a complete dependency DAG, obtaining immutable source bytes and containing hostile code require separate design and evidence.

The next admission milestone should bind a trusted manual review to immutable notebook bytes and a complete versioned dependency snapshot. Exercise stale, missing and replayed snapshots without dispatching work. Any later Python or Lean execution requires a separately reviewed authority boundary, runtime-specific controls and explicit authorization.
