import {
  insertCopies,
  list,
  sortEdges,
  valid,
  validateNotebookEdges,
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

export class BackupError extends Error {}

type EnvelopeV2 = {
  format: typeof FORMAT;
  version: 2;
  exportedAt: string;
  notebooks: Notebook[];
};

export type ImportPreview = Readonly<{
  notebooks: number;
  cells: number;
  edges: number;
  titles: readonly string[];
}>;

const prepared = new WeakMap<ImportPreview, Notebook[]>();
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

function records(value: unknown, expectedVersion: 1 | 2): Notebook[] {
  if (!Array.isArray(value) || value.length > BACKUP_LIMITS.notebooks) {
    fail('Backup notebook count exceeds limit.');
  }
  const ids = new Set<string>();
  let totalCells = 0;
  let totalEdges = 0;
  let sourceBytes = 0;
  const projected: Notebook[] = [];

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
      sourceBytes += new TextEncoder().encode(c.source).length;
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

    // Explicit field projection supplies stable serialization and no inherited extras.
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

function bounded(text: string) {
  if (
    text.length > BACKUP_LIMITS.bytes ||
    new TextEncoder().encode(text).length > BACKUP_LIMITS.bytes
  ) {
    fail('Backup exceeds 8 MiB UTF-8 limit.');
  }
}

export async function prepareExport(now = new Date()): Promise<string> {
  try {
    const library = await list();
    if (library.invalid) {
      fail('Export refused: library contains unsupported or malformed records.');
    }
    const notebooks = records(library.notebooks, 2).sort((a, b) =>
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

export function prepareImport(text: string): ImportPreview {
  if (typeof text !== 'string') fail('Backup input must be JSON text.');
  bounded(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('Backup is not valid JSON.');
  }
  shape(parsed, ['format', 'version', 'exportedAt', 'notebooks']);
  if (parsed.format !== FORMAT || (parsed.version !== 1 && parsed.version !== 2)) {
    fail('Unsupported backup format or version.');
  }
  date(parsed.exportedAt);
  const notebooks = records(parsed.notebooks, parsed.version);
  const preview = Object.freeze({
    notebooks: notebooks.length,
    cells: notebooks.reduce((s, n) => s + n.cells.length, 0),
    edges: notebooks.reduce((s, n) => s + n.edges.length, 0),
    titles: Object.freeze(notebooks.map((n) => n.title)),
  });
  prepared.set(preview, notebooks);
  return preview;
}

export async function commitImport(preview: ImportPreview): Promise<readonly Notebook[]> {
  const originals = prepared.get(preview);
  if (!originals || committing.has(preview)) {
    fail('Import preparation is missing, consumed or already committing.');
  }
  committing.add(preview);
  try {
    const now = new Date().toISOString();
    const copies: Notebook[] = originals.map((n) => {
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

      const edges = sortEdges(
        n.edges.map((e) => ({
          id: crypto.randomUUID(),
          kind: e.kind,
          source: remapEndpoint(e.source),
          target: remapEndpoint(e.target),
        })),
      );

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

    records(copies, 2);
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
