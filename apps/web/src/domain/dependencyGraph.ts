/**
 * Pure, deterministic dependency graph engine for the Mathematical Research Notebook.
 *
 * Domain invariants aligned with PRD (§§6–8: GR-01..GR-08, MD-03), TRD (§§4–5),
 * AFD (§§3, 8–9), DBD (§6), and BSD (§§1, 4–5, 7):
 * - Directed `'data'` edges express execution/data dependencies (`source -> target`)
 *   and MUST remain acyclic on the live node set.
 * - Conceptual `'reference'` edges may be bidirectional or cyclic and NEVER
 *   participate in cycle rejection, topological ordering, missing-parent execution
 *   blocking, or downstream stale invalidation.
 * - Deleting a parent node preserves all downstream child nodes and retains their
 *   incoming `'data'` edges as missing-parent diagnostics (no cascade delete and no
 *   automatic parent reassignment).
 * - Deleting a child node preserves upstream parent nodes unchanged and explicitly
 *   detaches obsolete incoming `'data'` edges targeting the deleted child.
 * - All operations are pure and immutable: invalid operations return a structured
 *   error and never mutate the original graph state.
 * - No automatic execution, no runtime/UI/storage coupling, and no invented
 *   persistent schema.
 */

declare const NODE_ID_BRAND: unique symbol;
declare const EDGE_ID_BRAND: unique symbol;

/** Branded identity for a notebook cell/node in the dependency graph. */
export type NodeId = string & { readonly [NODE_ID_BRAND]: 'NodeId' };

/** Branded identity for a graph edge. */
export type EdgeId = string & { readonly [EDGE_ID_BRAND]: 'EdgeId' };

/**
 * Semantic edge classification.
 * - `'data'`: directed data/execution dependency (`source` feeds `target`); must be acyclic.
 * - `'reference'`: conceptual research link; may be bidirectional and non-executing.
 */
export type EdgeKind = 'data' | 'reference';

/** Immutable edge record connecting `source` -> `target`. */
export interface GraphEdge {
  readonly id: EdgeId;
  readonly kind: EdgeKind;
  readonly source: NodeId;
  readonly target: NodeId;
}

/**
 * Runtime-immutable in-memory dependency graph state.
 *
 * `nodes` and `edges` are closure-backed, `Object.freeze()`d `ReadonlySet` and
 * `ReadonlyMap` facades (not raw `Set`/`Map` instances, whose internal slots cannot
 * be frozen by `Object.freeze()`), and every stored `GraphEdge` is frozen. External
 * callers cannot mutate graph state at compile time or runtime.
 *
 * Invariant for graphs created/updated through this module's constructors and
 * operations:
 * - Every `NodeId` in `nodes` and every `EdgeId`/endpoint in `edges` is a valid
 *   non-empty trimmed identifier.
 * - Every edge in `edges` has a unique `EdgeId` and a unique `(kind, source, target)`
 *   triple, with `source !== target`.
 * - The live data subgraph `(nodes, { e in edges | e.kind === 'data' && e.source in nodes && e.target in nodes })`
 *   is a directed acyclic graph (DAG).
 */
export interface DependencyGraph {
  readonly nodes: ReadonlySet<NodeId>;
  readonly edges: ReadonlyMap<EdgeId, GraphEdge>;
}

/** Diagnostic for a live child node whose required `'data'` parent is missing. */
export interface MissingParentDiagnostic {
  readonly edgeId: EdgeId;
  readonly childId: NodeId;
  readonly missingParentId: NodeId;
}

/** Diagnostic for a `'data'` edge whose upstream parent is live but whose target child is missing. */
export interface MissingChildDiagnostic {
  readonly edgeId: EdgeId;
  readonly sourceId: NodeId;
  readonly missingChildId: NodeId;
}

/** Diagnostic for an edge (of either kind) where neither endpoint exists in `nodes`. */
export interface OrphanedEdgeDiagnostic {
  readonly edgeId: EdgeId;
  readonly kind: EdgeKind;
  readonly missingSourceId: NodeId;
  readonly missingTargetId: NodeId;
}

/** Diagnostic for a `'reference'` edge pointing from or to a missing node (non-blocking). */
export interface BrokenReferenceDiagnostic {
  readonly edgeId: EdgeId;
  readonly sourceId: NodeId;
  readonly targetId: NodeId;
  readonly missingEndpoint: 'source' | 'target' | 'both';
}

/** Structured, discriminated error values returned by fallible graph operations. */
export type GraphError =
  | {
      readonly code: 'INVALID_IDENTIFIER';
      readonly field: 'nodeId' | 'edgeId' | 'source' | 'target';
      readonly value: unknown;
      readonly message: string;
    }
  | {
      readonly code: 'INVALID_EDGE_KIND';
      readonly value: unknown;
      readonly message: string;
    }
  | {
      readonly code: 'DUPLICATE_NODE_ID';
      readonly nodeId: NodeId;
      readonly message: string;
    }
  | {
      readonly code: 'NODE_NOT_FOUND';
      readonly nodeId: NodeId;
      readonly message: string;
    }
  | {
      readonly code: 'DUPLICATE_EDGE_ID';
      readonly edgeId: EdgeId;
      readonly message: string;
    }
  | {
      readonly code: 'DUPLICATE_EDGE';
      readonly kind: EdgeKind;
      readonly source: NodeId;
      readonly target: NodeId;
      readonly existingEdgeId: EdgeId;
      readonly message: string;
    }
  | {
      readonly code: 'EDGE_NOT_FOUND';
      readonly edgeId: EdgeId;
      readonly message: string;
    }
  | {
      readonly code: 'MISSING_SOURCE_NODE';
      readonly edgeId: EdgeId;
      readonly source: NodeId;
      readonly message: string;
    }
  | {
      readonly code: 'MISSING_TARGET_NODE';
      readonly edgeId: EdgeId;
      readonly target: NodeId;
      readonly message: string;
    }
  | {
      readonly code: 'SELF_DEPENDENCY';
      readonly edgeId: EdgeId;
      readonly nodeId: NodeId;
      readonly cyclePath: readonly [NodeId, NodeId];
      readonly message: string;
    }
  | {
      readonly code: 'SELF_REFERENCE';
      readonly edgeId: EdgeId;
      readonly nodeId: NodeId;
      readonly message: string;
    }
  | {
      readonly code: 'CYCLE_DETECTED';
      readonly cyclePath: readonly NodeId[];
      readonly candidateEdgeId?: EdgeId;
      readonly message: string;
    }
  | {
      readonly code: 'MISSING_REQUIRED_PARENTS';
      readonly targetNodeId: NodeId;
      readonly missingParents: readonly MissingParentDiagnostic[];
      readonly message: string;
    };

/** Discriminated result wrapper returned by all fallible graph operations. */
export type GraphResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: GraphError };

/** Input accepted by `createGraph`. */
export interface CreateGraphInput {
  readonly nodes: Iterable<NodeId>;
  readonly edges?: Iterable<GraphEdge>;
}

/** Explicit structural delta returned by `removeNode`. */
export interface RemoveNodeResult {
  readonly graph: DependencyGraph;
  readonly removedNodeId: NodeId;
  /** Live child nodes that depended on `removedNodeId` via `'data'` edges (preserved, never deleted). */
  readonly affectedChildren: readonly NodeId[];
  /** `'data'` edges (`removedNodeId -> child`) retained to surface missing required parent diagnostics. */
  readonly retainedMissingParentEdgeIds: readonly EdgeId[];
  /** `'reference'` edges (`source -> removedNodeId`) retained to indicate missing reference targets. */
  readonly retainedBrokenReferenceEdgeIds: readonly EdgeId[];
  /** Edges explicitly detached during removal (incoming `'data'` edges to `removedNodeId`, outgoing `'reference'` edges from `removedNodeId`, and double-dangling edges). */
  readonly removedEdgeIds: readonly EdgeId[];
}

/** Explicit result returned by `unlinkEdge`. */
export interface UnlinkEdgeResult {
  readonly graph: DependencyGraph;
  readonly removedEdge: GraphEdge;
}

/** Downstream stale-invalidation set computed by `getDownstreamAffected`. */
export interface DownstreamInvalidation {
  readonly sourceNodeId: NodeId;
  /** Immediate live `'data'` children of `sourceNodeId`, sorted by UTF-16 code-unit order. */
  readonly directNodeIds: readonly NodeId[];
  /** All strict live `'data'` descendants of `sourceNodeId` in deterministic topological order. */
  readonly affectedNodeIds: readonly NodeId[];
}

