import {
  createGraph,
  parseEdgeId,
  parseNodeId,
  type GraphEdge,
  type NodeId,
} from './domain/dependencyGraph';
import {
  CELL_KIND_CAPABILITIES,
  hasNonMarkdownCells,
  inspectNotebookCellKinds,
  type CellKind,
  type NotebookCell,
} from './domain/notebookCells';
import {
  SIGMATH_STORAGE_VERSIONS,
  isValidNotebookV3,
  migrateNotebookToV3,
  projectNotebookToV2IfMarkdownOnly,
  validateNotebookV3,
  validateStoredNotebookRecord,
  type AnyStoredNotebookRecord,
  type NotebookV3,
} from './domain/notebookSchema';
import {
  diffNotebooksToDocumentOperations,
  type SharedNotebookDocument,
} from './application/syncDocumentAdapter';
import { nextUntitledTitle } from './notebookTitles';
import {
  INDEX_BOOTSTRAP_BY_CLOUD_ID,
  INDEX_CLOUD_LINKS_BY_CLOUD_ID,
  INDEX_OUTBOX_BY_NOTEBOOK_SEQ,
  STORE_BOOTSTRAP_ATTEMPTS,
  STORE_CLOUD_LINKS,
  STORE_NOTEBOOKS,
  STORE_SYNC_OUTBOX,
  StorageUpgradeBlockedError,
  UnsupportedStorageVersionError,
  openResearchNotebooksV3,
  transitionCloudLinkOnRevocation,
  validateCloudNotebookLink,
  validateOutboxOperation,
  validatePendingBootstrapAttempt,
  type CloudLinkSyncState,
  type CloudNotebookLink,
  type DormantOperationEnvelope,
  type DormantSyncOpType,
  type OutboxOperationRecord,
  type PendingBootstrapAttempt,
} from './storageSyncPrep';

export {
  CELL_KIND_CAPABILITIES,
  SIGMATH_STORAGE_VERSIONS,
  StorageUpgradeBlockedError,
  UnsupportedStorageVersionError,
  hasNonMarkdownCells,
  inspectNotebookCellKinds,
  isValidNotebookV3,
  migrateNotebookToV3,
  projectNotebookToV2IfMarkdownOnly,
  validateNotebookV3,
  validateStoredNotebookRecord,
  type AnyStoredNotebookRecord,
  type CellKind,
  type CloudLinkSyncState,
  type CloudNotebookLink,
  type DormantOperationEnvelope,
  type DormantSyncOpType,
  type NotebookCell,
  type NotebookV3,
  type OutboxOperationRecord,
  type PendingBootstrapAttempt,
};

export class MixedCellOverwriteError extends Error {
  readonly mixedCellConflict = true;
  constructor(
    message = 'This notebook contains Plot, Python, or Lean cells (schema v3) and cannot be overwritten by the Markdown-only save path. Your stored cells remain intact.',
  ) {
    super(message);
    this.name = 'MixedCellOverwriteError';
  }
}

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
export type EditableNotebook = Notebook | NotebookV3;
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
  cells: readonly { readonly id: string }[],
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

/** Validates any supported local notebook schema record (`1`, `2`, or `3`). */
export function validAnyNotebookRecord(value: unknown): value is AnyStoredNotebookRecord {
  return valid(value) || isValidNotebookV3(value);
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

/**
 * Normalizes any validated local record (`v1`, `v2`, or `v3`) for in-memory editing
 * without modifying stored bytes on disk (`v1` projects to `v2`, `v3` stays `v3`).
 */
export function normalizeEditableNotebook(record: AnyStoredNotebookRecord): EditableNotebook {
  if (record.schema === 3) {
    return migrateNotebookToV3(record);
  }
  return normalizeNotebook({
    ...record,
    cells: record.cells.map((c) => ({ ...c })),
    ...(record.schema === 2
      ? { edges: record.edges.map((e) => ({ ...e })) }
      : {}),
  } as StoredNotebookRecord);
}

/** Atomic insert-only batch for Schema v3 multi-cell Backup v3 imports (`add`, never `put`). */
export async function insertMultiCellCopies(
  input: readonly NotebookV3[],
): Promise<NotebookV3[]> {
  const copies = structuredClone([...input]);
  const validatedCopies: NotebookV3[] = [];
  for (const raw of copies) {
    const checked = validateNotebookV3(raw);
    if (!checked.ok || checked.value.revision !== 0) {
      throw new Error('Invalid multi-cell import copies.');
    }
    const nextPlain = {
      id: checked.value.id,
      schema: 3 as const,
      title: checked.value.title,
      created: checked.value.created,
      updated: checked.value.updated,
      revision: 1,
      cells: checked.value.cells.map((c) => structuredClone(c)),
      edges: checked.value.edges.map((e) => ({ ...e })),
    };
    const rechecked = validateNotebookV3(nextPlain);
    if (!rechecked.ok) {
      throw new Error(`Invalid multi-cell import copy: ${rechecked.message}`);
    }
    validatedCopies.push(rechecked.value);
  }

  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NOTEBOOKS, 'readwrite');
    } catch {
      db.close();
      reject(new Error('Import transaction unavailable.'));
      return;
    }
    tx.oncomplete = () => {
      db.close();
      resolve(validatedCopies);
    };
    tx.onabort = () => {
      db.close();
      reject(new Error('Import transaction aborted; no copies committed.'));
    };
    tx.onerror = () => {};
    try {
      const store = tx.objectStore(STORE_NOTEBOOKS);
      for (const n of validatedCopies) {
        store.add({
          id: n.id,
          schema: 3,
          title: n.title,
          created: n.created,
          updated: n.updated,
          revision: n.revision,
          cells: n.cells.map((c) => structuredClone(c)),
          edges: n.edges.map((e) => ({ ...e })),
        });
      }
    } catch {
      tx.abort();
    }
  });
}

