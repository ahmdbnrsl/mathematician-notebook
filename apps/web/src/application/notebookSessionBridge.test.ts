import { describe, expect, it } from 'vitest';
import {
  getDataChildren,
  getDataParents,
  getReferenceEdges,
  parseEdgeId,
  parseNodeId,
  topologicalSort,
  validateGraph,
  type EdgeId,
  type NodeId,
} from '../domain/dependencyGraph';
import {
  completeExecution,
  getCellReadiness,
  getEligibleCells,
  getExecutionPlan,
  isResultCurrent,
  parseRunId,
  queueExecution,
  startExecution,
  type RunId,
} from '../domain/cellReadiness';
import {
  addSessionCell,
  createEmptyNotebookSession,
  createNotebookSession,
  editSessionCell,
  getDependencyDiagnostics,
  getSessionCellReadModel,
  getSessionReadModel,
  getValidExecutionOrder,
  linkDataDependency,
  linkReference,
  removeSessionCell,
  unlinkDataDependency,
  unlinkReference,
  type NotebookSession,
  type SessionResult,
} from './notebookSessionBridge';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function unwrap<T>(result: SessionResult<T>): T {
  if (!result.ok) {
    throw new Error(`Expected ok SessionResult, got ${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function n(raw: string): NodeId {
  const res = parseNodeId(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function e(raw: string): EdgeId {
  const res = parseEdgeId(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function r(raw: string): RunId {
  const res = parseRunId(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function snapshotSession(session: NotebookSession) {
  return {
    cellOrder: [...session.cellOrder],
    cellSources: [...session.cellSources.entries()],
    nodes: [...session.readiness.graph.nodes].sort(),
    edges: [...session.readiness.graph.edges.values()]
      .map((edge) => ({ id: edge.id, kind: edge.kind, source: edge.source, target: edge.target }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    cells: [...session.readiness.cells.values()].map((c) => ({
      nodeId: c.nodeId,
      sourceRevision: c.sourceRevision,
      executionStatus: c.executionStatus,
      freshness: c.freshness,
      lastOutcomeRunId: c.lastOutcome?.runId ?? null,
      lastSuccessRunId: c.lastSuccessfulOutcome?.runId ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// 1. Empty notebook session
// ---------------------------------------------------------------------------

describe('empty notebook session', () => {
  it('initializes empty read models, clean diagnostics, and empty execution order', () => {
    const empty = createEmptyNotebookSession();
    const fromDefault = unwrap(createNotebookSession());
    expect(snapshotSession(fromDefault)).toEqual(snapshotSession(empty));

    const model = getSessionReadModel(empty);
    expect(model.cells).toEqual([]);
    expect(model.dataEdges).toEqual([]);
    expect(model.referenceEdges).toEqual([]);
    expect(model.topologicalOrder).toEqual([]);
    expect(model.eligibleCellIds).toEqual([]);
    expect(model.diagnostics).toEqual({
      isValidForExecution: true,
      isStructurallyClean: true,
      cyclePath: null,
      missingParents: [],
      missingChildren: [],
      orphanedEdges: [],
      brokenReferences: [],
      blockedCellIds: [],
    });

    expect(unwrap(getValidExecutionOrder(empty))).toEqual({
      targetCellId: null,
      orderedCellIds: [],
      staleCellIds: [],
      activeCellIds: [],
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Multiple independent cells & unexecuted provenance honesty
// ---------------------------------------------------------------------------

describe('multiple independent cells', () => {
  it('preserves Document order, never fabricates provenance, and never marks unexecuted cells fresh', () => {
    let session = createEmptyNotebookSession();
    session = unwrap(addSessionCell(session, { id: 'cell-c', source: '# Conclusion' }));
    session = unwrap(addSessionCell(session, { id: 'cell-a', source: '# Intro', index: 0 }));
    session = unwrap(addSessionCell(session, { id: 'cell-b', source: '# Lemma', index: 1 }));

    const model = getSessionReadModel(session);
    // Document order follows insertion indices: cell-a (0), cell-b (1), cell-c (2)
    expect(model.cells.map((c) => [c.id, c.order, c.source])).toEqual([
      [n('cell-a'), 0, '# Intro'],
      [n('cell-b'), 1, '# Lemma'],
      [n('cell-c'), 2, '# Conclusion'],
    ]);

    for (const cell of model.cells) {
      expect(cell.executionStatus).toBe('idle');
      expect(cell.freshness).toBe('stale');
      expect(cell.isResultCurrent).toBe(false);
      expect(cell.canExecuteNow).toBe(true);
      expect(cell.needsExecution).toBe(true);
      expect(cell.hasRunHistory).toBe(false);
      expect(cell.lastOutcome).toBeNull();
      expect(cell.lastSuccessfulOutcome).toBeNull();
      expect(cell.sourceRevision).toBe(0);
    }

    expect(model.eligibleCellIds).toEqual([n('cell-a'), n('cell-b'), n('cell-c')]);
    expect(unwrap(getValidExecutionOrder(session))).toEqual({
      targetCellId: null,
      orderedCellIds: [n('cell-a'), n('cell-b'), n('cell-c')],
      staleCellIds: [n('cell-a'), n('cell-b'), n('cell-c')],
      activeCellIds: [],
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Dependency chains and branching DAGs
// ---------------------------------------------------------------------------

describe('dependency chains and branching DAGs', () => {
  it('keeps Document order independent from topological execution order and blocks unexecuted dependents', () => {
    // Document order is reversed relative to data dependencies: D, C, B, E, A
    // Dependencies: A -> B -> D, A -> C -> D, E -> D
    const session = unwrap(
      createNotebookSession({
        cells: [
          { id: 'D', source: 'plot(B, C, E)' },
          { id: 'C', source: 'c = A * 2' },
          { id: 'B', source: 'b = A + 1' },
          { id: 'E', source: 'e = 5' },
          { id: 'A', source: 'a = 1' },
        ],
        edges: [
          { id: 'eAB', kind: 'data', sourceCellId: 'A', targetCellId: 'B' },
          { id: 'eAC', kind: 'data', sourceCellId: 'A', targetCellId: 'C' },
          { id: 'eBD', kind: 'data', sourceCellId: 'B', targetCellId: 'D' },
          { id: 'eCD', kind: 'data', sourceCellId: 'C', targetCellId: 'D' },
          { id: 'eED', kind: 'data', sourceCellId: 'E', targetCellId: 'D' },
        ],
      }),
    );

    const model = getSessionReadModel(session);
    // Document reading order stays [D, C, B, E, A]
    expect(model.cells.map((c) => c.id)).toEqual([n('D'), n('C'), n('B'), n('E'), n('A')]);
    // Execution order strictly follows data dependencies
    expect(model.topologicalOrder).toEqual([n('A'), n('B'), n('C'), n('E'), n('D')]);
    // Only root cells A and E can execute immediately
    expect(model.eligibleCellIds).toEqual([n('A'), n('E')]);

    // Dependent cell D exposes its exact prerequisites and blockers
    const cellD = unwrap(getSessionCellReadModel(session, 'D'));
    expect(cellD.dataParentIds).toEqual([n('B'), n('C'), n('E')]);
    expect(cellD.canExecuteNow).toBe(false);
    expect(cellD.blockingReasons).toEqual([
      {
        kind: 'PREREQUISITES_NOT_READY',
        prerequisites: [
          { nodeId: n('B'), executionStatus: 'idle', freshness: 'stale', hasCurrentResult: false },
          { nodeId: n('C'), executionStatus: 'idle', freshness: 'stale', hasCurrentResult: false },
          { nodeId: n('E'), executionStatus: 'idle', freshness: 'stale', hasCurrentResult: false },
        ],
      },
    ]);

    // Scoped execution order for C excludes B, E, D
    expect(unwrap(getValidExecutionOrder(session, 'C'))).toEqual({
      targetCellId: n('C'),
      orderedCellIds: [n('A'), n('C')],
      staleCellIds: [n('A'), n('C')],
      activeCellIds: [],
    });
  });
});

// ---------------------------------------------------------------------------
// 4. Cell editing and transitive downstream invalidation
// ---------------------------------------------------------------------------

describe('cell editing and downstream invalidation', () => {
  it('propagates stale invalidation transitively on source change and treats identical source as a no-op', () => {
    const base = unwrap(
      createNotebookSession({
        cells: [
          { id: 'A', source: 'x = 1' },
          { id: 'B', source: 'y = x + 1' },
          { id: 'C', source: 'z = y * 2' },
          { id: 'R', source: 'note referencing A' },
        ],
        edges: [
          { id: 'eAB', kind: 'data', sourceCellId: 'A', targetCellId: 'B' },
          { id: 'eBC', kind: 'data', sourceCellId: 'B', targetCellId: 'C' },
          { id: 'rAR', kind: 'reference', sourceCellId: 'A', targetCellId: 'R' },
        ],
      }),
    );

    // No-op edit with identical text does not bump sourceRevision
    const noop = unwrap(editSessionCell(base, 'A', 'x = 1'));
    expect(noop.changed).toBe(false);
    expect(noop.sourceRevision).toBe(0);
    expect(noop.invalidatedCellIds).toEqual([]);
    expect(noop.session).toBe(base);

    // Real source edit increments sourceRevision and invalidates B, C (NOT reference neighbor R)
    const edited = unwrap(editSessionCell(base, 'A', 'x = 42'));
    expect(edited.changed).toBe(true);
    expect(edited.sourceRevision).toBe(1);
    expect(edited.invalidatedCellIds).toEqual([n('B'), n('C')]);
    expect(edited.session.cellSources.get(n('A'))).toBe('x = 42');
    // No provenance fabricated; no automatic execution occurred
    expect(unwrap(getSessionCellReadModel(edited.session, 'A')).hasRunHistory).toBe(false);
    expect(unwrap(getSessionCellReadModel(edited.session, 'C')).freshness).toBe('stale');

    // Verify stale propagation transitions real CORE-02 fresh cells to stale while preserving history
    let rState = edited.session.readiness;
    for (const [id, runId] of [
      [n('A'), r('rA1')],
      [n('B'), r('rB1')],
      [n('C'), r('rC1')],
      [n('R'), r('rR1')],
    ] as const) {
      const q = queueExecution(rState, id, runId);
      if (!q.ok) throw new Error(q.error.message);
      const st = startExecution(q.value, id, runId);
      if (!st.ok) throw new Error(st.error.message);
      const done = completeExecution(st.value, id, runId);
      if (!done.ok) throw new Error(done.error.message);
      rState = done.value;
    }

    const freshSession: NotebookSession = Object.freeze({
      cellOrder: edited.session.cellOrder,
      cellSources: edited.session.cellSources,
      readiness: rState,
    });
    expect(unwrap(getSessionCellReadModel(freshSession, 'C')).isResultCurrent).toBe(true);
    expect(unwrap(getSessionCellReadModel(freshSession, 'R')).isResultCurrent).toBe(true);

    const editedAfterRun = unwrap(editSessionCell(freshSession, 'A', 'x = 99'));
    expect(editedAfterRun.invalidatedCellIds).toEqual([n('B'), n('C')]);
    expect(unwrap(getSessionCellReadModel(editedAfterRun.session, 'A')).freshness).toBe('stale');
    expect(unwrap(getSessionCellReadModel(editedAfterRun.session, 'B')).freshness).toBe('stale');
    expect(unwrap(getSessionCellReadModel(editedAfterRun.session, 'C')).freshness).toBe('stale');
    expect(unwrap(getSessionCellReadModel(editedAfterRun.session, 'C')).lastSuccessfulOutcome?.runId).toBe(
      r('rC1'),
    );
    // Reference neighbor R remains fresh
    expect(unwrap(getSessionCellReadModel(editedAfterRun.session, 'R')).isResultCurrent).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. Parent deletion, restoration, child deletion, and missing children
// ---------------------------------------------------------------------------

describe('parent deletion, restoration, and missing-child handling', () => {
  it('blocks descendants on parent deletion, preserves children, and recovers to stale on restore without promoting to fresh', () => {
    const s0 = unwrap(
      createNotebookSession({
        cells: [
          { id: 'A', source: 'a = 1' },
          { id: 'B', source: 'b = a + 1' },
          { id: 'C', source: 'c = b + 1' },
          { id: 'X', source: 'x = 10' },
        ],
        edges: [
          { id: 'eAB', kind: 'data', sourceCellId: 'A', targetCellId: 'B' },
          { id: 'eBC', kind: 'data', sourceCellId: 'B', targetCellId: 'C' },
        ],
      }),
    );

    const removed = unwrap(removeSessionCell(s0, 'A'));
    expect(removed.removedCellId).toBe(n('A'));
    expect(removed.affectedChildren).toEqual([n('B')]);
    expect(removed.retainedMissingParentEdgeIds).toEqual([e('eAB')]);
    expect(removed.newlyBlockedCellIds).toEqual([n('B'), n('C')]);

    const s1 = removed.session;
    // B and C survive (no cascade delete); Document order retains [B, C, X]
    expect(s1.cellOrder).toEqual([n('B'), n('C'), n('X')]);

    const diag = getDependencyDiagnostics(s1);
    expect(diag.isValidForExecution).toBe(false);
    expect(diag.missingParents).toEqual([
      { edgeId: e('eAB'), childId: n('B'), missingParentId: n('A') },
    ]);
    expect(diag.blockedCellIds).toEqual([n('B'), n('C')]);

    // Whole-notebook and blocked-cell execution orders fail cleanly, while unrelated X succeeds
    const wholeOrder = getValidExecutionOrder(s1);
    expect(wholeOrder.ok).toBe(false);
    if (!wholeOrder.ok) expect(wholeOrder.error.code).toBe('BLOCKED_EXECUTION_ORDER');

    const cOrder = getValidExecutionOrder(s1, 'C');
    expect(cOrder.ok).toBe(false);
    if (!cOrder.ok) expect(cOrder.error.code).toBe('MISSING_REQUIRED_PARENTS');

    expect(unwrap(getValidExecutionOrder(s1, 'X')).orderedCellIds).toEqual([n('X')]);

    // Restore parent A -> B and C recover to idle + stale (never fresh!)
    const sRestored = unwrap(addSessionCell(s1, { id: 'A', source: 'a = 1', index: 0 }));
    expect(getDependencyDiagnostics(sRestored).isValidForExecution).toBe(true);
    expect(getDependencyDiagnostics(sRestored).isStructurallyClean).toBe(true);
    expect(unwrap(getSessionCellReadModel(sRestored, 'B')).executionStatus).toBe('idle');
    expect(unwrap(getSessionCellReadModel(sRestored, 'B')).freshness).toBe('stale');
    expect(unwrap(getSessionCellReadModel(sRestored, 'C')).executionStatus).toBe('idle');
    expect(unwrap(getSessionCellReadModel(sRestored, 'C')).freshness).toBe('stale');
    expect(unwrap(getValidExecutionOrder(sRestored, 'C')).orderedCellIds).toEqual([
      n('A'),
      n('B'),
      n('C'),
    ]);

    // Deleting leaf child C leaves A and B clean and unaffected
    const removedChild = unwrap(removeSessionCell(sRestored, 'C'));
    expect(removedChild.removedEdgeIds).toEqual([e('eBC')]);
    expect(removedChild.newlyBlockedCellIds).toEqual([]);
    expect(getDependencyDiagnostics(removedChild.session).isStructurallyClean).toBe(true);
  });

  it('surfaces missing children in diagnostics without invalidating live parents', () => {
    const s = unwrap(
      createNotebookSession({
        cells: [
          { id: 'Root', source: 'r = 1' },
          { id: 'A', source: 'a = r + 1' },
        ],
        edges: [
          { id: 'eRA', kind: 'data', sourceCellId: 'Root', targetCellId: 'A' },
          { id: 'eAGhost', kind: 'data', sourceCellId: 'A', targetCellId: 'GhostChild' },
        ],
      }),
    );

    const diag = getDependencyDiagnostics(s);
    expect(diag.isValidForExecution).toBe(true);
    expect(diag.isStructurallyClean).toBe(false);
    expect(diag.missingChildren).toEqual([
      { edgeId: e('eAGhost'), sourceId: n('A'), missingChildId: n('GhostChild') },
    ]);
    expect(diag.blockedCellIds).toEqual([]);

    expect(unwrap(getValidExecutionOrder(s)).orderedCellIds).toEqual([n('Root'), n('A')]);
    expect(unwrap(getValidExecutionOrder(s, 'A')).orderedCellIds).toEqual([n('Root'), n('A')]);
  });
});

// ---------------------------------------------------------------------------
// 6. Manual dependency linking/unlinking, cycle rejection, and reference links
// ---------------------------------------------------------------------------

describe('manual linking, unlinking, cycles, and reference-only edges', () => {
  it('links and unlinks data dependencies explicitly and rejects direct, indirect, and self cycles', () => {
    let s = unwrap(
      createNotebookSession({
        cells: [
          { id: 'A', source: 'a' },
          { id: 'B', source: 'b' },
          { id: 'C', source: 'c' },
        ],
      }),
    );

    s = unwrap(linkDataDependency(s, { id: 'eAB', sourceCellId: 'A', targetCellId: 'B' }));
    s = unwrap(linkDataDependency(s, { id: 'eBC', sourceCellId: 'B', targetCellId: 'C' }));

    // Direct cycle B -> A rejected
    const directCycle = linkDataDependency(s, { id: 'eBA', sourceCellId: 'B', targetCellId: 'A' });
    expect(directCycle.ok).toBe(false);
    if (!directCycle.ok) {
      expect(directCycle.error.code).toBe('CYCLE_DETECTED');
      if (directCycle.error.code === 'CYCLE_DETECTED') {
        expect(directCycle.error.cyclePath).toEqual([n('B'), n('A'), n('B')]);
      }
    }

    // Indirect cycle C -> A rejected
    const indirectCycle = linkDataDependency(s, {
      id: 'eCA',
      sourceCellId: 'C',
      targetCellId: 'A',
    });
    expect(indirectCycle.ok).toBe(false);
    if (!indirectCycle.ok) {
      expect(indirectCycle.error.code).toBe('CYCLE_DETECTED');
      if (indirectCycle.error.code === 'CYCLE_DETECTED') {
        expect(indirectCycle.error.cyclePath).toEqual([n('C'), n('A'), n('B'), n('C')]);
      }
    }

    // Self-dependency A -> A rejected
    const selfDep = linkDataDependency(s, { id: 'eAA', sourceCellId: 'A', targetCellId: 'A' });
    expect(selfDep.ok).toBe(false);
    if (!selfDep.ok) expect(selfDep.error.code).toBe('SELF_DEPENDENCY');

    // Cyclic initial snapshot rejected by createNotebookSession
    const cyclicCreate = createNotebookSession({
      cells: [{ id: 'A' }, { id: 'B' }],
      edges: [
        { id: 'c1', kind: 'data', sourceCellId: 'A', targetCellId: 'B' },
        { id: 'c2', kind: 'data', sourceCellId: 'B', targetCellId: 'A' },
      ],
    });
    expect(cyclicCreate.ok).toBe(false);
    if (!cyclicCreate.ok) expect(cyclicCreate.error.code).toBe('CYCLE_DETECTED');

    // Explicit unlink removes eBC so C becomes independent and eligible
    const unlinked = unwrap(unlinkDataDependency(s, 'eBC'));
    expect(unlinked.removedEdge.id).toBe(e('eBC'));
    expect(getSessionReadModel(unlinked.session).eligibleCellIds).toEqual([n('A'), n('C')]);

    // Deleting A then unlinking retained missing-parent edge eAB recovers B
    const afterDelA = unwrap(removeSessionCell(unlinked.session, 'A')).session;
    expect(unwrap(getSessionCellReadModel(afterDelA, 'B')).freshness).toBe('missing_dependency');
    const detached = unwrap(unlinkDataDependency(afterDelA, 'eAB'));
    expect(detached.recoveredCellIds).toEqual([n('B')]);
    expect(unwrap(getSessionCellReadModel(detached.session, 'B')).executionStatus).toBe('idle');
    expect(unwrap(getSessionCellReadModel(detached.session, 'B')).freshness).toBe('stale');
  });

  it('supports bidirectional and cyclic reference edges without affecting execution order or freshness', () => {
    let s = unwrap(
      createNotebookSession({
        cells: [
          { id: 'A', source: 'note A' },
          { id: 'B', source: 'note B' },
          { id: 'C', source: 'note C' },
        ],
      }),
    );

    s = unwrap(linkReference(s, { id: 'rAB', sourceCellId: 'A', targetCellId: 'B' }));
    s = unwrap(linkReference(s, { id: 'rBA', sourceCellId: 'B', targetCellId: 'A' }));
    s = unwrap(linkReference(s, { id: 'rBC', sourceCellId: 'B', targetCellId: 'C' }));
    s = unwrap(linkReference(s, { id: 'rCA', sourceCellId: 'C', targetCellId: 'A' }));

    const model = getSessionReadModel(s);
    expect(model.diagnostics.isValidForExecution).toBe(true);
    expect(model.diagnostics.isStructurallyClean).toBe(true);
    expect(model.dataEdges).toEqual([]);
    expect(model.referenceEdges.map((edge) => edge.id)).toEqual([
      e('rAB'),
      e('rBA'),
      e('rBC'),
      e('rCA'),
    ]);
    // All cells independently eligible despite reference cycle
    expect(model.eligibleCellIds).toEqual([n('A'), n('B'), n('C')]);
    expect(unwrap(getValidExecutionOrder(s, 'C')).orderedCellIds).toEqual([n('C')]);

    // Edge-kind mismatch protection on unlink
    const wrongUnlink = unlinkDataDependency(s, 'rAB');
    expect(wrongUnlink.ok).toBe(false);
    if (!wrongUnlink.ok) expect(wrongUnlink.error.code).toBe('EDGE_KIND_MISMATCH');

    // Unlink reference cleanly
    const unlinkedRef = unwrap(unlinkReference(s, 'rCA'));
    expect(unlinkedRef.removedEdge.id).toBe(e('rCA'));
    expect(unlinkedRef.invalidatedCellIds).toEqual([]);
    expect(unlinkedRef.recoveredCellIds).toEqual([]);

    // Deleting reference target B surfaces broken reference without blocking execution
    const afterDelB = unwrap(removeSessionCell(unlinkedRef.session, 'B')).session;
    expect(getDependencyDiagnostics(afterDelB).isValidForExecution).toBe(true);
    expect(getDependencyDiagnostics(afterDelB).brokenReferences).toEqual([
      { edgeId: e('rAB'), sourceId: n('A'), targetId: n('B'), missingEndpoint: 'target' },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 7. Error propagation, immutability, and caller isolation
// ---------------------------------------------------------------------------

describe('error propagation and input-state immutability', () => {
  it('never mutates existing session on invalid operations and enforces runtime immutability', () => {
    const inputCells = [
      { id: 'A', source: 'a = 1' },
      { id: 'B', source: 'b = a' },
    ];
    const inputEdges = [{ id: 'eAB', kind: 'data' as const, sourceCellId: 'A', targetCellId: 'B' }];

    const s0 = unwrap(createNotebookSession({ cells: inputCells, edges: inputEdges }));

    // Mutating caller-supplied input objects after creation has zero effect
    inputCells[0].source = 'tampered';
    inputCells.push({ id: 'Injected', source: 'evil' });
    inputEdges[0].sourceCellId = 'B';

    expect(s0.cellOrder).toEqual([n('A'), n('B')]);
    expect(s0.cellSources.get(n('A'))).toBe('a = 1');
    expect(s0.readiness.graph.edges.get(e('eAB'))?.source).toBe(n('A'));

    // Runtime immutability on session container and cellSources facade
    expect(Object.isFrozen(s0)).toBe(true);
    expect(Object.isFrozen(s0.cellOrder)).toBe(true);
    expect(Object.isFrozen(s0.cellSources)).toBe(true);
    expect('set' in s0.cellSources).toBe(false);
    expect(() => Map.prototype.set.call(s0.cellSources, n('X'), 'hack')).toThrow(TypeError);

    const before = snapshotSession(s0);

    const invalidCalls: Array<SessionResult<unknown>> = [
      addSessionCell(s0, { id: '' }),
      addSessionCell(s0, { id: 'A' }), // duplicate
      addSessionCell(s0, { id: 'C', index: -1 }),
      addSessionCell(s0, { id: 'C', index: 99 }),
      addSessionCell(s0, { id: 'C', source: 123 as unknown as string }),
      removeSessionCell(s0, 'Missing'),
      removeSessionCell(s0, '   '),
      linkDataDependency(s0, { id: 'eAB', sourceCellId: 'B', targetCellId: 'A' }), // duplicate edge id
      linkDataDependency(s0, { id: 'e2', sourceCellId: 'A', targetCellId: 'B' }), // duplicate semantic edge
      linkDataDependency(s0, { id: 'e3', sourceCellId: 'B', targetCellId: 'A' }), // cycle
      linkDataDependency(s0, { id: 'e4', sourceCellId: 'Missing', targetCellId: 'A' }),
      linkDataDependency(s0, { id: 'e5', sourceCellId: 'A', targetCellId: 'Missing' }),
      linkReference(s0, { id: 'rSelf', sourceCellId: 'A', targetCellId: 'A' }),
      unlinkDataDependency(s0, 'nonexistent'),
      unlinkReference(s0, 'eAB'), // kind mismatch
      editSessionCell(s0, 'Missing', 'x'),
      editSessionCell(s0, 'A', null as unknown as string),
      getSessionCellReadModel(s0, 'Missing'),
      getValidExecutionOrder(s0, 'Missing'),
    ];

    for (const attempt of invalidCalls) {
      expect(attempt.ok).toBe(false);
      expect(snapshotSession(s0)).toEqual(before);
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Consistency between application read models and direct CORE-01 / CORE-02 queries
// ---------------------------------------------------------------------------

describe('consistency with CORE-01 and CORE-02 domain queries', () => {
  it('matches CORE-01 and CORE-02 queries exactly across mixed dependencies, references, and missing endpoints', () => {
    const session = unwrap(
      createNotebookSession({
        cells: [
          { id: 'Z', source: 'z = 1' },
          { id: 'M', source: 'm = 2' },
          { id: 'A', source: 'a = M' },
          { id: 'Blocked', source: 'blocked = MissingP' },
        ],
        edges: [
          { id: 'dMA', kind: 'data', sourceCellId: 'M', targetCellId: 'A' },
          { id: 'dMissingP', kind: 'data', sourceCellId: 'MissingP', targetCellId: 'Blocked' },
          { id: 'dMissingC', kind: 'data', sourceCellId: 'A', targetCellId: 'MissingC' },
          { id: 'rZA', kind: 'reference', sourceCellId: 'Z', targetCellId: 'A' },
          { id: 'rAZ', kind: 'reference', sourceCellId: 'A', targetCellId: 'Z' },
        ],
      }),
    );

    const model = getSessionReadModel(session);
    const graph = session.readiness.graph;

    // Diagnostics match CORE-01 validateGraph exactly
    const coreReport = validateGraph(graph);
    expect(model.diagnostics.isValidForExecution).toBe(coreReport.isValidForExecution);
    expect(model.diagnostics.isStructurallyClean).toBe(coreReport.isStructurallyClean);
    expect(model.diagnostics.cyclePath).toEqual(coreReport.cyclePath);
    expect(model.diagnostics.missingParents).toEqual(coreReport.missingParents);
    expect(model.diagnostics.missingChildren).toEqual(coreReport.missingChildren);
    expect(model.diagnostics.orphanedEdges).toEqual(coreReport.orphanedEdges);
    expect(model.diagnostics.brokenReferences).toEqual(coreReport.brokenReferences);
    expect(model.diagnostics.blockedCellIds).toEqual(coreReport.blockedNodeIds);

    // Topological order & eligible cells match CORE-01 / CORE-02 directly
    const coreTopo = topologicalSort(graph);
    expect(coreTopo.ok).toBe(true);
    if (coreTopo.ok) expect(model.topologicalOrder).toEqual(coreTopo.value);
    expect(model.eligibleCellIds).toEqual(getEligibleCells(session.readiness));
    expect(model.referenceEdges).toEqual(getReferenceEdges(graph));

    // Per-cell read models match CORE-01 adjacency and CORE-02 readiness exactly
    for (const cellModel of model.cells) {
      const coreReadiness = getCellReadiness(session.readiness, cellModel.id);
      expect(coreReadiness.ok).toBe(true);
      if (coreReadiness.ok) {
        expect(cellModel.executionStatus).toBe(coreReadiness.value.cell.executionStatus);
        expect(cellModel.freshness).toBe(coreReadiness.value.cell.freshness);
        expect(cellModel.isResultCurrent).toBe(isResultCurrent(session.readiness, cellModel.id));
        expect(cellModel.canExecuteNow).toBe(coreReadiness.value.canExecuteNow);
        expect(cellModel.needsExecution).toBe(coreReadiness.value.needsExecution);
        expect(cellModel.missingParents).toEqual(coreReadiness.value.missingParents);
        expect(cellModel.blockingReasons).toEqual(coreReadiness.value.blockingReasons);
      }

      const parents = getDataParents(graph, cellModel.id);
      const children = getDataChildren(graph, cellModel.id);
      if (parents.ok) expect(cellModel.dataParentIds).toEqual(parents.value);
      if (children.ok) expect(cellModel.dataChildIds).toEqual(children.value);
      expect(cellModel.referenceEdges).toEqual(getReferenceEdges(graph, cellModel.id));

      // Scoped valid execution order matches CORE-02 getExecutionPlan
      const appPlan = getValidExecutionOrder(session, cellModel.id);
      const corePlan = getExecutionPlan(session.readiness, cellModel.id);
      expect(appPlan.ok).toBe(corePlan.ok);
      if (appPlan.ok && corePlan.ok) {
        expect(appPlan.value.orderedCellIds).toEqual(corePlan.value.orderedNodeIds);
        expect(appPlan.value.staleCellIds).toEqual(corePlan.value.staleNodeIds);
        expect(appPlan.value.activeCellIds).toEqual(corePlan.value.activeNodeIds);
      }
    }

    // Reversing edge insertion order produces identical deterministic read models
    const reversedEdgesSession = unwrap(
      createNotebookSession({
        cells: [
          { id: 'Z', source: 'z = 1' },
          { id: 'M', source: 'm = 2' },
          { id: 'A', source: 'a = M' },
          { id: 'Blocked', source: 'blocked = MissingP' },
        ],
        edges: [
          { id: 'rAZ', kind: 'reference', sourceCellId: 'A', targetCellId: 'Z' },
          { id: 'rZA', kind: 'reference', sourceCellId: 'Z', targetCellId: 'A' },
          { id: 'dMissingC', kind: 'data', sourceCellId: 'A', targetCellId: 'MissingC' },
          { id: 'dMissingP', kind: 'data', sourceCellId: 'MissingP', targetCellId: 'Blocked' },
          { id: 'dMA', kind: 'data', sourceCellId: 'M', targetCellId: 'A' },
        ],
      }),
    );
    expect(getSessionReadModel(reversedEdgesSession)).toEqual(model);
  });
});
