# Persistent Dependency Contract (DATA-01A Design / DATA-01B Target)

**Status:** Proposed contract for engineering approval (design only — **not implemented in DATA-01A**)
**Date:** 2026-11-19
**Related specs & logs:** `PRD.md` (§§6–8, `GR-01`–`GR-07`), `BSD.md`, `TRD.md`, `DEC-004`, `DEC-005`, `LOG-2026-11-19-080` through `LOG-2026-11-19-083`

---

## 1. Decision Summary (Single Recommended Architecture)

Persist explicit notebook dependency and research-reference edges **inline inside each notebook record** under **record schema version `2`** (`schema: 2`) in the existing IndexedDB database (`research-notebooks`, **IndexedDB version `1`**, object store `notebooks`, `keyPath: 'id'`), paired with **backup envelope version `2`** (`version: 2`).

**Why one store with inline `edges` and record-level `schema: 2`:**
- **Atomic cell + edge consistency:** Cells and edges share a single IndexedDB record and a single optimistic-concurrency `revision` lock (`save` / `saveNotebookEdges`). A crash or concurrent tab edit can never leave cells and edges out of sync across multiple object stores.
- **Zero destructive IDB version upgrade:** Keeping `indexedDB.open('research-notebooks', 1)` avoids cross-tab `onblocked` upgrade locks and preserves legacy `schema: 1` records verbatim until explicitly written.
- **Strict notebook isolation:** Every edge lives inside its owning notebook record; cross-notebook references are structurally impossible.
- **Exact CORE-01 / CORE-03A compatibility:** Stored `edges` map 1-to-1 to CORE-03A `SessionEdgeInput` (`{ id, kind, sourceCellId, targetCellId }`) and validate directly through CORE-01 `createGraph`.

---

## 2. Exact Record & Backup Structures

### 2.1 IndexedDB Notebook Records (`research-notebooks` v1, store `notebooks`)

Legacy `schema: 1` records remain readable without mutating storage during reads:

```ts
export type CellV1 = {
  id: string;
  type: 'markdown';
  source: string;
  order: number;
};

export type NotebookV1 = {
  id: string;
  schema: 1;
  title: string;
  created: string;
  updated: string;
  revision: number;
  cells: CellV1[];
};
```

Proposed `schema: 2` record written by DATA-01B:

```ts
export type PersistedEdgeKind = 'data' | 'reference';

export type PersistedEdge = {
  id: string;
  kind: PersistedEdgeKind;
  source: string;
  target: string;
};

export type NotebookV2 = {
  id: string;
  schema: 2;
  title: string;
  created: string;
  updated: string;
  revision: number;
  cells: CellV1[];
  edges: PersistedEdge[];
};

export type StoredNotebookRecord = NotebookV1 | NotebookV2;
```

### 2.2 Backup Envelope (`version: 2`)

```ts
export type BackupEnvelopeV2 = {
  format: 'mathematical-research-notebook-backup';
  version: 2;
  exportedAt: string;
  notebooks: NotebookV2[];
};
```

`prepareImport` accepts both `version: 1` (existing `NotebookV1[]`) and `version: 2` (`NotebookV2[]`). `prepareExport` always writes `version: 2`.

### 2.3 Explicitly Non-Persisted State (Must Never Be Stored)

The following MUST remain strictly in memory and NEVER be written to IndexedDB or backup files:
- Execution statuses (`idle`, `queued`, `running`, `succeeded`, `failed`, `cancelled`, `blocked`)
- Freshness states (`fresh`, `stale`, `missing_dependency`)
- Session `sourceRevision`, `activeRun`, `lastOutcome`, `lastSuccessfulOutcome`, `usedRunIds`
- UI state (`selectedCellId`, inspector open/closed state, transient feedback/errors, unsaved form drafts)

On notebook open or reload, `NotebookSession` hydrates from `(notebook.cells, notebook.edges)` via CORE-03A `createNotebookSession`, starting every live cell honestly unexecuted (`lastOutcome: null`, `freshness: 'stale'` or `'missing_dependency'`).

---

## 3. Validation Rules

Every `NotebookV2` record read from IndexedDB (`valid()`) or parsed in `prepareImport()` MUST satisfy all existing v1 checks **plus**:

1. **Exact object shape (no unknown keys, no prototype pollution):**
   - `NotebookV2` keys: exact sorted set `['cells', 'created', 'edges', 'id', 'revision', 'schema', 'title', 'updated']`.
   - `PersistedEdge` keys: exact sorted set `['id', 'kind', 'source', 'target']`.
   - Plain object prototype check (`Object.getPrototypeOf(x) === Object.prototype`).
2. **Identifiers & types:**
   - `edge.id`, `edge.source`, `edge.target` are non-empty strings matching `/^[A-Za-z0-9_-]{1,128}$/`.
   - `edge.kind` is strictly `'data'` or `'reference'`.