function open(): Promise<IDBDatabase> {
  return openResearchNotebooksV3();
}

function enqueueDiffedOutboxInTransaction(
  tx: IDBTransaction,
  previous: Notebook,
  next: Notebook,
  setFailure: (err: Error) => void,
): void {
  const linkStore = tx.objectStore(STORE_CLOUD_LINKS);
  const outboxStore = tx.objectStore(STORE_SYNC_OUTBOX);
  const linkReq = linkStore.get(next.id);
  linkReq.onsuccess = () => {
    try {
      const rawLink: unknown = linkReq.result;
      if (rawLink === undefined) return;
      const checkedLink = validateCloudNotebookLink(rawLink);
      if (!checkedLink.ok) {
        setFailure(new Error(`Corrupted cloud sync link: ${checkedLink.message}`));
        tx.abort();
        return;
      }
      const link = checkedLink.value;
      // Revoked links retain the local notebook editable offline without queueing new cloud ops.
      if (link.syncState === 'revoked') return;

      const ops = diffNotebooksToDocumentOperations(previous, next);
      if (ops.length === 0) return;

      const seqIndex = outboxStore.index(INDEX_OUTBOX_BY_NOTEBOOK_SEQ);
      const range = IDBKeyRange.bound([next.id, 0], [next.id, Number.MAX_SAFE_INTEGER]);
      const cursorReq = seqIndex.openCursor(range, 'prev');
      cursorReq.onsuccess = () => {
        try {
          const cursor = cursorReq.result;
          const prevSeq =
            cursor && typeof (cursor.value as Partial<OutboxOperationRecord>).localSeq === 'number'
              ? (cursor.value as OutboxOperationRecord).localSeq
              : 0;
          let seq = prevSeq;
          for (const op of ops) {
            seq += 1;
            const checkedOp = validateOutboxOperation({
              clientOpId: op.clientOpId,
              localNotebookId: next.id,
              cloudNotebookId: link.cloudNotebookId,
              localSeq: seq,
              baseRemoteRevision: link.lastSyncedRemoteRevision,
              envelope: {
                protocolVersion: op.protocolVersion,
                schemaVersion: op.schemaVersion,
                clientOpId: op.clientOpId,
                opType: op.opType,
                payload: op.payload,
              },
              createdAt: next.updated,
              attemptCount: 0,
            });
            if (!checkedOp.ok) {
              setFailure(new Error(`Failed to queue sync operation: ${checkedOp.message}`));
              tx.abort();
              return;
            }
            outboxStore.add(checkedOp.value);
          }
          if (link.syncState !== 'conflict' && link.syncState !== 'pending') {
            const nextLink = validateCloudNotebookLink({
              ...link,
              syncState: 'pending',
            });
            if (!nextLink.ok) {
              setFailure(new Error(nextLink.message));
              tx.abort();
              return;
            }
            linkStore.put(nextLink.value);
          }
        } catch (err) {
          setFailure(
            err instanceof Error
              ? err
              : new Error('Failed to queue local changes for cloud sync. Your edits remain open.'),
          );
          tx.abort();
        }
      };
      cursorReq.onerror = () => {
        setFailure(
          cursorReq.error ??
            new Error('Failed to inspect sync outbox sequence. Your edits remain open.'),
        );
      };
    } catch (err) {
      setFailure(
        err instanceof Error
          ? err
          : new Error('Failed to inspect cloud sync state. Your edits remain open.'),
      );
      tx.abort();
    }
  };
  linkReq.onerror = () => {
    setFailure(
      linkReq.error ?? new Error('Failed to read cloud sync link. Your edits remain open.'),
    );
  };
}

