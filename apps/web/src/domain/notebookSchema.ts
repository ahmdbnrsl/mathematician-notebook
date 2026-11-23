/**
 * CELL-CORE-01A — Pure Local Notebook Record Schema Versioning & Deterministic Migrations.
 *
 * Explicitly separates the four independent version numbers in Sigmath Notebook:
 *   1. IndexedDB Database Version (`3` — `notebooks`, `cloud_links`, `sync_outbox`, `bootstrap_attempts`)
 *   2. Local Notebook Record Schema (`1` = legacy Markdown; `2` = Markdown + edges; `3` = 4-cell union + edges)
 *   3. Backup Envelope Version (`1` / `2` = Markdown-only; `3` = planned multi-cell lossless contract)
 *   4. Cloud Sync Protocol/Document Version (`protocolVersion: 1`, `schemaVersion: 2` = Markdown-only)
 *
 * Guarantees:
 * - Preserves all existing Schema v1 and v2 notebooks without rewriting stored bytes on read.
 * - `migrateNotebookToV3` is deterministic, non-destructive, and strictly idempotent.
 * - `projectNotebookToV2IfMarkdownOnly` refuses any lossy conversion of Plot/Python/Lean cells.
 * - Rejects malformed and unsupported future schemas (`schema >= 4` or `schema <= 0`) cleanly.
 * - Maintains acyclic `'data'` dependencies, cyclic `'reference'` links, and `DEC-005` missing-parent edges.
 */

import {
  createGraph,
  parseEdgeId,
  parseNodeId,
  type GraphEdge,
  type NodeId,
} from './dependencyGraph';
import {
  CELL_DOMAIN_LIMITS,
  LOCAL_IDENTIFIER_PATTERN,
  cloneNormalizedCell,
  hasExactKeys,
  inspectForbiddenKeysTree,
  inspectNotebookCellKinds,
  isPlainObject,
  validateNotebookCell,
  type CellKind,
  type MarkdownCell,
  type NotebookCell,
} from './notebookCells';

export const SIGMATH_STORAGE_VERSIONS = Object.freeze({
  indexedDbVersion: 3 as const,
  notebookRecordSchemas: Object.freeze({
    legacyMarkdownV1: 1 as const,
    markdownWithEdgesV2: 2 as const,
    multiCellWithEdgesV3: 3 as const,
  }),
  backupEnvelopeVersions: Object.freeze({
    supportedImport: Object.freeze([1, 2, 3] as const),
    currentExport: 2 as const,
    multiCellExport: 3 as const,
    plannedMultiCellExport: 3 as const,
  }),
  cloudSync: Object.freeze({
    protocolVersion: 1 as const,
    documentSchemaVersion: 2 as const,
  }),
});

export type NotebookEdgeKind = 'data' | 'reference';

export interface NotebookEdgeRecord {
  readonly id: string;
  readonly kind: NotebookEdgeKind;
  readonly source: string;
  readonly target: string;
}

export interface NotebookRecordV1 {
  readonly id: string;
  readonly schema: 1;
  readonly title: string;
  readonly created: string;
  readonly updated: string;
  readonly revision: number;
  readonly cells: readonly MarkdownCell[];
}

export interface NotebookRecordV2 {
  readonly id: string;
  readonly schema: 2;
  readonly title: string;
  readonly created: string;
  readonly updated: string;
  readonly revision: number;
  readonly cells: readonly MarkdownCell[];
  readonly edges: readonly NotebookEdgeRecord[];
}

export interface NotebookV3 {
  readonly id: string;
  readonly schema: 3;
  readonly title: string;
  readonly created: string;
  readonly updated: string;
  readonly revision: number;
  readonly cells: readonly NotebookCell[];
  readonly edges: readonly NotebookEdgeRecord[];
}

export type AnyStoredNotebookRecord = NotebookRecordV1 | NotebookRecordV2 | NotebookV3;

export type NotebookSchemaErrorCode =
  | 'INVALID_SHAPE'
  | 'FORBIDDEN_FIELD'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'INVALID_IDENTIFIER'
  | 'INVALID_TITLE'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_REVISION'
  | 'DUPLICATE_CELL_ID'
  | 'INVALID_CELL'
  | 'INVALID_EDGES'
  | 'LIMIT_EXCEEDED'
  | 'MIXED_CELL_TYPES_UNSUPPORTED';

export type NotebookSchemaResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{
      ok: false;
      code: NotebookSchemaErrorCode;
      message: string;
      unsupportedKinds?: readonly CellKind[];
    }>;

function ok<T>(value: T): NotebookSchemaResult<T> {
  return Object.freeze({ ok: true as const, value });
}

