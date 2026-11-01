# Application Flow Documentation (AFD)

**Product:** Mathematical Research Notebook (working title)  
**Version:** 0.1.2 — Draft for review  
**Date:** 2026-11-01  
**Status:** Proposed application flows; screens are conceptual, not approved UI mockups  
**Product requirements:** `docs/PROJECT-rules-and-descriptions/PRD.md` v0.1.4  
**Technical requirements:** `docs/PROJECT-rules-and-descriptions/TRD.md` v0.1.2  
**Progress log:** `docs/LOGS/PROGRESS.md`

> **Scope:** This document specifies journeys, states, navigation, user actions, error recovery, and acceptance conditions. PRD owns product scope, TRD owns technical constraints, DBD will own visual language and layout detail, BSD owns persistent schemas, and IPD owns delivery sequencing. **P0** = local prototype; **P1** = local-first alpha; **P2** = cloud/collaborative beta; **P3** = later enhancements. Any screen not yet implemented is a specification, not a completed feature.

## 1. Flow principles

1. Research starts without a mandatory account. **Continue as Guest** is a first-class path.
2. New notebooks open in **Document view**; **Canvas view** is an alternate representation of the same cell IDs and underlying model (P1).
3. Execution is explicit and local. Opening, importing, syncing, modifying, or receiving collaborator edits must **never** automatically run Python or Lean code.
4. Data dependencies have direction and cannot contain cycles. Reference relationships can be bidirectional and must not imply execution ordering.
5. Modifying a source marks downstream execution results **stale**; running a child requires an explicit user action.
6. Deleting a parent does not cascade-delete descendants. Missing dependencies are visible and recoverable.
7. Cloud account, sharing, and synchronization are **P2** experiences. Google is the only account sign-in method; no username/password registration.
8. All core research flows remain usable offline after the first successful runtime provisioning.
9. Experimental outputs must never be labeled formal proofs. Only correctly checked Lean statements receive verified proof status.
10. Untrusted imported/shared executable notebook content requires explicit trust/execute confirmation when first run.

## 1A. Desktop Local Host lifecycle (required distributed experience)

**Launcher start (P1):** User opens the installed Desktop Local Host -> host checks local agent/runtime readiness -> host starts the loopback-bound server on a safe local address/port -> readiness/URL is shown -> user selects **Open Notebook** -> normal browser opens localhost workspace. The launcher has visible **Start**, **Stop**, **Open Notebook**, **Status**, and **Runtime Setup** affordances. If a port is occupied, show a safe recovery route without exposing the server on public interfaces.

**Launcher stop (P1):** User requests Stop -> warn about active execution and unsaved edits -> flush/persist local state -> cancel or complete runs according to explicit policy -> stop child processes and local server -> show Stopped. Closing the launcher window does **not** silently terminate active research: its close/background policy must be visible and tested.

**Cloud independence:** Starting/stopping the local host does not start/stop a user-managed cloud server. Online account/sync actions call a separately deployed cloud REST API; live collaboration uses a separate bidirectional transport (P2). Offline/remote outage means sync paused, **not** local app unavailable.

**P0 vs P1:** P0 may use developer startup commands to prove runtime feasibility; P1 acceptance requires the actual one-click installed host lifecycle.

**Web-owned entry (agreed):** Opening the localhost URL lands in the web app notebook home/library (or first-use web onboarding), where the user may use guest-local notebooks and, at P2, sign in with Google, browse local versus cloud notebook collections, and choose which local notebooks to sync. The desktop launcher must not show a login screen, account controls, or notebook list; it only displays service status, a small sanitized log view, runtime readiness/setup, start/stop, and Open Notebook.

## 2. Navigation map and conceptual screens

| Screen / surface | Route concept (not an API contract) | Phase | Primary actions |
|---|---|---|---|
| Desktop Local Host / service controls | Installed launcher | P1 | Start, Stop, Status, Open Notebook, manage runtime setup |
| Welcome / runtime readiness | Launch | P0/P1 | Continue as Guest, view notebook-ready status and setup guidance if needed |
| Notebook library (local) | Local notebooks | P0 | New, open, rename, duplicate (later), delete/recover |
| Notebook workspace — Document | Notebook workspace | P0 | Create/edit/reorder cells, Run, Save, navigate diagnostics |
| Notebook workspace — Canvas | Same notebook, alternate view | P1 | Move cells, create relationships, pan/zoom, switch back |
| Execution / diagnostics pane | Within notebook | P0 | Inspect errors, stdout, proof diagnostics, run provenance |
| Runtime setup / manager | Desktop host (provisioning) and web status guidance | P1; minimal manual setup in P0 | Download/verify Python and Lean toolchains, see offline readiness |
| Notebook recovery / import-export | Local workspace / library | P1 | Restore previous version, import/export, handle conflicts |
| Cloud account / Google sign-in | Optional account area | P2 | Authenticate, sign out, select notebooks for cloud sync |
| Sync status and conflict resolution | Within library/workspace | P2 | Review queued edits, resolve conflicts, retry sync |
| Collaboration / share | Within notebook | P2 | Invite, manage access, view presence and run ownership |

