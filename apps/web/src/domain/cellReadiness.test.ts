import { describe, expect, it } from 'vitest';
import {
  createGraph,
  parseEdgeId,
  parseNodeId,
  type DependencyGraph,
  type EdgeId,
  type EdgeKind,
  type GraphEdge,
  type GraphResult,
  type NodeId,
} from './dependencyGraph';
import {
  addCell,
  cancelExecution,
  completeExecution,
  createEmptyReadinessState,
  createReadinessState,
  failExecution,
  getCellReadiness,
  getEligibleCells,
  getExecutionPlan,
  isResultCurrent,
  linkCells,
  markSourceEdited,
  parseRunId,
  queueExecution,
  removeCell,
  startExecution,
  unlinkCells,
  type NotebookReadinessState,
  type ReadinessResult,
  type RunId,
} from './cellReadiness';

// ---------------------------------------------------------------------------
// Deterministic test helpers
// ---------------------------------------------------------------------------

function unwrapGraph<T>(result: GraphResult<T>): T {
  if (!result.ok) {
    throw new Error(`Expected ok GraphResult, got ${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function unwrap<T>(result: ReadinessResult<T>): T {
  if (!result.ok) {
    throw new Error(`Expected ok ReadinessResult, got ${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function n(raw: string): NodeId {
  return unwrapGraph(parseNodeId(raw));
}

function e(raw: string): EdgeId {
  return unwrapGraph(parseEdgeId(raw));
}

function r(raw: string): RunId {
  return unwrap(parseRunId(raw));
}

function dataEdge(id: string, source: string, target: string): GraphEdge {
  return { id: e(id), kind: 'data', source: n(source), target: n(target) };
}

function refEdge(id: string, source: string, target: string): GraphEdge {
  return { id: e(id), kind: 'reference', source: n(source), target: n(target) };
}

function runToSuccess(
  state: NotebookReadinessState,
  nodeId: NodeId,
  runId: RunId,
  detail?: string,
): NotebookReadinessState {
  const s1 = unwrap(queueExecution(state, nodeId, runId));
  const s2 = unwrap(startExecution(s1, nodeId, runId));
  return unwrap(completeExecution(s2, nodeId, runId, detail));
}

function snapshotReadiness(state: NotebookReadinessState) {
  return {
    nodes: [...state.graph.nodes].sort(),
    edges: [...state.graph.edges.values()]
      .map((item) => ({ id: item.id, kind: item.kind, source: item.source, target: item.target }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    cells: [...state.cells.values()].map((c) => ({
      nodeId: c.nodeId,
      sourceRevision: c.sourceRevision,
      executionStatus: c.executionStatus,
      freshness: c.freshness,
      activeRunId: c.activeRun?.runId ?? null,
      lastOutcome: c.lastOutcome
        ? {
            runId: c.lastOutcome.runId,
            status: c.lastOutcome.status,
            sourceRevision: c.lastOutcome.sourceRevision,
            inputs: [...c.lastOutcome.inputRunIds.entries()],
            detail: c.lastOutcome.detail,
          }
        : null,
      lastSuccessRunId: c.lastSuccessfulOutcome?.runId ?? null,
    })),
    usedRunIds: [...state.usedRunIds],
  };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

// ---------------------------------------------------------------------------
// 1. Independent cells, unexecuted representation, and explicit outcomes
// ---------------------------------------------------------------------------

describe('independent cells and explicit execution lifecycle', () => {
  it('represents an unexecuted cell as idle + stale with null outcome and never fresh', () => {
    const empty = createEmptyReadinessState();
    expect(empty.cells.size).toBe(0);
    expect(getEligibleCells(empty)).toEqual([]);

    const s1 = unwrap(addCell(empty, n('A')));
    const cell = s1.cells.get(n('A'));
    expect(cell).toBeDefined();
    expect(cell?.executionStatus).toBe('idle');
    expect(cell?.freshness).toBe('stale');
    expect(cell?.sourceRevision).toBe(0);
    expect(cell?.activeRun).toBeNull();
    expect(cell?.lastOutcome).toBeNull();
    expect(cell?.lastSuccessfulOutcome).toBeNull();

    expect(isResultCurrent(s1, n('A'))).toBe(false);
    expect(getEligibleCells(s1)).toEqual([n('A')]);

    const view = unwrap(getCellReadiness(s1, n('A')));
    expect(view.isResultCurrent).toBe(false);
    expect(view.canExecuteNow).toBe(true);
    expect(view.needsExecution).toBe(true);
    expect(view.missingParents).toEqual([]);
    expect(view.blockingReasons).toEqual([]);
  });

  it('transitions explicitly through queued -> running -> succeeded, failed, and cancelled while preserving historical success', () => {
    let s = unwrap(addCell(createEmptyReadinessState(), n('A')));

    // 1) Explicit successful run
    s = unwrap(queueExecution(s, n('A'), r('run-1')));
    expect(s.cells.get(n('A'))?.executionStatus).toBe('queued');
    expect(s.cells.get(n('A'))?.freshness).toBe('stale');
    expect(getEligibleCells(s)).toEqual([]);

    s = unwrap(startExecution(s, n('A'), r('run-1')));
    expect(s.cells.get(n('A'))?.executionStatus).toBe('running');

    s = unwrap(completeExecution(s, n('A'), r('run-1'), 'ok'));
    expect(s.cells.get(n('A'))?.executionStatus).toBe('succeeded');
    expect(s.cells.get(n('A'))?.freshness).toBe('fresh');
    expect(s.cells.get(n('A'))?.lastOutcome?.runId).toBe(r('run-1'));
    expect(s.cells.get(n('A'))?.lastSuccessfulOutcome?.runId).toBe(r('run-1'));
    expect(isResultCurrent(s, n('A'))).toBe(true);
    expect(getEligibleCells(s)).toEqual([]);
    expect(getEligibleCells(s, { includeFresh: true })).toEqual([n('A')]);

    // 2) Manual re-run that fails preserves prior lastSuccessfulOutcome as historical
    s = unwrap(queueExecution(s, n('A'), r('run-2')));
    s = unwrap(startExecution(s, n('A'), r('run-2')));
    s = unwrap(failExecution(s, n('A'), r('run-2'), 'division by zero'));
    expect(s.cells.get(n('A'))?.executionStatus).toBe('failed');
    expect(s.cells.get(n('A'))?.freshness).toBe('stale');
    expect(s.cells.get(n('A'))?.lastOutcome?.status).toBe('failed');
    expect(s.cells.get(n('A'))?.lastOutcome?.detail).toBe('division by zero');
    expect(s.cells.get(n('A'))?.lastSuccessfulOutcome?.runId).toBe(r('run-1'));
    expect(isResultCurrent(s, n('A'))).toBe(false);
    expect(getEligibleCells(s)).toEqual([n('A')]);

    // 3) Cancel while queued
    s = unwrap(queueExecution(s, n('A'), r('run-3')));
    s = unwrap(cancelExecution(s, n('A'), r('run-3'), 'user cancelled before start'));
    expect(s.cells.get(n('A'))?.executionStatus).toBe('cancelled');
    expect(s.cells.get(n('A'))?.freshness).toBe('stale');
    expect(s.cells.get(n('A'))?.lastOutcome?.runId).toBe(r('run-3'));
    expect(s.cells.get(n('A'))?.lastSuccessfulOutcome?.runId).toBe(r('run-1'));
    expect(isResultCurrent(s, n('A'))).toBe(false);

    // 4) Cancel while running
    s = unwrap(queueExecution(s, n('A'), r('run-4')));
    s = unwrap(startExecution(s, n('A'), r('run-4')));
    s = unwrap(cancelExecution(s, n('A'), r('run-4'), 'user cancelled mid-run'));
    expect(s.cells.get(n('A'))?.executionStatus).toBe('cancelled');
    expect(s.cells.get(n('A'))?.freshness).toBe('stale');
    expect(s.cells.get(n('A'))?.lastOutcome?.runId).toBe(r('run-4'));
    expect(s.cells.get(n('A'))?.lastSuccessfulOutcome?.runId).toBe(r('run-1'));
  });
});

// ---------------------------------------------------------------------------
// 2. Dependency chains and branching DAGs
// ---------------------------------------------------------------------------

describe('dependency chains and branching DAGs', () => {
  it('enforces prerequisite readiness along chains and diamond DAGs with deterministic plans', () => {
    // Diamond + merge: A -> B -> D, A -> C -> D, E -> D
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B'), n('C'), n('D'), n('E')],
        edges: [
          dataEdge('eAB', 'A', 'B'),
          dataEdge('eAC', 'A', 'C'),
          dataEdge('eBD', 'B', 'D'),
          dataEdge('eCD', 'C', 'D'),
          dataEdge('eED', 'E', 'D'),
        ],
      }),
    );

    let s = unwrap(createReadinessState(graph));

    // Only roots A and E are eligible initially
    expect(getEligibleCells(s)).toEqual([n('A'), n('E')]);

    // Attempting to execute B or D before prerequisites are fresh fails
    const earlyB = queueExecution(s, n('B'), r('r-early-b'));
    expect(earlyB.ok).toBe(false);
    if (!earlyB.ok) {
      expect(earlyB.error.code).toBe('PREREQUISITES_NOT_READY');
    }

    const planD = unwrap(getExecutionPlan(s, n('D')));
    expect(planD.orderedNodeIds).toEqual([n('A'), n('B'), n('C'), n('E'), n('D')]);
    expect(planD.staleNodeIds).toEqual([n('A'), n('B'), n('C'), n('E'), n('D')]);
    expect(planD.activeNodeIds).toEqual([]);

    // Execute A -> now B, C, E are eligible (still not D)
    s = runToSuccess(s, n('A'), r('rA1'));
    expect(getEligibleCells(s)).toEqual([n('B'), n('C'), n('E')]);
    expect(unwrap(getExecutionPlan(s, n('D'))).staleNodeIds).toEqual([
      n('B'),
      n('C'),
      n('E'),
      n('D'),
    ]);

    // Execute B and C -> D still blocked by unexecuted E
    s = runToSuccess(s, n('B'), r('rB1'));
    s = runToSuccess(s, n('C'), r('rC1'));
    expect(getEligibleCells(s)).toEqual([n('E')]);
    const dView = unwrap(getCellReadiness(s, n('D')));
    expect(dView.canExecuteNow).toBe(false);
    expect(dView.blockingReasons).toEqual([
      {
        kind: 'PREREQUISITES_NOT_READY',
        prerequisites: [
          {
            nodeId: n('E'),
            executionStatus: 'idle',
            freshness: 'stale',
            hasCurrentResult: false,
          },
        ],
      },
    ]);

    // Execute E -> D is now eligible
    s = runToSuccess(s, n('E'), r('rE1'));
    expect(getEligibleCells(s)).toEqual([n('D')]);

    // Execute D -> records exact consumed parent runIds
    s = runToSuccess(s, n('D'), r('rD1'));
    expect(isResultCurrent(s, n('D'))).toBe(true);
    expect([...s.cells.get(n('D'))!.lastSuccessfulOutcome!.inputRunIds.entries()]).toEqual([
      [n('B'), r('rB1')],
      [n('C'), r('rC1')],
      [n('E'), r('rE1')],
    ]);
    expect(getEligibleCells(s)).toEqual([]);
    expect(unwrap(getExecutionPlan(s, n('D'))).staleNodeIds).toEqual([]);

    // Re-running A manually invalidates B, C, D (not E!) and does not auto-run them
    s = runToSuccess(s, n('A'), r('rA2'));
    expect(isResultCurrent(s, n('A'))).toBe(true);
    expect(isResultCurrent(s, n('E'))).toBe(true);
    expect(s.cells.get(n('B'))?.freshness).toBe('stale');
    expect(s.cells.get(n('C'))?.freshness).toBe('stale');
    expect(s.cells.get(n('D'))?.freshness).toBe('stale');
    expect(s.cells.get(n('D'))?.executionStatus).toBe('succeeded'); // historical outcome preserved
    expect(isResultCurrent(s, n('D'))).toBe(false);
    expect(getEligibleCells(s)).toEqual([n('B'), n('C')]);
  });
});

// ---------------------------------------------------------------------------
// 3. Source edits, transitive invalidation, and in-flight staleness protection
// ---------------------------------------------------------------------------

describe('source edits and transitive invalidation', () => {
  it('marks edited cell and live data descendants stale without auto-executing or losing historical outcomes', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B'), n('C'), n('X')],
        edges: [dataEdge('eAB', 'A', 'B'), dataEdge('eBC', 'B', 'C')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));
    s = runToSuccess(s, n('C'), r('rC1'));
    s = runToSuccess(s, n('X'), r('rX1'));

    const edited = unwrap(markSourceEdited(s, n('A')));
    expect(edited.editedNodeId).toBe(n('A'));
    expect(edited.newSourceRevision).toBe(1);
    expect(edited.invalidatedNodeIds).toEqual([n('B'), n('C')]);

    const s1 = edited.state;
    // A, B, C are stale while preserving historical 'succeeded' outcome; X stays fresh
    for (const id of [n('A'), n('B'), n('C')]) {
      expect(s1.cells.get(id)?.freshness).toBe('stale');
      expect(s1.cells.get(id)?.executionStatus).toBe('succeeded');
      expect(isResultCurrent(s1, id)).toBe(false);
      expect(s1.cells.get(id)?.lastSuccessfulOutcome).not.toBeNull();
    }
    expect(s1.cells.get(n('X'))?.freshness).toBe('fresh');
    expect(isResultCurrent(s1, n('X'))).toBe(true);

    // Dependent B cannot execute against stale parent A
    const runB = queueExecution(s1, n('B'), r('rB2'));
    expect(runB.ok).toBe(false);
    if (!runB.ok) expect(runB.error.code).toBe('PREREQUISITES_NOT_READY');
  });

  it('invalidates target and descendants when linking or unlinking a live data edge between fresh cells', () => {
    let s = createEmptyReadinessState();
    s = unwrap(addCell(s, n('A')));
    s = unwrap(addCell(s, n('B')));
    s = unwrap(addCell(s, n('C')));
    s = unwrap(linkCells(s, dataEdge('eBC', 'B', 'C')));

    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));
    s = runToSuccess(s, n('C'), r('rC1'));
    expect(isResultCurrent(s, n('A'))).toBe(true);
    expect(isResultCurrent(s, n('B'))).toBe(true);
    expect(isResultCurrent(s, n('C'))).toBe(true);

    // Linking fresh A -> fresh B invalidates B and C (B never consumed A!), while A stays fresh
    s = unwrap(linkCells(s, dataEdge('eAB', 'A', 'B')));
    expect(isResultCurrent(s, n('A'))).toBe(true);
    expect(s.cells.get(n('B'))?.freshness).toBe('stale');
    expect(s.cells.get(n('C'))?.freshness).toBe('stale');
    expect(isResultCurrent(s, n('B'))).toBe(false);
    expect(isResultCurrent(s, n('C'))).toBe(false);

    // Re-run B and C to fresh, then unlink A -> B -> B and C become stale while A stays fresh
    s = runToSuccess(s, n('B'), r('rB2'));
    s = runToSuccess(s, n('C'), r('rC2'));
    expect(isResultCurrent(s, n('C'))).toBe(true);

    const unlinked = unwrap(unlinkCells(s, e('eAB')));
    expect(unlinked.invalidatedNodeIds).toEqual([n('B'), n('C')]);
    expect(isResultCurrent(unlinked.state, n('A'))).toBe(true);
    expect(unlinked.state.cells.get(n('B'))?.freshness).toBe('stale');
    expect(unlinked.state.cells.get(n('C'))?.freshness).toBe('stale');
    expect(isResultCurrent(unlinked.state, n('B'))).toBe(false);
    expect(isResultCurrent(unlinked.state, n('C'))).toBe(false);
  });

  it('prevents an in-flight run from being marked fresh when source or upstream inputs change mid-run', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));

    // Start running B against A's rA1 (B.sourceRevision = 0)
    s = unwrap(queueExecution(s, n('B'), r('rB1')));
    s = unwrap(startExecution(s, n('B'), r('rB1')));

    // Edit B while B is running -> B.sourceRevision becomes 1
    s = unwrap(markSourceEdited(s, n('B'))).state;
    expect(s.cells.get(n('B'))?.executionStatus).toBe('running');
    expect(s.cells.get(n('B'))?.sourceRevision).toBe(1);

    // B's in-flight run rB1 finishes -> recorded as historical success, but freshness stays 'stale'!
    s = unwrap(completeExecution(s, n('B'), r('rB1')));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('succeeded');
    expect(s.cells.get(n('B'))?.freshness).toBe('stale');
    expect(s.cells.get(n('B'))?.lastSuccessfulOutcome?.runId).toBe(r('rB1'));
    expect(s.cells.get(n('B'))?.lastSuccessfulOutcome?.sourceRevision).toBe(0);
    expect(isResultCurrent(s, n('B'))).toBe(false);

    // Also test upstream change while B is running
    s = unwrap(queueExecution(s, n('B'), r('rB2')));
    s = unwrap(startExecution(s, n('B'), r('rB2')));
    // Parent A is edited and re-run to rA2 while B is still running against rA1
    s = unwrap(markSourceEdited(s, n('A'))).state;
    s = runToSuccess(s, n('A'), r('rA2'));
    s = unwrap(completeExecution(s, n('B'), r('rB2')));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('succeeded');
    expect(s.cells.get(n('B'))?.freshness).toBe('stale');
    expect(isResultCurrent(s, n('B'))).toBe(false);
  });

  it('drops superseded queued runs back to idle when source or upstream changes', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = unwrap(queueExecution(s, n('B'), r('rB1')));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('queued');

    // Editing A drops queued B back to idle so B cannot start against stale rA1
    s = unwrap(markSourceEdited(s, n('A'))).state;
    expect(s.cells.get(n('B'))?.executionStatus).toBe('idle');
    expect(s.cells.get(n('B'))?.activeRun).toBeNull();
    expect(s.cells.get(n('B'))?.freshness).toBe('stale');

    const startStale = startExecution(s, n('B'), r('rB1'));
    expect(startStale.ok).toBe(false);
    if (!startStale.ok) expect(startStale.error.code).toBe('INVALID_STATE_TRANSITION');
  });
});

