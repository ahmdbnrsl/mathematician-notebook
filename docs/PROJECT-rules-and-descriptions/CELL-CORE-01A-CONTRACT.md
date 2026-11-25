# CELL-CORE-01A / 01B / PLOT-01 — Four-Cell Domain, Schema v3, Editor Integration, Backup v3 & Interactive Cartesian 2D Plot Contract

**Product:** Sigmath Notebook
**Milestones:** `NEXT-047` (`CELL-CORE-01A`, merged), `NEXT-048` (`CELL-CORE-01B`, merged at `c0e3f4b`), & `NEXT-049` (`PLOT-01`, implemented on `feature/next-049-plot-01`)
**Date:** 2026-11-24
**Status:**
- **`CELL-CORE-01A` & `CELL-CORE-01B`:** Four-cell domain, Schema v3 validation/migration, safe IndexedDB v3 persistence, four-cell editor UI, lossless Backup v3 (`research-notebooks-backup-v3.json`), and Notebook Settings Cloud Sync mixed-cell gating **IMPLEMENTED & MERGED**.
- **`PLOT-01`:** Safe bounded mathematical AST parser/evaluator (`apps/web/src/domain/plotMath.ts`), interactive responsive SVG Cartesian 2D renderer with axes, ticks, optional grid, axis labels, transient pan/zoom/reset, discontinuity/asymptote segmentation (`1/x`, `tan(x)`), and accessible Sigmath design-system `Show grid` switch **IMPLEMENTED & VERIFIED** in `apps/web`.
- **Deferred (NOT implemented):** `parametric_2d` and `polar_2d` plot renderers (preserved untouched with explicit `"Renderer for this coordinate system is not yet available"` notice), local CPython execution, local Lean 4 proof checking, and multi-cell cloud synchronization (`schemaVersion: 3`).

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

**`PLOT-01` Delivered Integration (`NEXT-049`, `feature/next-049-plot-01`):**
5. **Safe Mathematical Expression Engine (`apps/web/src/domain/plotMath.ts`):** Hand-written tokenizer + recursive-descent AST parser and bounded evaluator supporting numeric/decimal/scientific literals, configured independent variable (`x` or custom), parentheses, `+`, `-`, `*`, `/`, `^` (with standard math precedence: `-x^2 = -(x^2)`, right-associative `^`, `2^-3 = 0.125`), functions `sin`, `cos`, `tan`, `sqrt`, `abs`, `exp`, `log`, constants `pi` and `e`, and hard bounds (`maxExpressionLength: 2000`, `maxTokens: 512`, `maxAstDepth: 32`, `maxAstNodes: 256`, `maxEvalOpsPerPoint: 512`, `samples: 16..2000`). Zero `eval`, `Function`, dynamic imports, or arbitrary JS. Includes robust auto-Y scaling and two-stage discontinuity/asymptote segmentation preventing false vertical chords across poles (`1/x`, `tan(x)`).
6. **Interactive Cartesian 2D SVG Renderer & UI Refinement (`InteractivePlotCanvas.tsx`, `interactivePlot.css`, `NotebookWorkspace.tsx`, `notebook-view.ts`, `notebook.css`):** Responsive ResizeObserver-driven SVG plot with axes, nice ticks, optional grid, axis labels, transient drag-pan / wheel & button zoom / Reset viewport (never mutating persisted `PlotCellConfig`), keyboard navigation, light & dark themes, explicit empty/invalid/out-of-domain states, and an accessible Sigmath design-system `Show grid` toggle switch (`role="switch"`). Controlled UI Lab baseline refreshed via `node tools/ui-lab/bootstrap.mjs --refresh-baseline`.