/** Full structural and execution-readiness validation report produced by `validateGraph`. */
export interface GraphValidationReport {
  /** True iff the live `'data'` subgraph is acyclic and no live node has a missing required parent. */
  readonly isValidForExecution: boolean;
  /** True iff no cycles, missing parents, missing children, orphaned edges, or broken references exist. */
  readonly isStructurallyClean: boolean;
  /** Deterministic elementary cycle witness `[v0, ..., v0]` if a live `'data'` cycle exists; otherwise `null`. */
  readonly cyclePath: readonly NodeId[] | null;
  /** `'data'` edges with missing source and live target, sorted by `(childId, missingParentId, edgeId)`. */
  readonly missingParents: readonly MissingParentDiagnostic[];
  /** `'data'` edges with live source and missing target, sorted by `(sourceId, missingChildId, edgeId)`. */
  readonly missingChildren: readonly MissingChildDiagnostic[];
  /** Edges of either kind where both source and target are absent from `nodes`, sorted by `edgeId`. */
  readonly orphanedEdges: readonly OrphanedEdgeDiagnostic[];
  /** `'reference'` edges with at least one absent endpoint (non-blocking), sorted by `edgeId`. */
  readonly brokenReferences: readonly BrokenReferenceDiagnostic[];
  /** Live nodes directly or transitively dependent on a missing required parent, sorted lexicographically. */
  readonly blockedNodeIds: readonly NodeId[];
}

// ---------------------------------------------------------------------------
// Internal deterministic primitives
// ---------------------------------------------------------------------------

/**
 * Locale-independent UTF-16 code-unit comparator.
 * Used everywhere for deterministic ordering across platforms and locales.
 */
function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function ok<T>(value: T): GraphResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function err<T>(error: GraphError): GraphResult<T> {
  return Object.freeze({ ok: false as const, error: Object.freeze(error) });
}

function freezeEdge(edge: GraphEdge): GraphEdge {
  return Object.freeze({
    id: edge.id,
    kind: edge.kind,
    source: edge.source,
    target: edge.target,
  });
}

/**
 * Wraps an iterable in a closure-backed, frozen `ReadonlySet` facade.
 *
 * `Object.freeze(new Set())` does NOT prevent `.add()` / `.delete()` / `.clear()`
 * in JavaScript because `Set` stores elements in internal slots. Hiding the backing
 * `Set` in closure scope and freezing the read-only facade guarantees runtime
 * immutability (including against `Set.prototype.add.call(...)` and `forEach`
 * receiver inspection).
 */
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

/**
 * Wraps key/value entries in a closure-backed, frozen `ReadonlyMap` facade.
 *
 * Prevents runtime mutation via `.set()` / `.delete()` / `.clear()`,
 * `Map.prototype.set.call(...)`, or `forEach` receiver inspection.
 */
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

function freezeGraph(
  nodes: Iterable<NodeId>,
  edges: Iterable<readonly [EdgeId, GraphEdge]>,
): DependencyGraph {
  const frozenEntries: Array<readonly [EdgeId, GraphEdge]> = [];
  for (const [edgeId, edge] of edges) {
    frozenEntries.push([edgeId, Object.isFrozen(edge) ? edge : freezeEdge(edge)]);
  }
  return Object.freeze({
    nodes: createReadonlySet(nodes),
    edges: createReadonlyMap(frozenEntries),
  });
}

function semanticEdgeKey(kind: EdgeKind, source: NodeId, target: NodeId): string {
  return `${kind}\u0000${source}\u0000${target}`;
}

function isEdgeKind(value: unknown): value is EdgeKind {
  return value === 'data' || value === 'reference';
}

/**
 * Binary min-heap ordered by `compareIds`.
 * Supports O(log n) `push` and `pop` for deterministic lexicographically smallest
 * Kahn topological sorting without external dependencies.
 */
class MinIdHeap<T extends string> {
  private readonly items: T[] = [];

  get size(): number {
    return this.items.length;
  }

  push(value: T): void {
    this.items.push(value);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (compareIds(this.items[idx], this.items[parent]) >= 0) break;
      const tmp = this.items[parent];
      this.items[parent] = this.items[idx];
      this.items[idx] = tmp;
      idx = parent;
    }
  }

  pop(): T | undefined {
    const last = this.items.pop();
    if (last === undefined) return undefined;
    if (this.items.length === 0) return last;

    const top = this.items[0];
    this.items[0] = last;
    let idx = 0;
    const len = this.items.length;

    while (true) {
      const left = (idx << 1) + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && compareIds(this.items[left], this.items[smallest]) < 0) {
        smallest = left;
      }
      if (right < len && compareIds(this.items[right], this.items[smallest]) < 0) {
        smallest = right;
      }
      if (smallest === idx) break;
      const tmp = this.items[idx];
      this.items[idx] = this.items[smallest];
      this.items[smallest] = tmp;
      idx = smallest;
    }

    return top;
  }
}

interface LiveDataAdjacency {
  readonly sortedNodes: readonly NodeId[];
  readonly outgoing: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly incoming: ReadonlyMap<NodeId, readonly NodeId[]>;
}

/**
 * Builds deterministic sorted outgoing and incoming adjacency lists for the
 * induced live `'data'` subgraph restricted to `subset`.
 *
 * Duplicate parallel edges (if present in an unvalidated external object) are
 * deduplicated so in-degree and adjacency counts remain consistent.
 */
function buildLiveDataAdjacency(
  graph: DependencyGraph,
  subset: ReadonlySet<NodeId> = graph.nodes,
): LiveDataAdjacency {
  const sortedNodes = [...subset].filter((id) => graph.nodes.has(id)).sort(compareIds);
  const included = new Set<NodeId>(sortedNodes);
  const outSets = new Map<NodeId, Set<NodeId>>();
  const inSets = new Map<NodeId, Set<NodeId>>();

  for (const id of sortedNodes) {
    outSets.set(id, new Set<NodeId>());
    inSets.set(id, new Set<NodeId>());
  }

  for (const edge of graph.edges.values()) {
    if (edge.kind !== 'data') continue;
    if (!included.has(edge.source) || !included.has(edge.target)) continue;
    outSets.get(edge.source)?.add(edge.target);
    inSets.get(edge.target)?.add(edge.source);
  }

  const outgoing = new Map<NodeId, readonly NodeId[]>();
  const incoming = new Map<NodeId, readonly NodeId[]>();
  for (const id of sortedNodes) {
    outgoing.set(id, [...(outSets.get(id) ?? [])].sort(compareIds));
    incoming.set(id, [...(inSets.get(id) ?? [])].sort(compareIds));
  }

  return { sortedNodes, outgoing, incoming };
}

/**
 * Iterative 3-color DFS (White=0, Gray=1, Black=2) for deterministic elementary
 * cycle detection over a pre-sorted adjacency representation.
 *
 * Complexity: O(|V| + |E|) time and O(|V|) auxiliary space (given sorted lists).
 */
function findCycleInAdjacency(adj: LiveDataAdjacency): readonly NodeId[] | null {
  const state = new Map<NodeId, 0 | 1 | 2>();
  const pathIndex = new Map<NodeId, number>();

  for (const start of adj.sortedNodes) {
    if ((state.get(start) ?? 0) !== 0) continue;

    const stack: Array<{ node: NodeId; nextIdx: number }> = [{ node: start, nextIdx: 0 }];
    const activePath: NodeId[] = [start];
    state.set(start, 1);
    pathIndex.set(start, 0);

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const neighbors = adj.outgoing.get(frame.node) ?? [];

      if (frame.nextIdx < neighbors.length) {
        const neighbor = neighbors[frame.nextIdx];
        frame.nextIdx += 1;
        const neighborState = state.get(neighbor) ?? 0;

        if (neighborState === 1) {
          const cycleStart = pathIndex.get(neighbor);
          if (cycleStart !== undefined) {
            return Object.freeze([...activePath.slice(cycleStart), neighbor]);
          }
        } else if (neighborState === 0) {
          state.set(neighbor, 1);
          pathIndex.set(neighbor, activePath.length);
          activePath.push(neighbor);
          stack.push({ node: neighbor, nextIdx: 0 });
        }
      } else {
        stack.pop();
        activePath.pop();
        pathIndex.delete(frame.node);
        state.set(frame.node, 2);
      }
    }
  }

  return null;
}