3. **Bounded limits (extending `BACKUP_LIMITS`):**
   - Total UTF-8 backup payload: `<= 8 MiB` (unchanged).
   - Notebooks: `<= 100`, cells per notebook: `<= 1000`, total cells: `<= 5000` (unchanged).
   - Edges per notebook: `<= 5000`; total edges per backup: `<= 25000`.
4. **Uniqueness & isolation:**
   - Within each notebook: all `cell.id` values unique; all `edge.id` values unique; no `edge.id` equals any `cell.id` or `notebook.id`.
   - Within a backup file: all `notebook.id`, `cell.id`, and `edge.id` values globally unique across the file (matching existing v1 duplicate-ID rejection).
   - No duplicate semantic triple `(kind, source, target)` within a notebook.
   - No self-edge (`source === target`).
5. **Graph integrity via CORE-01 `createGraph`:**
   - Every notebook's `(cells, edges)` MUST pass CORE-01 `createGraph({ nodes: cells.map(c => c.id), edges })`.
   - **Cyclic `'data'` graphs among live cells:** rejected (`CYCLE_DETECTED`) — never accepted into storage or import preview.
   - **Missing required parents (`source` absent from `cells`, `target` present in `cells`, `kind === 'data'`):** **explicitly preserved** so `PRD GR-04/GR-05` diagnostics survive reload and backup round-trips.
   - **Missing children (`source` present, `target` absent) and orphaned edges (both absent):** preserved if present (CORE-01 accepts them without blocking parents), or cleaned when explicitly unlinked; never silently reassigned to another cell.
   - **Bidirectional, cyclic, and broken `'reference'` edges:** **explicitly permitted** and preserved without affecting execution ordering or readiness.

---

## 4. Migration & Backward-Compatibility Rules

| Scenario | Required Behavior |
|---|---|
| Existing `schema: 1` notebook in IndexedDB | `list()` normalizes to `NotebookV2` (`schema: 2, edges: []`) in memory **without mutating IndexedDB**. First explicit `save()` or `saveNotebookEdges()` upgrades that record atomically to `schema: 2`. |
| Unsupported/future record (`schema !== 1 && schema !== 2` or malformed) | Left completely untouched in IndexedDB, counted in `list().invalid`, and `prepareExport()` refuses export (exact v1 safety behavior). |
| Legacy `version: 1` backup import | Accepted by `prepareImport()`. Validated under v1 exact-shape rules, normalized in memory to `NotebookV2` with `edges: []`, and committed as fresh copies (`schema: 2, revision: 1`). |
| New `version: 2` backup export | `prepareExport()` reads `list()` (refusing if `invalid > 0`), projects explicit fields to `NotebookV2` (`schema: 2`), sorts notebooks by `id`, preserves cell `order`, sorts `edges` by `id`, and serializes `version: 2`. |
| New `version: 2` backup import (`commitImport`) | Copy-only atomic insert (`store.add`, never `put`). For each notebook copy: allocates new `notebook.id`, builds `cellIdMap` mapping each live `cell.id -> newCellId`, builds per-notebook `missingIdMap` mapping any non-live endpoint ID referenced by retained edges to a fresh UUID (preserving shared missing-parent grouping without colliding with existing live cells), allocates fresh `edge.id` for every edge, re-validates via `createGraph`, and inserts all copies in one `'readwrite'` transaction. |
| Unsupported backup version (`version !== 1 && version !== 2`), malformed JSON, extra keys, cyclic `'data'` graph, or duplicate IDs | Rejected synchronously in `prepareImport()` with explicit `BackupError` message before any IndexedDB transaction starts. |
| Interrupted or failed transaction (`QuotaExceededError`, `AbortError`, tab crash) | IndexedDB transaction aborts atomically. Existing stored notebooks remain untouched; in-memory drafts remain open; `commitImport()` does not consume `ImportPreview` on failure so explicit retry remains possible. |
| Concurrent tab write (`stored.revision !== expectedRevision`) | Transaction aborts with conflict error (`Another tab changed this notebook...`). Neither Markdown edits nor dependency changes silently overwrite the newer tab's state. |

---

## 5. DATA-01B Integration Boundary (Independent Edge Persistence)

To let users link/unlink dependencies independently of unsaved Markdown edits **without** silently committing unsaved Markdown drafts or writing dangling references to unsaved cells:

