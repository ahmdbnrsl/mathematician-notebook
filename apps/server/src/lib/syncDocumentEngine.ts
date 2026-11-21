/**
 * CLOUD-01-PRECORE — Pure, Deterministic Synchronization Document Engine.
 *
 * Strictly pure TypeScript module with ZERO database, HTTP, React, or native
 * execution dependencies. Serves as the authoritative validation, deterministic
 * operation replay, and canonical snapshot integrity engine for future CLOUD-01A
 * server synchronization and client-side replay parity.
 *
 * Domain invariants:
 * - Compatible with local `NotebookV2` identifiers (`^[A-Za-z0-9_-]{1,128}$`)
 *   without forcing UUID rewrites of historical local cells or edges.
 * - Currently permits ONLY `type: 'markdown'` cells (Plot/Python/Lean schemas
 *   are rejected explicitly until separately specified and approved).
 * - Mirrors CORE-01 `dependencyGraph.ts` rules: directed `'data'` edges must
 *   remain acyclic on live cells; `'reference'` edges may be cyclic; deleting a
 *   parent cell preserves downstream cells and retains missing-parent `'data'`
 *   edges (DEC-005); deleting a referenced target retains broken `'reference'`
 *   edges from surviving cells.
 * - Strictly excludes credentials, cookies, Rust runtime state, execution
 *   outputs, local readiness caches, and account linkage metadata.
 * - `notebook.meta_update` is intentionally omitted until its interaction with
 *   `cloud_notebooks.metadata_revision` is conclusively finalized.
 */

import crypto from 'node:crypto';

export const SYNC_PROTOCOL_VERSION = 1 as const;
export const SYNC_DOCUMENT_SCHEMA_VERSION = 2 as const;

/** PostgreSQL `INTEGER` maximum (`2^31 - 1`), ratified via OQ-SYNC-03 (2026-11-21). */
export const MAX_POSTGRES_INTEGER_REVISION = 2_147_483_647 as const;

/**
 * Owner-approved synchronization payload & batch limits (`OQ-SYNC-02`, ratified 2026-11-21),
 * measured strictly in UTF-8 encoded bytes (never JS UTF-16 string `.length`), alongside
 * inherited local `STORAGE_LIMITS` / `BACKUP_LIMITS` structural bounds.
 */
export const SYNC_ENGINE_LIMITS = Object.freeze({
  // Owner-approved via OQ-SYNC-02 (2026-11-21):
  maxSnapshotBytes: 4 * 1024 * 1024, // 4 MiB = 4,194,304 UTF-8 bytes
  maxOperationBatchBytes: 256 * 1024, // 256 KiB = 262,144 UTF-8 bytes
  maxOperationsPerBatch: 100,
  // Inherited existing STORAGE_LIMITS / BACKUP_LIMITS baseline bounds:
  maxCellsPerNotebook: 1_000,
  maxEdgesPerNotebook: 5_000,
  maxCellSourceLength: 100_000,
  maxPayloadDepth: 6,
});

const LOCAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CLIENT_OP_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  // Notebook metadata / revision fields kept strictly on PATCH /api/v1/notebooks/:id (OQ-SYNC-04)
  'metadataRevision',
  'metadata_revision',
  // Privilege / account / session fields forbidden inside shared source documents or ops
  'owner',
  'ownerId',
  'ownerUserId',
  'owner_user_id',
  'actorId',
  'actorUserId',
  'actor_user_id',
  'userId',
  'user_id',
  'role',
  'accessRole',
  'permissions',
  'memberships',
  'session',
  'cookie',
  'token',
  'accessToken',
  'cloudLink',
  'linkedAccountUserId',
  // Execution output / local runtime fields strictly excluded from shared source
  'outputs',
  'executionResult',
  'executionStatus',
  'lastOutcome',
  'lastSuccessfulOutcome',
  'activeRun',
  'stdout',
  'stderr',
  'proofStatus',
  'readiness',
  'freshness',
]);

export type SharedCellType = 'markdown';
export type SharedEdgeKind = 'data' | 'reference';

export interface SharedDocumentCell {
  readonly id: string;
  readonly type: SharedCellType;
  readonly source: string;
  readonly order: number;
}

export interface SharedDocumentEdge {
  readonly id: string;
  readonly kind: SharedEdgeKind;
  readonly source: string;
  readonly target: string;
}

/**
 * Pure shared source document representation.
 * Deliberately omits local IndexedDB revisions, timestamps, account linkage,
 * cloud ownership metadata, and device-local execution state.
 */
export interface SharedNotebookDocument {
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly cells: readonly SharedDocumentCell[];
  readonly edges: readonly SharedDocumentEdge[];
}

export type DocumentOperationType =
  | 'cell.upsert'
  | 'cell.delete'
  | 'cell.reorder'
  | 'edge.upsert'
  | 'edge.delete';

export interface CellUpsertPayload {
  readonly cellId: string;
  readonly cellType: SharedCellType;
  readonly source: string;
  /** Optional anchor when inserting a new cell; `null` inserts at index 0; omitted appends at end. */
  readonly insertAfterCellId?: string | null;
}

export interface CellDeletePayload {
  readonly cellId: string;
}

export interface CellReorderPayload {
  readonly orderedCellIds: readonly string[];
}

export interface EdgeUpsertPayload {
  readonly edgeId: string;
  readonly kind: SharedEdgeKind;
  readonly sourceCellId: string;
  readonly targetCellId: string;
}

export interface EdgeDeletePayload {
  readonly edgeId: string;
}

export type DocumentOperation =
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'cell.upsert';
      payload: CellUpsertPayload;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'cell.delete';
      payload: CellDeletePayload;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'cell.reorder';
      payload: CellReorderPayload;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'edge.upsert';
      payload: EdgeUpsertPayload;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'edge.delete';
      payload: EdgeDeletePayload;
    }>;

export interface BootstrapSnapshotEnvelope {
  readonly protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly clientOpId: string;
  readonly opType: 'document.bootstrap';
  readonly document: SharedNotebookDocument;
  readonly contentSha256: string;
}

