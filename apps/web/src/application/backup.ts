import {
  CELL_KIND_CAPABILITIES,
  cloneNormalizedCell,
  inspectNotebookCellKinds,
  type CellKind,
  type NotebookCell,
} from '../domain/notebookCells';
import {
  migrateNotebookToV3,
  validateNotebookV3,
  type AnyStoredNotebookRecord,
  type NotebookV3,
} from '../domain/notebookSchema';
import {
  insertCopies,
  insertMultiCellCopies,
  list,
  listAllStoredNotebooks,
  sortEdges,
  valid,
  validateNotebookEdges,
  type EditableNotebook,
  type Notebook,
  type PersistedEdge,
} from '../storage';

export const BACKUP_LIMITS = Object.freeze({
  bytes: 8 * 1024 * 1024,
  notebooks: 100,
  cells: 1000,
  totalCells: 5000,
  edgesPerNotebook: 5000,
  totalEdges: 25000,
  source: 100000,
  title: 1000,
});

const FORMAT = 'mathematical-research-notebook-backup';

export const BACKUP_V2_FILENAME = 'research-notebooks-backup-v2.json' as const;
export const BACKUP_V3_FILENAME = 'research-notebooks-backup-v3.json' as const;

export class BackupError extends Error {}

type EnvelopeV2 = {
  format: typeof FORMAT;
  version: 2;
  exportedAt: string;
  notebooks: Notebook[];
};

type EnvelopeV3 = {
  format: typeof FORMAT;
  version: 3;
  exportedAt: string;
  notebooks: NotebookV3[];
};

export type CellKindCounts = Readonly<Record<CellKind, number>>;

export type ImportMatchStatus = 'new' | 'exact_duplicate' | 'possible_match';

export type ImportPreviewItem = Readonly<{
  index: number;
  title: string;
  cellCount: number;
  edgeCount: number;
  cellKindCounts: CellKindCounts;
  hasNonMarkdownCells: boolean;
  status: ImportMatchStatus;
  statusReason: string;
  defaultSelected: boolean;
}>;

export type ImportPreview = Readonly<{
  envelopeVersion: 1 | 2 | 3;
  notebooks: number;
  cells: number;
  edges: number;
  hasNonMarkdownCells: boolean;
  cellKindCounts: CellKindCounts;
  titles: readonly string[];
  items: readonly ImportPreviewItem[];
  exactDuplicates: number;
  possibleMatches: number;
}>;

export type CommitImportOptions = {
  readonly selectedIndices?: readonly number[];
};

export type SmartBackupExportResult = Readonly<{
  version: 2 | 3;
  filename: typeof BACKUP_V2_FILENAME | typeof BACKUP_V3_FILENAME;
  text: string;
}>;

type CanonicalFingerprint =
  | { readonly exact: true; readonly key: string; readonly contentKey: string }
  | { readonly exact: false; readonly contentKey: string };

type PreparedImportPayload =
  | { readonly version: 1 | 2; readonly notebooks: Notebook[] }
  | { readonly version: 3; readonly notebooks: NotebookV3[] };

const prepared = new WeakMap<ImportPreview, PreparedImportPayload>();
const committing = new WeakSet<ImportPreview>();

function fail(message: string): never {
  throw new BackupError(message);
}

function shape(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort().join('|') !== [...keys].sort().join('|')
  ) {
    fail('Unsupported backup object fields.');
  }
}

function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    fail('Invalid backup identifier.');
  }
}

function date(value: unknown) {
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) {
    fail('Invalid backup timestamp.');
  }
}

function canonicalCellSignature(cell: NotebookCell): unknown {
  if (cell.type === 'markdown') {
    return ['markdown', cell.source];
  }
  const configEntries = Object.keys(cell.config)
    .sort()
    .map((k) => [k, (cell.config as unknown as Record<string, unknown>)[k]]);
  return [cell.type, cell.source, configEntries];
}

/**
 * Computes a deterministic, ID- and timestamp-independent canonical fingerprint
 * of a notebook's title, ordered cell kinds/sources/configs, live-cell dependency/
 * reference edges, and missing-endpoint equivalence groups.
 */
