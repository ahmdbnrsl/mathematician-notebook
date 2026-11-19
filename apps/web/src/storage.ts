import {
  createGraph,
  parseEdgeId,
  parseNodeId,
  type GraphEdge,
  type NodeId,
} from './domain/dependencyGraph';
import { nextUntitledTitle } from './notebookTitles';

export type Cell = { id: string; type: 'markdown'; source: string; order: number };
export type PersistedEdgeKind = 'data' | 'reference';
export type PersistedEdge = {
  id: string;
  kind: PersistedEdgeKind;
  source: string;
  target: string;
};
export type NotebookV1 = {
  id: string;
  schema: 1;
  title: string;
  created: string;
  updated: string;
  revision: number;
  cells: Cell[];
};
export type NotebookV2 = {
  id: string;
  schema: 2;
  title: string;
  created: string;
  updated: string;
  revision: number;
  cells: Cell[];
  edges: PersistedEdge[];
};
export type Notebook = NotebookV2;
export type StoredNotebookRecord = NotebookV1 | NotebookV2;
export type SaveNotebookEdgesResult = {
  readonly revision: number;
  readonly updated: string;
  readonly edges: PersistedEdge[];
};

export const STORAGE_LIMITS = Object.freeze({
  edgesPerNotebook: 5000,
});

export class StorageConflictError extends Error {
  readonly conflict = true;
  constructor(message: string) {
    super(message);
    this.name = 'StorageConflictError';
  }
}

const VALID_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  if (actual.length !== keys.length) return false;
  for (let i = 0; i < keys.length; i += 1) {
    if (actual[i] !== keys[i]) return false;
  }
  return true;
}

function isValidIdentifier(value: unknown): value is string {
  return typeof value === 'string' && VALID_ID_PATTERN.test(value);
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortEdges(edges: readonly PersistedEdge[]): PersistedEdge[] {
  return edges
    .map((e) => ({ id: e.id, kind: e.kind, source: e.source, target: e.target }))
    .sort((a, b) => compareIds(a.id, b.id));
}

function isValidEdgeShape(value: unknown): value is PersistedEdge {
  if (!isPlainObject(value)) return false;
  if (!hasExactKeys(value, ['id', 'kind', 'source', 'target'])) return false;
  return (
    isValidIdentifier(value.id) &&
    (value.kind === 'data' || value.kind === 'reference') &&
    isValidIdentifier(value.source) &&
    isValidIdentifier(value.target)
  );
}

export function validateNotebookEdges(
  notebookId: string,
  cells: readonly Cell[],
  edges: unknown,
): { readonly ok: true; readonly edges: PersistedEdge[] } | { readonly ok: false; readonly message: string } {
  if (!Array.isArray(edges)) {
    return { ok: false, message: 'Notebook edges must be an array.' };
  }
  if (edges.length > STORAGE_LIMITS.edgesPerNotebook) {
    return {
      ok: false,
      message: `Notebook edge count exceeds limit (${STORAGE_LIMITS.edgesPerNotebook}).`,
    };
  }

  const reservedIds = new Set<string>([notebookId]);
  for (const cell of cells) {
    reservedIds.add(cell.id);
  }

  const parsedNodes: NodeId[] = [];
  for (const cell of cells) {
    const nodeRes = parseNodeId(cell.id);
    if (!nodeRes.ok) {
      return { ok: false, message: nodeRes.error.message };
    }
    parsedNodes.push(nodeRes.value);
  }

  const normalized: PersistedEdge[] = [];
  const parsedEdges: GraphEdge[] = [];
  for (const raw of edges) {
    if (!isValidEdgeShape(raw)) {
      return { ok: false, message: 'Notebook contains an invalid edge record.' };
    }
    if (reservedIds.has(raw.id)) {
      return { ok: false, message: `Edge ID '${raw.id}' collides with another notebook identifier.` };
    }
    reservedIds.add(raw.id);

    const edgeIdRes = parseEdgeId(raw.id);
    const sourceRes = parseNodeId(raw.source);
    const targetRes = parseNodeId(raw.target);
    if (!edgeIdRes.ok) return { ok: false, message: edgeIdRes.error.message };
    if (!sourceRes.ok) return { ok: false, message: sourceRes.error.message };
    if (!targetRes.ok) return { ok: false, message: targetRes.error.message };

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

  const graphRes = createGraph({
    nodes: parsedNodes,
    edges: parsedEdges,
  });
  if (!graphRes.ok) {
    return { ok: false, message: graphRes.error.message };
  }

  return { ok: true, edges: sortEdges(normalized) };
}

function hasValidBaseNotebookFields(value: unknown): value is NotebookV1 | NotebookV2 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const n = value as Record<string, unknown>;
  if (
    typeof n.id !== 'string' ||
    !n.id ||
    typeof n.title !== 'string' ||
    n.title.length === 0 ||
    typeof n.created !== 'string' ||
    !Number.isFinite(Date.parse(n.created)) ||
    typeof n.updated !== 'string' ||
    !Number.isFinite(Date.parse(n.updated)) ||
    typeof n.revision !== 'number' ||
    !Number.isSafeInteger(n.revision) ||
    n.revision < 0 ||
    !Array.isArray(n.cells)
  ) {
    return false;
  }

  const seenCellIds = new Set<string>();
  for (let i = 0; i < n.cells.length; i += 1) {
    const c = n.cells[i] as Record<string, unknown> | null | undefined;
    if (
      !c ||
      typeof c !== 'object' ||
      typeof c.id !== 'string' ||
      !c.id ||
      c.type !== 'markdown' ||
      typeof c.source !== 'string' ||
      c.order !== i ||
      seenCellIds.has(c.id)
    ) {
      return false;
    }
    seenCellIds.add(c.id);
  }
  return true;
}

function isValidV1(value: unknown): value is NotebookV1 {
  if (!hasValidBaseNotebookFields(value)) return false;
  if (value.schema !== 1) return false;
  return !('edges' in value);
}

function isValidV2(value: unknown): value is NotebookV2 {
  if (!isPlainObject(value) || !hasValidBaseNotebookFields(value)) return false;
  if (value.schema !== 2) return false;
  if (!hasExactKeys(value, ['cells', 'created', 'edges', 'id', 'revision', 'schema', 'title', 'updated'])) {
    return false;
  }
  const n = value as NotebookV2;
  return validateNotebookEdges(n.id, n.cells, n.edges).ok;
}

export function valid(value: unknown): value is StoredNotebookRecord {
  return isValidV1(value) || isValidV2(value);
}

export function normalizeNotebook(record: StoredNotebookRecord): Notebook {
  const cells = record.cells.map((c, order) => ({
    id: c.id,
    type: 'markdown' as const,
    source: c.source,
    order,
  }));
  const edges = record.schema === 2 ? sortEdges(record.edges) : [];
  return {
    id: record.id,
    schema: 2,
    title: record.title,
    created: record.created,
    updated: record.updated,
    revision: record.revision,
    cells,
    edges,
  };
}

export function create(): Notebook {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    schema: 2,
    title: 'Untitled notebook',
    created: now,
    updated: now,
    revision: 0,
    cells: [],
    edges: [],
  };
}

