/**
 * Pure, immutable in-memory application-state bridge composing CORE-01
 * (`../domain/dependencyGraph.ts`) and CORE-02 (`../domain/cellReadiness.ts`).
 *
 * Architectural boundary:
 * - Owns in-memory application cell order, source text, and presentation-friendly
 *   read models without introducing a persistent multicell schema, IndexedDB
 *   migration, backup-format change, UI Lab contract change, or runtime adapter.
 * - Delegates ALL graph validation, cycle detection, topological ordering,
 *   missing-parent/child detection, blocked propagation, stale invalidation, and
 *   readiness evaluation directly to CORE-01 and CORE-02 public APIs.
 * - Preserves structured domain errors without swallowing them.
 * - Never triggers automatic execution or fabricates execution provenance.
 */

import {
  createGraph,
  getDataChildren,
  getDataParents,
  getReferenceEdges,
  parseEdgeId,
  parseNodeId,
  topologicalSort,
  validateGraph,
  type EdgeId,
  type EdgeKind,
  type GraphEdge,
  type MissingChildDiagnostic,
  type MissingParentDiagnostic,
  type NodeId,
  type OrphanedEdgeDiagnostic,
  type BrokenReferenceDiagnostic,
} from '../domain/dependencyGraph';
import {
  addCell,
  createEmptyReadinessState,
  createReadinessState,
  getCellReadiness,
  getEligibleCells,
  getExecutionPlan,
  linkCells,
  markSourceEdited,
  removeCell,
  unlinkCells,
  type ExecutionBlockingReason,
  type ExecutionRunRecord,
  type ExecutionStatus,
  type FreshnessStatus,
  type NotebookReadinessState,
  type ReadinessError,
} from '../domain/cellReadiness';

// ---------------------------------------------------------------------------
// Input & Session State Contracts
// ---------------------------------------------------------------------------

/** Minimal cell input compatible with existing `CellView` / `Cell` shapes without inventing a schema. */
export interface SessionCellInput {
  readonly id: string;
  readonly source?: string;
}

/** Explicit edge input using plain application-layer string identifiers. */
export interface SessionEdgeInput {
  readonly id: string;
  readonly kind: EdgeKind;
  readonly sourceCellId: string;
  readonly targetCellId: string;
}

/** Explicit link input for `linkDataDependency` and `linkReference`. */
export interface SessionLinkInput {
  readonly id: string;
  readonly sourceCellId: string;
  readonly targetCellId: string;
}

/** Input accepted by `createNotebookSession`. */
export interface CreateNotebookSessionInput {
  readonly cells?: readonly SessionCellInput[];
  readonly edges?: readonly SessionEdgeInput[];
}

/** Input accepted by `addSessionCell`. */
export interface AddSessionCellInput {
  readonly id: string;
  readonly source?: string;
  /** Optional 0-based Document insertion index in `[0, session.cellOrder.length]`; appends if omitted. */
  readonly index?: number;
}

/**
 * Runtime-immutable in-memory notebook application session.
 *
 * Separates document-domain concerns (`cellOrder`, `cellSources`) from
 * graph/readiness state (`readiness`), maintaining a strict 1-to-1 bijection
 * across `cellOrder`, `cellSources`, `readiness.cells`, and `readiness.graph.nodes`.
 */
export interface NotebookSession {
  readonly cellOrder: readonly NodeId[];
  readonly cellSources: ReadonlyMap<NodeId, string>;
  readonly readiness: NotebookReadinessState;
}

// ---------------------------------------------------------------------------
// Operation Results & Presentation-Friendly Read Models
// ---------------------------------------------------------------------------

/** Structured errors returned by fallible application bridge operations. */
export type SessionError =
  | ReadinessError
  | {
      readonly code: 'INVALID_CELL_SOURCE';
      readonly value: unknown;
      readonly message: string;
    }
  | {
      readonly code: 'INVALID_INSERT_INDEX';
      readonly index: unknown;
      readonly maxIndex: number;
      readonly message: string;
    }
  | {
      readonly code: 'EDGE_KIND_MISMATCH';
      readonly edgeId: EdgeId;
      readonly expectedKind: EdgeKind;
      readonly actualKind: EdgeKind;
      readonly message: string;
    }
  | {
      readonly code: 'BLOCKED_EXECUTION_ORDER';
      readonly missingParents: readonly MissingParentDiagnostic[];
      readonly blockedCellIds: readonly NodeId[];
      readonly message: string;
    };

