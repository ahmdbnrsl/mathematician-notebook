/**
 * Pure, deterministic cell freshness and execution-readiness state engine.
 *
 * Composes on top of CORE-01 (`./dependencyGraph.ts`) without duplicating DAG
 * algorithms or introducing persistence, UI, or runtime execution coupling.
 *
 * Domain semantics aligned with PRD (§8.6: GR-01..GR-08), TRD (§§5.1–5.2),
 * AFD (§§3, 8–9), DBD (§§5.1, 6, 8), and BSD (§§1, 5):
 * - Two orthogonal per-cell dimensions:
 *   1. `ExecutionStatus`: `'idle' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'blocked'`
 *   2. `FreshnessStatus`: `'fresh' | 'stale' | 'missing_dependency'`
 * - Unexecuted cell representation:
 *   An unexecuted cell has `lastOutcome: null`, `lastSuccessfulOutcome: null`,
 *   `executionStatus: 'idle'` (or `'blocked'` if a required `'data'` parent is missing),
 *   and `freshness: 'stale'` (or `'missing_dependency'` if blocked). Keeping `freshness`
 *   within the exact 3-value TRD §5.2 union guarantees an unexecuted cell is NEVER
 *   falsely presented as `'fresh'`, while `lastOutcome === null` cleanly distinguishes
 *   "never executed" from "previously executed, now stale".
 * - Historical execution outcomes (`lastOutcome` and `lastSuccessfulOutcome`) are
 *   preserved independently of current freshness and blocking state.
 * - No automatic execution: edits, graph mutations, and parent restoration only update
 *   freshness/readiness metadata; execution transitions must be invoked explicitly.
 * - Reference edges (`kind: 'reference'`) have zero execution, blocking, or staleness effect.
 */

import {
  addNode,
  createEmptyGraph,
  createGraph,
  getBlockedNodes,
  getDataParents,
  getDownstreamAffected,
  getMissingParents,
  getUpstreamExecutionOrder,
  isValidIdentifier,
  linkEdge,
  removeNode,
  topologicalSort,
  unlinkEdge,
  type DependencyGraph,
  type EdgeId,
  type GraphEdge,
  type GraphError,
  type MissingParentDiagnostic,
  type NodeId,
  type RemoveNodeResult,
  type UnlinkEdgeResult,
} from './dependencyGraph';

declare const RUN_ID_BRAND: unique symbol;

/** Branded identity for an explicit execution run attempt. */
export type RunId = string & { readonly [RUN_ID_BRAND]: 'RunId' };

/** Orthogonal dimension 1 (TRD §5.2): current execution lifecycle status. */
export type ExecutionStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'blocked';

/** Orthogonal dimension 2 (TRD §5.2): current output freshness / dependency state. */
export type FreshnessStatus = 'fresh' | 'stale' | 'missing_dependency';

/** Terminal outcomes recorded as historical run provenance. */
export type TerminalOutcomeStatus = 'succeeded' | 'failed' | 'cancelled';

/** Snapshot of inputs captured when an execution run is queued. */
export interface ActiveRunRecord {
  readonly runId: RunId;
  /** The cell's `sourceRevision` when this run was queued. */
  readonly sourceRevision: number;
  /**
   * Live `'data'` parent `runId`s consumed when this run was queued, stored in
   * deterministic `NodeId` order inside a runtime-immutable `ReadonlyMap`.
   */
  readonly inputRunIds: ReadonlyMap<NodeId, RunId>;
}

/** Immutable historical record of a completed, failed, or cancelled execution attempt. */
export interface ExecutionRunRecord {
  readonly runId: RunId;
  readonly status: TerminalOutcomeStatus;
  /** The cell's `sourceRevision` executed by this run. */
  readonly sourceRevision: number;
  /** Live `'data'` parent `runId`s consumed by this run. */
  readonly inputRunIds: ReadonlyMap<NodeId, RunId>;
  /** Optional sanitized diagnostic summary (never secrets or raw private data). */
  readonly detail?: string;
}

/** Immutable per-cell freshness, readiness, and historical provenance state. */
export interface CellReadinessState {
  readonly nodeId: NodeId;
  /** Monotonic non-negative revision incremented on every source edit (starts at 0). */
  readonly sourceRevision: number;
  readonly executionStatus: ExecutionStatus;
  readonly freshness: FreshnessStatus;
  /** Active queued or running execution metadata, if any. */
  readonly activeRun: ActiveRunRecord | null;
  /** Most recent terminal execution outcome (`null` if never completed/failed/cancelled). */
  readonly lastOutcome: ExecutionRunRecord | null;
  /** Most recent successful execution outcome (historical whenever `freshness !== 'fresh'`). */
  readonly lastSuccessfulOutcome: ExecutionRunRecord | null;
}

/**
 * Runtime-immutable notebook readiness state composing a CORE-01 `DependencyGraph`
 * with per-cell readiness records and used run identities.
 *
 * Invariants preserved across every constructor and transition:
 * 1. `cells.size === graph.nodes.size` and `cells.has(id) === graph.nodes.has(id)`.
 * 2. Freshness monotonicity: for every live `'data'` edge `(u -> v)`,
 *    `cells.get(v).freshness === 'fresh'` implies `cells.get(u).freshness === 'fresh'`
 *    and `cells.get(u).lastSuccessfulOutcome !== null`.
 * 3. Missing-dependency alignment: `cell.freshness === 'missing_dependency'` iff
 *    `nodeId` is in `getBlockedNodes(graph)`. Whenever a cell is not `'running'`,
 *    `cell.freshness === 'missing_dependency'` iff `cell.executionStatus === 'blocked'`.
 * 4. No unexecuted cell is ever `'fresh'`: `cell.freshness === 'fresh'` implies
 *    `cell.lastSuccessfulOutcome !== null` and its provenance (`sourceRevision` and
 *    live `'data'` parent `inputRunIds`) matches current state (independent of whether
 *    a later pre-start queued rerun was cancelled in `lastOutcome`).
 * 5. `cells`, `usedRunIds`, `inputRunIds`, and every record object are runtime-immutable.
 */
export interface NotebookReadinessState {
  readonly graph: DependencyGraph;
  readonly cells: ReadonlyMap<NodeId, CellReadinessState>;
  readonly usedRunIds: ReadonlySet<RunId>;
}

/** Diagnostic explaining why a live `'data'` parent prevents immediate child execution. */
export interface PrerequisiteBlocker {
  readonly nodeId: NodeId;
  readonly executionStatus: ExecutionStatus;
  readonly freshness: FreshnessStatus;
  readonly hasCurrentResult: boolean;
}

/** Structured reason explaining why a cell cannot be executed immediately. */
export type ExecutionBlockingReason =
  | {
      readonly kind: 'EXECUTION_ACTIVE';
      readonly status: 'queued' | 'running';
      readonly runId: RunId;
    }
  | {
      readonly kind: 'MISSING_REQUIRED_PARENTS';
      readonly missingParents: readonly MissingParentDiagnostic[];
    }
  | {
      readonly kind: 'PREREQUISITES_NOT_READY';
      readonly prerequisites: readonly PrerequisiteBlocker[];
    };

/** Computed readiness inspection view for a single live cell. */
export interface CellReadinessView {
  readonly cell: CellReadinessState;
  /** True iff the cell has a current, valid successful output matching current source and inputs. */
  readonly isResultCurrent: boolean;
  /** True iff the cell can be explicitly queued right now without missing or non-ready prerequisites. */
  readonly canExecuteNow: boolean;
  /** True iff `cell.freshness === 'stale'` (unexecuted or invalidated, and not missing a dependency). */
  readonly needsExecution: boolean;
  /** Direct missing required `'data'` parents on this cell. */
  readonly missingParents: readonly MissingParentDiagnostic[];
  /** Empty iff `canExecuteNow === true`; otherwise lists deterministic blockers. */
  readonly blockingReasons: readonly ExecutionBlockingReason[];
}

/** Pure upstream dependency execution plan produced by `getExecutionPlan`. */
export interface ExecutionPlan {
  readonly targetNodeId: NodeId;
  /** Necessary upstream `'data'` closure + `targetNodeId` in CORE-01 deterministic topological order. */
  readonly orderedNodeIds: readonly NodeId[];
  /** Subset of `orderedNodeIds` currently needing execution (`freshness === 'stale'`), in topological order. */
  readonly staleNodeIds: readonly NodeId[];
  /** Subset of `orderedNodeIds` currently `'queued'` or `'running'`, in topological order. */
  readonly activeNodeIds: readonly NodeId[];
}

