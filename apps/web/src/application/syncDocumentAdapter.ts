/**
 * CLOUD-01B — Deterministic Browser Adapter between Local NotebookV2 and CLOUD-01A Shared Documents.
 *
 * Parity contract with `apps/server/src/lib/syncDocumentEngine.ts`:
 * - `canonicalizeSharedDocument()` produces the exact sorted-key JSON string (`cells`, `edges`, `schemaVersion`).
 * - `encodeCanonicalSnapshotBytes()` encodes canonical JSON using UTF-8 `TextEncoder`.
 * - `computeSnapshotSha256Hex()` computes the lowercase 64-char SHA-256 hex digest over those exact UTF-8 bytes.
 * - `encodeOperationBatchBytes()` encodes `{ baseRevision, operations, protocolVersion, schemaVersion }` in UTF-8.
 * - Enforces owner-ratified limits (`DEC-023` / `OQ-SYNC-02..04`):
 *   - 4 MiB (`4,194,304` UTF-8 B) snapshot ceiling
 *   - 256 KiB (`262,144` UTF-8 B) operation batch ceiling
 *   - 100 operations per batch ceiling
 *   - PostgreSQL `INTEGER` revision ceiling (`2,147,483,647`)
 *   - Zero `notebook.meta_update` operations (title updates remain PATCH-only)
 *   - Zero execution outputs, runtime state, ownership/membership, or credentials.
 */

import {
  CELL_KIND_CAPABILITIES,
  inspectNotebookCellKinds,
  type CellKind,
} from '../domain/notebookCells';
import type { AnyStoredNotebookRecord } from '../domain/notebookSchema';
import { sortEdges, validateNotebookEdges, type Notebook } from '../storage';

export const SYNC_PROTOCOL_VERSION = 1 as const;
export const SYNC_DOCUMENT_SCHEMA_VERSION = 2 as const;
export const MAX_POSTGRES_INTEGER_REVISION = 2_147_483_647 as const;

export const CLIENT_SYNC_LIMITS = Object.freeze({
  maxSnapshotBytes: 4 * 1024 * 1024, // 4,194,304 UTF-8 bytes
  maxOperationBatchBytes: 256 * 1024, // 262,144 UTF-8 bytes
  maxOperationsPerBatch: 100,
  maxCellsPerNotebook: 1_000,
  maxEdgesPerNotebook: 5_000,
  maxCellSourceLength: 100_000,
});

const LOCAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CLIENT_OP_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const UTF8_ENCODER = new TextEncoder();

export interface SharedDocumentCell {
  readonly id: string;
  readonly type: 'markdown';
  readonly source: string;
  readonly order: number;
}

export interface SharedDocumentEdge {
  readonly id: string;
  readonly kind: 'data' | 'reference';
  readonly source: string;
  readonly target: string;
}

export interface SharedNotebookDocument {
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly cells: readonly SharedDocumentCell[];
  readonly edges: readonly SharedDocumentEdge[];
}

export type ClientDocumentOperation =
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'cell.upsert';
      payload: Readonly<{
        cellId: string;
        cellType: 'markdown';
        source: string;
        insertAfterCellId?: string | null;
      }>;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'cell.delete';
      payload: Readonly<{ cellId: string }>;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'cell.reorder';
      payload: Readonly<{ orderedCellIds: readonly string[] }>;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'edge.upsert';
      payload: Readonly<{
        edgeId: string;
        kind: 'data' | 'reference';
        sourceCellId: string;
        targetCellId: string;
      }>;
    }>
  | Readonly<{
      protocolVersion: typeof SYNC_PROTOCOL_VERSION;
      schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
      clientOpId: string;
      opType: 'edge.delete';
      payload: Readonly<{ edgeId: string }>;
    }>;

export interface BootstrapSnapshotEnvelope {
  readonly protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly clientOpId: string;
  readonly opType: 'document.bootstrap';
  readonly document: SharedNotebookDocument;
  readonly contentSha256: string;
}

export interface OperationPushBatch {
  readonly protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly baseRevision: number;
  readonly operations: readonly ClientDocumentOperation[];
  readonly encodedByteLength: number;
}