/**
 * New-button creation only. Allocate the title and insert in one serialized transaction.
 * Ordinary saves and imported copies deliberately continue to allow duplicate titles.
 */
export async function saveNewNotebook(input: StoredNotebookRecord): Promise<Notebook> {
  const draft = structuredClone(input);
  if (!valid(draft) || draft.revision !== 0) throw new Error('Invalid new notebook.');
  const normalized = normalizeNotebook(draft);
  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction('notebooks', 'readwrite');
    } catch {
      db.close();
      reject(new Error('Notebook creation unavailable. Your draft remains open.'));
      return;
    }
    const store = tx.objectStore('notebooks');
    let saved: Notebook;
    const scan = store.getAll();
    scan.onsuccess = () => {
      const titles = scan.result.flatMap((value: unknown) =>
        value && typeof value === 'object' && 'title' in value && typeof value.title === 'string'
          ? [value.title]
          : [],
      );
      saved = {
        ...normalized,
        schema: 2,
        title: nextUntitledTitle(titles),
        revision: 1,
        updated: new Date().toISOString(),
      };
      // Never overwrite an existing ID, even if its title differs.
      try {
        store.add(saved);
      } catch {
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(saved);
    };
    tx.onabort = () => {
      db.close();
      reject(new Error('Notebook creation failed. Your draft remains open.'));
    };
    tx.onerror = () => {};
  });
}

/** Atomic insert-only batch: add (never put) prevents overwriting concurrent data. */
export async function insertCopies(input: StoredNotebookRecord[]): Promise<Notebook[]> {
  const copies = structuredClone(input);
  if (!copies.every((n) => valid(n) && n.revision === 0)) {
    throw new Error('Invalid import copies.');
  }
  const saved = copies.map((n) => ({
    ...normalizeNotebook(n),
    schema: 2 as const,
    revision: 1,
  }));
  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction('notebooks', 'readwrite');
    } catch {
      db.close();
      reject(new Error('Import transaction unavailable.'));
      return;
    }
    tx.oncomplete = () => {
      db.close();
      resolve(saved);
    };
    tx.onabort = () => {
      db.close();
      reject(new Error('Import transaction aborted; no copies committed.'));
    };
    tx.onerror = () => {};
    try {
      for (const n of saved) tx.objectStore('notebooks').add(n);
    } catch {
      tx.abort();
    }
  });
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('research-notebooks', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('notebooks', { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('Storage upgrade blocked. Close other notebook tabs.'));
  });
}

