# CLOUD-01 — Offline-First Notebook Document Synchronization Architecture & Implementation Plan

**Status:** Architecture decisions `OQ-SYNC-01..04` **OWNER-APPROVED (`DEC-023` / `DEC-SYNC-07`, 2026-11-21)**; live Neon `development` (`neondb`) **Migrations `0001` through `0004` APPLIED & VERIFIED BY OWNER** (`0004_cloud_document_sync.sql` schema verified; **`CLOUD_DOCUMENT_SYNC_ENABLED` remains default-off `false` — runtime activation NOT authorized yet**); core two-account live ownership/sharing verified (`ACCEPTANCE-040`); **`CLOUD-01A` server-side durable sync foundation (`NEXT-042`) IMPLEMENTED in `apps/server`**; **`CLOUD-01B` explicit local-to-cloud client sync & durable outbox (`NEXT-045`) IMPLEMENTED in `apps/web`**; **`CLOUD-01C Phase 1` durable bootstrap recovery (IndexedDB v3 `bootstrap_attempts`) & safe manual cloud-to-local hydration (`NEXT-046A`) IMPLEMENTED in `apps/web`**; **`CLOUD-01C Phase 2A` deterministic conflict detection, conflict-preserving resolution planning & non-mutating conflict review UI (`NEXT-046B`) IMPLEMENTED in `apps/web`** (verified with unit, `fake-indexeddb`, and mocked-API Playwright tests; live end-to-end sync awaits explicit server runtime activation); **`CLOUD-01C Phase 2B` (applying merged conflict resolution to local IndexedDB & rebasing/pushing resolved operations) remains NOT IMPLEMENTED**.
**Date:** 2026-11-23 (updated in `NEXT-046B` / `CLOUD-01C Phase 2A` — public product identity **Sigmath Notebook**)
**Depends on:** `CLOUD-00B` (merged & live-verified), `CLOUD-00C` (merged; Gate 1 `0002` applied & verified on `development`), `CLOUD-00D` (merged; Gate 2 `0003` applied & verified on `development`), `CLOUD-DB-01` (GitHub-hosted real PostgreSQL 16 CI), `NEXT-041` (`ACCEPTANCE-040`, `CLOUD-NAME-01`, `UX-ERROR-01`, `UX-SELECT-01`, `UX-CONTRAST-01`), `NEXT-042` (`BRAND-01`, `CLOUD-01A`), `NEXT-043`/`NEXT-043A` (Sigmath shell & contextual sidebar), `NEXT-045` (`CLOUD-01B`), `NEXT-046A` (`CLOUD-01C Phase 1`), `NEXT-046B` (`CLOUD-01C Phase 2A`), `BSD.md`, `PERSISTENT-DEPENDENCY-CONTRACT.md`

---

## 1. Audited Codebase Realities & Corrected Assumptions

A direct audit of the merged codebase surfaced five concrete realities that supersede earlier simplified sketches:

1. **Strict exact-key validation in `apps/web/src/storage.ts`:** `isValidV2()` enforces `hasExactKeys(value, ['cells', 'created', 'edges', 'id', 'revision', 'schema', 'title', 'updated'])` and opens IndexedDB `research-notebooks` at **version 1** with a single `notebooks` store. Embedding `cloudLink` fields inside `NotebookV2` records would break `valid()` and `backup.ts` (`shape(...)`). Cloud linkage and sync outbox state **must** live in separate IndexedDB object stores (version 2 upgrade).
2. **Legacy non-UUID local identifiers:** Both `storage.ts` (`VALID_ID_PATTERN`) and `backup.ts` validate local notebook, cell, and edge IDs as `/^[A-Za-z0-9_-]{1,128}$/` — not strictly RFC 4122 UUIDs. `CLOUD-01` must keep `cloud_notebooks.id` as `UUID` while treating `localNotebookId`, `cellId`, and `edgeId` in operation payloads as validated `1..128`-char identifiers (`^[A-Za-z0-9_-]{1,128}$`) so historical notebooks link cleanly without rewriting local IDs.
3. **Cold-start snapshot dependency contradiction:** Deferring all snapshots until a later milestone while claiming multi-device cold start hydrates from snapshots is contradictory. **Resolution:** `CLOUD-01A` requires an atomic **revision 1 baseline snapshot** on initial notebook link/bootstrap, so a second device can hydrate deterministically from day one; periodic compaction snapshots remain in `CLOUD-01D`.
4. **Metadata revision vs document head revision:** `cloud_notebooks` already has `metadata_revision` (optimistic concurrency for title/soft-delete metadata in `CLOUD-00C`) and `document_head_revision` (reserved `INTEGER DEFAULT 0` in `0002`). These two counters remain strictly independent: metadata-only renames increment `metadata_revision`; accepted document operations increment `document_head_revision`.
5. **No silent execution or upload:** Local notebooks are currently `type: 'markdown'` only (`storage.ts`); future plot/Python/Lean cells must be gated by explicit `schemaVersion` & `cellType` validation. Pulling remote edits must **never** auto-execute Python or Lean; upstream edits mark downstream cells stale only (`cellReadiness.ts`).