export async function list(): Promise<{
  notebooks: Notebook[];
  invalid: number;
  multiCellCount: number;
}> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NOTEBOOKS);
    const r = tx.objectStore(STORE_NOTEBOOKS).getAll();
    tx.oncomplete = () => {
      db.close();
      const raw = r.result as unknown[];
      const notebooks: Notebook[] = [];
      let invalid = 0;
      let multiCellCount = 0;
      for (const item of raw) {
        if (valid(item)) {
          notebooks.push(normalizeNotebook(item));
        } else if (isValidNotebookV3(item)) {
          const projected = projectNotebookToV2IfMarkdownOnly(item);
          if (projected.ok) {
            notebooks.push({
              ...projected.value,
              cells: projected.value.cells.map((c) => ({ ...c })),
              edges: projected.value.edges.map((e) => ({ ...e })),
            });
          } else {
            // Valid Schema v3 notebook with Plot/Python/Lean cells: preserved untouched in IndexedDB,
            // never misclassified as corrupted, and gated from lossy Backup v2 export.
            multiCellCount += 1;
          }
        } else {
          invalid += 1;
        }
      }
      notebooks.sort((a, b) => b.updated.localeCompare(a.updated));
      resolve({ notebooks, invalid, multiCellCount });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Read-only scan of all valid local notebook records across Schema v1, v2, and v3.
 * Never rewrites stored bytes on open or read.
 */
export async function listAllStoredNotebooks(): Promise<{
  notebooks: AnyStoredNotebookRecord[];
  invalid: number;
}> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NOTEBOOKS, 'readonly');
    const r = tx.objectStore(STORE_NOTEBOOKS).getAll();
    tx.oncomplete = () => {
      db.close();
      const raw = r.result as unknown[];
      const notebooks: AnyStoredNotebookRecord[] = [];
      let invalid = 0;
      for (const item of raw) {
        const checked = validateStoredNotebookRecord(item);
        if (checked.ok) {
          notebooks.push(checked.value);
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

/**
 * Read-only lookup for a single local notebook across Schema v1, v2, and v3.
 * Never rewrites stored bytes on read.
 */
export async function getStoredNotebook(id: string): Promise<AnyStoredNotebookRecord | null> {
  if (!id || typeof id !== 'string') return null;
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NOTEBOOKS, 'readonly');
    const r = tx.objectStore(STORE_NOTEBOOKS).get(id);
    tx.oncomplete = () => {
      db.close();
      if (r.result === undefined) {
        resolve(null);
        return;
      }
      const checked = validateStoredNotebookRecord(r.result);
      resolve(checked.ok ? checked.value : null);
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
      tx = db.transaction([STORE_NOTEBOOKS, STORE_CLOUD_LINKS, STORE_SYNC_OUTBOX], 'readwrite');
    } catch {
      db.close();
      reject(new Error('Storage write failed. Your edits remain open.'));
      return;
    }
    const store = tx.objectStore(STORE_NOTEBOOKS);
    let failure: Error = new Error('Storage write failed. Your edits remain open.');
    let next: Notebook;
    const r = store.get(normalized.id);
    r.onsuccess = () => {
      const old: unknown = r.result;
      // CRITICAL GUARD (CELL-CORE-01A): Legacy Markdown-only save must NEVER overwrite or strip
      // an existing Schema v3 notebook containing Plot, Python, or Lean cells.
      if (old !== undefined && isValidNotebookV3(old) && hasNonMarkdownCells(old.cells)) {
        failure = new MixedCellOverwriteError();
        tx.abort();
        return;
      }
      const oldValidV1V2 = old !== undefined && valid(old);
      const oldValidMdV3 =
        old !== undefined && isValidNotebookV3(old) && !hasNonMarkdownCells(old.cells);
      const oldRev = oldValidV1V2 ? old.revision : oldValidMdV3 ? old.revision : null;
      if (
        (old !== undefined && (oldRev === null || oldRev !== normalized.revision)) ||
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
        if (old !== undefined) {
          const prevProjected = oldValidV1V2
            ? normalizeNotebook(old)
            : (() => {
                const proj = projectNotebookToV2IfMarkdownOnly(old as NotebookV3);
                if (!proj.ok) return null;
                return {
                  ...proj.value,
                  cells: proj.value.cells.map((c) => ({ ...c })),
                  edges: proj.value.edges.map((e) => ({ ...e })),
                };
              })();
          if (prevProjected) {
            enqueueDiffedOutboxInTransaction(tx, prevProjected, next, (err) => {
              failure = err;
            });
          }
        }
      } catch (err) {
        if (err instanceof Error) failure = err;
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
    tx.onerror = () => {
      if (tx.error && failure.message === 'Storage write failed. Your edits remain open.') {
        failure = tx.error;
      }
    };
  });
}

/**
 * Atomically validates and persists a Schema v3 multi-cell notebook (`markdown`, `plot`,
 * `python`, `lean`) inside the existing IndexedDB v3 `notebooks` store (no DB v4 upgrade).
 *
 * Guarantees:
 * - Enforces optimistic revision concurrency (`StorageConflictError`) across tabs and across
 *   explicit v1/v2 -> v3 upgrades as well as v3 -> v3 updates.
 * - Preserves acyclic `'data'` DAG, cyclic `'reference'`, and `DEC-005` missing-parent edges.
 * - If a cloud link exists and the notebook contains non-Markdown cells, preserves the cloud
 *   link and existing outbox untouched (never unlinks, never enqueues partial lossy Markdown ops).
 * - Never executes Python, Lean, or Plot expressions.
 */
export async function saveMultiCellNotebook(input: NotebookV3): Promise<NotebookV3> {
  const cloned = structuredClone(input);
  const checked = validateNotebookV3(cloned);
  if (!checked.ok) {
    throw new Error(`Invalid multi-cell notebook: ${checked.message}`);
  }
  const validated = checked.value;
  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction([STORE_NOTEBOOKS, STORE_CLOUD_LINKS, STORE_SYNC_OUTBOX], 'readwrite');
    } catch {
      db.close();
      reject(new Error('Storage write failed. Your edits remain open.'));
      return;
    }
    const store = tx.objectStore(STORE_NOTEBOOKS);
    let failure: Error = new Error('Storage write failed. Your edits remain open.');
    let saved: NotebookV3;
    const r = store.get(validated.id);
    r.onsuccess = () => {
      const old: unknown = r.result;
      const oldChecked = old !== undefined ? validateStoredNotebookRecord(old) : null;
      if (
        (old !== undefined && (!oldChecked?.ok || oldChecked.value.revision !== validated.revision)) ||
        (old === undefined && validated.revision !== 0)
      ) {
        failure = new StorageConflictError(
          'Another tab changed this notebook. Your edits remain open. Copy them before reopening the saved version.',
        );
        tx.abort();
        return;
      }

      const nextPlain = {
        id: validated.id,
        schema: 3 as const,
        title: validated.title,
        created: validated.created,
        updated: new Date().toISOString(),
        revision: validated.revision + 1,
        cells: validated.cells.map((c) => structuredClone(c)),
        edges: validated.edges.map((e) => ({ ...e })),
      };
      const rechecked = validateNotebookV3(nextPlain);
      if (!rechecked.ok) {
        failure = new Error(`Invalid multi-cell notebook: ${rechecked.message}`);
        tx.abort();
        return;
      }
      saved = rechecked.value;

      try {
        store.put(nextPlain);
        // Only queue CLOUD-01A/01B Markdown-only outbox ops when BOTH previous and next records
        // are strictly Markdown-only. For mixed-cell notebooks, preserve any existing cloud_links
        // and sync_outbox untouched without emitting lossy partial ops or unlinking.
        if (oldChecked?.ok && !hasNonMarkdownCells(oldChecked.value.cells) && !hasNonMarkdownCells(saved.cells)) {
          const prevV2 = projectNotebookToV2IfMarkdownOnly(oldChecked.value);
          const nextV2 = projectNotebookToV2IfMarkdownOnly(saved);
          if (prevV2.ok && nextV2.ok) {
            enqueueDiffedOutboxInTransaction(
              tx,
              {
                ...prevV2.value,
                cells: prevV2.value.cells.map((c) => ({ ...c })),
                edges: prevV2.value.edges.map((e) => ({ ...e })),
              },
              {
                ...nextV2.value,
                cells: nextV2.value.cells.map((c) => ({ ...c })),
                edges: nextV2.value.edges.map((e) => ({ ...e })),
              },
              (err) => {
                failure = err;
              },
            );
          }
        }
      } catch (err) {
        if (err instanceof Error) failure = err;
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(saved);
    };
    tx.onabort = () => {
      db.close();
      reject(failure);
    };
    tx.onerror = () => {
      if (tx.error && failure.message === 'Storage write failed. Your edits remain open.') {
        failure = tx.error;
      }
    };
  });
}