export interface OperationBatchEnvelope {
  readonly protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly baseRevision: number;
  readonly operations: readonly DocumentOperation[];
  readonly encodedByteLength: number;
}

export interface RevisionAllocationResult {
  readonly previousRevision: number;
  readonly nextRevision: number;
  readonly assignedRevisions: readonly number[];
}

export type SyncEngineErrorCode =
  | 'INVALID_SHAPE'
  | 'FORBIDDEN_FIELD'
  | 'EXCESSIVE_NESTING'
  | 'UNSUPPORTED_PROTOCOL_VERSION'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'UNSUPPORTED_OPERATION_TYPE'
  | 'UNSUPPORTED_CELL_TYPE'
  | 'INVALID_IDENTIFIER'
  | 'DUPLICATE_IDENTIFIER'
  | 'IDENTIFIER_COLLISION'
  | 'INVALID_ORDER'
  | 'LIMIT_EXCEEDED'
  | 'SNAPSHOT_TOO_LARGE'
  | 'TOO_MANY_OPERATIONS'
  | 'OPERATION_BATCH_TOO_LARGE'
  | 'INVALID_REVISION'
  | 'REVISION_OVERFLOW'
  | 'CYCLE_DETECTED'
  | 'SELF_EDGE'
  | 'DUPLICATE_EDGE'
  | 'MISSING_ENDPOINT'
  | 'CELL_NOT_FOUND'
  | 'EDGE_NOT_FOUND'
  | 'ANCHOR_NOT_FOUND'
  | 'SNAPSHOT_INTEGRITY_MISMATCH'
  | 'DUPLICATE_CLIENT_OP_ID';

export interface SyncEngineError {
  readonly code: SyncEngineErrorCode;
  readonly message: string;
}

export type SyncEngineResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: SyncEngineError }>;

export interface ApplyOperationOutcome {
  readonly document: SharedNotebookDocument;
  readonly affectedCellIds: readonly string[];
  readonly retainedMissingParentEdgeIds: readonly string[];
  readonly retainedBrokenReferenceEdgeIds: readonly string[];
  readonly removedEdgeIds: readonly string[];
}

export interface ReplayBatchOutcome {
  readonly document: SharedNotebookDocument;
  readonly appliedClientOpIds: readonly string[];
  readonly skippedDuplicateClientOpIds: readonly string[];
  readonly affectedCellIds: readonly string[];
}

function ok<T>(value: T): SyncEngineResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function fail<T = never>(code: SyncEngineErrorCode, message: string): SyncEngineResult<T> {
  return Object.freeze({ ok: false as const, error: Object.freeze({ code, message }) });
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function inspectSafetyTree(
  value: unknown,
  depth = 0,
): SyncEngineResult<true> {
  if (depth > SYNC_ENGINE_LIMITS.maxPayloadDepth) {
    return fail('EXCESSIVE_NESTING', 'Payload exceeds maximum allowed nesting depth.');
  }
  if (value === null || typeof value !== 'object') {
    return ok(true);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const child = inspectSafetyTree(item, depth + 1);
      if (!child.ok) return child;
    }
    return ok(true);
  }
  if (!isPlainObject(value)) {
    return fail('INVALID_SHAPE', 'Expected a plain JSON object.');
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return fail(
        'FORBIDDEN_FIELD',
        `Field '${key}' is forbidden inside shared document or operation payloads.`,
      );
    }
    const child = inspectSafetyTree(value[key], depth + 1);
    if (!child.ok) return child;
  }
  return ok(true);
}

function hasExactKeys(
  obj: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): SyncEngineResult<true> {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail('INVALID_SHAPE', `Unexpected field '${key}'.`);
    }
  }
  for (const key of required) {
    if (!(key in obj)) {
      return fail('INVALID_SHAPE', `Missing required field '${key}'.`);
    }
  }
  return ok(true);
}

export function isValidLocalIdentifier(value: unknown): value is string {
  return typeof value === 'string' && LOCAL_ID_PATTERN.test(value);
}

export function isValidClientOpId(value: unknown): value is string {
  return typeof value === 'string' && CLIENT_OP_ID_PATTERN.test(value);
}

function sortEdgesDeterministic(edges: readonly SharedDocumentEdge[]): readonly SharedDocumentEdge[] {
  return Object.freeze(
    edges
      .map((e) =>
        Object.freeze({
          id: e.id,
          kind: e.kind,
          source: e.source,
          target: e.target,
        }),
      )
      .sort((a, b) => compareIds(a.id, b.id)),
  );
}

function freezeCellsDeterministic(cells: readonly SharedDocumentCell[]): readonly SharedDocumentCell[] {
  return Object.freeze(
    cells.map((c, index) =>
      Object.freeze({
        id: c.id,
        type: c.type,
        source: c.source,
        order: index,
      }),
    ),
  );
}

/**
 * Iterative Kahn's algorithm cycle check over live `'data'` edges (stack-safe for deep chains).
 */