---

## 2. Explicit Architecture Decisions vs Open Owner Decisions

### Proposed / Aligned Engineering Decisions
- **DEC-SYNC-01 (Explicit opt-in linking):** Local notebooks remain local-only until the user explicitly chooses **Enable cloud sync**. Local notebook IDs are never silently replaced by cloud UUIDs.
- **DEC-SYNC-02 (Separate IndexedDB stores in `research-notebooks` v2):** Add `cloud_links` and `sync_outbox` stores without mutating the `notebooks` Schema v2 shape.
- **DEC-SYNC-03 (Account-free Backup v2):** Backup v2 exports remain portable and strip cloud account/link metadata; restoring a backup always creates an unlinked local copy that can never hijack or overwrite an existing cloud notebook.
- **DEC-SYNC-04 (Per-operation monotonic revisions):** Server allocates one strictly monotonic `revision` per accepted operation inside a `FOR UPDATE` transaction on `cloud_notebooks`.
- **DEC-SYNC-05 (Mandatory revision 1 baseline snapshot):** Initial sync uploads a validated baseline snapshot at `revision = 1`, enabling deterministic cold-start hydration before `CLOUD-01D` compaction exists.
- **DEC-SYNC-06 (No silent last-write-wins for conflicting research text):** Same-cell concurrent edits preserve both versions explicitly via conflict copy / user merge resolution.

### Owner-Approved Synchronization Decisions (`DEC-023` / `DEC-SYNC-07`, Ratified 2026-11-21)

On November 21, 2026, the product owner explicitly approved all four architectural decisions below. **These approvals ratify architecture only and do NOT authorize live Neon migrations (`0002`, `0003`, `0004`) or operational document synchronization.**

| ID | Topic | Status (2026-11-21) | Approved Decision | Technical Consequences & Test Evidence |
|---|---|---|---|---|
| **OQ-SYNC-01** | Revoked collaborator local copy | **APPROVED** | **RETAIN LOCAL COPY** | Future cloud push/pull stops immediately on revocation; already-downloaded local research stays on-device as a local-only copy (`syncState: 'revoked'`); never auto-deleted; no unrelated local notebooks affected; optional manual delete not yet authorized (`storageSyncPrep.test.ts`). |
| **OQ-SYNC-02** | Initial synchronization limits | **APPROVED** | **4 MiB snapshot (`4,194,304` B), 256 KiB batch (`262,144` B), 100 ops/batch** | Enforced strictly in UTF-8 encoded bytes (never UTF-16 `.length`) via `validateSharedDocument` & `validateOperationBatch` (`SNAPSHOT_TOO_LARGE`, `OPERATION_BATCH_TOO_LARGE`, `TOO_MANY_OPERATIONS`). Existing baseline cell/edge limits (`1,000` cells, `5,000` edges, `100,000` chars/cell) remain inherited from `STORAGE_LIMITS`/`BACKUP_LIMITS` (`syncDocumentEngine.test.ts`). |
| **OQ-SYNC-03** | Document revision column type | **APPROVED** | **PostgreSQL `INTEGER`** (max `2,147,483,647`) | Retain `cloud_notebooks.document_head_revision INTEGER` (do NOT widen to `BIGINT` or alter `0002`); enforce explicit overflow guard `allocateNextDocumentRevision` (`REVISION_OVERFLOW` / `INVALID_REVISION`; idempotent 0-op replays consume 0 revisions) (`syncDocumentEngine.test.ts`). |
| **OQ-SYNC-04** | Notebook title metadata updates | **APPROVED** | **METADATA PATCH ONLY** | Title renames stay exclusively on `PATCH /api/v1/notebooks/:id` using `metadata_revision`; `notebook.meta_update` is excluded from `notebook_operations` and rejected with `UNSUPPORTED_OPERATION_TYPE`; `metadata_revision` and `document_head_revision` remain strictly separate (`syncDocumentEngine.test.ts`). |

### Live Neon Migration & Prerequisite Status (`ACCEPTANCE-040` / `CLOUD-01A-READY`, Updated 2026-11-22)