**Interaction ownership:** A navigation route is not mandated here. Localhost-origin web UI and desktop packaging remain engineering decisions in TRD.

## 3. Core state vocabulary

| State | Meaning | User-visible response |
|---|---|---|
| `idle` | No current execution | Run is available when dependencies are valid |
| `running` | Current run in progress | Activity/status and Stop/Cancel where supported |
| `success` | Last run completed | Show result with run identity and source version |
| `error` | Execution/check failed | Display actionable diagnostic; preserve editor and last result if applicable |
| `stale` | Source/input newer than result | Explain result is outdated; offer manual rerun |
| `blocked` | Missing dependency, unsupported value, or invalid environment | Identify cause and repair action; do not execute |
| `cancelled` | User or runtime stopped run | Preserve source and show cancellation |
| `offline` | Cloud unreachable (P2) | Local research works; sync is queued or paused |
| `sync-conflict` | Concurrent edit/graph change needs resolution (P2) | Show conflict; never silently drop research content |

**Important:** `stale`, `blocked`, and `error` are separate states, not interchangeable banners. A cell may also retain last-run metadata independently of its current readiness.

## 4. Flow F-01 — First launch and guest entry (P0/P1)

**Trigger:** User starts application on a new device.  
**Happy path:**
1. App checks local workspace availability and runtime installation/readiness.
2. If runtimes are ready, user selects **Continue as Guest** (no network dependency).
3. App opens local notebook library; user creates or opens a notebook.
4. User can edit/save immediately; supported runtimes execute locally on explicit Run.

**Alternative paths:**
- **Setup not ready:** Show specific missing runtime and a setup action (P1 installer); viewing/editing should not be falsely described as execution-ready.
- **Offline before first provisioning:** Explain that runtime download requires connectivity or pre-provisioned offline package; do not promise first-time install works offline.
- **Local storage unavailable:** Explain reason and offer retry or export when feasible; never silently discard edits.

**Acceptance:** Guest can reach local library without authentication. Setup clearly distinguishes installed, downloading, failed, and ready states. (`LO-02`, `LO-03`)

## 5. Flow F-02 — Create, edit, save, reopen (P0)

**Precondition:** Local workspace is accessible.  
**Happy path:**
1. Select **New Notebook** and provide optional title.
2. New notebook opens in **Document view** with an empty state and an Add Cell affordance.
3. Insert Markdown, Plot, Python, or Lean cell; each has a stable ID.
4. Edit content, change order, and save to local storage.
5. Close and reopen the notebook; content and order are preserved.

**States and recovery:**
- Empty notebook: clearly show ways to add a first cell.
- Unsaved modifications: show durable save status; warn before losing unpersisted work if appropriate.
- Save failure: preserve in-memory content and retry/export options.
- Deletion: confirm destructive action where relevant; reversible recovery is P1.

**Acceptance:** Stable IDs persist through reorder and reopen. Saving and reopening never executes cells. (`NB-01`–`NB-03`)

## 6. Flow F-03 — Research lifecycle (P0 baseline)

**Scenario:** Investigate the real roots of `f_a(x) = x^3 - 3ax`.
1. **Markdown:** Write research question and LaTeX formulation.
2. **Python:** Compute sample roots or symbolic observations; press Run explicitly.
3. **Plot:** Enter a 2D expression, optionally connect to typed parameter from Python; press Run/Refresh explicitly.
4. **Markdown:** Record conjecture, limitations, and possible counterexamples.
5. **Lean:** Enter a related theorem/proof and invoke explicit checking; inspect proof goals/diagnostics when available.
6. **Markdown:** Summarize experimental evidence separately from formally verified results.
7. Save and reopen the notebook offline; verify sources/structure persist.

**Boundary:** Cross-language semantic conversion from arbitrary Python/SymPy expressions to formally verified Lean statements is **not** required for P0. Linking a notebook note to a Lean cell is not the same as generating a proof.

**Acceptance:** One machine can complete the scenario end-to-end without switching external applications after provisioning. (`MD-*`, `PL-*`, `PY-*`, `LE-*`)

## 7. Flow F-04 — Cell editing and manual execution (P0)

