# CLOUD-01 — Offline-First Notebook Document Synchronization Implementation Plan

**Status:** Implementation-ready design & engineering plan (**not implemented in CLOUD-00D**; no document sync endpoints or client sync runtime added yet)
**Date:** 2026-11-21
**Depends on:** `CLOUD-00B` (merged & live-verified), `CLOUD-00C` (merged; migration `0002` pending Gate 1), `CLOUD-00D` (implemented; migration `0003` pending Gate 2), `BSD.md`, `PERSISTENT-DEPENDENCY-CONTRACT.md`

---

## 1. Non-Negotiable Architecture Boundaries

1. **Offline-first local authority:** Local IndexedDB notebooks remain fully editable and executable offline on the user's device. Signing in never uploads local notebooks automatically.
2. **Explicit local-to-cloud linking:** A local notebook becomes cloud-synced only when the authenticated user explicitly chooses **Enable cloud sync** (creating or binding a `cloud_notebooks.id` UUID). Unlinked local notebooks stay strictly local.
3. **No auto-execution on sync:** Pulling remote cell updates, dependency edges, or snapshots must **never** trigger automatic Python or Lean execution. Synced upstream edits mark downstream execution cells **stale** only; execution remains manual by default.
4. **Execution outputs remain per-user / local by default:** Shared notebook source documents (markdown, code, Lean cells, dependency/reference edges, metadata) sync through Neon PostgreSQL; per-user execution logs and local runtime state stay distinct from shared source cells.
5. **Membership enforcement:** Every sync read requires active `viewer+` membership (`404` for non-members); every sync write requires active `editor+` membership (`403` for viewers, `404` for non-members). Revoking membership immediately blocks further push/pull requests.

---

## 2. Stable Identifiers & Data Model

- **Notebook ID:** Stable UUID (`cloud_notebooks.id`) linked explicitly via optional `cloudLink: { notebookId, linkedAt, lastSyncedRevision }` stored in local IndexedDB metadata (never overwriting local-only IDs silently).
- **Cell & Edge IDs:** Existing stable UUIDs from Schema v2 (`PERSISTENT-DEPENDENCY-CONTRACT.md`) for cells, data dependency edges (`kind: 'data'`), and research reference edges (`kind: 'reference'`).
- **Monotonic Document Revisions:** `cloud_notebooks.document_head_revision` (already reserved as `INTEGER DEFAULT 0` in migration `0002`) advances atomically on each accepted operation batch.

---

## 3. Planned PostgreSQL Schema Additions (Future Migration `0004_cloud_document_sync.sql`)

1. **`notebook_operations` (append-only op log):**
   - `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`
   - `revision INTEGER NOT NULL CHECK (revision >= 1)`
   - `client_op_id TEXT NOT NULL` (idempotency deduplication per `(notebook_id, actor_user_id, client_op_id)`)
   - `actor_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `op_type TEXT NOT NULL` (`cell.upsert`, `cell.delete`, `cell.reorder`, `edge.upsert`, `edge.delete`, `notebook.meta_update`)
   - `payload JSONB NOT NULL` (schema-validated, size-bounded; excludes local execution outputs)
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `PRIMARY KEY (notebook_id, revision)`
2. **`notebook_snapshots` (periodic compacted checkpoints):**
   - `id UUID PRIMARY KEY`, `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`
   - `revision INTEGER NOT NULL`, `schema_version INTEGER NOT NULL DEFAULT 2`
   - `document_json JSONB NOT NULL` (or encrypted/compressed Neon Object Storage key for large snapshots)
   - `created_by_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
3. **`notebook_assets` (future Neon Object Storage metadata):**
   - `id UUID PRIMARY KEY`, `notebook_id UUID NOT NULL`, `object_key TEXT NOT NULL UNIQUE`, `sha256 TEXT NOT NULL`, `byte_size BIGINT NOT NULL`, `mime_type TEXT NOT NULL`, `uploaded_by_user_id UUID NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.

---

## 4. Operation Revision Protocol & Conflict-Safe Push / Pull

### API Surface (`apps/server`)

| Endpoint | Role | Purpose |
|---|---|---|
| `GET /api/v1/notebooks/:id/sync/state` | `viewer+` | Returns `documentHeadRevision`, latest snapshot revision, and access role. |
| `GET /api/v1/notebooks/:id/ops?afterRevision=N&limit=100` | `viewer+` | Pulls ordered operations `revision > N` (or latest snapshot + delta ops for fresh devices). |
| `POST /api/v1/notebooks/:id/ops` | `editor+` | Pushes a bounded batch `{ baseRevision, clientOps[] }` with idempotent `clientOpId` keys inside one PostgreSQL `FOR UPDATE` transaction on `cloud_notebooks`. |
| `POST /api/v1/notebooks/:id/assets/presign` | `editor+` (upload) / `viewer+` (download) | Short-lived presigned URLs for private Neon Object Storage assets (no bucket credentials in client). |

### Conflict Strategy (Deterministic & Data-Loss-Free)

1. **Fast-path push:** If `baseRevision === current document_head_revision`, server appends ops sequentially, increments `document_head_revision`, and returns `{ newRevision, acceptedOpIds }`.
2. **Concurrent divergence (`409 SYNC_CONFLICT`):** Server returns missing remote ops (`revision > baseRevision`) without discarding the client's outbox.
3. **Client rebase & merge:**
   - Cell-level non-overlapping edits (different cells or independent reference edges) rebase cleanly on top of remote ops.
   - Same-cell concurrent text/code edits preserve **both** versions via an explicit conflict copy cell or inline merge prompt (never silent overwrite).
   - Data dependency edge merges re-run `dependencyGraph.ts` cycle detection; any edge that would introduce a cycle is quarantined as a conflict notice instead of corrupting the DAG.
   - Every pulled upstream cell edit marks affected downstream cells **stale** via `cellReadiness.ts` without executing code.

---

## 5. Offline Outbox & Multi-Device Recovery

- **IndexedDB Sync Outbox (`apps/web`):** Each linked notebook maintains a durable local outbox queue (`pendingOps[]`, `lastSyncedRevision`, `syncStatus: 'idle' | 'syncing' | 'offline' | 'conflict' | 'error'`).
- **Retry & idempotency:** Re-submitting an outbox batch after a network drop uses stable `clientOpId` keys so the server deduplicates already-committed ops cleanly.
- **Multi-device cold start:** A signed-in user opening a linked/shared notebook on a second Windows machine pulls the latest `notebook_snapshots` checkpoint plus any trailing `notebook_operations`, hydrates a local IndexedDB copy, and marks all code/Lean cells as unexecuted/ready-to-run manually.
- **Revoked access handling:** If a member is revoked (`404` on pull/push), the client immediately stops syncing that notebook and preserves the user's existing local copy as an unlinked read-only/local archive if requested, without silently deleting unrelated local notebooks.

---

## 6. Security & Rollout Gates

- Strict `Origin` CSRF checks, exact CORS allowlist, per-request byte caps, and rate limiting on `/ops` and `/assets/presign`.
- `audit_events` logs structural sync/snapshot/asset events only (revisions, op counts, byte sizes — **never** cell text, formulas, or research content).
- Rollout sequence:
  1. **Gate 1 & Gate 2:** Owner approves and applies migrations `0002` and `0003` on Neon `development`.
  2. **CLOUD-01A:** Schema `0004` + `/ops` push/pull + explicit local-to-cloud linking + offline outbox + stale-marking on pull.
  3. **CLOUD-01B:** Periodic snapshots, conflict resolution UI, and private Neon Object Storage presigned assets.
