/**
 * Pure, immutable session synchronization adapter for the React notebook application.
 *
 * Bridges the active persistent `Notebook` lifecycle (open, create, switch, insert,
 * delete, edit) with the pure in-memory CORE-03A `NotebookSession` without changing
 * IndexedDB storage, backup formats, or UI Lab contracts.
 *
 * All dependency links, reference links, and readiness state are strictly temporary
 * in memory for the current session and are never persisted with the notebook.
 */

import type { Cell, Notebook } from '../storage';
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
  unlinkDataDependency,
  unlinkReference,
  type CellReadModel,
  type ExecutionOrderReadModel,
  type NotebookSession,
  type NotebookSessionReadModel,
  type SessionError,
  type SessionResult,
} from './notebookSessionBridge';

/** Mandatory session-local disclosure displayed whenever the inspector is open. */
export const SESSION_LOCAL_DISCLOSURE =
  'Dependency links and readiness state are temporary in this session and are not saved with the notebook.';

/** Informational or error feedback surfaced by inspector operations. */
export interface SessionInspectorFeedback {
  readonly kind: 'info' | 'error';
  readonly message: string;
  readonly code?: SessionError['code'];
}

/** Immutable state synchronizing the open notebook with a session-local `NotebookSession`. */
export interface NotebookSessionSyncState {
  readonly notebookId: string | null;
  /** Monotonic token incremented whenever the active notebook context changes or resets. */
  readonly epoch: number;
  /** Monotonic sequence for session-local edge identifiers within the active session. */
  readonly nextEdgeSeq: number;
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

/** Creates the initial empty synchronization state before any notebook is opened. */
export function createInitialSessionSyncState(): NotebookSessionSyncState {
  return Object.freeze({
    notebookId: null,
    epoch: 0,
    nextEdgeSeq: 1,
    session: createEmptyNotebookSession(),
    selectedCellId: null,
    feedback: null,
  });
}

function orderedCellsForHydration(cells: readonly Cell[]): readonly Cell[] {
  return [...cells].sort((a, b) => a.order - b.order);
}

/**
 * Hydrates or resets the in-memory session for `notebook`.
 *
 * - When `forceReset` is false (default) and `notebook.id === state.notebookId`,
 *   returns `state` unchanged so ordinary React renders and local saves never
 *   discard session-local dependency links.
 * - When switching to a different notebook, clearing the open notebook, or
 *   explicitly reloading (`forceReset: true`), resets the session cleanly from
 *   the notebook's cells in document reading order and increments `epoch`.
 */
export function hydrateSessionForNotebook(
  state: NotebookSessionSyncState,
  notebook: Notebook | null,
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
      nextEdgeSeq: 1,
      session: createEmptyNotebookSession(),
      selectedCellId: null,
      feedback: null,
    });
  }

  if (!forceReset && state.notebookId === notebook.id) {
    return state;
  }

  const ordered = orderedCellsForHydration(notebook.cells);
  const created = createNotebookSession({
    cells: ordered.map((cell) => ({ id: cell.id, source: cell.source })),
  });

  if (!created.ok) {
    return Object.freeze({
      notebookId: notebook.id,
      epoch: state.epoch + 1,
      nextEdgeSeq: 1,
      session: createEmptyNotebookSession(),
      selectedCellId: null,
      feedback: Object.freeze({
        kind: 'error' as const,
        code: created.error.code,
        message: created.error.message,
      }),
    });
  }

  return Object.freeze({
    notebookId: notebook.id,
    epoch: state.epoch + 1,
    nextEdgeSeq: 1,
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
  return Object.freeze({
    ...state,
    session: added.value,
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

  return Object.freeze({
    ...state,
    session: nextSession,
    selectedCellId: nextSelected,
    feedback,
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

/** Explicitly links a session-local directed `'data'` dependency (`source -> target`). */
export function applySessionLinkData(
  state: NotebookSessionSyncState,
  sourceCellId: string,
  targetCellId: string,
): NotebookSessionSyncState {
  const edgeId = `dep-${state.nextEdgeSeq}`;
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
    nextEdgeSeq: state.nextEdgeSeq + 1,
    session: linked.value,
    feedback: Object.freeze({
      kind: 'info' as const,
      message: `Linked session data dependency: ${sourceLabel} → ${targetLabel}.`,
    }),
  });
}

/** Explicitly unlinks a session-local `'data'` dependency edge (live or missing-parent). */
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
      : 'Removed session data dependency.';

  return Object.freeze({
    ...state,
    session: unlinked.value.session,
    feedback: Object.freeze({
      kind: 'info' as const,
      message,
    }),
  });
}

/** Explicitly links a session-local conceptual `'reference'` edge (`source -> target`). */
export function applySessionLinkReference(
  state: NotebookSessionSyncState,
  sourceCellId: string,
  targetCellId: string,
): NotebookSessionSyncState {
  const edgeId = `ref-${state.nextEdgeSeq}`;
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
    nextEdgeSeq: state.nextEdgeSeq + 1,
    session: linked.value,
    feedback: Object.freeze({
      kind: 'info' as const,
      message: `Linked research reference: ${sourceLabel} → ${targetLabel}.`,
    }),
  });
}

/** Explicitly unlinks a session-local `'reference'` edge (live or broken). */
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
    feedback: Object.freeze({
      kind: 'info' as const,
      message: 'Removed research reference.',
    }),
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
    feedback: state.feedback,
  });
}