/** Result returned by `removeCell`. */
export interface RemoveCellResult {
  readonly state: NotebookReadinessState;
  readonly graphDelta: RemoveNodeResult;
  /** Live nodes that transitioned into blocked / `missing_dependency` because of this removal. */
  readonly newlyBlockedNodeIds: readonly NodeId[];
}

/** Result returned by `unlinkCells`. */
export interface UnlinkCellsResult {
  readonly state: NotebookReadinessState;
  readonly graphDelta: UnlinkEdgeResult;
  /** Live nodes that recovered from `missing_dependency` to `stale` (never `fresh`). */
  readonly recoveredNodeIds: readonly NodeId[];
  /** Live nodes whose freshness was invalidated to `stale`. */
  readonly invalidatedNodeIds: readonly NodeId[];
}

/** Result returned by `markSourceEdited`. */
export interface SourceEditResult {
  readonly state: NotebookReadinessState;
  readonly editedNodeId: NodeId;
  readonly newSourceRevision: number;
  /** Strict live `'data'` descendants potentially affected by this edit, in topological order. */
  readonly invalidatedNodeIds: readonly NodeId[];
}

/** Structured errors returned by fallible CORE-02 operations. */
export type ReadinessError =
  | GraphError
  | {
      readonly code: 'INVALID_RUN_ID';
      readonly value: unknown;
      readonly message: string;
    }
  | {
      readonly code: 'DUPLICATE_RUN_ID';
      readonly runId: RunId;
      readonly message: string;
    }
  | {
      readonly code: 'EXECUTION_ALREADY_ACTIVE';
      readonly nodeId: NodeId;
      readonly currentStatus: 'queued' | 'running';
      readonly activeRunId: RunId;
      readonly message: string;
    }
  | {
      readonly code: 'PREREQUISITES_NOT_READY';
      readonly nodeId: NodeId;
      readonly prerequisites: readonly PrerequisiteBlocker[];
      readonly message: string;
    }
  | {
      readonly code: 'INVALID_STATE_TRANSITION';
      readonly nodeId: NodeId;
      readonly currentStatus: ExecutionStatus;
      readonly attemptedAction: 'start' | 'complete' | 'fail' | 'cancel';
      readonly message: string;
    }
  | {
      readonly code: 'RUN_ID_MISMATCH';
      readonly nodeId: NodeId;
      readonly expectedRunId: RunId;
      readonly providedRunId: RunId;
      readonly message: string;
    };

/** Discriminated result wrapper returned by fallible CORE-02 operations. */
export type ReadinessResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ReadinessError };

// ---------------------------------------------------------------------------
// Internal runtime-immutable helpers
// ---------------------------------------------------------------------------

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function ok<T>(value: T): ReadinessResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function err<T>(error: ReadinessError): ReadinessResult<T> {
  return Object.freeze({ ok: false as const, error: Object.freeze(error) });
}

function createReadonlySet<T>(source: Iterable<T>): ReadonlySet<T> {
  const inner = new Set<T>(source);
  const view: ReadonlySet<T> = {
    get size(): number {
      return inner.size;
    },
    has(value: T): boolean {
      return inner.has(value);
    },
    forEach(
      callbackfn: (value: T, value2: T, set: ReadonlySet<T>) => void,
      thisArg?: unknown,
    ): void {
      for (const value of inner) {
        callbackfn.call(thisArg, value, value, view);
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

function freezeInputRunIds(entries: readonly (readonly [NodeId, RunId])[]): ReadonlyMap<NodeId, RunId> {
  const sorted = [...entries].sort((a, b) => compareIds(a[0], b[0]));
  return createReadonlyMap(sorted);
}

function freezeActiveRun(run: ActiveRunRecord): ActiveRunRecord {
  return Object.freeze({
    runId: run.runId,
    sourceRevision: run.sourceRevision,
    inputRunIds: run.inputRunIds,
  });
}

function freezeOutcome(record: ExecutionRunRecord): ExecutionRunRecord {
  if (record.detail === undefined) {
    return Object.freeze({
      runId: record.runId,
      status: record.status,
      sourceRevision: record.sourceRevision,
      inputRunIds: record.inputRunIds,
    });
  }
  return Object.freeze({
    runId: record.runId,
    status: record.status,
    sourceRevision: record.sourceRevision,
    inputRunIds: record.inputRunIds,
    detail: record.detail,
  });
}

function freezeCell(cell: CellReadinessState): CellReadinessState {
  return Object.freeze({
    nodeId: cell.nodeId,
    sourceRevision: cell.sourceRevision,
    executionStatus: cell.executionStatus,
    freshness: cell.freshness,
    activeRun: cell.activeRun,
    lastOutcome: cell.lastOutcome,
    lastSuccessfulOutcome: cell.lastSuccessfulOutcome,
  });
}

function createInitialCell(nodeId: NodeId, blocked: boolean): CellReadinessState {
  return freezeCell({
    nodeId,
    sourceRevision: 0,
    executionStatus: blocked ? 'blocked' : 'idle',
    freshness: blocked ? 'missing_dependency' : 'stale',
    activeRun: null,
    lastOutcome: null,
    lastSuccessfulOutcome: null,
  });
}

function freezeState(
  graph: DependencyGraph,
  cellsMap: Map<NodeId, CellReadinessState>,
  usedRunIds: Iterable<RunId>,
): NotebookReadinessState {
  const sortedCellEntries = [...cellsMap.entries()].sort((a, b) => compareIds(a[0], b[0]));
  const sortedRunIds = [...new Set(usedRunIds)].sort(compareIds);
  return Object.freeze({
    graph,
    cells: createReadonlyMap(sortedCellEntries),
    usedRunIds: createReadonlySet(sortedRunIds),
  });
}

function isExecutionActive(cell: CellReadinessState): boolean {
  return cell.executionStatus === 'queued' || cell.executionStatus === 'running';
}

const EMPTY_NODE_LIST: readonly NodeId[] = Object.freeze([]);

interface IncomingDataIndex {
  readonly liveParents: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly hasDirectMissingParent: ReadonlySet<NodeId>;
}

/**
 * Single O(|E|) pass building direct live `'data'` parent lists and flagging nodes
 * with any direct missing required `'data'` parent. Avoids repeated O(|E|) scans
 * during deep ancestor validation.
 */
function buildIncomingDataIndex(graph: DependencyGraph): IncomingDataIndex {
  const parentSets = new Map<NodeId, Set<NodeId>>();
  const hasDirectMissingParent = new Set<NodeId>();

  for (const edge of graph.edges.values()) {
    if (edge.kind !== 'data') continue;
    if (!graph.nodes.has(edge.target)) continue;

    if (graph.nodes.has(edge.source)) {
      let set = parentSets.get(edge.target);
      if (set === undefined) {
        set = new Set<NodeId>();
        parentSets.set(edge.target, set);
      }
      set.add(edge.source);
    } else {
      hasDirectMissingParent.add(edge.target);
    }
  }

  const liveParents = new Map<NodeId, readonly NodeId[]>();
  for (const [targetId, set] of parentSets.entries()) {
    liveParents.set(targetId, [...set]);
  }

  return { liveParents, hasDirectMissingParent };
}

/**
 * Iteratively validates whether `rootNodeId` currently holds a valid, up-to-date
 * successful output by checking freshness, non-blocked state, and full upstream
 * provenance of `lastSuccessfulOutcome` (independent of `lastOutcome.status`, so a
 * pre-start cancelled rerun does not falsely invalidate a current successful output).
 *
 * Uses an explicit stack (O(1) JS call-stack depth), a single pre-built incoming-edge
 * index, memoization, and an active-visit cycle guard for strict O(|V| + |E|) time
 * and O(1) fast-fail when `rootNodeId` is not locally fresh.
 */
function hasValidCurrentResult(
  state: NotebookReadinessState,
  rootNodeId: NodeId,
  sharedIndex?: IncomingDataIndex,
  memo: Map<NodeId, boolean> = new Map<NodeId, boolean>(),
): boolean {
  const cachedRoot = memo.get(rootNodeId);
  if (cachedRoot !== undefined) return cachedRoot;

  // O(1) fast-fail before allocating any graph index when root is not locally fresh.
  const rootCell = state.cells.get(rootNodeId);
  const rootSuccess = rootCell?.lastSuccessfulOutcome ?? null;
  if (
    rootCell === undefined ||
    !state.graph.nodes.has(rootNodeId) ||
    rootCell.freshness !== 'fresh' ||
    rootCell.executionStatus === 'blocked' ||
    rootSuccess === null ||
    rootSuccess.status !== 'succeeded' ||
    rootSuccess.sourceRevision !== rootCell.sourceRevision
  ) {
    memo.set(rootNodeId, false);
    return false;
  }

  const index = sharedIndex ?? buildIncomingDataIndex(state.graph);
  const visiting = new Set<NodeId>();
  const stack: Array<{ nodeId: NodeId; parentIdx: number; parents: readonly NodeId[] }> = [];

  const tryPush = (id: NodeId): boolean | undefined => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) {
      memo.set(id, false);
      return false;
    }

    const cell = state.cells.get(id);
    const lastSuccess = cell?.lastSuccessfulOutcome ?? null;
    if (
      cell === undefined ||
      !state.graph.nodes.has(id) ||
      cell.freshness !== 'fresh' ||
      cell.executionStatus === 'blocked' ||
      lastSuccess === null ||
      lastSuccess.status !== 'succeeded' ||
      lastSuccess.sourceRevision !== cell.sourceRevision ||
      index.hasDirectMissingParent.has(id)
    ) {
      memo.set(id, false);
      return false;
    }

    const parents = index.liveParents.get(id) ?? EMPTY_NODE_LIST;
    if (parents.length !== lastSuccess.inputRunIds.size) {
      memo.set(id, false);
      return false;
    }

    for (const parentId of parents) {
      const expectedRunId = lastSuccess.inputRunIds.get(parentId);
      if (expectedRunId === undefined) {
        memo.set(id, false);
        return false;
      }
      const parentCell = state.cells.get(parentId);
      if (parentCell === undefined || parentCell.lastSuccessfulOutcome?.runId !== expectedRunId) {
        memo.set(id, false);
        return false;
      }
    }

    if (parents.length === 0) {
      memo.set(id, true);
      return true;
    }

    visiting.add(id);
    stack.push({ nodeId: id, parentIdx: 0, parents });
    return undefined;
  };

  const initial = tryPush(rootNodeId);
  if (initial !== undefined) return initial;

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.parentIdx < frame.parents.length) {
      const parentId = frame.parents[frame.parentIdx];
      const parentResult = tryPush(parentId);
      if (parentResult === true) {
        frame.parentIdx += 1;
      } else if (parentResult === false) {
        stack.pop();
        visiting.delete(frame.nodeId);
        memo.set(frame.nodeId, false);
      }
      // When parentResult === undefined, parent was pushed and will be resolved before advancing.
    } else {
      stack.pop();
      visiting.delete(frame.nodeId);
      memo.set(frame.nodeId, true);
    }
  }

  return memo.get(rootNodeId) ?? false;
}