/**
 * Kahn's algorithm with a binary min-heap keyed by `compareIds`.
 * Produces the unique lexicographically smallest topological ordering of `adj`,
 * or returns `CYCLE_DETECTED` with a deterministic cycle witness if cyclic.
 *
 * Complexity: O(|V| log |V| + |E|) time and O(|V| + |E|) space (given `adj`).
 */
function topologicalSortAdjacency(adj: LiveDataAdjacency): GraphResult<readonly NodeId[]> {
  const inDegree = new Map<NodeId, number>();
  const ready = new MinIdHeap<NodeId>();

  for (const id of adj.sortedNodes) {
    const deg = adj.incoming.get(id)?.length ?? 0;
    inDegree.set(id, deg);
    if (deg === 0) {
      ready.push(id);
    }
  }

  const ordered: NodeId[] = [];
  while (ready.size > 0) {
    const current = ready.pop();
    if (current === undefined) break;
    ordered.push(current);

    for (const neighbor of adj.outgoing.get(current) ?? []) {
      const nextDeg = (inDegree.get(neighbor) ?? 0) - 1;
      inDegree.set(neighbor, nextDeg);
      if (nextDeg === 0) {
        ready.push(neighbor);
      }
    }
  }

  if (ordered.length !== adj.sortedNodes.length) {
    const cyclePath = findCycleInAdjacency(adj) ?? Object.freeze([]);
    return err({
      code: 'CYCLE_DETECTED',
      cyclePath,
      message: `Data dependency graph contains a cycle: ${cyclePath.join(' -> ')}.`,
    });
  }

  return ok(Object.freeze(ordered));
}

function validateEdgeStructure(edge: GraphEdge): GraphError | null {
  if (!isValidIdentifier(edge.id)) {
    return {
      code: 'INVALID_IDENTIFIER',
      field: 'edgeId',
      value: edge.id,
      message: 'Edge ID must be a non-empty trimmed string.',
    };
  }
  if (!isEdgeKind(edge.kind)) {
    return {
      code: 'INVALID_EDGE_KIND',
      value: edge.kind,
      message: "Edge kind must be 'data' or 'reference'.",
    };
  }
  if (!isValidIdentifier(edge.source)) {
    return {
      code: 'INVALID_IDENTIFIER',
      field: 'source',
      value: edge.source,
      message: 'Source node ID must be a non-empty trimmed string.',
    };
  }
  if (!isValidIdentifier(edge.target)) {
    return {
      code: 'INVALID_IDENTIFIER',
      field: 'target',
      value: edge.target,
      message: 'Target node ID must be a non-empty trimmed string.',
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public API — Typed Identities
// ---------------------------------------------------------------------------

/**
 * Checks whether an unknown value is a valid non-empty, trimmed string identifier.
 *
 * - Input/output contract: `(value: unknown) => value is string`.
 * - Correctness invariant: Returns `true` iff `typeof value === 'string'`,
 *   `value.length > 0`, and `value.trim() === value` (rejects empty strings,
 *   whitespace-only strings, and leading/trailing whitespace ambiguity).
 * - Time complexity: O(k) where k is `value.length`.
 * - Edge cases: Rejects `""`, `" "`, `" a"`, `"a "`, `null`, `undefined`, numbers.
 * - Error behavior: Never throws; returns `false` on invalid input.
 */
export function isValidIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

/**
 * Validates and brands an unknown value as a `NodeId`.
 *
 * - Input/output contract: `(value: unknown) => GraphResult<NodeId>`.
 * - Correctness invariant: Succeeds iff `isValidIdentifier(value)` holds.
 * - Time complexity: O(k) where k is string length.
 * - Edge cases: Rejects empty, whitespace-only, padded, or non-string inputs.
 * - Error behavior: Returns `{ ok: false, error: { code: 'INVALID_IDENTIFIER', field: 'nodeId', ... } }`.
 */
export function parseNodeId(value: unknown): GraphResult<NodeId> {
  if (!isValidIdentifier(value)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  return ok(value as NodeId);
}

/**
 * Validates and brands an unknown value as an `EdgeId`.
 *
 * - Input/output contract: `(value: unknown) => GraphResult<EdgeId>`.
 * - Correctness invariant: Succeeds iff `isValidIdentifier(value)` holds.
 * - Time complexity: O(k) where k is string length.
 * - Edge cases: Rejects empty, whitespace-only, padded, or non-string inputs.
 * - Error behavior: Returns `{ ok: false, error: { code: 'INVALID_IDENTIFIER', field: 'edgeId', ... } }`.
 */
export function parseEdgeId(value: unknown): GraphResult<EdgeId> {
  if (!isValidIdentifier(value)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'edgeId',
      value,
      message: 'Edge ID must be a non-empty trimmed string.',
    });
  }
  return ok(value as EdgeId);
}

// ---------------------------------------------------------------------------
// Public API — Graph Construction
// ---------------------------------------------------------------------------

/**
 * Creates an empty immutable `DependencyGraph`.
 *
 * - Input/output contract: `() => DependencyGraph` with `nodes.size === 0` and `edges.size === 0`.
 * - Correctness invariant: Trivially acyclic, structurally clean, and frozen.
 * - Time complexity: O(1) time and O(1) space.
 * - Edge cases: None.
 * - Error behavior: Infallible.
 */
export function createEmptyGraph(): DependencyGraph {
  return freezeGraph(new Set<NodeId>(), new Map<EdgeId, GraphEdge>());
}

/**
 * Constructs a validated immutable `DependencyGraph` from explicit node and edge iterables.
 *
 * Intended for constructing graphs from in-memory state or validating loaded/merged
 * edge collections without inventing a persistent storage format.
 *
 * - Input/output contract: `({ nodes, edges? }) => GraphResult<DependencyGraph>`.
 * - Correctness invariants:
 *   1. All node IDs and edge fields are validated.
 *   2. Node IDs, edge IDs, and semantic `(kind, source, target)` triples are unique.
 *   3. Self-edges (`source === target`) are rejected for both `'data'` and `'reference'`.
 *   4. The live `'data'` subgraph is guaranteed acyclic (verified before returning).
 *   5. Edges with missing parent or missing child endpoints are preserved (not silently
 *      dropped or rewritten) so callers can inspect and repair them via diagnostic queries.
 * - Time complexity: O((|V| + |E|) log |V|) due to deterministic cycle verification.
 * - Edge cases: Empty `nodes` and omitted/empty `edges` yield an empty graph; bidirectional
 *   `'reference'` edges (`A -> B` and `B -> A`) and coexisting `'data'` + `'reference'` edges
 *   between the same pair are accepted; missing-endpoint edges are accepted for diagnostics.
 * - Error behavior: Fails cleanly with `INVALID_IDENTIFIER`, `INVALID_EDGE_KIND`,
 *   `DUPLICATE_NODE_ID`, `DUPLICATE_EDGE_ID`, `SELF_DEPENDENCY`, `SELF_REFERENCE`,
 *   `DUPLICATE_EDGE`, or `CYCLE_DETECTED`. Does not mutate input iterables.
 */
export function createGraph(input: CreateGraphInput): GraphResult<DependencyGraph> {
  const nodes = new Set<NodeId>();
  for (const nodeId of input.nodes) {
    if (!isValidIdentifier(nodeId)) {
      return err({
        code: 'INVALID_IDENTIFIER',
        field: 'nodeId',
        value: nodeId,
        message: 'Node ID must be a non-empty trimmed string.',
      });
    }
    if (nodes.has(nodeId)) {
      return err({
        code: 'DUPLICATE_NODE_ID',
        nodeId,
        message: `Duplicate node ID '${nodeId}'.`,
      });
    }
    nodes.add(nodeId);
  }

  const edges = new Map<EdgeId, GraphEdge>();
  const semanticIndex = new Map<string, EdgeId>();

  if (input.edges !== undefined) {
    for (const rawEdge of input.edges) {
      const structuralError = validateEdgeStructure(rawEdge);
      if (structuralError !== null) {
        return err(structuralError);
      }

      if (edges.has(rawEdge.id)) {
        return err({
          code: 'DUPLICATE_EDGE_ID',
          edgeId: rawEdge.id,
          message: `Duplicate edge ID '${rawEdge.id}'.`,
        });
      }

      if (rawEdge.source === rawEdge.target) {
        if (rawEdge.kind === 'data') {
          return err({
            code: 'SELF_DEPENDENCY',
            edgeId: rawEdge.id,
            nodeId: rawEdge.source,
            cyclePath: Object.freeze([rawEdge.source, rawEdge.source] as const),
            message: `Self-dependency is not allowed on node '${rawEdge.source}'.`,
          });
        }
        return err({
          code: 'SELF_REFERENCE',
          edgeId: rawEdge.id,
          nodeId: rawEdge.source,
          message: `Self-reference is not allowed on node '${rawEdge.source}'.`,
        });
      }

      const key = semanticEdgeKey(rawEdge.kind, rawEdge.source, rawEdge.target);
      const existingEdgeId = semanticIndex.get(key);
      if (existingEdgeId !== undefined) {
        return err({
          code: 'DUPLICATE_EDGE',
          kind: rawEdge.kind,
          source: rawEdge.source,
          target: rawEdge.target,
          existingEdgeId,
          message: `Duplicate ${rawEdge.kind} edge from '${rawEdge.source}' to '${rawEdge.target}' (already defined by '${existingEdgeId}').`,
        });
      }

      semanticIndex.set(key, rawEdge.id);
      edges.set(rawEdge.id, freezeEdge(rawEdge));
    }
  }

  const candidate = freezeGraph(nodes, edges);
  const cyclePath = findDataCycle(candidate);
  if (cyclePath !== null) {
    return err({
      code: 'CYCLE_DETECTED',
      cyclePath,
      message: `Data dependency graph contains a cycle: ${cyclePath.join(' -> ')}.`,
    });
  }

  return ok(candidate);
}

// ---------------------------------------------------------------------------
// Public API — Explicit Node Operations
// ---------------------------------------------------------------------------

/**
 * Explicitly adds a node to the graph, returning a new immutable `DependencyGraph`.
 *
 * - Input/output contract: `(graph, nodeId) => GraphResult<DependencyGraph>`.
 * - Correctness invariants:
 *   1. Original `graph` is never mutated.
 *   2. If `nodeId` was previously removed and retained missing-parent edges exist
 *      originating from `nodeId`, re-adding `nodeId` restores live connectivity for
 *      those edges without automatic edge rewriting.
 *   3. Verifies that activating any pre-existing `'data'` edges incident to `nodeId`
 *      does not introduce a live data cycle (protects against externally constructed
 *      graphs with dangling bilateral edges).
 * - Time complexity: O(|V| + |E|) in the common case (no incident pre-existing `'data'`
 *   edges); O((|V| + |E|) log |V|) if incident pre-existing `'data'` edges require
 *   cycle re-verification.
 * - Edge cases: Adding a node to an empty graph; re-adding a previously deleted parent
 *   node restores its children's missing-parent links.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `DUPLICATE_NODE_ID`, or
 *   `CYCLE_DETECTED` without mutating `graph`.
 */
export function addNode(graph: DependencyGraph, nodeId: NodeId): GraphResult<DependencyGraph> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }

  if (graph.nodes.has(nodeId)) {
    return err({
      code: 'DUPLICATE_NODE_ID',
      nodeId,
      message: `Node '${nodeId}' already exists in the graph.`,
    });
  }

  const nextNodes = new Set<NodeId>(graph.nodes);
  nextNodes.add(nodeId);
  const nextEdges = new Map<EdgeId, GraphEdge>(graph.edges);
  const candidate = freezeGraph(nextNodes, nextEdges);

  // Only re-check acyclicity if pre-existing data edges both enter and leave `nodeId`.
  let hasLiveIncoming = false;
  let hasLiveOutgoing = false;
  for (const edge of nextEdges.values()) {
    if (edge.kind !== 'data') continue;
    if (edge.target === nodeId && nextNodes.has(edge.source)) {
      hasLiveIncoming = true;
    }
    if (edge.source === nodeId && nextNodes.has(edge.target)) {
      hasLiveOutgoing = true;
    }
    if (hasLiveIncoming && hasLiveOutgoing) break;
  }

  if (hasLiveIncoming && hasLiveOutgoing) {
    const cyclePath = findDataCycle(candidate);
    if (cyclePath !== null) {
      return err({
        code: 'CYCLE_DETECTED',
        cyclePath,
        message: `Adding node '${nodeId}' would activate a data dependency cycle: ${cyclePath.join(' -> ')}.`,
      });
    }
  }

  return ok(candidate);
}

