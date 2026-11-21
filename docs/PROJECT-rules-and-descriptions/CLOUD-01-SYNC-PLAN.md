# CLOUD-01 — Offline-First Notebook Document Synchronization Architecture & Implementation Plan

**Status:** Implementation-ready architecture & validation contract (**PLANNING ONLY — NOT implemented in CLOUD-00D or NEXT-035**; no migration `0004`, no `/ops` routes, no client sync runtime, and no local content uploads exist yet)
**Date:** 2026-11-21 (revised in `NEXT-035` after codebase audit against `apps/web/src/storage.ts`, `apps/web/src/application/backup.ts`, and `apps/server/migrations/0001–0003`)
**Depends on:** `CLOUD-00B` (merged & live-verified), `CLOUD-00C` (merged; Migration Gate 1 `0002` pending owner approval), `CLOUD-00D` (merged; Migration Gate 2 `0003` pending owner approval), `CLOUD-DB-01` (CI disposable Postgres suite), `BSD.md`, `PERSISTENT-DEPENDENCY-CONTRACT.md`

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

### Unresolved Owner Decisions Required Before `CLOUD-01A` Implementation
- **OQ-SYNC-01 (Post-revocation local copy policy):** When a collaborator's cloud membership is revoked, should the client automatically retain their last synced local copy as an unlinked local archive (recommended, truthful offline-first behavior) or offer an explicit user button to remove the local copy? *(Note: software cannot cryptographically guarantee deletion of already-downloaded offline bytes.)*
- **OQ-SYNC-02 (Maximum single-notebook document & operation payload budget):** Confirm initial limits (recommended: `4 MiB` max baseline snapshot, `256 KiB` max per `POST /ops` batch, `100` max ops per batch, `5000` max edges per notebook matching `STORAGE_LIMITS`).
- **OQ-SYNC-03 (`document_head_revision` integer width):** Confirm whether `INTEGER` (max `2,147,483,647` ops per notebook, already in migration `0002`) is sufficient for `CLOUD-01A`, or whether `0004` should widen `document_head_revision` to `BIGINT`.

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

## 4. Proposed PostgreSQL Schema (`0004_cloud_document_sync.sql` — NOT Created Yet)

1. **`notebook_snapshots`:**
   - `id UUID PRIMARY KEY`
   - `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`
   - `revision INTEGER NOT NULL CHECK (revision >= 1)`
   - `schema_version INTEGER NOT NULL DEFAULT 2 CHECK (schema_version >= 2)`
   - `content_sha256 TEXT NOT NULL CHECK (char_length(content_sha256) = 64)`
   - `byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 4194304)`
   - `document_json JSONB` (nullable once `CLOUD-01D` offloads large snapshots to `object_key`)
   - `object_key TEXT` (deferred to `CLOUD-01D`, mutually exclusive with inline `document_json`)
   - `created_by_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `UNIQUE (notebook_id, revision)`
2. **`notebook_operations` (append-only operation log):**
   - `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`
   - `revision INTEGER NOT NULL CHECK (revision >= 1)`
   - `client_op_id TEXT NOT NULL CHECK (char_length(client_op_id) BETWEEN 8 AND 128)`
   - `actor_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `op_type TEXT NOT NULL CHECK (op_type IN ('document.bootstrap', 'cell.upsert', 'cell.delete', 'cell.reorder', 'edge.upsert', 'edge.delete', 'notebook.meta_update'))`
   - `payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object')`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `PRIMARY KEY (notebook_id, revision)`
   - `UNIQUE (notebook_id, actor_user_id, client_op_id)`