> **Confirmed live Neon `mathematician-notebook / development` (`neondb`) schema state:**
> - **`OQ-SYNC-01..04`:** Owner-approved (`DEC-023` / `DEC-SYNC-07`, 2026-11-21).
> - **Migration `0001_identity_foundation.sql`:** Applied & verified.
> - **Gate 1 — `0002_cloud_notebook_ownership.sql`:** **APPLIED & VERIFIED** on `development` (superseding the historical `2026-11-21` `NEXT-036` preflight snapshot when only `0001` was applied).
> - **Gate 2 — `0003_cloud_sharing_and_audit.sql`:** **APPLIED & VERIFIED** on `development`.
> - **`NEXT-040` / `ACCEPTANCE-040` Live Acceptance:** Owner-provided two-account browser testing and independently observed Neon queries verified OAuth sign-in, notebook creation, owner membership, `notebook.created`, Editor invite create/accept, Editor → Viewer role change (`membership.role_changed`), Viewer revocation (`revoked_at` + `membership.revoked`), empty revoked user list, full session revocation (0 active sessions), and DevTools HTTP `401` on `/api/v1/me` after sign-out.
> - **Additional live security checks still outstanding (not yet directly observed in live DevTools):** direct HTTP `404` on a revoked user's specific notebook request, direct HTTP `403` on Viewer writes, exact `#invite=` fragment-removal timing, full invitation expiration/replay cases, and production deployment.
> - **Migration `0004` (`0004_cloud_document_sync.sql`) & `CLOUD-01A` (`NEXT-042`):** **Gate 3 (`0004`) APPLIED & VERIFIED by the owner on live Neon `development` (`neondb`)** (`notebook_snapshots`, `notebook_operations`, and structural document audit events present). **HOWEVER, server runtime activation is NOT authorized yet:** `CLOUD_DOCUMENT_SYNC_ENABLED` remains default-off (`false` -> `503 SYNC_NOT_ENABLED`).
> - **Client-side Explicit Local-to-Cloud Sync (`CLOUD-01B`, `NEXT-045`):** **IMPLEMENTED in `apps/web`** — IndexedDB `research-notebooks` v2 activated (`notebooks`, `cloud_links`, `sync_outbox`), deterministic browser adapter (`syncDocumentAdapter.ts`), atomic outbox capture on local `save()` / `saveNotebookEdges()`, manual HTTP sync client (`cloudDocumentSyncClient.ts`), and explicit opt-in link/consent/manual **Sync now** UI inside Notebook Settings (`NotebookSettingsView.tsx`). Zero automatic uploads, zero timers/polling, and `DEC-023` / `OQ-SYNC-01..04` enforced. Verified with Vitest (`fake-indexeddb`) and mocked-API Playwright tests; live end-to-end sync against `apps/server` awaits explicit server runtime activation (`CLOUD_DOCUMENT_SYNC_ENABLED=true`).
> - **Client-side Bootstrap Recovery & Safe Manual Cloud Hydration (`CLOUD-01C Phase 1`, `NEXT-046A`):** **IMPLEMENTED in `apps/web`** — upgraded IndexedDB `research-notebooks` non-destructively to v3 adding dedicated `bootstrap_attempts` store (preserving `notebooks`, `cloud_links`, `sync_outbox` and exact-key validators); persists immutable bootstrap intent (`clientOpId`, `localRevision`, `contentSha256`, `cloudNotebookId`, `linkedAccountUserId`) BEFORE network submission with explicit manual recovery after reload/network loss (never auto-retries on refresh; never treats `409 ALREADY_BOOTSTRAPPED` as success); adds `remoteHydrationEngine.ts` + `CloudHydrationPanel.tsx` for bounded paginated cloud-to-local download (`GET /sync/state`, `GET /sync/snapshot`, `GET /ops` + head consistency recheck, SHA-256 & acyclic DAG verification, and atomic collision-safe unlinked local `NotebookV2` materialization). Also fixed `cloudDocumentSyncClient.ts` to match real `CLOUD-01A` server `CommittedDocumentOperation` wire shape (optional `operationId`). Verified via Vitest (`220/220`) and mocked-API Playwright (`85/85`).
> - **Client-side Deterministic Conflict Preservation & Explicit Review Planning (`CLOUD-01C Phase 2A`, `NEXT-046B`):** **IMPLEMENTED in `apps/web`** — keeps IndexedDB v3 unchanged (zero schema migration required for non-mutating review); adds pure conflict classification & non-destructive planner (`conflictResolutionEngine.ts`) verifying exact common ancestor via verified snapshot + contiguous ops AND strict local/remote lineage replay (never inferred from revision numbers), preserving all competing research sources verbatim via deterministic collision-free conflict copies (`DEC-SYNC-06`), retaining `DEC-005` missing-parent `'data'` edges, permitting cyclic `'reference'` edges while quarantining cycle-inducing `'data'` edges out of the proposed acyclic DAG, returning explicit `unresolved` results whenever common ancestor/lineage/cell-types/limits fail verification, and exposing a read-only **Sync Conflict Review** panel (`ConflictReviewPanel.tsx`) inside Notebook Settings → Cloud Synchronization with sanitized plain-text previews, live remote head re-verification (stale proposal rejection), zero automatic push/mutation, and safe `404` revocation retention. Verified via Vitest (`238/238`, 18 new conflict engine tests) and mocked-API Playwright (`90/90`, 5 new conflict resolution E2E tests).
> - **`CLOUD-01C Phase 2B` (applying verified conflict resolution to IndexedDB & rebasing/pushing resolved operations):** Remains **NOT IMPLEMENTED**.