function hasLiveDataCycle(
  liveCellIds: ReadonlySet<string>,
  edges: readonly SharedDocumentEdge[],
): boolean {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const id of liveCellIds) {
    inDegree.set(id, 0);
    adjacency.set(id, []);
  }
  for (const edge of edges) {
    if (edge.kind !== 'data') continue;
    if (!liveCellIds.has(edge.source) || !liveCellIds.has(edge.target)) continue;
    adjacency.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    visited += 1;
    for (const next of adjacency.get(curr) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  return visited !== liveCellIds.size;
}

/**
 * Validates a complete shared notebook source document against all schema,
 * identifier, size, uniqueness, cell-type, and acyclic `'data'` graph invariants.
 */
export function validateSharedDocument(raw: unknown): SyncEngineResult<SharedNotebookDocument> {
  const safety = inspectSafetyTree(raw);
  if (!safety.ok) return safety;
  if (!isPlainObject(raw)) {
    return fail('INVALID_SHAPE', 'Shared document must be a plain object.');
  }

  const keysCheck = hasExactKeys(raw, ['schemaVersion', 'cells', 'edges']);
  if (!keysCheck.ok) return keysCheck;

  if (raw.schemaVersion !== SYNC_DOCUMENT_SCHEMA_VERSION) {
    return fail(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported document schemaVersion; expected ${SYNC_DOCUMENT_SCHEMA_VERSION}.`,
    );
  }

  if (!Array.isArray(raw.cells)) {
    return fail('INVALID_SHAPE', 'Document cells must be an array.');
  }
  if (raw.cells.length > SYNC_ENGINE_LIMITS.maxCellsPerNotebook) {
    return fail(
      'LIMIT_EXCEEDED',
      `Document cell count exceeds maximum (${SYNC_ENGINE_LIMITS.maxCellsPerNotebook}).`,
    );
  }

  const liveCellIds = new Set<string>();
  const normalizedCells: SharedDocumentCell[] = [];

  for (let i = 0; i < raw.cells.length; i += 1) {
    const item = raw.cells[i];
    if (!isPlainObject(item)) {
      return fail('INVALID_SHAPE', `Cell at index ${i} must be an object.`);
    }
    const cellKeys = hasExactKeys(item, ['id', 'type', 'source', 'order']);
    if (!cellKeys.ok) return cellKeys;

    if (!isValidLocalIdentifier(item.id)) {
      return fail('INVALID_IDENTIFIER', `Invalid cell ID at index ${i}.`);
    }
    if (liveCellIds.has(item.id)) {
      return fail('DUPLICATE_IDENTIFIER', `Duplicate cell ID '${item.id}'.`);
    }
    if (item.type !== 'markdown') {
      return fail(
        'UNSUPPORTED_CELL_TYPE',
        `Unsupported cell type '${String(item.type)}'. Only 'markdown' is currently supported.`,
      );
    }
    if (typeof item.source !== 'string') {
      return fail('INVALID_SHAPE', `Cell '${item.id}' source must be a string.`);
    }
    if (item.source.length > SYNC_ENGINE_LIMITS.maxCellSourceLength) {
      return fail(
        'LIMIT_EXCEEDED',
        `Cell '${item.id}' source exceeds maximum length (${SYNC_ENGINE_LIMITS.maxCellSourceLength}).`,
      );
    }
    if (item.order !== i) {
      return fail('INVALID_ORDER', `Cell '${item.id}' has order ${String(item.order)}, expected ${i}.`);
    }

    liveCellIds.add(item.id);
    normalizedCells.push(
      Object.freeze({
        id: item.id,
        type: 'markdown' as const,
        source: item.source,
        order: i,
      }),
    );
  }

  if (!Array.isArray(raw.edges)) {
    return fail('INVALID_SHAPE', 'Document edges must be an array.');
  }
  if (raw.edges.length > SYNC_ENGINE_LIMITS.maxEdgesPerNotebook) {
    return fail(
      'LIMIT_EXCEEDED',
      `Document edge count exceeds maximum (${SYNC_ENGINE_LIMITS.maxEdgesPerNotebook}).`,
    );
  }

  const edgeIds = new Set<string>();
  const semanticTriples = new Set<string>();
  const normalizedEdges: SharedDocumentEdge[] = [];

  for (let i = 0; i < raw.edges.length; i += 1) {
    const item = raw.edges[i];
    if (!isPlainObject(item)) {
      return fail('INVALID_SHAPE', `Edge at index ${i} must be an object.`);
    }
    const edgeKeys = hasExactKeys(item, ['id', 'kind', 'source', 'target']);
    if (!edgeKeys.ok) return edgeKeys;

    if (!isValidLocalIdentifier(item.id)) {
      return fail('INVALID_IDENTIFIER', `Invalid edge ID at index ${i}.`);
    }
    if (liveCellIds.has(item.id)) {
      return fail('IDENTIFIER_COLLISION', `Edge ID '${item.id}' collides with a cell ID.`);
    }
    if (edgeIds.has(item.id)) {
      return fail('DUPLICATE_IDENTIFIER', `Duplicate edge ID '${item.id}'.`);
    }
    if (item.kind !== 'data' && item.kind !== 'reference') {
      return fail('INVALID_SHAPE', `Invalid edge kind '${String(item.kind)}'.`);
    }
    if (!isValidLocalIdentifier(item.source) || !isValidLocalIdentifier(item.target)) {
      return fail('INVALID_IDENTIFIER', `Edge '${item.id}' has an invalid source or target ID.`);
    }
    if (item.source === item.target) {
      return fail('SELF_EDGE', `Edge '${item.id}' cannot reference the same cell as source and target.`);
    }

    const triple = `${item.kind}\u0000${item.source}\u0000${item.target}`;
    if (semanticTriples.has(triple)) {
      return fail(
        'DUPLICATE_EDGE',
        `Duplicate ${item.kind} edge between '${item.source}' and '${item.target}'.`,
      );
    }

    edgeIds.add(item.id);
    semanticTriples.add(triple);
    normalizedEdges.push(
      Object.freeze({
        id: item.id,
        kind: item.kind,
        source: item.source,
        target: item.target,
      }),
    );
  }

  if (hasLiveDataCycle(liveCellIds, normalizedEdges)) {
    return fail('CYCLE_DETECTED', 'Document contains a cycle in directed data dependency edges.');
  }

  const doc: SharedNotebookDocument = Object.freeze({
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    cells: freezeCellsDeterministic(normalizedCells),
    edges: sortEdgesDeterministic(normalizedEdges),
  });

  const encoded = encodeCanonicalSnapshotBytes(doc);
  if (encoded.byteLength > SYNC_ENGINE_LIMITS.maxSnapshotBytes) {
    return fail(
      'SNAPSHOT_TOO_LARGE',
      `Canonical snapshot exceeds the ${SYNC_ENGINE_LIMITS.maxSnapshotBytes}-byte (4 MiB) limit.`,
    );
  }

  return ok(doc);
}

/**
 * Creates a clean empty shared document (`schemaVersion: 2`, no cells, no edges).
 */
export function createEmptySharedDocument(): SharedNotebookDocument {
  return Object.freeze({
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    cells: Object.freeze([]),
    edges: Object.freeze([]),
  });
}

/**
 * Validates a single versioned document operation envelope (`cell.upsert`,
 * `cell.delete`, `cell.reorder`, `edge.upsert`, `edge.delete`).
 *
 * Explicitly rejects `notebook.meta_update` (deferred until metadata_revision
 * coordination is finalized), unsupported cell types, prototype pollution,
 * privilege injection, and embedded execution outputs.
 */
export function validateDocumentOperation(raw: unknown): SyncEngineResult<DocumentOperation> {
  const safety = inspectSafetyTree(raw);
  if (!safety.ok) return safety;
  if (!isPlainObject(raw)) {
    return fail('INVALID_SHAPE', 'Operation envelope must be a plain object.');
  }

  const envelopeKeys = hasExactKeys(raw, [
    'protocolVersion',
    'schemaVersion',
    'clientOpId',
    'opType',
    'payload',
  ]);
  if (!envelopeKeys.ok) return envelopeKeys;

  if (raw.protocolVersion !== SYNC_PROTOCOL_VERSION) {
    return fail(
      'UNSUPPORTED_PROTOCOL_VERSION',
      `Unsupported protocolVersion; expected ${SYNC_PROTOCOL_VERSION}.`,
    );
  }
  if (raw.schemaVersion !== SYNC_DOCUMENT_SCHEMA_VERSION) {
    return fail(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported schemaVersion; expected ${SYNC_DOCUMENT_SCHEMA_VERSION}.`,
    );
  }
  if (!isValidClientOpId(raw.clientOpId)) {
    return fail('INVALID_IDENTIFIER', 'Invalid clientOpId format.');
  }
  if (!isPlainObject(raw.payload)) {
    return fail('INVALID_SHAPE', 'Operation payload must be a plain object.');
  }

  const p = raw.payload;
  switch (raw.opType) {
    case 'cell.upsert': {
      const check = hasExactKeys(p, ['cellId', 'cellType', 'source'], ['insertAfterCellId']);
      if (!check.ok) return check;
      if (!isValidLocalIdentifier(p.cellId)) {
        return fail('INVALID_IDENTIFIER', 'Invalid cellId.');
      }
      if (p.cellType !== 'markdown') {
        return fail(
          'UNSUPPORTED_CELL_TYPE',
          `Unsupported cellType '${String(p.cellType)}'. Only 'markdown' is currently supported.`,
        );
      }
      if (typeof p.source !== 'string') {
        return fail('INVALID_SHAPE', 'Cell source must be a string.');
      }
      if (p.source.length > SYNC_ENGINE_LIMITS.maxCellSourceLength) {
        return fail(
          'LIMIT_EXCEEDED',
          `Cell source exceeds maximum length (${SYNC_ENGINE_LIMITS.maxCellSourceLength}).`,
        );
      }
      let insertAfterCellId: string | null | undefined;
      if ('insertAfterCellId' in p && p.insertAfterCellId !== undefined) {
        if (p.insertAfterCellId !== null && !isValidLocalIdentifier(p.insertAfterCellId)) {
          return fail('INVALID_IDENTIFIER', 'Invalid insertAfterCellId.');
        }
        insertAfterCellId = p.insertAfterCellId;
      }
      return ok(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: raw.clientOpId,
          opType: 'cell.upsert' as const,
          payload: Object.freeze({
            cellId: p.cellId,
            cellType: 'markdown' as const,
            source: p.source,
            ...(insertAfterCellId !== undefined ? { insertAfterCellId } : {}),
          }),
        }),
      );
    }

    case 'cell.delete': {
      const check = hasExactKeys(p, ['cellId']);
      if (!check.ok) return check;
      if (!isValidLocalIdentifier(p.cellId)) {
        return fail('INVALID_IDENTIFIER', 'Invalid cellId.');
      }
      return ok(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: raw.clientOpId,
          opType: 'cell.delete' as const,
          payload: Object.freeze({ cellId: p.cellId }),
        }),
      );
    }

    case 'cell.reorder': {
      const check = hasExactKeys(p, ['orderedCellIds']);
      if (!check.ok) return check;
      if (!Array.isArray(p.orderedCellIds)) {
        return fail('INVALID_SHAPE', 'orderedCellIds must be an array.');
      }
      if (p.orderedCellIds.length > SYNC_ENGINE_LIMITS.maxCellsPerNotebook) {
        return fail(
          'LIMIT_EXCEEDED',
          `orderedCellIds exceeds maximum cell count (${SYNC_ENGINE_LIMITS.maxCellsPerNotebook}).`,
        );
      }
      const seen = new Set<string>();
      const ids: string[] = [];
      for (const item of p.orderedCellIds) {
        if (!isValidLocalIdentifier(item)) {
          return fail('INVALID_IDENTIFIER', 'orderedCellIds contains an invalid cell ID.');
        }
        if (seen.has(item)) {
          return fail('DUPLICATE_IDENTIFIER', `orderedCellIds contains duplicate ID '${item}'.`);
        }
        seen.add(item);
        ids.push(item);
      }
      return ok(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: raw.clientOpId,
          opType: 'cell.reorder' as const,
          payload: Object.freeze({ orderedCellIds: Object.freeze(ids) }),
        }),
      );
    }

    case 'edge.upsert': {
      const check = hasExactKeys(p, ['edgeId', 'kind', 'sourceCellId', 'targetCellId']);
      if (!check.ok) return check;
      if (!isValidLocalIdentifier(p.edgeId)) {
        return fail('INVALID_IDENTIFIER', 'Invalid edgeId.');
      }
      if (p.kind !== 'data' && p.kind !== 'reference') {
        return fail('INVALID_SHAPE', `Invalid edge kind '${String(p.kind)}'.`);
      }
      if (!isValidLocalIdentifier(p.sourceCellId) || !isValidLocalIdentifier(p.targetCellId)) {
        return fail('INVALID_IDENTIFIER', 'Invalid sourceCellId or targetCellId.');
      }
      if (p.sourceCellId === p.targetCellId) {
        return fail('SELF_EDGE', 'Edges cannot connect a cell to itself.');
      }
      return ok(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: raw.clientOpId,
          opType: 'edge.upsert' as const,
          payload: Object.freeze({
            edgeId: p.edgeId,
            kind: p.kind,
            sourceCellId: p.sourceCellId,
            targetCellId: p.targetCellId,
          }),
        }),
      );
    }

    case 'edge.delete': {
      const check = hasExactKeys(p, ['edgeId']);
      if (!check.ok) return check;
      if (!isValidLocalIdentifier(p.edgeId)) {
        return fail('INVALID_IDENTIFIER', 'Invalid edgeId.');
      }
      return ok(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: raw.clientOpId,
          opType: 'edge.delete' as const,
          payload: Object.freeze({ edgeId: p.edgeId }),
        }),
      );
    }

    default:
      return fail(
        'UNSUPPORTED_OPERATION_TYPE',
        `Unsupported operation type '${String(raw.opType)}'.`,
      );
  }
}