/** Discriminated result wrapper returned by all fallible bridge operations. */
export type SessionResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SessionError };

/** Result returned by `removeSessionCell`. */
export interface RemoveSessionCellResult {
  readonly session: NotebookSession;
  readonly removedCellId: NodeId;
  readonly affectedChildren: readonly NodeId[];
  readonly retainedMissingParentEdgeIds: readonly EdgeId[];
  readonly retainedBrokenReferenceEdgeIds: readonly EdgeId[];
  readonly removedEdgeIds: readonly EdgeId[];
  readonly newlyBlockedCellIds: readonly NodeId[];
}

/** Result returned by `unlinkDataDependency` and `unlinkReference`. */
export interface UnlinkSessionEdgeResult {
  readonly session: NotebookSession;
  readonly removedEdge: GraphEdge;
  readonly recoveredCellIds: readonly NodeId[];
  readonly invalidatedCellIds: readonly NodeId[];
}

/** Result returned by `editSessionCell`. */
export interface EditSessionCellResult {
  readonly session: NotebookSession;
  readonly cellId: NodeId;
  /** False when `nextSource` equaled the cell's existing source (no-op, no spurious invalidation). */
  readonly changed: boolean;
  readonly sourceRevision: number;
  /** Strict live `'data'` descendants marked stale in deterministic topological order. */
  readonly invalidatedCellIds: readonly NodeId[];
}

/** Deterministic graph-wide dependency diagnostics projected from CORE-01 `validateGraph`. */
export interface DependencyDiagnosticsReadModel {
  readonly isValidForExecution: boolean;
  readonly isStructurallyClean: boolean;
  readonly cyclePath: readonly NodeId[] | null;
  readonly missingParents: readonly MissingParentDiagnostic[];
  readonly missingChildren: readonly MissingChildDiagnostic[];
  readonly orphanedEdges: readonly OrphanedEdgeDiagnostic[];
  readonly brokenReferences: readonly BrokenReferenceDiagnostic[];
  readonly blockedCellIds: readonly NodeId[];
}

/** Deterministic, presentation-friendly read model for a single live cell. */
export interface CellReadModel {
  readonly id: NodeId;
  readonly order: number;
  readonly source: string;
  readonly sourceRevision: number;
  readonly executionStatus: ExecutionStatus;
  readonly freshness: FreshnessStatus;
  readonly isResultCurrent: boolean;
  readonly canExecuteNow: boolean;
  readonly needsExecution: boolean;
  /** True iff the cell has at least one recorded terminal run (`lastOutcome !== null`). */
  readonly hasRunHistory: boolean;
  readonly lastOutcome: ExecutionRunRecord | null;
  readonly lastSuccessfulOutcome: ExecutionRunRecord | null;
  readonly dataParentIds: readonly NodeId[];
  readonly dataChildIds: readonly NodeId[];
  readonly missingParents: readonly MissingParentDiagnostic[];
  readonly referenceEdges: readonly GraphEdge[];
  readonly blockingReasons: readonly ExecutionBlockingReason[];
}

/** Deterministic valid execution order projected from CORE-01/CORE-02. */
export interface ExecutionOrderReadModel {
  /** Target cell ID when scoped to a single cell's upstream closure, or `null` for full notebook order. */
  readonly targetCellId: NodeId | null;
  readonly orderedCellIds: readonly NodeId[];
  readonly staleCellIds: readonly NodeId[];
  readonly activeCellIds: readonly NodeId[];
}

/** Complete deterministic workspace read model for application/UI consumers. */
export interface NotebookSessionReadModel {
  /** Cells in Document view reading order (`session.cellOrder`). */
  readonly cells: readonly CellReadModel[];
  /** All `'data'` edges (live and retained), sorted deterministically by `EdgeId`. */
  readonly dataEdges: readonly GraphEdge[];
  /** All `'reference'` edges (live and broken), sorted deterministically by `EdgeId`. */
  readonly referenceEdges: readonly GraphEdge[];
  readonly diagnostics: DependencyDiagnosticsReadModel;
  /** Deterministic CORE-01 topological order of live cells (empty if cyclic). */
  readonly topologicalOrder: readonly NodeId[];
  /** Deterministic CORE-02 cells immediately eligible for manual execution (stale & ready). */
  readonly eligibleCellIds: readonly NodeId[];
}