---

## 3. Local Notebook Identity & IndexedDB v2 Migration Strategy (`apps/web`)

### IndexedDB `research-notebooks` Version 1 → Version 2 Upgrade
- **Existing store (`notebooks`, keyPath `id`):** Unchanged! Existing `NotebookV1` / `NotebookV2` records remain readable and valid without rewriting keys or breaking `isValidV2()`.
- **New store `cloud_links` (keyPath `localNotebookId`, unique index `by_cloud_notebook_id` on `cloudNotebookId`):**
  ```ts
  type CloudNotebookLink = {
    readonly localNotebookId: string;        // matches notebooks.id (^[A-Za-z0-9_-]{1,128}$)
    readonly cloudNotebookId: string;        // cloud_notebooks.id (UUID)
    readonly linkedAccountUserId: string;    // app_users.id (UUID) that enabled sync
    readonly syncConsentAt: string;          // ISO timestamp of explicit user opt-in
    readonly lastSyncedRemoteRevision: number; // last server document_head_revision confirmed
    readonly lastSyncedLocalRevision: number;  // local notebooks.revision at last sync
    readonly syncState: 'idle' | 'pending' | 'syncing' | 'conflict' | 'revoked' | 'error';
  };
  ```
- **New store `sync_outbox` (keyPath `clientOpId`, index `by_notebook_seq` on `[localNotebookId, localSeq]`):**
  ```ts
  type OutboxOperation = {
    readonly clientOpId: string;             // client UUID for idempotent retry
    readonly localNotebookId: string;
    readonly cloudNotebookId: string;
    readonly localSeq: number;               // strictly increasing local queue order
    readonly baseRemoteRevision: number;
    readonly envelope: SyncOperationEnvelope;
    readonly createdAt: string;
    readonly attemptCount: number;
  };
  ```

### Atomicity, Crash Recovery, Cross-Tab Safety & Backups
- **Single multi-store IDB transaction:** For a linked notebook, local saves (`save` / `saveNotebookEdges`) open `db.transaction(['notebooks', 'cloud_links', 'sync_outbox'], 'readwrite')`, verify `old.revision === expectedRevision` (preserving `StorageConflictError` across browser tabs), write the updated `NotebookV2`, append delta ops to `sync_outbox`, and update `cloud_links.syncState = 'pending'` atomically. If any write fails, the entire IDB transaction aborts cleanly.
- **Idempotent upgrade & future schema guard:** `onupgradeneeded` checks `db.objectStoreNames.contains(...)` before creating stores; opening a higher IndexedDB version created by a newer app build surfaces a clear non-destructive message instead of corrupting data.
- **Backup v2 compatibility:** `exportBackup()` reads ONLY the `notebooks` store — never `cloud_links` or `sync_outbox`. Restored backups never carry account-specific cloud links or claim remote ownership.

---

## 4. PostgreSQL Schema (`apps/server/migrations/0004_cloud_document_sync.sql` — Gate 3 Applied & Verified on Neon `development`; Runtime Flag Remains Off)