1. User edits executable cell source. Existing completed output is tagged `stale` where applicable.
2. User selects Run; system validates runtime availability, dependency existence, supported input types, and graph validity.
3. If valid, local runtime begins with `running`; diagnostics and result update when finished.
4. Upon success, show result and recorded run metadata; upon failure, show error and preserve editable source.
5. User can modify source and rerun manually. No downstream cell runs by default.

**Branch — Lean:** A Lean cell shows syntax/type/proof diagnostics, never merely a green “proof valid” indicator because Python produced matching output. Incomplete/unsolved goals are not verified proofs.

**Branch — imported/untrusted:** First execution requires a clear, user-initiated trust/execute decision; trust does not guarantee sandbox security.

**Acceptance:** Runs are attributable locally and cannot be initiated by load/import/sync. (`GR-03`, `PY-05`, `LE-06`)

## 8. Flow F-05 — Connect cells and handle graph validation (P1 graph UX; P0 minimal typed connection)

1. User selects source cell/output and target cell/input.
2. Choose **Data dependency** or **Research reference**.
3. For data dependency, validate endpoint existence, compatible ports, and acyclic direction.
4. On success, add visible directional connection and update affected dependency status.
5. For research reference, allow conceptual two-way association without run-order implication.

**Rejection branches:**
- **Cycle:** Refuse new data edge with a message such as “This would create an execution cycle: A → B → A.” Leave graph unchanged.
- **Invalid type:** Explain source/target type mismatch and available compatible ports.
- **Missing endpoint:** Show recovery/relink action, not an invisible graph rewrite.

**Acceptance:** A directed data dependency cannot form a cycle. A conceptual reference may link in either direction. (`GR-01`, `GR-02`)

## 9. Flow F-06 — Parent edit, delete, and recovery (P0/P1)

1. Python cell A feeds Plot cell B. User edits A.
2. B's last result becomes `stale`, with reason “Upstream cell changed.” B is not auto-executed.
3. User manually reruns A and B as appropriate; dependency run sequence is visible where supported.
4. If A is deleted, B remains with its source and `blocked: missing dependency` status. Old output, if shown, is explicitly marked historical.
5. User can undo/restore A (P1) or relink B to another compatible source and rerun.
6. Deleting child B leaves A intact. No implicit `ON DELETE CASCADE` behavior.

**Acceptance:** Parent deletion cannot silently destroy downstream research notes or proof sources. (`GR-03`–`GR-05`)

## 10. Flow F-07 — Switch Document ↔ Canvas (P1)

1. User opens a notebook in default Document view.
2. User switches to Canvas; each cell has the same ID/source as in Document.
3. User repositions nodes, pans/zooms, creates supported graph links.
4. Switch back to Document. Edits, link changes, and content remain consistent.
5. Reopen notebook; saved canvas positions and document order are preserved independently.

**Alternative:** A missing/unsupported canvas position receives a deterministic initial layout without rewriting source data.

**Acceptance:** No duplicate notebook is created by changing views. Canvas link direction is independent of geometric placement. (`NB-03`, `NB-04`)

## 11. Flow F-08 — Ghost cell recommendation (P1)

1. A supported source pattern occurs (e.g., user exports a numeric parameter from Python).
2. A subtle, dismissible suggestion appears for a Plot cell or compatible link.
3. **Accept:** Preview or create suggested cell and links after confirmation.
4. **Dismiss:** Continue uninterrupted; no cell is created or code run.
5. Repeated suggestion frequency should be bounded; no AI/cloud inference is required.

**Acceptance:** Suggestions are deterministic, optional, and never execute generated code without user action. (`GC-*`)

## 12. Flow F-09 — Import/export and offline reopening (P1)

1. User explicitly exports portable native notebook data and referenced assets.
2. User imports into a different/local workspace; app validates schema version, cell IDs, asset refs and graph.
3. Unsupported/corrupt data is reported, with non-destructive recovery options where possible.
4. Imported executable cells remain untrusted until intentional execution.
5. Offline mode: local editing, plotting and provisioned Python/Lean remain available; no cloud dependency.

**Acceptance:** Import/export does not silently drop recognized cell links; an import never auto-runs code. (`NB-06`, `LO-02`)

## 13. Flow F-10 — Google sign-in and explicit cloud linking (P2)

1. Guest user selects **Connect Google Account** (internet required).
2. App hands authentication to trusted provider flow; sign-in either succeeds or returns recoverable failure.
3. On success, local notebooks remain local by default. Display a notebook-selection step for upload/sync.
4. User explicitly selects notebooks and confirms sync; app creates cloud association and shows status.
5. Sign-out ends cloud access but does not delete guest/local notebooks or disable local execution.

