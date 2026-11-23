# HOST-04A — Verified manual execution intent and immutable snapshot binding

**Engineering review · 2026-11-24 · Windows x64.** Branch `feature/host-04a-manual-execution-binding` and fetched `origin/main` started at `6eb6641cb34d8226708bbd757277e5088eda3190` (NEXT-047, PR #55). This extends HOST-02D for DEC-004/005 and PRD GR-02/03. `VerifiedAdmission` accepts immutable in-memory observations and returns a scheduling decision. Only the dedicated Rust integration test includes the admission modules. The release host shares the existing Windows SHA-256 primitive. Its pairing, routes and execution authority are unchanged.

## Inputs and trust

| Input | Source and meaning |
|---|---|
| Proposed intent | Request ID, host instance, owner, notebook, cell, Python/Lean language, positive source revision, exact lowercase source SHA-256, 32-byte dependency fingerprint, complete sorted direct parent IDs/revisions, trigger, synthetic units. |
| Current notebook observation | One independently supplied, coherent host/owner/notebook snapshot. Each cell has an ID, language tag, source revision and borrowed exact bytes. Each edge has a unique ID, parent and child. Each data edge also identifies the required parent source revision. |
| Host facts | Host instance fixed when constructing the ledger, observed host and authenticated actor, the exact separately reviewed manual intent, and available language. This experiment supports execution only by the notebook owner. |
| Validated binding | SHA-256 of actual target bytes, the canonical dependency fingerprint, direct inputs and target metadata. Stored decisions borrow immutable reviewed metadata. Source bytes stay outside the ledger and diagnostics. |

The type boundary requires a byte-backed notebook on both prepare and reserve. HOST-02D's metadata comparison and capacity accounting are reused internally. A caller-supplied digest alone cannot pass either check. Agreement authenticates consistency **relative to the supplied host observation**. A caller controlling both an incomplete snapshot and its purported review can fabricate a consistent story. The host still needs a trusted snapshot provider, authenticated ownership, ordered revisions, and a genuine per-request Run/Check consent channel separate from HOST-01B/03B diagnostic pairing.

NEXT-047 schema v3 stores cell source and notebook revision. The separate readiness model starts cell source revisions at zero. This contract requires positive cell revisions and pinned incoming revisions. A future adapter must establish those from an authoritative history, including consistent treatment of initial revisions. Substituting the notebook revision for every cell or taking ownership from imported JSON would break the contract.

## Source bytes and canonical dependency fingerprint

1. Validate notebook-scoped node IDs, edge IDs and endpoints using the HOST-02D identifier alphabet (`[A-Za-z0-9_-]`, 1–64 ASCII bytes). Cell and edge IDs have separate namespaces. Reject duplicate cell IDs, edge IDs and data edges with the same parent/child pair. These structural checks span the supplied graph.
2. Follow every incoming **data** edge from the target. An active-path set detects cycles. A completed set deduplicates diamond ancestors. Each required parent must exist at the edge's exact positive revision. Only executable Python/Lean ancestors are supported in this prototype. Unrelated prose, missing reference targets and reference cycles do not participate in the closure.
3. Hash each reachable cell's actual valid UTF-8 bytes with SHA-256. Empty source is representable. BOM, CR/LF, trailing whitespace and Unicode composition are significant. No decoding/re-encoding, newline conversion or source logging occurs. The target digest is lowercase hexadecimal. Ancestor digests in the fingerprint use the raw 32 bytes.
4. Hash the following canonical byte stream. `id(s)` is a one-byte length followed by the ASCII bytes. Revisions use eight-byte unsigned big-endian encoding. All sorting is ascending ASCII ID order.
   - Start with ASCII `sigmath:execution-inputs:v1` and one NUL byte, then `id(host), id(owner), id(notebook), id(target)`.
   - Visit each reachable node in sorted order, including the target. For each ancestor emit ASCII `N`, its ID encoding, one language byte (1 Python, 2 Lean), its revision and its digest. The intent binds the target's own language, revision and digest separately.
   - At each node emit its incoming data edges in parent-ID order. Each record is ASCII `E`, the encoded edge, parent and child IDs, then the required parent revision. Edge deletion, addition, rewiring or identity replacement is observable. References emit zero bytes.
   - A separate Node crypto calculation for the four-node diamond produced `8242a6aa80923ddbc7e920dcc9dac97af8eb65bb786ec2c6bb51126a9d3bcfd9`. The Rust test pins that digest and the independent SHA-256 vector for target bytes `abc`.

Provisional observation limits are **64 cells**, **256 edges**, **16 incoming data edges per reachable cell**, **256 KiB per reachable source**, and **1 MiB of unique reachable source bytes**. Bounds precede graph indexing or per-source hashing as applicable. Total bytes use checked addition. Traversal depth is bounded by the node limit. A batch observation can revalidate up to 64 live decisions. The tighter prototype limits apply even where the web schema accepts larger documents.

## Reservation and races

| Operation | Observable result |
|---|---|
| Prepare a fresh ID | Check manual trigger, identity, current byte-backed binding, exact reviewed intent, runtime availability and logical budget. Success stores `Prepared`. Assessment failures store `Rejected(reason)`. Invalid request IDs, full history and calls to the wrong ledger do not allocate a slot. |
| Reserve a prepared ID | Take an exclusive mutable borrow and repeat assessment on the current snapshot. Success stores `Reserved` and returns unit. Changed binding or unsatisfied input revision stores `Stale(Stale)`. Other assessment errors such as missing inputs store `Rejected(reason)`. A foreign actor or misrouted host/notebook observation cannot spend the prepared entry. |
| Cancel | The same host and authenticated owner can retire prepared or reserved work. `Cancelled` releases logical capacity and retains the ID. |
| Observe a notebook change | Revalidate every prepared/reserved target in that host/owner/notebook scope. Store `Stale(reason)` for each failed verification and return the count retired. A count of zero can also mean no live entry matched. Unrelated scopes stay intact. A restored snapshot cannot reactivate an observed stale ID. |
| Replay or contention | A duplicate prepare returns `Duplicate`. Reserve after a terminal decision or second reserve returns `WrongState`. Unknown IDs return `Unknown`. Existing caps remain 64 retained decisions, two distinct reserved cells and 1,024 aggregate synthetic units. Checked arithmetic rejects overflow. |

A reserved entry provides no executable path, code payload, dispatch callback or launch token. The concurrency test serializes a real two-thread cancel/reserve race around one ledger. Cancellation can win first or retire an already reserved entry. The terminal result is cancelled in both orderings. The future host must serialize authoritative snapshot acquisition, change notifications and final reservation consistently. The model cannot detect an unobserved change followed by rollback to the identical bytes and revision. Ledger history is process-local, with no durable replay protection.

## Threat regressions

The following are the exact new test names beneath `binding_cases::`. Nested graph errors appear as `Denial::Snapshot(SnapshotError::<code>)`.

| Test | Evidence or failure codes |
|---|---|
| `diamond_golden_bytes_are_order_independent_and_references_do_not_schedule` | Independent golden digests, permuted input order, shared ancestor, missing/cyclic references, both languages. |
| `forged_source_fingerprint_or_incomplete_direct_inputs_are_terminal` | Well-formed forged source hash, forged dependency hash or omitted direct parent yields `Stale`, followed by `Duplicate` and `WrongState`. |
| `reservation_rehashes_root_transitive_bytes_versions_language_and_topology` | Eight independent changes yield `Stale` on final reservation, including ancestor bytes changed at the same revision and a parent advanced together with its edge pins. |
| `cycles_missing_inputs_and_unsatisfied_input_revisions_fail_closed` | `Cycle`, `MissingInput`, `Stale`, `InvalidRevision`, `MissingTarget`. |
| `duplicate_ids_malformed_metadata_and_unsupported_sources_have_exact_codes` | `DuplicateCell`, `DuplicateEdge`, `DuplicateInput`, `InvalidId`, `InvalidRevision`, `UnsupportedLanguage`, `InvalidText`. |
| `binding_preserves_utf8_normalization_bom_and_line_endings` | Six distinct byte representations retain distinct source hashes. |
| `host_attribution_owner_notebook_and_review_are_independent` | `WrongHost`, `WrongTarget`, `Unauthenticated`, `NoConsent`. Foreign reserve/cancel and misrouted observations preserve the prepared record. |
| `automatic_origins_including_retry_cannot_mint_manual_consent` | Open, import, sync, collaboration, edit, dependency change and automatic retry each yield `Automatic`, even with otherwise matching review. |
| `graph_source_and_fan_in_limits_bound_work` | `Limit` on each exceeded bound, including total source bytes. Inclusive byte and fan-in boundaries pass. |
| `observed_change_invalidates_only_affected_live_entries` | A transitive edit retires one reservation, an unrelated target stays eligible, invalid bytes retire affected work, and stale IDs remain spent. |
| `checked_aggregate_budget_rejects_u64_overflow` | `Budget` for a checked sum exceeding `u64::MAX`. The existing reservation survives. |
| `cancel_reserve_race_is_serial_and_cannot_reactivate` | `Cancelled` after either lock ordering, then `Duplicate` and `WrongState`. |

## Verification and preservation

Windows build 26200, Cargo and rustc 1.99.1. From repository root, with process-local `CARGO_INCREMENTAL=0` and `CARGO_BUILD_JOBS=2`:

```powershell
$a='apps/local-agent/Cargo.toml'
cargo fmt --manifest-path $a -- --check
cargo check --manifest-path $a --locked --offline --no-default-features --lib
cargo test --manifest-path $a --locked --offline --no-default-features --test execution_admission -- --test-threads=1
cargo test --manifest-path $a --locked --offline --features notebook-host --test execution_admission -- --test-threads=1
cargo test --manifest-path $a --locked --offline --features notebook-host --lib notebook_host::tests::cng_hash_known_bytes -- --exact
cargo test --manifest-path $a --locked --offline --features notebook-host --lib notebook_host::native_consent::tests:: -- --test-threads=1
cargo clippy --manifest-path $a --locked --offline --no-default-features --test execution_admission -- -D warnings
cargo clippy --manifest-path $a --locked --offline --features notebook-host --lib --bin notebook-local-agent --test execution_admission -- -D warnings
cargo build --manifest-path $a --locked --offline --release --features notebook-host --bin notebook-local-agent
cargo check --manifest-path apps/local-agent/host-manager/Cargo.toml --locked --offline --target-dir apps/local-agent/target
node apps/local-agent/scripts/check-trusted-inputs.mjs
git diff --check
```

All checks passed. The default-feature-free admission run passed **12/12**. The Windows `notebook-host` configuration makes CNG available to the dedicated test target and passed **24/24**, including those same 12. The host hash vector passed **1/1** and the two focused native consent state regressions passed **2/2**. There were zero failures and zero ignored tests. Source inspection located the admission entry point only in the integration test. No browser/GUI, host listener, worker, N01 or mathematical runtime was launched. Live OS/UI pairing and non-Windows hashing were outside this verification.

The trusted-input checker matched **14/14**. Read-only SHA-256/length comparisons matched the two LOG-076 build-record hashes, all 19 worker/probe and 21 observer source entries in both the checkout and retained export, and all three retained binaries. Filename-only enumeration found the expected owner-issued grant and receipt alone in their respective locations. No private authorization payload was opened or consumed. These checks establish the observed inventory at review time.

### Changed files

Relative to `apps/local-agent/`:

- `src/execution_admission.rs` — shared assessment, host attribution, dependency fingerprint, automatic retry and explicit stale state.
- `src/execution_binding.rs` — immutable observation, closure validation, canonical hashing and verified ledger interface.
- `src/sha256.rs` and `src/notebook_host/windows.rs` — share the existing Windows CNG digest function between the host and test-only validator.
- `tests/execution_admission.rs` and `tests/binding/cases.rs` — retained model regressions and new binding cases.
- `docs/HOST-04A-MANUAL-EXECUTION-BINDING.md` — engineering handoff and journal text.

### Next native milestone

Design and test a read-only host snapshot provider against fixed notebook fixtures. Establish who supplies actor and host identity, how positive cell and edge revisions are assigned, and how an edit racing final reservation is observed atomically. Missing output provenance, a real manual Run/Check transport, fresh host epochs, durable replay policy and runtime isolation remain separate decisions. This milestone authorizes none of those execution paths.

### Append-ready progress entry

**2026-11-24 · HOST-04A · Engineering review.** Added a test-only, non-executing Rust admission contract on NEXT-047 that rehashes exact source and a bounded transitive data-dependency closure at prepare and reserve. Manual review binds host, owner, notebook, cell, language, revisions and requested synthetic units. Changes invalidate affected reservations. Windows admission passed 24/24, including the 12 HOST-02D cases, with three additional focused host regressions passing. Formatting, locked/offline checks, Clippy, release host build and diff checks passed. All 14 trusted inputs and retained N01 inventories matched. No runtime launch or approval consumption. Next review is the trusted snapshot provider and revision lifecycle.