export type AdapterErrorCode =
  | 'INVALID_DOCUMENT'
  | 'UNSUPPORTED_CELL_KINDS'
  | 'SNAPSHOT_TOO_LARGE'
  | 'OPERATION_BATCH_TOO_LARGE'
  | 'REVISION_OVERFLOW'
  | 'INVALID_IDENTIFIER';

export type CloudSyncCompatibilityResult =
  | Readonly<{ compatible: true; schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION }>
  | Readonly<{
      compatible: false;
      code: 'UNSUPPORTED_CELL_KINDS';
      unsupportedKinds: readonly CellKind[];
      message: string;
    }>;

/**
 * Explicit compatibility gate for CLOUD-01A/01B Markdown-only synchronization.
 * Refuses any notebook containing Plot, Python, or Lean cells rather than silently
 * dropping cells or claiming partial synchronization.
 */
export function evaluateCloudSyncCompatibility(
  notebook: Pick<AnyStoredNotebookRecord, 'cells'>,
): CloudSyncCompatibilityResult {
  const summary = inspectNotebookCellKinds(notebook.cells);
  if (summary.isMarkdownOnly) {
    return Object.freeze({
      compatible: true as const,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    });
  }
  const labels =
    summary.nonMarkdownKinds.length > 0
      ? summary.nonMarkdownKinds.map((kind) => CELL_KIND_CAPABILITIES[kind].label).join(', ')
      : 'unsupported non-Markdown';
  return Object.freeze({
    compatible: false as const,
    code: 'UNSUPPORTED_CELL_KINDS' as const,
    unsupportedKinds: summary.nonMarkdownKinds,
    message: `Cloud synchronization (protocol v1 / schema v2) currently supports Markdown-only notebooks. This notebook contains ${labels} cells and cannot be synced without source loss; your local cells and existing cloud link remain preserved.`,
  });
}

export type AdapterResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; code: AdapterErrorCode; message: string }>;

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function generateStableClientOpId(prefix = 'op'): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}

export function canonicalizeSharedDocument(document: SharedNotebookDocument): string {
  const sortedEdges = [...document.edges]
    .map((edge) => ({
      id: edge.id,
      kind: edge.kind,
      source: edge.source,
      target: edge.target,
    }))
    .sort((a, b) => compareIds(a.id, b.id));

  const canonicalPayload = {
    cells: document.cells.map((cell, index) => ({
      id: cell.id,
      order: index,
      source: cell.source,
      type: cell.type,
    })),
    edges: sortedEdges,
    schemaVersion: document.schemaVersion,
  };
  return JSON.stringify(canonicalPayload);
}

export function encodeCanonicalSnapshotBytes(document: SharedNotebookDocument): Uint8Array {
  return UTF8_ENCODER.encode(canonicalizeSharedDocument(document));
}