/**
 * Validates a separate `document.bootstrap` initial snapshot envelope and checks
 * its SHA-256 digest against the canonical UTF-8 byte representation.
 */
export function validateBootstrapSnapshot(raw: unknown): SyncEngineResult<BootstrapSnapshotEnvelope> {
  const safety = inspectSafetyTree(raw);
  if (!safety.ok) return safety;
  if (!isPlainObject(raw)) {
    return fail('INVALID_SHAPE', 'Bootstrap snapshot envelope must be a plain object.');
  }

  const keysCheck = hasExactKeys(raw, [
    'protocolVersion',
    'schemaVersion',
    'clientOpId',
    'opType',
    'document',
    'contentSha256',
  ]);
  if (!keysCheck.ok) return keysCheck;

  if (raw.protocolVersion !== SYNC_PROTOCOL_VERSION) {
    return fail('UNSUPPORTED_PROTOCOL_VERSION', 'Unsupported protocolVersion.');
  }
  if (raw.schemaVersion !== SYNC_DOCUMENT_SCHEMA_VERSION) {
    return fail('UNSUPPORTED_SCHEMA_VERSION', 'Unsupported schemaVersion.');
  }
  if (!isValidClientOpId(raw.clientOpId)) {
    return fail('INVALID_IDENTIFIER', 'Invalid clientOpId.');
  }
  if (raw.opType !== 'document.bootstrap') {
    return fail('UNSUPPORTED_OPERATION_TYPE', 'Bootstrap envelope must use opType document.bootstrap.');
  }
  if (typeof raw.contentSha256 !== 'string' || !SHA256_HEX_PATTERN.test(raw.contentSha256)) {
    return fail('SNAPSHOT_INTEGRITY_MISMATCH', 'contentSha256 must be a 64-character lowercase hex SHA-256 digest.');
  }

  const docRes = validateSharedDocument(raw.document);
  if (!docRes.ok) return docRes;

  const computed = computeSnapshotSha256(docRes.value);
  if (computed !== raw.contentSha256) {
    return fail(
      'SNAPSHOT_INTEGRITY_MISMATCH',
      'Bootstrap snapshot SHA-256 digest does not match canonical document bytes.',
    );
  }

  return ok(
    Object.freeze({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
      clientOpId: raw.clientOpId,
      opType: 'document.bootstrap' as const,
      document: docRes.value,
      contentSha256: computed,
    }),
  );
}