/**
 * Explicitly removes a node from the graph according to project dependency rules
 * (PRD GR-04, GR-05, MD-03; TRD §5.1; AFD §9; DBD §6; BSD §5).
 *
 * - Input/output contract: `(graph, nodeId) => GraphResult<RemoveNodeResult>`.
 * - Correctness invariants:
 *   1. Original `graph` is never mutated.
 *   2. **No cascade deletion:** All other nodes—especially downstream children and
 *      upstream parents—remain in `result.graph.nodes`.
 *   3. **No automatic parent reassignment:** Grandparent-to-grandchild edges are
 *      never synthesized.
 *   4. **Missing parent preservation (GR-04):** Every `'data'` edge `(nodeId -> child)`
 *      where `child` is a surviving live node is RETAINED in `result.graph.edges`
 *      and reported in `retainedMissingParentEdgeIds` so `child` exposes a
 *      `missing_parent` diagnostic and can be inspected, restored, relinked, or
 *      explicitly unlinked.
 *   5. **Child removal preserves parents unchanged (GR-05):** Every `'data'` edge
 *      `(parent -> nodeId)` targeting the removed child is explicitly detached and
 *      reported in `removedEdgeIds`, leaving upstream `parent` unaffected and unblocked.
 *   6. **Reference edges (MD-03):** `'reference'` edges `(source -> nodeId)` from a
 *      surviving cell to the deleted node are retained and listed in
 *      `retainedBrokenReferenceEdgeIds` so missing targets can be indicated; outgoing
 *      `'reference'` edges from `nodeId` (and edges whose other endpoint was already
 *      missing) are detached and listed in `removedEdgeIds`.
 *   7. Removing a node preserves acyclicity of the live `'data'` subgraph.
 * - Time complexity: O(|V| + |E| log |E|) due to deterministic sorting of returned ID lists.
 * - Edge cases: Removing an isolated node; removing a middle node `B` in `A -> B -> C`
 *   detaches `A -> B`, retains `B -> C` for `C`, preserves both `A` and `C`, and does
 *   NOT create `A -> C`; removing a leaf child `B` in `A -> B` detaches `A -> B` and
 *   leaves `A` completely unaffected.
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `NODE_NOT_FOUND` without mutating `graph`.
 */