// ---------------------------------------------------------------------------
// Internal runtime-immutable helpers
// ---------------------------------------------------------------------------

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function ok<T>(value: T): SessionResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function err<T>(error: SessionError): SessionResult<T> {
  return Object.freeze({ ok: false as const, error: Object.freeze(error) });
}

function createReadonlyMap<K, V>(source: Iterable<readonly [K, V]>): ReadonlyMap<K, V> {
  const inner = new Map<K, V>(source);
  const view: ReadonlyMap<K, V> = {
    get size(): number {
      return inner.size;
    },
    get(key: K): V | undefined {
      return inner.get(key);
    },
    has(key: K): boolean {
      return inner.has(key);
    },
    forEach(
      callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void,
      thisArg?: unknown,
    ): void {
      for (const [key, value] of inner) {
        callbackfn.call(thisArg, value, key, view);
      }
    },
    entries() {
      return inner.entries();
    },
    keys() {
      return inner.keys();
    },
    values() {
      return inner.values();
    },
    [Symbol.iterator]() {
      return inner[Symbol.iterator]();
    },
  };
  return Object.freeze(view);
}

function freezeSession(
  cellOrder: readonly NodeId[],
  cellSources: Iterable<readonly [NodeId, string]>,
  readiness: NotebookReadinessState,
): NotebookSession {
  const sortedSourceEntries = [...cellSources].sort((a, b) => compareIds(a[0], b[0]));
  return Object.freeze({
    cellOrder: Object.freeze([...cellOrder]),
    cellSources: createReadonlyMap(sortedSourceEntries),
    readiness,
  });
}

function parseLinkEndpoints(
  input: SessionLinkInput,
): SessionResult<{ readonly id: EdgeId; readonly source: NodeId; readonly target: NodeId }> {
  const idRes = parseEdgeId(input.id);
  if (!idRes.ok) {
    return err(idRes.error);
  }
  const sourceRes = parseNodeId(input.sourceCellId);
  if (!sourceRes.ok) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'source',
      value: input.sourceCellId,
      message: 'Source node ID must be a non-empty trimmed string.',
    });
  }
  const targetRes = parseNodeId(input.targetCellId);
  if (!targetRes.ok) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'target',
      value: input.targetCellId,
      message: 'Target node ID must be a non-empty trimmed string.',
    });
  }
  return ok({ id: idRes.value, source: sourceRes.value, target: targetRes.value });
}

function unlinkByKind(
  session: NotebookSession,
  rawEdgeId: string,
  expectedKind: EdgeKind,
): SessionResult<UnlinkSessionEdgeResult> {
  const edgeIdRes = parseEdgeId(rawEdgeId);
  if (!edgeIdRes.ok) {
    return err(edgeIdRes.error);
  }
  const edgeId = edgeIdRes.value;
  const existing = session.readiness.graph.edges.get(edgeId);
  if (existing !== undefined && existing.kind !== expectedKind) {
    return err({
      code: 'EDGE_KIND_MISMATCH',
      edgeId,
      expectedKind,
      actualKind: existing.kind,
      message: `Edge '${edgeId}' is a '${existing.kind}' edge, not a '${expectedKind}' edge.`,
    });
  }

  const unlinked = unlinkCells(session.readiness, edgeId);
  if (!unlinked.ok) {
    return err(unlinked.error);
  }

  return ok(
    Object.freeze({
      session: freezeSession(session.cellOrder, session.cellSources.entries(), unlinked.value.state),
      removedEdge: unlinked.value.graphDelta.removedEdge,
      recoveredCellIds: unlinked.value.recoveredNodeIds,
      invalidatedCellIds: unlinked.value.invalidatedNodeIds,
    }),
  );
}

// ---------------------------------------------------------------------------
// Public API — Session Creation
// ---------------------------------------------------------------------------

/**
 * Creates an empty runtime-immutable in-memory `NotebookSession`.
 *
 * - Input/output contract: `() => NotebookSession`.
 * - Correctness invariant: Empty cell order, empty source map, empty CORE-02 readiness state.
 * - Time complexity: O(1).
 */
export function createEmptyNotebookSession(): NotebookSession {
  return freezeSession([], [], createEmptyReadinessState());
}