/**
 * Pure, immutable deterministic reducer applying one validated operation to a
 * shared notebook document. Never mutates inputs, never drops unrelated source,
 * never runs code, and mirrors CORE-01 graph invariants identically.
 */
export function applyDocumentOperation(
  document: SharedNotebookDocument,
  rawOperation: DocumentOperation,
): SyncEngineResult<ApplyOperationOutcome> {
  const opRes = validateDocumentOperation(rawOperation);
  if (!opRes.ok) return opRes;
  const op = opRes.value;

  const docCheck = validateSharedDocument(document);
  if (!docCheck.ok) return docCheck;
  const current = docCheck.value;

  const existingEdgeIds = new Set(current.edges.map((e) => e.id));

  switch (op.opType) {
    case 'cell.upsert': {
      const { cellId, cellType, source, insertAfterCellId } = op.payload;
      if (existingEdgeIds.has(cellId)) {
        return fail('IDENTIFIER_COLLISION', `Cell ID '${cellId}' collides with an existing edge ID.`);
      }

      const existingIdx = current.cells.findIndex((c) => c.id === cellId);
      let nextCells: SharedDocumentCell[];
      if (existingIdx >= 0) {
        nextCells = current.cells.map((c, idx) =>
          idx === existingIdx ? { id: cellId, type: cellType, source, order: idx } : c,
        );
      } else {
        if (current.cells.length + 1 > SYNC_ENGINE_LIMITS.maxCellsPerNotebook) {
          return fail(
            'LIMIT_EXCEEDED',
            `Cannot exceed ${SYNC_ENGINE_LIMITS.maxCellsPerNotebook} cells per notebook.`,
          );
        }
        const inserted: SharedDocumentCell = { id: cellId, type: cellType, source, order: 0 };
        if (insertAfterCellId === undefined) {
          nextCells = [...current.cells, inserted];
        } else if (insertAfterCellId === null) {
          nextCells = [inserted, ...current.cells];
        } else {
          const anchorIdx = current.cells.findIndex((c) => c.id === insertAfterCellId);
          if (anchorIdx < 0) {
            return fail(
              'ANCHOR_NOT_FOUND',
              `insertAfterCellId '${insertAfterCellId}' does not exist in this document.`,
            );
          }
          nextCells = [
            ...current.cells.slice(0, anchorIdx + 1),
            inserted,
            ...current.cells.slice(anchorIdx + 1),
          ];
        }
      }

      const candidate: SharedNotebookDocument = Object.freeze({
        schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
        cells: freezeCellsDeterministic(nextCells),
        edges: current.edges,
      });
      const validated = validateSharedDocument(candidate);
      if (!validated.ok) return validated;

      return ok(
        Object.freeze({
          document: validated.value,
          affectedCellIds: Object.freeze([cellId]),
          retainedMissingParentEdgeIds: Object.freeze([]),
          retainedBrokenReferenceEdgeIds: Object.freeze([]),
          removedEdgeIds: Object.freeze([]),
        }),
      );
    }

    case 'cell.delete': {
      const { cellId } = op.payload;
      if (!current.cells.some((c) => c.id === cellId)) {
        return fail('CELL_NOT_FOUND', `Cell '${cellId}' does not exist in this document.`);
      }

      const survivingCells = current.cells.filter((c) => c.id !== cellId);
      const survivingIds = new Set(survivingCells.map((c) => c.id));
      const nextEdges: SharedDocumentEdge[] = [];
      const affectedChildrenSet = new Set<string>();
      const retainedMissingParentEdgeIds: string[] = [];
      const retainedBrokenReferenceEdgeIds: string[] = [];
      const removedEdgeIds: string[] = [];

      // Exact parity with CORE-01 `dependencyGraph.ts` `removeNode`:
      for (const edge of current.edges) {
        const touchesSource = edge.source === cellId;
        const touchesTarget = edge.target === cellId;
        if (!touchesSource && !touchesTarget) {
          nextEdges.push(edge);
          continue;
        }
        if (edge.kind === 'data') {
          if (touchesSource && !touchesTarget && survivingIds.has(edge.target)) {
            nextEdges.push(edge);
            affectedChildrenSet.add(edge.target);
            retainedMissingParentEdgeIds.push(edge.id);
          } else {
            removedEdgeIds.push(edge.id);
          }
        } else {
          if (touchesTarget && !touchesSource && survivingIds.has(edge.source)) {
            nextEdges.push(edge);
            retainedBrokenReferenceEdgeIds.push(edge.id);
          } else {
            removedEdgeIds.push(edge.id);
          }
        }
      }

      const candidate: SharedNotebookDocument = Object.freeze({
        schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
        cells: freezeCellsDeterministic(survivingCells),
        edges: sortEdgesDeterministic(nextEdges),
      });
      const validated = validateSharedDocument(candidate);
      if (!validated.ok) return validated;

      return ok(
        Object.freeze({
          document: validated.value,
          affectedCellIds: Object.freeze([...affectedChildrenSet].sort(compareIds)),
          retainedMissingParentEdgeIds: Object.freeze(retainedMissingParentEdgeIds.sort(compareIds)),
          retainedBrokenReferenceEdgeIds: Object.freeze(retainedBrokenReferenceEdgeIds.sort(compareIds)),
          removedEdgeIds: Object.freeze(removedEdgeIds.sort(compareIds)),
        }),
      );
    }

    case 'cell.reorder': {
      const { orderedCellIds } = op.payload;
      if (orderedCellIds.length !== current.cells.length) {
        return fail(
          'INVALID_ORDER',
          'cell.reorder must specify an exact permutation of all existing cell IDs.',
        );
      }
      const byId = new Map(current.cells.map((c) => [c.id, c]));
      const reordered: SharedDocumentCell[] = [];
      for (const id of orderedCellIds) {
        const existing = byId.get(id);
        if (!existing) {
          return fail('CELL_NOT_FOUND', `cell.reorder references unknown cell ID '${id}'.`);
        }
        reordered.push(existing);
      }

      const candidate: SharedNotebookDocument = Object.freeze({
        schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
        cells: freezeCellsDeterministic(reordered),
        edges: current.edges,
      });
      const validated = validateSharedDocument(candidate);
      if (!validated.ok) return validated;

      return ok(
        Object.freeze({
          document: validated.value,
          affectedCellIds: Object.freeze([]),
          retainedMissingParentEdgeIds: Object.freeze([]),
          retainedBrokenReferenceEdgeIds: Object.freeze([]),
          removedEdgeIds: Object.freeze([]),
        }),
      );
    }

    case 'edge.upsert': {
      const { edgeId, kind, sourceCellId, targetCellId } = op.payload;
      const liveIds = new Set(current.cells.map((c) => c.id));
      if (liveIds.has(edgeId)) {
        return fail('IDENTIFIER_COLLISION', `Edge ID '${edgeId}' collides with an existing cell ID.`);
      }
      if (!liveIds.has(sourceCellId) || !liveIds.has(targetCellId)) {
        return fail(
          'MISSING_ENDPOINT',
          'New or updated edges must connect existing cells in the document.',
        );
      }

      const withoutSameId = current.edges.filter((e) => e.id !== edgeId);
      const nextEdge: SharedDocumentEdge = Object.freeze({
        id: edgeId,
        kind,
        source: sourceCellId,
        target: targetCellId,
      });

      if (
        withoutSameId.some(
          (e) => e.kind === kind && e.source === sourceCellId && e.target === targetCellId,
        )
      ) {
        return fail(
          'DUPLICATE_EDGE',
          `A ${kind} edge from '${sourceCellId}' to '${targetCellId}' already exists.`,
        );
      }
      if (withoutSameId.length + 1 > SYNC_ENGINE_LIMITS.maxEdgesPerNotebook) {
        return fail(
          'LIMIT_EXCEEDED',
          `Cannot exceed ${SYNC_ENGINE_LIMITS.maxEdgesPerNotebook} edges per notebook.`,
        );
      }

      const nextEdges = [...withoutSameId, nextEdge];
      if (kind === 'data' && hasLiveDataCycle(liveIds, nextEdges)) {
        return fail(
          'CYCLE_DETECTED',
          `Adding data dependency '${sourceCellId}' -> '${targetCellId}' would create a cycle.`,
        );
      }

      const candidate: SharedNotebookDocument = Object.freeze({
        schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
        cells: current.cells,
        edges: sortEdgesDeterministic(nextEdges),
      });
      const validated = validateSharedDocument(candidate);
      if (!validated.ok) return validated;

      return ok(
        Object.freeze({
          document: validated.value,
          affectedCellIds: kind === 'data' ? Object.freeze([targetCellId]) : Object.freeze([]),
          retainedMissingParentEdgeIds: Object.freeze([]),
          retainedBrokenReferenceEdgeIds: Object.freeze([]),
          removedEdgeIds: Object.freeze([]),
        }),
      );
    }

    case 'edge.delete': {
      const { edgeId } = op.payload;
      const existing = current.edges.find((e) => e.id === edgeId);
      if (!existing) {
        return fail('EDGE_NOT_FOUND', `Edge '${edgeId}' does not exist in this document.`);
      }
      const nextEdges = current.edges.filter((e) => e.id !== edgeId);
      const candidate: SharedNotebookDocument = Object.freeze({
        schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
        cells: current.cells,
        edges: sortEdgesDeterministic(nextEdges),
      });
      const validated = validateSharedDocument(candidate);
      if (!validated.ok) return validated;

      return ok(
        Object.freeze({
          document: validated.value,
          affectedCellIds:
            existing.kind === 'data' ? Object.freeze([existing.target]) : Object.freeze([]),
          retainedMissingParentEdgeIds: Object.freeze([]),
          retainedBrokenReferenceEdgeIds: Object.freeze([]),
          removedEdgeIds: Object.freeze([edgeId]),
        }),
      );
    }
  }
}