function edgeKey(edge: PersistedEdge): string {
  return `${edge.id}\u0000${edge.kind}\u0000${edge.source}\u0000${edge.target}`;
}

/**
 * Atomically persists dependency/reference edges for an already-saved notebook
 * (Schema v1, v2, or v3) without modifying or committing unsaved title or cell drafts.
 *
 * Rejects on revision conflicts, invalid graphs, or any newly introduced edge
 * referencing cell IDs not present in the stored notebook's committed cells.
 * Preserves Schema v3 cell kinds and configs verbatim without downgrading to Schema v2.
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
      tx = db.transaction([STORE_NOTEBOOKS, STORE_CLOUD_LINKS, STORE_SYNC_OUTBOX], 'readwrite');
    } catch {
      db.close();
      reject(new Error('Storage write unavailable. Your dependency edits remain open.'));
      return;
    }
    const store = tx.objectStore(STORE_NOTEBOOKS);
    let failure: Error = new Error('Dependency save failed. Your edits remain open.');
    let savedResult: SaveNotebookEdgesResult;
    const r = store.get(notebookId);
    r.onsuccess = () => {
      const old: unknown = r.result;
      const oldChecked = old !== undefined ? validateStoredNotebookRecord(old) : null;
      if (old === undefined || !oldChecked?.ok || oldChecked.value.revision !== expectedRevision) {
        failure = new StorageConflictError(
          'Another tab changed this notebook. Your dependency edits remain open; reload or copy your changes before retrying.',
        );
        tx.abort();
        return;
      }

      const oldRecord = oldChecked.value;
      const oldEdges: readonly PersistedEdge[] =
        oldRecord.schema === 1
          ? []
          : oldRecord.edges.map((e) => ({ id: e.id, kind: e.kind, source: e.source, target: e.target }));

      const validation = validateNotebookEdges(oldRecord.id, oldRecord.cells, clonedEdges);
      if (!validation.ok) {
        failure = new Error(`Invalid dependency graph: ${validation.message}`);
        tx.abort();
        return;
      }

      // Guard against writing brand-new edges referencing unsaved/missing cells.
      // Retained edges that already existed in stored edges remain valid (e.g. missing-parent diagnostics).
      const storedCellIds = new Set(oldRecord.cells.map((c) => c.id));
      const existingEdgeKeys = new Set(oldEdges.map(edgeKey));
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

      const nowIso = new Date().toISOString();
      const nextRevision = oldRecord.revision + 1;
      savedResult = {
        revision: nextRevision,
        updated: nowIso,
        edges: validation.edges,
      };

      if (oldRecord.schema === 3) {
        const savedV3 = {
          id: oldRecord.id,
          schema: 3 as const,
          title: oldRecord.title,
          created: oldRecord.created,
          updated: nowIso,
          revision: nextRevision,
          cells: oldRecord.cells.map((c) => structuredClone(c)),
          edges: validation.edges,
        };
        try {
          store.put(savedV3);
          if (!hasNonMarkdownCells(oldRecord.cells)) {
            const prevV2 = projectNotebookToV2IfMarkdownOnly(oldRecord);
            const nextV2 = projectNotebookToV2IfMarkdownOnly(savedV3);
            if (prevV2.ok && nextV2.ok) {
              enqueueDiffedOutboxInTransaction(
                tx,
                {
                  ...prevV2.value,
                  cells: prevV2.value.cells.map((c) => ({ ...c })),
                  edges: prevV2.value.edges.map((e) => ({ ...e })),
                },
                {
                  ...nextV2.value,
                  cells: nextV2.value.cells.map((c) => ({ ...c })),
                  edges: nextV2.value.edges.map((e) => ({ ...e })),
                },
                (err) => {
                  failure = err;
                },
              );
            }
          }
        } catch (err) {
          if (err instanceof Error) failure = err;
          tx.abort();
        }
        return;
      }

      const stored = normalizeNotebook(old as StoredNotebookRecord);
      const savedV2: Notebook = {
        ...stored,
        schema: 2,
        edges: validation.edges,
        revision: nextRevision,
        updated: nowIso,
      };
      try {
        store.put(savedV2);
        enqueueDiffedOutboxInTransaction(tx, stored, savedV2, (err) => {
          failure = err;
        });
      } catch (err) {
        if (err instanceof Error) failure = err;
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(savedResult);
    };
    tx.onabort = () => {
      db.close();
      reject(failure);
    };
    tx.onerror = () => {
      if (tx.error && failure.message === 'Dependency save failed. Your edits remain open.') {
        failure = tx.error;
      }
    };
  });
}

export async function getCloudLink(localNotebookId: string): Promise<CloudNotebookLink | null> {
  if (!localNotebookId) return null;
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CLOUD_LINKS, 'readonly');
    const req = tx.objectStore(STORE_CLOUD_LINKS).get(localNotebookId);
    tx.oncomplete = () => {
      db.close();
      if (req.result === undefined) {
        resolve(null);
        return;
      }
      const checked = validateCloudNotebookLink(req.result);
      resolve(checked.ok ? checked.value : null);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to read cloud link.'));
    };
  });
}

export async function listCloudLinks(): Promise<CloudNotebookLink[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CLOUD_LINKS, 'readonly');
    const req = tx.objectStore(STORE_CLOUD_LINKS).getAll();
    tx.oncomplete = () => {
      db.close();
      const validLinks: CloudNotebookLink[] = [];
      for (const item of (req.result as unknown[]) ?? []) {
        const checked = validateCloudNotebookLink(item);
        if (checked.ok) validLinks.push(checked.value);
      }
      resolve(validLinks);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to list cloud links.'));
    };
  });
}

export async function saveCloudLink(rawLink: CloudNotebookLink): Promise<CloudNotebookLink> {
  const checked = validateCloudNotebookLink(rawLink);
  if (!checked.ok) {
    throw new Error(checked.message);
  }
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_NOTEBOOKS, STORE_CLOUD_LINKS], 'readwrite');
    let failure: Error = new Error('Could not save cloud notebook link.');
    const notebookReq = tx.objectStore(STORE_NOTEBOOKS).get(checked.value.localNotebookId);
    notebookReq.onsuccess = () => {
      if (notebookReq.result === undefined || !valid(notebookReq.result)) {
        failure = new Error('Cannot link a notebook that is not saved locally.');
        tx.abort();
        return;
      }
      try {
        tx.objectStore(STORE_CLOUD_LINKS).put(checked.value);
      } catch (err) {
        failure = err instanceof Error ? err : new Error('Could not save cloud notebook link.');
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(checked.value);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {};
  });
}

export async function updateCloudLinkState(
  localNotebookId: string,
  updater: (current: CloudNotebookLink) => CloudNotebookLink,
): Promise<CloudNotebookLink | null> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CLOUD_LINKS, 'readwrite');
    const store = tx.objectStore(STORE_CLOUD_LINKS);
    let updated: CloudNotebookLink | null = null;
    let failure: Error = new Error('Could not update cloud link state.');
    const req = store.get(localNotebookId);
    req.onsuccess = () => {
      if (req.result === undefined) return;
      const current = validateCloudNotebookLink(req.result);
      if (!current.ok) {
        failure = new Error(current.message);
        tx.abort();
        return;
      }
      const next = validateCloudNotebookLink(updater(current.value));
      if (!next.ok) {
        failure = new Error(next.message);
        tx.abort();
        return;
      }
      updated = next.value;
      store.put(updated);
    };
    tx.oncomplete = () => {
      db.close();
      resolve(updated);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {};
  });
}

export async function listOutboxOperations(
  localNotebookId: string,
): Promise<OutboxOperationRecord[]> {
  if (!localNotebookId) return [];
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_OUTBOX, 'readonly');
    const idx = tx.objectStore(STORE_SYNC_OUTBOX).index(INDEX_OUTBOX_BY_NOTEBOOK_SEQ);
    const range = IDBKeyRange.bound([localNotebookId, 0], [localNotebookId, Number.MAX_SAFE_INTEGER]);
    const req = idx.getAll(range);
    tx.oncomplete = () => {
      db.close();
      const results: OutboxOperationRecord[] = [];
      for (const item of (req.result as unknown[]) ?? []) {
        const checked = validateOutboxOperation(item);
        if (checked.ok) results.push(checked.value);
      }
      resolve(results);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to list sync outbox operations.'));
    };
  });
}

export async function recordOutboxAttempt(
  clientOpIds: readonly string[],
): Promise<OutboxOperationRecord[]> {
  if (clientOpIds.length === 0) return [];
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_OUTBOX, 'readwrite');
    const store = tx.objectStore(STORE_SYNC_OUTBOX);
    const updatedRecords: OutboxOperationRecord[] = [];
    let failure: Error = new Error('Could not update outbox attempt counts.');
    for (const opId of clientOpIds) {
      const req = store.get(opId);
      req.onsuccess = () => {
        if (req.result === undefined) return;
        const checked = validateOutboxOperation(req.result);
        if (!checked.ok) {
          failure = new Error(checked.message);
          tx.abort();
          return;
        }
        const nextChecked = validateOutboxOperation({
          ...checked.value,
          attemptCount: checked.value.attemptCount + 1,
        });
        if (!nextChecked.ok) {
          failure = new Error(nextChecked.message);
          tx.abort();
          return;
        }
        updatedRecords.push(nextChecked.value);
        store.put(nextChecked.value);
      };
    }
    tx.oncomplete = () => {
      db.close();
      resolve(updatedRecords);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {};
  });
}

export async function acknowledgeSyncedOutboxBatch(args: {
  readonly localNotebookId: string;
  readonly syncedClientOpIds: readonly string[];
  readonly newRemoteRevision: number;
  readonly syncedLocalRevision?: number;
}): Promise<{ readonly link: CloudNotebookLink; readonly remainingCount: number }> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_NOTEBOOKS, STORE_CLOUD_LINKS, STORE_SYNC_OUTBOX], 'readwrite');
    const notebookStore = tx.objectStore(STORE_NOTEBOOKS);
    const linkStore = tx.objectStore(STORE_CLOUD_LINKS);
    const outboxStore = tx.objectStore(STORE_SYNC_OUTBOX);
    let failure: Error = new Error('Failed to acknowledge synced outbox batch.');
    let updatedLink: CloudNotebookLink | null = null;
    let remainingCount = 0;

    const linkReq = linkStore.get(args.localNotebookId);
    linkReq.onsuccess = () => {
      const checkedLink = validateCloudNotebookLink(linkReq.result);
      if (!checkedLink.ok) {
        failure = new Error('Cloud link not found for outbox acknowledgement.');
        tx.abort();
        return;
      }
      const link = checkedLink.value;
      const nbReq = notebookStore.get(args.localNotebookId);
      nbReq.onsuccess = () => {
        const currentNotebookRev =
          nbReq.result && valid(nbReq.result) ? nbReq.result.revision : link.lastSyncedLocalRevision;
        const targetIds = new Set(args.syncedClientOpIds);
        const seqIndex = outboxStore.index(INDEX_OUTBOX_BY_NOTEBOOK_SEQ);
        const range = IDBKeyRange.bound(
          [args.localNotebookId, 0],
          [args.localNotebookId, Number.MAX_SAFE_INTEGER],
        );
        const allReq = seqIndex.getAll(range);
        allReq.onsuccess = () => {
          const allOps = ((allReq.result as unknown[]) ?? []).filter(
            (item): item is OutboxOperationRecord => validateOutboxOperation(item).ok,
          );
          let remaining = 0;
          for (const op of allOps) {
            if (targetIds.has(op.clientOpId)) {
              outboxStore.delete(op.clientOpId);
            } else {
              remaining += 1;
            }
          }
          remainingCount = remaining;
          const nextLinkChecked = validateCloudNotebookLink({
            ...link,
            lastSyncedRemoteRevision: Math.max(link.lastSyncedRemoteRevision, args.newRemoteRevision),
            lastSyncedLocalRevision:
              remaining === 0
                ? Math.max(link.lastSyncedLocalRevision, currentNotebookRev)
                : Math.max(
                    link.lastSyncedLocalRevision,
                    args.syncedLocalRevision ?? link.lastSyncedLocalRevision,
                  ),
            syncState: remaining === 0 ? 'idle' : 'pending',
          });
          if (!nextLinkChecked.ok) {
            failure = new Error(nextLinkChecked.message);
            tx.abort();
            return;
          }
          updatedLink = nextLinkChecked.value;
          linkStore.put(updatedLink);
        };
      };
    };

    tx.oncomplete = () => {
      db.close();
      if (!updatedLink) {
        reject(failure);
        return;
      }
      resolve({ link: updatedLink, remainingCount });
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {};
  });
}

export async function prunePartialDuplicateOutboxOps(args: {
  readonly localNotebookId: string;
  readonly duplicateClientOpIds: readonly string[];
  readonly newRemoteRevision?: number;
}): Promise<{ readonly link: CloudNotebookLink; readonly remainingCount: number }> {
  return acknowledgeSyncedOutboxBatch({
    localNotebookId: args.localNotebookId,
    syncedClientOpIds: args.duplicateClientOpIds,
    newRemoteRevision: args.newRemoteRevision ?? 0,
  });
}

/**
 * Transitions a cloud link to `'revoked'` immediately upon access loss (HTTP 404),
 * stopping future sync while keeping 100% of the local notebook untouched (`DEC-023` / `OQ-SYNC-01`).
 */