1. **`notebook_snapshots`:**
   - `id UUID PRIMARY KEY`
   - `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`
   - `revision INTEGER NOT NULL CHECK (revision >= 1)`
   - `schema_version INTEGER NOT NULL DEFAULT 2 CHECK (schema_version >= 2)`
   - `content_sha256 TEXT NOT NULL CHECK (char_length(content_sha256) = 64 AND content_sha256 ~ '^[0-9a-f]{64}$')`
   - `byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 4194304)`
   - `document_json JSONB CHECK (document_json IS NULL OR jsonb_typeof(document_json) = 'object')`
   - `object_key TEXT` (deferred to `CLOUD-01D`, mutually exclusive with inline `document_json` via `CHECK ((document_json IS NOT NULL AND object_key IS NULL) OR (document_json IS NULL AND object_key IS NOT NULL))`)
   - `created_by_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `UNIQUE (notebook_id, revision)` and index `idx_notebook_snapshots_notebook_revision_desc ON (notebook_id, revision DESC)`
2. **`notebook_operations` (append-only operation log):**
   - `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`
   - `revision INTEGER NOT NULL CHECK (revision >= 1)`
   - `client_op_id TEXT NOT NULL CHECK (char_length(client_op_id) BETWEEN 8 AND 128)`
   - `actor_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `op_type TEXT NOT NULL CHECK (op_type IN ('document.bootstrap', 'cell.upsert', 'cell.delete', 'cell.reorder', 'edge.upsert', 'edge.delete'))`
   - `payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object')`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `PRIMARY KEY (notebook_id, revision)`
   - `UNIQUE (notebook_id, actor_user_id, client_op_id)` and index `idx_notebook_operations_notebook_created ON (notebook_id, created_at)`
3. **Additive `audit_events` event-type expansion (`0004`):**
   - Replaces `audit_events_event_type_check` additively to allow `'document.bootstrapped'` and `'document.ops_committed'` alongside all existing `0003` event types. Audit metadata remains strictly structural (`documentRevision`, `operationCount`, `byteSize`, `snapshotId`) — never private notebook source or titles.
4. **`notebook_assets` (deferred to `CLOUD-01D`):**
   - Not created in `0004`; deferred until private Neon object storage is authorized.

---

## 5. Operation Envelope & Atomic Revision Protocol

### Canonical Snapshot Integrity & Pre-Core Engine (`CLOUD-01-PRECORE` Implemented in `apps/server/src/lib/syncDocumentEngine.ts`)
- **JSONB-immune canonical encoding:** Because PostgreSQL `JSONB` normalizes object key order, snapshot SHA-256 digests (`computeSnapshotSha256`) are computed exclusively over canonical UTF-8 JSON with lexicographically sorted object keys at every nesting level and deterministic edge sorting by `id`, while preserving cell `source` strings (LaTeX backslashes, multiline Markdown, Unicode) verbatim.
- **Dormant IndexedDB v2 preparation (`WEB-015-PREP`):** Implemented and tested in isolation in `apps/web/src/storageSyncPrep.ts` (`openResearchNotebooksV2`, `upgradeResearchNotebooksToV2`, `validateCloudNotebookLink`, `validateOutboxOperation`). Intentionally **not** wired into ordinary `storage.ts` v1 startup until `CLOUD-01B` is approved (7 existing unit/E2E test helpers open `research-notebooks` explicitly at version 1, and premature browser DB bumps are avoided while sync is inactive).
- **Metadata separation (`OQ-SYNC-04`, ratified):** `notebook.meta_update` and `metadata_revision`/`metadataRevision` injection are strictly rejected by `validateDocumentOperation` & `validateOperationBatch`; title changes remain exclusively on `PATCH /api/v1/notebooks/:id`. Active document operations are `cell.upsert`, `cell.delete`, `cell.reorder`, `edge.upsert`, `edge.delete`, plus separate `document.bootstrap`.

### Versioned Operation Envelope
```json
{
  "protocolVersion": 1,
  "schemaVersion": 2,
  "clientOpId": "uuid-v4",
  "opType": "cell.upsert | cell.delete | cell.reorder | edge.upsert | edge.delete | document.bootstrap",
  "payload": {}
}
```
- **Supported operation semantics:**
  - `document.bootstrap`: Allowed ONLY when `document_head_revision = 0`; atomically writes the validated baseline `notebook_snapshots` (`revision = 1`, `<= 4,194,304` UTF-8 bytes) and `notebook_operations` (`revision = 1`, `op_type = 'document.bootstrap'`).
  - `cell.upsert`: `{ cellId, cellType: 'markdown', source, insertAfterCellId? }` (future `plot`/`python`/`lean` types gated by explicit schema capability negotiation; execution outputs are **strictly forbidden** in `payload`).
  - `cell.delete`: `{ cellId }` (deletes cell only; never silently deletes downstream dependent cells — preserves missing-parent edges per DEC-005).
  - `cell.reorder`: `{ orderedCellIds: string[] }` (explicit full cell-ID permutation; detects concurrent insert/delete set mismatch cleanly instead of corrupting integer indices).
  - `edge.upsert`: `{ edgeId, kind: 'data' | 'reference', sourceCellId, targetCellId }` (server & client validate acyclic `'data'` graph invariant; `'reference'` edges may be bidirectional/cyclic).
  - `edge.delete`: `{ edgeId }`.