/**
 * Transitions a cell into blocked / `missing_dependency` while preserving historical
 * outcomes. An in-flight `'running'` cell retains `executionStatus: 'running'` until
 * its explicit terminal transition arrives (at which point it settles into `'blocked'`).
 */
function markCellBlocked(cell: CellReadinessState): CellReadinessState {
  if (cell.executionStatus === 'running') {
    if (cell.freshness === 'missing_dependency') return cell;
    return freezeCell({
      ...cell,
      freshness: 'missing_dependency',
    });
  }
  if (
    cell.executionStatus === 'blocked' &&
    cell.freshness === 'missing_dependency' &&
    cell.activeRun === null
  ) {
    return cell;
  }
  return freezeCell({
    ...cell,
    executionStatus: 'blocked',
    freshness: 'missing_dependency',
    activeRun: null,
  });
}

/**
 * Recovers a cell that is no longer blocked into `'idle'` + `'stale'` (never `'fresh'`),
 * preserving historical `lastOutcome` and `lastSuccessfulOutcome`.
 */
function recoverCellFromBlocked(cell: CellReadinessState): CellReadinessState {
  if (cell.executionStatus === 'running') {
    return freezeCell({
      ...cell,
      freshness: 'stale',
    });
  }
  return freezeCell({
    ...cell,
    executionStatus: 'idle',
    freshness: 'stale',
    activeRun: null,
  });
}

/**
 * Marks a non-blocked cell `'stale'` and drops any superseded `'queued'` active run
 * back to `'idle'`. Preserves `'missing_dependency'` on blocked cells and preserves
 * historical `lastOutcome` / `lastSuccessfulOutcome`.
 */
function markCellStale(cell: CellReadinessState, blocked: boolean): CellReadinessState {
  if (blocked) {
    return markCellBlocked(cell);
  }
  const nextStatus: ExecutionStatus =
    cell.executionStatus === 'queued'
      ? 'idle'
      : cell.executionStatus === 'blocked'
        ? 'idle'
        : cell.executionStatus;
  const nextActiveRun = cell.executionStatus === 'queued' ? null : cell.activeRun;

  if (
    cell.executionStatus === nextStatus &&
    cell.freshness === 'stale' &&
    cell.activeRun === nextActiveRun
  ) {
    return cell;
  }

  return freezeCell({
    ...cell,
    executionStatus: nextStatus,
    freshness: 'stale',
    activeRun: nextActiveRun,
  });
}

/**
 * Evaluates direct live `'data'` parent readiness for `nodeId`.
 * A parent is ready for downstream execution iff it currently holds a valid fresh
 * output (`hasValidCurrentResult`) and is not actively queued or running.
 */
function collectPrerequisiteBlockers(
  state: NotebookReadinessState,
  nodeId: NodeId,
  sharedIndex?: IncomingDataIndex,
  memo: Map<NodeId, boolean> = new Map<NodeId, boolean>(),
): readonly PrerequisiteBlocker[] {
  const index = sharedIndex ?? buildIncomingDataIndex(state.graph);
  const parents = index.liveParents.get(nodeId) ?? EMPTY_NODE_LIST;
  if (parents.length === 0) return Object.freeze([]);

  const blockers: PrerequisiteBlocker[] = [];
  for (const parentId of parents) {
    const parentCell = state.cells.get(parentId);
    if (parentCell === undefined) continue;
    const current = hasValidCurrentResult(state, parentId, index, memo);
    if (!current || isExecutionActive(parentCell)) {
      blockers.push(
        Object.freeze({
          nodeId: parentId,
          executionStatus: parentCell.executionStatus,
          freshness: parentCell.freshness,
          hasCurrentResult: current,
        }),
      );
    }
  }
  blockers.sort((a, b) => compareIds(a.nodeId, b.nodeId));
  return Object.freeze(blockers);
}

/**
 * Checks whether a run's captured `sourceRevision` and `inputRunIds` still match
 * the cell's current source revision and every live `'data'` parent's current valid
 * successful output. Used both to guard `completeExecution` against mid-run edits
 * and to verify whether a pre-start cancellation preserves a prior fresh result.
 */
function doesRunStillMatchCurrentInputs(
  state: NotebookReadinessState,
  cell: CellReadinessState,
  run: Pick<ActiveRunRecord, 'sourceRevision' | 'inputRunIds'>,
): boolean {
  if (run.sourceRevision !== cell.sourceRevision) {
    return false;
  }

  const index = buildIncomingDataIndex(state.graph);
  const liveParents = index.liveParents.get(cell.nodeId) ?? EMPTY_NODE_LIST;
  if (liveParents.length !== run.inputRunIds.size) {
    return false;
  }

  const memo = new Map<NodeId, boolean>();
  for (const parentId of liveParents) {
    const expectedRunId = run.inputRunIds.get(parentId);
    if (expectedRunId === undefined) return false;
    const parentCell = state.cells.get(parentId);
    if (parentCell === undefined) return false;
    if (!hasValidCurrentResult(state, parentId, index, memo)) return false;
    if (parentCell.lastSuccessfulOutcome?.runId !== expectedRunId) return false;
  }

  return true;
}

function invalidateLiveDescendants(
  graph: DependencyGraph,
  cells: Map<NodeId, CellReadinessState>,
  sourceNodeId: NodeId,
  blockedSet: ReadonlySet<NodeId>,
): readonly NodeId[] {
  const downstream = getDownstreamAffected(graph, sourceNodeId);
  if (!downstream.ok) return Object.freeze([]);

  for (const descId of downstream.value.affectedNodeIds) {
    const descCell = cells.get(descId);
    if (descCell === undefined) continue;
    cells.set(descId, markCellStale(descCell, blockedSet.has(descId)));
  }

  return downstream.value.affectedNodeIds;
}

// ---------------------------------------------------------------------------
// Public API — Run Identity
// ---------------------------------------------------------------------------

/**
 * Validates and brands an unknown value as a `RunId`.
 *
 * - Input/output contract: `(value: unknown) => ReadinessResult<RunId>`.
 * - Correctness invariant: Succeeds iff `isValidIdentifier(value)` holds.
 * - Time complexity: O(k) where k is string length.
 * - Edge cases: Rejects empty, whitespace-only, padded, or non-string values.
 * - Error behavior: Returns `INVALID_RUN_ID` on invalid input; never throws.
 */
