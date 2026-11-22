import 'fake-indexeddb/auto';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareExport } from './application/backup';
import {
  StorageConflictError,
  UnsupportedStorageVersionError,
  acknowledgeSyncedOutboxBatch,
  create,
  getCloudLink,
  list,
  listCloudLinks,
  listOutboxOperations,
  markCloudLinkRevoked,
  prunePartialDuplicateOutboxOps,
  recordOutboxAttempt,
  save,
  saveCloudLink,
  saveNewNotebook,
  saveNotebookEdges,
  type CloudNotebookLink,
  type Notebook,
} from './storage';
import {
  RESEARCH_NOTEBOOKS_DB_NAME,
  STORE_CLOUD_LINKS,
  STORE_NOTEBOOKS,
  STORE_SYNC_OUTBOX,
  StorageUpgradeBlockedError,
} from './storageSyncPrep';

const CLOUD_ID_1 = '11111111-1111-4111-8111-111111111111';
const CLOUD_ID_2 = '22222222-2222-4222-8222-222222222222';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal('indexedDB', new IDBFactory());
});

async function seedLegacyV1Database(records: readonly Notebook[]): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(RESEARCH_NOTEBOOKS_DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NOTEBOOKS, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NOTEBOOKS, 'readwrite');
      for (const rec of records) {
        tx.objectStore(STORE_NOTEBOOKS).put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function makeLink(localNotebookId: string, overrides: Partial<CloudNotebookLink> = {}): CloudNotebookLink {
  return {
    localNotebookId,
    cloudNotebookId: CLOUD_ID_1,
    linkedAccountUserId: USER_ID,
    syncConsentAt: '2026-11-22T10:00:00.000Z',
    lastSyncedRemoteRevision: 1,
    lastSyncedLocalRevision: 1,
    syncState: 'idle',
    ...overrides,
  };
}

describe('CLOUD-01B IndexedDB v2 activation & durable outbox', () => {
  it('upgrades an existing v1 database cleanly while preserving notebooks, edges, numbering, and Backup v2 portability', async () => {
    const legacy: Notebook = {
      id: 'nb-legacy-1',
      schema: 2,
      title: 'Untitled notebook 1',
      created: '2026-11-20T00:00:00.000Z',
      updated: '2026-11-20T00:00:00.000Z',
      revision: 3,
      cells: [
        { id: 'c1', type: 'markdown', source: 'Axiom 1', order: 0 },
        { id: 'c2', type: 'markdown', source: 'Lemma 1', order: 1 },
      ],
      edges: [{ id: 'e1', kind: 'data', source: 'c1', target: 'c2' }],
    };
    await seedLegacyV1Database([legacy]);

    const { notebooks, invalid } = await list();
    expect(invalid).toBe(0);
    expect(notebooks).toEqual([legacy]);

    const nextCreated = await saveNewNotebook(create());
    expect(nextCreated.title).toBe('Untitled notebook 2');

    // Verify v2 stores exist and Backup v2 omits cloud_links / sync_outbox completely.
    await saveCloudLink(makeLink(legacy.id, { lastSyncedLocalRevision: legacy.revision }));
    const backupRaw = await prepareExport(new Date('2026-11-22T12:00:00.000Z'));
    expect(backupRaw).not.toContain(CLOUD_ID_1);
    expect(backupRaw).not.toContain(USER_ID);
    const parsedBackup = JSON.parse(backupRaw) as { notebooks: Notebook[] };
    expect(parsedBackup.notebooks).toHaveLength(2);
  });

  it('rejects a future database version with UnsupportedStorageVersionError without modifying data', async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(RESEARCH_NOTEBOOKS_DB_NAME, 3);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE_NOTEBOOKS, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();

    await expect(list()).rejects.toBeInstanceOf(UnsupportedStorageVersionError);
  });

  it('surfaces StorageUpgradeBlockedError when another tab holds an older connection open without closing', async () => {
    // Open a v1 connection that intentionally ignores versionchange to simulate a blocking tab.
    const blockingDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(RESEARCH_NOTEBOOKS_DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE_NOTEBOOKS, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await expect(list()).rejects.toBeInstanceOf(StorageUpgradeBlockedError);
    } finally {
      blockingDb.close();
    }
  });

  it('keeps unlinked local-only notebooks free of cloud links and outbox records on save and edge save', async () => {
    const created = await save({
      ...create(),
      cells: [
        { id: 'c1', type: 'markdown', source: 'Start', order: 0 },
        { id: 'c2', type: 'markdown', source: 'End', order: 1 },
      ],
    });
    const edited = await save({
      ...created,
      cells: [
        { id: 'c1', type: 'markdown', source: 'Edited offline', order: 0 },
        { id: 'c2', type: 'markdown', source: 'End', order: 1 },
      ],
    });
    await saveNotebookEdges(edited.id, edited.revision, [
      { id: 'e1', kind: 'data', source: 'c1', target: 'c2' },
    ]);

    expect(await getCloudLink(edited.id)).toBeNull();
    expect(await listCloudLinks()).toEqual([]);
    expect(await listOutboxOperations(edited.id)).toEqual([]);
  });

  it('atomically queues ordered cell and edge operations for linked notebooks and skips title-only renames', async () => {
    const base = await save({
      ...create(),
      title: 'Topology Notes',
      cells: [
        { id: 'c1', type: 'markdown', source: 'Definition 1', order: 0 },
        { id: 'c2', type: 'markdown', source: 'Theorem 1', order: 1 },
      ],
    });
    await saveCloudLink(makeLink(base.id, { lastSyncedLocalRevision: base.revision }));

    // Title-only change emits ZERO outbox ops and keeps link idle.
    const renamed = await save({ ...base, title: 'Algebraic Topology Notes' });
    expect(await listOutboxOperations(base.id)).toEqual([]);
    expect((await getCloudLink(base.id))?.syncState).toBe('idle');

    // Cell content edit + new cell enqueues deterministically and transitions link to pending.
    const edited = await save({
      ...renamed,
      cells: [
        { id: 'c1', type: 'markdown', source: 'Definition 1 (revised)', order: 0 },
        { id: 'c2', type: 'markdown', source: 'Theorem 1', order: 1 },
        { id: 'c3', type: 'markdown', source: 'Corollary 1', order: 2 },
      ],
    });
    const afterCellOps = await listOutboxOperations(base.id);
    expect(afterCellOps.map((op) => [op.localSeq, op.envelope.opType])).toEqual([
      [1, 'cell.upsert'],
      [2, 'cell.upsert'],
    ]);
    expect((await getCloudLink(base.id))?.syncState).toBe('pending');

    // Independent dependency save atomically appends edge.upsert in monotonic localSeq order.
    const edgeRes = await saveNotebookEdges(edited.id, edited.revision, [
      { id: 'e1', kind: 'data', source: 'c1', target: 'c2' },
    ]);
    const afterEdgeOps = await listOutboxOperations(base.id);
    expect(afterEdgeOps.map((op) => [op.localSeq, op.envelope.opType])).toEqual([
      [1, 'cell.upsert'],
      [2, 'cell.upsert'],
      [3, 'edge.upsert'],
    ]);
    expect(edgeRes.revision).toBe(edited.revision + 1);

    // No-op edge save emits nothing extra.
    await saveNotebookEdges(edited.id, edgeRes.revision, [
      { id: 'e1', kind: 'data', source: 'c1', target: 'c2' },
    ]);
    expect(await listOutboxOperations(base.id)).toHaveLength(3);
  });

  it('rolls back BOTH notebooks and sync_outbox atomically if outbox persistence fails', async () => {
    const base = await save({
      ...create(),
      cells: [{ id: 'c1', type: 'markdown', source: 'Initial', order: 0 }],
    });
    await saveCloudLink(makeLink(base.id, { lastSyncedLocalRevision: base.revision }));

    const origAdd = IDBObjectStore.prototype.add;
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore['add']>
    ) {
      if (this.name === STORE_SYNC_OUTBOX) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return origAdd.apply(this, args);
    });

    await expect(
      save({
        ...base,
        cells: [{ id: 'c1', type: 'markdown', source: 'Should rollback', order: 0 }],
      }),
    ).rejects.toThrow(/Quota exceeded/);

    const stored = (await list()).notebooks.find((n) => n.id === base.id);
    expect(stored?.revision).toBe(base.revision);
    expect(stored?.cells[0]?.source).toBe('Initial');
    expect(await listOutboxOperations(base.id)).toEqual([]);
    expect((await getCloudLink(base.id))?.syncState).toBe('idle');
  });

  it('preserves optimistic revision conflict checks when saving linked notebooks', async () => {
    const base = await save({
      ...create(),
      cells: [{ id: 'c1', type: 'markdown', source: 'v1', order: 0 }],
    });
    await saveCloudLink(makeLink(base.id, { lastSyncedLocalRevision: base.revision }));
    await save({
      ...base,
      cells: [{ id: 'c1', type: 'markdown', source: 'v2', order: 0 }],
    });

    // Stale save against revision 1 must reject with StorageConflictError and enqueue nothing new.
    await expect(
      save({
        ...base,
        cells: [{ id: 'c1', type: 'markdown', source: 'stale', order: 0 }],
      }),
    ).rejects.toBeInstanceOf(StorageConflictError);

    expect(await listOutboxOperations(base.id)).toHaveLength(1);
  });

  it('tracks attempt counts without mutating clientOpId and atomically acknowledges or prunes outbox batches', async () => {
    const base = await save({
      ...create(),
      cells: [{ id: 'c1', type: 'markdown', source: 'v1', order: 0 }],
    });
    await saveCloudLink(makeLink(base.id, { lastSyncedLocalRevision: base.revision }));

    const r2 = await save({
      ...base,
      cells: [{ id: 'c1', type: 'markdown', source: 'v2', order: 0 }],
    });
    const r3 = await save({
      ...r2,
      cells: [
        { id: 'c1', type: 'markdown', source: 'v2', order: 0 },
        { id: 'c2', type: 'markdown', source: 'v3', order: 1 },
      ],
    });

    const ops = await listOutboxOperations(base.id);
    expect(ops).toHaveLength(2);
    const firstId = ops[0].clientOpId;
    const secondId = ops[1].clientOpId;

    await recordOutboxAttempt([firstId]);
    const retried = await listOutboxOperations(base.id);
    expect(retried[0].clientOpId).toBe(firstId);
    expect(retried[0].attemptCount).toBe(1);
    expect(retried[1].attemptCount).toBe(0);

    // Partial duplicate prune removes ONLY the server-confirmed first op.
    const pruned = await prunePartialDuplicateOutboxOps({
      localNotebookId: base.id,
      duplicateClientOpIds: [firstId],
      newRemoteRevision: 2,
    });
    expect(pruned.remainingCount).toBe(1);
    expect(pruned.link.syncState).toBe('pending');
    expect(pruned.link.lastSyncedRemoteRevision).toBe(2);

    // Final acknowledgement drains queue and transitions link to idle.
    const acked = await acknowledgeSyncedOutboxBatch({
      localNotebookId: base.id,
      syncedClientOpIds: [secondId],
      newRemoteRevision: 3,
      syncedLocalRevision: r3.revision,
    });
    expect(acked.remainingCount).toBe(0);
    expect(acked.link.syncState).toBe('idle');
    expect(acked.link.lastSyncedRemoteRevision).toBe(3);
    expect(acked.link.lastSyncedLocalRevision).toBe(r3.revision);
    expect(await listOutboxOperations(base.id)).toEqual([]);
  });

  it('retains local notebook copy editable offline when access is revoked and blocks duplicate cloudNotebookId linking', async () => {
    const nb1 = await save({
      ...create(),
      title: 'Shared Research',
      cells: [{ id: 'c1', type: 'markdown', source: 'Proof sketch', order: 0 }],
    });
    const nb2 = await save({
      ...create(),
      title: 'Another Local Notebook',
      cells: [{ id: 'c9', type: 'markdown', source: 'Notes', order: 0 }],
    });
    await saveCloudLink(makeLink(nb1.id, { cloudNotebookId: CLOUD_ID_1 }));

    // Linking a second local notebook to the same cloudNotebookId must fail cleanly.
    await expect(
      saveCloudLink(makeLink(nb2.id, { cloudNotebookId: CLOUD_ID_1 })),
    ).rejects.toThrow();
    // Linking to a distinct cloudNotebookId succeeds.
    await saveCloudLink(makeLink(nb2.id, { cloudNotebookId: CLOUD_ID_2 }));

    // Revoke access on nb1 (DEC-023 / OQ-SYNC-01).
    const revoked = await markCloudLinkRevoked(nb1.id);
    expect(revoked?.syncState).toBe('revoked');

    // Local notebook remains intact and editable offline without queueing new cloud ops.
    const localAfter = await save({
      ...nb1,
      cells: [{ id: 'c1', type: 'markdown', source: 'Proof sketch (kept locally)', order: 0 }],
    });
    expect(localAfter.cells[0]?.source).toBe('Proof sketch (kept locally)');
    expect(await listOutboxOperations(nb1.id)).toEqual([]);
    expect((await getCloudLink(nb1.id))?.syncState).toBe('revoked');

    // Verify cloud_links store still holds both links cleanly.
    const links = await listCloudLinks();
    expect(links).toHaveLength(2);
    expect(STORE_CLOUD_LINKS).toBe('cloud_links');
  });
});