- **Operation batch contract (`OQ-SYNC-02` & `OQ-SYNC-03`, ratified):**
  - Batch envelope `{ protocolVersion: 1, schemaVersion: 2, baseRevision, operations }` is validated via `validateOperationBatch`: `1..100` operations, `<= 262,144` UTF-8 bytes (`encodeOperationBatchBytes`), `0 <= baseRevision <= 2,147,483,647`.
  - Revision allocation via `allocateNextDocumentRevision` enforces PostgreSQL `INTEGER` max (`2,147,483,647`) without wrapping (`REVISION_OVERFLOW`) and consumes 0 new revisions on idempotently replayed 0-op batches.

### API Contracts (`apps/server` — Implemented in `CLOUD-01A`, Guarded by `CLOUD_DOCUMENT_SYNC_ENABLED=false`)

All five routes require a valid authenticated HttpOnly session, return `Cache-Control: no-store`, enforce exact allowlisted CORS + CSRF `Origin` validation on mutating requests, and check the server-only deployment readiness guard `CLOUD_DOCUMENT_SYNC_ENABLED` (default `false` -> `503 SYNC_NOT_ENABLED`, or `503 SYNC_SCHEMA_NOT_READY` if `0004` tables are absent in PostgreSQL).

| Endpoint | Role | Behavior |
|---|---|---|
| `GET /api/v1/notebooks/:id/sync/state` | `viewer+` (`404` non-member/revoked/deleted) | Returns `{ notebookId, documentHeadRevision, latestSnapshotRevision, metadataRevision, accessRole, bootstrapped, limits }`. |
| `POST /api/v1/notebooks/:id/sync/bootstrap` | `editor+` (`403` viewer, `404` non-member/revoked/deleted) | Idempotently commits `revision = 1` baseline snapshot (`notebook_snapshots` + `notebook_operations` `document.bootstrap`) when `document_head_revision === 0`. Returns `409 ALREADY_BOOTSTRAPPED` if already initialized by another `clientOpId`. |
| `GET /api/v1/notebooks/:id/sync/snapshot` | `viewer+` (`404` non-member/revoked/deleted or not bootstrapped -> `404 SNAPSHOT_NOT_FOUND`) | Returns latest baseline/compacted snapshot + `snapshotId`, `snapshotRevision`, `schemaVersion`, `contentSha256`, `byteSize`, `document`, `documentHeadRevision`, `metadataRevision`, `accessRole`. |
| `GET /api/v1/notebooks/:id/ops?afterRevision=N&limit=100` | `viewer+` | Pulls strictly ordered ops `revision > N` (bounded page size `1..100`, returns `{ notebookId, afterRevision, nextAfterRevision, hasMore, documentHeadRevision, accessRole, operations }`). |
| `POST /api/v1/notebooks/:id/ops` | `editor+` (`403` viewer, `404` non-member/revoked/deleted) | Pushes `{ protocolVersion: 1, schemaVersion: 2, baseRevision, operations[] }` inside one parent-first `FOR UPDATE` transaction on `cloud_notebooks` with replay validation, idempotency, conflict return, and `INTEGER` overflow protection. |

### Atomic Batch Allocation & Idempotent Recovery
1. Server locks `cloud_notebooks WHERE id = $1 AND deleted_at IS NULL FOR UPDATE` FIRST (canonical lock order from SEC-005) and verifies active `editor+` membership inside the same transaction.
2. **Idempotency check:** Looks up all submitted `clientOpId` values in `notebook_operations WHERE notebook_id = $1 AND actor_user_id = $2`. If the entire batch was already committed (e.g., network dropped right after server `COMMIT` before client received `200 OK`), returns the original assigned `{ serverRevisions, documentHeadRevision }` idempotently without duplicating ops! Partial duplicates return `409 PARTIAL_DUPLICATE_BATCH` with already-accepted `clientOpId`s so the client prunes its outbox cleanly.
3. **Revision check:** If `baseRevision !== current document_head_revision`, rolls back and returns `409 SYNC_CONFLICT` with the intervening remote ops `(baseRevision, document_head_revision]` (bounded) without discarding client state.
4. **Commit:** Assigns strictly monotonic revisions `R+1 .. R+k` (one per op), updates `cloud_notebooks.document_head_revision = R + k`, writes a content-free `audit_events` structural summary (if configured for bootstrap/snapshot), and commits atomically.

---

## 6. Cold-Start Hydration, Conflict Resolution & Freshness