export async function computeSnapshotSha256Hex(document: SharedNotebookDocument): Promise<string> {
  const bytes = encodeCanonicalSnapshotBytes(document);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * Converts a local `NotebookV2` into the strict CLOUD-01A `SharedNotebookDocument`,
 * enforcing all structural, identifier, DAG, cell-source, and 4 MiB UTF-8 limits.
 * Never mutates the input local notebook.
 */
export function convertLocalNotebookToSharedDocument(
  notebook: AnyStoredNotebookRecord,
): AdapterResult<{ readonly document: SharedNotebookDocument; readonly byteSize: number }> {
  const compat = evaluateCloudSyncCompatibility(notebook);
  if (!compat.compatible) {
    return {
      ok: false,
      code: compat.code,
      message: compat.message,
    };
  }
  const edgesList = notebook.schema === 1 ? [] : notebook.edges;
  if (!LOCAL_ID_PATTERN.test(notebook.id)) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      message: 'Local notebook identifier is not compatible with cloud sync.',
    };
  }
  if (notebook.cells.length > CLIENT_SYNC_LIMITS.maxCellsPerNotebook) {
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: `Notebook exceeds the ${CLIENT_SYNC_LIMITS.maxCellsPerNotebook}-cell sync limit.`,
    };
  }
  if (edgesList.length > CLIENT_SYNC_LIMITS.maxEdgesPerNotebook) {
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: `Notebook exceeds the ${CLIENT_SYNC_LIMITS.maxEdgesPerNotebook}-edge sync limit.`,
    };
  }

  const seenCellIds = new Set<string>();
  const cells: SharedDocumentCell[] = [];
  for (let i = 0; i < notebook.cells.length; i += 1) {
    const cell = notebook.cells[i];
    if (!LOCAL_ID_PATTERN.test(cell.id) || seenCellIds.has(cell.id)) {
      return {
        ok: false,
        code: 'INVALID_DOCUMENT',
        message: 'Notebook contains an invalid or duplicate cell identifier.',
      };
    }
    if (cell.type !== 'markdown') {
      return {
        ok: false,
        code: 'UNSUPPORTED_CELL_KINDS',
        message: 'Only Markdown cells are supported for cloud document synchronization.',
      };
    }
    if (cell.source.length > CLIENT_SYNC_LIMITS.maxCellSourceLength) {
      return {
        ok: false,
        code: 'INVALID_DOCUMENT',
        message: `Cell ${i + 1} exceeds the ${CLIENT_SYNC_LIMITS.maxCellSourceLength}-character limit.`,
      };
    }
    seenCellIds.add(cell.id);
    cells.push(
      Object.freeze({
        id: cell.id,
        type: 'markdown' as const,
        source: cell.source,
        order: i,
      }),
    );
  }

  const edgeValidation = validateNotebookEdges(notebook.id, notebook.cells, edgesList);
  if (!edgeValidation.ok) {
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: `Dependency graph is not valid for sync: ${edgeValidation.message}`,
    };
  }

  const edges: SharedDocumentEdge[] = sortEdges(edgeValidation.edges).map((edge) =>
    Object.freeze({
      id: edge.id,
      kind: edge.kind,
      source: edge.source,
      target: edge.target,
    }),
  );

  const document: SharedNotebookDocument = Object.freeze({
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    cells: Object.freeze(cells),
    edges: Object.freeze(edges),
  });

  const encoded = encodeCanonicalSnapshotBytes(document);
  if (encoded.byteLength > CLIENT_SYNC_LIMITS.maxSnapshotBytes) {
    return {
      ok: false,
      code: 'SNAPSHOT_TOO_LARGE',
      message: `Notebook snapshot (${formatByteSize(encoded.byteLength)}) exceeds the 4 MiB cloud sync limit.`,
    };
  }

  return {
    ok: true,
    value: Object.freeze({ document, byteSize: encoded.byteLength }),
  };
}

export async function buildBootstrapSnapshotEnvelope(
  notebook: AnyStoredNotebookRecord,
  clientOpId: string,
): Promise<AdapterResult<{ readonly envelope: BootstrapSnapshotEnvelope; readonly byteSize: number }>> {
  if (!CLIENT_OP_ID_PATTERN.test(clientOpId)) {
    return {
      ok: false,
      code: 'INVALID_IDENTIFIER',
      message: 'Invalid bootstrap clientOpId.',
    };
  }
  const converted = convertLocalNotebookToSharedDocument(notebook);
  if (!converted.ok) return converted;

  const contentSha256 = await computeSnapshotSha256Hex(converted.value.document);
  return {
    ok: true,
    value: Object.freeze({
      envelope: Object.freeze({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
        clientOpId,
        opType: 'document.bootstrap' as const,
        document: converted.value.document,
        contentSha256,
      }),
      byteSize: converted.value.byteSize,
    }),
  };
}

/**
 * Deterministically computes the ordered `CLOUD-01A` document operations that transform
 * `previous` into `next`.
 *
 * Guarantees:
 * - Title-only changes emit `[]` (strictly honors `OQ-SYNC-04`: never emits `notebook.meta_update`).
 * - Operations are ordered so server replay succeeds cleanly:
 *   1. `cell.upsert` for newly inserted cells (with `insertAfterCellId`) and edited cells.
 *   2. `edge.delete` for edges removed or replaced.
 *   3. `edge.upsert` for edges added (all newly inserted cells exist first).
 *   4. `cell.delete` for deleted cells (retaining any surviving missing-parent/broken edges per DEC-005).
 *   5. `cell.reorder` if resulting cell order still differs from `next.cells`.
 */