**`PYTHON-EXEC-02A` + `PYTHON-EXEC-02B` Delivered & Real Windows Integrated (`PR #60` + `NEXT-050`, `feature/next-050-python-exec-02b-editor`):**
7. **Closure-Scoped Local Execution Transport & Reconciled Native Protocol v1 Client (`agentClient.ts`, `AgentConnectionControls.tsx`, `pythonExecutionClient.ts`):** Added an opt-in closure-scoped `AuthorizedExecutionTransport` (`getExecutionTransport()`) on `createAgentClient` that keeps `X-Session-Capability` inside closure memory (never exposed to React state or presentation props), preserves the authenticated session across routine 10-second `/probe` keepalives, enforces exact same-origin (`http://127.0.0.1:5173`), allowlisted `/host/execution/*` paths, `credentials: 'omit'`, `redirect: 'error'`, and the native `819,200`-byte serialized execution response cap while preserving diagnostic `MAX_BODY_BYTES = 4096` and `validateStatus()` (`['probe', 'status']`) unchanged. Reconciled strict Protocol v1 validators with Astra's authoritative `transport.rs`: exact 3-key capabilities (`{ version: 1, host_epoch (32 lowercase hex), python_available }`), ordinary diagnostic host `400 invalid_request` / `404` classification, HTTP `202` prepare with exact 8-key active records, HTTP `200` status/cancel with exact 16-key terminal records (`reason`, validated `runtime` object or `null`, `duration_ms` total including review, unsigned 32-bit `exit_code` or `null`, `stdout`/`stderr` `<= 65,536` raw bytes each, nullable `cleanup_confirmed`/`pipes_closed`), `review_expired` terminal cancellation, and all 13 native `{ version: 1, code }` error mappings.
8. **Transient Python Cell Execution UI, Stale-Result Protection & Real Windows Acceptance (`usePythonExecution.ts`, `PythonCellExecutionPanel.tsx`, `pythonExecution.css`, `notebook-view.ts`, `NotebookWorkspace.tsx`, `main.tsx`):** Added manual-only `Run` / `Cancel`, honest runtime readiness badges, lifecycle indicators, untrusted plain-text `stdout`/`stderr` panels (`UTF-8 plain text` / `Binary (hex)`), Copy/Collapse/Clear, exit code, total duration (`total (incl. review)`), validated runtime identity, cleanup/pipe closure indicators, 7-rule eligibility guards (saved local unlinked standalone Python cell `<= 8,192` UTF-8 bytes, single global active run), and deterministic `Stale result` warnings. Verified end-to-end on Windows x64 against Astra's real compiled `sigmath-python-host.exe` (managed CPython `3.13.18+20261026` returning `30\r\n`, exit `0`, cleanup & pipes confirmed, plus decline, real exception, cancellation, 5-second timeout, stale edit, zero IndexedDB/Backup v3 persistence, switch/delete isolation, and host disconnect) and ordinary diagnostic `notebook-local-agent.exe` (`Diagnostic-only host`, `Run` disabled). Outputs remain 100% transient in memory. Lean 4 remains explicitly non-executing with zero Run buttons. Controlled UI Lab baseline refreshed via `node tools/ui-lab/bootstrap.mjs --refresh-baseline`.

**`LEAN-EXEC-01A` + `LEAN-EXEC-01B` Delivered & Real Windows Integrated (`PR #62` + `NEXT-051`, `feature/next-051-lean-exec-01b-editor` — Live-Verified `18/18` Against Compiled `sigmath-python-host.exe` & `notebook-local-agent.exe`):**
9. **Extended Local Execution Transport, Lean Protocol v1 Client & Shared Admission (`agentClient.ts`, `leanExecutionClient.ts`, `executionAdmission.ts`, `usePythonExecution.ts`, `useLeanExecution.ts`):** Extended `ALLOWED_EXECUTION_PATHS` strictly to the four approved `/host/execution/lean/{capabilities,prepare,status,cancel}` routes without weakening diagnostic or Python validation. Reconciled and live-verified against Astra's merged `PR #62` (`35056f5`): exact 3-key `{ version: 1, host_epoch, lean_available }`, 8-key active / 16-key terminal records, `Lean 4.35.0+eb6cafb7290e8bd5f2937522d8d804f58f02bafc (x86_64-w64-windows-gnu)`, `--json` warning/error JSONL with Unicode scalar column bounds, cross-language mismatch rejection, `819,200`-B response cap, and `400 invalid_request` diagnostic-only classification. Added synchronous ref-backed `useSharedExecutionSlot()` coordinating single-slot Python/Lean frontend admission (retaining slot lock even if an active cell is deleted until the native host confirms termination) while preserving the 10-second `/probe` keepalive lifecycle fix.
10. **Manual Lean Cell Toolbar, Honest Diagnostics UI & Reproducible Live Acceptance (`LeanCellExecutionPanel.tsx`, `leanExecution.css`, `notebook-view.ts`, `NotebookWorkspace.tsx`, `main.tsx`, `apps/web/scripts/live-lean-acceptance.mjs`):** Added `Check Proof`, `Cancel`, readiness/lifecycle pills, honest mathematical status labels (`Accepted by Lean`, `Accepted with warnings`, `Lean error`), explicit non-certification disclaimer (never claiming certified theorem validity or axiom auditing), defensive `--json` JSONL parser with source line/column bounds validation and safe raw plain-text/hex fallback, `Stale result` banner, Copy/Raw/Collapse/Clear controls, and 100% transient in-memory isolation (zero IndexedDB/Backup/Cloud persistence). Verified end-to-end on Windows x64 (`18/18` live checks PASS via opt-in `SIGMATH_LIVE_LEAN_ACCEPTANCE=1 node apps/web/scripts/live-lean-acceptance.mjs`, covering `modus_ponens`, invalid/syntax/missing-import errors, `sorry`/`admit` warnings, custom axiom non-certification, stale on edit, decline, `watchLean` cancel, 10s wall deadline surviving `/probe`, CPython `30\r\n` regression, bidirectional shared admission + active-cell deletion lock, persistence audit, host disconnect, and ordinary diagnostic-only host). Controlled UI Lab baseline refreshed via `node tools/ui-lab/bootstrap.mjs --refresh-baseline`.

**Explicitly deferred / gated beyond `LEAN-EXEC-01`:**
- `parametric_2d` and `polar_2d` plot renderers (configs preserved untouched with explicit `"Renderer for this coordinate system is not yet available"` notice)
- Mathlib, Lean interactive Infoview, persistent Lean sessions, theorem-level proof certification, hostile-code sandboxing, and dependency-scheduled Python/Lean execution
- Multi-cell cloud synchronization (`schemaVersion: 3` server + client parity) and `CLOUD-01C Phase 2B` merge-apply/rebase.