### Multi-Device Cold Start
1. Device B (authenticated member) calls `GET /sync/state`, fetches `GET /sync/snapshot` (`snapshotRevision >= 1`), validates `content_sha256` and `valid(snapshot)` locally, then pulls all trailing ops `afterRevision = snapshotRevision`.
2. Replays trailing ops deterministically in memory, verifies `validateNotebookEdges(...)` (acyclic `'data'` graph), then materializes a brand-new local `NotebookV2` + `cloud_links` record in ONE IndexedDB v2 transaction. Existing unrelated local notebooks are never touched.
3. Interrupted downloads write nothing to IndexedDB (all-or-nothing local materialization); interrupted initial bootstrap retries idempotently using the same `clientOpId`.

### Conflict Resolution Matrix (Zero Silent Data Loss)

| Scenario | Deterministic Resolution |
|---|---|
| Independent edits to different cells | Rebase cleanly on top of remote ops and re-push. |
| Same-cell concurrent source edit | Keep remote cell content at its canonical ID and insert an explicit sibling **conflict copy cell** (marked clearly for manual merge); never silently overwrite either author's text. |
| Concurrent edit vs delete of same cell | Preserve the edited cell as a restored/conflict copy so research text is never silently dropped. |
| Concurrent `cell.reorder` | Deterministic merge placing surviving cells in remote order with newly inserted local cells anchored adjacent to their original neighbors, flagging a subtle notice if order diverged. |
| Concurrent `edge.upsert` creating a `'data'` cycle | Reject/quarantine the local cyclic edge with a clear Dependency Inspector conflict warning; remote canonical acyclic DAG stays valid. (`'reference'` cycles remain allowed.) |
| Metadata rename conflict | Surface latest remote title + explicit apply/keep choice (reusing `CLOUD-00C` conflict UX). |

### Execution Freshness (Zero Auto-Execution)
- Every pulled remote `cell.upsert`, `cell.delete`, or `edge.upsert`/`edge.delete` passes through `dependencyGraph.ts` + `cellReadiness.ts` to recompute affected downstream cells and mark them **stale**.
- Sync **never** invokes local Python or Lean execution.
- Device-local execution outputs and run logs remain local-only and are never uploaded in `notebook_operations` or fabricated from another user's session.

---

## 7. Membership, Revocation Timing & Security Threat Model

### Authorization Matrix (`CLOUD-01`)
- `owner` / `editor`: read state/snapshot/ops, bootstrap, push ops.
- `viewer`: read state/snapshot/ops only (`403 FORBIDDEN` on bootstrap/push).
- `non-member` / `revoked`: `404 NOTEBOOK_NOT_FOUND` on every sync route (anti-enumeration).

### Revocation Timing & Copy-Retention Contract (`OQ-SYNC-01`, Ratified: RETAIN LOCAL COPY)
- **In-flight upload before revocation commits:** Whichever transaction acquires `FOR UPDATE` on `cloud_notebooks` first wins; if revocation wins first, the push transaction re-checks `revoked_at IS NULL` under lock and rejects with `404`.
- **Subsequent sync requests & client state transition:** Upon `404`, the client stops all synchronization retries for that cloud notebook immediately and transitions `cloud_links.syncState` to `'revoked'` (pure dormant helper `transitionCloudLinkOnRevocation` in `apps/web/src/storageSyncPrep.ts`), ensuring the user never sees a false Connected or Synced indicator.
- **Local copy retention & research ownership:** Already-downloaded notebook source and any unsent local edits remain intact on the user's device as a local-only copy; the application **must never** delete it automatically and must not affect any unrelated local notebooks. Pending outbox records for the revoked cloud notebook are halted (never retried while revoked).
- **Re-authorization & manual deletion boundaries:** Re-joining the cloud notebook later requires explicit user reconciliation rather than silent overwrite. Optional manual deletion of a retained local copy is **not** authorized by `OQ-SYNC-01` alone.
- **Truthful boundary:** Cloud access revocation revokes future server access only; it must never be represented as guaranteed remote erasure of previously downloaded offline bytes.

### Private Neon Object Storage Strategy (Deferred to `CLOUD-01D`)
- Single private S3-compatible bucket (`notebook-assets`); server-controlled prefixes `notebooks/{notebookId}/snapshots/{revision}.json` and `notebooks/{notebookId}/assets/{assetId}`.
- Zero bucket credentials in `apps/web` or desktop bundles; membership-gated short-lived presigned URLs (`<= 5 min` TTL), mandatory `sha256` digest + `byte_size` bounds (`<= 25 MiB` per asset), immediate denial on membership revocation, and background orphan cleanup for uncommitted uploads.