export function canonicalizeNotebook(notebook: AnyStoredNotebookRecord): CanonicalFingerprint {
  const orderedCells = [...notebook.cells].sort((a, b) => a.order - b.order);
  const liveIndex = new Map<string, number>();
  const cellSignatures: unknown[] = [];
  for (let i = 0; i < orderedCells.length; i += 1) {
    liveIndex.set(orderedCells[i].id, i);
    cellSignatures.push(canonicalCellSignature(orderedCells[i]));
  }

  const contentKey = JSON.stringify([notebook.title, cellSignatures]);
  const liveEdges: string[] = [];
  const missingGroups = new Map<string, string[]>();
  const notebookEdges = notebook.schema === 1 ? [] : notebook.edges;

  for (const edge of notebookEdges) {
    const srcIdx = liveIndex.get(edge.source);
    const tgtIdx = liveIndex.get(edge.target);

    if (srcIdx !== undefined && tgtIdx !== undefined) {
      liveEdges.push(`${edge.kind}:L${srcIdx}->L${tgtIdx}`);
    } else if (srcIdx === undefined && tgtIdx !== undefined) {
      const listForMissing = missingGroups.get(edge.source) ?? [];
      listForMissing.push(`out:${edge.kind}:L${tgtIdx}`);
      missingGroups.set(edge.source, listForMissing);
    } else if (srcIdx !== undefined && tgtIdx === undefined) {
      const listForMissing = missingGroups.get(edge.target) ?? [];
      listForMissing.push(`in:${edge.kind}:L${srcIdx}`);
      missingGroups.set(edge.target, listForMissing);
    } else {
      return { exact: false, contentKey };
    }
  }

  liveEdges.sort();
  const missingSignatures = [...missingGroups.values()]
    .map((incidents) => incidents.sort().join('|'))
    .sort();

  const key = JSON.stringify([notebook.title, cellSignatures, liveEdges, missingSignatures]);
  return { exact: true, key, contentKey };
}

function classifyCandidate(
  candidate: AnyStoredNotebookRecord,
  existingByExactKey: ReadonlySet<string>,
  existingByTitle: ReadonlySet<string>,
  existingByContentKey: ReadonlySet<string>,
): { readonly status: ImportMatchStatus; readonly reason: string; readonly defaultSelected: boolean } {
  const fp = canonicalizeNotebook(candidate);
  if (fp.exact && existingByExactKey.has(fp.key)) {
    return {
      status: 'exact_duplicate',
      reason: 'Identical notebook already exists in your library. Skipped by default; select to import an extra copy.',
      defaultSelected: false,
    };
  }
  if (!fp.exact && existingByContentKey.has(fp.contentKey)) {
    return {
      status: 'possible_match',
      reason: 'Matches an existing notebook title and cells, but exact graph equivalence could not be confirmed.',
      defaultSelected: true,
    };
  }
  if (existingByTitle.has(candidate.title)) {
    return {
      status: 'possible_match',
      reason: 'Same title as an existing notebook, with different cells or relationships. Will import as a separate copy if selected.',
      defaultSelected: true,
    };
  }
  return {
    status: 'new',
    reason: 'New notebook copy.',
    defaultSelected: true,
  };
}