/**
 * Creates a validated, runtime-immutable in-memory `NotebookSession` from optional
 * initial cells and edges, delegating graph and readiness validation to CORE-01/CORE-02.
 *
 * - Input/output contract: `(input?) => SessionResult<NotebookSession>`.
 * - Correctness invariants:
 *   1. Preserves exact Document reading order of `input.cells`.
 *   2. Never fabricates execution provenance: all cells start unexecuted (`lastOutcome: null`,
 *      `freshness: 'stale'` or `'missing_dependency'`).
 *   3. Rejects cycles, self-edges, duplicate node/edge IDs, and duplicate semantic edges
 *      via CORE-01 `createGraph`, while preserving missing-parent/missing-child/broken-reference
 *      edges for diagnostics.
 *   4. Caller-owned input arrays/objects are copied and isolated.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Error behavior: Returns structured `SessionError` without mutating inputs.
 */
export function createNotebookSession(
  input: CreateNotebookSessionInput = {},
): SessionResult<NotebookSession> {
  const cellOrder: NodeId[] = [];
  const seenNodes = new Set<NodeId>();
  const sources = new Map<NodeId, string>();

  for (const rawCell of input.cells ?? []) {
    const idRes = parseNodeId(rawCell.id);
    if (!idRes.ok) {
      return err(idRes.error);
    }
    if (seenNodes.has(idRes.value)) {
      return err({
        code: 'DUPLICATE_NODE_ID',
        nodeId: idRes.value,
        message: `Duplicate node ID '${idRes.value}'.`,
      });
    }
    const source = rawCell.source ?? '';
    if (typeof source !== 'string') {
      return err({
        code: 'INVALID_CELL_SOURCE',
        value: rawCell.source,
        message: 'Cell source must be a string.',
      });
    }
    seenNodes.add(idRes.value);
    cellOrder.push(idRes.value);
    sources.set(idRes.value, source);
  }

  const parsedEdges: GraphEdge[] = [];
  for (const rawEdge of input.edges ?? []) {
    const endpointsRes = parseLinkEndpoints(rawEdge);
    if (!endpointsRes.ok) {
      return endpointsRes;
    }
    if (rawEdge.kind !== 'data' && rawEdge.kind !== 'reference') {
      return err({
        code: 'INVALID_EDGE_KIND',
        value: rawEdge.kind,
        message: "Edge kind must be 'data' or 'reference'.",
      });
    }
    parsedEdges.push({
      id: endpointsRes.value.id,
      kind: rawEdge.kind,
      source: endpointsRes.value.source,
      target: endpointsRes.value.target,
    });
  }

  const graphRes = createGraph({ nodes: cellOrder, edges: parsedEdges });
  if (!graphRes.ok) {
    return err(graphRes.error);
  }

  const readinessRes = createReadinessState(graphRes.value);
  if (!readinessRes.ok) {
    return err(readinessRes.error);
  }

  return ok(freezeSession(cellOrder, sources.entries(), readinessRes.value));
}

// ---------------------------------------------------------------------------
// Public API — Cell Lifecycle Operations
// ---------------------------------------------------------------------------

/**
 * Adds a cell to the in-memory session at an optional Document index (default: append),
 * delegating graph insertion, reactivation-cycle rejection, and parent-restoration
 * recovery to CORE-02 `addCell`.
 *
 * - Input/output contract: `(session, input) => SessionResult<NotebookSession>`.
 * - Correctness invariants:
 *   1. Original `session` is never mutated on success or error.
 *   2. New cell starts unexecuted (`lastOutcome: null`, never `'fresh'`).
 *   3. Restoring a previously deleted parent recovers blocked children to `'idle'` + `'stale'`.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Error behavior: Preserves `INVALID_IDENTIFIER`, `INVALID_CELL_SOURCE`,
 *   `INVALID_INSERT_INDEX`, `DUPLICATE_NODE_ID`, and `CYCLE_DETECTED`.
 */