export function removeNode(
  graph: DependencyGraph,
  nodeId: NodeId,
): GraphResult<RemoveNodeResult> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }

  if (!graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the graph.`,
    });
  }

  const nextNodes = new Set<NodeId>(graph.nodes);
  nextNodes.delete(nodeId);

  const nextEdges = new Map<EdgeId, GraphEdge>();
  const affectedChildrenSet = new Set<NodeId>();
  const retainedMissingParentEdgeIds: EdgeId[] = [];
  const retainedBrokenReferenceEdgeIds: EdgeId[] = [];
  const removedEdgeIds: EdgeId[] = [];

  for (const [edgeId, edge] of graph.edges.entries()) {
    const touchesSource = edge.source === nodeId;
    const touchesTarget = edge.target === nodeId;

    if (!touchesSource && !touchesTarget) {
      nextEdges.set(edgeId, edge);
      continue;
    }

    if (edge.kind === 'data') {
      if (touchesSource && !touchesTarget && nextNodes.has(edge.target)) {
        // Parent deleted, child survives -> retain edge for missing-parent diagnostics.
        nextEdges.set(edgeId, edge);
        affectedChildrenSet.add(edge.target);
        retainedMissingParentEdgeIds.push(edgeId);
      } else {
        // Either deleted node was the child (target), or both endpoints are now absent.
        removedEdgeIds.push(edgeId);
      }
    } else {
      // 'reference' edge
      if (touchesTarget && !touchesSource && nextNodes.has(edge.source)) {
        // Surviving node references deleted target -> retain for broken-reference indication.
        nextEdges.set(edgeId, edge);
        retainedBrokenReferenceEdgeIds.push(edgeId);
      } else {
        // Outgoing reference from deleted node, or both endpoints absent.
        removedEdgeIds.push(edgeId);
      }
    }
  }

  const affectedChildren = Object.freeze([...affectedChildrenSet].sort(compareIds));
  retainedMissingParentEdgeIds.sort(compareIds);
  retainedBrokenReferenceEdgeIds.sort(compareIds);
  removedEdgeIds.sort(compareIds);

  return ok(
    Object.freeze({
      graph: freezeGraph(nextNodes, nextEdges),
      removedNodeId: nodeId,
      affectedChildren,
      retainedMissingParentEdgeIds: Object.freeze(retainedMissingParentEdgeIds),
      retainedBrokenReferenceEdgeIds: Object.freeze(retainedBrokenReferenceEdgeIds),
      removedEdgeIds: Object.freeze(removedEdgeIds),
    }),
  );
}

// ---------------------------------------------------------------------------
// Public API — Cycle Pre-Check & Explicit Link / Unlink Operations
// ---------------------------------------------------------------------------

/**
 * Pure pre-check determining whether adding a directed `'data'` edge `source -> target`
 * to `graph` would introduce a cycle in the live `'data'` subgraph.
 *
 * Algorithm:
 * - If `source === target`, immediately returns the self-cycle `[source, source]`.
 * - If either `source` or `target` is absent from `graph.nodes`, returns `null`.
 * - Otherwise executes deterministic Breadth-First Search (BFS) starting from `target`
 *   over live `'data'` outgoing edges (visiting neighbors in `compareIds` order).
 *   Because the existing live `'data'` subgraph is acyclic, `source -> target` closes
 *   a cycle iff `source` is reachable from `target`.
 *
 * - Input/output contract: `(graph, source, target) => readonly NodeId[] | null`.
 *   Returns a shortest deterministic cycle witness `[source, target, ..., source]`
 *   if a cycle would be formed, or `null` otherwise.
 * - Correctness invariant: Ignores `'reference'` edges completely. Guaranteed shortest
 *   elementary cycle witness among paths from `target` to `source`.
 * - Time complexity: O(|V| + |E| log |V|) worst-case (deterministic neighbor sorting + BFS);
 *   O(|V| + |E|) space.
 * - Edge cases: Self-dependency returns `[source, source]`; missing endpoint returns `null`;
 *   existing `'reference'` path from `target` to `source` returns `null`.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function wouldCreateCycle(
  graph: DependencyGraph,
  source: NodeId,
  target: NodeId,
): readonly NodeId[] | null {
  if (source === target) {
    return Object.freeze([source, source]);
  }
  if (!graph.nodes.has(source) || !graph.nodes.has(target)) {
    return null;
  }

  const adj = buildLiveDataAdjacency(graph);
  const visited = new Set<NodeId>([target]);
  const prev = new Map<NodeId, NodeId>();
  const queue: NodeId[] = [target];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;

    for (const next of adj.outgoing.get(current) ?? []) {
      if (next === source) {
        const backward: NodeId[] = [current];
        let cursor: NodeId | undefined = prev.get(current);
        while (cursor !== undefined) {
          backward.push(cursor);
          cursor = prev.get(cursor);
        }
        backward.reverse();
        return Object.freeze([source, ...backward, source]);
      }

      if (!visited.has(next)) {
        visited.add(next);
        prev.set(next, current);
        queue.push(next);
      }
    }
  }

  return null;
}

/**
 * Explicitly links two live nodes with a `'data'` dependency or a `'reference'` edge.
 *
 * Validation order (deterministic):
 * 1. Structural identifier and edge-kind validation.
 * 2. Unique `edge.id` (`DUPLICATE_EDGE_ID`).
 * 3. Live endpoint existence: `source` (`MISSING_SOURCE_NODE`), then `target` (`MISSING_TARGET_NODE`).
 * 4. Self-edge rejection (`SELF_DEPENDENCY` for `'data'`, `SELF_REFERENCE` for `'reference'`).
 * 5. Semantic duplicate rejection for identical `(kind, source, target)` (`DUPLICATE_EDGE`).
 * 6. Cycle detection before accepting `'data'` edges (`CYCLE_DETECTED` with witness path).
 *
 * - Input/output contract: `(graph, edge) => GraphResult<DependencyGraph>`.
 * - Correctness invariants:
 *   1. Original `graph` is never mutated, whether the operation succeeds or fails.
 *   2. Live `'data'` subgraph remains acyclic after every accepted `linkEdge`.
 *   3. Bidirectional `'reference'` edges (`A -> B` and `B -> A`) and coexisting `'data'`
 *      + `'reference'` edges between the same endpoints are permitted.
 *   4. No execution or hidden graph rewriting is triggered.
 * - Time complexity: O(|V| + |E|) for `'reference'` edges; O(|V| + |E| log |V|) for
 *   `'data'` edges (due to cycle pre-check).
 * - Edge cases: Rejects direct cycles (`A -> B -> A`), indirect cycles (`A -> B -> C -> A`),
 *   self-dependencies (`A -> A`), duplicate `EdgeId`, duplicate `(kind, source, target)`,
 *   and edges referencing missing nodes.
 * - Error behavior: Returns structured `GraphError` without mutating `graph`.
 */
export function linkEdge(graph: DependencyGraph, edge: GraphEdge): GraphResult<DependencyGraph> {
  const structuralError = validateEdgeStructure(edge);
  if (structuralError !== null) {
    return err(structuralError);
  }

  if (graph.edges.has(edge.id)) {
    return err({
      code: 'DUPLICATE_EDGE_ID',
      edgeId: edge.id,
      message: `Edge ID '${edge.id}' already exists in the graph.`,
    });
  }

  if (!graph.nodes.has(edge.source)) {
    return err({
      code: 'MISSING_SOURCE_NODE',
      edgeId: edge.id,
      source: edge.source,
      message: `Cannot link edge '${edge.id}': source node '${edge.source}' does not exist.`,
    });
  }

  if (!graph.nodes.has(edge.target)) {
    return err({
      code: 'MISSING_TARGET_NODE',
      edgeId: edge.id,
      target: edge.target,
      message: `Cannot link edge '${edge.id}': target node '${edge.target}' does not exist.`,
    });
  }

  if (edge.source === edge.target) {
    if (edge.kind === 'data') {
      return err({
        code: 'SELF_DEPENDENCY',
        edgeId: edge.id,
        nodeId: edge.source,
        cyclePath: Object.freeze([edge.source, edge.source] as const),
        message: `Self-dependency is not allowed on node '${edge.source}'.`,
      });
    }
    return err({
      code: 'SELF_REFERENCE',
      edgeId: edge.id,
      nodeId: edge.source,
      message: `Self-reference is not allowed on node '${edge.source}'.`,
    });
  }

  for (const existing of graph.edges.values()) {
    if (
      existing.kind === edge.kind &&
      existing.source === edge.source &&
      existing.target === edge.target
    ) {
      return err({
        code: 'DUPLICATE_EDGE',
        kind: edge.kind,
        source: edge.source,
        target: edge.target,
        existingEdgeId: existing.id,
        message: `Duplicate ${edge.kind} edge from '${edge.source}' to '${edge.target}' (already defined by '${existing.id}').`,
      });
    }
  }

  if (edge.kind === 'data') {
    const cyclePath = wouldCreateCycle(graph, edge.source, edge.target);
    if (cyclePath !== null) {
      return err({
        code: 'CYCLE_DETECTED',
        cyclePath,
        candidateEdgeId: edge.id,
        message: `Linking '${edge.source}' -> '${edge.target}' would create a data dependency cycle: ${cyclePath.join(' -> ')}.`,
      });
    }
  }

  const nextNodes = new Set<NodeId>(graph.nodes);
  const nextEdges = new Map<EdgeId, GraphEdge>(graph.edges);
  nextEdges.set(edge.id, freezeEdge(edge));

  return ok(freezeGraph(nextNodes, nextEdges));
}

/**
 * Explicitly removes an edge by its `EdgeId`.
 *
 * Works uniformly for live `'data'` edges, `'reference'` edges, retained missing-parent
 * edges (allowing explicit detach per DBD §6), missing-child edges, and orphaned edges.
 *
 * - Input/output contract: `(graph, edgeId) => GraphResult<UnlinkEdgeResult>`.
 * - Correctness invariants:
 *   1. Original `graph` is never mutated.
 *   2. Live nodes are untouched; removing an edge never deletes nodes or creates cycles.
 * - Time complexity: O(|V| + |E|) time and space (immutable copy of node set and edge map).
 * - Edge cases: Unlinking a missing-parent edge clears that missing-parent diagnostic on
 *   the child without modifying the child node.
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `EDGE_NOT_FOUND` without mutating `graph`.
 */
export function unlinkEdge(
  graph: DependencyGraph,
  edgeId: EdgeId,
): GraphResult<UnlinkEdgeResult> {
  if (!isValidIdentifier(edgeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'edgeId',
      value: edgeId,
      message: 'Edge ID must be a non-empty trimmed string.',
    });
  }

  const removedEdge = graph.edges.get(edgeId);
  if (removedEdge === undefined) {
    return err({
      code: 'EDGE_NOT_FOUND',
      edgeId,
      message: `Edge '${edgeId}' does not exist in the graph.`,
    });
  }

  const nextNodes = new Set<NodeId>(graph.nodes);
  const nextEdges = new Map<EdgeId, GraphEdge>(graph.edges);
  nextEdges.delete(edgeId);

  return ok(
    Object.freeze({
      graph: freezeGraph(nextNodes, nextEdges),
      removedEdge: Object.isFrozen(removedEdge) ? removedEdge : freezeEdge(removedEdge),
    }),
  );
}

// ---------------------------------------------------------------------------
// Public API — Cycle Detection, Topological Ordering & Downstream Invalidation
// ---------------------------------------------------------------------------

/**
 * Detects whether the live `'data'` subgraph contains any directed cycle.
 *
 * Algorithm: Iterative 3-color DFS (White/Gray/Black) over all live nodes sorted by
 * `compareIds` and sorted outgoing live `'data'` adjacency lists.
 *
 * - Input/output contract: `(graph) => readonly NodeId[] | null`.
 * - Correctness invariants:
 *   1. Returns `null` iff the live `'data'` subgraph is a DAG.
 *   2. When non-null, returns a valid elementary directed cycle `[v0, v1, ..., vk, v0]`
 *      consisting solely of live nodes and live `'data'` edges.
 *   3. Completely ignores `'reference'` edges and non-live endpoints.
 *   4. Deterministic independent of Map/Set insertion order; stack-safe for deep graphs.
 * - Time complexity: O((|V| + |E|) log |V|) time, O(|V| + |E|) space.
 * - Edge cases: Empty graph and single-node graph return `null`; graphs with bidirectional
 *   `'reference'` cycles return `null`.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function findDataCycle(graph: DependencyGraph): readonly NodeId[] | null {
  const adj = buildLiveDataAdjacency(graph);
  return findCycleInAdjacency(adj);
}

/**
 * Computes the unique deterministic lexicographically smallest topological ordering
 * of all live nodes with respect to live `'data'` edges.
 *
 * Algorithm: Kahn's algorithm backed by a binary min-heap ordered by UTF-16 code-unit
 * comparison (`compareIds`). At every step, the lexicographically smallest zero-in-degree
 * live node is emitted next.
 *
 * - Input/output contract: `(graph) => GraphResult<readonly NodeId[]>`.
 * - Correctness invariants:
 *   1. Every live node in `graph.nodes` appears in the result exactly once.
 *   2. For every live `'data'` edge `(u -> v)`, `index(u) < index(v)`.
 *   3. Among all valid topological orderings, the returned sequence is uniquely the
 *      lexicographically smallest under `compareIds`—strictly independent of node or
 *      edge insertion order.
 *   4. `'reference'` edges and non-live endpoints (missing parents or missing children)
 *      do not affect the ordering and nonexistent nodes are never emitted.
 * - Time complexity: O((|V| + |E|) log |V|) time, O(|V| + |E|) space.
 * - Edge cases: Empty graph returns `[]`; single node returns `[node]`; disconnected
 *   components interleave deterministically by `compareIds`.
 * - Error behavior: Returns `CYCLE_DETECTED` with a deterministic cycle witness if the
 *   live `'data'` subgraph contains a cycle (e.g., on an unvalidated external object).
 */
export function topologicalSort(graph: DependencyGraph): GraphResult<readonly NodeId[]> {
  const adj = buildLiveDataAdjacency(graph);
  return topologicalSortAdjacency(adj);
}

/**
 * Computes the deterministic topological ordering of the necessary upstream `'data'`
 * dependency closure for `targetNodeId` (including `targetNodeId` itself), per
 * TRD §5.1 and PRD GR-07.
 *
 * Algorithm:
 * 1. Reverse BFS from `targetNodeId` across `'data'` edges targeting discovered live
 *    ancestors, collecting both the live ancestor closure `S` and any missing required
 *    parents referenced by nodes in `S`.
 * 2. Run Kahn's algorithm on the live `'data'` subgraph induced by `S`.
 * 3. Reject if a cycle exists (`CYCLE_DETECTED`) or if any ancestor in `S` (or
 *    `targetNodeId` itself) has a missing required parent (`MISSING_REQUIRED_PARENTS`).
 *
 * - Input/output contract: `(graph, targetNodeId) => GraphResult<readonly NodeId[]>`.
 * - Correctness invariants:
 *   1. Only nodes required to compute `targetNodeId` are included (unrelated branches
 *      and `'reference'`-only neighbors are excluded).
 *   2. Missing parents on unrelated branches do NOT block `targetNodeId`.
 *   3. `targetNodeId` is always the final element of the returned ordering (since all
 *      other nodes in `S` have a directed path to `targetNodeId` in a DAG).
 *   4. Deterministic lexicographically smallest topological order of `S`.
 *   5. Never executes any node; produces a pure ordering only.
 * - Time complexity: O((|V| + |E|) log |V|) worst-case, O(|V| + |E|) space.
 * - Edge cases: Node with no dependencies returns `[targetNodeId]`; node with direct or
 *   transitive missing parent returns `MISSING_REQUIRED_PARENTS` listing all blocking
 *   missing parents sorted by `(childId, missingParentId, edgeId)`.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `NODE_NOT_FOUND`, `CYCLE_DETECTED`,
 *   or `MISSING_REQUIRED_PARENTS` without mutating `graph`.
 */
export function getUpstreamExecutionOrder(
  graph: DependencyGraph,
  targetNodeId: NodeId,
): GraphResult<readonly NodeId[]> {
  if (!isValidIdentifier(targetNodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: targetNodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }

  if (!graph.nodes.has(targetNodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId: targetNodeId,
      message: `Node '${targetNodeId}' does not exist in the graph.`,
    });
  }

  // Index all 'data' edges by target node for reverse traversal (including missing sources).
  const incomingDataEdges = new Map<NodeId, GraphEdge[]>();
  for (const edge of graph.edges.values()) {
    if (edge.kind !== 'data') continue;
    let list = incomingDataEdges.get(edge.target);
    if (list === undefined) {
      list = [];
      incomingDataEdges.set(edge.target, list);
    }
    list.push(edge);
  }

  const closure = new Set<NodeId>([targetNodeId]);
  const missingParents: MissingParentDiagnostic[] = [];
  const queue: NodeId[] = [targetNodeId];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;

    for (const edge of incomingDataEdges.get(current) ?? []) {
      if (graph.nodes.has(edge.source)) {
        if (!closure.has(edge.source)) {
          closure.add(edge.source);
          queue.push(edge.source);
        }
      } else {
        missingParents.push(
          Object.freeze({
            edgeId: edge.id,
            childId: current,
            missingParentId: edge.source,
          }),
        );
      }
    }
  }

  const adj = buildLiveDataAdjacency(graph, closure);
  const sorted = topologicalSortAdjacency(adj);
  if (!sorted.ok) {
    return sorted;
  }

  if (missingParents.length > 0) {
    missingParents.sort(compareMissingParentDiagnostics);
    return err({
      code: 'MISSING_REQUIRED_PARENTS',
      targetNodeId,
      missingParents: Object.freeze(missingParents),
      message: `Cannot order execution for '${targetNodeId}': ${missingParents.length} missing required parent(s).`,
    });
  }

  return sorted;
}

/**
 * Identifies all live downstream nodes potentially affected (stale) when `changedNodeId`
 * changes, traversing strictly along live `'data'` edges (PRD GR-03; TRD §5.1).
 *
 * Algorithm:
 * 1. Build live `'data'` adjacency lists.
 * 2. BFS forward from `changedNodeId` to discover all strict live descendants `R`.
 *    (If `changedNodeId` itself is reached via >= 1 edge, a cycle exists.)
 * 3. Topologically sort the induced live `'data'` subgraph on `R` using Kahn's algorithm
 *    with min-heap tie-breaking so affected nodes are returned in valid dependency order.
 *
 * - Input/output contract: `(graph, changedNodeId) => GraphResult<DownstreamInvalidation>`.
 * - Correctness invariants:
 *   1. `changedNodeId` is NOT included in `directNodeIds` or `affectedNodeIds` (strict
 *      descendants only).
 *   2. Every node in `affectedNodeIds` is reachable from `changedNodeId` via >= 1 live
 *      `'data'` edge, and every such node appears exactly once.
 *   3. `'reference'` edges are never traversed and never cause invalidation.
 *   4. Missing children (edges whose `target` is absent from `nodes`) are never emitted.
 *   5. `affectedNodeIds` is in deterministic lexicographically smallest topological order
 *      within the affected subgraph; `directNodeIds` is sorted by `compareIds`.
 *   6. Pure query: performs no execution and no graph mutation.
 * - Time complexity: O((|V| + |E|) log |V|) worst-case, O(|V| + |E|) space.
 * - Edge cases: Leaf node returns `{ directNodeIds: [], affectedNodeIds: [] }`; diamond
 *   dependency `A -> B -> D`, `A -> C -> D` lists `D` once after both `B` and `C`.
 * - Error behavior: Returns `INVALID_IDENTIFIER`, `NODE_NOT_FOUND`, or `CYCLE_DETECTED`
 *   without mutating `graph`.
 */
export function getDownstreamAffected(
  graph: DependencyGraph,
  changedNodeId: NodeId,
): GraphResult<DownstreamInvalidation> {
  if (!isValidIdentifier(changedNodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: changedNodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }

  if (!graph.nodes.has(changedNodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId: changedNodeId,
      message: `Node '${changedNodeId}' does not exist in the graph.`,
    });
  }

  const fullAdj = buildLiveDataAdjacency(graph);
  const directNodeIds = [...(fullAdj.outgoing.get(changedNodeId) ?? [])];
  const reachable = new Set<NodeId>();
  const queue: NodeId[] = [];
  let head = 0;

  for (const child of directNodeIds) {
    if (child === changedNodeId) {
      return err({
        code: 'CYCLE_DETECTED',
        cyclePath: Object.freeze([changedNodeId, changedNodeId]),
        message: `Data dependency graph contains a self-cycle on '${changedNodeId}'.`,
      });
    }
    if (!reachable.has(child)) {
      reachable.add(child);
      queue.push(child);
    }
  }

  let returnsToSource = false;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;

    for (const next of fullAdj.outgoing.get(current) ?? []) {
      if (next === changedNodeId) {
        returnsToSource = true;
        continue;
      }
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }

  if (returnsToSource) {
    const withSource = new Set<NodeId>(reachable);
    withSource.add(changedNodeId);
    const cyclePath =
      findCycleInAdjacency(buildLiveDataAdjacency(graph, withSource)) ?? Object.freeze([]);
    return err({
      code: 'CYCLE_DETECTED',
      cyclePath,
      message: `Data dependency graph contains a cycle: ${cyclePath.join(' -> ')}.`,
    });
  }

  if (reachable.size === 0) {
    return ok(
      Object.freeze({
        sourceNodeId: changedNodeId,
        directNodeIds: Object.freeze([]),
        affectedNodeIds: Object.freeze([]),
      }),
    );
  }

  const inducedAdj = buildLiveDataAdjacency(graph, reachable);
  const sorted = topologicalSortAdjacency(inducedAdj);
  if (!sorted.ok) {
    return sorted;
  }

  return ok(
    Object.freeze({
      sourceNodeId: changedNodeId,
      directNodeIds: Object.freeze(directNodeIds),
      affectedNodeIds: sorted.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// Public API — Missing Parents, Missing Children, Blocked Nodes & Inspection
// ---------------------------------------------------------------------------

function compareMissingParentDiagnostics(
  a: MissingParentDiagnostic,
  b: MissingParentDiagnostic,
): number {
  return (
    compareIds(a.childId, b.childId) ||
    compareIds(a.missingParentId, b.missingParentId) ||
    compareIds(a.edgeId, b.edgeId)
  );
}

function compareMissingChildDiagnostics(
  a: MissingChildDiagnostic,
  b: MissingChildDiagnostic,
): number {
  return (
    compareIds(a.sourceId, b.sourceId) ||
    compareIds(a.missingChildId, b.missingChildId) ||
    compareIds(a.edgeId, b.edgeId)
  );
}

/**
 * Returns all direct missing required `'data'` parents for a specific live node.
 *
 * - Input/output contract: `(graph, nodeId) => GraphResult<readonly MissingParentDiagnostic[]>`.
 * - Correctness invariants:
 *   1. Includes every `'data'` edge `(u -> nodeId)` with `u` absent from `graph.nodes`.
 *   2. Ignores `'reference'` edges.
 *   3. Deterministically sorted by `(missingParentId, edgeId)`.
 * - Time complexity: O(|E| + m log m) where m is the count of missing parents for `nodeId`.
 * - Edge cases: Returns `[]` when all parents exist or `nodeId` has no incoming data edges.
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `NODE_NOT_FOUND` if `nodeId` is invalid
 *   or absent from `graph.nodes`.
 */
export function getMissingParents(
  graph: DependencyGraph,
  nodeId: NodeId,
): GraphResult<readonly MissingParentDiagnostic[]> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }

  if (!graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the graph.`,
    });
  }

  const missing: MissingParentDiagnostic[] = [];
  for (const edge of graph.edges.values()) {
    if (edge.kind === 'data' && edge.target === nodeId && !graph.nodes.has(edge.source)) {
      missing.push(
        Object.freeze({
          edgeId: edge.id,
          childId: nodeId,
          missingParentId: edge.source,
        }),
      );
    }
  }

  missing.sort(compareMissingParentDiagnostics);
  return ok(Object.freeze(missing));
}