1. **New atomic storage operation in `apps/web/src/storage.ts`:**
   ```ts
   export async function saveNotebookEdges(
     notebookId: string,
     expectedRevision: number,
     nextEdges: readonly PersistedEdge[],
   ): Promise<{ revision: number; updated: string; edges: PersistedEdge[] }>;
   ```
   - Opens one `'readwrite'` transaction on `'notebooks'`, reads `stored = store.get(notebookId)`.
   - Verifies `stored` is valid (`schema: 1 | 2`) and `stored.revision === expectedRevision`.
   - Validates `nextEdges` against `stored.cells` (no self-edge, no duplicate IDs/triples, acyclic `'data'` via `createGraph`).
   - Writes `{ ...stored, schema: 2, edges: canonicalSortedEdges, revision: stored.revision + 1, updated: now }` — **preserving `stored.title` and `stored.cells` verbatim**.
   - On success, the controller updates only `note.revision`, `note.updated`, and `note.edges` in memory (keeping `dirty` unchanged if Markdown edits were unsaved!), preventing a false optimistic-lock conflict when the user later clicks `Save notebook`.
2. **Unsaved-cell safety rule (key transactional invariant):**
   - If the user inserts a new cell (not yet committed to IndexedDB) or deletes a cell (not yet committed to IndexedDB) and links/unlinks edges involving that cell **before** clicking `Save notebook`:
     - Edge mutations targeting cells absent from `persistedCellIds` MUST NOT be written alone via `saveNotebookEdges` (otherwise reloading before saving Markdown would create bogus missing-parent/missing-child edges for a cell that never existed on disk).
     - Instead, those edges stay in memory with explicit `edgesDirty = true` (shown in the Inspector as `"Pending notebook save"`), and the next explicit `Save notebook` (`save(note)`) persists `title`, `cells`, and `edges` together atomically in one transaction!
   - When both endpoints already exist in `persistedCellIds` (or when removing an existing persisted broken link), `saveNotebookEdges` commits immediately in a single transaction, updating the Inspector status to `"Saved locally"` without touching unsaved Markdown text.
3. **Notebook switch & reload hydration:**
   - Opening a notebook calls `hydrateSessionForNotebook` passing both `notebook.cells` and `notebook.edges` into CORE-03A `createNotebookSession({ cells, edges })`.
   - The session-only disclosure banner in `DependencyInspector.tsx` is then replaced by truthful persistence status (`Saved locally` vs `Pending notebook save` vs `Save failed — retry`), while preserving honest unexecuted readiness (`Not run`, never fabricated `fresh`).

---

## 6. Exact Expected DATA-01B File Changes

1. `apps/web/src/storage.ts` — add `PersistedEdge`, `NotebookV2`, backward-compatible `valid()` + `normalizeNotebook()` for `schema: 1 | 2`, `edges` validation via CORE-01 `createGraph`, `save()` writing `schema: 2`, and transactional `saveNotebookEdges()`.
2. `apps/web/src/application/backup.ts` — support importing `version: 1 | 2`, export `version: 2` with deterministic edge sorting, add `BACKUP_LIMITS` edge caps, and perform copy-on-import `cellIdMap` + `missingIdMap` + fresh `edge.id` remapping.
3. `apps/web/src/application/notebookSessionSync.ts` — hydrate `createNotebookSession({ cells, edges })`, export `extractPersistedEdges(session)`, and track `persistedCellIds` / `edgesDirty` / edge-save error state.
4. `apps/web/src/application/useNotebookController.tsx` — wire `saveNotebookEdges` for committed cells, atomic `save()` for combined cell + edge saves, epoch-guarded async edge writes, and optimistic-lock reconciliation.
5. `apps/web/src/application/DependencyInspector.tsx` — replace session-only disclosure with honest persistence status (`Saved locally` / `Pending notebook save` / error retry) without adding any runtime execution calls.
6. Tests:
   - `apps/web/src/storage.test.ts` — v1 read compatibility, v2 write/reopen, missing-parent persistence, `saveNotebookEdges` without committing unsaved Markdown, concurrent tab lock conflict, cyclic `'data'` rejection.
   - `apps/web/src/application/backup.test.ts` — v1 import upgrade, v2 round-trip with data/reference/missing-parent edges, ID remapping isolation, cyclic/duplicate/oversized edge rejection, atomic rollback.
   - `apps/web/src/application/notebookSessionSync.test.tsx` — hydration with persisted edges, pending-edge tracking for unsaved cells.
   - `apps/web/e2e/inspector.spec.ts` & `apps/web/e2e/backup.spec.ts` — persist links across reload & notebook switch, missing-parent survival across reload, backup export/restore round-trip of dependencies and references.

---

## 7. Explicitly Deferred Beyond DATA-01B

- Local Python / Lean execution and execution-provenance persistence.
- Cloud synchronization (`apps/server`, Neon PostgreSQL / Neon Object Storage migrations).
- Additional cell types (`python`, `lean`, `plot`) and Canvas view coordinates.
- UI Lab synchronized presentation changes (none required for DATA-01B).