function recordsV1V2(value: unknown, expectedVersion: 1 | 2): Notebook[] {
  if (!Array.isArray(value) || value.length > BACKUP_LIMITS.notebooks) {
    fail('Backup notebook count exceeds limit.');
  }
  const ids = new Set<string>();
  let totalCells = 0;
  let totalEdges = 0;
  let sourceBytes = 0;
  const projected: Notebook[] = [];
  const encoder = new TextEncoder();

  for (const n of value) {
    const requiredKeys =
      expectedVersion === 1
        ? ['id', 'schema', 'title', 'created', 'updated', 'revision', 'cells']
        : ['id', 'schema', 'title', 'created', 'updated', 'revision', 'cells', 'edges'];
    shape(n, requiredKeys);
    id(n.id);
    if (ids.has(n.id)) fail('Duplicate backup identifier.');
    ids.add(n.id);
    if (n.schema !== expectedVersion) {
      fail('Unsupported notebook schema version for this backup envelope.');
    }
    date(n.created);
    date(n.updated);
    if (
      typeof n.title !== 'string' ||
      !n.title.length ||
      n.title.length > BACKUP_LIMITS.title ||
      !Array.isArray(n.cells) ||
      n.cells.length > BACKUP_LIMITS.cells
    ) {
      fail('Invalid notebook title or cell count.');
    }
    totalCells += n.cells.length;
    if (totalCells > BACKUP_LIMITS.totalCells) {
      fail('Backup total cell count exceeds limit.');
    }
    for (const c of n.cells) {
      shape(c, ['id', 'type', 'source', 'order']);
      id(c.id);
      if (ids.has(c.id)) fail('Duplicate backup identifier.');
      ids.add(c.id);
      if (typeof c.source !== 'string' || c.source.length > BACKUP_LIMITS.source) {
        fail('Invalid or oversized Markdown source.');
      }
      sourceBytes += encoder.encode(c.source).length;
      if (sourceBytes > BACKUP_LIMITS.bytes) {
        fail('Backup source exceeds 8 MiB UTF-8 limit.');
      }
    }

    let normalizedEdges: PersistedEdge[] = [];
    if (expectedVersion === 2) {
      if (!Array.isArray(n.edges) || n.edges.length > BACKUP_LIMITS.edgesPerNotebook) {
        fail('Invalid notebook edge list or edge count exceeds limit.');
      }
      totalEdges += n.edges.length;
      if (totalEdges > BACKUP_LIMITS.totalEdges) {
        fail('Backup total edge count exceeds limit.');
      }
      for (const e of n.edges) {
        shape(e, ['id', 'kind', 'source', 'target']);
        id(e.id);
        id(e.source);
        id(e.target);
        if (e.kind !== 'data' && e.kind !== 'reference') {
          fail('Unsupported backup edge kind.');
        }
        if (ids.has(e.id)) fail('Duplicate backup identifier.');
        ids.add(e.id);
      }
      const edgeValidation = validateNotebookEdges(
        n.id,
        n.cells as Notebook['cells'],
        n.edges,
      );
      if (!edgeValidation.ok) {
        fail(`Invalid notebook dependencies in backup: ${edgeValidation.message}`);
      }
      normalizedEdges = edgeValidation.edges;
    }

    if (!valid(n)) {
      fail('Unsupported notebook schema, cell type, revision or ordering.');
    }

    const validRecord = n as Notebook;
    projected.push({
      id: validRecord.id,
      schema: 2,
      title: validRecord.title,
      created: validRecord.created,
      updated: validRecord.updated,
      revision: validRecord.revision,
      cells: validRecord.cells.map((c) => ({
        id: c.id,
        type: 'markdown' as const,
        source: c.source,
        order: c.order,
      })),
      edges: sortEdges(normalizedEdges),
    });
  }

  return projected;
}

function recordsV3(value: unknown): NotebookV3[] {
  if (!Array.isArray(value) || value.length > BACKUP_LIMITS.notebooks) {
    fail('Backup notebook count exceeds limit.');
  }
  const ids = new Set<string>();
  let totalCells = 0;
  let totalEdges = 0;
  let sourceBytes = 0;
  const projected: NotebookV3[] = [];
  const encoder = new TextEncoder();

  for (const raw of value) {
    const checked = validateNotebookV3(raw);
    if (!checked.ok) {
      fail(`Invalid Backup v3 notebook record: ${checked.message}`);
    }
    const nb = checked.value;
    if (nb.title.length > BACKUP_LIMITS.title) {
      fail('Invalid notebook title length in Backup v3.');
    }
    if (ids.has(nb.id)) fail('Duplicate backup identifier.');
    ids.add(nb.id);

    if (nb.cells.length > BACKUP_LIMITS.cells) {
      fail('Notebook cell count exceeds Backup v3 limit.');
    }
    totalCells += nb.cells.length;
    if (totalCells > BACKUP_LIMITS.totalCells) {
      fail('Backup total cell count exceeds limit.');
    }
    for (const c of nb.cells) {
      if (ids.has(c.id)) fail('Duplicate backup identifier.');
      ids.add(c.id);
      if (c.source.length > BACKUP_LIMITS.source) {
        fail('Oversized cell source in Backup v3.');
      }
      sourceBytes += encoder.encode(c.source).length;
      if (sourceBytes > BACKUP_LIMITS.bytes) {
        fail('Backup source exceeds 8 MiB UTF-8 limit.');
      }
    }

    if (nb.edges.length > BACKUP_LIMITS.edgesPerNotebook) {
      fail('Notebook edge count exceeds Backup v3 limit.');
    }
    totalEdges += nb.edges.length;
    if (totalEdges > BACKUP_LIMITS.totalEdges) {
      fail('Backup total edge count exceeds limit.');
    }
    for (const e of nb.edges) {
      if (ids.has(e.id)) fail('Duplicate backup identifier.');
      ids.add(e.id);
    }

    projected.push(migrateNotebookToV3(nb));
  }

  return projected;
}

