# HOST-02C — Fixed Trusted Rust Worker Experiment

**Version:** 0.1.0

**Date:** 2026-11-17

**Status:** Preparation complete; implementation and native attempts NOT authorized by this document.

**Baseline:** `origin/main` `e712dfe`, merged HOST-02B PR #22 (`f7a796a`, preserving `09fee3c`).

**References:** [HOST-02A](HOST-02A-PYTHON-RUNTIME.md) §§5–8; [IPD](IPD.md) SPIKE-08B; [LOG-071](../LOGS/PROGRESS.md#log-2026-11-17-071--host-02b-private-synthetic-coordinator-and-framed-ipc); DEC-019.

## 1. Purpose and authorization boundary

Connect the existing private coordinator to one predetermined Rust worker through
dedicated Windows pipes and the existing Job Object supervisor. Establish transport
and lifecycle feasibility only. No arbitrary source, shell, Python/Lean/Mathlib,
user-selected executable, package install, HTTP/browser endpoint, notebook changes,
new supervisor or public resource configuration. Windows x64/MSVC only.

HOST-02C-01 changes documentation only. HOST-02C-02 needs owner approval for the
implementation below and separately recorded native attempt authorization (§8).
Existing consumed receipts grant nothing here. A build or a passing synthetic test
does not authorize a worker launch. Unrelated runtime/proof fixtures remain excluded.

## 2. Source-confirmed baseline and required extensions

Inspected `runtime_coordinator/{mod,codec,tests}.rs`, `subprocess/{mod,windows}.rs`,
`bin/spike-{worker,supervisor}.rs`, `tests/subprocess_lifecycle.rs` and `Cargo.toml`.

- Coordinator is private behind `runtime-coordinator-spike`, with no production
  caller. Single active owner; at most 64 consumed owner/request pairs without
  eviction. States: Ready, Starting, Idle, Running, Stopping, Completed, Stopped,
  Failed. Execution/kernel IDs use a random 64-bit instance prefix and monotonic
  counter; they are correlation identifiers, not credentials.
- Success needs matching ready digests, scalar `385`, complete/success, exit zero,
  and supplied cleanup/pipe flags. Cancellation can defeat provisional success,
  never conceal recorded failure or rewrite a committed terminal state. Cleanup
  uncertainty quarantines admission. These flags are currently **synthetic**.
- Codec: `python-exec/1`; four-byte unsigned big-endian length plus strict UTF-8 JSON.
  Exact envelope: `protocol, kind, request_id, execution_id, kernel_id, seq, payload`.
  IDs are lowercase 32-hex; digests lowercase 64-hex. Unknown, duplicate, missing,
  malformed, mismatched and out-of-order fields/events fail closed. One decoder
  belongs to each admission; partial EOF or poisoned control prevents success.
- `Supervisor` owns creation, cancellation, two-run admission, poisoned cleanup,
  Job accounting and bounded capture. The coordinator's one active run remains the
  tighter limit. `Run::finish_input` closes stdin; it does not send control bytes.
  `Run::process_id` means resumed process, not protocol readiness.
- Windows creation uses the creation mutex, `PROC_THREAD_ATTRIBUTE_JOB_LIST` and
  `CREATE_SUSPENDED`: assignment occurs **at creation**, followed by membership
  verification and `ResumeThread`. Preserve this stronger existing mechanism;
  do not replace it with a later assignment window or breakaway fallback.
- Current inheritance list has three stdio handles. Current cleanup only checks
  stdout/stderr. A fourth inherited control writer, bounded stdin writes, control
  draining/EOF and I/O-task shutdown must be added privately, not assumed present.
- Coordinator outcomes lack native timeout/output/I/O distinctions; supervisor
  exit codes are `u32`, coordinator codes `i32`. Proposed narrow adapter retains
  original unsigned exit, supervisor reason and metrics in a private native report;
  add private timeout/output/I/O failure outcomes and explicit raw-code conversion
  without losing Windows status bits. Never translate every stop into user cancel.
  Post-creation setup failure with missing cleanup evidence must stay quarantined.

No changes to HOST-02A's larger proposed production protocol, consent, leases,
isolation or storage design are implied by this experiment.

## 3. Fixed identity and executable provenance

Proposed worker: `host-02c-rust-ipc-v1`, binary `spike-ipc-worker.exe`, repository
source `apps/local-agent/src/bin/spike-ipc-worker.rs`. All scenario behavior is
compiled in; the closed scenario list is exactly the fixtures in §7 plus an
internal sleeping descendant mode. Normal behavior computes `sum(1..=10 squares)`
in Rust and sends integer string `385`. It never evaluates text or loads plugins.

Normal transcript (each direction starts at sequence zero):

1. Host init `{environment_digest,worker_digest}`.
2. Worker ready echoes both exact digests and all three IDs (sequence 0).
3. Host execute `{fixture:"sum_squares"}` (sequence 1).
4. Worker result `{type:"integer",value:"385"}` (sequence 1), then complete
   `{outcome:"success"}` (sequence 2), closes its writers and exits zero.

Cancel payload remains `{reason:"user"}` or `{reason:"shutdown"}` only, at most
once. Worker exception fixture emits the fixed strings `FixtureError`,
`intentional fixture failure`, empty traceback, complete/error and exit 7.
Other modes emit only predetermined failures/markers/bytes described in §7.
No new arbitrary-input message is introduced. Host supplies fresh IDs and fixed
digests; readiness echo is correlation evidence, not attestation.

Before any launch, prepare an owner-reviewable identity manifest containing:

- Exact source revision plus SHA-256 of the worker, shared codec, private adapter,
  supervisor, Cargo manifest/lockfile and build inputs; reject unexpected changes.
- `rustc -Vv`, Cargo version, `x86_64-pc-windows-msvc`, release profile, exact feature
  list, build command, OS version; worker and diagnostic helper PE sizes/SHA-256.
- Environment digest = SHA-256 of the exact versioned manifest bytes; worker
  digest = SHA-256 of the PE bytes. Keep the manifest free of its own digest and
  any circular embedded executable hash. No invented hashes before building.

Use a fixed project-local diagnostic build directory and absolute canonical sibling
executable paths; reject reparse traversal, missing/extra/unapproved executable,
wrong PE architecture, length/hash mismatch or manifest drift before creation.
No PATH lookup, arbitrary path argument or download. Recheck bytes immediately
before creation. The working directory is that approved directory; environment is
only explicit `SystemRoot`, with no inherited PATH, credentials or `LEAN_PATH`.
Arguments are the fixed mode and the host-created numeric control handle value;
the latter is bootstrap plumbing, not a secret or user-selected handle. Reject
unknown/extra arguments. Descendants may execute only the same verified image's
internal sleeping mode, with no extra arguments/paths/commands from IPC.

Checks establish local byte consistency, not signed supply-chain provenance,
reproducible compiler output or resistance to same-user replacement races.

## 4. Pipe ownership and bounded transport

Reuse anonymous OS pipes and the existing explicit inheritance/creation guard.
No named endpoint, socket or discovery service. Allocate these owned endpoints:

| Pipe | Parent owns | Root worker inherits |
|---|---|---|
| Host control to worker | stdin write | stdin read |
| Worker control to host | control read | dedicated control write |
| User stdout | stdout read | stdout write |
| User stderr | stderr read | stderr write |

The root's handle list is **exactly those four child endpoints**. Parent endpoints,
Job, process/thread handles, unrelated events/canaries and observer handles must
not be inherited. Close parent copies of child endpoints immediately after creation;
clear inheritance flags on retained endpoints. While suspended, use the existing
duplicate-and-compare-object method for four positive controls and negative Job,
canary and parent-end controls. Numeric handle equality alone is insufficient.
Retain explicit handle ownership and the creation mutex through the temporary
inheritance window, never across blocking writes or child waits.

Only tree fixtures create two sleeping descendants, remaining inside the same Job
without breakaway. Use an explicit descendant inheritance list: stdout/stderr
writers and, only for the pipe-retention fixture, control writer; no Job, parent
endpoint or host-control reader. Bound descendant setup/ready signals locally and
keep diagnostic PID markers distinct from protocol events. Child messages never
decide which executable or handle list to use.

Retain HOST-02B provisional bounds without promotion to production policy:

| Bound | Value |
|---|---|
| JSON body / depth | 4,096 bytes / 8 |
| Incoming control total, including headers / records | 16,384 bytes / 32 |
| Per-direction sequence | 0..31 |
| Exception name/message/traceback | 128 / 512 / 1,024 UTF-8 bytes |
| stdout and stderr retained separately | 65,536 bytes each |

Poll control/stdout/stderr fairly in the existing supervisor loop, at most 4 KiB
per stream per turn. Decode all consumed suffixes before the next read; never
parse stdout/stderr as control, including valid-looking framed JSON. Keep one
decoder per run, no unbounded frame/output queue or accumulating raw control log.
Store only bounded protocol bytes needed for evidence, within the control cap.
On protocol or output excess, terminate and boundedly drain/discard during cleanup;
never reset budgets or normalize away duplicate keys.

For host writes, propose one dedicated writer with a one-slot bounded queue and
at most one in-flight frame (each at most 4,100 bytes including header). It accepts
only coordinator-generated init/execute/cancel. No blocking write under coordinator
or supervisor locks. Child reads loop over partial reads/writes and validate the
same fixed schema. Backpressure never delays cancel/deadline arbitration. Cancel
frame delivery is best effort: initiate existing cancellation immediately, request
stdin closure and force termination after the existing grace; no worker acknowledgement
or writer completion may postpone that bound. Once all readers die, blocked writes
must settle; the writer exclusively owns its write handle, closes it after pending
I/O settles, and never races `CloseHandle` against its own `WriteFile`. Confirm
writer exit and close all local endpoints before reuse. An idle writer closes stdin
promptly on cancellation so a cooperative reader can observe EOF.
If I/O cannot settle by the existing cleanup deadline, report unconfirmed cleanup,
quarantine and stop the experiment. Never detach a blocked thread and claim success.
The exact thread/handle shutdown path needs implementation review and native tests;
this document is not proof of anonymous-pipe cancellation behavior.

## 5. Deadlines, resource profile and terminal evidence

Every worker row in §7 uses profile **P** unchanged from normal supervision:
128 MiB aggregate Job committed memory; 20,000,000 100-ns aggregate user CPU ticks
(two seconds); three active processes; five-second execution wall deadline;
65,536 retained bytes per output stream; kill-on-job-close. No Mathlib profile or
the old CPU-fixture 15-second exception. Serial experiment execution only.

Proposed narrower handshake subdeadline: valid ready within two seconds of resume,
inside the five-second wall budget. No reset on bytes/heartbeats. Preserve the
250 ms cancellation grace and two-second cleanup wait. Record separate times for
preflight, creation, handshake, execution, cancellation and cleanup: the existing
wall clock starts after spawn, so it is **not** an end-to-end hard five-second bound.
Use a 15-second outer diagnostic watchdog (including setup and cleanup), not an
extension of worker execution. Outer watchdog/scheduling observations are not Job
limits. If exceeded, stop, retain uncertain evidence and request review; no retry.

Read back exact Job flags, memory, user CPU and process limits before resuming,
verify membership and noninheritable Job handle. Record query results, not constants
printed as if measured. Fail closed on unsupported enclosing jobs or any mismatch.
No silent breakaway, changed limits or automatic platform fallback.

Before committing a result, require actual supervisor outcome, raw exit status,
Job active-process count zero, retained root/descendant process objects signaled,
all three worker output pipes at EOF and bounded drains complete, host input/writer
closed and I/O task settled. Root exit or requested termination alone is insufficient.
Reconcile control and stop reason under serialized coordinator ownership; cleanup
failure overrides all successes and closes both coordinator and supervisor admission.
Late cancellation cannot rewrite a committed outcome. Preserve protocol failure
when the adapter calls native cancel to terminate a malformed worker.

Normal exit zero without the complete transcript fails. Partial EOF is protocol
failure; complete EOF before required evidence fails; absent evidence on crash is
execution failure. No-ready expiry is startup timeout; no child created is setup
failure. Do not invent exit status for either. Preserve native metrics/reasons even
when the coordinator terminal category is less specific.

For host-death cases, reuse the existing disposable-supervisor/`ProcessWatch` test
pattern: observer retains process handles and read-only pipe observers, **never a
duplicate Job handle** that prevents kill-on-close. Terminate only the disposable
diagnostic host. Observe root/descendant signaling within the existing three-second
observer tolerance and output EOF; this is external evidence, not a terminal result
reported by the dead coordinator. No second runtime lifecycle implementation.

## 6. Evidence and non-launching checks

Common native evidence **E**: test/receipt ID, validated manifest and binary hashes,
fixed mode, environment allowlist, identities, PID plus retained process handles,
configured/effective Job limits, membership/inheritance checks, bounded raw protocol
and output prefixes/lengths, transition timeline, raw exit/OS error, supervisor stop
reason, Job peak committed memory and aggregate user CPU, monotonic elapsed times,
cleanup accounting, pipe EOF and I/O-task completion. Missing queries stay missing.
No tokens, notebook data, inherited environment dumps or executable secrets.

Cleanup **C** means every check in §5 succeeds; otherwise retain failure and quarantine.
**X** means external process-handle/EOF confirmation after diagnostic-host death.
**Z** means verified zero worker creations/resumes and all setup handles released.
Independent observer cleanup may secure the test environment but must not upgrade
the supervisor's deliberately uncertain result to C.

Without worker launches, HOST-02C-02 can implement and test: unchanged codec bounds,
identity/provenance rejection, receipt missing/mismatched/consumed/concurrent consume,
framing splits/EOF/duplicates/length/depth, ownership/admission, fake deadline/writer
failure, reason mapping, unsigned exit preservation and cleanup precedence. Pure
tests must prove zero launch calls on rejection. Build/type/Clippy checks and default
feature/bin exclusion need no native attempts. Do not run unfiltered all-feature or
subprocess integration suites, which would launch additional workers.

## 7. Finite proposed native matrix

IDs below mean `D-H02C-N01` through `D-H02C-N19`. **Each row has maximum one attempt,
no retry**, including failed startup after receipt consumption. All use P, the ready
subdeadline and outer watchdog in §5. N19 is setup-only: no worker creation. Run
sequentially; stop the batch at any unexpected failure or uncertain cleanup. Expected
negative outcomes count as passes only with the listed evidence and cleanup.

| ID | Exact fixed mode / purpose | Expected outcome and extra evidence (all include E) | Cleanup / fail-closed check |
|---|---|---|---|
| N01 | `success`: fixed calculation; fragmented ready, coalesced result/complete; small valid-looking control bytes on stdout/stderr | Success, 385, zero exit; only dedicated control changes state; four-handle and environment allowlist checks | C; reject any identity/handle mismatch before execute; late cancel leaves result unchanged |
| N02 | `exception`: fixed error transcript | WorkerFailure, exact FixtureError strings, exit 7; never Success | C before terminal acknowledgement |
| N03 | `no-ready`: read init then sleep | Two-second startup timeout; no execute sent | C; no restart or deadline reset |
| N04 | `wait`: ready then read execute and sleep | Native five-second TimedOut, measured wall/CPU | C; no increased wall ceiling |
| N05 | `malformed`: ready then a length-prefixed fixed invalid JSON body | ProtocolFailure and native stop, raw rejected frame | C; no resynchronization |
| N06 | `partial`: ready then declare a result body, write only its first byte and close | Truncated/protocol failure despite exit zero | C; no incomplete success |
| N07 | `wrong-id`: ready, then valid scalar with a fixed different execution ID | Identity rejection, no accepted result | C; no identity substitution |
| N08 | `cancel-reader`: ready, execute, wait for cancel or stdin EOF | Idempotent Cancelled; repeated cancel emits at most one cancel frame; committed result immutable | C; no grace extension awaiting acknowledgement |
| N09 | `tree-wait`: ready plus two sleeping descendants; then owner cancel | Cancelled; observer retains all three process handles before cancel | C for tree and all pipes; no reuse if one survives |
| N10 | `crash`: ready/execute then immediate exit 17, no completion | Crashed with exact raw exit, no invented exception | C; no automatic replay |
| N11 | `root-exit`: two descendants retain output/control writers; root emits success then exits zero on test-controlled stdin EOF after observer retains handles | Success only after supervisor kills descendants and confirms all evidence; distinguish root exit from final completion; EOF is the existing private finish-input action, not a new protocol event or cancel | C, retained descendant objects and control EOF mandatory |
| N12 | `stream-flood`: after ready/execute, simultaneous fixed 65,537-byte stdout and stderr writes | OutputLimit; each retained prefix <=65,536; neither stream starves cancel/control | C; bounded drain/discard, no enlarged capture |
| N13 | `control-flood`: ready then repeated fixed frames from a finite 20 KiB buffer while writing small stdout/stderr markers | Host briefly withholds control reads (<=100 ms within P); both other streams drain, then invalid ordering/limit fails; record actual bytes, no claim every cap was reached | C; bounded decoding and no queued full flood; no larger IPC budget |
| N14 | `tree-wait` in disposable host, killed after three-process readiness | KILL_ON_JOB_CLOSE terminates tree, no Job handle inherited/held by observer; dead host has no committed outcome | X within three-second tolerance; stop on uncertainty |
| N15 | `success` created suspended in disposable host; kill before resume | Worker never resumes or emits protocol; creation-time membership already checked | X for suspended root; zero worker instructions evidenced by checkpoint/no output, not an attestation claim |
| N16 | `success` under compatible enclosing Job in disposable host | Same acceptance as N01; nested membership and limits recorded | C; no breakaway |
| N17 | `success` under deliberately incompatible enclosing Job | Spawn/setup rejected, zero resumes/worker protocol; exact OS error and creation state | Z if no child created; otherwise require real cleanup or quarantine; no containment bypass |
| N18 | `wait` with fixed diagnostic cleanup-query failure injection, then cancel | CleanupFailed, supervisor poisoned and coordinator quarantined; attempted new admission rejected without creation | External observer confirms actual teardown, but result remains unconfirmed; stop batch here |
| N19 | `success` selected but fixed host `reject-readback` comparison-failure injection after actual Job query, before creation | Setup failure, zero resumes/worker output; distinguish recorded actual limits from injected comparison failure | Z; unchanged configured limits, no attempt to launch with degraded limits |

N18 runs **last** because its expected quarantine ends the batch. N19 can run first
to verify the setup rejection gate. Maximum: 19 consumed row attempts, 18 root
worker creation attempts, six predetermined descendants (N09/N11/N14), and four
disposable diagnostic-host launches (N14–N17), plus the test runner. N17 may create
no worker. No success-recovery worker, extra smoke launch or automatically repeated
matrix row is included. Controlled CPU/memory violation fixtures are not part of
this smallest slice: actual limit readback is required, old SPIKE-08B violation
coverage remains historical, and new enforcement retests need an enumerated budget.

## 8. HOST-02C-02 approval gates and implementation scope

Owner review must explicitly approve:

1. The closed Rust fixtures, four-handle transport and private supervisor extensions;
   one active run; current IPC/Job limits plus proposed narrower handshake/writer
   bounds and diagnostic watchdog; trusted-machine residual risks below.
2. Implementation/build/non-launching verification first. Proposed feature
   `runtime-ipc-spike = ["runtime-coordinator-spike", "subprocess-spike"]` and two
   diagnostic binaries require that feature; normal production packaging excludes
   them. No new library dependency is expected; reuse existing serde/windows-sys.
3. After reviewing prepared source/build identities and non-launching evidence,
   authorize explicit selected matrix IDs and their one-attempt counts, bound to
   that manifest. Unbuilt binary hashes are currently unknown and are a **launch
   gate**, not a value to fabricate. A blanket implementation approval alone must
   not execute this matrix. The owner may choose N01 first; remaining rows then
   require their own approval unless the exact batch was expressly authorized.

Use a small private per-row approval record with fixed test ID, manifest/binary
hashes, profile and count. Validate all preflight data then atomically create a
durable consumed marker before the earliest corresponding native attempt (including
helper launch); concurrent or existing markers reject. Crash/ambiguous state stays
consumed, including pre-resume failure. No restoration/retry by deleting markers.
This is an audit guard, not cryptographic owner authentication. Reuse the established
one-use pattern without editing old Mathlib receipts or making a general grant API.

Proposed code scope, only after approval: Cargo feature/bin declarations;
`runtime_coordinator/native.rs` and module-local native tests; narrow coordinator
reason/evidence mapping; `subprocess/mod.rs` and `subprocess/windows.rs` private
control-handle/write/drain plumbing; fixed `bin/spike-ipc-worker.rs` and
`bin/spike-ipc-probe.rs` diagnostic host helper; dedicated identity manifest/receipt
tests; README and progress evidence. Share the codec source, do not fork its schema.
Do not change existing worker scenarios or public launch inputs. Native tests must
be explicitly selected/guarded and excluded from ordinary synthetic test runs.

Before launch, run fmt, relevant feature compilation/Clippy, existing synthetic and
new non-launching tests, host security regressions and default artifact exclusion.
Compile native tests without running them first. Record exact proposed per-row
commands once implemented; no nonexistent CLI is presented as runnable here.
Do not use `cargo test --all-features` or the existing broad worker smoke command.
No browser regression is needed unless a later diff actually touches that boundary.

## 9. Acceptance, limitations and current verification

Preparation acceptance: merged baseline confirmed; implementation gaps explicit;
fixed identities/build verification defined; bounded handle/stream/lifecycle plan;
finite attempt matrix and owner gates; only this file and PROGRESS changed.
No native acceptance is claimed until the corresponding approved row passes.

Trusted repository code and local developer machine are assumed. Job Objects do
not restrict files, network, registry or syscalls. A compromised same-user process
may tamper with binaries, receipts or memory; pipe access within the worker is not
proof authenticity. No arbitrary/untrusted notebook isolation, production Python
integration, packaging certification or non-Windows support is established.

Current verification: source/contract inspection; Git baseline/ancestry checks;
documentation links, matrix counts, preserved history and diff checks only (LOG-072).
No worker, mathematical runtime, provisioning, package installation, Rust build or
test execution occurred in HOST-02C-01. Resource demand and native transport behavior
remain unmeasured. Stop for owner review; this plan does not complete Phase 0.