function fail<T>(
  code: NotebookSchemaErrorCode,
  message: string,
  unsupportedKinds?: readonly CellKind[],
): NotebookSchemaResult<T> {
  return Object.freeze(
    unsupportedKinds
      ? { ok: false as const, code, message, unsupportedKinds: Object.freeze([...unsupportedKinds]) }
      : { ok: false as const, code, message },
  );
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortCanonicalEdges(edges: readonly NotebookEdgeRecord[]): readonly NotebookEdgeRecord[] {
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

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function validateEdgesForMultiCellNotebook(
  notebookId: string,
  cells: readonly NotebookCell[],
  rawEdges: unknown,
): NotebookSchemaResult<readonly NotebookEdgeRecord[]> {
  if (!Array.isArray(rawEdges)) {
    return fail('INVALID_EDGES', 'Notebook edges must be an array.');
  }
  if (rawEdges.length > CELL_DOMAIN_LIMITS.maxEdgesPerNotebook) {
    return fail(
      'LIMIT_EXCEEDED',
      `Notebook edge count exceeds limit (${CELL_DOMAIN_LIMITS.maxEdgesPerNotebook}).`,
    );
  }

  const reservedIds = new Set<string>([notebookId]);
  const parsedNodes: NodeId[] = [];
  for (const cell of cells) {
    reservedIds.add(cell.id);
    const nodeRes = parseNodeId(cell.id);
    if (!nodeRes.ok) {
      return fail('INVALID_IDENTIFIER', nodeRes.error.message);
    }
    parsedNodes.push(nodeRes.value);
  }

  const normalized: NotebookEdgeRecord[] = [];
  const parsedEdges: GraphEdge[] = [];
  for (const raw of rawEdges) {
    const safe = inspectForbiddenKeysTree(raw);
    if (!safe.ok) return fail('FORBIDDEN_FIELD', safe.message);
    if (!isPlainObject(raw) || !hasExactKeys(raw, ['id', 'kind', 'source', 'target'])) {
      return fail('INVALID_EDGES', 'Notebook contains an invalid edge record.');
    }
    if (
      typeof raw.id !== 'string' ||
      !LOCAL_IDENTIFIER_PATTERN.test(raw.id) ||
      (raw.kind !== 'data' && raw.kind !== 'reference') ||
      typeof raw.source !== 'string' ||
      !LOCAL_IDENTIFIER_PATTERN.test(raw.source) ||
      typeof raw.target !== 'string' ||
      !LOCAL_IDENTIFIER_PATTERN.test(raw.target)
    ) {
      return fail('INVALID_EDGES', 'Notebook edge has invalid identifier or kind.');
    }
    if (reservedIds.has(raw.id)) {
      return fail('INVALID_EDGES', `Edge ID '${raw.id}' collides with another notebook identifier.`);
    }
    reservedIds.add(raw.id);

    const edgeIdRes = parseEdgeId(raw.id);
    const sourceRes = parseNodeId(raw.source);
    const targetRes = parseNodeId(raw.target);
    if (!edgeIdRes.ok) return fail('INVALID_EDGES', edgeIdRes.error.message);
    if (!sourceRes.ok) return fail('INVALID_EDGES', sourceRes.error.message);
    if (!targetRes.ok) return fail('INVALID_EDGES', targetRes.error.message);

    normalized.push({
      id: raw.id,
      kind: raw.kind,
      source: raw.source,
      target: raw.target,
    });
    parsedEdges.push({
      id: edgeIdRes.value,
      kind: raw.kind,
      source: sourceRes.value,
      target: targetRes.value,
    });
  }

  const graphRes = createGraph({ nodes: parsedNodes, edges: parsedEdges });
  if (!graphRes.ok) {
    return fail('INVALID_EDGES', graphRes.error.message);
  }
  return ok(sortCanonicalEdges(normalized));
}

function validateCommonMetadata(raw: Record<string, unknown>): NotebookSchemaResult<{
  readonly id: string;
  readonly title: string;
  readonly created: string;
  readonly updated: string;
  readonly revision: number;
}> {
  if (typeof raw.id !== 'string' || !LOCAL_IDENTIFIER_PATTERN.test(raw.id)) {
    return fail('INVALID_IDENTIFIER', 'Notebook id must match ^[A-Za-z0-9_-]{1,128}$.');
  }
  if (
    typeof raw.title !== 'string' ||
    raw.title.length === 0 ||
    raw.title.length > CELL_DOMAIN_LIMITS.maxTitleLength
  ) {
    return fail(
      'INVALID_TITLE',
      `Notebook title must be 1..${CELL_DOMAIN_LIMITS.maxTitleLength} characters.`,
    );
  }
  if (!isValidIsoTimestamp(raw.created) || !isValidIsoTimestamp(raw.updated)) {
    return fail('INVALID_TIMESTAMP', 'Notebook timestamps must be valid ISO-8601 strings.');
  }
  if (
    typeof raw.revision !== 'number' ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision < 0
  ) {
    return fail('INVALID_REVISION', 'Notebook revision must be a non-negative safe integer.');
  }
  return ok({
    id: raw.id,
    title: raw.title,
    created: raw.created,
    updated: raw.updated,
    revision: raw.revision,
  });
}

/**
 * Strictly validates a local `NotebookV3` multi-cell notebook record.
 * Supports all four cell kinds (`markdown`, `plot`, `python`, `lean`) plus
 * directed acyclic `'data'` edges, cyclic `'reference'` edges, and `DEC-005` missing-parent edges.
 */
export function validateNotebookV3(raw: unknown): NotebookSchemaResult<NotebookV3> {
  const safe = inspectForbiddenKeysTree(raw);
  if (!safe.ok) return fail('FORBIDDEN_FIELD', safe.message);
  if (!isPlainObject(raw)) {
    return fail('INVALID_SHAPE', 'Notebook record must be a plain object.');
  }
  if (raw.schema !== 3) {
    return fail(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Expected local notebook schema 3, received '${String(raw.schema)}'.`,
    );
  }
  if (
    !hasExactKeys(raw, [
      'cells',
      'created',
      'edges',
      'id',
      'revision',
      'schema',
      'title',
      'updated',
    ])
  ) {
    return fail('INVALID_SHAPE', 'NotebookV3 record has missing or unexpected fields.');
  }
  const meta = validateCommonMetadata(raw);
  if (!meta.ok) return meta;

  if (!Array.isArray(raw.cells)) {
    return fail('INVALID_SHAPE', 'Notebook cells must be an array.');
  }
  if (raw.cells.length > CELL_DOMAIN_LIMITS.maxCellsPerNotebook) {
    return fail(
      'LIMIT_EXCEEDED',
      `Notebook exceeds the ${CELL_DOMAIN_LIMITS.maxCellsPerNotebook}-cell limit.`,
    );
  }

  const seenCellIds = new Set<string>([meta.value.id]);
  const cells: NotebookCell[] = [];
  for (let i = 0; i < raw.cells.length; i += 1) {
    const cellRes = validateNotebookCell(raw.cells[i], i);
    if (!cellRes.ok) {
      return fail('INVALID_CELL', cellRes.message);
    }
    if (seenCellIds.has(cellRes.value.id)) {
      return fail(
        'DUPLICATE_CELL_ID',
        `Duplicate or colliding cell identifier '${cellRes.value.id}'.`,
      );
    }
    seenCellIds.add(cellRes.value.id);
    cells.push(cellRes.value);
  }

  const edgesRes = validateEdgesForMultiCellNotebook(meta.value.id, cells, raw.edges);
  if (!edgesRes.ok) return edgesRes;

  return ok(
    Object.freeze({
      id: meta.value.id,
      schema: 3 as const,
      title: meta.value.title,
      created: meta.value.created,
      updated: meta.value.updated,
      revision: meta.value.revision,
      cells: Object.freeze(cells),
      edges: edgesRes.value,
    }),
  );
}

export function isValidNotebookV3(value: unknown): value is NotebookV3 {
  return validateNotebookV3(value).ok;
}

/**
 * Validates any supported local notebook schema version (`1`, `2`, or `3`) and
 * cleanly rejects malformed records or unsupported future schemas (`4+`).
 */
export function validateStoredNotebookRecord(
  raw: unknown,
): NotebookSchemaResult<AnyStoredNotebookRecord> {
  const safe = inspectForbiddenKeysTree(raw);
  if (!safe.ok) return fail('FORBIDDEN_FIELD', safe.message);
  if (!isPlainObject(raw)) {
    return fail('INVALID_SHAPE', 'Notebook record must be a plain object.');
  }

  if (raw.schema === 3) {
    return validateNotebookV3(raw);
  }

  if (raw.schema !== 1 && raw.schema !== 2) {
    return fail(
      'UNSUPPORTED_SCHEMA_VERSION',
      `Unsupported local notebook schema version '${String(raw.schema)}'.`,
    );
  }

  const expectedKeys =
    raw.schema === 1
      ? ['cells', 'created', 'id', 'revision', 'schema', 'title', 'updated']
      : ['cells', 'created', 'edges', 'id', 'revision', 'schema', 'title', 'updated'];
  if (!hasExactKeys(raw, expectedKeys)) {
    return fail('INVALID_SHAPE', `NotebookV${raw.schema} record has missing or unexpected fields.`);
  }

  const meta = validateCommonMetadata(raw);
  if (!meta.ok) return meta;

  if (!Array.isArray(raw.cells)) {
    return fail('INVALID_SHAPE', 'Notebook cells must be an array.');
  }
  if (raw.cells.length > CELL_DOMAIN_LIMITS.maxCellsPerNotebook) {
    return fail(
      'LIMIT_EXCEEDED',
      `Notebook exceeds the ${CELL_DOMAIN_LIMITS.maxCellsPerNotebook}-cell limit.`,
    );
  }

  const seenCellIds = new Set<string>([meta.value.id]);
  const cells: MarkdownCell[] = [];
  for (let i = 0; i < raw.cells.length; i += 1) {
    const cellRes = validateNotebookCell(raw.cells[i], i);
    if (!cellRes.ok) return fail('INVALID_CELL', cellRes.message);
    if (cellRes.value.type !== 'markdown') {
      return fail(
        'INVALID_CELL',
        `Schema v${raw.schema} notebooks only permit Markdown cells; upgrade to schema v3 for '${cellRes.value.type}' cells.`,
      );
    }
    if (seenCellIds.has(cellRes.value.id)) {
      return fail('DUPLICATE_CELL_ID', `Duplicate cell identifier '${cellRes.value.id}'.`);
    }
    seenCellIds.add(cellRes.value.id);
    cells.push(cellRes.value);
  }

  if (raw.schema === 1) {
    return ok(
      Object.freeze({
        id: meta.value.id,
        schema: 1 as const,
        title: meta.value.title,
        created: meta.value.created,
        updated: meta.value.updated,
        revision: meta.value.revision,
        cells: Object.freeze(cells),
      }),
    );
  }

  const edgesRes = validateEdgesForMultiCellNotebook(meta.value.id, cells, raw.edges);
  if (!edgesRes.ok) return edgesRes;

  return ok(
    Object.freeze({
      id: meta.value.id,
      schema: 2 as const,
      title: meta.value.title,
      created: meta.value.created,
      updated: meta.value.updated,
      revision: meta.value.revision,
      cells: Object.freeze(cells),
      edges: edgesRes.value,
    }),
  );
}

/**
 * Pure, deterministic, idempotent migration of any validated Schema v1, v2, or v3
 * record into canonical `NotebookV3`. Never mutates the input record.
 */
export function migrateNotebookToV3(record: AnyStoredNotebookRecord): NotebookV3 {
  const cells = Object.freeze(
    record.cells.map((cell, order) => cloneNormalizedCell(cell, order)),
  );
  const edges = record.schema === 1 ? Object.freeze([]) : sortCanonicalEdges(record.edges);
  return Object.freeze({
    id: record.id,
    schema: 3 as const,
    title: record.title,
    created: record.created,
    updated: record.updated,
    revision: record.revision,
    cells,
    edges,
  });
}

/**
 * Projects a validated Schema v1, v2, or v3 notebook into `NotebookRecordV2`
 * ONLY when every cell is `'markdown'`. Refuses lossy conversion when any
 * `plot`, `python`, or `lean` cell is present.
 */
export function projectNotebookToV2IfMarkdownOnly(
  record: AnyStoredNotebookRecord,
): NotebookSchemaResult<NotebookRecordV2> {
  const summary = inspectNotebookCellKinds(record.cells);
  if (!summary.isMarkdownOnly) {
    return fail(
      'MIXED_CELL_TYPES_UNSUPPORTED',
      `Notebook '${record.id}' contains non-Markdown cell kinds (${summary.nonMarkdownKinds.join(', ')}) and cannot be losslessly projected to schema v2.`,
      summary.nonMarkdownKinds,
    );
  }
  const cells: MarkdownCell[] = record.cells.map((cell, order) =>
    Object.freeze({
      id: cell.id,
      type: 'markdown' as const,
      source: cell.source,
      order,
    }),
  );
  const edges = record.schema === 1 ? Object.freeze([]) : sortCanonicalEdges(record.edges);
  return ok(
    Object.freeze({
      id: record.id,
      schema: 2 as const,
      title: record.title,
      created: record.created,
      updated: record.updated,
      revision: record.revision,
      cells: Object.freeze(cells),
      edges,
    }),
  );
}

/** Creates an empty, unpersisted (`revision: 0`) Schema v3 multi-cell notebook draft. */
export function createMultiCellNotebookDraft(args?: {
  readonly id?: string;
  readonly title?: string;
  readonly now?: string;
}): NotebookV3 {
  const now = args?.now ?? new Date().toISOString();
  return Object.freeze({
    id: args?.id ?? crypto.randomUUID(),
    schema: 3 as const,
    title: args?.title ?? 'Untitled notebook',
    created: now,
    updated: now,
    revision: 0,
    cells: Object.freeze([]),
    edges: Object.freeze([]),
  });
}
