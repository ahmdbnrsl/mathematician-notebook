# CELL-CORE-01A — Four-Cell Domain, Schema v3 & Safe Persistence Contract

**Product:** Sigmath Notebook
**Milestone:** `NEXT-047` (`CELL-CORE-01A`)
**Date:** 2026-11-23
**Status:** Domain, Schema v3 validation/migration, safe IndexedDB v3 persistence, and Backup/Cloud-Sync compatibility gates **IMPLEMENTED** in `apps/web`; interactive Plot, Python, and Lean 4 editors and local runtime execution remain **NOT IMPLEMENTED** (deferred to `CELL-CORE-01B` and subsequent runtime milestones).

---

## 1. Purpose & Product Boundary

This contract establishes the strictly validated local data model for all four Sigmath Notebook cell categories (`DEC-002`):

1. **`markdown`** — Markdown + LaTeX editorial prose (fully operational in editor today).
2. **`plot`** — Declarative mathematical plotting specification (`source` is a mathematical expression, never JavaScript `eval`/`Function`; strict numeric/axis `PlotCellConfig`).
3. **`python`** — Untrusted plain-text Python 3 source (`executionMode: 'manual'` strictly enforced).
4. **`lean`** — Untrusted plain-text Lean 4 source (`executionMode: 'manual'` strictly enforced).

**Non-negotiable safety boundaries:**
- Zero automatic execution on create, load, edit, save, import, or sync.
- Execution outputs (`outputs`, `stdout`, `stderr`, `executionResult`, `proofStatus`), local readiness caches, and credentials/sessions are strictly forbidden inside canonical cell source/config records.
- Unknown cell kinds, arbitrary unvalidated config bags, unsupported `configVersion`, and unsupported future notebook schemas (`schema >= 4`) fail closed.

---

## 2. Independent Version Matrix

Sigmath Notebook maintains **four independent version numbers** (`SIGMATH_STORAGE_VERSIONS` in `apps/web/src/domain/notebookSchema.ts`):

| Version Axis | Current Value | Scope & Compatibility Rule |
|---|---|---|
| **IndexedDB Database Version** | **`3`** (unchanged) | `research-notebooks` object stores: `notebooks`, `cloud_links`, `sync_outbox`, `bootstrap_attempts`. No IndexedDB v4 upgrade was required; preserves full compatibility with `HOST-03A.1` / `HOST-03B` native smoke verification. |
| **Local Notebook Record Schema** | **`1` \| `2` \| `3`** | `1`: legacy Markdown-only (no `edges`). `2`: Markdown-only + persistent `edges`. `3`: four-cell discriminated union (`markdown`, `plot`, `python`, `lean`) + persistent `edges`. Future `schema >= 4` is safely rejected without mutation. |
| **Backup Envelope Version** | **`1` \| `2`** (planned: **`3`**) | Backup v1/v2 import and Backup v2 Markdown-only export (`research-notebooks-backup-v2.json`) remain unchanged. Mixed-cell libraries fail closed via `evaluateBackupExportCompatibility` / `prepareExport` until lossless Backup v3 is designed & approved. |
| **Cloud Sync Protocol / Document** | **`protocolVersion: 1`, `schemaVersion: 2`** | Markdown-only (`CLOUD-01A`/`01B`/`01C`). Mixed-cell notebooks are strictly rejected by `evaluateCloudSyncCompatibility`, `convertLocalNotebookToSharedDocument`, `buildBootstrapSnapshotEnvelope`, and `diffNotebooksToDocumentOperations` without dropping cells or unlinking existing cloud links. |

---

## 3. Discriminated Four-Cell Schema (`apps/web/src/domain/notebookCells.ts`)

Common validated properties on every `NotebookCell`:
- `id`: `/^[A-Za-z0-9_-]{1,128}$/` (unique within notebook; cannot collide with notebook ID or edge IDs).
- `type`: `'markdown' | 'plot' | 'python' | 'lean'`.
- `source`: string up to `100,000` characters, preserved verbatim.
- `order`: contiguous 0-based integer `0..cells.length - 1`.