export async function markCloudLinkRevoked(
  localNotebookId: string,
): Promise<CloudNotebookLink | null> {
  return updateCloudLinkState(localNotebookId, (current) =>
    transitionCloudLinkOnRevocation(current),
  );
}

/**
 * Reads a durable pending bootstrap attempt for `localNotebookId` from `bootstrap_attempts`.
 */
export async function getPendingBootstrapAttempt(
  localNotebookId: string,
): Promise<PendingBootstrapAttempt | null> {
  if (!localNotebookId) return null;
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOTSTRAP_ATTEMPTS, 'readonly');
    const req = tx.objectStore(STORE_BOOTSTRAP_ATTEMPTS).get(localNotebookId);
    tx.oncomplete = () => {
      db.close();
      if (req.result === undefined) {
        resolve(null);
        return;
      }
      const checked = validatePendingBootstrapAttempt(req.result);
      resolve(checked.ok ? checked.value : null);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to read pending bootstrap attempt.'));
    };
  });
}

export async function listPendingBootstrapAttempts(): Promise<PendingBootstrapAttempt[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOTSTRAP_ATTEMPTS, 'readonly');
    const req = tx.objectStore(STORE_BOOTSTRAP_ATTEMPTS).getAll();
    tx.oncomplete = () => {
      db.close();
      const results: PendingBootstrapAttempt[] = [];
      for (const item of (req.result as unknown[]) ?? []) {
        const checked = validatePendingBootstrapAttempt(item);
        if (checked.ok) results.push(checked.value);
      }
      resolve(results);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to list pending bootstrap attempts.'));
    };
  });
}