**Failure branches:** Cancel OAuth, network outage, token expiration, access revoked. Preserve local work; show reconnect/retry, not account/password fallback.

**Acceptance:** Only Google sign-in is offered. Guest content is never silently uploaded. (`CL-01*`)

## 14. Flow F-11 — Offline change queue and conflict (P2)

1. A linked notebook becomes offline; show **Offline — changes stored locally**.
2. User continues editing local source and running local cells. Changes enqueue for later sync.
3. Connection returns; sync service reconciles revisions and assets.
4. For mergeable text edits, show converged document after validation.
5. If conflicting graph operations create invalid edges/cycles or destructive ambiguity, block invalid execution and request user resolution.
6. Present sync status: pending, syncing, synced, conflict, failed/retry.

**Acceptance:** No silent loss of offline edits; merging does not bypass DAG validation. Execution results are not automatically promoted to shared canonical output. (`CL-02`, `CL-07`)

## 15. Flow F-12 — Multi-user collaboration and run attribution (P2)

1. Authenticated notebook owner invites another Google-authenticated participant and selects role.
2. Participant opens shared notebook; supported source edits sync in real time.
3. Both users may independently press Run against their respective local runtime environments.
4. Their local outputs identify execution owner/device and relevant versions; results are not assumed identical.
5. Optional **Publish snapshot** shares a clearly labeled execution artifact with provenance.
6. If a participant loses permission, cloud sharing/sync stops; locally retained content follows explicit product/data-retention policy (open decision).

**Acceptance:** A's run does not overwrite B's personal results. Permissions prevent unauthorized reading and editing. (`CL-03`–`CL-07`)

## 16. Cross-cutting failure and recovery matrix

| Event | Response | Data safety rule | Phase |
|---|---|---|---|
| Python/Lean runtime unavailable | Show missing toolchain and setup/retry | Preserve cell source | P0/P1 |
| Python exception / Lean diagnostics | Show precise failure and location where available | Do not delete prior notes | P0 |
| Running cell cancelled | Mark cancelled; expose retry | Keep source and last-known run info | P0 |
| Dependency cycle attempted | Reject edge with path explanation | Keep existing graph intact | P0/P1 |
| Parent deleted | Child marked blocked, offers relink/restore | No cascade deletion | P0/P1 |
| Device offline | Local flow continues; sync paused | Queue changes when linked | P1/P2 |
| Import malicious/untrusted code | Never auto-run; require explicit action | Avoid implied trust | P1 |
| Cloud authentication fails | Return to guest local workspace | Never block local editing | P2 |
| Cloud sync conflict | Visible resolution; validate merged graph | No silent last-write-wins loss | P2 |
| Concurrent run by two users | Show per-user execution identity | Do not replace personal runs silently | P2 |

## 17. Flow acceptance checklist

- [ ] F-01: Guest entry does not need sign-in.
- [ ] F-02: New notebook uses Document view and persists source/order.
- [ ] F-03: Four cell types support the baseline research scenario.
- [ ] F-04: No automatic execution on load/edit/import/sync.
- [ ] F-05: Data cycles rejected; bidirectional references accepted.
- [ ] F-06: Stale and missing-parent recovery paths distinguish state correctly.
- [ ] F-07: Document/Canvas use one underlying document (P1).
- [ ] F-08: Suggested cell creation requires confirmation (P1).
- [ ] F-09: Offline read/edit/run works after provisioning (P1).
- [ ] F-10: Google sign-in and explicit sync selection (P2).
- [ ] F-11: Offline cloud edits reconcile with conflict visibility (P2).
- [ ] F-12: Collaborative editing and execution provenance (P2).

**Verification note:** These are future acceptance tests, not claims that any functionality has been implemented or tested.

## 18. Open UX and policy decisions

1. Local library organization: folders/tags, recent items, and notebook search behavior.
2. Runtime setup UI for first supported OS, download size, progress, failure recovery, and optional offline installer.
3. Exact per-cell Run / Run Dependencies / Run All affordances and cancellation semantics.
4. Whether cloud-shared notebooks retain a readable local copy after access is revoked.
5. Which cell changes require manual Save vs durable autosave; this is **persistence**, not auto-execution.
6. How to display historical output when current source is stale or blocked.
7. Whether invited collaborators have access to published snapshots by default, subject to permission policy.
8. Accessible keyboard-only paths for Document, Canvas, connection creation, and diagnostics.

**Change control:** Record product behavior changes in PRD, detailed screen styling in DBD, engineering choices in TRD/BSD, sequencing in IPD, and actual work/results in `docs/LOGS/PROGRESS.md`.