export function parseRunId(value: unknown): ReadinessResult<RunId> {
  if (!isValidIdentifier(value)) {
    return err({
      code: 'INVALID_RUN_ID',
      value,
      message: 'Run ID must be a non-empty trimmed string.',
    });
  }
  return ok(value as RunId);
}

// ---------------------------------------------------------------------------
// Public API — Construction
// ---------------------------------------------------------------------------

/**
 * Creates an empty runtime-immutable `NotebookReadinessState`.
 *
 * - Input/output contract: `() => NotebookReadinessState`.
 * - Correctness invariant: Empty graph, empty cell map, empty `usedRunIds`.
 * - Time complexity: O(1).
 * - Edge cases: None.
 * - Error behavior: Infallible.
 */
export function createEmptyReadinessState(): NotebookReadinessState {
  return freezeState(createEmptyGraph(), new Map<NodeId, CellReadinessState>(), []);
}

/**
 * Constructs a validated, runtime-immutable `NotebookReadinessState` from a CORE-01
 * `DependencyGraph` (or `DependencyGraph`-shaped input).
 *
 * Re-validates and clones the input graph via CORE-01 `createGraph()` so caller-owned
 * collections and edge objects cannot mutate the resulting state.
 *
 * - Input/output contract: `(graph) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Every live node in `graph.nodes` receives an unexecuted cell record (`lastOutcome: null`).
 *   2. Nodes in `getBlockedNodes(graph)` start as `executionStatus: 'blocked'`,
 *      `freshness: 'missing_dependency'`.
 *   3. All other live nodes start as `executionStatus: 'idle'`, `freshness: 'stale'`
 *      (never `'fresh'`).
 *   4. Missing-child edges and `'reference'`-only cycles do NOT block live nodes.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Empty graph produces an empty readiness state; graphs with missing
 *   required parents initialize affected children and their transitive `'data'`
 *   descendants as blocked.
 * - Error behavior: Returns CORE-01 `GraphError` (e.g., `CYCLE_DETECTED`,
 *   `DUPLICATE_EDGE`, `SELF_DEPENDENCY`) without mutating input.
 */
export function createReadinessState(
  graph: DependencyGraph,
): ReadinessResult<NotebookReadinessState> {
  const cloned = createGraph({
    nodes: graph.nodes,
    edges: graph.edges.values(),
  });
  if (!cloned.ok) {
    return cloned;
  }

  const cleanGraph = cloned.value;
  const blockedSet = new Set<NodeId>(getBlockedNodes(cleanGraph));
  const cells = new Map<NodeId, CellReadinessState>();

  for (const nodeId of cleanGraph.nodes) {
    cells.set(nodeId, createInitialCell(nodeId, blockedSet.has(nodeId)));
  }

  return ok(freezeState(cleanGraph, cells, []));
}

// ---------------------------------------------------------------------------
// Public API — Graph-Synchronized State Mutations
// ---------------------------------------------------------------------------

/**
 * Adds a cell node to the graph and initializes its readiness state, reconciling
 * any surviving children whose missing parent was restored by `nodeId`.
 *
 * - Input/output contract: `(state, nodeId) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Delegates node insertion and reactivation-cycle detection to CORE-01 `addNode`.
 *   2. Original `state` is never mutated.
 *   3. Newly added cell starts unexecuted (`lastOutcome: null`, `'idle'`/`'stale'` or
 *      `'blocked'`/`'missing_dependency'`).
 *   4. Surviving children whose missing parent `nodeId` was restored recover from
 *      `'blocked'`/`'missing_dependency'` to `'idle'`/`'stale'` (NEVER `'fresh'`),
 *      preserving their historical `lastOutcome` and `lastSuccessfulOutcome`.
 *   5. No cell is executed automatically.
 * - Time complexity: O((|V| + |E|) log |V|) worst-case.
 * - Edge cases: Reactivating a node that would close a `'data'` cycle fails with
 *   `CYCLE_DETECTED` and leaves `state` unchanged; restoring a parent when another
 *   missing parent still blocks a child keeps that child `'blocked'`/`'missing_dependency'`.
 * - Error behavior: Returns CORE-01 `GraphError` without mutating `state`.
 */
export function addCell(
  state: NotebookReadinessState,
  nodeId: NodeId,
): ReadinessResult<NotebookReadinessState> {
  const nextGraphRes = addNode(state.graph, nodeId);
  if (!nextGraphRes.ok) {
    return nextGraphRes;
  }

  const nextGraph = nextGraphRes.value;
  const nextBlocked = new Set<NodeId>(getBlockedNodes(nextGraph));
  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);
  nextCells.set(nodeId, createInitialCell(nodeId, nextBlocked.has(nodeId)));

  // Reconcile recovery for any surviving cell that was previously blocked and is no longer blocked.
  for (const [id, cell] of state.cells.entries()) {
    const isNowBlocked = nextBlocked.has(id);
    if (cell.freshness === 'missing_dependency' && !isNowBlocked) {
      nextCells.set(id, recoverCellFromBlocked(cell));
    } else if (isNowBlocked) {
      nextCells.set(id, markCellBlocked(cell));
    }
  }

  // Ensure any live data descendants of the newly added/restored node cannot remain fresh.
  invalidateLiveDescendants(nextGraph, nextCells, nodeId, nextBlocked);

  return ok(freezeState(nextGraph, nextCells, state.usedRunIds));
}

/**
 * Removes a cell node according to PRD GR-04/GR-05 via CORE-01 `removeNode`,
 * propagating `missing_dependency` to surviving `'data'` descendants while leaving
 * upstream parents and `'reference'`-only neighbors unaffected.
 *
 * - Input/output contract: `(state, nodeId) => ReadinessResult<RemoveCellResult>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Surviving children are NEVER cascade-deleted and retain their historical
 *      `lastOutcome` and `lastSuccessfulOutcome`.
 *   3. Newly blocked `'data'` descendants transition to `freshness: 'missing_dependency'`
 *      and `executionStatus: 'blocked'` (unless currently `'running'`, which transitions
 *      to `'blocked'` upon terminal completion).
 *   4. Deleting a child leaves upstream parents' `executionStatus`, `freshness`, and
 *      outcomes completely unchanged.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Removing an isolated node, a leaf child, a middle chain node, or a root
 *   parent whose child has a `'reference'` edge to another cell.
 * - Error behavior: Returns CORE-01 `INVALID_IDENTIFIER` or `NODE_NOT_FOUND` without
 *   mutating `state`.
 */
export function removeCell(
  state: NotebookReadinessState,
  nodeId: NodeId,
): ReadinessResult<RemoveCellResult> {
  const removedRes = removeNode(state.graph, nodeId);
  if (!removedRes.ok) {
    return removedRes;
  }

  const graphDelta = removedRes.value;
  const nextGraph = graphDelta.graph;
  const prevBlocked = new Set<NodeId>(getBlockedNodes(state.graph));
  const nextBlocked = new Set<NodeId>(getBlockedNodes(nextGraph));

  const nextCells = new Map<NodeId, CellReadinessState>();
  const newlyBlockedNodeIds: NodeId[] = [];

  for (const [id, cell] of state.cells.entries()) {
    if (id === nodeId) continue;
    if (nextBlocked.has(id)) {
      nextCells.set(id, markCellBlocked(cell));
      if (!prevBlocked.has(id)) {
        newlyBlockedNodeIds.push(id);
      }
    } else {
      nextCells.set(id, cell);
    }
  }

  newlyBlockedNodeIds.sort(compareIds);

  return ok(
    Object.freeze({
      state: freezeState(nextGraph, nextCells, state.usedRunIds),
      graphDelta,
      newlyBlockedNodeIds: Object.freeze(newlyBlockedNodeIds),
    }),
  );
}

/**
 * Links two live cells with a `'data'` or `'reference'` edge via CORE-01 `linkEdge`.
 *
 * - Input/output contract: `(state, edge) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. `'reference'` edges have ZERO effect on `executionStatus`, `freshness`, or
 *      scheduling eligibility.
 *   3. Adding a `'data'` edge `(source -> target)` invalidates `target` and all of
 *      `target`'s live `'data'` descendants: if `source` is blocked by a missing
 *      ancestor, `target` and its descendants become `'blocked'`/`'missing_dependency'`;
 *      otherwise they become `'stale'` (preserving historical outcomes and dropping any
 *      superseded `'queued'` run back to `'idle'`).
 *   4. No automatic execution occurs.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Rejects cycles, self-edges, duplicates, and missing endpoints via CORE-01;
 *   linking a fresh parent to a fresh target still invalidates `target` because `target`'s
 *   prior output did not consume the newly linked parent.
 * - Error behavior: Returns CORE-01 `GraphError` without mutating `state`.
 */