/**
 * Durably records a pending bootstrap attempt BEFORE calling `POST /sync/bootstrap`.
 * Verifies inside one atomic multi-store transaction that the local notebook exists at
 * `localRevision`, is not already linked, and no other local notebook links or targets
 * the same `cloudNotebookId`.
 */
export async function savePendingBootstrapAttempt(
  rawAttempt: PendingBootstrapAttempt,
): Promise<PendingBootstrapAttempt> {
  const checked = validatePendingBootstrapAttempt(rawAttempt);
  if (!checked.ok) {
    throw new Error(checked.message);
  }
  const attempt = checked.value;
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_NOTEBOOKS, STORE_CLOUD_LINKS, STORE_BOOTSTRAP_ATTEMPTS],
      'readwrite',
    );
    const nbStore = tx.objectStore(STORE_NOTEBOOKS);
    const linkStore = tx.objectStore(STORE_CLOUD_LINKS);
    const attemptStore = tx.objectStore(STORE_BOOTSTRAP_ATTEMPTS);
    let failure: Error = new Error('Could not persist pending bootstrap attempt.');

    const nbReq = nbStore.get(attempt.localNotebookId);
    nbReq.onsuccess = () => {
      const nb: unknown = nbReq.result;
      if (nb === undefined || !valid(nb)) {
        failure = new Error('Cannot record cloud bootstrap for an unsaved local notebook.');
        tx.abort();
        return;
      }
      if (nb.revision !== attempt.localRevision) {
        failure = new Error(
          'Local notebook revision changed before recording bootstrap intent. Review and try again.',
        );
        tx.abort();
        return;
      }

      const existingLinkReq = linkStore.get(attempt.localNotebookId);
      existingLinkReq.onsuccess = () => {
        if (existingLinkReq.result !== undefined) {
          failure = new Error('This local notebook is already linked to a cloud notebook.');
          tx.abort();
          return;
        }
        const conflictCloudLinkReq = linkStore
          .index(INDEX_CLOUD_LINKS_BY_CLOUD_ID)
          .get(attempt.cloudNotebookId);
        conflictCloudLinkReq.onsuccess = () => {
          if (conflictCloudLinkReq.result !== undefined) {
            failure = new Error('Another local notebook is already linked to this cloud notebook.');
            tx.abort();
            return;
          }
          const conflictAttemptReq = attemptStore
            .index(INDEX_BOOTSTRAP_BY_CLOUD_ID)
            .get(attempt.cloudNotebookId);
          conflictAttemptReq.onsuccess = () => {
            const existing = conflictAttemptReq.result as PendingBootstrapAttempt | undefined;
            if (existing && existing.localNotebookId !== attempt.localNotebookId) {
              failure = new Error(
                'Another local notebook already has a pending cloud bootstrap for this destination.',
              );
              tx.abort();
              return;
            }
            try {
              attemptStore.put(attempt);
            } catch (err) {
              failure =
                err instanceof Error ? err : new Error('Could not persist pending bootstrap attempt.');
              tx.abort();
            }
          };
        };
      };
    };

    tx.oncomplete = () => {
      db.close();
      resolve(attempt);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {};
  });
}