### Security Threat Model Summary
- **Malicious collaborator injecting XSS/script via Markdown cell:** Rendered solely through `SafeMarkdown` (existing sanitization boundary); zero HTML execution.
- **Malicious collaborator injecting Python/Lean auto-execution:** Impossible — sync never triggers local runtime execution.
- **Privilege escalation / cross-notebook op injection:** `actorUserId` derived exclusively from verified HttpOnly session; `notebookId` authorized inside transaction; `audit_events` strictly content-free (never logs cell source or math formulas).
- **Oversized payload / DoS:** Strict byte caps (`4 MiB` bootstrap, `256 KiB` op batch), rate limiting on `/ops` & `/bootstrap`, exact CSRF `Origin` + allowlisted CORS.

---

## 8. Phased Rollout Gates & Next Milestones

1. **Prerequisites & `CLOUD-01A` Status (2026-11-22):**
   - `OQ-SYNC-01..04`: **APPROVED** (`DEC-023` / `DEC-SYNC-07`).
   - Migration Gate 1 (`0002`): **APPLIED & VERIFIED** on Neon `development`.
   - Migration Gate 2 (`0003`): **APPLIED & VERIFIED** on Neon `development`.
   - `ACCEPTANCE-040` core live two-account ownership/sharing: **VERIFIED** (additional direct live `404`/`403`/fragment-timing/expiry checks listed above remain outstanding).
   - **`CLOUD-01A` (`NEXT-042`):** **IMPLEMENTED** in `apps/server` (`0004_cloud_document_sync.sql`, `cloudDocumentSyncRepository.ts`, `syncHttp.ts`, 4 Next.js route files for all 5 endpoints, isolated API tests in `sync.test.ts`, real disposable PostgreSQL 16 concurrency/rollback/authz tests in `postgres.integration.db.test.ts`), guarded default-off via `CLOUD_DOCUMENT_SYNC_ENABLED=false` (`503 SYNC_NOT_ENABLED`).
   - **Migration Gate 3 (`0004_cloud_document_sync.sql` on live Neon `development`):** **NOT APPLIED & NOT AUTHORIZED YET.** Requires explicit owner authorization after PR review and GitHub Actions `postgres-integration` verification.
2. **`CLOUD-01A` — Durable Sync Foundation (`apps/server`, Implemented in `NEXT-042`):**
   - Migration `apps/server/migrations/0004_cloud_document_sync.sql` (validated locally via `db:migrate -- --dry-run` and executed against disposable PostgreSQL 16 in CI; NOT applied to live Neon).
   - All five HTTP endpoints implemented with CSRF `Origin`, allowlisted CORS, HttpOnly session auth, rate limiting (`SYNC_BOOTSTRAP_RATE_LIMIT`, `SYNC_OPS_PUSH_RATE_LIMIT`), `Cache-Control: no-store`, and `CLOUD_DOCUMENT_SYNC_ENABLED` deployment guard (`503 SYNC_NOT_ENABLED` / `503 SYNC_SCHEMA_NOT_READY`).
   - Parent-first `FOR UPDATE OF n` transaction locking on `cloud_notebooks`, active membership re-check under lock, replay validation against reconstructed baseline + prior ops, full-batch idempotency, `409 PARTIAL_DUPLICATE_BATCH`, `409 SYNC_CONFLICT`, `409 REVISION_OVERFLOW`, and content-free `audit_events` (`document.bootstrapped`, `document.ops_committed`).
   - Zero automatic notebook upload: `apps/web` remains offline-first with IndexedDB v1 untouched until `CLOUD-01B`.
3. **Gate 3 — Controlled Live Neon `development` Migration `0004` (Requires Explicit Owner Authorization):**
   - After PR merge and green CI (`postgres-integration` on real PostgreSQL 16), owner explicitly authorizes applying `0004_cloud_document_sync.sql` to Neon `development` (`neondb`), verifying schema & constraints, and enabling `CLOUD_DOCUMENT_SYNC_ENABLED=true` in development only.
4. **`CLOUD-01B` — Explicit Local Linking & Durable Outbox (`apps/web`, Next Client Milestone):**
   - IndexedDB `research-notebooks` v2 (`cloud_links`, `sync_outbox`), explicit **Enable cloud sync** opt-in UI, atomic multi-store local save + outbox enqueue, idempotent retry, Backup v2 portability tests.
5. **`CLOUD-01C` — Pull, Conflict Preservation, Stale Freshness & Revocation (`apps/web`):**
   - Multi-device cold-start hydration, rebase & conflict-copy UI, DAG cycle quarantine, `cellReadiness.ts` stale propagation with zero auto-execution, and revocation copy-retention UI (`OQ-SYNC-01`).
6. **`CLOUD-01D` — Snapshot Compaction & Private Neon Object Storage:**
   - Periodic compacted snapshots and membership-gated presigned asset uploads/downloads.
