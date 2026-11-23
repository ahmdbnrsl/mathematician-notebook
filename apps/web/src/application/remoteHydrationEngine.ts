/**
 * CLOUD-01C Phase 1 — Pure Remote Snapshot Verification, Deterministic Operation Replay
 * & Bounded Cloud Hydration Orchestrator.
 *
 * Security & data-integrity guarantees:
 * - Mirrors `apps/server/src/lib/syncDocumentEngine.ts` validation & replay semantics
 *   strictly on the client before any local IndexedDB write is permitted.
 * - Verifies canonical sorted-key UTF-8 byte size (<= 4 MiB) and Web Crypto SHA-256
 *   against the server snapshot digest.
 * - Rejects forbidden fields (`outputs`, `executionResult`, `__proto__`, `ownerUserId`,
 *   credentials, etc.), unsupported schema/cell/operation types, non-contiguous/duplicate/
 *   out-of-order operation revisions, and cyclic `'data'` dependency graphs.
 * - Detects concurrent remote head changes during download and refuses to claim a
 *   newer head than was verified.
 * - Never executes notebook cells, never evaluates remote HTML, never writes IndexedDB
 *   until explicit user confirmation.
 */

import { sortEdges, validateNotebookEdges } from '../storage';
import {
  getCloudSnapshot,
  getCloudSyncState,
  listCloudOperations,
  type CloudDocumentSnapshot,
  type CloudDocumentSyncError,
  type CloudDocumentSyncState,
  type CloudSyncClientOptions,
  type CommittedCloudOperation,
} from './cloudDocumentSyncClient';
import type { CloudNotebookRole } from './cloudNotebooksClient';
import {
  CLIENT_SYNC_LIMITS,
  MAX_POSTGRES_INTEGER_REVISION,
  SYNC_DOCUMENT_SCHEMA_VERSION,
  computeSnapshotSha256Hex,
  encodeCanonicalSnapshotBytes,
  type SharedDocumentCell,
  type SharedDocumentEdge,
  type SharedNotebookDocument,
} from './syncDocumentAdapter';

export const HYDRATION_OPS_PAGE_LIMIT = 100 as const;
export const MAX_HYDRATION_PAGES = 100 as const; // Hard cap: 10,000 trailing operations

const LOCAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const MAX_PAYLOAD_DEPTH = 6;

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'metadataRevision',
  'metadata_revision',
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

export type RemoteVerificationErrorCode =
  | 'INVALID_SHAPE'
  | 'FORBIDDEN_FIELD'
  | 'EXCESSIVE_NESTING'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'UNSUPPORTED_OPERATION_TYPE'
  | 'UNSUPPORTED_CELL_TYPE'
  | 'INVALID_IDENTIFIER'
  | 'DUPLICATE_IDENTIFIER'
  | 'IDENTIFIER_COLLISION'
  | 'INVALID_ORDER'
  | 'LIMIT_EXCEEDED'
  | 'SNAPSHOT_TOO_LARGE'
  | 'SNAPSHOT_INTEGRITY_MISMATCH'
  | 'REVISION_GAP'
  | 'REVISION_DUPLICATE'
  | 'REVISION_OUT_OF_ORDER'
  | 'REVISION_MISMATCH'
  | 'CYCLE_DETECTED'
  | 'SELF_EDGE'
  | 'DUPLICATE_EDGE'
  | 'MISSING_ENDPOINT'
  | 'CELL_NOT_FOUND'
  | 'EDGE_NOT_FOUND'
  | 'ANCHOR_NOT_FOUND'
  | 'PAGINATION_LIMIT_EXCEEDED'
  | 'TRUNCATED_HISTORY';

export interface RemoteVerificationFailure {
  readonly ok: false;
  readonly code: RemoteVerificationErrorCode;
  readonly message: string;
}

export type RemoteVerificationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | RemoteVerificationFailure;

export interface VerifiedRemoteDocument {
  readonly cloudNotebookId: string;
  readonly verifiedRevision: number;
  readonly snapshotRevision: number;
  readonly replayedOperationCount: number;
  readonly document: SharedNotebookDocument;
  readonly canonicalByteSize: number;
  readonly finalSha256: string;
  readonly cellCount: number;
  readonly edgeCount: number;
  readonly previewSnippets: readonly string[];
}

export type CloudHydrationStage = 'checking' | 'downloading' | 'verifying';

export type CloudHydrationError =
  | { readonly kind: 'not_bootstrapped'; readonly message: string }
  | {
      readonly kind: 'remote_changed';
      readonly previousHeadRevision: number;
      readonly currentHeadRevision: number;
      readonly message: string;
    }
  | { readonly kind: 'revoked'; readonly message: string }
  | { readonly kind: 'unauthenticated'; readonly message: string }
  | { readonly kind: 'forbidden'; readonly message: string }
  | {
      readonly kind: 'rate_limited';
      readonly message: string;
      readonly retryAfterSeconds: number | null;
    }
  | { readonly kind: 'unavailable'; readonly message: string }
  | {
      readonly kind: 'verification_failed';
      readonly code: RemoteVerificationErrorCode;
      readonly message: string;
    };