/**
 * Increments `attemptCount` and updates `lastAttemptAt` on an existing durable bootstrap
 * attempt while preserving its immutable `clientOpId`, `contentSha256`, `localRevision`,
 * `cloudNotebookId`, and `linkedAccountUserId`.
 */
export async function recordPendingBootstrapRetryAttempt(
  localNotebookId: string,
  nowIso: string = new Date().toISOString(),
): Promise<PendingBootstrapAttempt | null> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOTSTRAP_ATTEMPTS, 'readwrite');
    const store = tx.objectStore(STORE_BOOTSTRAP_ATTEMPTS);
    let updated: PendingBootstrapAttempt | null = null;
    let failure: Error = new Error('Could not update pending bootstrap attempt.');
    const req = store.get(localNotebookId);
    req.onsuccess = () => {
      if (req.result === undefined) return;
      const current = validatePendingBootstrapAttempt(req.result);
      if (!current.ok) {
        failure = new Error(current.message);
        tx.abort();
        return;
      }
      const next = validatePendingBootstrapAttempt({
        ...current.value,
        attemptCount: current.value.attemptCount + 1,
        lastAttemptAt: nowIso,
      });
      if (!next.ok) {
        failure = new Error(next.message);
        tx.abort();
        return;
      }
      updated = next.value;
      try {
        store.put(updated);
      } catch (err) {
        failure = err instanceof Error ? err : new Error('Could not update pending bootstrap attempt.');
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(updated);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {};
  });
}

export async function deletePendingBootstrapAttempt(localNotebookId: string): Promise<void> {
  if (!localNotebookId) return;
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOTSTRAP_ATTEMPTS, 'readwrite');
    tx.objectStore(STORE_BOOTSTRAP_ATTEMPTS).delete(localNotebookId);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error('Could not remove pending bootstrap attempt.'));
    };
    tx.onerror = () => {};
  });
}

/**
 * Atomically persists a server-verified `CloudNotebookLink` AND deletes its corresponding
 * `PendingBootstrapAttempt` inside a single multi-store IndexedDB transaction.
 */