/**
 * Pure deterministic batch replay supporting idempotent skipping of already-applied
 * `clientOpId`s without mutating inputs or partial-applying on failure.
 */
export function replayDocumentOperations(
  initialDocument: SharedNotebookDocument,
  operations: readonly DocumentOperation[],
  previouslyAppliedClientOpIds: ReadonlySet<string> = new Set(),
): SyncEngineResult<ReplayBatchOutcome> {
  let doc = initialDocument;
  const seenOpIds = new Set<string>(previouslyAppliedClientOpIds);
  const appliedClientOpIds: string[] = [];
  const skippedDuplicateClientOpIds: string[] = [];
  const affected = new Set<string>();

  for (const op of operations) {
    const validatedOp = validateDocumentOperation(op);
    if (!validatedOp.ok) return validatedOp;
    const clientOpId = validatedOp.value.clientOpId;

    if (seenOpIds.has(clientOpId)) {
      skippedDuplicateClientOpIds.push(clientOpId);
      continue;
    }

    const res = applyDocumentOperation(doc, validatedOp.value);
    if (!res.ok) return res;
    doc = res.value.document;
    seenOpIds.add(clientOpId);
    appliedClientOpIds.push(clientOpId);
    for (const id of res.value.affectedCellIds) affected.add(id);
  }

  return ok(
    Object.freeze({
      document: doc,
      appliedClientOpIds: Object.freeze(appliedClientOpIds),
      skippedDuplicateClientOpIds: Object.freeze(skippedDuplicateClientOpIds),
      affectedCellIds: Object.freeze([...affected].sort(compareIds)),
    }),
  );
}