Type-specific strict schemas (`configVersion: 1`):
- **`MarkdownCell`:** exact keys `['id', 'order', 'source', 'type']` (byte-compatible with legacy `NotebookV1`/`NotebookV2`).
- **`PlotCell`:** exact keys `['config', 'id', 'order', 'source', 'type']`, with `PlotCellConfig` exact keys `['configVersion', 'coordinateSystem', 'samples', 'showGrid', 'variable', 'xLabel', 'xMax', 'xMin', 'yLabel', 'yMax', 'yMin']`:
  - `coordinateSystem`: `'cartesian_2d' | 'parametric_2d' | 'polar_2d'`
  - `variable`: `/^[A-Za-z][A-Za-z0-9_]{0,15}$/`
  - `xMin`, `xMax`: finite numbers (`|v| <= 1e12`), `xMin < xMax`
  - `yMin`, `yMax`: `null` or finite numbers (`|v| <= 1e12`), `yMin < yMax` when both non-null
  - `samples`: integer `16..2000`
  - `xLabel`, `yLabel`: strings up to `120` characters
- **`PythonCell`:** exact keys `['config', 'id', 'order', 'source', 'type']`, with `PythonCellConfig`: `{ configVersion: 1, language: 'python3', executionMode: 'manual' }`.
- **`LeanCell`:** exact keys `['config', 'id', 'order', 'source', 'type']`, with `LeanCellConfig`: `{ configVersion: 1, language: 'lean4', executionMode: 'manual' }`.

---

## 4. Migration, Overwrite Protection & Graph Invariants

- **No silent bulk rewrite on open:** Existing Schema v1/v2 records stay untouched in IndexedDB on open/read.
- **Deterministic, idempotent migration:** `migrateNotebookToV3(record)` converts any validated v1/v2/v3 record to canonical `NotebookV3` without mutating input (`migrateNotebookToV3(migrateNotebookToV3(x))` equals `migrateNotebookToV3(x)`).
- **Lossless v2 projection:** `projectNotebookToV2IfMarkdownOnly(record)` succeeds only when every cell is `'markdown'`; otherwise fails with `MIXED_CELL_TYPES_UNSUPPORTED`.
- **Legacy overwrite guard (`MixedCellOverwriteError`):** `storage.ts:save()` checks the stored IndexedDB record inside its readwrite transaction and aborts with `MixedCellOverwriteError` if a legacy Markdown-only save attempts to overwrite a stored Schema v3 record containing `plot`, `python`, or `lean` cells.
- **Graph invariants preserved:** Directed `'data'` edges remain acyclic across all four cell kinds; `'reference'` edges may be cyclic; `DEC-005` missing-parent `'data'` edges survive parent deletion and `saveNotebookEdges()` preserves `schema: 3` and all cell configs verbatim.

---

## 5. Planned `CELL-CORE-01B` Rollout Boundary

Protected UI Lab files (`apps/web/src/contracts/notebook-view.ts`, `apps/web/src/ui/NotebookWorkspace.tsx`, `apps/web/src/ui/styles/notebook.css`, `tools/ui-lab/baseline.json`) were intentionally **not** edited in `CELL-CORE-01A`.

`CELL-CORE-01B` will own:
1. Co-ordinated UI Lab contract evolution (`notebook-view.ts` / `NotebookWorkspace.tsx`) or an explicit multi-cell editor surface displaying `CELL_KIND_CAPABILITIES` truthfully (zero fake "Run" buttons while runtimes are unintegrated).
2. Editing UX for Plot specification, Python plain-text source, and Lean 4 plain-text source backed by `saveMultiCellNotebook` and `listAllStoredNotebooks`.
3. Lossless Backup v3 envelope specification and implementation for mixed-cell libraries.
4. Separate future specification for multi-cell cloud synchronization (`schemaVersion: 3` server + client parity) once authorized.