export async function completePendingBootstrapAtomically(args: {
  readonly localNotebookId: string;
  readonly cloudLink: CloudNotebookLink;
}): Promise<CloudNotebookLink> {
  const checked = validateCloudNotebookLink(args.cloudLink);
  if (!checked.ok) {
    throw new Error(checked.message);
  }
  if (checked.value.localNotebookId !== args.localNotebookId) {
    throw new Error('Cloud link localNotebookId mismatch during atomic bootstrap completion.');
  }
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_NOTEBOOKS, STORE_CLOUD_LINKS, STORE_BOOTSTRAP_ATTEMPTS],
      'readwrite',
    );
    let failure: Error = new Error('Could not complete cloud bootstrap link atomically.');
    const nbReq = tx.objectStore(STORE_NOTEBOOKS).get(args.localNotebookId);
    nbReq.onsuccess = () => {
      if (nbReq.result === undefined || !valid(nbReq.result)) {
        failure = new Error('Local notebook no longer exists; cloud link not saved.');
        tx.abort();
        return;
      }
      try {
        tx.objectStore(STORE_CLOUD_LINKS).put(checked.value);
        tx.objectStore(STORE_BOOTSTRAP_ATTEMPTS).delete(args.localNotebookId);
      } catch (err) {
        failure =
          err instanceof Error ? err : new Error('Could not complete cloud bootstrap link atomically.');
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve(checked.value);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {};
  });
}

const MAX_MATERIALIZE_ID_ATTEMPTS = 8;

/**
 * Atomically materializes a verified remote `SharedNotebookDocument` as a brand-new,
 * explicitly unlinked local `NotebookV2` record inside a single IndexedDB transaction.
 *
 * Guarantees:
 * - Generates a fresh local notebook ID and uses insert-only `add()` so existing local
 *   notebooks can NEVER be overwritten on ID collision.
 * - Preserves valid remote cell/edge IDs, sources, and ordering.
 * - Never writes execution outputs, credentials, or cloud links; Backup v2 stays portable.
 * - Rolls back completely on any validation or IndexedDB write failure.
 */
export async function materializeDownloadedCloudNotebook(args: {
  readonly title: string;
  readonly document: SharedNotebookDocument;
  readonly nowIso?: string;
  readonly generateLocalId?: () => string;
}): Promise<Notebook> {
  const safeTitle = args.title.trim().slice(0, 200) || 'Untitled notebook';
  const now = args.nowIso ?? new Date().toISOString();
  const idGen =
    args.generateLocalId ??
    (() =>
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `nb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`);

  const baseCells: Cell[] = args.document.cells.map((cell, index) => ({
    id: cell.id,
    type: 'markdown',
    source: cell.source,
    order: index,
  }));
  const baseEdges: PersistedEdge[] = args.document.edges.map((edge) => ({
    id: edge.id,
    kind: edge.kind,
    source: edge.source,
    target: edge.target,
  }));

  const db = await open();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NOTEBOOKS, 'readwrite');
    } catch {
      db.close();
      reject(new Error('Local storage transaction unavailable; downloaded notebook was not saved.'));
      return;
    }

    const store = tx.objectStore(STORE_NOTEBOOKS);
    let failure: Error = new Error('Could not save downloaded notebook to local storage.');
    let created: Notebook | null = null;

    function tryNextCandidate(attemptIndex: number) {
      if (attemptIndex >= MAX_MATERIALIZE_ID_ATTEMPTS) {
        failure = new Error(
          'Could not allocate a non-colliding local notebook identifier. Existing local notebooks remain untouched.',
        );
        tx.abort();
        return;
      }

      const candidateId = idGen();
      const candidateRecord: Notebook = {
        id: candidateId,
        schema: 2,
        title: safeTitle,
        created: now,
        updated: now,
        revision: 1,
        cells: structuredClone(baseCells),
        edges: structuredClone(baseEdges),
      };

      if (!valid(candidateRecord)) {
        failure = new Error('Verified remote document did not satisfy local NotebookV2 constraints.');
        tx.abort();
        return;
      }
      const edgeCheck = validateNotebookEdges(
        candidateRecord.id,
        candidateRecord.cells,
        candidateRecord.edges,
      );
      if (!edgeCheck.ok) {
        failure = new Error(`Downloaded dependency graph is invalid: ${edgeCheck.message}`);
        tx.abort();
        return;
      }

      const normalizedRecord: Notebook = {
        ...candidateRecord,
        edges: edgeCheck.edges,
      };

      const checkReq = store.getKey(candidateId);
      checkReq.onsuccess = () => {
        if (checkReq.result !== undefined) {
          // Existing local record has this ID — never overwrite; allocate a fresh ID!
          tryNextCandidate(attemptIndex + 1);
          return;
        }
        try {
          created = normalizedRecord;
          store.add(normalizedRecord);
        } catch (err) {
          failure =
            err instanceof Error
              ? err
              : new Error('Failed to write downloaded notebook; transaction rolled back.');
          tx.abort();
        }
      };
      checkReq.onerror = () => {
        failure = checkReq.error ?? failure;
      };
    }

    tryNextCandidate(0);

    tx.oncomplete = () => {
      db.close();
      if (!created) {
        reject(failure);
        return;
      }
      resolve(created);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? failure);
    };
    tx.onerror = () => {
      if (tx.error && failure.message === 'Could not save downloaded notebook to local storage.') {
        failure = tx.error;
      }
    };
  });
}