/**
 * Canonical deterministic JSON serialization (sorted keys at every object level,
 * deterministic edge ordering by `id`, exact preservation of cell `source` strings
 * including LaTeX backslashes, multiline Markdown, and Unicode characters).
 *
 * Immune to PostgreSQL `JSONB` key-order normalization because canonicalization
 * reconstructs the exact key-sorted UTF-8 byte sequence from semantic fields.
 */
export function canonicalizeSharedDocument(document: SharedNotebookDocument): string {
  const canonicalPayload = {
    cells: document.cells.map((cell, index) => ({
      id: cell.id,
      order: index,
      source: cell.source,
      type: cell.type,
    })),
    edges: sortEdgesDeterministic(document.edges).map((edge) => ({
      id: edge.id,
      kind: edge.kind,
      source: edge.source,
      target: edge.target,
    })),
    schemaVersion: document.schemaVersion,
  };
  return JSON.stringify(canonicalPayload);
}

export function encodeCanonicalSnapshotBytes(document: SharedNotebookDocument): Uint8Array {
  return new TextEncoder().encode(canonicalizeSharedDocument(document));
}

export function computeSnapshotSha256(document: SharedNotebookDocument): string {
  return crypto.createHash('sha256').update(encodeCanonicalSnapshotBytes(document)).digest('hex');
}

/**
 * Validates raw parsed JSON (including JSONB objects returned from PostgreSQL with
 * arbitrary key order) against `validateSharedDocument` and verifies its canonical
 * SHA-256 integrity digest.
 */
export function verifySnapshotIntegrity(
  rawDocument: unknown,
  expectedSha256: string,
): SyncEngineResult<{ readonly document: SharedNotebookDocument; readonly sha256: string }> {
  if (!SHA256_HEX_PATTERN.test(expectedSha256)) {
    return fail('SNAPSHOT_INTEGRITY_MISMATCH', 'Expected SHA-256 digest is malformed.');
  }
  const validated = validateSharedDocument(rawDocument);
  if (!validated.ok) return validated;

  const actual = computeSnapshotSha256(validated.value);
  if (actual !== expectedSha256) {
    return fail(
      'SNAPSHOT_INTEGRITY_MISMATCH',
      'Snapshot content does not match expected SHA-256 digest.',
    );
  }
  return ok(Object.freeze({ document: validated.value, sha256: actual }));
}

const UTF8_ENCODER = new TextEncoder();

export function measureUtf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

/**
 * Pure PostgreSQL `INTEGER` revision overflow guard (`OQ-SYNC-03`, max `2,147,483,647`).
 *
 * - Rejects non-integer, negative, `NaN`, `Infinity`, unsafe integer, or out-of-range revisions.
 * - Supports `newOperationCount === 0` for idempotently replayed batches (consumes zero new revisions).
 * - Rejects any allocation whose resulting revision would exceed `2,147,483,647` without wrapping.
 */