export function addSessionCell(
  session: NotebookSession,
  input: AddSessionCellInput,
): SessionResult<NotebookSession> {
  const idRes = parseNodeId(input.id);
  if (!idRes.ok) {
    return err(idRes.error);
  }
  const source = input.source ?? '';
  if (typeof source !== 'string') {
    return err({
      code: 'INVALID_CELL_SOURCE',
      value: input.source,
      message: 'Cell source must be a string.',
    });
  }

  const insertIndex = input.index ?? session.cellOrder.length;
  if (
    typeof insertIndex !== 'number' ||
    !Number.isInteger(insertIndex) ||
    insertIndex < 0 ||
    insertIndex > session.cellOrder.length
  ) {
    return err({
      code: 'INVALID_INSERT_INDEX',
      index: input.index,
      maxIndex: session.cellOrder.length,
      message: `Insert index must be an integer between 0 and ${session.cellOrder.length}.`,
    });
  }

  const nextReadiness = addCell(session.readiness, idRes.value);
  if (!nextReadiness.ok) {
    return err(nextReadiness.error);
  }

  const nextOrder = [...session.cellOrder];
  nextOrder.splice(insertIndex, 0, idRes.value);
  const nextSources = new Map<NodeId, string>(session.cellSources);
  nextSources.set(idRes.value, source);

  return ok(freezeSession(nextOrder, nextSources.entries(), nextReadiness.value));
}

/**
 * Removes a cell from the in-memory session via CORE-02 `removeCell` (PRD GR-04/GR-05).
 *
 * - Input/output contract: `(session, cellId) => SessionResult<RemoveSessionCellResult>`.
 * - Correctness invariants:
 *   1. Original `session` is never mutated.
 *   2. Downstream children are preserved (no cascade delete, no parent reassignment) and
 *      marked `'blocked'` / `'missing_dependency'`.
 *   3. Upstream parents remain intact and unaffected when a child is removed.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `NODE_NOT_FOUND`.
 */
export function removeSessionCell(
  session: NotebookSession,
  cellId: string,
): SessionResult<RemoveSessionCellResult> {
  const idRes = parseNodeId(cellId);
  if (!idRes.ok) {
    return err(idRes.error);
  }

  const removed = removeCell(session.readiness, idRes.value);
  if (!removed.ok) {
    return err(removed.error);
  }

  const nextOrder = session.cellOrder.filter((id) => id !== idRes.value);
  const nextSources = new Map<NodeId, string>(session.cellSources);
  nextSources.delete(idRes.value);

  return ok(
    Object.freeze({
      session: freezeSession(nextOrder, nextSources.entries(), removed.value.state),
      removedCellId: idRes.value,
      affectedChildren: removed.value.graphDelta.affectedChildren,
      retainedMissingParentEdgeIds: removed.value.graphDelta.retainedMissingParentEdgeIds,
      retainedBrokenReferenceEdgeIds: removed.value.graphDelta.retainedBrokenReferenceEdgeIds,
      removedEdgeIds: removed.value.graphDelta.removedEdgeIds,
      newlyBlockedCellIds: removed.value.newlyBlockedNodeIds,
    }),
  );
}

/**
 * Reorders a live cell in Document reading order (`fromIndex` -> `toIndex`) without
 * altering cell identities, sources, edges, or readiness state.
 */
export function reorderSessionCell(
  session: NotebookSession,
  fromIndex: number,
  toIndex: number,
): SessionResult<NotebookSession> {
  const maxIndex = session.cellOrder.length - 1;
  if (
    typeof fromIndex !== 'number' ||
    !Number.isInteger(fromIndex) ||
    fromIndex < 0 ||
    fromIndex > maxIndex
  ) {
    return err({
      code: 'INVALID_INSERT_INDEX',
      index: fromIndex,
      maxIndex: Math.max(0, maxIndex),
      message: `Reorder source index must be an integer between 0 and ${Math.max(0, maxIndex)}.`,
    });
  }
  if (
    typeof toIndex !== 'number' ||
    !Number.isInteger(toIndex) ||
    toIndex < 0 ||
    toIndex > maxIndex
  ) {
    return err({
      code: 'INVALID_INSERT_INDEX',
      index: toIndex,
      maxIndex: Math.max(0, maxIndex),
      message: `Reorder target index must be an integer between 0 and ${Math.max(0, maxIndex)}.`,
    });
  }
  if (fromIndex === toIndex) {
    return ok(session);
  }
  const nextOrder = [...session.cellOrder];
  const [moved] = nextOrder.splice(fromIndex, 1);
  nextOrder.splice(toIndex, 0, moved);
  return ok(freezeSession(nextOrder, session.cellSources.entries(), session.readiness));
}

// ---------------------------------------------------------------------------
// Public API — Explicit Data Dependency & Reference Link Operations
// ---------------------------------------------------------------------------

