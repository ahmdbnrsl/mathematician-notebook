# HOST-02A — Native Python Runtime Architecture and Threat Model

**Version:** 0.1.0

**Date:** 2026-11-16

**Status:** Proposal for owner architecture review; no implementation or execution authorization

**Baseline:** `origin/main` `0d5ed61` (HOST-01B-REV-01 PR #20)

**Scope:** DEC-019 native-first, Windows x64 first; future Python cells. No Docker/VM prerequisite.

Related: [PRD](PRD.md), [TRD](TRD.md) §6.0/6.2, [IPD](IPD.md), [HOST-01B decision](HOST-01B-DECISION.md) §9, [progress evidence](../LOGS/PROGRESS.md).

## 1. Current state and approval boundary

| Area | Confirmed repository evidence | Not established |
|---|---|---|
| Host | `apps/local-agent/src/main.rs` opt-in `--notebook-host`; `notebook_host/` serves verified assets at exclusive `127.0.0.1:5173`. Strict Host/Origin/capability checks, explicit console pairing, ten-minute memory-only session; `/probe` diagnostics | No Python route, execution permission or notebook runtime registry |
| Browser | `application/agentClient.ts` handles pairing/status/revoke; LOG-069 guard preserves duplicate-disconnect outcomes. UI-008C components survive notebook switching | Pairing does not authorize execution; November 15 discrepancy remains unattributed |
| Notebook | `apps/web/src/storage.ts`: IndexedDB schema 1; cell `{id,type:'markdown',source,order}`; notebook has ID/title/timestamps/revision | No Python cell schema, run persistence, kernel association or implemented execution DAG in this shell |
| Python | TRD §6.2 / SPIKE-02A: fixed managed CPython 3.13.18 Windows x64, python-build-standalone 20261026, explicit uv 0.13.6 provisioning. `python_spike.rs` validates fixed installation and ready/result JSONL; scalar 385 | Trusted fixture experiment only, not a kernel, general installer or sandbox |
| Supervisor | Feature-gated `subprocess/mod.rs` and `windows.rs`: private LaunchSpec, synchronized creation, explicit inherited handles/job assignment, limits/readback, bounded capture, cancellation and cleanup evidence | No general streaming command protocol, execution HTTP API or Linux/macOS implementation |

Normal Python diagnostic limits are 128 MiB aggregate job committed memory, two aggregate user CPU seconds, five wall seconds, three processes, 64 KiB per stdout/stderr stream and two-run admission. `Run::finish_input()` closes diagnostic stdin; it is not a general message sender. `Outcome` records exit/reason, effective limits, peak committed memory/user CPU, cleanup and pipe closure. Earlier proof-specific budgets/consumed receipts confer no Python permission.

These facts come from source inspection and historical logs, not new runtime execution. HOST-01B-DECISION's opening pre-implementation description is historical; its approved §9, current code and LOG-063/068/069 describe the implemented boundary. PRD's four-cell goal and TRD's managed Python direction remain broader requirements. This proposal does not amend approved security policy, schema or limits.

## 2. Model alternatives and recommendation

| Model | State and reproducibility | Resource use and latency | Failure, concurrency and recovery |
|---|---|---|---|
| Persistent kernel per notebook | Convenient variables across cells, but hidden order and side effects complicate replay | Memory grows per notebook; warm execution faster, startup still required | Serialize runs per kernel; cancellation may corrupt namespace; crash loses it; many notebooks multiply processes |
| Kernel per connected session | Namespace can leak between notebooks; reconnect changes state ownership | Fewer kernels; warm calls | Session rotation couples unrelated notebooks; cross-tab/notebook leakage and recovery complexity. Reject initially |
| Fresh subprocess per execution **recommended** | No implicit variables across cells; exact source/inputs/environment improve reproducibility, but randomness/time/external I/O still matter | Startup per run, measured rather than promised; at most two jobs initially | Bounded failure lifetime; cancellation discards process state; easier accounting and recovery; explicit inputs required |

Initial runs are self-contained. Future dependency edges provide explicitly versioned typed inputs, not live Python objects or automatic replay of earlier cells. No implicit namespace, auto-rerun or upstream execution. Persistent notebook semantics require a separate owner decision.

Notebook switch: a run remains attached to its original notebook/cell/revision, not the selected view. Edit: retain immutable submitted bytes, mark older/in-flight results stale, do not rerun. Restart: cancel/confirm cleanup, then permit a new manual run; no namespace to restore. Import/open/sync: never execute. Browser close: best-effort notification plus host-enforced lease (§7), not reliance on pagehide delivery. Host restart: invalidate sessions, grants and run authority; never replay work.

## 3. Components, discovery and lifecycle

Proposed **Rust execution coordinator** owns run records, admission, ownership, leases and terminal commitment behind the existing authorization boundary. A **trusted Python adapter** resolves a pinned toolchain/worker and translates typed messages using a private LaunchSpec. Reuse the **existing supervisor** for Job ownership, creation, cancellation and cleanup; no second process manager. Browser receives Rust result envelopes, never connects to Python. No user-selected executable, shell, command arguments, environment or working-directory paths.

Installation is a separate explicit setup action, never a Run side effect. Preserve the existing pin for fixed diagnostic follow-up; revalidate artifact identity/checksum, architecture, required runtime files and startup identity before any newly approved run. Production distribution needs a separately reviewed artifact provenance/license/update/rollback policy; historical uv provisioning is not a shipping installer. Install project/app-locally, atomically, with offline reuse; no global PATH/registry change, arbitrary system Python fallback, automatic version substitution, pip or notebook-directed package installation. Pin interpreter, worker and any future approved packages in an immutable environment digest. No packages in HOST-02B.

Retain explicit paths, minimal environment and `-I -S -B -u` as the initial launch proposal. CPython's isolated import settings do not restrict filesystem, network or syscalls ([official flags](https://docs.python.org/3.13/using/cmdline.html)). Installation containment checks do not resist same-user replacement races.

Keep availability separate from per-run process state. Idle means handshake-ready, not a persistent warm kernel:

```mermaid
stateDiagram-v2
    [*] --> NotInstalled
    NotInstalled --> Ready: explicit verified setup
    Ready --> Starting: authorized admission
    Starting --> Idle: identity and protocol ready
    Starting --> Failed: setup or handshake error
    Idle --> Running: one execute request
    Idle --> Stopping: no request or lease loss
    Running --> Stopping: complete / cancel / limits / auth loss
    Running --> Crashed: unexpected exit
    Starting --> Unresponsive: handshake deadline
    Running --> Unresponsive: wall deadline or broken transport
    Unresponsive --> Stopping: force cleanup
    Crashed --> Stopping: descendant and pipe cleanup
    Failed --> Stopping: cleanup created resources
    Stopping --> Stopped: tree gone and pipes closed
    Stopping --> Failed: cleanup unconfirmed; quarantine
    Stopped --> Ready: validate availability for next manual run
```

Separate terminal outcomes: Succeeded, PythonException, Cancelled, TimedOut, ResourceLimited, ProtocolFailed, SpawnFailed, Crashed, CleanupFailed. Commit exactly once after cleanup. A late cancel cannot rewrite a committed result; a cancel winning before commitment discards late completion. Root exit is insufficient: descendants and pipe handles must be gone. CleanupFailed closes admission pending explicit reconciliation; never equate requested termination with confirmed cleanup. No automatic crash restart/replay. Worker heartbeat is not proof user code is responsive and never extends a deadline.

### Start and initialize
```mermaid
sequenceDiagram
    participant C as Coordinator
    participant A as Python adapter
    participant S as Existing supervisor
    participant P as Fixed worker
    C->>C: Check consent, owner, admission and immutable inputs
    C->>A: Validate pinned environment
    A->>S: Private launch with explicit paths/handles
    S->>S: Assign job and read back limits before resume
    S->>P: Resume
    P-->>A: Bounded ready with expected identities
    A-->>C: Idle or failure requiring cleanup
```

### Execute
```mermaid
sequenceDiagram
    participant B as Browser
    participant C as Coordinator
    participant P as Worker
    participant S as Supervisor
    B->>C: Explicit scoped run request
    C->>C: Deduplicate and snapshot source/inputs
    C->>P: One bounded execute frame
    P-->>C: Result or exception, then complete
    P-->>S: Exit; streams close
    S-->>C: Exit/resource/tree/pipe evidence
    C->>C: Commit terminal result once
    C-->>B: Owned result, stale if source changed
```

### Cancel
```mermaid
sequenceDiagram
    participant B as Owner browser
    participant C as Coordinator
    participant S as Supervisor
    participant P as Worker
    B->>C: Cancel run ID
    C->>C: Check owner and terminal race
    C->>P: Advisory cooperative cancel
    C->>S: Bounded cancellation regardless of worker reply
    S->>P: Force whole-job termination if needed
    S-->>C: Cleanup confirmed or CleanupFailed
    C-->>B: Cancellation or prior committed result
```

### Crash
```mermaid
sequenceDiagram
    participant P as Worker
    participant S as Supervisor
    participant C as Coordinator
    P-->>S: Unexpected exit or pipe EOF
    S->>S: Terminate survivors, bounded pipe drain
    S-->>C: Crash and cleanup evidence
    C->>C: Commit Crashed or CleanupFailed; no restart
```

### Shutdown
```mermaid
sequenceDiagram
    participant H as Host
    participant C as Coordinator
    participant S as Supervisor
    H->>C: Stop admission; invalidate grants
    C->>S: Cancel all active jobs
    S->>S: Grace then force and confirm cleanup
    S-->>H: Cleanup report
    H->>H: Close service or report failure
    Note over H,S: Unexpected host death relies on owned job lifetime; test independently
```

Current host shutdown drains HTTP only. Integrating runtime cleanup/deadlines requires separate review. Creation synchronization, non-inherited Job handles and kill-on-close are retained on Windows; incompatible enclosing jobs fail closed rather than enabling breakaway.

## 4. Threat model and trust boundaries

Assets: owner files/credentials, browser capabilities, notebook source/output, host availability and other notebooks. Attackers: hostile websites, imported notebooks/packages, compromised interpreter/worker, malicious same-user processes. Current trusted-machine assumptions exclude protection against malicious same-user processes/listener replacement; they do not make notebook code trustworthy.

| Threat | Controls proposed; gap remaining |
|---|---|
| Filesystem/OS commands | No shell avoids argument interpretation only. Python can invoke os/subprocess/ctypes/native code. CWD/venv are not access boundaries. Require OS filesystem/process restrictions before untrusted execution |
| Network/exfiltration/native localhost requests | Never pass host credentials to worker. OS network denial, including loopback, required for untrusted code. Native code can forge Origin headers; browser checks alone do not constrain it |
| Infinite loops/resource exhaustion | Supervisor time/memory/process/output bounds and bounded queues; these do not protect confidentiality or files |
| Descendants/brokered escape | Creation-time containment/no breakaway; root-exit and host-death tests. Brokered launches or leaked handles require OS access policy beyond job counting |
| Malicious packages | Explicit reviewed lock/artifact provenance; no automatic installs. Import allowlists/AST filtering do not sandbox native extensions |
| Cross-notebook leakage | Fresh process, unique run directories/handles, no shared mutable namespace or writable package cache. Same-account ambient filesystem defeats confidentiality without OS isolation |
| Browser escalation/replay | Diagnostics pairing grants no execution. Separate scoped one-use native consent; IDs are references, not authority |
| Forged output/control | Dedicated bounded channel and strict schemas; Rust alone commits authorization/cleanup. Worker code can forge its own protocol events; these are not proof certificates |
| Expiry/revoke/navigation | Host invalidates grants and cancels jobs independently of response delivery; revoke acknowledgment is not cleanup confirmation |
| Output injection/private data | Escaped text/scalars only initially. No HTML/JS/ANSI/URL execution, pickle or arbitrary object deserialization. Outputs/tracebacks may contain secrets; no default diagnostic logging/cloud upload |

Distinguish **authentication** (which session), **authorization** (which action), **process isolation** (separate address space, possibly same OS rights), **resource limiting** (consumption), **OS sandboxing** (access restrictions), and **user consent** (trust decision). None substitutes for the others. Subprocesses, virtual environments, timeouts and memory ceilings do not establish a secure sandbox.

**Blocking gates:** Before any user-supplied code, owner must approve explicit trusted-code-only semantics or a validated platform sandbox and scoped execution consent. Arbitrary/untrusted imported/shared code additionally requires reviewed deny-by-default file/network/process policy, forbidden-access/descendant/handle/credential tests, package provenance, parser fuzzing, crash/cleanup/resource measurements and threat-informed release review. Missing required platform controls must fail closed, never silently downgrade. Trusted-code-only experiments must be labeled unsuitable for shared/untrusted notebooks. HOST-02B accepts no user source.

## 5. Rust/Python protocol proposal

SPIKE-02A's stdout JSONL remains unchanged for its fixed trusted fixture. It is unsuitable as a general control channel because printed JSON can impersonate events. Prefer **four-byte unsigned big-endian length plus UTF-8 JSON** on a dedicated inherited control pipe pair: stdin host-to-worker control; separate child-to-host protocol handle; stdout/stderr captured independently. Exact handle plumbing/noninheritance requires a private Windows experiment, not a second supervisor or Python TCP server.

JSONL is simpler but needs newline escaping and bounded line assembly; framing lets the host reject size before allocating and distinguish partial records. Neither authenticates worker claims. No pickle, eval-based decoding or Jupyter transport. Use protocol name `python-exec/1`, distinct from existing fixture and HOST-01B versions.

Envelope has exactly `protocol`, `kind`, `request_id`, `execution_id`, `kernel_id`, `seq`, `payload`. IDs: host-issued lowercase 32-hex values, tied to host instance/owner. Each fresh process gets a new kernel ID, never reused. Per-direction sequence starts at zero, increments by one, max 1023. Bootstrap IDs use private initialization, never browser capabilities. Validate every echoed ID against the registry. Reject unknown/missing/duplicate keys, wrong types/version, invalid UTF-8, out-of-order/duplicate events, booleans as integers and nonfinite numbers. Proposed max 128 KiB/frame, JSON depth 8, 1,024 records/run, 256 KiB total control bytes; zero/oversized lengths fail before allocation. These are proposed new-channel bounds, not changes to existing capture limits.

| Direction / order | Exact proposed payload |
|---|---|
| Host init, first | `{environment_digest,worker_digest}`: 64-hex expected identities |
| Worker ready, exactly once | Same two digests, must match; before execute |
| Host execute, once | `{source,source_digest,input}`: <=64 KiB UTF-8 source, SHA-256 of exact bytes, input null initially. HOST-02B uses only a fixed fixture identity, never this general-source message |
| Worker result, 0 or 1 | `{type,value}`: integer as canonical signed-64 decimal string; finite float JSON number; text <=16 KiB UTF-8; or null. Validate value against type/range |
| Worker exception, 0 or 1, excludes result | `{name,message,traceback}`: strings <=128/4096/8192 UTF-8 bytes; no implicit logging, escape on display, sanitize host-only path metadata |
| Worker complete, exactly once | `{outcome}` success requires one result (null allowed); error requires one exception; no later worker control records |
| Host cancel, at most once | `{reason}` enum user/expired/revoked/lease_lost/shutdown. Advisory only; no worker ack needed to force termination |

Host attaches notebook/cell/revision/digests from immutable admission records, not worker claims. Control messages remain untrusted: code executing inside the process may access its handles. stdout/stderr never enter control parsing. Preserve raw bounded bytes; display decoded UTF-8 with replacement markers, no terminal escape interpretation. Retain at most 64 KiB each; on excess terminate as OutputLimit, retain prefix plus host-generated truncation marker. Continue bounded draining/discarding during cleanup to avoid deadlock; no unlimited queue for a slow browser. Do not promise ordering across stdout and stderr.

Complete is provisional until exit zero, valid protocol, confirmed process-tree cleanup and closed pipes. Error/nonzero exit overrides claimed success. Partial EOF, duplicate completion, trailing control bytes or malformed records fail. stdout may drain after complete until process exit. Missing exception on crash yields execution failure, not an invented traceback. Rust-generated browser envelope includes run/source/environment identity, terminal reason, bounded outputs/truncation and cleanup/resource/stale metadata. Plain escaped text/scalars only; richer MIME types require a separate safety review. Numeric results are not Lean proofs. Run persistence/backup migration are separate work.

## 6. Resource governance and portability

Keep existing execution ceilings for a fixed follow-up. General-cell limits need measured experiments and owner approval, not imported Mathlib budgets.

| Resource | Initial proposal | Evidence / limitation |
|---|---|---|
| Wall/startup | Five seconds total; ready within two seconds of that budget | Existing five-second Python fixture limit; two-second handshake is proposed/unverified. No timer reset at ready |
| CPU/memory | Two aggregate user CPU seconds; 128 MiB job committed memory, not RSS; read back before resume | Existing Windows diagnostic evidence only; does not establish general package compatibility or bound all host overhead |
| Processes/admission | Three processes/job, two active globally, one/notebook; busy rejects, no queue | Reuse admission; per-notebook/ownership logic new and unverified |
| Output/control | 64 KiB per stream plus §5 control bounds; proposed <=512 KiB retained terminal envelope | Flood/slow-reader/parallel-stream tests required; finite host queues |
| Cancel/restart | No automatic retries/restarts; propose 250 ms grace then force, <=2 s cleanup budget | Reconcile actual supervisor timing and scheduling tolerance before adoption; cleanup time does not authorize more execution |
| Temp/CWD | Unique host-owned run directory, explicit TMP/TEMP/CWD, minimal required SystemRoot; delete only owned paths after cleanup | Proposed 16 MiB temp target is monitoring, not a quota. Hard disk/access restrictions need OS/filesystem support; low disk/unconfirmed cleanup blocks launches |
| Idle/retention | No idle persistent kernel; execute within 1 s of ready inside total wall. Proposed 16 terminal records, 5 min TTL, 8 MiB total | Refuse admission rather than evict active dedup markers; none implemented |

| Platform | Mechanisms to investigate | Guarantee limits |
|---|---|---|
| Windows | Existing Job creation/limits/readback/kill-on-close and explicit inherited handles. Separate AppContainer/restricted identity and ACL/capability policy for sandboxing | Jobs manage resources, not filesystem/network access; brokered process creation can escape ordinary ancestry. AppContainer CPython/DLL/temp compatibility requires experiments; no current sandbox |
| Linux | cgroup v2 memory/pids/CPU governance/group cleanup where delegated; namespaces, seccomp, LSM/Landlock as separate access controls | CPU quota is a rate, not aggregate CPU-time budget; delegation/kernel support varies. Process groups alone cannot stop escape. No backend implemented |
| macOS | App Sandbox with reviewed entitlements/helper packaging; process accounting/limits and process-group lifecycle as candidates | No verified equivalent here to aggregate Job memory/kill-on-close. Signals alone do not establish descendant containment. Native signed-helper/resource/host-death validation required |

Official grounding, consulted 2026-11-16: [Microsoft Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects), [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation), [cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html), [seccomp](https://docs.kernel.org/userspace-api/seccomp_filter.html), [Landlock](https://docs.kernel.org/userspace-api/landlock.html), [Apple App Sandbox](https://developer.apple.com/documentation/security/app-sandbox). These describe mechanisms, not verified project guarantees. Our inference: portable interfaces should report capabilities/unsupported states and typed outcomes; platform backends remain isolated and fail closed on missing required controls. No Linux/macOS implementation or required Docker, Podman, WSL or VM.

## 7. Future browser execution authorization (not implemented)

Preserve same-origin loopback, exact Host/Origin, fail-closed binding, memory-only capability, no CORS, URL credentials or persistent browser secrets. Do not add execution to existing diagnostic capabilities implicitly. Propose separate native-confirmed one-use execution grants bound to session generation, notebook/cell, source digest, environment digest, resource profile and short expiry (proposed 60 s). IDs convey no authority. Worker receives no grant/browser token/session secret. Consent is not protection against same-user attacks.

Potential operations: submit, owned status/result read, owned cancel. Endpoint paths/versions remain undecided. Existing HOST-01B 1,024-byte request/512-byte response limits stay unchanged; future source/results need separately reviewed route-specific bounds, never a global relaxation. Validate session and grant at admission and immediately before spawn under serialized coordinator arbitration.

Replay: atomically consume grant, bind request ID plus payload digest to one execution. Identical retry returns existing metadata only; different payload rejects. Retain consumed markers for the grant lifetime despite result eviction. Expired grants independently reject. Host restart rotates instance/session authority and rejects old grants/IDs, with no resume. Proposed cap 64 grant/consumed markers per live session; reject when full, never evict valid consumed markers. Do not log source/credentials in errors.

Current host has one active session rotated by pairing, not per-tab identity. Any tab sharing a capability shares authority; stronger tab isolation requires separate design. Runs belong to host session generation and immutable notebook/cell/revision, not current selection. Cancellation/result lookup validates that ownership. Expiry, native revoke, HTTP revoke, replacement pairing and shutdown must actively invalidate grants and cancel jobs, not rely only on lazy session checks. Internal cancellation continues after expiry without accepting unauthenticated cancel requests. Keep 204 meaning credential revocation only; process cleanup is a distinct future state. A new session cannot automatically adopt old jobs/results; recovery requires a separately approved policy.

Proposed browser-close policy: heartbeat every 10 s, host lease deadline 30 s, bounded by absolute session expiry. Background throttling may cancel runs; disclose that limitation, no detached execution initially. pagehide cancellation is best effort only. No automatic pairing/reconnect/replay. A duplicate cancel preserves in-flight/committed state (LOG-069 lesson). Lost response stays uncertain; read-only owned-run reconciliation may inspect the same execution, never start another.

## 8. Owner decisions and HOST-02B acceptance

| Decision needed | Recommendation |
|---|---|
| State model | Fresh, self-contained runs first; no implicit cross-cell namespace |
| Trust policy | Fixed trusted fixtures only in B; arbitrary cells blocked pending separate consent/isolation approval |
| IPC/budgets | Dedicated framed channel; keep original execution limits. Review proposed framing/retention/lease/timing before implementation |
| Consent/browser close | Native-confirmed one-use grants; cancel on auth loss/lease expiry; no detached jobs |
| Install/packages | Existing diagnostic pin for experiments; separate distribution/update review; no dynamic package installation |
| Storage/results | Separate schema/run-persistence/backup design, no implicit schema-1 extension |
| Platforms | Windows-only verification claims until independent native tests |

**HOST-02B recommendation, new approval required:** feature-gated private fixed-worker IPC/coordinator feasibility slice reusing the supervisor. First implement synthetic Rust parser/admission/ownership tests. A native fixed CPython run requires explicit scope/attempt authorization and validated installation/bytes. No HTTP execution route, user Python strings, notebook UI/schema change, arbitrary paths, package installer, persistent kernel or sandbox claim. Preserve existing SPIKE-02A worker/manifest; any new fixture has its own approved identity. Extend only private trusted handle plumbing if needed, not a public LaunchSpec API.

Acceptance criteria:
1. Reject oversized/partial/malformed/duplicate/out-of-order/unknown frames and ID mismatches; finite buffering under simultaneous stdout/stderr/control flood and stalled readers.
2. Synthetic coordinator proves two-global/one-notebook admission, one-use replay rejection, wrong-owner access rejection, expiry/revoke/spawn races and immutable terminal outcomes. No real endpoint.
3. Printed JSON cannot accidentally become a control event. Require exact ready/result/complete and exit/cleanup evidence. Label mock execution evidence simulated.
4. If a fixed run is separately approved, validate interpreter/worker/environment identities, paths/minimal environment, handle allowlist/noninheritance and actual Job readback; fixed scalar 385 only. Measure startup/wall/user CPU/committed memory without silently raising limits.
5. Controlled cancel/crash/root-exit/descendant/host-death fixtures prove cleanup/pipe closure under bounded deadlines; unconfirmed cleanup closes admission. Preserve existing supervisor regressions.
6. No host/session secrets in worker launch/environment/output/logs; forged worker events cannot grant host authority. No same-user memory-attack resistance claim.
7. Select checks by actual B diff: formatting, Clippy, non-executing Rust tests, approved fixed-worker and HOST-01B regressions. Enumerate any Python run before executing; no blanket all-feature mathematical tests or consumed approval reuse.
8. Record actual measurements/failures, security gaps and owner review. Completion of B does not authorize arbitrary code, a browser execution API or release.

## 9. Design verification

Checked against host entrypoint/router/auth/revoke/status, browser client, Markdown model, LaunchSpec/Run/Outcome, Windows creation/cleanup, Python validator, TRD §6.0/6.2, IPD native-first scope and LOG-024/068/069. Coordinator, framed IPC, execution grants and leases do not exist yet. Official sources inform platform claims; no sandbox experiment performed. Documentation/local-link/history/scope/diff checks only; no source edits, installs, fixtures, runtime requests, builds or regression suites required for this design-only task.
