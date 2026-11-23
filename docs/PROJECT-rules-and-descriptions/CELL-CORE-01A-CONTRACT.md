# CELL-CORE-01A / 01B — Four-Cell Domain, Schema v3, Editor Integration & Lossless Backup v3 Contract

**Product:** Sigmath Notebook
**Milestones:** `NEXT-047` (`CELL-CORE-01A`, merged) & `NEXT-048` (`CELL-CORE-01B`, implemented on `feature/next-048-multicell-editor-backup-v3`)
**Date:** 2026-11-24
**Status:**
- **`CELL-CORE-01A`:** Domain, Schema v3 validation/migration, safe IndexedDB v3 persistence, and Backup/Cloud-Sync compatibility gates **IMPLEMENTED & MERGED**.
- **`CELL-CORE-01B`:** Four-cell editor creation/editing/reordering/deletion (`markdown`, `plot`, `python`, `lean`), lossless Backup v3 (`research-notebooks-backup-v3.json`), Notebook Settings Cloud Sync mixed-cell gating, and controlled UI Lab baseline refresh **IMPLEMENTED & VERIFIED** in `apps/web`.
- **Deferred (NOT implemented):** Interactive plot rendering (`PLOT-01`), local CPython execution, local Lean 4 proof checking, and multi-cell cloud synchronization (`schemaVersion: 3`).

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
| **Backup Envelope Version** | **`1` \| `2` \| `3`** | Backup v1/v2 import and Markdown-only Backup v2 export (`research-notebooks-backup-v2.json`) remain unchanged. Lossless Backup v3 (`version: 3`, filename `research-notebooks-backup-v3.json`) exports and imports all four cell kinds, validated `PlotCellConfig`/`PythonCellConfig`/`LeanCellConfig`, cell order, live edges, and missing-parent equivalence groups with fresh ID remapping and duplicate detection distinguishing cell kinds & configs. |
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

## 5. `CELL-CORE-01B` Delivered Integration (`NEXT-048`) & Remaining Deferred Scope

`CELL-CORE-01B` (`NEXT-048`, `feature/next-048-multicell-editor-backup-v3`) completed the four-cell UI & Backup v3 integration:

1. **Controlled UI Lab contract & workspace integration:** Extended `apps/web/src/contracts/notebook-view.ts` (self-contained optional `CellViewKind`, `PlotConfigView`, `PlotConfigPatch`, `reorder`, `updatePlotConfig`), `apps/web/src/ui/NotebookWorkspace.tsx`, and `apps/web/src/ui/styles/notebook.css` to create, edit, reorder (`↑`/`↓`), and delete all four cell kinds while preserving all existing Markdown + LaTeX UX/selectors verbatim and displaying truthful unavailable states (`Plot renderer not yet available`, `Python runtime not connected`, `Lean proof checker not connected`) with zero Run buttons and zero code execution. Refreshed `tools/ui-lab/baseline.json` via `node tools/ui-lab/bootstrap.mjs --refresh-baseline`.
2. **Controller & multi-cell persistence:** Wired `useNotebookController.tsx` to `listAllStoredNotebooks`, `normalizeEditableNotebook`, `saveMultiCellNotebook`, and `applySessionCellReordered` while preserving Schema v2 for Markdown-only notebooks, `MixedCellOverwriteError` protection, and multi-tab optimistic concurrency.
3. **Lossless Backup v3:** Added `prepareExportV3`, `prepareSmartExport`, `BACKUP_V3_FILENAME = 'research-notebooks-backup-v3.json'`, `insertMultiCellCopies`, and Backup v1/v2/v3 import preview & selective commit preserving all four cell kinds, validated configs, cell order, edges, and missing-parent equivalence groups with fresh ID remapping.
4. **Notebook Settings Cloud Sync mixed-cell gate:** Exposed `evaluateCloudSyncCompatibility` through `useCloudDocumentSync.ts` and `NotebookSettingsView.tsx` to display a clear compatibility notice, refuse partial Markdown-only uploads, and preserve existing `cloud_links` and `sync_outbox` without auto-unlinking.

**Explicitly deferred beyond `CELL-CORE-01B`:**
- Interactive mathematical plot rendering (`PLOT-01`)
- Local CPython execution and local Lean 4 proof checking (Astra-owned runtime supervision)
- Multi-cell cloud synchronization (`schemaVersion: 3` server + client parity) and `CLOUD-01C Phase 2B` merge-apply/rebase.