/**
 * Explicitly links two live cells with a directed `'data'` dependency (`source -> target`).
 * Rejects cycles, self-dependencies, duplicates, and missing endpoints via CORE-01/CORE-02.
 *
 * - Input/output contract: `(session, input) => SessionResult<NotebookSession>`.
 * - Time complexity: O((|V| + |E|) log |V|).
 */
export function linkDataDependency(
  session: NotebookSession,
  input: SessionLinkInput,
): SessionResult<NotebookSession> {
  const endpoints = parseLinkEndpoints(input);
  if (!endpoints.ok) {
    return endpoints;
  }

  const linked = linkCells(session.readiness, {
    id: endpoints.value.id,
    kind: 'data',
    source: endpoints.value.source,
    target: endpoints.value.target,
  });
  if (!linked.ok) {
    return err(linked.error);
  }

  return ok(freezeSession(session.cellOrder, session.cellSources.entries(), linked.value));
}

/**
 * Explicitly unlinks a `'data'` dependency edge (live, missing-parent, missing-child, or orphaned).
 * Rejects `'reference'` edge IDs with `EDGE_KIND_MISMATCH` to preserve edge-kind safety.
 *
 * - Input/output contract: `(session, edgeId) => SessionResult<UnlinkSessionEdgeResult>`.
 * - Time complexity: O((|V| + |E|) log |V|).
 */
export function unlinkDataDependency(
  session: NotebookSession,
  edgeId: string,
): SessionResult<UnlinkSessionEdgeResult> {
  return unlinkByKind(session, edgeId, 'data');
}

/**
 * Explicitly links two live cells with a conceptual `'reference'` relationship.
 * Permits bidirectional and cyclic references; has zero effect on execution status or freshness.
 *
 * - Input/output contract: `(session, input) => SessionResult<NotebookSession>`.
 * - Time complexity: O(|V| + |E|).
 */
export function linkReference(
  session: NotebookSession,
  input: SessionLinkInput,
): SessionResult<NotebookSession> {
  const endpoints = parseLinkEndpoints(input);
  if (!endpoints.ok) {
    return endpoints;
  }

  const linked = linkCells(session.readiness, {
    id: endpoints.value.id,
    kind: 'reference',
    source: endpoints.value.source,
    target: endpoints.value.target,
  });
  if (!linked.ok) {
    return err(linked.error);
  }

  return ok(freezeSession(session.cellOrder, session.cellSources.entries(), linked.value));
}

/**
 * Explicitly unlinks a `'reference'` edge (live or broken).
 * Rejects `'data'` edge IDs with `EDGE_KIND_MISMATCH` to preserve edge-kind safety.
 *
 * - Input/output contract: `(session, edgeId) => SessionResult<UnlinkSessionEdgeResult>`.
 * - Time complexity: O(|V| + |E|).
 */
export function unlinkReference(
  session: NotebookSession,
  edgeId: string,
): SessionResult<UnlinkSessionEdgeResult> {
  return unlinkByKind(session, edgeId, 'reference');
}

// ---------------------------------------------------------------------------
// Public API — Cell Editing & Stale Propagation
// ---------------------------------------------------------------------------

/**
 * Updates a live cell's source text and propagates stale state to all live `'data'`
 * descendants via CORE-02 `markSourceEdited` (never auto-executing any cell).
 *
 * If `nextSource` is identical to the cell's existing source, returns a no-op result
 * (`changed: false`, `invalidatedCellIds: []`) without spuriously incrementing
 * `sourceRevision` or invalidating current outputs.
 *
 * - Input/output contract: `(session, cellId, nextSource) => SessionResult<EditSessionCellResult>`.
 * - Time complexity: O(1) on unchanged text; O((|V| + |E|) log |V|) on source change.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `INVALID_CELL_SOURCE`, or `NODE_NOT_FOUND`
 *   without mutating `session`.
 */