export function diffNotebooksToDocumentOperations(
  previous: Notebook,
  next: Notebook,
  createClientOpId: () => string = () => generateStableClientOpId('op'),
): readonly ClientDocumentOperation[] {
  const prevCompat = evaluateCloudSyncCompatibility(previous);
  if (!prevCompat.compatible) {
    throw new Error(prevCompat.message);
  }
  const nextCompat = evaluateCloudSyncCompatibility(next);
  if (!nextCompat.compatible) {
    throw new Error(nextCompat.message);
  }
  const ops: ClientDocumentOperation[] = [];
  const prevCellById = new Map(previous.cells.map((c) => [c.id, c]));
  const nextCellById = new Map(next.cells.map((c) => [c.id, c]));

  // Track simulated order as operations are emitted so we know whether cell.reorder is needed.
  const simulatedIds: string[] = previous.cells.map((c) => c.id);

  // 1. Insert new cells & update modified cells.
  for (let i = 0; i < next.cells.length; i += 1) {
    const cell = next.cells[i];
    const existing = prevCellById.get(cell.id);
    if (!existing) {
      let anchor: string | null = null;
      for (let j = i - 1; j >= 0; j -= 1) {
        const candidateId = next.cells[j].id;
        if (simulatedIds.includes(candidateId)) {
          anchor = candidateId;
          break;
        }
      }
      ops.push(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: createClientOpId(),
          opType: 'cell.upsert' as const,
          payload: Object.freeze({
            cellId: cell.id,
            cellType: 'markdown' as const,
            source: cell.source,
            insertAfterCellId: anchor,
          }),
        }),
      );
      if (anchor === null) {
        simulatedIds.unshift(cell.id);
      } else {
        const idx = simulatedIds.indexOf(anchor);
        simulatedIds.splice(idx + 1, 0, cell.id);
      }
    } else if (existing.source !== cell.source) {
      ops.push(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: createClientOpId(),
          opType: 'cell.upsert' as const,
          payload: Object.freeze({
            cellId: cell.id,
            cellType: 'markdown' as const,
            source: cell.source,
          }),
        }),
      );
    }
  }

  // 2 & 3. Compute edge deletions and insertions deterministically sorted by edge ID.
  const prevEdgesSorted = sortEdges(previous.edges);
  const nextEdgesSorted = sortEdges(next.edges);
  const prevEdgeById = new Map(prevEdgesSorted.map((e) => [e.id, e]));
  const nextEdgeById = new Map(nextEdgesSorted.map((e) => [e.id, e]));

  for (const prevEdge of prevEdgesSorted) {
    const matchingNext = nextEdgeById.get(prevEdge.id);
    if (
      !matchingNext ||
      matchingNext.kind !== prevEdge.kind ||
      matchingNext.source !== prevEdge.source ||
      matchingNext.target !== prevEdge.target
    ) {
      ops.push(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: createClientOpId(),
          opType: 'edge.delete' as const,
          payload: Object.freeze({ edgeId: prevEdge.id }),
        }),
      );
    }
  }

  for (const nextEdge of nextEdgesSorted) {
    const matchingPrev = prevEdgeById.get(nextEdge.id);
    if (
      !matchingPrev ||
      matchingPrev.kind !== nextEdge.kind ||
      matchingPrev.source !== nextEdge.source ||
      matchingPrev.target !== nextEdge.target
    ) {
      ops.push(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: createClientOpId(),
          opType: 'edge.upsert' as const,
          payload: Object.freeze({
            edgeId: nextEdge.id,
            kind: nextEdge.kind,
            sourceCellId: nextEdge.source,
            targetCellId: nextEdge.target,
          }),
        }),
      );
    }
  }

  // 4. Delete removed cells (retaining any surviving missing-parent/broken edges automatically).
  for (const prevCell of previous.cells) {
    if (!nextCellById.has(prevCell.id)) {
      ops.push(
        Object.freeze({
          protocolVersion: SYNC_PROTOCOL_VERSION,
          schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          clientOpId: createClientOpId(),
          opType: 'cell.delete' as const,
          payload: Object.freeze({ cellId: prevCell.id }),
        }),
      );
      const idx = simulatedIds.indexOf(prevCell.id);
      if (idx >= 0) simulatedIds.splice(idx, 1);
    }
  }

  // 5. Emit cell.reorder only if the final order differs from next.cells.
  const targetOrder = next.cells.map((c) => c.id);
  const orderMatches =
    simulatedIds.length === targetOrder.length &&
    simulatedIds.every((id, index) => id === targetOrder[index]);
  if (!orderMatches && targetOrder.length > 0) {
    ops.push(
      Object.freeze({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
        clientOpId: createClientOpId(),
        opType: 'cell.reorder' as const,
        payload: Object.freeze({ orderedCellIds: Object.freeze(targetOrder) }),
      }),
    );
  }

  return Object.freeze(ops);
}