3. **`notebook_assets` (deferred to `CLOUD-01D`):**
   - `id UUID PRIMARY KEY`, `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`, `object_key TEXT NOT NULL UNIQUE`, `sha256 TEXT NOT NULL`, `byte_size BIGINT NOT NULL`, `mime_type TEXT NOT NULL`, `uploaded_by_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.

---

## 5. Operation Envelope & Atomic Revision Protocol

### Versioned Operation Envelope
```json
{
  "protocolVersion": 1,
  "schemaVersion": 2,
  "clientOpId": "uuid-v4",
  "opType": "cell.upsert | cell.delete | cell.reorder | edge.upsert | edge.delete | notebook.meta_update | document.bootstrap",
  "payload": {}
}
```
- **Supported operation semantics:**
  - `document.bootstrap`: Allowed ONLY when `document_head_revision = 0`; atomically writes the validated baseline `notebook_snapshots` (`revision = 1`) and `notebook_operations` (`revision = 1`, `op_type = 'document.bootstrap'`).
  - `cell.upsert`: `{ cellId, cellType: 'markdown', source, insertAfterCellId? }` (future `plot`/`python`/`lean` types gated by explicit schema capability negotiation; execution outputs are **strictly forbidden** in `payload`).
  - `cell.delete`: `{ cellId }` (deletes cell only; never silently deletes downstream dependent cells — preserves missing-parent edges per DEC-005).
  - `cell.reorder`: `{ orderedCellIds: string[] }` (explicit full cell-ID permutation; detects concurrent insert/delete set mismatch cleanly instead of corrupting integer indices).
  - `edge.upsert`: `{ edgeId, kind: 'data' | 'reference', sourceCellId, targetCellId }` (server & client validate acyclic `'data'` graph invariant; `'reference'` edges may be bidirectional/cyclic).
  - `edge.delete`: `{ edgeId }`.
  - `notebook.meta_update`: `{ title }` (updates title consistently with `validateNotebookTitle`, incrementing `metadata_revision` and recording structural revision only in `audit_events`).

### API Contracts (`apps/server` — Planned)

| Endpoint | Role | Behavior |
|---|---|---|
| `GET /api/v1/notebooks/:id/sync/state` | `viewer+` (`404` non-member) | Returns `{ documentHeadRevision, latestSnapshotRevision, metadataRevision, accessRole }`. |
| `POST /api/v1/notebooks/:id/sync/bootstrap` | `editor+` (`403` viewer, `404` non-member) | Idempotently commits `revision = 1` baseline snapshot when `document_head_revision === 0`. |
| `GET /api/v1/notebooks/:id/sync/snapshot` | `viewer+` | Returns latest baseline/compacted snapshot + `snapshotRevision` for cold-start hydration. |
| `GET /api/v1/notebooks/:id/ops?afterRevision=N&limit=100` | `viewer+` | Pulls ordered ops `revision > N` (bounded page size `1..100`). |
| `POST /api/v1/notebooks/:id/ops` | `editor+` | Pushes `{ baseRevision, ops[] }` inside one `FOR UPDATE` transaction on `cloud_notebooks`. |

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

### Revocation Timing Semantics
- **In-flight upload before revocation commits:** Whichever transaction acquires `FOR UPDATE` on `cloud_notebooks` first wins; if revocation wins first, the push transaction re-checks `revoked_at IS NULL` under lock and rejects with `404`.
- **Queued local outbox after revocation:** Next push receives `404` -> client stops retrying immediately, transitions `cloud_links.syncState = 'revoked'`, and preserves the already-downloaded local notebook on device as an unlinked local copy (subject to `OQ-SYNC-01`) without touching any other local notebooks.
- **Truthful boundary:** Offline copies already persisted in the user's browser IndexedDB cannot be remotely erased after revocation.

### Private Neon Object Storage Strategy (Deferred to `CLOUD-01D`)
- Single private S3-compatible bucket (`notebook-assets`); server-controlled prefixes `notebooks/{notebookId}/snapshots/{revision}.json` and `notebooks/{notebookId}/assets/{assetId}`.
- Zero bucket credentials in `apps/web` or desktop bundles; membership-gated short-lived presigned URLs (`<= 5 min` TTL), mandatory `sha256` digest + `byte_size` bounds (`<= 25 MiB` per asset), immediate denial on membership revocation, and background orphan cleanup for uncommitted uploads.

### Security Threat Model Summary
- **Malicious collaborator injecting XSS/script via Markdown cell:** Rendered solely through `SafeMarkdown` (existing sanitization boundary); zero HTML execution.
- **Malicious collaborator injecting Python/Lean auto-execution:** Impossible — sync never triggers local runtime execution.
- **Privilege escalation / cross-notebook op injection:** `actorUserId` derived exclusively from verified HttpOnly session; `notebookId` authorized inside transaction; `audit_events` strictly content-free (never logs cell source or math formulas).
- **Oversized payload / DoS:** Strict byte caps (`4 MiB` bootstrap, `256 KiB` op batch), rate limiting on `/ops` & `/bootstrap`, exact CSRF `Origin` + allowlisted CORS.

---

## 8. Phased Rollout Gates & `CLOUD-01A` Definition of Done

1. **Prerequisites (Owner-Authorized):** Migration Gate 1 (`0002`) and Migration Gate 2 (`0003`) applied and live-verified on `mathematician-notebook / development`; `OQ-SYNC-01..03` resolved.
2. **`CLOUD-01A` — Durable Sync Foundation (`apps/server`):**
   - Migration `0004_cloud_document_sync.sql` (`notebook_snapshots`, `notebook_operations`).
   - `/sync/state`, `/sync/bootstrap` (mandatory rev 1 snapshot), `/sync/snapshot`, `/ops` (`GET`/`POST`) with canonical parent-first locking, idempotency, conflict return, and cycle validation.
   - Isolated unit tests + real disposable PostgreSQL integration & concurrency tests (`CLOUD-DB-01` harness).
   - **Definition of Done (`CLOUD-01A`):** All unit, real-PostgreSQL concurrency/rollback, anti-enumeration, and content-free audit tests pass in CI; zero local notebooks auto-uploaded; migration `0004` dry-run validated and gated on explicit owner approval.
3. **`CLOUD-01B` — Explicit Local Linking & Durable Outbox (`apps/web`):**
   - IndexedDB `research-notebooks` v2 (`cloud_links`, `sync_outbox`), explicit **Enable cloud sync** opt-in UI, atomic multi-store local save + outbox enqueue, idempotent retry, Backup v2 portability tests.
4. **`CLOUD-01C` — Pull, Conflict Preservation, Stale Freshness & Revocation (`apps/web`):**
   - Multi-device cold-start hydration, rebase & conflict-copy UI, DAG cycle quarantine, `cellReadiness.ts` stale propagation with zero auto-execution, and revocation state handling.
5. **`CLOUD-01D` — Snapshot Compaction & Private Neon Object Storage:**
   - Periodic compacted snapshots and membership-gated presigned asset uploads/downloads.