// ---------------------------------------------------------------------------
// 4. Parent deletion, restoration, and missing required dependencies
// ---------------------------------------------------------------------------

describe('parent deletion, restoration, and missing dependencies', () => {
  it('propagates missing_dependency on parent removal and recovers to stale (never fresh) on restore or unlink', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [dataEdge('eAB', 'A', 'B'), dataEdge('eBC', 'B', 'C')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));
    s = runToSuccess(s, n('C'), r('rC1'));

    // Delete parent A -> B and C preserved, blocked + missing_dependency, historical outcomes kept
    const removed = unwrap(removeCell(s, n('A')));
    expect(removed.newlyBlockedNodeIds).toEqual([n('B'), n('C')]);
    const sBlocked = removed.state;

    for (const id of [n('B'), n('C')]) {
      expect(sBlocked.cells.get(id)?.executionStatus).toBe('blocked');
      expect(sBlocked.cells.get(id)?.freshness).toBe('missing_dependency');
      expect(sBlocked.cells.get(id)?.lastSuccessfulOutcome).not.toBeNull();
      expect(isResultCurrent(sBlocked, id)).toBe(false);
    }
    expect(getEligibleCells(sBlocked)).toEqual([]);

    const queueB = queueExecution(sBlocked, n('B'), r('rB-blocked'));
    expect(queueB.ok).toBe(false);
    if (!queueB.ok) expect(queueB.error.code).toBe('MISSING_REQUIRED_PARENTS');

    const planC = getExecutionPlan(sBlocked, n('C'));
    expect(planC.ok).toBe(false);
    if (!planC.ok) expect(planC.error.code).toBe('MISSING_REQUIRED_PARENTS');

    // Path 1: Restore A via addCell -> B and C recover to idle + stale (NEVER fresh!)
    const sRestored = unwrap(addCell(sBlocked, n('A')));
    expect(sRestored.cells.get(n('A'))?.executionStatus).toBe('idle');
    expect(sRestored.cells.get(n('A'))?.freshness).toBe('stale');
    for (const id of [n('B'), n('C')]) {
      expect(sRestored.cells.get(id)?.executionStatus).toBe('idle');
      expect(sRestored.cells.get(id)?.freshness).toBe('stale');
      expect(sRestored.cells.get(id)?.lastSuccessfulOutcome).not.toBeNull();
      expect(isResultCurrent(sRestored, id)).toBe(false);
    }
    // Only A is eligible until A runs freshly
    expect(getEligibleCells(sRestored)).toEqual([n('A')]);

    // Path 2: Detach missing-parent edge eAB via unlinkCells -> B and C recover to idle + stale
    const unlinked = unwrap(unlinkCells(sBlocked, e('eAB')));
    expect(unlinked.recoveredNodeIds).toEqual([n('B'), n('C')]);
    expect(unlinked.state.cells.get(n('B'))?.executionStatus).toBe('idle');
    expect(unlinked.state.cells.get(n('B'))?.freshness).toBe('stale');
    expect(unlinked.state.cells.get(n('C'))?.executionStatus).toBe('idle');
    expect(unlinked.state.cells.get(n('C'))?.freshness).toBe('stale');
    expect(isResultCurrent(unlinked.state, n('B'))).toBe(false);
    expect(getEligibleCells(unlinked.state)).toEqual([n('B')]);
  });

  it('keeps a cell blocked until ALL missing parents are resolved and preserves parents when deleting a child', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('B')],
        edges: [dataEdge('e1', 'M1', 'B'), dataEdge('e2', 'M2', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('blocked');
    expect(s.cells.get(n('B'))?.freshness).toBe('missing_dependency');

    // Restoring only M1 leaves B blocked because M2 is still missing
    s = unwrap(addCell(s, n('M1')));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('blocked');
    expect(s.cells.get(n('B'))?.freshness).toBe('missing_dependency');

    // Restoring M2 unblocks B to idle + stale
    s = unwrap(addCell(s, n('M2')));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('idle');
    expect(s.cells.get(n('B'))?.freshness).toBe('stale');

    // Execute M1, M2, B -> then delete child B -> M1 and M2 stay fresh & succeeded!
    s = runToSuccess(s, n('M1'), r('rM1'));
    s = runToSuccess(s, n('M2'), r('rM2'));
    s = runToSuccess(s, n('B'), r('rB'));

    const removedChild = unwrap(removeCell(s, n('B')));
    expect(removedChild.newlyBlockedNodeIds).toEqual([]);
    expect(removedChild.state.cells.get(n('M1'))?.executionStatus).toBe('succeeded');
    expect(removedChild.state.cells.get(n('M1'))?.freshness).toBe('fresh');
    expect(isResultCurrent(removedChild.state, n('M1'))).toBe(true);
    expect(removedChild.state.cells.get(n('M2'))?.executionStatus).toBe('succeeded');
    expect(removedChild.state.cells.get(n('M2'))?.freshness).toBe('fresh');
    expect(isResultCurrent(removedChild.state, n('M2'))).toBe(true);
  });

  it('handles parent deletion while child is running without marking late completion fresh', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = unwrap(queueExecution(s, n('B'), r('rB1')));
    s = unwrap(startExecution(s, n('B'), r('rB1')));

    // Delete parent A while B is running
    s = unwrap(removeCell(s, n('A'))).state;
    expect(s.cells.get(n('B'))?.executionStatus).toBe('running');
    expect(s.cells.get(n('B'))?.freshness).toBe('missing_dependency');

    // Late completion settles B into blocked + missing_dependency while recording historical outcome
    s = unwrap(completeExecution(s, n('B'), r('rB1')));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('blocked');
    expect(s.cells.get(n('B'))?.freshness).toBe('missing_dependency');
    expect(s.cells.get(n('B'))?.lastSuccessfulOutcome?.runId).toBe(r('rB1'));
    expect(isResultCurrent(s, n('B'))).toBe(false);
  });

  it('does not block live parents when a loaded graph contains a missing child edge', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('Root'), n('A')],
        edges: [dataEdge('e1', 'Root', 'A'), dataEdge('e2', 'A', 'GhostChild')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    expect(s.cells.get(n('Root'))?.executionStatus).toBe('idle');
    expect(s.cells.get(n('A'))?.executionStatus).toBe('idle');
    expect(getEligibleCells(s)).toEqual([n('Root')]);

    s = runToSuccess(s, n('Root'), r('rRoot'));
    s = runToSuccess(s, n('A'), r('rA'));
    expect(isResultCurrent(s, n('A'))).toBe(true);

    // Unlinking dangling-child edge does not invalidate live parent A
    const unlinked = unwrap(unlinkCells(s, e('e2')));
    expect(unlinked.invalidatedNodeIds).toEqual([]);
    expect(isResultCurrent(unlinked.state, n('A'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. Reference-only relationships
// ---------------------------------------------------------------------------

describe('reference-only relationships have zero execution effect', () => {
  it('allows bidirectional/cyclic references without blocking, invalidating, or altering eligibility', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [
          refEdge('rAB', 'A', 'B'),
          refEdge('rBA', 'B', 'A'),
          refEdge('rBC', 'B', 'C'),
          refEdge('rCA', 'C', 'A'),
        ],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    // All three cells are independently eligible despite reference cycle
    expect(getEligibleCells(s)).toEqual([n('A'), n('B'), n('C')]);
    expect(unwrap(getExecutionPlan(s, n('C'))).orderedNodeIds).toEqual([n('C')]);

    // Execute B while A and C remain unexecuted
    s = runToSuccess(s, n('B'), r('rB1'));
    expect(isResultCurrent(s, n('B'))).toBe(true);

    // Edit A -> B remains fresh (reference edge never invalidates!)
    const editedA = unwrap(markSourceEdited(s, n('A')));
    expect(editedA.invalidatedNodeIds).toEqual([]);
    s = editedA.state;
    expect(isResultCurrent(s, n('B'))).toBe(true);

    // Fail A -> B remains fresh
    s = unwrap(queueExecution(s, n('A'), r('rA-fail')));
    s = unwrap(startExecution(s, n('A'), r('rA-fail')));
    s = unwrap(failExecution(s, n('A'), r('rA-fail'), 'boom'));
    expect(isResultCurrent(s, n('B'))).toBe(true);

    // Delete A -> B remains fresh and unblocked (broken reference does NOT block!)
    const removedA = unwrap(removeCell(s, n('A')));
    expect(removedA.newlyBlockedNodeIds).toEqual([]);
    s = removedA.state;
    expect(s.cells.get(n('B'))?.executionStatus).toBe('succeeded');
    expect(s.cells.get(n('B'))?.freshness).toBe('fresh');
    expect(isResultCurrent(s, n('B'))).toBe(true);

    // Linking and unlinking a new reference edge between C and B leaves B fresh
    s = unwrap(linkCells(s, refEdge('rCB', 'C', 'B')));
    expect(isResultCurrent(s, n('B'))).toBe(true);
    s = unwrap(unlinkCells(s, e('rCB'))).state;
    expect(isResultCurrent(s, n('B'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 6. Invalid state transitions & immutability on rejection
// ---------------------------------------------------------------------------

describe('invalid state transitions', () => {
  it('rejects all invalid lifecycle transitions and duplicate/mismatched run IDs without mutating state', () => {
    const sIdle = unwrap(addCell(createEmptyReadinessState(), n('A')));
    const snapIdle = snapshotReadiness(sIdle);

    // Invalid from idle
    const badFromIdle: Array<ReadinessResult<unknown>> = [
      startExecution(sIdle, n('A'), r('r1')),
      completeExecution(sIdle, n('A'), r('r1')),
      failExecution(sIdle, n('A'), r('r1')),
      cancelExecution(sIdle, n('A'), r('r1')),
      queueExecution(sIdle, n('Unknown'), r('r1')),
      queueExecution(sIdle, '' as NodeId, r('r1')),
      queueExecution(sIdle, n('A'), '' as RunId),
      markSourceEdited(sIdle, n('Unknown')),
      getCellReadiness(sIdle, n('Unknown')),
      getExecutionPlan(sIdle, n('Unknown')),
    ];
    for (const attempt of badFromIdle) {
      expect(attempt.ok).toBe(false);
      expect(snapshotReadiness(sIdle)).toEqual(snapIdle);
    }

    // Invalid from queued
    const sQueued = unwrap(queueExecution(sIdle, n('A'), r('r1')));
    const snapQueued = snapshotReadiness(sQueued);
    const badFromQueued = [
      queueExecution(sQueued, n('A'), r('r2')), // already active
      startExecution(sQueued, n('A'), r('wrong-id')), // run id mismatch
      completeExecution(sQueued, n('A'), r('r1')), // cannot complete before start
      failExecution(sQueued, n('A'), r('r1')), // cannot fail before start
      cancelExecution(sQueued, n('A'), r('wrong-id')), // run id mismatch
    ];
    for (const attempt of badFromQueued) {
      expect(attempt.ok).toBe(false);
      expect(snapshotReadiness(sQueued)).toEqual(snapQueued);
    }

    // Invalid from running
    const sRunning = unwrap(startExecution(sQueued, n('A'), r('r1')));
    const snapRunning = snapshotReadiness(sRunning);
    const badFromRunning = [
      queueExecution(sRunning, n('A'), r('r2')), // already active
      startExecution(sRunning, n('A'), r('r1')), // already running
      completeExecution(sRunning, n('A'), r('wrong-id')),
      failExecution(sRunning, n('A'), r('wrong-id')),
      cancelExecution(sRunning, n('A'), r('wrong-id')),
    ];
    for (const attempt of badFromRunning) {
      expect(attempt.ok).toBe(false);
      expect(snapshotReadiness(sRunning)).toEqual(snapRunning);
    }

    // Duplicate RunId rejected even after previous run finished
    const sDone = unwrap(completeExecution(sRunning, n('A'), r('r1')));
    const snapDone = snapshotReadiness(sDone);
    const dupRun = queueExecution(sDone, n('A'), r('r1'));
    expect(dupRun.ok).toBe(false);
    if (!dupRun.ok) expect(dupRun.error.code).toBe('DUPLICATE_RUN_ID');
    expect(snapshotReadiness(sDone)).toEqual(snapDone);

    // Invalid run ID parser
    for (const bad of ['', '  ', ' r1', 'r1 ', null, undefined, 123]) {
      const parsed = parseRunId(bad);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error.code).toBe('INVALID_RUN_ID');
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Repeated edits and idempotence
// ---------------------------------------------------------------------------

describe('repeated edits and idempotence', () => {
  it('increments sourceRevision monotonically while remaining idempotent on freshness, outcomes, and blocked state', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B'), n('Blocked')],
        edges: [dataEdge('eAB', 'A', 'B'), dataEdge('eMB', 'MissingParent', 'Blocked')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));

    const edit1 = unwrap(markSourceEdited(s, n('A')));
    const edit2 = unwrap(markSourceEdited(edit1.state, n('A')));
    const edit3 = unwrap(markSourceEdited(edit2.state, n('A')));

    expect(edit1.newSourceRevision).toBe(1);
    expect(edit2.newSourceRevision).toBe(2);
    expect(edit3.newSourceRevision).toBe(3);

    // Freshness, execution status, historical outcomes, and eligible set are idempotent across repeated edits
    expect(edit3.state.cells.get(n('A'))?.freshness).toBe('stale');
    expect(edit3.state.cells.get(n('B'))?.freshness).toBe('stale');
    expect(edit3.state.cells.get(n('B'))?.lastSuccessfulOutcome?.runId).toBe(r('rB1'));
    expect(getEligibleCells(edit3.state)).toEqual(getEligibleCells(edit1.state));
    expect(unwrap(getExecutionPlan(edit3.state, n('B')))).toEqual(
      unwrap(getExecutionPlan(edit1.state, n('B'))),
    );

    // Repeated edits on a blocked cell keep blocked + missing_dependency intact
    const blockedEdit1 = unwrap(markSourceEdited(edit3.state, n('Blocked')));
    const blockedEdit2 = unwrap(markSourceEdited(blockedEdit1.state, n('Blocked')));
    expect(blockedEdit2.newSourceRevision).toBe(2);
    expect(blockedEdit2.state.cells.get(n('Blocked'))?.executionStatus).toBe('blocked');
    expect(blockedEdit2.state.cells.get(n('Blocked'))?.freshness).toBe('missing_dependency');
  });
});

// ---------------------------------------------------------------------------
// 8. Determinism independent of insertion order & property invariants
// ---------------------------------------------------------------------------

describe('deterministic behavior and property-oriented invariants', () => {
  it('produces identical state ordering, eligibility, and plans regardless of node/edge insertion order', () => {
    const nodes = [n('cell-10'), n('cell-2'), n('Alpha'), n('beta'), n('Gamma')];
    const edges = [
      dataEdge('e1', 'cell-10', 'beta'),
      dataEdge('e2', 'cell-2', 'beta'),
      dataEdge('e3', 'Alpha', 'Gamma'),
      refEdge('r1', 'Gamma', 'cell-10'),
    ];

    const base = unwrap(createReadinessState(unwrapGraph(createGraph({ nodes, edges }))));
    const baseSnap = snapshotReadiness(base);
    const baseEligible = getEligibleCells(base);
    const basePlanBeta = unwrap(getExecutionPlan(base, n('beta')));

    const rng = mulberry32(20261119);
    for (let trial = 0; trial < 20; trial += 1) {
      const permuted = unwrap(
        createReadinessState(
          unwrapGraph(
            createGraph({
              nodes: shuffle(nodes, rng),
              edges: shuffle(edges, rng),
            }),
          ),
        ),
      );
      expect(snapshotReadiness(permuted)).toEqual(baseSnap);
      expect([...permuted.cells.keys()]).toEqual([...base.cells.keys()]);
      expect(getEligibleCells(permuted)).toEqual(baseEligible);
      expect(unwrap(getExecutionPlan(permuted, n('beta')))).toEqual(basePlanBeta);
    }
  });

  it('maintains freshness monotonicity, missing-dependency alignment, and eligible-cell equivalence across 150 seeded operations', () => {
    const rng = mulberry32(0xc02e0002);
    const pool = Array.from({ length: 8 }, (_, i) => n(`n-${i}`));
    let state = createEmptyReadinessState();
    let edgeSeq = 0;
    let runSeq = 0;

    for (let step = 0; step < 150; step += 1) {
      const op = Math.floor(rng() * 8);
      const pickNode = () => pool[Math.floor(rng() * pool.length)];

      if (op === 0) {
        const res = addCell(state, pickNode());
        if (res.ok) state = res.value;
      } else if (op === 1) {
        const res = removeCell(state, pickNode());
        if (res.ok) state = res.value.state;
      } else if (op === 2) {
        edgeSeq += 1;
        const kind: EdgeKind = rng() < 0.75 ? 'data' : 'reference';
        const res = linkCells(state, {
          id: e(`e-${edgeSeq}`),
          kind,
          source: pickNode(),
          target: pickNode(),
        });
        if (res.ok) state = res.value;
      } else if (op === 3) {
        const ids = [...state.graph.edges.keys()];
        if (ids.length > 0) {
          const res = unlinkCells(state, ids[Math.floor(rng() * ids.length)]);
          if (res.ok) state = res.value.state;
        }
      } else if (op === 4) {
        const res = markSourceEdited(state, pickNode());
        if (res.ok) state = res.value.state;
      } else if (op === 5) {
        const eligible = getEligibleCells(state, { includeFresh: rng() < 0.35 });
        if (eligible.length > 0) {
          const target = eligible[Math.floor(rng() * eligible.length)];
          runSeq += 1;
          const res = queueExecution(state, target, r(`run-${runSeq}`));
          if (res.ok) state = res.value;
        }
      } else if (op === 6) {
        const queued = [...state.cells.values()].filter((c) => c.executionStatus === 'queued');
        if (queued.length > 0) {
          const target = queued[Math.floor(rng() * queued.length)];
          const res =
            rng() < 0.7
              ? startExecution(state, target.nodeId, target.activeRun!.runId)
              : cancelExecution(state, target.nodeId, target.activeRun!.runId);
          if (res.ok) state = res.value;
        }
      } else {
        const running = [...state.cells.values()].filter((c) => c.executionStatus === 'running');
        if (running.length > 0) {
          const target = running[Math.floor(rng() * running.length)];
          const roll = rng();
          const res =
            roll < 0.6
              ? completeExecution(state, target.nodeId, target.activeRun!.runId)
              : roll < 0.8
                ? failExecution(state, target.nodeId, target.activeRun!.runId)
                : cancelExecution(state, target.nodeId, target.activeRun!.runId);
          if (res.ok) state = res.value;
        }
      }

      // Invariant 1: 1-to-1 correspondence between graph.nodes and cells
      expect(state.cells.size).toBe(state.graph.nodes.size);
      for (const id of state.graph.nodes) {
        expect(state.cells.has(id)).toBe(true);
      }

      // Invariant 2: Freshness and provenance validity stay orthogonal to pre-start cancelled lastOutcome
      for (const cell of state.cells.values()) {
        if (cell.freshness === 'fresh') {
          expect(cell.lastSuccessfulOutcome).not.toBeNull();
          expect(cell.lastSuccessfulOutcome?.sourceRevision).toBe(cell.sourceRevision);
          expect(isResultCurrent(state, cell.nodeId)).toBe(true);
        } else {
          expect(isResultCurrent(state, cell.nodeId)).toBe(false);
        }
        if (cell.executionStatus !== 'running') {
          expect(cell.executionStatus === 'blocked').toBe(cell.freshness === 'missing_dependency');
        }
      }

      // Invariant 3: Freshness monotonicity across all live data edges
      for (const edge of state.graph.edges.values()) {
        if (edge.kind !== 'data') continue;
        const src = state.cells.get(edge.source);
        const dst = state.cells.get(edge.target);
        if (src !== undefined && dst !== undefined && dst.freshness === 'fresh') {
          expect(src.freshness).toBe('fresh');
          expect(src.lastSuccessfulOutcome).not.toBeNull();
        }
      }

      // Invariant 4: getEligibleCells matches getCellReadiness exactly (both default and includeFresh)
      const fastEligible = getEligibleCells(state);
      const fastEligibleAll = getEligibleCells(state, { includeFresh: true });
      for (const id of state.graph.nodes) {
        const view = unwrap(getCellReadiness(state, id));
        expect(view.isResultCurrent).toBe(isResultCurrent(state, id));
        expect(fastEligible.includes(id)).toBe(view.canExecuteNow && view.needsExecution);
        expect(fastEligibleAll.includes(id)).toBe(view.canExecuteNow);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 9. Isolation of caller-owned inputs & runtime immutability
// ---------------------------------------------------------------------------

describe('isolation of caller-owned inputs and runtime immutability', () => {
  it('isolates readiness state from post-call mutations of external graph objects and blocks runtime collection mutation', () => {
    const rawNodes = new Set<NodeId>([n('A'), n('B')]);
    const mutableEdge: { id: EdgeId; kind: EdgeKind; source: NodeId; target: NodeId } = {
      id: e('eAB'),
      kind: 'data',
      source: n('A'),
      target: n('B'),
    };
    const rawEdges = new Map<EdgeId, GraphEdge>([[e('eAB'), mutableEdge]]);
    const externalGraph: DependencyGraph = { nodes: rawNodes, edges: rawEdges };

    let state = unwrap(createReadinessState(externalGraph));

    // Mutate caller-owned objects after construction
    rawNodes.add(n('Injected'));
    rawNodes.delete(n('A'));
    mutableEdge.source = n('B');
    mutableEdge.target = n('A');
    rawEdges.clear();

    expect([...state.graph.nodes].sort()).toEqual([n('A'), n('B')]);
    expect(state.graph.edges.get(e('eAB'))).toEqual(dataEdge('eAB', 'A', 'B'));
    expect([...state.cells.keys()]).toEqual([n('A'), n('B')]);

    // Execute A and B so activeRun / inputRunIds / lastOutcome are populated
    state = runToSuccess(state, n('A'), r('rA1'));
    state = runToSuccess(state, n('B'), r('rB1'));

    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.cells)).toBe(true);
    expect(Object.isFrozen(state.usedRunIds)).toBe(true);

    const cellB = state.cells.get(n('B'))!;
    expect(Object.isFrozen(cellB)).toBe(true);
    expect(Object.isFrozen(cellB.lastOutcome)).toBe(true);
    expect(Object.isFrozen(cellB.lastOutcome!.inputRunIds)).toBe(true);

    // Mutator methods are absent and prototype hijacking throws TypeError
    expect('set' in state.cells).toBe(false);
    expect('delete' in state.cells).toBe(false);
    expect('clear' in state.cells).toBe(false);
    expect('add' in state.usedRunIds).toBe(false);
    expect('set' in cellB.lastOutcome!.inputRunIds).toBe(false);

    expect(() => Map.prototype.set.call(state.cells, n('Z'), cellB)).toThrow(TypeError);
    expect(() => Set.prototype.add.call(state.usedRunIds, r('r-hijack'))).toThrow(TypeError);
    expect(() =>
      Map.prototype.set.call(cellB.lastOutcome!.inputRunIds, n('Z'), r('r-hijack')),
    ).toThrow(TypeError);

    // forEach passes frozen readonly facade, never mutable backing collection
    state.cells.forEach((_value, _key, receiver) => {
      expect(receiver).toBe(state.cells);
      expect('set' in receiver).toBe(false);
    });
    state.usedRunIds.forEach((_value, _v2, receiver) => {
      expect(receiver).toBe(state.usedRunIds);
      expect('add' in receiver).toBe(false);
    });

    // Rejects cyclic external graph cleanly
    const cyclicExternal: DependencyGraph = {
      nodes: new Set([n('X'), n('Y')]),
      edges: new Map([
        [e('c1'), dataEdge('c1', 'X', 'Y')],
        [e('c2'), dataEdge('c2', 'Y', 'X')],
      ]),
    };
    const cyclicRes = createReadinessState(cyclicExternal);
    expect(cyclicRes.ok).toBe(false);
    if (!cyclicRes.ok) expect(cyclicRes.error.code).toBe('CYCLE_DETECTED');
  });
});

// ---------------------------------------------------------------------------
// 10. Focused semantic hardening regressions (Decision 3 & orthogonality)
// ---------------------------------------------------------------------------

describe('hardening: pre-start cancellation and orthogonal freshness/status semantics', () => {
  it('preserves current fresh output and downstream freshness when a queued rerun is cancelled before start', () => {
    // A -> B (both executed and fresh), plus A -> C (unexecuted child)
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [dataEdge('eAB', 'A', 'B'), dataEdge('eAC', 'A', 'C')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));

    // Queue rerun of A, then cancel before startExecution
    s = unwrap(queueExecution(s, n('A'), r('rA2')));
    expect(s.cells.get(n('A'))?.executionStatus).toBe('queued');
    expect(s.cells.get(n('A'))?.freshness).toBe('fresh');
    // While A is queued, unexecuted child C cannot queue
    expect(queueExecution(s, n('C'), r('rC-blocked')).ok).toBe(false);

    s = unwrap(cancelExecution(s, n('A'), r('rA2'), 'changed mind before start'));

    // A accurately records cancellation while preserving current fresh successful output rA1
    expect(s.cells.get(n('A'))?.executionStatus).toBe('cancelled');
    expect(s.cells.get(n('A'))?.freshness).toBe('fresh');
    expect(s.cells.get(n('A'))?.activeRun).toBeNull();
    expect(s.cells.get(n('A'))?.lastOutcome?.runId).toBe(r('rA2'));
    expect(s.cells.get(n('A'))?.lastOutcome?.status).toBe('cancelled');
    expect(s.cells.get(n('A'))?.lastOutcome?.detail).toBe('changed mind before start');
    expect(s.cells.get(n('A'))?.lastSuccessfulOutcome?.runId).toBe(r('rA1'));
    expect(isResultCurrent(s, n('A'))).toBe(true);

    // Downstream fresh child B was NOT invalidated
    expect(s.cells.get(n('B'))?.executionStatus).toBe('succeeded');
    expect(s.cells.get(n('B'))?.freshness).toBe('fresh');
    expect(isResultCurrent(s, n('B'))).toBe(true);

    // Unexecuted child C can immediately execute consuming A's preserved rA1
    s = runToSuccess(s, n('C'), r('rC1'));
    expect(isResultCurrent(s, n('C'))).toBe(true);
    expect([...s.cells.get(n('C'))!.lastSuccessfulOutcome!.inputRunIds.entries()]).toEqual([
      [n('A'), r('rA1')],
    ]);

    // Also verify cancelling a queued rerun on dependent child B before start preserves B's fresh output
    s = unwrap(queueExecution(s, n('B'), r('rB2')));
    s = unwrap(cancelExecution(s, n('B'), r('rB2')));
    expect(s.cells.get(n('B'))?.executionStatus).toBe('cancelled');
    expect(s.cells.get(n('B'))?.freshness).toBe('fresh');
    expect(s.cells.get(n('B'))?.lastSuccessfulOutcome?.runId).toBe(r('rB1'));
    expect(isResultCurrent(s, n('B'))).toBe(true);
  });

  it('keeps output stale when an upstream edit occurs around a queued rerun and cancellation', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));

    // Path A: B queues rerun rB2, then upstream A is edited -> B's queued rerun is dropped and B becomes stale
    const sQueued = unwrap(queueExecution(s, n('B'), r('rB2')));
    const sAfterEdit = unwrap(markSourceEdited(sQueued, n('A'))).state;
    expect(sAfterEdit.cells.get(n('B'))?.executionStatus).toBe('idle');
    expect(sAfterEdit.cells.get(n('B'))?.freshness).toBe('stale');
    expect(isResultCurrent(sAfterEdit, n('B'))).toBe(false);

    const lateCancel = cancelExecution(sAfterEdit, n('B'), r('rB2'));
    expect(lateCancel.ok).toBe(false);
    if (!lateCancel.ok) expect(lateCancel.error.code).toBe('INVALID_STATE_TRANSITION');
    expect(sAfterEdit.cells.get(n('B'))?.freshness).toBe('stale');
    expect(isResultCurrent(sAfterEdit, n('B'))).toBe(false);

    // Path B: Upstream A re-runs to rA2 (so B is stale with old rB1 consuming rA1), B queues rB3 and cancels before start -> stays stale
    let s2 = runToSuccess(sAfterEdit, n('A'), r('rA2'));
    expect(s2.cells.get(n('B'))?.freshness).toBe('stale');
    s2 = unwrap(queueExecution(s2, n('B'), r('rB3')));
    s2 = unwrap(cancelExecution(s2, n('B'), r('rB3')));
    expect(s2.cells.get(n('B'))?.executionStatus).toBe('cancelled');
    expect(s2.cells.get(n('B'))?.freshness).toBe('stale');
    expect(s2.cells.get(n('B'))?.lastOutcome?.runId).toBe(r('rB3'));
    expect(s2.cells.get(n('B'))?.lastSuccessfulOutcome?.runId).toBe(r('rB1'));
    expect(isResultCurrent(s2, n('B'))).toBe(false);
  });

  it('preserves missing_dependency when a parent is removed around a queued or running cancellation', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));

    // Path A: B queues rerun rB2, then parent A is removed -> B immediately becomes blocked + missing_dependency
    const sQueued = unwrap(queueExecution(s, n('B'), r('rB2')));
    const sRemoved = unwrap(removeCell(sQueued, n('A'))).state;
    expect(sRemoved.cells.get(n('B'))?.executionStatus).toBe('blocked');
    expect(sRemoved.cells.get(n('B'))?.freshness).toBe('missing_dependency');
    expect(isResultCurrent(sRemoved, n('B'))).toBe(false);

    const beforeCancel = snapshotReadiness(sRemoved);
    const lateCancel = cancelExecution(sRemoved, n('B'), r('rB2'));
    expect(lateCancel.ok).toBe(false);
    if (!lateCancel.ok) expect(lateCancel.error.code).toBe('INVALID_STATE_TRANSITION');
    expect(snapshotReadiness(sRemoved)).toEqual(beforeCancel);

    // Path B: B starts rB2 ('running'), then parent A is removed, then B cancels -> settles to blocked + missing_dependency
    const sRunning = unwrap(startExecution(sQueued, n('B'), r('rB2')));
    const sRunningMissing = unwrap(removeCell(sRunning, n('A'))).state;
    expect(sRunningMissing.cells.get(n('B'))?.executionStatus).toBe('running');
    expect(sRunningMissing.cells.get(n('B'))?.freshness).toBe('missing_dependency');

    const sCancelledBlocked = unwrap(cancelExecution(sRunningMissing, n('B'), r('rB2')));
    expect(sCancelledBlocked.cells.get(n('B'))?.executionStatus).toBe('blocked');
    expect(sCancelledBlocked.cells.get(n('B'))?.freshness).toBe('missing_dependency');
    expect(sCancelledBlocked.cells.get(n('B'))?.lastOutcome?.runId).toBe(r('rB2'));
    expect(sCancelledBlocked.cells.get(n('B'))?.lastOutcome?.status).toBe('cancelled');
    expect(sCancelledBlocked.cells.get(n('B'))?.lastSuccessfulOutcome?.runId).toBe(r('rB1'));
    expect(isResultCurrent(sCancelledBlocked, n('B'))).toBe(false);
  });

  it('conservatively invalidates on cancellation after execution starts and never restores stale output', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));

    // Start rerun of fresh A, then cancel after execution started -> A and downstream B become stale
    s = unwrap(queueExecution(s, n('A'), r('rA2')));
    s = unwrap(startExecution(s, n('A'), r('rA2')));
    s = unwrap(cancelExecution(s, n('A'), r('rA2')));

    expect(s.cells.get(n('A'))?.executionStatus).toBe('cancelled');
    expect(s.cells.get(n('A'))?.freshness).toBe('stale');
    expect(s.cells.get(n('A'))?.lastOutcome?.runId).toBe(r('rA2'));
    expect(s.cells.get(n('A'))?.lastSuccessfulOutcome?.runId).toBe(r('rA1'));
    expect(isResultCurrent(s, n('A'))).toBe(false);

    expect(s.cells.get(n('B'))?.freshness).toBe('stale');
    expect(isResultCurrent(s, n('B'))).toBe(false);

    // Queue and start again from stale state, cancel -> still stale (no accidental restoration)
    s = unwrap(queueExecution(s, n('A'), r('rA3')));
    s = unwrap(startExecution(s, n('A'), r('rA3')));
    s = unwrap(cancelExecution(s, n('A'), r('rA3')));
    expect(s.cells.get(n('A'))?.freshness).toBe('stale');
    expect(isResultCurrent(s, n('A'))).toBe(false);
  });

  it('keeps all readiness queries internally consistent when lastOutcome is cancelled while previous success remains valid', () => {
    // A -> B -> C, A -> E, independent D
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B'), n('C'), n('D'), n('E')],
        edges: [
          dataEdge('eAB', 'A', 'B'),
          dataEdge('eBC', 'B', 'C'),
          dataEdge('eAE', 'A', 'E'),
        ],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = runToSuccess(s, n('B'), r('rB1'));

    // Queue B (while A is fresh), then queue A and cancel A before start
    s = unwrap(queueExecution(s, n('E'), r('rE1')));
    s = unwrap(queueExecution(s, n('A'), r('rA2')));
    // While A is queued, E cannot start because prerequisite A is active
    const blockedStartE = startExecution(s, n('E'), r('rE1'));
    expect(blockedStartE.ok).toBe(false);
    if (!blockedStartE.ok) expect(blockedStartE.error.code).toBe('PREREQUISITES_NOT_READY');

    // Cancel A's queued rerun before start -> A is cancelled + fresh
    s = unwrap(cancelExecution(s, n('A'), r('rA2')));

    // Check internal consistency across every readiness query
    expect(isResultCurrent(s, n('A'))).toBe(true);
    expect(isResultCurrent(s, n('B'))).toBe(true);
    expect(isResultCurrent(s, n('C'))).toBe(false);

    const viewA = unwrap(getCellReadiness(s, n('A')));
    expect(viewA.cell.executionStatus).toBe('cancelled');
    expect(viewA.cell.freshness).toBe('fresh');
    expect(viewA.isResultCurrent).toBe(true);
    expect(viewA.canExecuteNow).toBe(true);
    expect(viewA.needsExecution).toBe(false);
    expect(viewA.blockingReasons).toEqual([]);

    const viewB = unwrap(getCellReadiness(s, n('B')));
    expect(viewB.isResultCurrent).toBe(true);
    expect(viewB.canExecuteNow).toBe(true);
    expect(viewB.needsExecution).toBe(false);
    expect(viewB.blockingReasons).toEqual([]);

    const viewC = unwrap(getCellReadiness(s, n('C')));
    expect(viewC.isResultCurrent).toBe(false);
    expect(viewC.canExecuteNow).toBe(true);
    expect(viewC.needsExecution).toBe(true);
    expect(viewC.blockingReasons).toEqual([]);

    // Default getEligibleCells returns stale cells ready now (C and D; E is already queued, A and B are fresh)
    expect(getEligibleCells(s)).toEqual([n('C'), n('D')]);
    // With includeFresh: true, A and B are also eligible for explicit manual rerun
    expect(getEligibleCells(s, { includeFresh: true })).toEqual([n('A'), n('B'), n('C'), n('D')]);

    // Execution plans reflect exact freshness without falsely treating A or B as stale
    expect(unwrap(getExecutionPlan(s, n('A')))).toEqual({
      targetNodeId: n('A'),
      orderedNodeIds: [n('A')],
      staleNodeIds: [],
      activeNodeIds: [],
    });
    expect(unwrap(getExecutionPlan(s, n('C')))).toEqual({
      targetNodeId: n('C'),
      orderedNodeIds: [n('A'), n('B'), n('C')],
      staleNodeIds: [n('C')],
      activeNodeIds: [],
    });

    // Previously queued child E can now validly start and complete against A's preserved rA1
    s = unwrap(startExecution(s, n('E'), r('rE1')));
    s = unwrap(completeExecution(s, n('E'), r('rE1')));
    expect(isResultCurrent(s, n('E'))).toBe(true);
    expect([...s.cells.get(n('E'))!.lastSuccessfulOutcome!.inputRunIds.entries()]).toEqual([
      [n('A'), r('rA1')],
    ]);
  });

  it('never mutates caller-visible state on any invalid cancellation or post-cancellation transition', () => {
    const graph = unwrapGraph(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    let s = unwrap(createReadinessState(graph));
    s = runToSuccess(s, n('A'), r('rA1'));
    s = unwrap(queueExecution(s, n('A'), r('rA2')));
    s = unwrap(cancelExecution(s, n('A'), r('rA2')));
    const before = snapshotReadiness(s);

    const invalidCalls: Array<ReadinessResult<unknown>> = [
      cancelExecution(s, n('A'), r('rA2')), // already cancelled
      startExecution(s, n('A'), r('rA2')), // cannot start cancelled run
      completeExecution(s, n('A'), r('rA2')), // cannot complete cancelled run
      failExecution(s, n('A'), r('rA2')), // cannot fail cancelled run
      queueExecution(s, n('A'), r('rA2')), // duplicate runId
      cancelExecution(s, n('B'), r('rB-none')), // idle cell
      cancelExecution(s, n('Missing'), r('rX')), // unknown cell
    ];

    for (const res of invalidCalls) {
      expect(res.ok).toBe(false);
      expect(snapshotReadiness(s)).toEqual(before);
    }
  });
});

// ---------------------------------------------------------------------------
// 11. Deep-graph stack safety & linear/memoized traversal regressions
// ---------------------------------------------------------------------------

describe('hardening: deep-graph stack safety and bounded ancestor traversal', () => {
  it('validates a 10,000-cell fresh chain without call-stack overflow or quadratic edge rescanning', () => {
    const freshCount = 10000;
    const totalCount = freshCount + 1; // final node is unexecuted leaf child
    const nodes: NodeId[] = Array.from({ length: totalCount }, (_, i) =>
      n(`deep-${String(i).padStart(5, '0')}`),
    );
    const edges: GraphEdge[] = Array.from({ length: totalCount - 1 }, (_, i) =>
      dataEdge(`de-${i}`, nodes[i], nodes[i + 1]),
    );
    const graph = unwrapGraph(createGraph({ nodes, edges }));

    // Build O(N) fixture state directly without repeated graph/map copying
    const cells = new Map<NodeId, import('./cellReadiness').CellReadinessState>();
    const usedRunIds = new Set<RunId>();
    for (let i = 0; i < freshCount; i += 1) {
      const runId = r(`dr-${i}`);
      usedRunIds.add(runId);
      const inputRunIds = new Map<NodeId, RunId>();
      if (i > 0) {
        inputRunIds.set(nodes[i - 1], r(`dr-${i - 1}`));
      }
      const outcome = Object.freeze({
        runId,
        status: 'succeeded' as const,
        sourceRevision: 0,
        inputRunIds,
      });
      cells.set(
        nodes[i],
        Object.freeze({
          nodeId: nodes[i],
          sourceRevision: 0,
          executionStatus: 'succeeded' as const,
          freshness: 'fresh' as const,
          activeRun: null,
          lastOutcome: outcome,
          lastSuccessfulOutcome: outcome,
        }),
      );
    }
    const leafId = nodes[freshCount];
    const tailFreshId = nodes[freshCount - 1];
    cells.set(
      leafId,
      Object.freeze({
        nodeId: leafId,
        sourceRevision: 0,
        executionStatus: 'idle' as const,
        freshness: 'stale' as const,
        activeRun: null,
        lastOutcome: null,
        lastSuccessfulOutcome: null,
      }),
    );

    const deepState: NotebookReadinessState = Object.freeze({ graph, cells, usedRunIds });

    // Full 10,000-hop iterative provenance check succeeds without stack overflow
    expect(isResultCurrent(deepState, tailFreshId)).toBe(true);
    expect(isResultCurrent(deepState, leafId)).toBe(false);

    const tailView = unwrap(getCellReadiness(deepState, tailFreshId));
    expect(tailView.isResultCurrent).toBe(true);
    expect(tailView.canExecuteNow).toBe(true);
    expect(tailView.needsExecution).toBe(false);

    const leafView = unwrap(getCellReadiness(deepState, leafId));
    expect(leafView.isResultCurrent).toBe(false);
    expect(leafView.canExecuteNow).toBe(true);
    expect(leafView.needsExecution).toBe(true);

    expect(getEligibleCells(deepState)).toEqual([leafId]);
    expect(getEligibleCells(deepState, { includeFresh: true }).length).toBe(totalCount);

    const plan = unwrap(getExecutionPlan(deepState, leafId));
    expect(plan.orderedNodeIds.length).toBe(totalCount);
    expect(plan.staleNodeIds).toEqual([leafId]);

    // Pre-start cancel on the deep tail preserves fresh status via iterative provenance check
    const queuedTail = unwrap(queueExecution(deepState, tailFreshId, r('dr-tail-rerun')));
    const cancelledTail = unwrap(cancelExecution(queuedTail, tailFreshId, r('dr-tail-rerun')));
    expect(cancelledTail.cells.get(tailFreshId)?.executionStatus).toBe('cancelled');
    expect(cancelledTail.cells.get(tailFreshId)?.freshness).toBe('fresh');
    expect(isResultCurrent(cancelledTail, tailFreshId)).toBe(true);

    // Proves deep root invalidity is detected at depth 10,000 (not skipped)
    const tamperedCells = new Map(cells);
    const rootCell = cells.get(nodes[0])!;
    tamperedCells.set(
      nodes[0],
      Object.freeze({
        ...rootCell,
        freshness: 'stale' as const,
      }),
    );
    const tamperedState: NotebookReadinessState = Object.freeze({
      graph,
      cells: tamperedCells,
      usedRunIds,
    });
    expect(isResultCurrent(tamperedState, tailFreshId)).toBe(false);
    expect(unwrap(getCellReadiness(tamperedState, leafId)).canExecuteNow).toBe(false);
  });

  it('memoizes shared ancestors on a 2,000-layer diamond ladder (2^2000 paths) without exponential blowup', () => {
    const layers = 2000;
    const nodes: NodeId[] = [];
    const edges: GraphEdge[] = [];
    const left = (i: number) => n(`L-${String(i).padStart(4, '0')}`);
    const right = (i: number) => n(`R-${String(i).padStart(4, '0')}`);

    for (let i = 0; i < layers; i += 1) {
      nodes.push(left(i), right(i));
      if (i > 0) {
        edges.push(
          dataEdge(`ll-${i}`, left(i - 1), left(i)),
          dataEdge(`lr-${i}`, left(i - 1), right(i)),
          dataEdge(`rl-${i}`, right(i - 1), left(i)),
          dataEdge(`rr-${i}`, right(i - 1), right(i)),
        );
      }
    }

    const graph = unwrapGraph(createGraph({ nodes, edges }));
    const cells = new Map<NodeId, import('./cellReadiness').CellReadinessState>();
    const usedRunIds = new Set<RunId>();

    for (let i = 0; i < layers; i += 1) {
      for (const side of ['L', 'R'] as const) {
        const id = side === 'L' ? left(i) : right(i);
        const runId = r(`run-${side}-${i}`);
        usedRunIds.add(runId);
        const inputRunIds = new Map<NodeId, RunId>();
        if (i > 0) {
          inputRunIds.set(left(i - 1), r(`run-L-${i - 1}`));
          inputRunIds.set(right(i - 1), r(`run-R-${i - 1}`));
        }
        const outcome = Object.freeze({
          runId,
          status: 'succeeded' as const,
          sourceRevision: 0,
          inputRunIds,
        });
        cells.set(
          id,
          Object.freeze({
            nodeId: id,
            sourceRevision: 0,
            executionStatus: 'succeeded' as const,
            freshness: 'fresh' as const,
            activeRun: null,
            lastOutcome: outcome,
            lastSuccessfulOutcome: outcome,
          }),
        );
      }
    }

    const ladderState: NotebookReadinessState = Object.freeze({ graph, cells, usedRunIds });
    const sinkId = right(layers - 1);

    expect(isResultCurrent(ladderState, sinkId)).toBe(true);
    const sinkView = unwrap(getCellReadiness(ladderState, sinkId));
    expect(sinkView.isResultCurrent).toBe(true);
    expect(sinkView.canExecuteNow).toBe(true);
    expect(getEligibleCells(ladderState)).toEqual([]);
    expect(getEligibleCells(ladderState, { includeFresh: true }).length).toBe(layers * 2);

    const queued = unwrap(queueExecution(ladderState, sinkId, r('run-sink-rerun')));
    const cancelled = unwrap(cancelExecution(queued, sinkId, r('run-sink-rerun')));
    expect(isResultCurrent(cancelled, sinkId)).toBe(true);
  });
});