export function linkCells(
  state: NotebookReadinessState,
  edge: GraphEdge,
): ReadinessResult<NotebookReadinessState> {
  const linkedRes = linkEdge(state.graph, edge);
  if (!linkedRes.ok) {
    return linkedRes;
  }

  const nextGraph = linkedRes.value;
  if (edge.kind === 'reference') {
    return ok(freezeState(nextGraph, new Map<NodeId, CellReadinessState>(state.cells), state.usedRunIds));
  }

  const nextBlocked = new Set<NodeId>(getBlockedNodes(nextGraph));
  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);

  const targetCell = nextCells.get(edge.target);
  if (targetCell !== undefined) {
    nextCells.set(edge.target, markCellStale(targetCell, nextBlocked.has(edge.target)));
  }
  invalidateLiveDescendants(nextGraph, nextCells, edge.target, nextBlocked);

  return ok(freezeState(nextGraph, nextCells, state.usedRunIds));
}

/**
 * Explicitly unlinks an edge by `EdgeId` via CORE-01 `unlinkEdge`.
 *
 * - Input/output contract: `(state, edgeId) => ReadinessResult<UnlinkCellsResult>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Unlinking a `'reference'` edge or a dangling-child/orphaned edge has ZERO effect
 *      on live cells' execution/freshness state.
 *   3. Unlinking a live `'data'` edge `(source -> target)` invalidates `target` and its
 *      live `'data'` descendants to `'stale'` (since `target`'s input graph changed).
 *   4. Unlinking a retained missing-parent edge recovers `target` (and unblocked
 *      descendants) from `'blocked'`/`'missing_dependency'` to `'idle'`/`'stale'`
 *      (NEVER `'fresh'`), preserving historical outcomes.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Unlinking one of two missing parents keeps the child `'blocked'` until
 *   all missing parents are resolved.
 * - Error behavior: Returns CORE-01 `INVALID_IDENTIFIER` or `EDGE_NOT_FOUND` without
 *   mutating `state`.
 */
export function unlinkCells(
  state: NotebookReadinessState,
  edgeId: EdgeId,
): ReadinessResult<UnlinkCellsResult> {
  const unlinkedRes = unlinkEdge(state.graph, edgeId);
  if (!unlinkedRes.ok) {
    return unlinkedRes;
  }

  const graphDelta = unlinkedRes.value;
  const nextGraph = graphDelta.graph;
  const removed = graphDelta.removedEdge;

  if (removed.kind === 'reference' || !nextGraph.nodes.has(removed.target)) {
    return ok(
      Object.freeze({
        state: freezeState(
          nextGraph,
          new Map<NodeId, CellReadinessState>(state.cells),
          state.usedRunIds,
        ),
        graphDelta,
        recoveredNodeIds: Object.freeze([]),
        invalidatedNodeIds: Object.freeze([]),
      }),
    );
  }

  const prevBlocked = new Set<NodeId>(getBlockedNodes(state.graph));
  const nextBlocked = new Set<NodeId>(getBlockedNodes(nextGraph));
  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);

  const affectedOrder: NodeId[] = [removed.target];
  const downstream = getDownstreamAffected(nextGraph, removed.target);
  if (downstream.ok) {
    for (const id of downstream.value.affectedNodeIds) {
      affectedOrder.push(id);
    }
  }

  const recoveredNodeIds: NodeId[] = [];
  const invalidatedNodeIds: NodeId[] = [];

  for (const id of affectedOrder) {
    const cell = nextCells.get(id);
    if (cell === undefined) continue;
    const wasBlocked = prevBlocked.has(id);
    const isNowBlocked = nextBlocked.has(id);

    if (isNowBlocked) {
      nextCells.set(id, markCellBlocked(cell));
    } else if (wasBlocked) {
      nextCells.set(id, recoverCellFromBlocked(cell));
      recoveredNodeIds.push(id);
    } else {
      nextCells.set(id, markCellStale(cell, false));
      invalidatedNodeIds.push(id);
    }
  }

  recoveredNodeIds.sort(compareIds);

  return ok(
    Object.freeze({
      state: freezeState(nextGraph, nextCells, state.usedRunIds),
      graphDelta,
      recoveredNodeIds: Object.freeze(recoveredNodeIds),
      invalidatedNodeIds: Object.freeze(invalidatedNodeIds),
    }),
  );
}

// ---------------------------------------------------------------------------
// Public API — Source Edits & Stale Propagation
// ---------------------------------------------------------------------------

/**
 * Records a source edit on `nodeId`, incrementing its `sourceRevision` and marking
 * `nodeId` and all live `'data'` descendants `'stale'` (preserving `'missing_dependency'`
 * on blocked cells and preserving historical outcomes).
 *
 * - Input/output contract: `(state, nodeId) => ReadinessResult<SourceEditResult>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Repeated edits advance `sourceRevision` monotonically and are idempotent on
 *      `freshness`, `executionStatus`, and historical outcomes.
 *   3. Any `'queued'` run on `nodeId` or its live `'data'` descendants is dropped back
 *      to `'idle'` so a stale queued run cannot start.
 *   4. An in-flight `'running'` cell stays `'running'`, but its older `activeRun.sourceRevision`
 *      prevents `completeExecution` from marking the outdated result `'fresh'`.
 *   5. `'reference'` edges are never traversed and never invalidated.
 *   6. Never executes any cell.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Editing a blocked cell increments its `sourceRevision` while keeping
 *   `executionStatus: 'blocked'` and `freshness: 'missing_dependency'`.
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `NODE_NOT_FOUND` without mutating `state`.
 */
