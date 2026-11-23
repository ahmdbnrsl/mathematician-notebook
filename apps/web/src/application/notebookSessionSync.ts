/**
 * Pure, immutable session synchronization adapter for the React notebook application.
 *
 * Bridges the active persistent `Notebook` lifecycle (open, create, switch, insert,
 * delete, edit, save, and independent edge save) with the pure in-memory CORE-03A
 * `NotebookSession` without altering CORE-01/CORE-02 domain semantics or UI Lab contracts.
 *
 * Persisted data/reference edges hydrate cleanly on open and reload, while execution
 * status, freshness, and run history remain strictly in memory (never fabricated).
 */

import {
  sortEdges,
  type AnyStoredNotebookRecord,
  type EditableNotebook,
  type NotebookCell,
  type PersistedEdge,
} from '../storage';
import type { NodeId } from '../domain/dependencyGraph';
import type { ExecutionBlockingReason } from '../domain/cellReadiness';
import {
  addSessionCell,
  createEmptyNotebookSession,
  createNotebookSession,
  editSessionCell,
  getSessionReadModel,
  getValidExecutionOrder,
  linkDataDependency,
  linkReference,
  removeSessionCell,
  reorderSessionCell,
  unlinkDataDependency,
  unlinkReference,
  type CellReadModel,
  type ExecutionOrderReadModel,
  type NotebookSession,
  type NotebookSessionReadModel,
  type SessionError,
  type SessionResult,
} from './notebookSessionBridge';

/** Honest persistence state for dependency and research-reference relationships. */
export type EdgePersistenceStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'pending_notebook_save'; readonly reason: string }
  | { readonly kind: 'failed'; readonly message: string; readonly conflict: boolean };

/** Informational or error feedback surfaced by inspector operations. */
export interface SessionInspectorFeedback {
  readonly kind: 'info' | 'error';
  readonly message: string;
  readonly code?: SessionError['code'];
}

/** Immutable state synchronizing the open notebook with a `NotebookSession`. */
export interface NotebookSessionSyncState {
  readonly notebookId: string | null;
  /** Monotonic token incremented whenever the active notebook context changes or resets. */
  readonly epoch: number;
  /** Whether the active notebook has a committed record in IndexedDB (`revision > 0`). */
  readonly hasPersistedNotebook: boolean;
  /** Ordered cell IDs last confirmed persisted in IndexedDB for this notebook. */
  readonly persistedCellIds: readonly string[];
  /** Canonical sorted edges last confirmed persisted in IndexedDB for this notebook. */
  readonly persistedEdges: readonly PersistedEdge[];
  readonly edgePersistence: EdgePersistenceStatus;
  readonly session: NotebookSession;
  readonly selectedCellId: NodeId | null;
  readonly feedback: SessionInspectorFeedback | null;
}

/** Derived presentation snapshot for the Dependencies & Readiness inspector. */
export interface DependencyInspectorSnapshot {
  readonly notebookId: string | null;
  readonly epoch: number;
  readonly readModel: NotebookSessionReadModel;
  readonly selectedCell: CellReadModel | null;
  readonly selectedExecutionOrder: SessionResult<ExecutionOrderReadModel> | null;
  readonly notebookExecutionOrder: SessionResult<ExecutionOrderReadModel>;
  readonly edgePersistence: EdgePersistenceStatus;
  readonly hasUnsavedEdges: boolean;
  readonly hasUnpersistedCellStructure: boolean;
  readonly feedback: SessionInspectorFeedback | null;
}

const CELL_LABEL_MAX_CHARS = 28;

function sanitizePreviewLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return '';
  if (/^(\$\$+|```.*|---+|\*\*\*+|___+)$/.test(trimmed)) {
    return '';
  }

  let cleaned = trimmed
    .replace(/^#+\s*/, '')
    .replace(/^>\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/\$\$([^$]+)\$\$/g, '$1')
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/^\$+|\$+$/g, '')
    .replace(/\\[,;:!]/g, ' ')
    .replace(/\\(?:quad|qquad)\b/g, ' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned === '$$' || cleaned === '$') {
    cleaned = '';
  }
  return cleaned;
}

/**
 * Formats a concise, deterministic, human-readable cell label from its 0-based
 * document order and Markdown source without modifying stored Markdown text.
 */
export function formatCellLabel(cell: {
  readonly id: string;
  readonly order: number;
  readonly source: string;
}): string {
  const indexLabel = `Cell ${String(cell.order + 1).padStart(2, '0')}`;
  const preview = cell.source
    .split(/\r?\n/)
    .map(sanitizePreviewLine)
    .find((line) => line.length > 0);
  if (!preview) {
    return `${indexLabel} — Empty cell`;
  }
  const excerpt =
    preview.length > CELL_LABEL_MAX_CHARS
      ? `${preview.slice(0, CELL_LABEL_MAX_CHARS - 1).trimEnd()}…`
      : preview;
  return `${indexLabel} — ${excerpt}`;
}

/** Formats a short stable identifier for missing/deleted cell references. */
export function formatMissingCellLabel(cellId: string): string {
  const shortId = cellId.length > 8 ? cellId.slice(0, 8) : cellId;
  return `Missing cell (${shortId})`;
}

/** Resolves a readable label for a cell ID using the current session read model. */
export function resolveCellLabel(
  cells: readonly CellReadModel[],
  cellId: string,
): string {
  const found = cells.find((cell) => cell.id === cellId);
  return found ? formatCellLabel(found) : formatMissingCellLabel(cellId);
}

/** Formats a structured CORE-02 `ExecutionBlockingReason` into a clear human explanation. */
export function formatBlockingReason(
  reason: ExecutionBlockingReason,
  cells: readonly CellReadModel[],
): string {
  switch (reason.kind) {
    case 'EXECUTION_ACTIVE':
      return `Execution is currently ${reason.status} (${reason.runId}).`;
    case 'MISSING_REQUIRED_PARENTS': {
      const missing = reason.missingParents
        .map((diag) => formatMissingCellLabel(diag.missingParentId))
        .join(', ');
      return `Blocked by missing required parent(s): ${missing}.`;
    }
    case 'PREREQUISITES_NOT_READY': {
      const prereqs = reason.prerequisites
        .map((item) => resolveCellLabel(cells, item.nodeId))
        .join(', ');
      return `Waiting on upstream parent(s) without current results: ${prereqs}.`;
    }
  }
}

/** Formats a structured CORE-03A `SessionError` into a clear, accurate user message. */
export function formatSessionError(
  error: SessionError,
  cells: readonly CellReadModel[],
): string {
  switch (error.code) {
    case 'CYCLE_DETECTED': {
      const path = error.cyclePath
        .map((id) => resolveCellLabel(cells, id))
        .join(' → ');
      return `Cyclic data dependency rejected (${path}). Data dependencies must remain acyclic.`;
    }
    case 'SELF_DEPENDENCY':
      return 'A cell cannot depend on itself. Choose two distinct cells.';
    case 'DUPLICATE_EDGE':
      return 'That relationship already exists between the selected cells.';
    default:
      return error.message;
  }
}

/** Extracts all edges from `session` into canonical, sorted `PersistedEdge` records. */
export function extractPersistedEdges(session: NotebookSession): PersistedEdge[] {
  const edges: PersistedEdge[] = [];
  for (const edge of session.readiness.graph.edges.values()) {
    edges.push({
      id: edge.id,
      kind: edge.kind,
      source: edge.source,
      target: edge.target,
    });
  }
  return sortEdges(edges);
}

/** Returns true iff two canonical sorted `PersistedEdge` lists are identical. */
export function arePersistedEdgesEqual(
  a: readonly PersistedEdge[],
  b: readonly PersistedEdge[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].kind !== b[i].kind ||
      a[i].source !== b[i].source ||
      a[i].target !== b[i].target
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true whenever the active notebook has not yet been saved or its local
 * cell membership/order differs from the last persisted cell snapshot.
 * While true, edge writes are conservatively deferred to `Save notebook`.
 */
export function hasUnpersistedCellStructure(state: NotebookSessionSyncState): boolean {
  if (state.notebookId === null) return false;
  if (!state.hasPersistedNotebook) return true;
  const currentOrder = state.session.cellOrder;
  if (currentOrder.length !== state.persistedCellIds.length) return true;
  for (let i = 0; i < currentOrder.length; i += 1) {
    if (currentOrder[i] !== state.persistedCellIds[i]) return true;
  }
  return false;
}

/** Returns true iff in-memory edges differ from the last confirmed persisted edges. */
export function hasUnsavedEdges(state: NotebookSessionSyncState): boolean {
  if (state.notebookId === null) return false;
  return !arePersistedEdgesEqual(extractPersistedEdges(state.session), state.persistedEdges);
}

function allocateStableEdgeId(
  state: NotebookSessionSyncState,
  idFactory: () => string = () => crypto.randomUUID(),
): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = idFactory();
    if (
      candidate &&
      candidate !== state.notebookId &&
      !state.session.readiness.graph.nodes.has(candidate as NodeId) &&
      !state.session.readiness.graph.edges.has(candidate as never)
    ) {
      return candidate;
    }
  }
  return crypto.randomUUID();
}

function derivePendingEdgeStatus(
  state: NotebookSessionSyncState,
  nextSession: NotebookSession,
): EdgePersistenceStatus {
  if (state.notebookId === null) {
    return Object.freeze({ kind: 'idle' as const });
  }
  const nextState: NotebookSessionSyncState = { ...state, session: nextSession };
  const structurePending = hasUnpersistedCellStructure(nextState);
  const edgesChanged = !arePersistedEdgesEqual(
    extractPersistedEdges(nextSession),
    state.persistedEdges,
  );

  if (!edgesChanged) {
    if (!state.hasPersistedNotebook) {
      return Object.freeze({
        kind: 'pending_notebook_save' as const,
        reason: 'Save the notebook to store this notebook and its links locally.',
      });
    }
    return Object.freeze({ kind: 'saved' as const });
  }

  if (structurePending) {
    return Object.freeze({
      kind: 'pending_notebook_save' as const,
      reason: 'Save the notebook to commit cell and dependency changes together.',
    });
  }

  return Object.freeze({ kind: 'saving' as const });
}

/** Creates the initial empty synchronization state before any notebook is opened. */
export function createInitialSessionSyncState(): NotebookSessionSyncState {
  return Object.freeze({
    notebookId: null,
    epoch: 0,
    hasPersistedNotebook: false,
    persistedCellIds: Object.freeze([]),
    persistedEdges: Object.freeze([]),
    edgePersistence: Object.freeze({ kind: 'idle' as const }),
    session: createEmptyNotebookSession(),
    selectedCellId: null,
    feedback: null,
  });
}

function orderedCellsForHydration(cells: readonly NotebookCell[]): readonly NotebookCell[] {
  return [...cells].sort((a, b) => a.order - b.order);
}

/**
 * Hydrates or resets the in-memory session from `notebook` (cells and persisted edges).
 *
 * - When `forceReset` is false (default) and `notebook.id === state.notebookId`,
 *   returns `state` unchanged so ordinary React renders and local saves never
 *   discard active edits.
 * - When switching to a different notebook, clearing the open notebook, or
 *   explicitly reloading (`forceReset: true`), resets the session cleanly from
 *   the notebook's cells in document reading order plus persisted edges and
 *   increments `epoch`. Never fabricates execution provenance.
 */
export function hydrateSessionForNotebook(
  state: NotebookSessionSyncState,
  notebook: AnyStoredNotebookRecord | null,
  options?: { readonly forceReset?: boolean },
): NotebookSessionSyncState {
  const forceReset = options?.forceReset === true;

  if (notebook === null) {
    if (state.notebookId === null && state.session.cellOrder.length === 0 && !forceReset) {
      return state;
    }
    return Object.freeze({
      notebookId: null,
      epoch: state.epoch + 1,
      hasPersistedNotebook: false,
      persistedCellIds: Object.freeze([]),
      persistedEdges: Object.freeze([]),
      edgePersistence: Object.freeze({ kind: 'idle' as const }),
      session: createEmptyNotebookSession(),
      selectedCellId: null,
      feedback: null,
    });
  }

  if (!forceReset && state.notebookId === notebook.id) {
    return state;
  }

  const ordered = orderedCellsForHydration(notebook.cells);
  const rawEdges: PersistedEdge[] =
    notebook.schema === 1 ? [] : sortEdges(notebook.edges);

  const created = createNotebookSession({
    cells: ordered.map((cell) => ({ id: cell.id, source: cell.source })),
    edges: rawEdges.map((edge) => ({
      id: edge.id,
      kind: edge.kind,
      sourceCellId: edge.source,
      targetCellId: edge.target,
    })),
  });

  const isPersisted = notebook.revision > 0;
  const persistedCellIds = Object.freeze(isPersisted ? ordered.map((c) => c.id) : []);
  const persistedEdges = Object.freeze(isPersisted ? rawEdges : []);

  if (!created.ok) {
    return Object.freeze({
      notebookId: notebook.id,
      epoch: state.epoch + 1,
      hasPersistedNotebook: isPersisted,
      persistedCellIds,
      persistedEdges,
      edgePersistence: Object.freeze({
        kind: 'failed' as const,
        message: created.error.message,
        conflict: false,
      }),
      session: createEmptyNotebookSession(),
      selectedCellId: null,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: created.error.code,
        message: created.error.message,
      }),
    });
  }

  const edgePersistence: EdgePersistenceStatus = isPersisted
    ? Object.freeze({ kind: 'saved' as const })
    : Object.freeze({
        kind: 'pending_notebook_save' as const,
        reason: 'Save the notebook to store this notebook and its links locally.',
      });

  return Object.freeze({
    notebookId: notebook.id,
    epoch: state.epoch + 1,
    hasPersistedNotebook: isPersisted,
    persistedCellIds,
    persistedEdges,
    edgePersistence,
    session: created.value,
    selectedCellId: created.value.cellOrder[0] ?? null,
    feedback: null,
  });
}

/** Mirrors a cell insertion into the active notebook's in-memory session. */
export function applySessionCellInserted(
  state: NotebookSessionSyncState,
  notebookId: string,
  cellId: string,
  index: number,
  source = '',
): NotebookSessionSyncState {
  if (state.notebookId !== notebookId) {
    return state;
  }

  const added = addSessionCell(state.session, { id: cellId, source, index });
  if (!added.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: added.error.code,
        message: formatSessionError(added.error, readModel.cells),
      }),
    });
  }

  const insertedNodeId = added.value.cellOrder[index] ?? null;
  const edgesDiffer = !arePersistedEdgesEqual(
    extractPersistedEdges(added.value),
    state.persistedEdges,
  );
  const edgePersistence: EdgePersistenceStatus = edgesDiffer
    ? Object.freeze({
        kind: 'pending_notebook_save' as const,
        reason: 'Save the notebook to commit cell and dependency changes together.',
      })
    : state.edgePersistence;

  return Object.freeze({
    ...state,
    session: added.value,
    edgePersistence,
    selectedCellId: state.selectedCellId ?? insertedNodeId,
    feedback: null,
  });
}

/** Mirrors a cell deletion into the active notebook's in-memory session. */
export function applySessionCellRemoved(
  state: NotebookSessionSyncState,
  notebookId: string,
  cellId: string,
): NotebookSessionSyncState {
  if (state.notebookId !== notebookId) {
    return state;
  }

  const removed = removeSessionCell(state.session, cellId);
  if (!removed.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: removed.error.code,
        message: formatSessionError(removed.error, readModel.cells),
      }),
    });
  }

  const nextSession = removed.value.session;
  let nextSelected = state.selectedCellId;
  if (nextSelected === removed.value.removedCellId) {
    nextSelected =
      removed.value.affectedChildren[0] ??
      nextSession.cellOrder[0] ??
      null;
  }

  const blockedCount = removed.value.newlyBlockedCellIds.length;
  const feedback: SessionInspectorFeedback | null =
    blockedCount > 0
      ? Object.freeze({
          kind: 'info' as const,
          message: `Cell removed. ${blockedCount} downstream ${blockedCount === 1 ? 'cell was' : 'cells were'} preserved and marked blocked due to a missing required parent.`,
        })
      : null;

  const edgesDiffer = !arePersistedEdgesEqual(
    extractPersistedEdges(nextSession),
    state.persistedEdges,
  );
  const edgePersistence: EdgePersistenceStatus =
    edgesDiffer || blockedCount > 0 || removed.value.retainedMissingParentEdgeIds.length > 0
      ? Object.freeze({
          kind: 'pending_notebook_save' as const,
          reason: 'Save the notebook to commit cell deletion and updated dependency state.',
        })
      : state.edgePersistence;

  return Object.freeze({
    ...state,
    session: nextSession,
    edgePersistence,
    selectedCellId: nextSelected,
    feedback,
  });
}

/** Mirrors a cell reorder into the active notebook's in-memory session. */
export function applySessionCellReordered(
  state: NotebookSessionSyncState,
  notebookId: string,
  fromIndex: number,
  toIndex: number,
): NotebookSessionSyncState {
  if (state.notebookId !== notebookId) {
    return state;
  }

  const reordered = reorderSessionCell(state.session, fromIndex, toIndex);
  if (!reordered.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: reordered.error.code,
        message: formatSessionError(reordered.error, readModel.cells),
      }),
    });
  }

  if (reordered.value === state.session) {
    return state;
  }

  const edgesDiffer = !arePersistedEdgesEqual(
    extractPersistedEdges(reordered.value),
    state.persistedEdges,
  );
  const edgePersistence: EdgePersistenceStatus = edgesDiffer
    ? Object.freeze({
        kind: 'pending_notebook_save' as const,
        reason: 'Save the notebook to commit reordered cells and dependency changes together.',
      })
    : state.edgePersistence;

  return Object.freeze({
    ...state,
    session: reordered.value,
    edgePersistence,
    feedback: state.feedback?.kind === 'error' ? null : state.feedback,
  });
}

/** Mirrors a cell source edit into the active notebook's in-memory session. */
export function applySessionCellEdited(
  state: NotebookSessionSyncState,
  notebookId: string,
  cellId: string,
  nextSource: string,
): NotebookSessionSyncState {
  if (state.notebookId !== notebookId) {
    return state;
  }

  const edited = editSessionCell(state.session, cellId, nextSource);
  if (!edited.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: edited.error.code,
        message: formatSessionError(edited.error, readModel.cells),
      }),
    });
  }

  if (!edited.value.changed) {
    return state;
  }

  const invalidatedCount = edited.value.invalidatedCellIds.length;
  const feedback: SessionInspectorFeedback | null =
    invalidatedCount > 0
      ? Object.freeze({
          kind: 'info' as const,
          message: `Source edited (r${edited.value.sourceRevision}). ${invalidatedCount} downstream ${invalidatedCount === 1 ? 'cell marked' : 'cells marked'} stale; execution remains manual.`,
        })
      : state.feedback?.kind === 'error'
        ? null
        : state.feedback;

  return Object.freeze({
    ...state,
    session: edited.value.session,
    feedback,
  });
}

/** Explicitly links a directed `'data'` dependency (`source -> target`) using a collision-resistant ID. */
export function applySessionLinkData(
  state: NotebookSessionSyncState,
  sourceCellId: string,
  targetCellId: string,
  idFactory?: () => string,
): NotebookSessionSyncState {
  const edgeId = allocateStableEdgeId(state, idFactory);
  const linked = linkDataDependency(state.session, {
    id: edgeId,
    sourceCellId,
    targetCellId,
  });

  if (!linked.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: linked.error.code,
        message: formatSessionError(linked.error, readModel.cells),
      }),
    });
  }

  const nextReadModel = getSessionReadModel(linked.value);
  const sourceLabel = resolveCellLabel(nextReadModel.cells, sourceCellId);
  const targetLabel = resolveCellLabel(nextReadModel.cells, targetCellId);

  return Object.freeze({
    ...state,
    session: linked.value,
    edgePersistence: derivePendingEdgeStatus(state, linked.value),
    feedback: Object.freeze({
      kind: 'info' as const,
      message: `Linked data dependency: ${sourceLabel} → ${targetLabel}.`,
    }),
  });
}

/** Explicitly unlinks a `'data'` dependency edge (live or missing-parent). */
export function applySessionUnlinkData(
  state: NotebookSessionSyncState,
  edgeId: string,
): NotebookSessionSyncState {
  const unlinked = unlinkDataDependency(state.session, edgeId);
  if (!unlinked.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: unlinked.error.code,
        message: formatSessionError(unlinked.error, readModel.cells),
      }),
    });
  }

  const recoveredCount = unlinked.value.recoveredCellIds.length;
  const message =
    recoveredCount > 0
      ? `Removed data dependency. ${recoveredCount} blocked ${recoveredCount === 1 ? 'cell' : 'cells'} recovered to idle (stale).`
      : 'Removed data dependency.';

  return Object.freeze({
    ...state,
    session: unlinked.value.session,
    edgePersistence: derivePendingEdgeStatus(state, unlinked.value.session),
    feedback: Object.freeze({
      kind: 'info' as const,
      message,
    }),
  });
}

/** Explicitly links a conceptual `'reference'` edge (`source -> target`) using a collision-resistant ID. */
export function applySessionLinkReference(
  state: NotebookSessionSyncState,
  sourceCellId: string,
  targetCellId: string,
  idFactory?: () => string,
): NotebookSessionSyncState {
  const edgeId = allocateStableEdgeId(state, idFactory);
  const linked = linkReference(state.session, {
    id: edgeId,
    sourceCellId,
    targetCellId,
  });

  if (!linked.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: linked.error.code,
        message: formatSessionError(linked.error, readModel.cells),
      }),
    });
  }

  const nextReadModel = getSessionReadModel(linked.value);
  const sourceLabel = resolveCellLabel(nextReadModel.cells, sourceCellId);
  const targetLabel = resolveCellLabel(nextReadModel.cells, targetCellId);

  return Object.freeze({
    ...state,
    session: linked.value,
    edgePersistence: derivePendingEdgeStatus(state, linked.value),
    feedback: Object.freeze({
      kind: 'info' as const,
      message: `Linked research reference: ${sourceLabel} → ${targetLabel}.`,
    }),
  });
}

/** Explicitly unlinks a `'reference'` edge (live or broken). */
export function applySessionUnlinkReference(
  state: NotebookSessionSyncState,
  edgeId: string,
): NotebookSessionSyncState {
  const unlinked = unlinkReference(state.session, edgeId);
  if (!unlinked.ok) {
    const readModel = getSessionReadModel(state.session);
    return Object.freeze({
      ...state,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: unlinked.error.code,
        message: formatSessionError(unlinked.error, readModel.cells),
      }),
    });
  }

  return Object.freeze({
    ...state,
    session: unlinked.value.session,
    edgePersistence: derivePendingEdgeStatus(state, unlinked.value.session),
    feedback: Object.freeze({
      kind: 'info' as const,
      message: 'Removed research reference.',
    }),
  });
}

/** Records that an independent edge save has started for `notebookId`. */
export function markEdgesSaving(
  state: NotebookSessionSyncState,
  notebookId: string,
): NotebookSessionSyncState {
  if (state.notebookId !== notebookId) return state;
  return Object.freeze({
    ...state,
    edgePersistence: Object.freeze({ kind: 'saving' as const }),
  });
}

/**
 * Records completion of an independent `saveNotebookEdges` commit without discarding
 * any newer in-memory edge or structural edits made while the write was in flight.
 */
export function markEdgesSaved(
  state: NotebookSessionSyncState,
  notebookId: string,
  savedEdges: readonly PersistedEdge[],
): NotebookSessionSyncState {
  if (state.notebookId !== notebookId) return state;
  const canonical = Object.freeze(sortEdges(savedEdges));
  const currentEdges = extractPersistedEdges(state.session);
  const matchesCurrent = arePersistedEdgesEqual(currentEdges, canonical);
  const structurePending = hasUnpersistedCellStructure(state);

  let edgePersistence: EdgePersistenceStatus;
  if (!matchesCurrent) {
    edgePersistence = structurePending
      ? Object.freeze({
          kind: 'pending_notebook_save' as const,
          reason: 'Save the notebook to commit cell and dependency changes together.',
        })
      : Object.freeze({ kind: 'saving' as const });
  } else {
    edgePersistence = Object.freeze({ kind: 'saved' as const });
  }

  return Object.freeze({
    ...state,
    persistedEdges: canonical,
    edgePersistence,
  });
}

/** Records a failed or conflicting independent edge save without discarding pending edits. */
export function markEdgesSaveFailed(
  state: NotebookSessionSyncState,
  notebookId: string,
  message: string,
  conflict: boolean,
): NotebookSessionSyncState {
  if (state.notebookId !== notebookId) return state;
  return Object.freeze({
    ...state,
    edgePersistence: Object.freeze({
      kind: 'failed' as const,
      message,
      conflict,
    }),
  });
}

/**
 * Records completion of a full notebook save (`save` or `saveNewNotebook`),
 * updating committed cell identities and edges while preserving any newer local edits.
 */
export function markNotebookPersisted(
  state: NotebookSessionSyncState,
  saved: EditableNotebook,
): NotebookSessionSyncState {
  if (state.notebookId !== saved.id) return state;
  const orderedCellIds = Object.freeze(
    [...saved.cells].sort((a, b) => a.order - b.order).map((c) => c.id),
  );
  const canonicalEdges = Object.freeze(sortEdges(saved.edges));
  const nextBase: NotebookSessionSyncState = {
    ...state,
    hasPersistedNotebook: saved.revision > 0,
    persistedCellIds: orderedCellIds,
    persistedEdges: canonicalEdges,
  };
  const structurePending = hasUnpersistedCellStructure(nextBase);
  const edgesDiffer = !arePersistedEdgesEqual(
    extractPersistedEdges(state.session),
    canonicalEdges,
  );

  const edgePersistence: EdgePersistenceStatus =
    edgesDiffer && structurePending
      ? Object.freeze({
          kind: 'pending_notebook_save' as const,
          reason: 'Newer cell and dependency edits need saving.',
        })
      : edgesDiffer
        ? Object.freeze({ kind: 'saving' as const })
        : Object.freeze({ kind: 'saved' as const });

  return Object.freeze({
    ...nextBase,
    edgePersistence,
  });
}

/**
 * Selects an existing live cell in the inspector without altering notebook persistence state.
 * Clears stale error feedback when switching to a different cell so invalid-operation alerts
 * do not remain stuck across unrelated cell selections.
 */
export function applySelectSessionCell(
  state: NotebookSessionSyncState,
  cellId: string | null,
): NotebookSessionSyncState {
  if (cellId === null) {
    return state.selectedCellId === null
      ? state
      : Object.freeze({
          ...state,
          selectedCellId: null,
          feedback: state.feedback?.kind === 'error' ? null : state.feedback,
        });
  }
  const match = state.session.cellOrder.find((id) => id === cellId) ?? null;
  if (match === state.selectedCellId) {
    return state;
  }
  return Object.freeze({
    ...state,
    selectedCellId: match,
    feedback: state.feedback?.kind === 'error' ? null : state.feedback,
  });
}

/** Clears transient feedback in the inspector without altering graph or readiness state. */
export function clearSessionFeedback(
  state: NotebookSessionSyncState,
): NotebookSessionSyncState {
  if (state.feedback === null) {
    return state;
  }
  return Object.freeze({ ...state, feedback: null });
}

/** Computes a deterministic inspector read snapshot from the current sync state. */
export function buildInspectorSnapshot(
  state: NotebookSessionSyncState,
): DependencyInspectorSnapshot {
  const readModel = getSessionReadModel(state.session);
  const selectedCell =
    (state.selectedCellId
      ? readModel.cells.find((cell) => cell.id === state.selectedCellId)
      : undefined) ??
    readModel.cells[0] ??
    null;

  const selectedExecutionOrder = selectedCell
    ? getValidExecutionOrder(state.session, selectedCell.id)
    : null;
  const notebookExecutionOrder = getValidExecutionOrder(state.session);

  return Object.freeze({
    notebookId: state.notebookId,
    epoch: state.epoch,
    readModel,
    selectedCell,
    selectedExecutionOrder,
    notebookExecutionOrder,
    edgePersistence: state.edgePersistence,
    hasUnsavedEdges: hasUnsavedEdges(state),
    hasUnpersistedCellStructure: hasUnpersistedCellStructure(state),
    feedback: state.feedback,
  });
}
