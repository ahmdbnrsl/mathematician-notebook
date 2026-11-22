import 'fake-indexeddb/auto';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareExport } from './application/backup';
import {
  StorageConflictError,
  UnsupportedStorageVersionError,
  acknowledgeSyncedOutboxBatch,
  completePendingBootstrapAtomically,
  create,
  deletePendingBootstrapAttempt,
  getCloudLink,
  getPendingBootstrapAttempt,
  list,
  listCloudLinks,
  listOutboxOperations,
  listPendingBootstrapAttempts,
  markCloudLinkRevoked,
  materializeDownloadedCloudNotebook,
  prunePartialDuplicateOutboxOps,
  recordOutboxAttempt,
  recordPendingBootstrapRetryAttempt,
  save,
  saveCloudLink,
  saveNewNotebook,
  saveNotebookEdges,
  savePendingBootstrapAttempt,
  type CloudNotebookLink,
  type Notebook,
  type PendingBootstrapAttempt,
} from './storage';
import {
  INDEX_CLOUD_LINKS_BY_CLOUD_ID,
  INDEX_OUTBOX_BY_NOTEBOOK_SEQ,
  RESEARCH_NOTEBOOKS_DB_NAME,
  STORE_BOOTSTRAP_ATTEMPTS,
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
      const req = indexedDB.open(RESEARCH_NOTEBOOKS_DB_NAME, 4);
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

  it('upgrades an existing v2 database to v3 cleanly without losing notebooks, cloud links, or outbox operations', async () => {
    const legacyNb: Notebook = {
      id: 'nb-v2-1',
      schema: 2,
      title: 'Existing v2 Notebook',
      created: '2026-11-22T00:00:00.000Z',
      updated: '2026-11-22T00:00:00.000Z',
      revision: 2,
      cells: [{ id: 'c1', type: 'markdown', source: 'V2 content', order: 0 }],
      edges: [],
    };
    const existingLink = makeLink(legacyNb.id, { lastSyncedLocalRevision: 2, syncState: 'pending' });
    const existingOp = {
      clientOpId: 'op-existing-123456',
      localNotebookId: legacyNb.id,
      cloudNotebookId: CLOUD_ID_1,
      localSeq: 1,
      baseRemoteRevision: 1,
      envelope: {
        protocolVersion: 1 as const,
        schemaVersion: 2 as const,
        clientOpId: 'op-existing-123456',
        opType: 'cell.upsert' as const,
        payload: { cellId: 'c1', cellType: 'markdown', source: 'V2 content' },
      },
      createdAt: '2026-11-22T01:00:00.000Z',
      attemptCount: 0,
    };

    const v2Db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(RESEARCH_NOTEBOOKS_DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore(STORE_NOTEBOOKS, { keyPath: 'id' });
        const linkStore = db.createObjectStore(STORE_CLOUD_LINKS, { keyPath: 'localNotebookId' });
        linkStore.createIndex(INDEX_CLOUD_LINKS_BY_CLOUD_ID, 'cloudNotebookId', { unique: true });
        const outboxStore = db.createObjectStore(STORE_SYNC_OUTBOX, { keyPath: 'clientOpId' });
        outboxStore.createIndex(INDEX_OUTBOX_BY_NOTEBOOK_SEQ, ['localNotebookId', 'localSeq'], {
          unique: true,
        });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = v2Db.transaction([STORE_NOTEBOOKS, STORE_CLOUD_LINKS, STORE_SYNC_OUTBOX], 'readwrite');
        tx.objectStore(STORE_NOTEBOOKS).put(legacyNb);
        tx.objectStore(STORE_CLOUD_LINKS).put(existingLink);
        tx.objectStore(STORE_SYNC_OUTBOX).put(existingOp);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      v2Db.close();
    }

    expect((await list()).notebooks).toEqual([legacyNb]);
    expect(await getCloudLink(legacyNb.id)).toEqual(existingLink);
    expect(await listOutboxOperations(legacyNb.id)).toHaveLength(1);
    expect(await listPendingBootstrapAttempts()).toEqual([]);
  });

  it('persists durable bootstrap attempts, preserves immutable clientOpId on retry, completes atomically, and rolls back on IDB errors', async () => {
    const nb = await save({
      ...create(),
      title: 'Bootstrap Recovery Notes',
      cells: [{ id: 'c1', type: 'markdown', source: 'Proof $e^{i\\pi}+1=0$', order: 0 }],
    });
    const attempt: PendingBootstrapAttempt = {
      localNotebookId: nb.id,
      cloudNotebookId: CLOUD_ID_1,
      cloudNotebookTitle: 'Cloud Destination',
      linkedAccountUserId: USER_ID,
      clientOpId: 'bootstrap-stable-id-0001',
      localRevision: nb.revision,
      contentSha256: 'a'.repeat(64),
      snapshotByteSize: 128,
      createdAt: '2026-11-23T01:00:00.000Z',
      lastAttemptAt: '2026-11-23T01:00:00.000Z',
      attemptCount: 1,
    };

    await savePendingBootstrapAttempt(attempt);
    expect(await getPendingBootstrapAttempt(nb.id)).toEqual(attempt);

    // Retry increments attemptCount while preserving immutable clientOpId & contentSha256.
    const retried = await recordPendingBootstrapRetryAttempt(nb.id, '2026-11-23T01:02:00.000Z');
    expect(retried?.clientOpId).toBe(attempt.clientOpId);
    expect(retried?.contentSha256).toBe(attempt.contentSha256);
    expect(retried?.attemptCount).toBe(2);

    // A second local notebook cannot reserve the same cloudNotebookId.
    const otherNb = await save({ ...create(), title: 'Other Local' });
    await expect(
      savePendingBootstrapAttempt({
        ...attempt,
        localNotebookId: otherNb.id,
        localRevision: otherNb.revision,
        clientOpId: 'bootstrap-other-id-0002',
      }),
    ).rejects.toThrow(/already has a pending cloud bootstrap/i);

    // Injected failure during atomic completion rolls back BOTH cloud_links and bootstrap_attempts.
    const origDelete = IDBObjectStore.prototype.delete;
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (
      this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore['delete']>
    ) {
      if (this.name === STORE_BOOTSTRAP_ATTEMPTS) {
        throw new DOMException('Simulated failure', 'QuotaExceededError');
      }
      return origDelete.apply(this, args);
    });
    await expect(
      completePendingBootstrapAtomically({
        localNotebookId: nb.id,
        cloudLink: makeLink(nb.id, { lastSyncedLocalRevision: nb.revision }),
      }),
    ).rejects.toThrow(/Simulated failure/);
    expect(await getCloudLink(nb.id)).toBeNull();
    expect((await getPendingBootstrapAttempt(nb.id))?.clientOpId).toBe(attempt.clientOpId);

    // Clean atomic completion writes cloud_links AND removes bootstrap_attempts together.
    await completePendingBootstrapAtomically({
      localNotebookId: nb.id,
      cloudLink: makeLink(nb.id, { lastSyncedLocalRevision: nb.revision }),
    });
    expect((await getCloudLink(nb.id))?.cloudNotebookId).toBe(CLOUD_ID_1);
    expect(await getPendingBootstrapAttempt(nb.id)).toBeNull();

    // Explicit delete on an unlinked attempt leaves notebook untouched.
    await savePendingBootstrapAttempt({
      ...attempt,
      localNotebookId: otherNb.id,
      cloudNotebookId: CLOUD_ID_2,
      localRevision: otherNb.revision,
      clientOpId: 'bootstrap-discard-id-0003',
    });
    await deletePendingBootstrapAttempt(otherNb.id);
    expect(await getPendingBootstrapAttempt(otherNb.id)).toBeNull();
  });

  it('materializes downloaded cloud notebooks atomically with collision-safe local IDs, zero cloud links, and rollback on failure', async () => {
    const existing = await save({
      ...create(),
      id: 'colliding-id-1',
      title: 'Existing Local Research',
      cells: [{ id: 'local-c1', type: 'markdown', source: 'Do not overwrite me', order: 0 }],
    });

    const ids = ['colliding-id-1', 'fresh-downloaded-id-2'];
    let idx = 0;
    const imported = await materializeDownloadedCloudNotebook({
      title: 'Downloaded Cloud Proof',
      document: {
        schemaVersion: 2,
        cells: [
          { id: 'c1', type: 'markdown', source: 'Axiom $\\forall x$', order: 0 },
          { id: 'c2', type: 'markdown', source: 'Theorem $\\sum_{n=1}^\\infty$', order: 1 },
        ],
        edges: [{ id: 'e1', kind: 'data', source: 'c1', target: 'c2' }],
      },
      generateLocalId: () => ids[idx++] ?? 'fallback-id',
    });

    // Collision avoided without mutating existing notebook; imported copy is unlinked.
    expect(imported.id).toBe('fresh-downloaded-id-2');
    expect(imported.cells).toHaveLength(2);
    expect(imported.edges).toEqual([{ id: 'e1', kind: 'data', source: 'c1', target: 'c2' }]);
    expect(await getCloudLink(imported.id)).toBeNull();

    const all = (await list()).notebooks;
    expect(all.find((n) => n.id === existing.id)?.cells[0]?.source).toBe('Do not overwrite me');
    expect(all.find((n) => n.id === imported.id)?.title).toBe('Downloaded Cloud Proof');

    // Injected QuotaExceededError rolls back cleanly without corrupting existing notebooks.
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => {
      throw new DOMException('Disk full', 'QuotaExceededError');
    });
    await expect(
      materializeDownloadedCloudNotebook({
        title: 'Should Rollback',
        document: {
          schemaVersion: 2,
          cells: [{ id: 'c9', type: 'markdown', source: 'Rollback', order: 0 }],
          edges: [],
        },
        generateLocalId: () => 'rolled-back-id',
      }),
    ).rejects.toThrow(/Disk full/);
    expect((await list()).notebooks).toHaveLength(2);
  });
});