export async function list(): Promise<{ notebooks: Notebook[]; invalid: number }> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('notebooks');
    const r = tx.objectStore('notebooks').getAll();
    tx.oncomplete = () => {
      db.close();
      const raw = r.result as unknown[];
      const notebooks: Notebook[] = [];
      let invalid = 0;
      for (const item of raw) {
        if (valid(item)) {
          notebooks.push(normalizeNotebook(item));
        } else {
          invalid += 1;
        }
      }
      notebooks.sort((a, b) => b.updated.localeCompare(a.updated));
      resolve({ notebooks, invalid });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function save(n: StoredNotebookRecord): Promise<Notebook> {
  const input = structuredClone(n);
  if (!valid(input)) {
    throw new Error('Notebook data is invalid; your edits have not been saved.');
  }
  const normalized = normalizeNotebook(input);
  const edgeCheck = validateNotebookEdges(normalized.id, normalized.cells, normalized.edges);
  if (!edgeCheck.ok) {
    throw new Error(`Notebook dependencies are invalid: ${edgeCheck.message}`);
  }
  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction('notebooks', 'readwrite');
    } catch {
      db.close();
      reject(new Error('Storage write failed. Your edits remain open.'));
      return;
    }
    const store = tx.objectStore('notebooks');
    let failure: Error = new Error('Storage write failed. Your edits remain open.');
    let next: Notebook;
    const r = store.get(normalized.id);
    r.onsuccess = () => {
      const old: unknown = r.result;
      if (
        (old !== undefined && (!valid(old) || old.revision !== normalized.revision)) ||
        (old === undefined && normalized.revision !== 0)
      ) {
        failure = new StorageConflictError(
          'Another tab changed this notebook. Your edits remain open. Copy them before reopening the saved version.',
        );
        tx.abort();
        return;
      }
      next = {
        ...normalized,
        schema: 2,
        edges: edgeCheck.edges,
        revision: normalized.revision + 1,
        updated: new Date().toISOString(),
      };
      try {
        store.put(next);
      } catch {
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(next);
    };
    tx.onabort = () => {
      db.close();
      reject(failure);
    };
    tx.onerror = () => {};
  });
}

function edgeKey(edge: PersistedEdge): string {
  return `${edge.id}\u0000${edge.kind}\u0000${edge.source}\u0000${edge.target}`;
}

/**
 * Atomically persists dependency/reference edges for an already-saved notebook
 * without modifying or committing unsaved title or Markdown cell drafts.
 *
 * Rejects on revision conflicts, invalid graphs, or any newly introduced edge
 * referencing cell IDs not present in the stored notebook's committed cells.
 */
export async function saveNotebookEdges(
  notebookId: string,
  expectedRevision: number,
  nextEdges: readonly PersistedEdge[],
): Promise<SaveNotebookEdgesResult> {
  if (!notebookId || typeof notebookId !== 'string') {
    throw new Error('Invalid notebook identifier for edge save.');
  }
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new Error('Save the notebook before persisting dependency links independently.');
  }
  if (!Array.isArray(nextEdges) || nextEdges.length > STORAGE_LIMITS.edgesPerNotebook) {
    throw new Error('Dependency edge list is invalid or exceeds storage limits.');
  }
  const clonedEdges = structuredClone([...nextEdges]);
  for (const edge of clonedEdges) {
    if (!isValidEdgeShape(edge)) {
      throw new Error('Invalid dependency edge shape; links were not saved.');
    }
  }

  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction('notebooks', 'readwrite');
    } catch {
      db.close();
      reject(new Error('Storage write unavailable. Your dependency edits remain open.'));
      return;
    }
    const store = tx.objectStore('notebooks');
    let failure: Error = new Error('Dependency save failed. Your edits remain open.');
    let saved: Notebook;
    const r = store.get(notebookId);
    r.onsuccess = () => {
      const old: unknown = r.result;
      if (old === undefined || !valid(old) || old.revision !== expectedRevision) {
        failure = new StorageConflictError(
          'Another tab changed this notebook. Your dependency edits remain open; reload or copy your changes before retrying.',
        );
        tx.abort();
        return;
      }

      const stored = normalizeNotebook(old);
      const validation = validateNotebookEdges(stored.id, stored.cells, clonedEdges);
      if (!validation.ok) {
        failure = new Error(`Invalid dependency graph: ${validation.message}`);
        tx.abort();
        return;
      }

      // Guard against writing brand-new edges referencing unsaved/missing cells.
      // Retained edges that already existed in stored.edges remain valid (e.g. missing-parent diagnostics).
      const storedCellIds = new Set(stored.cells.map((c) => c.id));
      const existingEdgeKeys = new Set(stored.edges.map(edgeKey));
      for (const edge of validation.edges) {
        if (existingEdgeKeys.has(edgeKey(edge))) continue;
        if (!storedCellIds.has(edge.source) || !storedCellIds.has(edge.target)) {
          failure = new Error(
            'Cannot save a link referencing an unsaved cell independently. Save the notebook to commit cells and links together.',
          );
          tx.abort();
          return;
        }
      }

      saved = {
        ...stored,
        schema: 2,
        edges: validation.edges,
        revision: stored.revision + 1,
        updated: new Date().toISOString(),
      };
      try {
        store.put(saved);
      } catch {
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve({
        revision: saved.revision,
        updated: saved.updated,
        edges: saved.edges,
      });
    };
    tx.onabort = () => {
      db.close();
      reject(failure);
    };
    tx.onerror = () => {};
  });
}