/**
 * Exact UTF-8 batch serialization matching `apps/server/src/lib/syncDocumentEngine.ts:encodeOperationBatchBytes`.
 */
export function encodeOperationBatchBytes(batch: {
  readonly protocolVersion: typeof SYNC_PROTOCOL_VERSION;
  readonly schemaVersion: typeof SYNC_DOCUMENT_SCHEMA_VERSION;
  readonly baseRevision: number;
  readonly operations: readonly ClientDocumentOperation[];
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
 * Slices ordered pending operations into the next valid `POST /ops` batch obeying:
 * - 1..100 operations per batch
 * - <= 262,144 UTF-8 bytes
 * - `baseRevision + operations.length <= 2,147,483,647` (PostgreSQL INTEGER ceiling)
 */
export function buildNextOperationPushBatch(
  pendingOperations: readonly ClientDocumentOperation[],
  baseRevision: number,
): AdapterResult<OperationPushBatch> {
  if (
    !Number.isSafeInteger(baseRevision) ||
    baseRevision < 0 ||
    baseRevision > MAX_POSTGRES_INTEGER_REVISION
  ) {
    return {
      ok: false,
      code: 'REVISION_OVERFLOW',
      message: 'Remote document revision exceeds the supported PostgreSQL INTEGER range.',
    };
  }
  if (pendingOperations.length === 0) {
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: 'There are no pending operations to push.',
    };
  }
  if (baseRevision + 1 > MAX_POSTGRES_INTEGER_REVISION) {
    return {
      ok: false,
      code: 'REVISION_OVERFLOW',
      message: `Syncing more operations would exceed the maximum document revision (${MAX_POSTGRES_INTEGER_REVISION}).`,
    };
  }

  const maxAllowedByRevision = Math.min(
    CLIENT_SYNC_LIMITS.maxOperationsPerBatch,
    MAX_POSTGRES_INTEGER_REVISION - baseRevision,
  );
  const selected: ClientDocumentOperation[] = [];
  let lastValidByteLength = 0;

  for (let i = 0; i < pendingOperations.length && selected.length < maxAllowedByRevision; i += 1) {
    const candidate = [...selected, pendingOperations[i]];
    const encoded = encodeOperationBatchBytes({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
      baseRevision,
      operations: candidate,
    });
    if (encoded.byteLength > CLIENT_SYNC_LIMITS.maxOperationBatchBytes) {
      if (selected.length === 0) {
        return {
          ok: false,
          code: 'OPERATION_BATCH_TOO_LARGE',
          message: `A queued operation (${formatByteSize(encoded.byteLength)}) exceeds the 256 KiB cloud sync batch limit.`,
        };
      }
      break;
    }
    selected.push(pendingOperations[i]);
    lastValidByteLength = encoded.byteLength;
  }

  return {
    ok: true,
    value: Object.freeze({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
      baseRevision,
      operations: Object.freeze(selected),
      encodedByteLength: lastValidByteLength,
    }),
  };
}