export function markSourceEdited(
  state: NotebookReadinessState,
  nodeId: NodeId,
): ReadinessResult<SourceEditResult> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }

  const currentCell = state.cells.get(nodeId);
  if (currentCell === undefined || !state.graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the readiness state.`,
    });
  }

  const blockedSet = new Set<NodeId>(getBlockedNodes(state.graph));
  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);
  const newSourceRevision = currentCell.sourceRevision + 1;

  const updatedSelf = markCellStale(
    freezeCell({
      ...currentCell,
      sourceRevision: newSourceRevision,
    }),
    blockedSet.has(nodeId),
  );
  nextCells.set(nodeId, updatedSelf);

  const invalidatedNodeIds = invalidateLiveDescendants(
    state.graph,
    nextCells,
    nodeId,
    blockedSet,
  );

  return ok(
    Object.freeze({
      state: freezeState(state.graph, nextCells, state.usedRunIds),
      editedNodeId: nodeId,
      newSourceRevision,
      invalidatedNodeIds,
    }),
  );
}

// ---------------------------------------------------------------------------
// Public API — Explicit Execution Lifecycle Transitions
// ---------------------------------------------------------------------------

/**
 * Explicitly queues a live cell for manual execution (`idle | succeeded | failed | cancelled -> queued`).
 *
 * Enforces prerequisite validity BEFORE accepting the queue transition:
 * - Rejects if `nodeId` or any transitive `'data'` ancestor has missing required parents.
 * - Rejects if any direct live `'data'` parent does not have a current fresh successful result.
 * - Rejects if `nodeId` is already `'queued'` or `'running'`.
 * - Rejects duplicate `runId` to preserve unambiguous execution provenance.
 *
 * - Input/output contract: `(state, nodeId, runId) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Captures exact `sourceRevision` and live `'data'` parent `inputRunIds` at queue time.
 *   3. Preserves historical `lastOutcome` and `lastSuccessfulOutcome`.
 *   4. Does NOT invoke any runtime; purely records explicit queue transition.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Allows explicit manual re-run of an already `'fresh'` cell; ignores
 *   `'reference'`-only neighbors completely.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `INVALID_RUN_ID`, `NODE_NOT_FOUND`,
 *   `DUPLICATE_RUN_ID`, `EXECUTION_ALREADY_ACTIVE`, `MISSING_REQUIRED_PARENTS`,
 *   `CYCLE_DETECTED`, or `PREREQUISITES_NOT_READY` without mutating `state`.
 */
export function queueExecution(
  state: NotebookReadinessState,
  nodeId: NodeId,
  runId: RunId,
): ReadinessResult<NotebookReadinessState> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  if (!isValidIdentifier(runId)) {
    return err({
      code: 'INVALID_RUN_ID',
      value: runId,
      message: 'Run ID must be a non-empty trimmed string.',
    });
  }

  const cell = state.cells.get(nodeId);
  if (cell === undefined || !state.graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the readiness state.`,
    });
  }

  if (state.usedRunIds.has(runId)) {
    return err({
      code: 'DUPLICATE_RUN_ID',
      runId,
      message: `Run ID '${runId}' has already been used in this readiness state.`,
    });
  }

  if ((cell.executionStatus === 'queued' || cell.executionStatus === 'running') && cell.activeRun !== null) {
    return err({
      code: 'EXECUTION_ALREADY_ACTIVE',
      nodeId,
      currentStatus: cell.executionStatus,
      activeRunId: cell.activeRun.runId,
      message: `Node '${nodeId}' already has an active ${cell.executionStatus} run ('${cell.activeRun.runId}').`,
    });
  }

  // Verify upstream DAG validity and absence of direct/transitive missing required parents.
  const upstreamCheck = getUpstreamExecutionOrder(state.graph, nodeId);
  if (!upstreamCheck.ok) {
    return upstreamCheck;
  }

  // Verify every direct live data parent currently has a fresh succeeded result.
  const prereqBlockers = collectPrerequisiteBlockers(state, nodeId);
  if (prereqBlockers.length > 0) {
    return err({
      code: 'PREREQUISITES_NOT_READY',
      nodeId,
      prerequisites: prereqBlockers,
      message: `Cannot queue '${nodeId}': ${prereqBlockers.length} prerequisite cell(s) do not have a current fresh result.`,
    });
  }

  const parentsRes = getDataParents(state.graph, nodeId);
  const inputPairs: Array<readonly [NodeId, RunId]> = [];
  if (parentsRes.ok) {
    for (const parentId of parentsRes.value) {
      const parentSuccess = state.cells.get(parentId)?.lastSuccessfulOutcome;
      if (parentSuccess !== undefined && parentSuccess !== null) {
        inputPairs.push([parentId, parentSuccess.runId]);
      }
    }
  }

  const activeRun = freezeActiveRun({
    runId,
    sourceRevision: cell.sourceRevision,
    inputRunIds: freezeInputRunIds(inputPairs),
  });

  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);
  nextCells.set(
    nodeId,
    freezeCell({
      ...cell,
      executionStatus: 'queued',
      activeRun,
    }),
  );

  const nextUsedRunIds = new Set<RunId>(state.usedRunIds);
  nextUsedRunIds.add(runId);

  return ok(freezeState(state.graph, nextCells, nextUsedRunIds));
}

/**
 * Transitions a `'queued'` cell into `'running'` for the matching `runId`.
 *
 * - Input/output contract: `(state, nodeId, runId) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Requires `cell.executionStatus === 'queued'` and exact `activeRun.runId === runId`.
 *   3. Re-verifies that prerequisites are still valid and match `activeRun` before starting.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Rejects starting an `'idle'`, `'running'`, `'succeeded'`, `'failed'`,
 *   `'cancelled'`, or `'blocked'` cell, or mismatched `runId`.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `INVALID_RUN_ID`, `NODE_NOT_FOUND`,
 *   `INVALID_STATE_TRANSITION`, `RUN_ID_MISMATCH`, `MISSING_REQUIRED_PARENTS`, or
 *   `PREREQUISITES_NOT_READY` without mutating `state`.
 */
export function startExecution(
  state: NotebookReadinessState,
  nodeId: NodeId,
  runId: RunId,
): ReadinessResult<NotebookReadinessState> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  if (!isValidIdentifier(runId)) {
    return err({
      code: 'INVALID_RUN_ID',
      value: runId,
      message: 'Run ID must be a non-empty trimmed string.',
    });
  }

  const cell = state.cells.get(nodeId);
  if (cell === undefined || !state.graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the readiness state.`,
    });
  }

  if (cell.executionStatus !== 'queued' || cell.activeRun === null) {
    return err({
      code: 'INVALID_STATE_TRANSITION',
      nodeId,
      currentStatus: cell.executionStatus,
      attemptedAction: 'start',
      message: `Cannot start execution on '${nodeId}' from status '${cell.executionStatus}'.`,
    });
  }

  if (cell.activeRun.runId !== runId) {
    return err({
      code: 'RUN_ID_MISMATCH',
      nodeId,
      expectedRunId: cell.activeRun.runId,
      providedRunId: runId,
      message: `Expected active run '${cell.activeRun.runId}' on '${nodeId}', received '${runId}'.`,
    });
  }

  const upstreamCheck = getUpstreamExecutionOrder(state.graph, nodeId);
  if (!upstreamCheck.ok) {
    return upstreamCheck;
  }

  const prereqBlockers = collectPrerequisiteBlockers(state, nodeId);
  if (prereqBlockers.length > 0) {
    return err({
      code: 'PREREQUISITES_NOT_READY',
      nodeId,
      prerequisites: prereqBlockers,
      message: `Cannot start '${nodeId}': prerequisite state is no longer ready.`,
    });
  }

  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);
  nextCells.set(
    nodeId,
    freezeCell({
      ...cell,
      executionStatus: 'running',
    }),
  );

  return ok(freezeState(state.graph, nextCells, state.usedRunIds));
}

/**
 * Transitions a `'running'` cell into a terminal `'succeeded'` outcome (or `'blocked'`
 * if a required parent was removed while the run was in flight).
 *
 * - Input/output contract: `(state, nodeId, runId, detail?) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Records immutable provenance in both `lastOutcome` and `lastSuccessfulOutcome`.
 *   3. Sets `freshness: 'fresh'` IF AND ONLY IF the cell is unblocked AND the completed
 *      run's `sourceRevision` and `inputRunIds` still match the cell's current source
 *      revision and every live `'data'` parent's current fresh successful run.
 *      Otherwise, preserves historical outcome while keeping `freshness: 'stale'` (or
 *      `'missing_dependency'` if blocked)—preventing stale runs from masquerading as current.
 *   4. Marks all live `'data'` descendants `'stale'` (preserving `'missing_dependency'`
 *      on blocked descendants and dropping any superseded `'queued'` descendant back to `'idle'`).
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Cell edited while running completes as `executionStatus: 'succeeded'` +
 *   `freshness: 'stale'`; parent deleted while running completes as `executionStatus: 'blocked'`
 *   + `freshness: 'missing_dependency'` with historical `lastSuccessfulOutcome` recorded.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `INVALID_RUN_ID`, `NODE_NOT_FOUND`,
 *   `INVALID_STATE_TRANSITION`, or `RUN_ID_MISMATCH` without mutating `state`.
 */
export function completeExecution(
  state: NotebookReadinessState,
  nodeId: NodeId,
  runId: RunId,
  detail?: string,
): ReadinessResult<NotebookReadinessState> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  if (!isValidIdentifier(runId)) {
    return err({
      code: 'INVALID_RUN_ID',
      value: runId,
      message: 'Run ID must be a non-empty trimmed string.',
    });
  }

  const cell = state.cells.get(nodeId);
  if (cell === undefined || !state.graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the readiness state.`,
    });
  }

  if (cell.executionStatus !== 'running' || cell.activeRun === null) {
    return err({
      code: 'INVALID_STATE_TRANSITION',
      nodeId,
      currentStatus: cell.executionStatus,
      attemptedAction: 'complete',
      message: `Cannot complete execution on '${nodeId}' from status '${cell.executionStatus}'.`,
    });
  }

  if (cell.activeRun.runId !== runId) {
    return err({
      code: 'RUN_ID_MISMATCH',
      nodeId,
      expectedRunId: cell.activeRun.runId,
      providedRunId: runId,
      message: `Expected active run '${cell.activeRun.runId}' on '${nodeId}', received '${runId}'.`,
    });
  }

  const blockedSet = new Set<NodeId>(getBlockedNodes(state.graph));
  const isBlocked = blockedSet.has(nodeId);
  const stillCurrent = !isBlocked && doesRunStillMatchCurrentInputs(state, cell, cell.activeRun);

  const outcome = freezeOutcome({
    runId,
    status: 'succeeded',
    sourceRevision: cell.activeRun.sourceRevision,
    inputRunIds: cell.activeRun.inputRunIds,
    detail,
  });

  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);
  nextCells.set(
    nodeId,
    freezeCell({
      ...cell,
      executionStatus: isBlocked ? 'blocked' : 'succeeded',
      freshness: isBlocked ? 'missing_dependency' : stillCurrent ? 'fresh' : 'stale',
      activeRun: null,
      lastOutcome: outcome,
      lastSuccessfulOutcome: outcome,
    }),
  );

  invalidateLiveDescendants(state.graph, nextCells, nodeId, blockedSet);

  return ok(freezeState(state.graph, nextCells, state.usedRunIds));
}

/**
 * Transitions a `'running'` cell into a terminal `'failed'` outcome (or `'blocked'`
 * if a required parent was removed while running).
 *
 * - Input/output contract: `(state, nodeId, runId, detail?) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Records the failure in `lastOutcome` while preserving any prior `lastSuccessfulOutcome`
 *      as historical provenance.
 *   3. Sets `freshness` to `'stale'` (or `'missing_dependency'` if blocked)—never `'fresh'`.
 *   4. Marks live `'data'` descendants `'stale'` (maintaining freshness monotonicity).
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Rejects failing an `'idle'`, `'queued'`, `'succeeded'`, `'failed'`,
 *   `'cancelled'`, or `'blocked'` cell.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `INVALID_RUN_ID`, `NODE_NOT_FOUND`,
 *   `INVALID_STATE_TRANSITION`, or `RUN_ID_MISMATCH` without mutating `state`.
 */
export function failExecution(
  state: NotebookReadinessState,
  nodeId: NodeId,
  runId: RunId,
  detail?: string,
): ReadinessResult<NotebookReadinessState> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  if (!isValidIdentifier(runId)) {
    return err({
      code: 'INVALID_RUN_ID',
      value: runId,
      message: 'Run ID must be a non-empty trimmed string.',
    });
  }

  const cell = state.cells.get(nodeId);
  if (cell === undefined || !state.graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the readiness state.`,
    });
  }

  if (cell.executionStatus !== 'running' || cell.activeRun === null) {
    return err({
      code: 'INVALID_STATE_TRANSITION',
      nodeId,
      currentStatus: cell.executionStatus,
      attemptedAction: 'fail',
      message: `Cannot fail execution on '${nodeId}' from status '${cell.executionStatus}'.`,
    });
  }

  if (cell.activeRun.runId !== runId) {
    return err({
      code: 'RUN_ID_MISMATCH',
      nodeId,
      expectedRunId: cell.activeRun.runId,
      providedRunId: runId,
      message: `Expected active run '${cell.activeRun.runId}' on '${nodeId}', received '${runId}'.`,
    });
  }

  const blockedSet = new Set<NodeId>(getBlockedNodes(state.graph));
  const isBlocked = blockedSet.has(nodeId);

  const outcome = freezeOutcome({
    runId,
    status: 'failed',
    sourceRevision: cell.activeRun.sourceRevision,
    inputRunIds: cell.activeRun.inputRunIds,
    detail,
  });

  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);
  nextCells.set(
    nodeId,
    freezeCell({
      ...cell,
      executionStatus: isBlocked ? 'blocked' : 'failed',
      freshness: isBlocked ? 'missing_dependency' : 'stale',
      activeRun: null,
      lastOutcome: outcome,
    }),
  );

  invalidateLiveDescendants(state.graph, nextCells, nodeId, blockedSet);

  return ok(freezeState(state.graph, nextCells, state.usedRunIds));
}

/**
 * Transitions a `'queued'` or `'running'` cell into a terminal `'cancelled'` outcome
 * (or `'blocked'` if a required parent was removed while running).
 *
 * Pre-start vs post-start cancellation semantics:
 * - **Before execution starts (`executionStatus === 'queued'`):** If the cell is not
 *   blocked, is currently `'fresh'`, and its prior `lastSuccessfulOutcome` still matches
 *   the current `sourceRevision`, live `'data'` parent set, and all current parents'
 *   `inputRunIds`, cancelling the queued rerun records `executionStatus: 'cancelled'`
 *   and `lastOutcome` while preserving `freshness: 'fresh'` and leaving downstream
 *   cells uninvalidated.
 * - **After execution starts (`executionStatus === 'running'`)** or when no current
 *   prior result exists: conservatively sets `freshness` to `'stale'` (or
 *   `'missing_dependency'` if blocked) and marks live `'data'` descendants `'stale'`.
 *
 * - Input/output contract: `(state, nodeId, runId, detail?) => ReadinessResult<NotebookReadinessState>`.
 * - Correctness invariants:
 *   1. Original `state` is never mutated.
 *   2. Records cancellation in `lastOutcome` while preserving any prior `lastSuccessfulOutcome`.
 *   3. Never promotes a stale or unexecuted cell to `'fresh'`.
 *   4. Maintains freshness monotonicity across all live `'data'` edges.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Valid from either `'queued'` or `'running'`; rejected from `'idle'`,
 *   `'succeeded'`, `'failed'`, `'cancelled'`, or `'blocked'`.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `INVALID_RUN_ID`, `NODE_NOT_FOUND`,
 *   `INVALID_STATE_TRANSITION`, or `RUN_ID_MISMATCH` without mutating `state`.
 */
export function cancelExecution(
  state: NotebookReadinessState,
  nodeId: NodeId,
  runId: RunId,
  detail?: string,
): ReadinessResult<NotebookReadinessState> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  if (!isValidIdentifier(runId)) {
    return err({
      code: 'INVALID_RUN_ID',
      value: runId,
      message: 'Run ID must be a non-empty trimmed string.',
    });
  }

  const cell = state.cells.get(nodeId);
  if (cell === undefined || !state.graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the readiness state.`,
    });
  }

  if (
    (cell.executionStatus !== 'queued' && cell.executionStatus !== 'running') ||
    cell.activeRun === null
  ) {
    return err({
      code: 'INVALID_STATE_TRANSITION',
      nodeId,
      currentStatus: cell.executionStatus,
      attemptedAction: 'cancel',
      message: `Cannot cancel execution on '${nodeId}' from status '${cell.executionStatus}'.`,
    });
  }

  if (cell.activeRun.runId !== runId) {
    return err({
      code: 'RUN_ID_MISMATCH',
      nodeId,
      expectedRunId: cell.activeRun.runId,
      providedRunId: runId,
      message: `Expected active run '${cell.activeRun.runId}' on '${nodeId}', received '${runId}'.`,
    });
  }

  const blockedSet = new Set<NodeId>(getBlockedNodes(state.graph));
  const isBlocked = blockedSet.has(nodeId);
  const cancelledBeforeStart = cell.executionStatus === 'queued';
  const preserveCurrentResult =
    cancelledBeforeStart &&
    !isBlocked &&
    cell.freshness === 'fresh' &&
    cell.lastSuccessfulOutcome !== null &&
    doesRunStillMatchCurrentInputs(state, cell, cell.lastSuccessfulOutcome);

  const outcome = freezeOutcome({
    runId,
    status: 'cancelled',
    sourceRevision: cell.activeRun.sourceRevision,
    inputRunIds: cell.activeRun.inputRunIds,
    detail,
  });

  const nextCells = new Map<NodeId, CellReadinessState>(state.cells);
  nextCells.set(
    nodeId,
    freezeCell({
      ...cell,
      executionStatus: isBlocked ? 'blocked' : 'cancelled',
      freshness: isBlocked ? 'missing_dependency' : preserveCurrentResult ? 'fresh' : 'stale',
      activeRun: null,
      lastOutcome: outcome,
    }),
  );

  if (!preserveCurrentResult) {
    invalidateLiveDescendants(state.graph, nextCells, nodeId, blockedSet);
  }

  return ok(freezeState(state.graph, nextCells, state.usedRunIds));
}

// ---------------------------------------------------------------------------
// Public API — Pure Readiness & Scheduling Queries
// ---------------------------------------------------------------------------

/**
 * Reports whether `nodeId` currently holds a valid, up-to-date successful result.
 *
 * Validates `lastSuccessfulOutcome` provenance (`sourceRevision`, absence of missing
 * parents, exact live `'data'` parent `inputRunIds`, and recursive parent validity)
 * independently of `lastOutcome.status`, ensuring execution status and freshness
 * remain orthogonal (e.g., after cancelling a queued rerun before execution started).
 *
 * - Input/output contract: `(state, nodeId) => boolean`.
 * - Correctness invariant: Returns `true` iff `nodeId` is live, `freshness === 'fresh'`,
 *   not `'blocked'`, and `lastSuccessfulOutcome` matches current source and valid
 *   current upstream parent outputs. Returns `false` for unexecuted, stale, failed,
 *   post-start cancelled, blocked, or unknown nodes.
 * - Time complexity: O(|V| + |E|) worst-case across upstream DAG; O(1) when not `'fresh'`.
 * - Edge cases: Past successful results that became stale return `false`; pre-start
 *   cancelled reruns whose prior successful output provenance is unchanged return `true`.
 * - Error behavior: Never throws; returns `false` for absent nodes.
 */
export function isResultCurrent(state: NotebookReadinessState, nodeId: NodeId): boolean {
  return hasValidCurrentResult(state, nodeId);
}

/**
 * Computes the complete readiness and scheduling-eligibility view for a single live cell.
 *
 * - Input/output contract: `(state, nodeId) => ReadinessResult<CellReadinessView>`.
 * - Correctness invariants:
 *   1. `canExecuteNow` is `true` iff `blockingReasons.length === 0`.
 *   2. Missing required parents (direct or transitive) produce a `MISSING_REQUIRED_PARENTS`
 *      blocker; non-ready live `'data'` parents produce a `PREREQUISITES_NOT_READY` blocker.
 *   3. `'reference'` edges never create blockers.
 *   4. Deterministic ordering of `missingParents` and `blockingReasons`.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Root cell with no active run has `canExecuteNow: true`; cell with a
 *   transitive missing parent (even with zero direct missing parents) is ineligible.
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `NODE_NOT_FOUND` without mutating `state`.
 */
export function getCellReadiness(
  state: NotebookReadinessState,
  nodeId: NodeId,
): ReadinessResult<CellReadinessView> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }

  const cell = state.cells.get(nodeId);
  if (cell === undefined || !state.graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the readiness state.`,
    });
  }

  const directMissingRes = getMissingParents(state.graph, nodeId);
  const missingParents = directMissingRes.ok ? directMissingRes.value : Object.freeze([]);
  const blockingReasons: ExecutionBlockingReason[] = [];

  if ((cell.executionStatus === 'queued' || cell.executionStatus === 'running') && cell.activeRun !== null) {
    blockingReasons.push(
      Object.freeze({
        kind: 'EXECUTION_ACTIVE' as const,
        status: cell.executionStatus,
        runId: cell.activeRun.runId,
      }),
    );
  }

  const upstreamCheck = getUpstreamExecutionOrder(state.graph, nodeId);
  if (!upstreamCheck.ok && upstreamCheck.error.code === 'MISSING_REQUIRED_PARENTS') {
    blockingReasons.push(
      Object.freeze({
        kind: 'MISSING_REQUIRED_PARENTS' as const,
        missingParents: upstreamCheck.error.missingParents,
      }),
    );
  }

  const incomingIndex = buildIncomingDataIndex(state.graph);
  const currentMemo = new Map<NodeId, boolean>();
  const prereqBlockers = collectPrerequisiteBlockers(state, nodeId, incomingIndex, currentMemo);
  if (prereqBlockers.length > 0) {
    blockingReasons.push(
      Object.freeze({
        kind: 'PREREQUISITES_NOT_READY' as const,
        prerequisites: prereqBlockers,
      }),
    );
  }

  return ok(
    Object.freeze({
      cell,
      isResultCurrent: hasValidCurrentResult(state, nodeId, incomingIndex, currentMemo),
      canExecuteNow: blockingReasons.length === 0,
      needsExecution: cell.freshness === 'stale',
      missingParents,
      blockingReasons: Object.freeze(blockingReasons),
    }),
  );
}

/**
 * Returns all live cells that are immediately eligible for explicit execution,
 * in CORE-01 deterministic topological order.
 *
 * - Input/output contract: `(state, options?) => readonly NodeId[]`.
 *   - By default (`includeFresh: false`), returns eligible cells that currently need
 *     execution (`freshness === 'stale'`).
 *   - With `{ includeFresh: true }`, includes already-`'fresh'` cells eligible for
 *     manual re-execution.
 * - Correctness invariants:
 *   1. Deterministic order strictly matching CORE-01 `topologicalSort(state.graph)`
 *      (independent of node/edge insertion order).
 *   2. Excludes active (`'queued'`/`'running'`), blocked (`'missing_dependency'`), and
 *      cells whose live `'data'` parents lack a current valid output or are actively running.
 *   3. Pure query: performs no execution.
 * - Time complexity: O((|V| + |E|) log |V|) via a single topological provenance pass.
 * - Edge cases: Empty state returns `[]`; chain of unexecuted cells `A -> B -> C`
 *   returns `[A]` (only `A` has satisfied prerequisites).
 * - Error behavior: Never throws; returns `[]` if an externally corrupted graph has a cycle.
 */
export function getEligibleCells(
  state: NotebookReadinessState,
  options?: { readonly includeFresh?: boolean },
): readonly NodeId[] {
  const includeFresh = options?.includeFresh ?? false;
  const topoRes = topologicalSort(state.graph);
  if (!topoRes.ok) {
    return Object.freeze([]);
  }

  const blockedSet = new Set<NodeId>(getBlockedNodes(state.graph));
  const liveParents = new Map<NodeId, NodeId[]>();
  for (const edge of state.graph.edges.values()) {
    if (edge.kind !== 'data') continue;
    if (!state.graph.nodes.has(edge.source) || !state.graph.nodes.has(edge.target)) continue;
    let list = liveParents.get(edge.target);
    if (list === undefined) {
      list = [];
      liveParents.set(edge.target, list);
    }
    list.push(edge.source);
  }

  // Single topological DP pass: parents are always evaluated before children.
  const currentSet = new Set<NodeId>();
  const eligible: NodeId[] = [];

  for (const nodeId of topoRes.value) {
    const cell = state.cells.get(nodeId);
    if (cell === undefined) continue;
    const parents = liveParents.get(nodeId) ?? [];
    const isBlocked = blockedSet.has(nodeId);

    const lastSuccess = cell.lastSuccessfulOutcome;
    if (
      !isBlocked &&
      cell.freshness === 'fresh' &&
      cell.executionStatus !== 'blocked' &&
      lastSuccess !== null &&
      lastSuccess.status === 'succeeded' &&
      lastSuccess.sourceRevision === cell.sourceRevision &&
      parents.length === lastSuccess.inputRunIds.size
    ) {
      let provenanceValid = true;
      for (const parentId of parents) {
        const parentCell = state.cells.get(parentId);
        if (
          !currentSet.has(parentId) ||
          parentCell === undefined ||
          parentCell.lastSuccessfulOutcome?.runId !== lastSuccess.inputRunIds.get(parentId)
        ) {
          provenanceValid = false;
          break;
        }
      }
      if (provenanceValid) {
        currentSet.add(nodeId);
      }
    }

    if (isBlocked) continue;
    if (isExecutionActive(cell)) continue;
    if (!includeFresh && cell.freshness !== 'stale') continue;

    let allParentsReady = true;
    for (const parentId of parents) {
      const parentCell = state.cells.get(parentId);
      if (
        parentCell === undefined ||
        !currentSet.has(parentId) ||
        isExecutionActive(parentCell)
      ) {
        allParentsReady = false;
        break;
      }
    }

    if (allParentsReady) {
      eligible.push(nodeId);
    }
  }

  return Object.freeze(eligible);
}

/**
 * Computes a deterministic upstream execution plan for `targetNodeId` using CORE-01
 * `getUpstreamExecutionOrder` (PRD GR-07, TRD §5.1).
 *
 * - Input/output contract: `(state, targetNodeId) => ReadinessResult<ExecutionPlan>`.
 * - Correctness invariants:
 *   1. Rejects with `MISSING_REQUIRED_PARENTS` if `targetNodeId` or any transitive
 *      upstream `'data'` ancestor has a missing required parent.
 *   2. `orderedNodeIds` is the exact deterministic CORE-01 upstream topological order
 *      ending with `targetNodeId`.
 *   3. `staleNodeIds` preserves topological order and contains only cells needing execution
 *      (`freshness === 'stale'`).
 *   4. Missing parents on unrelated branches and `'reference'`-only neighbors do NOT
 *      block `targetNodeId`.
 *   5. Pure query: performs no automatic execution.
 * - Time complexity: O((|V| + |E|) log |V|).
 * - Edge cases: Fresh target with fresh ancestors returns `staleNodeIds: []` and full
 *   `orderedNodeIds` for explicit manual re-run.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `NODE_NOT_FOUND`, `CYCLE_DETECTED`,
 *   or `MISSING_REQUIRED_PARENTS` without mutating `state`.
 */
export function getExecutionPlan(
  state: NotebookReadinessState,
  targetNodeId: NodeId,
): ReadinessResult<ExecutionPlan> {
  const orderRes = getUpstreamExecutionOrder(state.graph, targetNodeId);
  if (!orderRes.ok) {
    return orderRes;
  }

  const orderedNodeIds = orderRes.value;
  const staleNodeIds: NodeId[] = [];
  const activeNodeIds: NodeId[] = [];

  for (const id of orderedNodeIds) {
    const cell = state.cells.get(id);
    if (cell === undefined) continue;
    if (cell.freshness === 'stale') {
      staleNodeIds.push(id);
    }
    if (cell.executionStatus === 'queued' || cell.executionStatus === 'running') {
      activeNodeIds.push(id);
    }
  }

  return ok(
    Object.freeze({
      targetNodeId,
      orderedNodeIds,
      staleNodeIds: Object.freeze(staleNodeIds),
      activeNodeIds: Object.freeze(activeNodeIds),
    }),
  );
}