export function editSessionCell(
  session: NotebookSession,
  cellId: string,
  nextSource: string,
): SessionResult<EditSessionCellResult> {
  const idRes = parseNodeId(cellId);
  if (!idRes.ok) {
    return err(idRes.error);
  }
  if (typeof nextSource !== 'string') {
    return err({
      code: 'INVALID_CELL_SOURCE',
      value: nextSource,
      message: 'Cell source must be a string.',
    });
  }

  const currentSource = session.cellSources.get(idRes.value);
  const currentCell = session.readiness.cells.get(idRes.value);
  if (currentSource === undefined || currentCell === undefined) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId: idRes.value,
      message: `Node '${idRes.value}' does not exist in the session.`,
    });
  }

  if (currentSource === nextSource) {
    return ok(
      Object.freeze({
        session,
        cellId: idRes.value,
        changed: false,
        sourceRevision: currentCell.sourceRevision,
        invalidatedCellIds: Object.freeze([]),
      }),
    );
  }

  const edited = markSourceEdited(session.readiness, idRes.value);
  if (!edited.ok) {
    return err(edited.error);
  }

  const nextSources = new Map<NodeId, string>(session.cellSources);
  nextSources.set(idRes.value, nextSource);

  return ok(
    Object.freeze({
      session: freezeSession(session.cellOrder, nextSources.entries(), edited.value.state),
      cellId: idRes.value,
      changed: true,
      sourceRevision: edited.value.newSourceRevision,
      invalidatedCellIds: edited.value.invalidatedNodeIds,
    }),
  );
}

// ---------------------------------------------------------------------------
// Public API — Presentation-Friendly Read Models & Queries
// ---------------------------------------------------------------------------

/**
 * Returns deterministic graph-wide dependency diagnostics projected from CORE-01
 * `validateGraph`.
 *
 * - Input/output contract: `(session) => DependencyDiagnosticsReadModel`.
 * - Time complexity: O((|V| + |E|) log |V| + |E| log |E|).
 */
export function getDependencyDiagnostics(
  session: NotebookSession,
): DependencyDiagnosticsReadModel {
  const report = validateGraph(session.readiness.graph);
  return Object.freeze({
    isValidForExecution: report.isValidForExecution,
    isStructurallyClean: report.isStructurallyClean,
    cyclePath: report.cyclePath,
    missingParents: report.missingParents,
    missingChildren: report.missingChildren,
    orphanedEdges: report.orphanedEdges,
    brokenReferences: report.brokenReferences,
    blockedCellIds: report.blockedNodeIds,
  });
}

/**
 * Returns a deterministic, presentation-friendly read model for a single live cell,
 * combining document metadata (`order`, `source`) with CORE-01 adjacency and CORE-02
 * readiness state.
 *
 * - Input/output contract: `(session, cellId) => SessionResult<CellReadModel>`.
 * - Time complexity: O((|V| + |E|) log |V|).
 */