function bounded(text: string) {
  if (
    text.length > BACKUP_LIMITS.bytes ||
    new TextEncoder().encode(text).length > BACKUP_LIMITS.bytes
  ) {
    fail('Backup exceeds 8 MiB UTF-8 limit.');
  }
}

export type BackupExportCompatibilityResult =
  | Readonly<{ compatible: true; formatVersion: 2 }>
  | Readonly<{
      compatible: false;
      code: 'MIXED_CELL_EXPORT_UNSUPPORTED';
      affectedNotebookIds: readonly string[];
      unsupportedKinds: readonly CellKind[];
      message: string;
    }>;

/**
 * Pure lossless-export compatibility gate for Backup v2 (Markdown-only).
 * Refuses any library containing Plot, Python, or Lean cells rather than
 * silently stripping cells, converting kinds, or exporting a partial backup.
 */
export function evaluateBackupExportCompatibility(
  notebooks: readonly AnyStoredNotebookRecord[],
): BackupExportCompatibilityResult {
  const affectedIds: string[] = [];
  const kindSet = new Set<CellKind>();
  for (const nb of notebooks) {
    const summary = inspectNotebookCellKinds(nb.cells);
    if (!summary.isMarkdownOnly) {
      affectedIds.push(nb.id);
      for (const kind of summary.nonMarkdownKinds) {
        kindSet.add(kind);
      }
    }
  }
  if (affectedIds.length === 0) {
    return Object.freeze({ compatible: true as const, formatVersion: 2 as const });
  }
  const unsupportedKinds = Object.freeze([...kindSet]);
  const labels = unsupportedKinds.map((k) => CELL_KIND_CAPABILITIES[k].label).join(', ');
  return Object.freeze({
    compatible: false as const,
    code: 'MIXED_CELL_EXPORT_UNSUPPORTED' as const,
    affectedNotebookIds: Object.freeze(affectedIds),
    unsupportedKinds,
    message: `Backup v2 export refused: ${affectedIds.length} ${
      affectedIds.length === 1 ? 'notebook contains' : 'notebooks contain'
    } ${labels} cells (schema v3). Backup v2 supports Markdown-only libraries and will not silently drop or convert multi-cell sources.`,
  });
}

/**
 * Exports Markdown-only libraries in Backup v2 format (`version: 2`).
 * Refuses lossy export if any Schema v3 mixed-cell notebook is present;
 * use `prepareExportV3()` or `prepareSmartExport()` for lossless multi-cell backups.
 */
export async function prepareExport(now = new Date()): Promise<string> {
  try {
    const library = await list();
    if (library.multiCellCount > 0) {
      fail(
        `Export refused: library contains ${library.multiCellCount} ${
          library.multiCellCount === 1 ? 'notebook' : 'notebooks'
        } with Plot, Python, or Lean cells (schema v3). Backup v2 supports Markdown-only libraries and will not create a partial or lossy export.`,
      );
    }
    if (library.invalid) {
      fail('Export refused: library contains unsupported or malformed records.');
    }
    const notebooks = recordsV1V2(library.notebooks, 2).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    const envelope: EnvelopeV2 = {
      format: FORMAT,
      version: 2,
      exportedAt: now.toISOString(),
      notebooks,
    };
    const text = JSON.stringify(envelope, null, 2) + '\n';
    bounded(text);
    return text;
  } catch (e) {
    if (e instanceof BackupError) throw e;
    fail('Could not read the complete library for export.');
  }
}

/**
 * Lossless Backup v3 export (`version: 3`, `schema: 3`) preserving all four cell kinds
 * (`markdown`, `plot`, `python`, `lean`), validated configs, cell order, and edges.
 * Never includes cloud credentials, sessions, or execution outputs.
 */
export async function prepareExportV3(now = new Date()): Promise<string> {
  try {
    const library = await listAllStoredNotebooks();
    if (library.invalid > 0) {
      fail('Export refused: library contains unsupported or malformed records.');
    }
    const migrated = library.notebooks.map((nb) => migrateNotebookToV3(nb));
    const notebooks = recordsV3(migrated).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    const envelope: EnvelopeV3 = {
      format: FORMAT,
      version: 3,
      exportedAt: now.toISOString(),
      notebooks,
    };
    const text = JSON.stringify(envelope, null, 2) + '\n';
    bounded(text);
    return text;
  } catch (e) {
    if (e instanceof BackupError) throw e;
    fail('Could not read the complete library for Backup v3 export.');
  }
}