/**
 * Finds all missing required `'data'` parent diagnostics across the entire graph.
 *
 * - Input/output contract: `(graph) => readonly MissingParentDiagnostic[]`.
 * - Correctness invariants:
 *   1. Reports every `'data'` edge whose `target` is in `graph.nodes` and whose `source`
 *      is absent from `graph.nodes`.
 *   2. Excludes `'reference'` edges and double-dangling orphaned edges.
 *   3. Deterministically sorted by `(childId, missingParentId, edgeId)`.
 * - Time complexity: O(|E| + m log m) where m is the number of missing-parent edges.
 * - Edge cases: Empty graph or clean graph returns `[]`.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function findMissingParents(graph: DependencyGraph): readonly MissingParentDiagnostic[] {
  const missing: MissingParentDiagnostic[] = [];
  for (const edge of graph.edges.values()) {
    if (edge.kind === 'data' && graph.nodes.has(edge.target) && !graph.nodes.has(edge.source)) {
      missing.push(
        Object.freeze({
          edgeId: edge.id,
          childId: edge.target,
          missingParentId: edge.source,
        }),
      );
    }
  }
  missing.sort(compareMissingParentDiagnostics);
  return Object.freeze(missing);
}

/**
 * Finds all `'data'` edges whose upstream `source` is live while `target` (child) is absent.
 *
 * Per PRD GR-05 and DBD §6, removing a child via `removeNode` detaches incoming `'data'`
 * edges targeting the deleted child so healthy graphs have zero missing-child edges; this
 * query detects dangling-child edges in graphs constructed from external/imported/merged
 * snapshots without marking the upstream parent as blocked.
 *
 * - Input/output contract: `(graph) => readonly MissingChildDiagnostic[]`.
 * - Correctness invariants:
 *   1. Reports every `'data'` edge with `source in graph.nodes` and `target not in graph.nodes`.
 *   2. Excludes `'reference'` edges and double-dangling orphaned edges.
 *   3. Deterministically sorted by `(sourceId, missingChildId, edgeId)`.
 * - Time complexity: O(|E| + k log k) where k is the number of missing-child edges.
 * - Edge cases: Returns `[]` on clean graphs or after `removeNode`.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function findMissingChildren(graph: DependencyGraph): readonly MissingChildDiagnostic[] {
  const missing: MissingChildDiagnostic[] = [];
  for (const edge of graph.edges.values()) {
    if (edge.kind === 'data' && graph.nodes.has(edge.source) && !graph.nodes.has(edge.target)) {
      missing.push(
        Object.freeze({
          edgeId: edge.id,
          sourceId: edge.source,
          missingChildId: edge.target,
        }),
      );
    }
  }
  missing.sort(compareMissingChildDiagnostics);
  return Object.freeze(missing);
}

/**
 * Finds all `'reference'` edges where the source, target, or both are absent from `nodes`.
 *
 * Reference edges never block execution; this query supports navigation warnings (PRD MD-03).
 *
 * - Input/output contract: `(graph) => readonly BrokenReferenceDiagnostic[]`.
 * - Correctness invariant: Reports only `'reference'` edges with at least one missing endpoint,
 *   sorted deterministically by `edgeId`.
 * - Time complexity: O(|E| + r log r) where r is the number of broken reference edges.
 * - Edge cases: Live bidirectional references return `[]`.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function findBrokenReferenceEdges(
  graph: DependencyGraph,
): readonly BrokenReferenceDiagnostic[] {
  const broken: BrokenReferenceDiagnostic[] = [];
  for (const edge of graph.edges.values()) {
    if (edge.kind !== 'reference') continue;
    const hasSource = graph.nodes.has(edge.source);
    const hasTarget = graph.nodes.has(edge.target);
    if (hasSource && hasTarget) continue;
    const missingEndpoint: 'source' | 'target' | 'both' =
      !hasSource && !hasTarget ? 'both' : !hasSource ? 'source' : 'target';
    broken.push(
      Object.freeze({
        edgeId: edge.id,
        sourceId: edge.source,
        targetId: edge.target,
        missingEndpoint,
      }),
    );
  }
  broken.sort((a, b) => compareIds(a.edgeId, b.edgeId));
  return Object.freeze(broken);
}

/**
 * Returns all live nodes that are blocked for execution because they directly or
 * transitively depend via `'data'` edges on at least one missing required parent.
 *
 * - Input/output contract: `(graph) => readonly NodeId[]` sorted by `compareIds`.
 * - Correctness invariants:
 *   1. If `A` is missing and `A -> B -> C` via `'data'` edges, both `B` and `C` are blocked.
 *   2. Missing children and broken `'reference'` edges NEVER cause any node to be blocked.
 *   3. Terminates in finite time even if an externally forged graph contains a cycle.
 * - Time complexity: O(|V| log |V| + |E|) time, O(|V| + |E|) space.
 * - Edge cases: Returns `[]` when no live node has a missing required parent.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function getBlockedNodes(graph: DependencyGraph): readonly NodeId[] {
  const directMissing = findMissingParents(graph);
  if (directMissing.length === 0) {
    return Object.freeze([]);
  }

  const outgoing = new Map<NodeId, NodeId[]>();
  for (const edge of graph.edges.values()) {
    if (edge.kind !== 'data') continue;
    if (!graph.nodes.has(edge.source) || !graph.nodes.has(edge.target)) continue;
    let list = outgoing.get(edge.source);
    if (list === undefined) {
      list = [];
      outgoing.set(edge.source, list);
    }
    list.push(edge.target);
  }

  const blocked = new Set<NodeId>();
  const queue: NodeId[] = [];
  let head = 0;

  for (const diag of directMissing) {
    if (!blocked.has(diag.childId)) {
      blocked.add(diag.childId);
      queue.push(diag.childId);
    }
  }

  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    for (const next of outgoing.get(current) ?? []) {
      if (!blocked.has(next)) {
        blocked.add(next);
        queue.push(next);
      }
    }
  }

  return Object.freeze([...blocked].sort(compareIds));
}

/**
 * Performs a complete, deterministic validation audit of `graph`.
 *
 * - Input/output contract: `(graph) => GraphValidationReport`.
 * - Correctness invariants:
 *   1. `isValidForExecution` is `true` iff `cyclePath === null && missingParents.length === 0`.
 *      Note that missing children and broken reference edges do NOT block execution of live
 *      nodes, while `isStructurallyClean` reports whether ANY dangling/broken edge exists.
 *   2. All diagnostic arrays are deterministically sorted and frozen.
 * - Time complexity: O((|V| + |E|) log |V| + |E| log |E|) worst-case, O(|V| + |E|) space.
 * - Edge cases: Empty graph has `isValidForExecution: true` and `isStructurallyClean: true`.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function validateGraph(graph: DependencyGraph): GraphValidationReport {
  const cyclePath = findDataCycle(graph);
  const missingParents = findMissingParents(graph);
  const missingChildren = findMissingChildren(graph);
  const brokenReferences = findBrokenReferenceEdges(graph);
  const blockedNodeIds = getBlockedNodes(graph);

  const orphanedEdges: OrphanedEdgeDiagnostic[] = [];
  for (const edge of graph.edges.values()) {
    if (!graph.nodes.has(edge.source) && !graph.nodes.has(edge.target)) {
      orphanedEdges.push(
        Object.freeze({
          edgeId: edge.id,
          kind: edge.kind,
          missingSourceId: edge.source,
          missingTargetId: edge.target,
        }),
      );
    }
  }
  orphanedEdges.sort((a, b) => compareIds(a.edgeId, b.edgeId));

  const isValidForExecution = cyclePath === null && missingParents.length === 0;
  const isStructurallyClean =
    isValidForExecution &&
    missingChildren.length === 0 &&
    orphanedEdges.length === 0 &&
    brokenReferences.length === 0;

  return Object.freeze({
    isValidForExecution,
    isStructurallyClean,
    cyclePath,
    missingParents,
    missingChildren,
    orphanedEdges: Object.freeze(orphanedEdges),
    brokenReferences,
    blockedNodeIds,
  });
}

/**
 * Returns direct live `'data'` parent IDs of `nodeId`, sorted by `compareIds`.
 *
 * - Input/output contract: `(graph, nodeId) => GraphResult<readonly NodeId[]>`.
 * - Correctness invariant: Only live `'data'` sources are returned (missing parents
 *   and `'reference'` edges are excluded).
 * - Time complexity: O(|E| + p log p) where p is the number of live parents.
 * - Edge cases: Root node returns `[]`.
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `NODE_NOT_FOUND` on invalid/missing `nodeId`.
 */