export function allocateNextDocumentRevision(
  currentRevision: number,
  newOperationCount: number,
): SyncEngineResult<RevisionAllocationResult> {
  if (
    typeof currentRevision !== 'number' ||
    !Number.isSafeInteger(currentRevision) ||
    currentRevision < 0 ||
    currentRevision > MAX_POSTGRES_INTEGER_REVISION
  ) {
    return fail(
      'INVALID_REVISION',
      `currentRevision must be an integer between 0 and ${MAX_POSTGRES_INTEGER_REVISION}.`,
    );
  }
  if (
    typeof newOperationCount !== 'number' ||
    !Number.isSafeInteger(newOperationCount) ||
    newOperationCount < 0
  ) {
    return fail('INVALID_REVISION', 'newOperationCount must be a non-negative integer.');
  }
  if (newOperationCount > SYNC_ENGINE_LIMITS.maxOperationsPerBatch) {
    return fail(
      'TOO_MANY_OPERATIONS',
      `Operation batch exceeds maximum of ${SYNC_ENGINE_LIMITS.maxOperationsPerBatch} operations.`,
    );
  }

  const nextRevision = currentRevision + newOperationCount;
  if (nextRevision > MAX_POSTGRES_INTEGER_REVISION) {
    return fail(
      'REVISION_OVERFLOW',
      `Assigning ${newOperationCount} operation revision(s) would exceed the PostgreSQL INTEGER maximum (${MAX_POSTGRES_INTEGER_REVISION}).`,
    );
  }

  const assigned: number[] = [];
  for (let i = 1; i <= newOperationCount; i += 1) {
    assigned.push(currentRevision + i);
  }
  return ok(
    Object.freeze({
      previousRevision: currentRevision,
      nextRevision,
      assignedRevisions: Object.freeze(assigned),
    }),
  );
}

/**
 * Deterministic UTF-8 serialization of an operation batch envelope used for the
 * owner-approved 256 KiB (`262,144` bytes) `POST /ops` batch size limit (`OQ-SYNC-02`).
 */
export function encodeOperationBatchBytes(batch: {
  readonly protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly baseRevision: number;
  readonly operations: readonly DocumentOperation[];
}): Uint8Array {
  return UTF8_ENCODER.encode(
    JSON.stringify({
      baseRevision: batch.baseRevision,
      operations: batch.operations,
      protocolVersion: batch.protocolVersion,
      schemaVersion: batch.schemaVersion,
    }),
  );
}

/**
 * Validates a pure operation batch envelope enforcing `OQ-SYNC-02` (<= 100 ops,
 * <= 262,144 UTF-8 bytes), `OQ-SYNC-03` (INTEGER `baseRevision` range), `OQ-SYNC-04`
 * (no `notebook.meta_update` / `metadata_revision`), and strict payload safety.
 * Never echoes research source text in error messages.
 */
export function validateOperationBatch(raw: unknown): SyncEngineResult<OperationBatchEnvelope> {
  const safety = inspectSafetyTree(raw);
  if (!safety.ok) return safety;
  if (!isPlainObject(raw)) {
    return fail('INVALID_SHAPE', 'Operation batch must be a plain object.');
  }

  const keysCheck = hasExactKeys(raw, [
    'protocolVersion',
    'schemaVersion',
    'baseRevision',
    'operations',
  ]);
  if (!keysCheck.ok) return keysCheck;

  if (raw.protocolVersion !== SYNC_PROTOCOL_VERSION) {
    return fail(
      'UNSUPPORTED_PROTOCOL_VERSION',
      `Unsupported protocolVersion; expected ${SYNC_PROTOCOL_VERSION}.`,
    );
  }
  if (raw.schemaVersion !== SYNC_DOCUMENT_SCHEMA_VERSION) {
    return fail(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported schemaVersion; expected ${SYNC_DOCUMENT_SCHEMA_VERSION}.`,
    );
  }
  if (
    typeof raw.baseRevision !== 'number' ||
    !Number.isSafeInteger(raw.baseRevision) ||
    raw.baseRevision < 0 ||
    raw.baseRevision > MAX_POSTGRES_INTEGER_REVISION
  ) {
    return fail(
      'INVALID_REVISION',
      `baseRevision must be an integer between 0 and ${MAX_POSTGRES_INTEGER_REVISION}.`,
    );
  }
  if (!Array.isArray(raw.operations)) {
    return fail('INVALID_SHAPE', 'operations must be an array.');
  }
  if (raw.operations.length === 0) {
    return fail('INVALID_SHAPE', 'Operation batch must contain at least one operation.');
  }
  if (raw.operations.length > SYNC_ENGINE_LIMITS.maxOperationsPerBatch) {
    return fail(
      'TOO_MANY_OPERATIONS',
      `Operation batch exceeds maximum of ${SYNC_ENGINE_LIMITS.maxOperationsPerBatch} operations.`,
    );
  }

  const validatedOps: DocumentOperation[] = [];
  for (let i = 0; i < raw.operations.length; i += 1) {
    const opRes = validateDocumentOperation(raw.operations[i]);
    if (!opRes.ok) return opRes;
    validatedOps.push(opRes.value);
  }

  const encodedBytes = encodeOperationBatchBytes({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    baseRevision: raw.baseRevision,
    operations: validatedOps,
  });
  if (encodedBytes.byteLength > SYNC_ENGINE_LIMITS.maxOperationBatchBytes) {
    return fail(
      'OPERATION_BATCH_TOO_LARGE',
      `Operation batch exceeds the ${SYNC_ENGINE_LIMITS.maxOperationBatchBytes}-byte (256 KiB) limit.`,
    );
  }

  return ok(
    Object.freeze({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
      baseRevision: raw.baseRevision,
      operations: Object.freeze(validatedOps),
      encodedByteLength: encodedBytes.byteLength,
    }),
  );
}