/**
 * Chooses Backup v2 (`research-notebooks-backup-v2.json`) for Markdown-only libraries
 * and lossless Backup v3 (`research-notebooks-backup-v3.json`) whenever any saved notebook
 * contains Plot, Python, or Lean cells, so existing v2 workflows remain unbroken and
 * mixed-cell exports never overwrite a user's v2 filename silently.
 */
export async function prepareSmartExport(now = new Date()): Promise<SmartBackupExportResult> {
  try {
    const library = await listAllStoredNotebooks();
    if (library.invalid > 0) {
      fail('Export refused: library contains unsupported or malformed records.');
    }
    const compat = evaluateBackupExportCompatibility(library.notebooks);
    if (compat.compatible) {
      const text = await prepareExport(now);
      return Object.freeze({
        version: 2 as const,
        filename: BACKUP_V2_FILENAME,
        text,
      });
    }
    const text = await prepareExportV3(now);
    return Object.freeze({
      version: 3 as const,
      filename: BACKUP_V3_FILENAME,
      text,
    });
  } catch (e) {
    if (e instanceof BackupError) throw e;
    fail('Could not read the complete library for export.');
  }
}

export function prepareImport(
  text: string,
  existingNotebooks: readonly AnyStoredNotebookRecord[] = [],
): ImportPreview {
  if (typeof text !== 'string') fail('Backup input must be JSON text.');
  bounded(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('Backup is not valid JSON.');
  }
  shape(parsed, ['format', 'version', 'exportedAt', 'notebooks']);
  if (
    parsed.format !== FORMAT ||
    (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3)
  ) {
    fail('Unsupported backup format or version.');
  }
  date(parsed.exportedAt);

  const envelopeVersion: 1 | 2 | 3 = parsed.version;
  let payload: PreparedImportPayload;
  let candidates: readonly AnyStoredNotebookRecord[];

  if (envelopeVersion === 3) {
    const v3Notebooks = recordsV3(parsed.notebooks);
    payload = { version: 3, notebooks: v3Notebooks };
    candidates = v3Notebooks;
  } else {
    const v2Notebooks = recordsV1V2(parsed.notebooks, envelopeVersion);
    payload = { version: envelopeVersion, notebooks: v2Notebooks };
    candidates = v2Notebooks;
  }

  const existingByExactKey = new Set<string>();
  const existingByTitle = new Set<string>();
  const existingByContentKey = new Set<string>();
  for (const existing of existingNotebooks) {
    existingByTitle.add(existing.title);
    const fp = canonicalizeNotebook(existing);
    existingByContentKey.add(fp.contentKey);
    if (fp.exact) {
      existingByExactKey.add(fp.key);
    }
  }

  const totalKindCounts: Record<CellKind, number> = {
    markdown: 0,
    plot: 0,
    python: 0,
    lean: 0,
  };

  const items: ImportPreviewItem[] = candidates.map((notebook, index) => {
    const classification = classifyCandidate(
      notebook,
      existingByExactKey,
      existingByTitle,
      existingByContentKey,
    );
    const kindSummary = inspectNotebookCellKinds(notebook.cells);
    totalKindCounts.markdown += kindSummary.counts.markdown;
    totalKindCounts.plot += kindSummary.counts.plot;
    totalKindCounts.python += kindSummary.counts.python;
    totalKindCounts.lean += kindSummary.counts.lean;
    const edgeCount = notebook.schema === 1 ? 0 : notebook.edges.length;
    return Object.freeze({
      index,
      title: notebook.title,
      cellCount: notebook.cells.length,
      edgeCount,
      cellKindCounts: kindSummary.counts,
      hasNonMarkdownCells: !kindSummary.isMarkdownOnly,
      status: classification.status,
      statusReason: classification.reason,
      defaultSelected: classification.defaultSelected,
    });
  });

  const preview: ImportPreview = Object.freeze({
    envelopeVersion,
    notebooks: candidates.length,
    cells: candidates.reduce((s, n) => s + n.cells.length, 0),
    edges: candidates.reduce((s, n) => s + (n.schema === 1 ? 0 : n.edges.length), 0),
    hasNonMarkdownCells: items.some((item) => item.hasNonMarkdownCells),
    cellKindCounts: Object.freeze(totalKindCounts),
    titles: Object.freeze(candidates.map((n) => n.title)),
    items: Object.freeze(items),
    exactDuplicates: items.filter((item) => item.status === 'exact_duplicate').length,
    possibleMatches: items.filter((item) => item.status === 'possible_match').length,
  });
  prepared.set(preview, payload);
  return preview;
}

