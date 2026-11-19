import { describe, expect, it } from 'vitest';
import {
  addNode,
  createEmptyGraph,
  createGraph,
  findBrokenReferenceEdges,
  findDataCycle,
  findMissingChildren,
  findMissingParents,
  getBlockedNodes,
  getDataChildren,
  getDataParents,
  getDownstreamAffected,
  getMissingParents,
  getReferenceEdges,
  getUpstreamExecutionOrder,
  isValidIdentifier,
  linkEdge,
  parseEdgeId,
  parseNodeId,
  removeNode,
  topologicalSort,
  unlinkEdge,
  validateGraph,
  wouldCreateCycle,
  type DependencyGraph,
  type EdgeId,
  type EdgeKind,
  type GraphEdge,
  type GraphResult,
  type NodeId,
} from './dependencyGraph';

// ---------------------------------------------------------------------------
// Deterministic test helpers
// ---------------------------------------------------------------------------

function unwrap<T>(result: GraphResult<T>): T {
  if (!result.ok) {
    throw new Error(`Expected ok result, got ${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function n(raw: string): NodeId {
  return unwrap(parseNodeId(raw));
}

function e(raw: string): EdgeId {
  return unwrap(parseEdgeId(raw));
}

function edge(id: string, kind: EdgeKind, source: string, target: string): GraphEdge {
  return { id: e(id), kind, source: n(source), target: n(target) };
}

function dataEdge(id: string, source: string, target: string): GraphEdge {
  return edge(id, 'data', source, target);
}

function refEdge(id: string, source: string, target: string): GraphEdge {
  return edge(id, 'reference', source, target);
}

function snapshotGraph(graph: DependencyGraph): {
  nodes: string[];
  edges: Array<{ id: string; kind: EdgeKind; source: string; target: string }>;
} {
  return {
    nodes: [...graph.nodes].sort(),
    edges: [...graph.edges.values()]
      .map((item) => ({ id: item.id, kind: item.kind, source: item.source, target: item.target }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

/** Deterministic Mulberry32 PRNG for reproducible property-oriented tests. */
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
// 1. Typed identities
// ---------------------------------------------------------------------------

describe('typed node and edge identities', () => {
  it('accepts non-empty trimmed identifiers and rejects invalid ones', () => {
    expect(isValidIdentifier('cell-1')).toBe(true);
    expect(isValidIdentifier('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(parseNodeId('cell_A').ok).toBe(true);
    expect(parseEdgeId('edge-1').ok).toBe(true);

    for (const bad of ['', ' ', '   ', ' A', 'A ', '\tA', 'A\n', null, undefined, 42, {}]) {
      expect(isValidIdentifier(bad)).toBe(false);
      const nodeRes = parseNodeId(bad);
      expect(nodeRes.ok).toBe(false);
      if (!nodeRes.ok) {
        expect(nodeRes.error.code).toBe('INVALID_IDENTIFIER');
        if (nodeRes.error.code === 'INVALID_IDENTIFIER') {
          expect(nodeRes.error.field).toBe('nodeId');
        }
      }
      const edgeRes = parseEdgeId(bad);
      expect(edgeRes.ok).toBe(false);
      if (!edgeRes.ok) {
        expect(edgeRes.error.code).toBe('INVALID_IDENTIFIER');
        if (edgeRes.error.code === 'INVALID_IDENTIFIER') {
          expect(edgeRes.error.field).toBe('edgeId');
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Empty graphs and single nodes
// ---------------------------------------------------------------------------

describe('empty graphs and single nodes', () => {
  it('handles empty graphs cleanly across all queries', () => {
    const empty = createEmptyGraph();
    expect(empty.nodes.size).toBe(0);
    expect(empty.edges.size).toBe(0);
    expect(unwrap(topologicalSort(empty))).toEqual([]);
    expect(findDataCycle(empty)).toBeNull();
    expect(findMissingParents(empty)).toEqual([]);
    expect(findMissingChildren(empty)).toEqual([]);
    expect(findBrokenReferenceEdges(empty)).toEqual([]);
    expect(getBlockedNodes(empty)).toEqual([]);
    expect(getReferenceEdges(empty)).toEqual([]);
    expect(validateGraph(empty)).toEqual({
      isValidForExecution: true,
      isStructurallyClean: true,
      cyclePath: null,
      missingParents: [],
      missingChildren: [],
      orphanedEdges: [],
      brokenReferences: [],
      blockedNodeIds: [],
    });

    const fromEmpty = unwrap(createGraph({ nodes: [] }));
    expect(snapshotGraph(fromEmpty)).toEqual(snapshotGraph(empty));
  });

  it('handles single-node graphs and removing the sole node', () => {
    const g1 = unwrap(addNode(createEmptyGraph(), n('A')));
    expect(unwrap(topologicalSort(g1))).toEqual([n('A')]);
    expect(unwrap(getUpstreamExecutionOrder(g1, n('A')))).toEqual([n('A')]);
    expect(unwrap(getDownstreamAffected(g1, n('A')))).toEqual({
      sourceNodeId: n('A'),
      directNodeIds: [],
      affectedNodeIds: [],
    });
    expect(unwrap(getDataParents(g1, n('A')))).toEqual([]);
    expect(unwrap(getDataChildren(g1, n('A')))).toEqual([]);
    expect(unwrap(getMissingParents(g1, n('A')))).toEqual([]);
    expect(findDataCycle(g1)).toBeNull();

    const removed = unwrap(removeNode(g1, n('A')));
    expect(removed.graph.nodes.size).toBe(0);
    expect(removed.affectedChildren).toEqual([]);
    expect(removed.retainedMissingParentEdgeIds).toEqual([]);
    expect(removed.retainedBrokenReferenceEdgeIds).toEqual([]);
    expect(removed.removedEdgeIds).toEqual([]);
    // Original graph untouched
    expect(g1.nodes.has(n('A'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 3. Valid dependency chains, branching, and merging
// ---------------------------------------------------------------------------

describe('valid chains, branching, and merging dependencies', () => {
  it('orders linear chains strictly along dependency direction even when reverse-alphabetical', () => {
    const graph = unwrap(
      createGraph({
        nodes: [n('n1'), n('n2'), n('n3'), n('n4')],
        edges: [
          dataEdge('e1', 'n4', 'n3'),
          dataEdge('e2', 'n3', 'n2'),
          dataEdge('e3', 'n2', 'n1'),
        ],
      }),
    );

    expect(unwrap(topologicalSort(graph))).toEqual([n('n4'), n('n3'), n('n2'), n('n1')]);
    expect(unwrap(getUpstreamExecutionOrder(graph, n('n2')))).toEqual([
      n('n4'),
      n('n3'),
      n('n2'),
    ]);
    expect(unwrap(getUpstreamExecutionOrder(graph, n('n4')))).toEqual([n('n4')]);
  });

  it('orders branching and merging diamond DAGs deterministically', () => {
    // A -> B, A -> C, B -> D, C -> D, E -> D, D -> F, independent Z
    const graph = unwrap(
      createGraph({
        nodes: [n('Z'), n('F'), n('D'), n('C'), n('B'), n('E'), n('A')],
        edges: [
          dataEdge('e1', 'A', 'B'),
          dataEdge('e2', 'A', 'C'),
          dataEdge('e3', 'B', 'D'),
          dataEdge('e4', 'C', 'D'),
          dataEdge('e5', 'E', 'D'),
          dataEdge('e6', 'D', 'F'),
        ],
      }),
    );

    // Lexicographically smallest valid topological order:
    // Zero in-degree initially: {A, E, Z} -> pick A -> ready {B, C, E, Z} -> B -> C -> E -> D -> F -> Z
    expect(unwrap(topologicalSort(graph))).toEqual([
      n('A'),
      n('B'),
      n('C'),
      n('E'),
      n('D'),
      n('F'),
      n('Z'),
    ]);

    // Upstream closure for D excludes F and Z
    expect(unwrap(getUpstreamExecutionOrder(graph, n('D')))).toEqual([
      n('A'),
      n('B'),
      n('C'),
      n('E'),
      n('D'),
    ]);

    // Upstream closure for C includes only A -> C
    expect(unwrap(getUpstreamExecutionOrder(graph, n('C')))).toEqual([n('A'), n('C')]);
    expect(unwrap(getDataParents(graph, n('D')))).toEqual([n('B'), n('C'), n('E')]);
    expect(unwrap(getDataChildren(graph, n('A')))).toEqual([n('B'), n('C')]);
  });
});

// ---------------------------------------------------------------------------
// 4. Direct cycles, indirect cycles, and self-dependencies
// ---------------------------------------------------------------------------

describe('cycle detection and self-dependency rejection', () => {
  it('rejects self-dependencies and self-references', () => {
    const graph = unwrap(createGraph({ nodes: [n('A')] }));
    expect(wouldCreateCycle(graph, n('A'), n('A'))).toEqual([n('A'), n('A')]);

    const dataRes = linkEdge(graph, dataEdge('e-self', 'A', 'A'));
    expect(dataRes.ok).toBe(false);
    if (!dataRes.ok) {
      expect(dataRes.error.code).toBe('SELF_DEPENDENCY');
      if (dataRes.error.code === 'SELF_DEPENDENCY') {
        expect(dataRes.error.cyclePath).toEqual([n('A'), n('A')]);
      }
    }

    const refRes = linkEdge(graph, refEdge('r-self', 'A', 'A'));
    expect(refRes.ok).toBe(false);
    if (!refRes.ok) {
      expect(refRes.error.code).toBe('SELF_REFERENCE');
    }

    const fromSnap = createGraph({
      nodes: [n('A')],
      edges: [dataEdge('e-self', 'A', 'A')],
    });
    expect(fromSnap.ok).toBe(false);
    if (!fromSnap.ok) {
      expect(fromSnap.error.code).toBe('SELF_DEPENDENCY');
    }
  });

  it('rejects direct 2-node cycles before accepting the dependency', () => {
    const g1 = unwrap(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('e1', 'A', 'B')],
      }),
    );

    expect(wouldCreateCycle(g1, n('B'), n('A'))).toEqual([n('B'), n('A'), n('B')]);

    const res = linkEdge(g1, dataEdge('e2', 'B', 'A'));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('CYCLE_DETECTED');
      if (res.error.code === 'CYCLE_DETECTED') {
        expect(res.error.cyclePath).toEqual([n('B'), n('A'), n('B')]);
        expect(res.error.candidateEdgeId).toBe(e('e2'));
      }
    }
  });

  it('rejects indirect multi-hop cycles with the shortest deterministic witness path', () => {
    // A -> B -> C -> D, plus shortcut A -> D (so D -> A has shortest cycle D -> A -> D)
    const g1 = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C'), n('D')],
        edges: [
          dataEdge('e1', 'A', 'B'),
          dataEdge('e2', 'B', 'C'),
          dataEdge('e3', 'C', 'D'),
          dataEdge('e4', 'A', 'D'),
        ],
      }),
    );

    // D -> B forms unique cycle D -> B -> C -> D
    expect(wouldCreateCycle(g1, n('D'), n('B'))).toEqual([n('D'), n('B'), n('C'), n('D')]);
    const res1 = linkEdge(g1, dataEdge('e5', 'D', 'B'));
    expect(res1.ok).toBe(false);
    if (!res1.ok && res1.error.code === 'CYCLE_DETECTED') {
      expect(res1.error.cyclePath).toEqual([n('D'), n('B'), n('C'), n('D')]);
    }

    // D -> A has both D -> A -> D (length 2) and D -> A -> B -> C -> D (length 4); BFS finds shortest
    expect(wouldCreateCycle(g1, n('D'), n('A'))).toEqual([n('D'), n('A'), n('D')]);
  });

  it('rejects cyclic graphs in createGraph with an elementary cycle witness (no lasso tail)', () => {
    // Tail X -> A, cycle A -> B -> C -> A
    const res = createGraph({
      nodes: [n('X'), n('A'), n('B'), n('C')],
      edges: [
        dataEdge('e0', 'X', 'A'),
        dataEdge('e1', 'A', 'B'),
        dataEdge('e2', 'B', 'C'),
        dataEdge('e3', 'C', 'A'),
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('CYCLE_DETECTED');
      if (res.error.code === 'CYCLE_DETECTED') {
        expect(res.error.cyclePath).toEqual([n('A'), n('B'), n('C'), n('A')]);
      }
    }
  });

  it('rejects addNode if activating pre-existing dangling data edges would form a cycle', () => {
    // Externally loaded snapshot where B is absent, with A -> B (missing child) and B -> A (missing parent)
    const graph = unwrap(
      createGraph({
        nodes: [n('A')],
        edges: [dataEdge('e1', 'A', 'B'), dataEdge('e2', 'B', 'A')],
      }),
    );
    const before = snapshotGraph(graph);

    const res = addNode(graph, n('B'));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('CYCLE_DETECTED');
    }
    expect(snapshotGraph(graph)).toEqual(before);
  });

  it('safely detects cycles on an unvalidated forged graph object without looping infinitely', () => {
    const forged: DependencyGraph = {
      nodes: new Set([n('A'), n('B')]),
      edges: new Map([
        [e('e1'), dataEdge('e1', 'A', 'B')],
        [e('e2'), dataEdge('e2', 'B', 'A')],
      ]),
    };

    expect(findDataCycle(forged)).toEqual([n('A'), n('B'), n('A')]);

    const topo = topologicalSort(forged);
    expect(topo.ok).toBe(false);
    if (!topo.ok) expect(topo.error.code).toBe('CYCLE_DETECTED');

    const upstream = getUpstreamExecutionOrder(forged, n('B'));
    expect(upstream.ok).toBe(false);
    if (!upstream.ok) expect(upstream.error.code).toBe('CYCLE_DETECTED');

    const downstream = getDownstreamAffected(forged, n('A'));
    expect(downstream.ok).toBe(false);
    if (!downstream.ok) expect(downstream.error.code).toBe('CYCLE_DETECTED');

    const report = validateGraph(forged);
    expect(report.isValidForExecution).toBe(false);
    expect(report.cyclePath).toEqual([n('A'), n('B'), n('A')]);
  });
});

// ---------------------------------------------------------------------------
// 5. Duplicate edges and data-vs-reference separation
// ---------------------------------------------------------------------------

describe('duplicate edges and data vs reference edge distinction', () => {
  it('rejects duplicate EdgeId and duplicate semantic (kind, source, target) edges', () => {
    const g1 = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [dataEdge('e1', 'A', 'B')],
      }),
    );

    const dupId = linkEdge(g1, dataEdge('e1', 'B', 'C'));
    expect(dupId.ok).toBe(false);
    if (!dupId.ok) {
      expect(dupId.error.code).toBe('DUPLICATE_EDGE_ID');
    }

    const dupSemantic = linkEdge(g1, dataEdge('e2', 'A', 'B'));
    expect(dupSemantic.ok).toBe(false);
    if (!dupSemantic.ok) {
      expect(dupSemantic.error.code).toBe('DUPLICATE_EDGE');
      if (dupSemantic.error.code === 'DUPLICATE_EDGE') {
        expect(dupSemantic.error.existingEdgeId).toBe(e('e1'));
      }
    }

    const dupInCreate = createGraph({
      nodes: [n('A'), n('B')],
      edges: [dataEdge('e1', 'A', 'B'), dataEdge('e2', 'A', 'B')],
    });
    expect(dupInCreate.ok).toBe(false);
    if (!dupInCreate.ok) {
      expect(dupInCreate.error.code).toBe('DUPLICATE_EDGE');
    }
  });

  it('preserves distinction between data and reference edges and allows bidirectional/cyclic references', () => {
    let g = unwrap(createGraph({ nodes: [n('A'), n('B'), n('C')] }));
    // Data edge A -> B
    g = unwrap(linkEdge(g, dataEdge('d1', 'A', 'B')));
    // Coexisting reference edge A -> B (same direction, different kind -> allowed)
    g = unwrap(linkEdge(g, refEdge('r1', 'A', 'B')));
    // Reverse reference edge B -> A (bidirectional reference -> allowed, does NOT cycle with d1)
    g = unwrap(linkEdge(g, refEdge('r2', 'B', 'A')));
    // Reference cycle B -> C -> A
    g = unwrap(linkEdge(g, refEdge('r3', 'B', 'C')));
    g = unwrap(linkEdge(g, refEdge('r4', 'C', 'A')));

    expect(findDataCycle(g)).toBeNull();
    expect(wouldCreateCycle(g, n('A'), n('C'))).toBeNull();
    expect(unwrap(topologicalSort(g))).toEqual([n('A'), n('B'), n('C')]);
    expect(unwrap(getUpstreamExecutionOrder(g, n('C')))).toEqual([n('C')]);
    expect(unwrap(getDownstreamAffected(g, n('A')))).toEqual({
      sourceNodeId: n('A'),
      directNodeIds: [n('B')],
      affectedNodeIds: [n('B')],
    });
    expect(getReferenceEdges(g).map((x) => x.id)).toEqual([e('r1'), e('r2'), e('r3'), e('r4')]);
    expect(getReferenceEdges(g, n('C')).map((x) => x.id)).toEqual([e('r3'), e('r4')]);

    // Duplicate reference edge still rejected
    const dupRef = linkEdge(g, refEdge('r-dup', 'A', 'B'));
    expect(dupRef.ok).toBe(false);
    if (!dupRef.ok) {
      expect(dupRef.error.code).toBe('DUPLICATE_EDGE');
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Missing parents, missing children, deletion policy, and explicit unlink
// ---------------------------------------------------------------------------

describe('missing parents, missing children, and explicit link/unlink semantics', () => {
  it('retains child and missing-parent diagnostic on parent removal without cascade deletion or parent reassignment', () => {
    // A -> B -> C
    const g0 = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [dataEdge('eAB', 'A', 'B'), dataEdge('eBC', 'B', 'C')],
      }),
    );

    // Delete middle node B
    const removed = unwrap(removeNode(g0, n('B')));
    const g1 = removed.graph;

    // A and C both survive; B is gone
    expect([...g1.nodes].sort()).toEqual([n('A'), n('C')]);
    // No automatic parent reassignment (no A -> C created!)
    expect(unwrap(getDataChildren(g1, n('A')))).toEqual([]);
    expect(unwrap(getDataParents(g1, n('C')))).toEqual([]);
    // A -> B detached (B was child), B -> C retained (B was parent of surviving C)
    expect(removed.removedEdgeIds).toEqual([e('eAB')]);
    expect(removed.retainedMissingParentEdgeIds).toEqual([e('eBC')]);
    expect(removed.affectedChildren).toEqual([n('C')]);

    // A is unaffected and runnable
    expect(unwrap(getMissingParents(g1, n('A')))).toEqual([]);
    expect(unwrap(getUpstreamExecutionOrder(g1, n('A')))).toEqual([n('A')]);

    // C reports missing required parent B and is blocked
    expect(unwrap(getMissingParents(g1, n('C')))).toEqual([
      { edgeId: e('eBC'), childId: n('C'), missingParentId: n('B') },
    ]);
    expect(getBlockedNodes(g1)).toEqual([n('C')]);

    const cOrder = getUpstreamExecutionOrder(g1, n('C'));
    expect(cOrder.ok).toBe(false);
    if (!cOrder.ok) {
      expect(cOrder.error.code).toBe('MISSING_REQUIRED_PARENTS');
      if (cOrder.error.code === 'MISSING_REQUIRED_PARENTS') {
        expect(cOrder.error.missingParents).toEqual([
          { edgeId: e('eBC'), childId: n('C'), missingParentId: n('B') },
        ]);
      }
    }

    // Explicit unlink clears missing parent diagnostic and unblocks C
    const unlinked = unwrap(unlinkEdge(g1, e('eBC')));
    expect(unlinked.removedEdge).toEqual(dataEdge('eBC', 'B', 'C'));
    expect(findMissingParents(unlinked.graph)).toEqual([]);
    expect(getBlockedNodes(unlinked.graph)).toEqual([]);
    expect(unwrap(getUpstreamExecutionOrder(unlinked.graph, n('C')))).toEqual([n('C')]);

    // Alternatively, restoring B via addNode reconnects B -> C cleanly
    const restored = unwrap(addNode(g1, n('B')));
    expect(findMissingParents(restored)).toEqual([]);
    expect(unwrap(getUpstreamExecutionOrder(restored, n('C')))).toEqual([n('B'), n('C')]);
  });

  it('propagates blocked status transitively from a missing root parent without blocking unrelated branches', () => {
    // A -> B -> C and unrelated X -> Y
    const g0 = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C'), n('X'), n('Y')],
        edges: [
          dataEdge('e1', 'A', 'B'),
          dataEdge('e2', 'B', 'C'),
          dataEdge('e3', 'X', 'Y'),
        ],
      }),
    );

    const g1 = unwrap(removeNode(g0, n('A'))).graph;

    // Only B has a direct missing parent, but both B and C are blocked
    expect(unwrap(getMissingParents(g1, n('B')))).toEqual([
      { edgeId: e('e1'), childId: n('B'), missingParentId: n('A') },
    ]);
    expect(unwrap(getMissingParents(g1, n('C')))).toEqual([]);
    expect(getBlockedNodes(g1)).toEqual([n('B'), n('C')]);

    // Upstream plan for C fails due to transitive missing parent A -> B
    const cPlan = getUpstreamExecutionOrder(g1, n('C'));
    expect(cPlan.ok).toBe(false);
    if (!cPlan.ok) {
      expect(cPlan.error.code).toBe('MISSING_REQUIRED_PARENTS');
    }

    // Unrelated branch X -> Y remains completely runnable!
    expect(unwrap(getUpstreamExecutionOrder(g1, n('Y')))).toEqual([n('X'), n('Y')]);
    // Full graph topologicalSort still orders all live nodes cleanly
    expect(unwrap(topologicalSort(g1))).toEqual([n('B'), n('C'), n('X'), n('Y')]);
  });

  it('preserves upstream parent unchanged when a child node is removed (GR-05)', () => {
    const g0 = unwrap(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('eAB', 'A', 'B')],
      }),
    );

    const res = unwrap(removeNode(g0, n('B')));
    expect([...res.graph.nodes]).toEqual([n('A')]);
    expect(res.graph.edges.size).toBe(0);
    expect(res.removedEdgeIds).toEqual([e('eAB')]);
    expect(res.affectedChildren).toEqual([]);
    expect(res.retainedMissingParentEdgeIds).toEqual([]);
    expect(validateGraph(res.graph).isValidForExecution).toBe(true);
    expect(validateGraph(res.graph).isStructurallyClean).toBe(true);
  });

  it('detects missing children and orphaned edges in loaded snapshots without blocking live parents', () => {
    const g = unwrap(
      createGraph({
        nodes: [n('A')],
        edges: [
          dataEdge('e-missing-child', 'A', 'GhostChild'),
          dataEdge('e-orphan', 'GhostParent', 'GhostTarget'),
          refEdge('r-broken', 'A', 'GhostRef'),
        ],
      }),
    );

    expect(findMissingParents(g)).toEqual([]);
    expect(findMissingChildren(g)).toEqual([
      { edgeId: e('e-missing-child'), sourceId: n('A'), missingChildId: n('GhostChild') },
    ]);
    expect(findBrokenReferenceEdges(g)).toEqual([
      {
        edgeId: e('r-broken'),
        sourceId: n('A'),
        targetId: n('GhostRef'),
        missingEndpoint: 'target',
      },
    ]);
    expect(getBlockedNodes(g)).toEqual([]);

    const report = validateGraph(g);
    expect(report.isValidForExecution).toBe(true);
    expect(report.isStructurallyClean).toBe(false);
    expect(report.orphanedEdges).toEqual([
      {
        edgeId: e('e-orphan'),
        kind: 'data',
        missingSourceId: n('GhostParent'),
        missingTargetId: n('GhostTarget'),
      },
    ]);

    // Live queries never emit nonexistent nodes
    expect(unwrap(topologicalSort(g))).toEqual([n('A')]);
    expect(unwrap(getDownstreamAffected(g, n('A')))).toEqual({
      sourceNodeId: n('A'),
      directNodeIds: [],
      affectedNodeIds: [],
    });
    expect(unwrap(getDataChildren(g, n('A')))).toEqual([]);
  });

  it('retains broken reference target indicator on target deletion without blocking source', () => {
    const g0 = unwrap(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [refEdge('rAB', 'A', 'B'), refEdge('rBA', 'B', 'A')],
      }),
    );

    const removed = unwrap(removeNode(g0, n('B')));
    expect(removed.retainedBrokenReferenceEdgeIds).toEqual([e('rAB')]);
    expect(removed.removedEdgeIds).toEqual([e('rBA')]);
    expect(findBrokenReferenceEdges(removed.graph)).toEqual([
      { edgeId: e('rAB'), sourceId: n('A'), targetId: n('B'), missingEndpoint: 'target' },
    ]);
    expect(validateGraph(removed.graph).isValidForExecution).toBe(true);
    expect(validateGraph(removed.graph).isStructurallyClean).toBe(false);
  });

  it('rejects linkEdge when source or target node does not exist', () => {
    const g = unwrap(createGraph({ nodes: [n('A')] }));

    const missingSrc = linkEdge(g, dataEdge('e1', 'Missing', 'A'));
    expect(missingSrc.ok).toBe(false);
    if (!missingSrc.ok) expect(missingSrc.error.code).toBe('MISSING_SOURCE_NODE');

    const missingDst = linkEdge(g, dataEdge('e2', 'A', 'Missing'));
    expect(missingDst.ok).toBe(false);
    if (!missingDst.ok) expect(missingDst.error.code).toBe('MISSING_TARGET_NODE');
  });
});

// ---------------------------------------------------------------------------
// 7. Stable deterministic ordering
// ---------------------------------------------------------------------------

describe('stable deterministic ordering', () => {
  it('produces identical topological ordering regardless of node or edge insertion order', () => {
    const nodeList = [n('cell-10'), n('cell-2'), n('Alpha'), n('alpha'), n('B'), n('C')];
    const edgeList = [
      dataEdge('e1', 'cell-10', 'alpha'),
      dataEdge('e2', 'cell-2', 'alpha'),
      dataEdge('e3', 'B', 'C'),
      refEdge('r1', 'C', 'Alpha'),
    ];

    const baseline = unwrap(topologicalSort(unwrap(createGraph({ nodes: nodeList, edges: edgeList }))));
    // Verify exact UTF-16 code-unit order: 'Alpha' < 'B' < 'C' < 'alpha' < 'cell-10' < 'cell-2'
    // Ready initially: Alpha, B, cell-10, cell-2
    // -> Alpha -> B -> C -> cell-10 -> cell-2 -> alpha
    expect(baseline).toEqual([
      n('Alpha'),
      n('B'),
      n('C'),
      n('cell-10'),
      n('cell-2'),
      n('alpha'),
    ]);

    const rng = mulberry32(20261119);
    for (let trial = 0; trial < 20; trial += 1) {
      const g = unwrap(
        createGraph({
          nodes: shuffle(nodeList, rng),
          edges: shuffle(edgeList, rng),
        }),
      );
      expect(unwrap(topologicalSort(g))).toEqual(baseline);
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Downstream invalidation after a dependency changes
// ---------------------------------------------------------------------------

describe('downstream invalidation', () => {
  it('identifies direct and transitive data-dependents in topological order and ignores references', () => {
    // A -> B -> D -> E, A -> C -> D, X -> D (external parent), B --ref--> R, A --ref--> Q -> S
    const g0 = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C'), n('D'), n('E'), n('X'), n('R'), n('Q'), n('S')],
        edges: [
          dataEdge('eAB', 'A', 'B'),
          dataEdge('eAC', 'A', 'C'),
          dataEdge('eBD', 'B', 'D'),
          dataEdge('eCD', 'C', 'D'),
          dataEdge('eDE', 'D', 'E'),
          dataEdge('eXD', 'X', 'D'),
          refEdge('rBR', 'B', 'R'),
          refEdge('rAQ', 'A', 'Q'),
          dataEdge('eQS', 'Q', 'S'),
        ],
      }),
    );

    expect(unwrap(getDownstreamAffected(g0, n('A')))).toEqual({
      sourceNodeId: n('A'),
      directNodeIds: [n('B'), n('C')],
      affectedNodeIds: [n('B'), n('C'), n('D'), n('E')],
    });

    expect(unwrap(getDownstreamAffected(g0, n('X')))).toEqual({
      sourceNodeId: n('X'),
      directNodeIds: [n('D')],
      affectedNodeIds: [n('D'), n('E')],
    });

    expect(unwrap(getDownstreamAffected(g0, n('E')))).toEqual({
      sourceNodeId: n('E'),
      directNodeIds: [],
      affectedNodeIds: [],
    });

    // After unlinking D -> E, changing A no longer invalidates E
    const g1 = unwrap(unlinkEdge(g0, e('eDE'))).graph;
    expect(unwrap(getDownstreamAffected(g1, n('A')))).toEqual({
      sourceNodeId: n('A'),
      directNodeIds: [n('B'), n('C')],
      affectedNodeIds: [n('B'), n('C'), n('D')],
    });

    // Missing node returns NODE_NOT_FOUND
    const missing = getDownstreamAffected(g0, n('Unknown'));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe('NODE_NOT_FOUND');
    }
  });
});

// ---------------------------------------------------------------------------
// 9. Immutability: invalid graph operations must not mutate original state
// ---------------------------------------------------------------------------

describe('immutability on invalid operations', () => {
  it('never mutates original graph on any rejected operation', () => {
    const original = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [dataEdge('e1', 'A', 'B'), dataEdge('e2', 'B', 'C'), refEdge('r1', 'C', 'A')],
      }),
    );
    const baseline = snapshotGraph(original);

    const invalidAttempts: Array<GraphResult<unknown>> = [
      addNode(original, n('A')),
      addNode(original, '' as NodeId),
      removeNode(original, n('Z')),
      removeNode(original, '  ' as NodeId),
      linkEdge(original, dataEdge('e1', 'A', 'C')), // duplicate EdgeId
      linkEdge(original, dataEdge('e-dup', 'A', 'B')), // duplicate semantic edge
      linkEdge(original, dataEdge('e-self', 'A', 'A')), // self-dependency
      linkEdge(original, refEdge('r-self', 'A', 'A')), // self-reference
      linkEdge(original, dataEdge('e-cycle', 'C', 'A')), // cycle
      linkEdge(original, dataEdge('e-no-src', 'Missing', 'A')), // missing source
      linkEdge(original, dataEdge('e-no-dst', 'A', 'Missing')), // missing target
      linkEdge(original, { id: e('bad-kind'), kind: 'unknown' as EdgeKind, source: n('A'), target: n('C') }),
      unlinkEdge(original, e('nonexistent')),
      unlinkEdge(original, '' as EdgeId),
      getUpstreamExecutionOrder(original, n('Missing')),
      getDownstreamAffected(original, n('Missing')),
      getMissingParents(original, n('Missing')),
    ];

    for (const attempt of invalidAttempts) {
      expect(attempt.ok).toBe(false);
      expect(snapshotGraph(original)).toEqual(baseline);
    }
  });
});

// ---------------------------------------------------------------------------
// 10. Property-oriented invariants & scale/stack safety
// ---------------------------------------------------------------------------

describe('property-oriented invariants', () => {
  it('satisfies DAG topological order, order-independence, cycle witness, downstream reachability, and reference orthogonality across 60 seeded random DAGs', () => {
    const rng = mulberry32(0x5eed1234);

    for (let trial = 0; trial < 60; trial += 1) {
      const nodeCount = 2 + Math.floor(rng() * 14);
      const nodeIds: NodeId[] = Array.from({ length: nodeCount }, (_, idx) =>
        n(`node-${String(idx).padStart(2, '0')}`),
      );
      // Random hidden linear order guarantees generated forward data edges are acyclic
      const hiddenOrder = shuffle(nodeIds, rng);

      let graph = createEmptyGraph();
      for (const id of shuffle(nodeIds, rng)) {
        graph = unwrap(addNode(graph, id));
      }

      let edgeCounter = 0;
      const acceptedDataEdges: GraphEdge[] = [];
      for (let i = 0; i < hiddenOrder.length; i += 1) {
        for (let j = i + 1; j < hiddenOrder.length; j += 1) {
          if (rng() < 0.35) {
            edgeCounter += 1;
            const candidate = dataEdge(`d-${edgeCounter}`, hiddenOrder[i], hiddenOrder[j]);
            graph = unwrap(linkEdge(graph, candidate));
            acceptedDataEdges.push(candidate);
          }
        }
      }

      // Property 1: topologicalSort succeeds, is a permutation of live nodes, and respects every data edge
      const topo = unwrap(topologicalSort(graph));
      expect(topo.length).toBe(nodeIds.length);
      expect(new Set(topo).size).toBe(nodeIds.length);
      const position = new Map<NodeId, number>(topo.map((id, idx) => [id, idx]));
      for (const de of acceptedDataEdges) {
        expect(position.get(de.source)!).toBeLessThan(position.get(de.target)!);
      }

      // Property 2: Order-independence under shuffled node and edge insertion
      const rebuilt = unwrap(
        createGraph({
          nodes: shuffle(nodeIds, rng),
          edges: shuffle(acceptedDataEdges, rng),
        }),
      );
      expect(unwrap(topologicalSort(rebuilt))).toEqual(topo);
      expect(validateGraph(rebuilt)).toEqual(validateGraph(graph));

      // Property 3 & 4: Cycle soundness/completeness & exact downstream reachability
      const downstreamMap = new Map<NodeId, ReadonlySet<NodeId>>();
      for (const id of nodeIds) {
        const down = unwrap(getDownstreamAffected(graph, id));
        expect(down.affectedNodeIds.includes(id)).toBe(false);
        expect(new Set(down.affectedNodeIds).size).toBe(down.affectedNodeIds.length);
        // Affected order respects every live data edge within the affected subset
        const downPos = new Map(down.affectedNodeIds.map((x, idx) => [x, idx]));
        for (const de of acceptedDataEdges) {
          if (downPos.has(de.source) && downPos.has(de.target)) {
            expect(downPos.get(de.source)!).toBeLessThan(downPos.get(de.target)!);
          }
        }
        downstreamMap.set(id, new Set(down.affectedNodeIds));
      }

      // Check sample candidate edges (u -> v) for cycle equivalence
      for (let check = 0; check < 15; check += 1) {
        const u = nodeIds[Math.floor(rng() * nodeIds.length)];
        const v = nodeIds[Math.floor(rng() * nodeIds.length)];
        if (u === v) continue;
        const witness = wouldCreateCycle(graph, u, v);
        const vReachesU = downstreamMap.get(v)!.has(u);
        expect(witness !== null).toBe(vReachesU);

        if (witness !== null) {
          expect(witness[0]).toBe(u);
          expect(witness[1]).toBe(v);
          expect(witness[witness.length - 1]).toBe(u);
          // Verify every hop after (u -> v) is an actual live data edge in graph
          for (let k = 1; k < witness.length - 1; k += 1) {
            const exists = acceptedDataEdges.some(
              (de) => de.source === witness[k] && de.target === witness[k + 1],
            );
            expect(exists).toBe(true);
          }

          // Attempting to link must fail and leave graph unchanged
          const before = snapshotGraph(graph);
          const attempt = linkEdge(graph, dataEdge(`cyc-${trial}-${check}`, u, v));
          expect(attempt.ok).toBe(false);
          if (!attempt.ok) {
            expect(attempt.error.code).toBe('CYCLE_DETECTED');
          }
          expect(snapshotGraph(graph)).toEqual(before);
        }
      }

      // Property 5: Adding arbitrary bidirectional/cyclic reference edges never changes execution semantics
      let withRefs = graph;
      let refCounter = 0;
      const cycleLimit = nodeIds.length > 2 ? nodeIds.length : nodeIds.length - 1;
      for (let i = 0; i < cycleLimit; i += 1) {
        const next = nodeIds[(i + 1) % nodeIds.length];
        if (nodeIds[i] !== next) {
          refCounter += 1;
          withRefs = unwrap(linkEdge(withRefs, refEdge(`ref-fwd-${refCounter}`, nodeIds[i], next)));
          refCounter += 1;
          withRefs = unwrap(linkEdge(withRefs, refEdge(`ref-rev-${refCounter}`, next, nodeIds[i])));
        }
      }
      expect(unwrap(topologicalSort(withRefs))).toEqual(topo);
      expect(findDataCycle(withRefs)).toBeNull();
      expect(getBlockedNodes(withRefs)).toEqual([]);
      for (const id of nodeIds) {
        expect(unwrap(getDownstreamAffected(withRefs, id))).toEqual(
          unwrap(getDownstreamAffected(graph, id)),
        );
        expect(unwrap(getUpstreamExecutionOrder(withRefs, id))).toEqual(
          unwrap(getUpstreamExecutionOrder(graph, id)),
        );
      }
    }
  });

  it('preserves acyclicity, non-cascade deletion, and immutability across 200 seeded random mutations', () => {
    const rng = mulberry32(0xc0de0001);
    const pool: NodeId[] = Array.from({ length: 10 }, (_, i) => n(`p-${i}`));
    let graph = createEmptyGraph();
    let edgeSeq = 0;

    for (let step = 0; step < 200; step += 1) {
      const before = snapshotGraph(graph);
      const op = Math.floor(rng() * 4);

      if (op === 0) {
        // addNode
        const candidate = pool[Math.floor(rng() * pool.length)];
        const res = addNode(graph, candidate);
        if (res.ok) {
          expect(before.nodes.includes(candidate)).toBe(false);
          graph = res.value;
        } else {
          expect(snapshotGraph(graph)).toEqual(before);
        }
      } else if (op === 1) {
        // removeNode
        const candidate = pool[Math.floor(rng() * pool.length)];
        const res = removeNode(graph, candidate);
        if (res.ok) {
          // Non-cascade invariant: every other live node survives
          for (const id of before.nodes) {
            if (id !== candidate) {
              expect(res.value.graph.nodes.has(n(id))).toBe(true);
            }
          }
          // Every retained missing-parent edge must actually point from candidate to a surviving node
          for (const retainedId of res.value.retainedMissingParentEdgeIds) {
            const retained = res.value.graph.edges.get(retainedId);
            expect(retained).toBeDefined();
            expect(retained?.kind).toBe('data');
            expect(retained?.source).toBe(candidate);
            expect(res.value.graph.nodes.has(retained!.target)).toBe(true);
          }
          // Never leaves missing-child data edges behind via normal API
          expect(findMissingChildren(res.value.graph)).toEqual([]);
          graph = res.value.graph;
        } else {
          expect(snapshotGraph(graph)).toEqual(before);
        }
      } else if (op === 2) {
        // linkEdge (data or reference)
        edgeSeq += 1;
        const kind: EdgeKind = rng() < 0.7 ? 'data' : 'reference';
        const src = pool[Math.floor(rng() * pool.length)];
        const dst = pool[Math.floor(rng() * pool.length)];
        const res = linkEdge(graph, { id: e(`m-${edgeSeq}`), kind, source: src, target: dst });
        if (res.ok) {
          graph = res.value;
        } else {
          expect(snapshotGraph(graph)).toEqual(before);
        }
      } else {
        // unlinkEdge
        const existingIds = [...graph.edges.keys()];
        const targetEdgeId =
          existingIds.length > 0 && rng() < 0.8
            ? existingIds[Math.floor(rng() * existingIds.length)]
            : e('missing-edge');
        const res = unlinkEdge(graph, targetEdgeId);
        if (res.ok) {
          expect(res.value.graph.edges.has(targetEdgeId)).toBe(false);
          graph = res.value.graph;
        } else {
          expect(snapshotGraph(graph)).toEqual(before);
        }
      }

      // Global invariant after EVERY step: live data subgraph is ALWAYS acyclic
      expect(findDataCycle(graph)).toBeNull();
      const sorted = topologicalSort(graph);
      expect(sorted.ok).toBe(true);
    }
  });

  it('handles deep 5,000-node chains without call-stack overflow', () => {
    const count = 5000;
    const nodes: NodeId[] = Array.from({ length: count }, (_, i) =>
      n(`c-${String(i).padStart(4, '0')}`),
    );
    const edges: GraphEdge[] = Array.from({ length: count - 1 }, (_, i) =>
      dataEdge(`e-${i}`, nodes[i], nodes[i + 1]),
    );

    const graph = unwrap(createGraph({ nodes, edges }));
    const sorted = unwrap(topologicalSort(graph));
    expect(sorted.length).toBe(count);
    expect(sorted[0]).toBe(nodes[0]);
    expect(sorted[count - 1]).toBe(nodes[count - 1]);

    const cycle = wouldCreateCycle(graph, nodes[count - 1], nodes[0]);
    expect(cycle).not.toBeNull();
    expect(cycle?.length).toBe(count + 1);

    const invalidation = unwrap(getDownstreamAffected(graph, nodes[0]));
    expect(invalidation.directNodeIds).toEqual([nodes[1]]);
    expect(invalidation.affectedNodeIds.length).toBe(count - 1);
  });
});

// ---------------------------------------------------------------------------
// 11. Focused engineering hardening regressions
// ---------------------------------------------------------------------------

describe('hardening: runtime immutability of exposed collections and references', () => {
  it('blocks runtime mutation of nodes and edges collections including prototype .call attacks', () => {
    const graph = unwrap(
      createGraph({
        nodes: [n('A'), n('B')],
        edges: [dataEdge('e1', 'A', 'B')],
      }),
    );
    const before = snapshotGraph(graph);

    expect(Object.isFrozen(graph)).toBe(true);
    expect(Object.isFrozen(graph.nodes)).toBe(true);
    expect(Object.isFrozen(graph.edges)).toBe(true);
    expect(Object.isFrozen(graph.edges.get(e('e1')))).toBe(true);

    // Mutator methods do not exist on exposed ReadonlySet / ReadonlyMap facades
    expect('add' in graph.nodes).toBe(false);
    expect('delete' in graph.nodes).toBe(false);
    expect('clear' in graph.nodes).toBe(false);
    expect('set' in graph.edges).toBe(false);
    expect('delete' in graph.edges).toBe(false);
    expect('clear' in graph.edges).toBe(false);

    // Prototype method hijacking fails with TypeError because backing Set/Map slots are private
    expect(() => Set.prototype.add.call(graph.nodes, n('C'))).toThrow(TypeError);
    expect(() => Set.prototype.delete.call(graph.nodes, n('A'))).toThrow(TypeError);
    expect(() => Set.prototype.clear.call(graph.nodes)).toThrow(TypeError);
    expect(() => Map.prototype.set.call(graph.edges, e('e2'), dataEdge('e2', 'B', 'A'))).toThrow(
      TypeError,
    );
    expect(() => Map.prototype.delete.call(graph.edges, e('e1'))).toThrow(TypeError);
    expect(() => Map.prototype.clear.call(graph.edges)).toThrow(TypeError);

    // Attempting to attach or mutate properties on frozen objects throws in strict mode
    expect(() => {
      (graph.nodes as unknown as Record<string, unknown>).add = () => {};
    }).toThrow(TypeError);
    expect(() => {
      (graph.edges.get(e('e1')) as unknown as { source: NodeId }).source = n('Z');
    }).toThrow(TypeError);

    // forEach passes the frozen readonly facade, never a mutable backing Set/Map
    let seenNodes = 0;
    graph.nodes.forEach((value, value2, receiver) => {
      seenNodes += 1;
      expect(value).toBe(value2);
      expect(receiver).toBe(graph.nodes);
      expect('add' in receiver).toBe(false);
    });
    expect(seenNodes).toBe(2);

    let seenEdges = 0;
    graph.edges.forEach((value, key, receiver) => {
      seenEdges += 1;
      expect(value.id).toBe(key);
      expect(receiver).toBe(graph.edges);
      expect('set' in receiver).toBe(false);
    });
    expect(seenEdges).toBe(1);

    expect(snapshotGraph(graph)).toEqual(before);
  });

  it('isolates graph state from post-call mutations of caller input collections and edge objects', () => {
    const inputNodes = new Set<NodeId>([n('A'), n('B')]);
    const mutableEdge: { id: EdgeId; kind: EdgeKind; source: NodeId; target: NodeId } = {
      id: e('e1'),
      kind: 'data',
      source: n('A'),
      target: n('B'),
    };
    const inputEdges = [mutableEdge];

    const g1 = unwrap(createGraph({ nodes: inputNodes, edges: inputEdges }));

    // Mutate caller inputs after createGraph
    inputNodes.add(n('C'));
    inputNodes.delete(n('A'));
    mutableEdge.source = n('B');
    mutableEdge.target = n('A');
    inputEdges.pop();

    expect([...g1.nodes].sort()).toEqual([n('A'), n('B')]);
    expect(g1.edges.get(e('e1'))).toEqual(dataEdge('e1', 'A', 'B'));

    // Also verify linkEdge clones and freezes caller-provided edge objects
    const g2 = unwrap(addNode(g1, n('C')));
    const mutableLinkEdge: { id: EdgeId; kind: EdgeKind; source: NodeId; target: NodeId } = {
      id: e('e2'),
      kind: 'data',
      source: n('B'),
      target: n('C'),
    };
    const g3 = unwrap(linkEdge(g2, mutableLinkEdge));
    mutableLinkEdge.source = n('C');
    mutableLinkEdge.target = n('A');
    expect(g3.edges.get(e('e2'))).toEqual(dataEdge('e2', 'B', 'C'));
    expect(Object.isFrozen(g3.edges.get(e('e2')))).toBe(true);
  });
});

describe('hardening: reactivation cycles in addNode()', () => {
  it('rejects indirect multi-hop reactivation cycle when re-adding a missing node without mutating state', () => {
    // Live path C -> D -> A, plus dangling A -> B (missing child B) and B -> C (missing parent B)
    const graph = unwrap(
      createGraph({
        nodes: [n('A'), n('C'), n('D')],
        edges: [
          dataEdge('eAB', 'A', 'B'),
          dataEdge('eBC', 'B', 'C'),
          dataEdge('eCD', 'C', 'D'),
          dataEdge('eDA', 'D', 'A'),
        ],
      }),
    );
    const before = snapshotGraph(graph);

    const res = addNode(graph, n('B'));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('CYCLE_DETECTED');
      if (res.error.code === 'CYCLE_DETECTED') {
        expect(res.error.cyclePath).toEqual([n('A'), n('B'), n('C'), n('D'), n('A')]);
      }
    }
    expect(snapshotGraph(graph)).toEqual(before);
    expect(graph.nodes.has(n('B'))).toBe(false);
  });

  it('rejects the closing step of a multi-step reactivation cycle across two missing nodes', () => {
    // Only A is live; A -> B (missing child), B -> C (orphaned), C -> A (missing parent)
    const g0 = unwrap(
      createGraph({
        nodes: [n('A')],
        edges: [
          dataEdge('eAB', 'A', 'B'),
          dataEdge('eBC', 'B', 'C'),
          dataEdge('eCA', 'C', 'A'),
        ],
      }),
    );

    // Step 1: Adding B activates A -> B only (still acyclic)
    const g1 = unwrap(addNode(g0, n('B')));
    expect(unwrap(topologicalSort(g1))).toEqual([n('A'), n('B')]);
    const beforeStep2 = snapshotGraph(g1);

    // Step 2: Adding C would activate both B -> C and C -> A, closing A -> B -> C -> A
    const step2 = addNode(g1, n('C'));
    expect(step2.ok).toBe(false);
    if (!step2.ok) {
      expect(step2.error.code).toBe('CYCLE_DETECTED');
      if (step2.error.code === 'CYCLE_DETECTED') {
        expect(step2.error.cyclePath).toEqual([n('A'), n('B'), n('C'), n('A')]);
      }
    }
    expect(snapshotGraph(g1)).toEqual(beforeStep2);
  });

  it('allows benign reactivation after removeNode + reverse link and allows reference-only reactivation cycles', () => {
    // A -> B -> C; remove B (detaches A -> B, retains B -> C); link C -> A; re-add B -> valid B -> C -> A
    const g0 = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [dataEdge('eAB', 'A', 'B'), dataEdge('eBC', 'B', 'C')],
      }),
    );
    const g1 = unwrap(removeNode(g0, n('B'))).graph;
    const g2 = unwrap(linkEdge(g1, dataEdge('eCA', 'C', 'A')));
    const g3 = unwrap(addNode(g2, n('B')));
    expect(unwrap(topologicalSort(g3))).toEqual([n('B'), n('C'), n('A')]);

    // Closing A -> B must now be rejected
    const close = linkEdge(g3, dataEdge('eAB2', 'A', 'B'));
    expect(close.ok).toBe(false);
    if (!close.ok) expect(close.error.code).toBe('CYCLE_DETECTED');

    // Reference-only reactivation cycle A <-> B is allowed
    const refSnap = unwrap(
      createGraph({
        nodes: [n('A')],
        edges: [refEdge('rAB', 'A', 'B'), refEdge('rBA', 'B', 'A')],
      }),
    );
    const refReactivated = unwrap(addNode(refSnap, n('B')));
    expect(validateGraph(refReactivated).isValidForExecution).toBe(true);
    expect(validateGraph(refReactivated).isStructurallyClean).toBe(true);
  });
});

describe('hardening: dependency readiness semantics', () => {
  it('accepts a reference-only cycle graph via createGraph as valid and executable', () => {
    const graph = unwrap(
      createGraph({
        nodes: [n('A'), n('B'), n('C')],
        edges: [
          refEdge('r1', 'A', 'B'),
          refEdge('r2', 'B', 'C'),
          refEdge('r3', 'C', 'A'),
        ],
      }),
    );

    expect(findDataCycle(graph)).toBeNull();
    expect(validateGraph(graph)).toEqual({
      isValidForExecution: true,
      isStructurallyClean: true,
      cyclePath: null,
      missingParents: [],
      missingChildren: [],
      orphanedEdges: [],
      brokenReferences: [],
      blockedNodeIds: [],
    });
    expect(unwrap(topologicalSort(graph))).toEqual([n('A'), n('B'), n('C')]);
    expect(unwrap(getUpstreamExecutionOrder(graph, n('C')))).toEqual([n('C')]);
    expect(unwrap(getDownstreamAffected(graph, n('A')))).toEqual({
      sourceNodeId: n('A'),
      directNodeIds: [],
      affectedNodeIds: [],
    });
  });

  it('blocks data descendants of a missing parent while leaving reference-only neighbors and missing-reference targets unblocked', () => {
    // MissingParent --data--> B --data--> C
    // B --ref--> RefNeighbor (reference from blocked node does NOT block RefNeighbor)
    // MissingRefSource --ref--> RefTarget (missing reference source does NOT block RefTarget)
    const graph = unwrap(
      createGraph({
        nodes: [n('B'), n('C'), n('RefNeighbor'), n('RefTarget')],
        edges: [
          dataEdge('d1', 'MissingParent', 'B'),
          dataEdge('d2', 'B', 'C'),
          refEdge('r1', 'B', 'RefNeighbor'),
          refEdge('r2', 'MissingRefSource', 'RefTarget'),
        ],
      }),
    );

    expect(getBlockedNodes(graph)).toEqual([n('B'), n('C')]);
    expect(getUpstreamExecutionOrder(graph, n('B')).ok).toBe(false);
    expect(getUpstreamExecutionOrder(graph, n('C')).ok).toBe(false);
    expect(unwrap(getUpstreamExecutionOrder(graph, n('RefNeighbor')))).toEqual([n('RefNeighbor')]);
    expect(unwrap(getUpstreamExecutionOrder(graph, n('RefTarget')))).toEqual([n('RefTarget')]);
    expect(validateGraph(graph).isValidForExecution).toBe(false);
  });

  it('keeps existing parent chains valid and runnable when a downstream child is missing', () => {
    // Root -> A -> MissingChild
    const graph = unwrap(
      createGraph({
        nodes: [n('Root'), n('A')],
        edges: [
          dataEdge('e1', 'Root', 'A'),
          dataEdge('e2', 'A', 'MissingChild'),
        ],
      }),
    );

    const report = validateGraph(graph);
    expect(report.isValidForExecution).toBe(true);
    expect(report.isStructurallyClean).toBe(false);
    expect(report.missingParents).toEqual([]);
    expect(report.blockedNodeIds).toEqual([]);
    expect(report.missingChildren).toEqual([
      { edgeId: e('e2'), sourceId: n('A'), missingChildId: n('MissingChild') },
    ]);

    expect(unwrap(getUpstreamExecutionOrder(graph, n('Root')))).toEqual([n('Root')]);
    expect(unwrap(getUpstreamExecutionOrder(graph, n('A')))).toEqual([n('Root'), n('A')]);
    expect(unwrap(getDownstreamAffected(graph, n('Root')))).toEqual({
      sourceNodeId: n('Root'),
      directNodeIds: [n('A')],
      affectedNodeIds: [n('A')],
    });
    expect(unwrap(getDownstreamAffected(graph, n('A')))).toEqual({
      sourceNodeId: n('A'),
      directNodeIds: [],
      affectedNodeIds: [],
    });
  });
});