export interface PreparedCloudHydration {
  readonly cloudNotebookId: string;
  readonly title: string;
  readonly accessRole: CloudNotebookRole;
  readonly isOwner: boolean;
  readonly remoteState: CloudDocumentSyncState;
  readonly verified: VerifiedRemoteDocument;
  readonly verifiedAt: string;
}

export type CloudHydrationResult =
  | Readonly<{ ok: true; value: PreparedCloudHydration }>
  | Readonly<{ ok: false; error: CloudHydrationError }>;

function vOk<T>(value: T): RemoteVerificationResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function vFail(code: RemoteVerificationErrorCode, message: string): RemoteVerificationFailure {
  return Object.freeze({ ok: false as const, code, message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(obj: Record<string, unknown>, sortedExpected: readonly string[]): boolean {
  const actual = Object.keys(obj).sort();
  if (actual.length !== sortedExpected.length) return false;
  for (let i = 0; i < sortedExpected.length; i += 1) {
    if (actual[i] !== sortedExpected[i]) return false;
  }
  return true;
}

function inspectSafetyTree(value: unknown, depth = 0): RemoteVerificationResult<true> {
  if (depth > MAX_PAYLOAD_DEPTH) {
    return vFail('EXCESSIVE_NESTING', 'Remote document payload exceeds maximum nesting depth.');
  }
  if (value === null || typeof value !== 'object') {
    return vOk(true);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const child = inspectSafetyTree(item, depth + 1);
      if (!child.ok) return child;
    }
    return vOk(true);
  }
  if (!isPlainObject(value)) {
    return vFail('INVALID_SHAPE', 'Remote document contains non-plain objects.');
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return vFail('FORBIDDEN_FIELD', `Remote document contains forbidden field '${key}'.`);
    }
    const child = inspectSafetyTree(value[key], depth + 1);
    if (!child.ok) return child;
  }
  return vOk(true);
}

/**
 * Validates a `SharedNotebookDocument` strictly against all schema, cell-type,
 * UTF-8 size, identifier, and acyclic `'data'` DAG invariants.
 */
export function validateRemoteSharedDocument(
  raw: unknown,
  notebookIdForDag = 'remote-doc',
): RemoteVerificationResult<{ readonly document: SharedNotebookDocument; readonly byteSize: number }> {
  const safe = inspectSafetyTree(raw);
  if (!safe.ok) return safe;
  if (!isPlainObject(raw) || !hasExactKeys(raw, ['cells', 'edges', 'schemaVersion'])) {
    return vFail('INVALID_SHAPE', 'Remote document has missing or unexpected top-level keys.');
  }
  if (raw.schemaVersion !== SYNC_DOCUMENT_SCHEMA_VERSION) {
    return vFail(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported remote document schemaVersion '${String(raw.schemaVersion)}'.`,
    );
  }
  if (!Array.isArray(raw.cells) || !Array.isArray(raw.edges)) {
    return vFail('INVALID_SHAPE', 'Remote document cells and edges must be arrays.');
  }
  if (raw.cells.length > CLIENT_SYNC_LIMITS.maxCellsPerNotebook) {
    return vFail(
      'LIMIT_EXCEEDED',
      `Remote document exceeds the ${CLIENT_SYNC_LIMITS.maxCellsPerNotebook}-cell limit.`,
    );
  }
  if (raw.edges.length > CLIENT_SYNC_LIMITS.maxEdgesPerNotebook) {
    return vFail(
      'LIMIT_EXCEEDED',
      `Remote document exceeds the ${CLIENT_SYNC_LIMITS.maxEdgesPerNotebook}-edge limit.`,
    );
  }

  const cellIds = new Set<string>();
  const cells: SharedDocumentCell[] = [];
  for (let i = 0; i < raw.cells.length; i += 1) {
    const item = raw.cells[i];
    if (!isPlainObject(item) || !hasExactKeys(item, ['id', 'order', 'source', 'type'])) {
      return vFail('INVALID_SHAPE', `Remote cell at index ${i} has an invalid shape.`);
    }
    if (typeof item.id !== 'string' || !LOCAL_ID_PATTERN.test(item.id)) {
      return vFail('INVALID_IDENTIFIER', `Remote cell at index ${i} has an invalid identifier.`);
    }
    if (cellIds.has(item.id)) {
      return vFail('DUPLICATE_IDENTIFIER', `Duplicate remote cell identifier '${item.id}'.`);
    }
    if (item.type !== 'markdown') {
      return vFail(
        'UNSUPPORTED_CELL_TYPE',
        `Unsupported remote cell type '${String(item.type)}'. Only Markdown cells are supported.`,
      );
    }
    if (typeof item.source !== 'string') {
      return vFail('INVALID_SHAPE', `Remote cell '${item.id}' source must be a string.`);
    }
    if (item.source.length > CLIENT_SYNC_LIMITS.maxCellSourceLength) {
      return vFail(
        'LIMIT_EXCEEDED',
        `Remote cell '${item.id}' exceeds the ${CLIENT_SYNC_LIMITS.maxCellSourceLength}-character limit.`,
      );
    }
    if (item.order !== i) {
      return vFail('INVALID_ORDER', `Remote cell '${item.id}' has non-contiguous order ${String(item.order)}.`);
    }
    cellIds.add(item.id);
    cells.push(
      Object.freeze({
        id: item.id,
        type: 'markdown' as const,
        source: item.source,
        order: i,
      }),
    );
  }

  const edgeIds = new Set<string>();
  const edgeTuples = new Set<string>();
  const edges: SharedDocumentEdge[] = [];
  for (let i = 0; i < raw.edges.length; i += 1) {
    const item = raw.edges[i];
    if (!isPlainObject(item) || !hasExactKeys(item, ['id', 'kind', 'source', 'target'])) {
      return vFail('INVALID_SHAPE', `Remote edge at index ${i} has an invalid shape.`);
    }
    if (typeof item.id !== 'string' || !LOCAL_ID_PATTERN.test(item.id)) {
      return vFail('INVALID_IDENTIFIER', `Remote edge at index ${i} has an invalid identifier.`);
    }
    if (cellIds.has(item.id)) {
      return vFail('IDENTIFIER_COLLISION', `Remote edge identifier '${item.id}' collides with a cell ID.`);
    }
    if (edgeIds.has(item.id)) {
      return vFail('DUPLICATE_IDENTIFIER', `Duplicate remote edge identifier '${item.id}'.`);
    }
    if (item.kind !== 'data' && item.kind !== 'reference') {
      return vFail('INVALID_SHAPE', `Remote edge '${item.id}' has unsupported kind '${String(item.kind)}'.`);
    }
    if (
      typeof item.source !== 'string' ||
      !LOCAL_ID_PATTERN.test(item.source) ||
      typeof item.target !== 'string' ||
      !LOCAL_ID_PATTERN.test(item.target)
    ) {
      return vFail('INVALID_IDENTIFIER', `Remote edge '${item.id}' has invalid endpoint identifiers.`);
    }
    if (item.source === item.target) {
      return vFail('SELF_EDGE', `Remote edge '${item.id}' cannot point a cell to itself.`);
    }
    const tupleKey = `${item.kind}\u0000${item.source}\u0000${item.target}`;
    if (edgeTuples.has(tupleKey)) {
      return vFail('DUPLICATE_EDGE', `Duplicate remote ${item.kind} edge from '${item.source}' to '${item.target}'.`);
    }
    edgeIds.add(item.id);
    edgeTuples.add(tupleKey);
    edges.push(
      Object.freeze({
        id: item.id,
        kind: item.kind,
        source: item.source,
        target: item.target,
      }),
    );
  }

  const dagCheck = validateNotebookEdges(
    notebookIdForDag,
    cells.map((c) => ({ id: c.id, type: 'markdown' as const, source: c.source, order: c.order })),
    edges.map((e) => ({ id: e.id, kind: e.kind, source: e.source, target: e.target })),
  );
  if (!dagCheck.ok) {
    return vFail('CYCLE_DETECTED', `Remote dependency graph is invalid: ${dagCheck.message}`);
  }

  const normalizedDoc: SharedNotebookDocument = Object.freeze({
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    cells: Object.freeze(cells),
    edges: Object.freeze(
      sortEdges(dagCheck.edges).map((e) =>
        Object.freeze({
          id: e.id,
          kind: e.kind,
          source: e.source,
          target: e.target,
        }),
      ),
    ),
  });

  const encoded = encodeCanonicalSnapshotBytes(normalizedDoc);
  if (encoded.byteLength > CLIENT_SYNC_LIMITS.maxSnapshotBytes) {
    return vFail(
      'SNAPSHOT_TOO_LARGE',
      `Remote snapshot (${encoded.byteLength} UTF-8 bytes) exceeds the 4 MiB limit.`,
    );
  }

  return vOk(Object.freeze({ document: normalizedDoc, byteSize: encoded.byteLength }));
}

/**
 * Verifies a server snapshot's schema, bounds, notebook binding, and canonical UTF-8 SHA-256.
 */
export async function verifyRemoteSnapshot(
  expectedCloudNotebookId: string,
  snapshot: CloudDocumentSnapshot,
): Promise<
  RemoteVerificationResult<{
    readonly document: SharedNotebookDocument;
    readonly revision: number;
    readonly byteSize: number;
    readonly sha256: string;
  }>
> {
  if (snapshot.notebookId.toLowerCase() !== expectedCloudNotebookId.toLowerCase()) {
    return vFail('INVALID_IDENTIFIER', 'Snapshot notebookId does not match the requested cloud notebook.');
  }
  if (snapshot.schemaVersion !== SYNC_DOCUMENT_SCHEMA_VERSION) {
    return vFail(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported snapshot schemaVersion '${snapshot.schemaVersion}'.`,
    );
  }
  if (
    !Number.isSafeInteger(snapshot.revision) ||
    snapshot.revision < 1 ||
    snapshot.revision > MAX_POSTGRES_INTEGER_REVISION
  ) {
    return vFail('REVISION_MISMATCH', `Invalid snapshot revision '${snapshot.revision}'.`);
  }
  if (
    !Number.isSafeInteger(snapshot.byteSize) ||
    snapshot.byteSize < 1 ||
    snapshot.byteSize > CLIENT_SYNC_LIMITS.maxSnapshotBytes
  ) {
    return vFail('SNAPSHOT_TOO_LARGE', 'Remote snapshot byteSize is out of allowed bounds.');
  }
  const declaredSha = snapshot.contentSha256.toLowerCase();
  if (!SHA256_HEX_PATTERN.test(declaredSha)) {
    return vFail('SNAPSHOT_INTEGRITY_MISMATCH', 'Remote snapshot SHA-256 format is invalid.');
  }

  const docCheck = validateRemoteSharedDocument(snapshot.document, expectedCloudNotebookId);
  if (!docCheck.ok) return docCheck;

  const actualSha = await computeSnapshotSha256Hex(docCheck.value.document);
  if (actualSha !== declaredSha) {
    return vFail(
      'SNAPSHOT_INTEGRITY_MISMATCH',
      'Remote snapshot failed SHA-256 integrity verification and was rejected.',
    );
  }
  if (docCheck.value.byteSize !== snapshot.byteSize) {
    return vFail(
      'SNAPSHOT_INTEGRITY_MISMATCH',
      'Remote snapshot canonical UTF-8 byte size does not match server metadata.',
    );
  }

  return vOk(
    Object.freeze({
      document: docCheck.value.document,
      revision: snapshot.revision,
      byteSize: docCheck.value.byteSize,
      sha256: actualSha,
    }),
  );
}

export function applySingleCommittedOperation(
  current: SharedNotebookDocument,
  op: CommittedCloudOperation,
  notebookIdForDag: string,
): RemoteVerificationResult<SharedNotebookDocument> {
  const safePayload = inspectSafetyTree(op.payload);
  if (!safePayload.ok) return safePayload;

  const payload = op.payload;
  const cells = current.cells.map((c) => ({ ...c }));
  const edges = current.edges.map((e) => ({ ...e }));

  if (op.opType === 'cell.upsert') {
    const keys = Object.keys(payload).sort();
    const validShape =
      hasExactKeys(payload, ['cellId', 'cellType', 'source']) ||
      hasExactKeys(payload, ['cellId', 'cellType', 'insertAfterCellId', 'source']);
    if (!validShape) {
      return vFail('INVALID_SHAPE', `cell.upsert at rev ${op.revision} has unexpected keys: ${keys.join(',')}.`);
    }
    if (typeof payload.cellId !== 'string' || !LOCAL_ID_PATTERN.test(payload.cellId)) {
      return vFail('INVALID_IDENTIFIER', `cell.upsert at rev ${op.revision} has invalid cellId.`);
    }
    if (payload.cellType !== 'markdown') {
      return vFail(
        'UNSUPPORTED_CELL_TYPE',
        `Unsupported cellType '${String(payload.cellType)}' at rev ${op.revision}.`,
      );
    }
    if (typeof payload.source !== 'string') {
      return vFail('INVALID_SHAPE', `cell.upsert source must be a string at rev ${op.revision}.`);
    }
    if (payload.source.length > CLIENT_SYNC_LIMITS.maxCellSourceLength) {
      return vFail('LIMIT_EXCEEDED', `Cell source exceeds limit at rev ${op.revision}.`);
    }
    if (edges.some((e) => e.id === payload.cellId)) {
      return vFail('IDENTIFIER_COLLISION', `cellId '${payload.cellId}' collides with an edge ID.`);
    }

    const existingIdx = cells.findIndex((c) => c.id === payload.cellId);
    if (existingIdx >= 0) {
      cells[existingIdx] = {
        id: payload.cellId,
        type: 'markdown',
        source: payload.source,
        order: existingIdx,
      };
    } else {
      if (cells.length + 1 > CLIENT_SYNC_LIMITS.maxCellsPerNotebook) {
        return vFail('LIMIT_EXCEEDED', 'Cell count exceeds 1,000-cell limit during replay.');
      }
      const newCell: SharedDocumentCell = {
        id: payload.cellId,
        type: 'markdown',
        source: payload.source,
        order: cells.length,
      };
      if (!('insertAfterCellId' in payload) || payload.insertAfterCellId === undefined) {
        cells.push(newCell);
      } else if (payload.insertAfterCellId === null) {
        cells.unshift(newCell);
      } else if (typeof payload.insertAfterCellId === 'string') {
        const anchorIdx = cells.findIndex((c) => c.id === payload.insertAfterCellId);
        if (anchorIdx < 0) {
          return vFail(
            'ANCHOR_NOT_FOUND',
            `insertAfterCellId '${payload.insertAfterCellId}' not found at rev ${op.revision}.`,
          );
        }
        cells.splice(anchorIdx + 1, 0, newCell);
      } else {
        return vFail('INVALID_SHAPE', `Invalid insertAfterCellId at rev ${op.revision}.`);
      }
    }
  } else if (op.opType === 'cell.delete') {
    if (!hasExactKeys(payload, ['cellId']) || typeof payload.cellId !== 'string') {
      return vFail('INVALID_SHAPE', `Invalid cell.delete payload at rev ${op.revision}.`);
    }
    const existingIdx = cells.findIndex((c) => c.id === payload.cellId);
    if (existingIdx < 0) {
      return vFail('CELL_NOT_FOUND', `cell.delete target '${payload.cellId}' not found at rev ${op.revision}.`);
    }
    cells.splice(existingIdx, 1);
    // Preserve DEC-005: remove outgoing edges FROM deleted cell only if they were reference?
    // Mirror apps/server/src/lib/syncDocumentEngine.ts:
    // - remove edges where edge.target === deletedId (deleted cell has no incoming targets left)
    // - retain missing-parent 'data' edges (edge.source === deletedId && live target)
    // - retain broken 'reference' edges from surviving cells (handled identically by keeping edge.target !== deletedId? Wait: check exact server rule!)
    // Exact server rule in syncDocumentEngine.ts:
    //   - Data edges pointing TO the deleted cell (target === cellId) are removed.
    //   - Data edges FROM the deleted cell (source === cellId) to surviving cells are RETAINED (DEC-005 missing-parent).
    //   - Reference edges FROM the deleted cell (source === cellId) are removed; reference edges TO the deleted cell from surviving cells are RETAINED.
    const survivingEdges = edges.filter((edge) => {
      if (edge.kind === 'data') {
        return edge.target !== payload.cellId;
      }
      return edge.source !== payload.cellId;
    });
    edges.length = 0;
    edges.push(...survivingEdges);
  } else if (op.opType === 'cell.reorder') {
    if (!hasExactKeys(payload, ['orderedCellIds']) || !Array.isArray(payload.orderedCellIds)) {
      return vFail('INVALID_SHAPE', `Invalid cell.reorder payload at rev ${op.revision}.`);
    }
    const orderedIds = payload.orderedCellIds;
    if (orderedIds.length !== cells.length) {
      return vFail('INVALID_ORDER', `cell.reorder length mismatch at rev ${op.revision}.`);
    }
    const byId = new Map(cells.map((c) => [c.id, c]));
    const seen = new Set<string>();
    const reordered: SharedDocumentCell[] = [];
    for (const cid of orderedIds) {
      if (typeof cid !== 'string' || seen.has(cid) || !byId.has(cid)) {
        return vFail('INVALID_ORDER', `cell.reorder contains duplicate or unknown cell ID at rev ${op.revision}.`);
      }
      seen.add(cid);
      reordered.push(byId.get(cid)!);
    }
    cells.length = 0;
    cells.push(...reordered);
  } else if (op.opType === 'edge.upsert') {
    if (
      !hasExactKeys(payload, ['edgeId', 'kind', 'sourceCellId', 'targetCellId']) ||
      typeof payload.edgeId !== 'string' ||
      !LOCAL_ID_PATTERN.test(payload.edgeId) ||
      (payload.kind !== 'data' && payload.kind !== 'reference') ||
      typeof payload.sourceCellId !== 'string' ||
      typeof payload.targetCellId !== 'string'
    ) {
      return vFail('INVALID_SHAPE', `Invalid edge.upsert payload at rev ${op.revision}.`);
    }
    if (cells.some((c) => c.id === payload.edgeId)) {
      return vFail('IDENTIFIER_COLLISION', `edgeId '${payload.edgeId}' collides with a cell ID.`);
    }
    if (payload.sourceCellId === payload.targetCellId) {
      return vFail('SELF_EDGE', `edge.upsert at rev ${op.revision} cannot form a self-edge.`);
    }
    const liveCellIds = new Set(cells.map((c) => c.id));
    if (!liveCellIds.has(payload.sourceCellId) || !liveCellIds.has(payload.targetCellId)) {
      return vFail(
        'MISSING_ENDPOINT',
        `edge.upsert at rev ${op.revision} references a missing cell endpoint.`,
      );
    }
    const existingEdgeIdx = edges.findIndex((e) => e.id === payload.edgeId);
    const nextEdge: SharedDocumentEdge = {
      id: payload.edgeId,
      kind: payload.kind,
      source: payload.sourceCellId,
      target: payload.targetCellId,
    };
    const dup = edges.some(
      (e, idx) =>
        idx !== existingEdgeIdx &&
        e.kind === nextEdge.kind &&
        e.source === nextEdge.source &&
        e.target === nextEdge.target,
    );
    if (dup) {
      return vFail('DUPLICATE_EDGE', `Duplicate edge tuple at rev ${op.revision}.`);
    }
    if (existingEdgeIdx >= 0) {
      edges[existingEdgeIdx] = nextEdge;
    } else {
      if (edges.length + 1 > CLIENT_SYNC_LIMITS.maxEdgesPerNotebook) {
        return vFail('LIMIT_EXCEEDED', 'Edge count exceeds 5,000-edge limit during replay.');
      }
      edges.push(nextEdge);
    }
  } else if (op.opType === 'edge.delete') {
    if (!hasExactKeys(payload, ['edgeId']) || typeof payload.edgeId !== 'string') {
      return vFail('INVALID_SHAPE', `Invalid edge.delete payload at rev ${op.revision}.`);
    }
    const existingEdgeIdx = edges.findIndex((e) => e.id === payload.edgeId);
    if (existingEdgeIdx < 0) {
      return vFail('EDGE_NOT_FOUND', `edge.delete target '${payload.edgeId}' not found at rev ${op.revision}.`);
    }
    edges.splice(existingEdgeIdx, 1);
  } else {
    return vFail(
      'UNSUPPORTED_OPERATION_TYPE',
      `Unsupported remote operation type '${op.opType}' at rev ${op.revision}.`,
    );
  }

  const reindexedCells: SharedDocumentCell[] = cells.map((c, idx) =>
    Object.freeze({
      id: c.id,
      type: 'markdown' as const,
      source: c.source,
      order: idx,
    }),
  );

  const dagCheck = validateNotebookEdges(
    notebookIdForDag,
    reindexedCells.map((c) => ({ id: c.id, type: 'markdown' as const, source: c.source, order: c.order })),
    edges.map((e) => ({ id: e.id, kind: e.kind, source: e.source, target: e.target })),
  );
  if (!dagCheck.ok) {
    return vFail('CYCLE_DETECTED', `Operation at rev ${op.revision} creates an invalid dependency graph: ${dagCheck.message}`);
  }

  const nextDoc: SharedNotebookDocument = Object.freeze({
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    cells: Object.freeze(reindexedCells),
    edges: Object.freeze(
      sortEdges(dagCheck.edges).map((e) =>
        Object.freeze({
          id: e.id,
          kind: e.kind,
          source: e.source,
          target: e.target,
        }),
      ),
    ),
  });

  const encoded = encodeCanonicalSnapshotBytes(nextDoc);
  if (encoded.byteLength > CLIENT_SYNC_LIMITS.maxSnapshotBytes) {
    return vFail(
      'SNAPSHOT_TOO_LARGE',
      `Document exceeded 4 MiB UTF-8 limit after replaying rev ${op.revision}.`,
    );
  }

  return vOk(nextDoc);
}

function buildPreviewSnippets(document: SharedNotebookDocument): readonly string[] {
  const snippets: string[] = [];
  for (const cell of document.cells.slice(0, 3)) {
    const trimmed = cell.source.replace(/\s+/g, ' ').trim();
    if (!trimmed) {
      snippets.push('(Empty Markdown cell)');
    } else {
      snippets.push(trimmed.length > 140 ? `${trimmed.slice(0, 137)}…` : trimmed);
    }
  }
  return Object.freeze(snippets);
}

/**
 * Pure deterministic verification + strictly contiguous replay of a verified baseline
 * snapshot and trailing committed operations up to `expectedHeadRevision`.
 */
export async function verifyAndReplayRemoteHistory(args: {
  readonly cloudNotebookId: string;
  readonly snapshot: CloudDocumentSnapshot;
  readonly operations: readonly CommittedCloudOperation[];
  readonly expectedHeadRevision: number;
}): Promise<RemoteVerificationResult<VerifiedRemoteDocument>> {
  const snapCheck = await verifyRemoteSnapshot(args.cloudNotebookId, args.snapshot);
  if (!snapCheck.ok) return snapCheck;

  const snapshotRev = snapCheck.value.revision;
  if (
    !Number.isSafeInteger(args.expectedHeadRevision) ||
    args.expectedHeadRevision < snapshotRev ||
    args.expectedHeadRevision > MAX_POSTGRES_INTEGER_REVISION
  ) {
    return vFail(
      'REVISION_MISMATCH',
      `Expected head revision r${args.expectedHeadRevision} is inconsistent with snapshot r${snapshotRev}.`,
    );
  }

  let doc = snapCheck.value.document;
  let currentRev = snapshotRev;

  for (const op of args.operations) {
    if (op.notebookId.toLowerCase() !== args.cloudNotebookId.toLowerCase()) {
      return vFail(
        'INVALID_IDENTIFIER',
        `Operation at rev ${op.revision} belongs to a different cloud notebook.`,
      );
    }
    const expectedNext = currentRev + 1;
    if (op.revision === currentRev) {
      return vFail('REVISION_DUPLICATE', `Duplicate remote operation at revision r${op.revision}.`);
    }
    if (op.revision < currentRev) {
      return vFail(
        'REVISION_OUT_OF_ORDER',
        `Out-of-order remote operation r${op.revision} after r${currentRev}.`,
      );
    }
    if (op.revision > expectedNext) {
      return vFail(
        'REVISION_GAP',
        `Missing remote operation(s): expected r${expectedNext}, received r${op.revision}.`,
      );
    }
    if (op.opType === 'document.bootstrap') {
      return vFail(
        'UNSUPPORTED_OPERATION_TYPE',
        `Unexpected document.bootstrap operation at trailing revision r${op.revision}.`,
      );
    }

    const applied = applySingleCommittedOperation(doc, op, args.cloudNotebookId);
    if (!applied.ok) return applied;
    doc = applied.value;
    currentRev = op.revision;
  }

  if (currentRev !== args.expectedHeadRevision) {
    return vFail(
      'TRUNCATED_HISTORY',
      `Downloaded remote history ended at r${currentRev}, short of expected head r${args.expectedHeadRevision}.`,
    );
  }

  const finalCheck = validateRemoteSharedDocument(doc, args.cloudNotebookId);
  if (!finalCheck.ok) return finalCheck;
  const finalSha256 = await computeSnapshotSha256Hex(finalCheck.value.document);

  return vOk(
    Object.freeze({
      cloudNotebookId: args.cloudNotebookId.toLowerCase(),
      verifiedRevision: currentRev,
      snapshotRevision: snapshotRev,
      replayedOperationCount: args.operations.length,
      document: finalCheck.value.document,
      canonicalByteSize: finalCheck.value.byteSize,
      finalSha256,
      cellCount: finalCheck.value.document.cells.length,
      edgeCount: finalCheck.value.document.edges.length,
      previewSnippets: buildPreviewSnippets(finalCheck.value.document),
    }),
  );
}

function mapClientErrorToHydrationError(error: CloudDocumentSyncError): CloudHydrationError {
  switch (error.kind) {
    case 'not_found':
      return {
        kind: 'revoked',
        message:
          'Cloud access was revoked or this notebook is no longer available. All existing local notebooks remain untouched.',
      };
    case 'unauthenticated':
      return { kind: 'unauthenticated', message: error.message };
    case 'forbidden':
      return { kind: 'forbidden', message: error.message };
    case 'not_bootstrapped':
      return {
        kind: 'not_bootstrapped',
        message:
          'This cloud notebook currently holds metadata only and has no synced document snapshot to download yet.',
      };
    case 'rate_limited':
      return {
        kind: 'rate_limited',
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      };
    case 'sync_disabled':
    case 'schema_not_ready':
    case 'unavailable':
    case 'network':
    case 'timeout':
      return { kind: 'unavailable', message: error.message };
    default:
      return { kind: 'unavailable', message: error.message };
  }
}

/**
 * Orchestrates explicit manual download + verification of a cloud notebook:
 * 1. `GET /sync/state` (verifies membership + bootstrapped state + initial target head).
 * 2. `GET /sync/snapshot` (verifies canonical SHA-256 + schema before fetching ops).
 * 3. Bounded paginated `GET /ops` up to `targetHead` (detects gaps, duplicates, ordering
 *    faults, and concurrent head changes immediately).
 * 4. Pure deterministic replay via `verifyAndReplayRemoteHistory`.
 * 5. Final `GET /sync/state` head consistency re-check so we never present a stale or
 *    inconsistent download as the latest head.
 *
 * Writes ZERO data to IndexedDB — caller must obtain explicit user confirmation first!
 */
export async function downloadAndVerifyCloudNotebook(args: {
  readonly cloudNotebookId: string;
  readonly title: string;
  readonly clientOptions?: CloudSyncClientOptions;
  readonly maxPages?: number;
  readonly onStageChange?: (stage: CloudHydrationStage) => void;
}): Promise<CloudHydrationResult> {
  const maxPages = args.maxPages ?? MAX_HYDRATION_PAGES;
  args.onStageChange?.('checking');

  const initialStateRes = await getCloudSyncState(args.cloudNotebookId, args.clientOptions);
  if (!initialStateRes.ok) {
    return { ok: false, error: mapClientErrorToHydrationError(initialStateRes.error) };
  }
  const initialState = initialStateRes.state;
  if (!initialState.bootstrapped || initialState.documentHeadRevision < 1) {
    return {
      ok: false,
      error: {
        kind: 'not_bootstrapped',
        message:
          'This cloud notebook currently has metadata only and no synced document snapshot to download yet.',
      },
    };
  }

  const targetHead = initialState.documentHeadRevision;
  args.onStageChange?.('downloading');

  const snapshotRes = await getCloudSnapshot(args.cloudNotebookId, args.clientOptions);
  if (!snapshotRes.ok) {
    return { ok: false, error: mapClientErrorToHydrationError(snapshotRes.error) };
  }
  const snapshot = snapshotRes.snapshot;
  if (snapshot.revision > targetHead) {
    return {
      ok: false,
      error: {
        kind: 'remote_changed',
        previousHeadRevision: targetHead,
        currentHeadRevision: snapshot.revision,
        message: `Cloud notebook updated from r${targetHead} to r${snapshot.revision} during download. Try downloading again for a consistent copy.`,
      },
    };
  }

  // Verify snapshot integrity before requesting trailing operations.
  const preVerifySnap = await verifyRemoteSnapshot(args.cloudNotebookId, snapshot);
  if (!preVerifySnap.ok) {
    return {
      ok: false,
      error: {
        kind: 'verification_failed',
        code: preVerifySnap.code,
        message: preVerifySnap.message,
      },
    };
  }

  const collectedOps: CommittedCloudOperation[] = [];
  let cursor = snapshot.revision;
  let pageCount = 0;

  while (cursor < targetHead) {
    pageCount += 1;
    if (pageCount > maxPages) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'PAGINATION_LIMIT_EXCEEDED',
          message: `Remote operation history exceeded the ${maxPages}-page download limit.`,
        },
      };
    }

    const pageRes = await listCloudOperations(
      args.cloudNotebookId,
      { afterRevision: cursor, limit: HYDRATION_OPS_PAGE_LIMIT },
      args.clientOptions,
    );
    if (!pageRes.ok) {
      return { ok: false, error: mapClientErrorToHydrationError(pageRes.error) };
    }
    if (pageRes.notebookId.toLowerCase() !== args.cloudNotebookId.toLowerCase()) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'INVALID_IDENTIFIER',
          message: 'Operations page notebookId did not match the requested cloud notebook.',
        },
      };
    }
    if (pageRes.documentHeadRevision !== targetHead) {
      return {
        ok: false,
        error: {
          kind: 'remote_changed',
          previousHeadRevision: targetHead,
          currentHeadRevision: pageRes.documentHeadRevision,
          message: `Cloud notebook changed from r${targetHead} to r${pageRes.documentHeadRevision} while downloading operations. Click Download again for a consistent copy.`,
        },
      };
    }
    if (pageRes.operations.length === 0) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'TRUNCATED_HISTORY',
          message: `Remote operation stream ended prematurely at r${cursor} before head r${targetHead}.`,
        },
      };
    }

    for (const op of pageRes.operations) {
      const expected = cursor + 1;
      if (op.revision === cursor) {
        return {
          ok: false,
          error: {
            kind: 'verification_failed',
            code: 'REVISION_DUPLICATE',
            message: `Duplicate remote operation at revision r${op.revision}.`,
          },
        };
      }
      if (op.revision < cursor) {
        return {
          ok: false,
          error: {
            kind: 'verification_failed',
            code: 'REVISION_OUT_OF_ORDER',
            message: `Out-of-order remote operation r${op.revision} after r${cursor}.`,
          },
        };
      }
      if (op.revision > expected) {
        return {
          ok: false,
          error: {
            kind: 'verification_failed',
            code: 'REVISION_GAP',
            message: `Missing remote operation(s): expected r${expected}, received r${op.revision}.`,
          },
        };
      }
      collectedOps.push(op);
      cursor = op.revision;
    }

    if (!pageRes.hasMore && cursor < targetHead) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'TRUNCATED_HISTORY',
          message: `Remote operation stream reported no further pages at r${cursor}, short of head r${targetHead}.`,
        },
      };
    }
  }

  args.onStageChange?.('verifying');

  const replayRes = await verifyAndReplayRemoteHistory({
    cloudNotebookId: args.cloudNotebookId,
    snapshot,
    operations: collectedOps,
    expectedHeadRevision: targetHead,
  });
  if (!replayRes.ok) {
    return {
      ok: false,
      error: {
        kind: 'verification_failed',
        code: replayRes.code,
        message: replayRes.message,
      },
    };
  }

  // Final head-consistency recheck so we never present a download whose remote head moved.
  const confirmStateRes = await getCloudSyncState(args.cloudNotebookId, args.clientOptions);
  if (!confirmStateRes.ok) {
    return { ok: false, error: mapClientErrorToHydrationError(confirmStateRes.error) };
  }
  if (confirmStateRes.state.documentHeadRevision !== targetHead) {
    return {
      ok: false,
      error: {
        kind: 'remote_changed',
        previousHeadRevision: targetHead,
        currentHeadRevision: confirmStateRes.state.documentHeadRevision,
        message: `Cloud notebook advanced from r${targetHead} to r${confirmStateRes.state.documentHeadRevision} before verification completed. Click Download again for a consistent copy.`,
      },
    };
  }

  return {
    ok: true,
    value: Object.freeze({
      cloudNotebookId: args.cloudNotebookId.toLowerCase(),
      title: args.title,
      accessRole: confirmStateRes.state.accessRole,
      isOwner: confirmStateRes.state.isOwner,
      remoteState: confirmStateRes.state,
      verified: replayRes.value,
      verifiedAt: new Date().toISOString(),
    }),
  };
}