export function getSessionCellReadModel(
  session: NotebookSession,
  cellId: string,
): SessionResult<CellReadModel> {
  const idRes = parseNodeId(cellId);
  if (!idRes.ok) {
    return err(idRes.error);
  }
  const nodeId = idRes.value;
  const order = session.cellOrder.indexOf(nodeId);
  const source = session.cellSources.get(nodeId);
  if (order < 0 || source === undefined) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the session.`,
    });
  }

  const readinessRes = getCellReadiness(session.readiness, nodeId);
  if (!readinessRes.ok) {
    return err(readinessRes.error);
  }
  const view = readinessRes.value;
  const parentsRes = getDataParents(session.readiness.graph, nodeId);
  const childrenRes = getDataChildren(session.readiness.graph, nodeId);
  const referenceEdges = getReferenceEdges(session.readiness.graph, nodeId);

  return ok(
    Object.freeze({
      id: nodeId,
      order,
      source,
      sourceRevision: view.cell.sourceRevision,
      executionStatus: view.cell.executionStatus,
      freshness: view.cell.freshness,
      isResultCurrent: view.isResultCurrent,
      canExecuteNow: view.canExecuteNow,
      needsExecution: view.needsExecution,
      hasRunHistory: view.cell.lastOutcome !== null,
      lastOutcome: view.cell.lastOutcome,
      lastSuccessfulOutcome: view.cell.lastSuccessfulOutcome,
      dataParentIds: parentsRes.ok ? parentsRes.value : Object.freeze([]),
      dataChildIds: childrenRes.ok ? childrenRes.value : Object.freeze([]),
      missingParents: view.missingParents,
      referenceEdges,
      blockingReasons: view.blockingReasons,
    }),
  );
}

/**
 * Computes a deterministic valid execution order either for a specific target cell's
 * necessary upstream closure (`targetCellId` provided, via CORE-02 `getExecutionPlan`)
 * or for the entire notebook (`targetCellId` omitted, via CORE-01 `topologicalSort`
 * guarded by `validateGraph`).
 *
 * Refuses to return an execution order if required parents are missing (preserving
 * `MISSING_REQUIRED_PARENTS` for a target cell, or `BLOCKED_EXECUTION_ORDER` for a
 * whole-notebook query), while allowing missing children and `'reference'`-only cycles.
 *
 * - Input/output contract: `(session, targetCellId?) => SessionResult<ExecutionOrderReadModel>`.
 * - Time complexity: O((|V| + |E|) log |V|).
 */
export function getValidExecutionOrder(
  session: NotebookSession,
  targetCellId?: string,
): SessionResult<ExecutionOrderReadModel> {
  if (targetCellId !== undefined) {
    const idRes = parseNodeId(targetCellId);
    if (!idRes.ok) {
      return err(idRes.error);
    }
    const planRes = getExecutionPlan(session.readiness, idRes.value);
    if (!planRes.ok) {
      return err(planRes.error);
    }
    return ok(
      Object.freeze({
        targetCellId: planRes.value.targetNodeId,
        orderedCellIds: planRes.value.orderedNodeIds,
        staleCellIds: planRes.value.staleNodeIds,
        activeCellIds: planRes.value.activeNodeIds,
      }),
    );
  }

  const report = validateGraph(session.readiness.graph);
  if (report.cyclePath !== null) {
    return err({
      code: 'CYCLE_DETECTED',
      cyclePath: report.cyclePath,
      message: `Data dependency graph contains a cycle: ${report.cyclePath.join(' -> ')}.`,
    });
  }
  if (report.missingParents.length > 0) {
    return err({
      code: 'BLOCKED_EXECUTION_ORDER',
      missingParents: report.missingParents,
      blockedCellIds: report.blockedNodeIds,
      message: `Cannot compute whole-notebook execution order: ${report.missingParents.length} missing required parent(s) block ${report.blockedNodeIds.length} cell(s).`,
    });
  }

  const topoRes = topologicalSort(session.readiness.graph);
  if (!topoRes.ok) {
    return err(topoRes.error);
  }

  const staleCellIds: NodeId[] = [];
  const activeCellIds: NodeId[] = [];
  for (const id of topoRes.value) {
    const cell = session.readiness.cells.get(id);
    if (cell === undefined) continue;
    if (cell.freshness === 'stale') staleCellIds.push(id);
    if (cell.executionStatus === 'queued' || cell.executionStatus === 'running') {
      activeCellIds.push(id);
    }
  }

  return ok(
    Object.freeze({
      targetCellId: null,
      orderedCellIds: topoRes.value,
      staleCellIds: Object.freeze(staleCellIds),
      activeCellIds: Object.freeze(activeCellIds),
    }),
  );
}

/**
 * Builds the complete deterministic presentation-friendly read model for `session`.
 *
 * - Input/output contract: `(session) => NotebookSessionReadModel`.
 * - Correctness invariants:
 *   1. `cells` follow exact Document reading order (`session.cellOrder`).
 *   2. `topologicalOrder` and `eligibleCellIds` follow CORE-01/CORE-02 dependency order
 *      independent of Document order or edge insertion order.
 *   3. `dataEdges` and `referenceEdges` are partitioned cleanly and sorted by `EdgeId`.
 *   4. Never fabricates execution provenance or mutates `session`.
 * - Time complexity: O(|V| * (|V| + |E|) log |V|) worst-case for full per-cell views.
 */
export function getSessionReadModel(session: NotebookSession): NotebookSessionReadModel {
  const cells: CellReadModel[] = [];
  for (const nodeId of session.cellOrder) {
    const cellRes = getSessionCellReadModel(session, nodeId);
    if (cellRes.ok) {
      cells.push(cellRes.value);
    }
  }

  const dataEdges: GraphEdge[] = [];
  for (const edge of session.readiness.graph.edges.values()) {
    if (edge.kind === 'data') {
      dataEdges.push(edge);
    }
  }
  dataEdges.sort((a, b) => compareIds(a.id, b.id));

  const referenceEdges = getReferenceEdges(session.readiness.graph);
  const diagnostics = getDependencyDiagnostics(session);
  const topoRes = topologicalSort(session.readiness.graph);
  const eligibleCellIds = getEligibleCells(session.readiness);

  return Object.freeze({
    cells: Object.freeze(cells),
    dataEdges: Object.freeze(dataEdges),
    referenceEdges,
    diagnostics,
    topologicalOrder: topoRes.ok ? topoRes.value : Object.freeze([]),
    eligibleCellIds,
  });
}