/** Validates a backup JSON string (v1, v2, or v3) and classifies each notebook against all saved local notebooks without writing. */
export async function prepareImportAgainstLibrary(text: string): Promise<ImportPreview> {
  let existing: readonly AnyStoredNotebookRecord[] = [];
  try {
    const library = await listAllStoredNotebooks();
    existing = library.notebooks;
  } catch {
    existing = [];
  }
  return prepareImport(text, existing);
}

function remapEdgesWithFreshIds(
  edges: readonly PersistedEdge[],
  cellIdMap: ReadonlyMap<string, string>,
): PersistedEdge[] {
  const missingIdMap = new Map<string, string>();
  const remapEndpoint = (endpointId: string): string => {
    const mappedLive = cellIdMap.get(endpointId);
    if (mappedLive !== undefined) return mappedLive;
    let mappedMissing = missingIdMap.get(endpointId);
    if (mappedMissing === undefined) {
      mappedMissing = crypto.randomUUID();
      missingIdMap.set(endpointId, mappedMissing);
    }
    return mappedMissing;
  };
  return sortEdges(
    edges.map((e) => ({
      id: crypto.randomUUID(),
      kind: e.kind,
      source: remapEndpoint(e.source),
      target: remapEndpoint(e.target),
    })),
  );
}

export async function commitImport(
  preview: ImportPreview,
  options?: CommitImportOptions,
): Promise<readonly EditableNotebook[]> {
  const payload = prepared.get(preview);
  if (!payload || committing.has(preview)) {
    fail('Import preparation is missing, consumed or already committing.');
  }

  const totalOriginals = payload.notebooks.length;
  let selectedIndices: number[];
  if (options?.selectedIndices === undefined) {
    selectedIndices = Array.from({ length: totalOriginals }, (_, i) => i);
  } else {
    const seen = new Set<number>();
    const chosen: number[] = [];
    for (const index of options.selectedIndices) {
      if (
        typeof index !== 'number' ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= totalOriginals ||
        seen.has(index)
      ) {
        fail('Invalid notebook selection for import.');
      }
      seen.add(index);
      chosen.push(index);
    }
    selectedIndices = chosen;
  }

  if (selectedIndices.length === 0) {
    prepared.delete(preview);
    return Object.freeze([]);
  }

  committing.add(preview);
  try {
    const now = new Date().toISOString();

    if (payload.version === 3) {
      const copies: NotebookV3[] = selectedIndices.map((idx) => {
        const n = payload.notebooks[idx];
        const cellIdMap = new Map<string, string>();
        const cells: NotebookCell[] = n.cells.map((c, order) => {
          const nextCellId = crypto.randomUUID();
          cellIdMap.set(c.id, nextCellId);
          return cloneNormalizedCell({ ...c, id: nextCellId } as NotebookCell, order);
        });
        const edges = remapEdgesWithFreshIds(
          n.edges.map((e) => ({ id: e.id, kind: e.kind, source: e.source, target: e.target })),
          cellIdMap,
        );
        return Object.freeze({
          id: crypto.randomUUID(),
          schema: 3 as const,
          title: n.title,
          created: now,
          updated: now,
          revision: 0,
          cells: Object.freeze(cells),
          edges: Object.freeze(edges),
        });
      });

      recordsV3(copies);
      const saved = await insertMultiCellCopies(copies);
      prepared.delete(preview);
      return saved;
    }

    const copies: Notebook[] = selectedIndices.map((idx) => {
      const n = payload.notebooks[idx];
      const cellIdMap = new Map<string, string>();
      const cells = n.cells.map((c) => {
        const nextCellId = crypto.randomUUID();
        cellIdMap.set(c.id, nextCellId);
        return {
          id: nextCellId,
          type: 'markdown' as const,
          source: c.source,
          order: c.order,
        };
      });
      const edges = remapEdgesWithFreshIds(n.edges, cellIdMap);
      return {
        id: crypto.randomUUID(),
        schema: 2 as const,
        title: n.title,
        created: now,
        updated: now,
        revision: 0,
        cells,
        edges,
      };
    });

    recordsV1V2(copies, 2);
    const saved = await insertCopies(copies);
    prepared.delete(preview);
    return saved;
  } catch (e) {
    if (e instanceof BackupError) throw e;
    fail('Import failed; no copies were committed. Check storage availability or quota and retry.');
  } finally {
    committing.delete(preview);
  }
}