export function getDataParents(
  graph: DependencyGraph,
  nodeId: NodeId,
): GraphResult<readonly NodeId[]> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  if (!graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the graph.`,
    });
  }

  const parents = new Set<NodeId>();
  for (const edge of graph.edges.values()) {
    if (edge.kind === 'data' && edge.target === nodeId && graph.nodes.has(edge.source)) {
      parents.add(edge.source);
    }
  }
  return ok(Object.freeze([...parents].sort(compareIds)));
}

/**
 * Returns direct live `'data'` child IDs of `nodeId`, sorted by `compareIds`.
 *
 * - Input/output contract: `(graph, nodeId) => GraphResult<readonly NodeId[]>`.
 * - Correctness invariant: Only live `'data'` targets are returned (missing children
 *   and `'reference'` edges are excluded).
 * - Time complexity: O(|E| + c log c) where c is the number of live children.
 * - Edge cases: Leaf node returns `[]`.
 * - Error behavior: Returns `INVALID_IDENTIFIER` or `NODE_NOT_FOUND` on invalid/missing `nodeId`.
 */
export function getDataChildren(
  graph: DependencyGraph,
  nodeId: NodeId,
): GraphResult<readonly NodeId[]> {
  if (!isValidIdentifier(nodeId)) {
    return err({
      code: 'INVALID_IDENTIFIER',
      field: 'nodeId',
      value: nodeId,
      message: 'Node ID must be a non-empty trimmed string.',
    });
  }
  if (!graph.nodes.has(nodeId)) {
    return err({
      code: 'NODE_NOT_FOUND',
      nodeId,
      message: `Node '${nodeId}' does not exist in the graph.`,
    });
  }

  const children = new Set<NodeId>();
  for (const edge of graph.edges.values()) {
    if (edge.kind === 'data' && edge.source === nodeId && graph.nodes.has(edge.target)) {
      children.add(edge.target);
    }
  }
  return ok(Object.freeze([...children].sort(compareIds)));
}

/**
 * Returns all `'reference'` edges in `graph` (optionally filtered to those incident to `nodeId`),
 * sorted deterministically by `edgeId`.
 *
 * - Input/output contract: `(graph, nodeId?) => readonly GraphEdge[]`.
 * - Correctness invariant: Never returns `'data'` edges; preserves distinction between
 *   conceptual references and execution dependencies.
 * - Time complexity: O(|E| log |E|).
 * - Edge cases: Returns `[]` if no reference edges match.
 * - Error behavior: Never throws and never mutates `graph`.
 */
export function getReferenceEdges(
  graph: DependencyGraph,
  nodeId?: NodeId,
): readonly GraphEdge[] {
  const refs: GraphEdge[] = [];
  for (const edge of graph.edges.values()) {
    if (edge.kind !== 'reference') continue;
    if (nodeId !== undefined && edge.source !== nodeId && edge.target !== nodeId) continue;
    refs.push(Object.isFrozen(edge) ? edge : freezeEdge(edge));
  }
  refs.sort((a, b) => compareIds(a.id, b.id));
  return Object.freeze(refs);
}
