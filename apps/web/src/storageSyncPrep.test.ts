import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { prepareExport, prepareImport, commitImport } from './application/backup';
import { create, save, valid, type Notebook, type NotebookV1 } from './storage';
import {
  INDEX_CLOUD_LINKS_BY_CLOUD_ID,
  INDEX_OUTBOX_BY_NOTEBOOK_SEQ,
  RESEARCH_NOTEBOOKS_DB_NAME,
  STORE_CLOUD_LINKS,
  STORE_NOTEBOOKS,
  STORE_SYNC_OUTBOX,
  UnsupportedStorageVersionError,
  atomicSaveNotebookAndEnqueueOutbox,
  enqueueDormantOutboxOp,
  getDormantCloudLink,
  listDormantOutboxOpsForNotebook,
  openResearchNotebooksV2,
  putDormantCloudLink,
  transitionCloudLinkOnRevocation,
  validateCloudNotebookLink,
  validateOutboxOperation,
  type CloudNotebookLink,
  type OutboxOperationRecord,
} from './storageSyncPrep';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

async function seedV1Database(
  records: unknown[],
  dbName: string = RESEARCH_NOTEBOOKS_DB_NAME,
): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('notebooks', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    if (records.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('notebooks', 'readwrite');
        const store = tx.objectStore('notebooks');
        for (const rec of records) store.put(rec);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    }
  } finally {
    db.close();
  }
}

async function readAllRawNotebooks(db: IDBDatabase): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NOTEBOOKS, 'readonly');
    const req = tx.objectStore(STORE_NOTEBOOKS).getAll();
    tx.oncomplete = () => resolve(req.result as unknown[]);
    tx.onerror = () => reject(tx.error);
  });
}

describe('WEB-015-PREP Dormant IndexedDB v2 Upgrade & Validation', () => {
  it('upgrades safely from empty v1, single v1, multi-notebook + edges v1, legacy NotebookV1, and reopens idempotently at v2', async () => {
    // 1. Empty v1 -> v2
    await seedV1Database([], 'mrn-prep-empty');
    const emptyV2 = await openResearchNotebooksV2('mrn-prep-empty');
    expect(emptyV2.version).toBe(2);
    expect(Array.from(emptyV2.objectStoreNames).sort()).toEqual([
      STORE_CLOUD_LINKS,
      STORE_NOTEBOOKS,
      STORE_SYNC_OUTBOX,
    ]);
    emptyV2.close();

    // Reopen already-at-v2 idempotently
    const reopenV2 = await openResearchNotebooksV2('mrn-prep-empty');
    expect(reopenV2.version).toBe(2);
    reopenV2.close();

    // 2. Populated v1 with legacy NotebookV1, NotebookV2 + dependency edges, and imported legacy IDs
    const legacyV1: NotebookV1 = {
      id: 'legacy_nb_01',
      schema: 1,
      title: 'Legacy V1 Notebook',
      created: '2026-11-10T00:00:00.000Z',
      updated: '2026-11-10T00:00:00.000Z',
      revision: 2,
      cells: [{ id: 'legacy_cell_1', type: 'markdown', source: 'Legacy $x^2$', order: 0 }],
    };
    const v2WithEdges: Notebook = {
      id: 'nb_graph_02',
      schema: 2,
      title: 'Graph Notebook',
      created: '2026-11-15T00:00:00.000Z',
      updated: '2026-11-15T00:00:00.000Z',
      revision: 4,
      cells: [
        { id: 'c_a', type: 'markdown', source: '# A', order: 0 },
        { id: 'c_b', type: 'markdown', source: '# B', order: 1 },
      ],
      edges: [
        { id: 'e_1', kind: 'data', source: 'c_a', target: 'c_b' },
        { id: 'e_2', kind: 'reference', source: 'c_b', target: 'c_a' },
      ],
    };
    await seedV1Database([legacyV1, v2WithEdges], 'mrn-prep-populated');

    const upgraded = await openResearchNotebooksV2('mrn-prep-populated');
    try {
      const stored = await readAllRawNotebooks(upgraded);
      // Exact bytes preserved untouched (neither legacyV1 nor v2WithEdges rewritten during upgrade)
      expect(stored).toContainEqual(legacyV1);
      expect(stored).toContainEqual(v2WithEdges);
      expect(stored.every((r) => valid(r))).toBe(true);

      // Verify expected indexes exist on new dormant stores
      const linkTx = upgraded.transaction(STORE_CLOUD_LINKS, 'readonly');
      expect(linkTx.objectStore(STORE_CLOUD_LINKS).indexNames.contains(INDEX_CLOUD_LINKS_BY_CLOUD_ID)).toBe(true);
      const outboxTx = upgraded.transaction(STORE_SYNC_OUTBOX, 'readonly');
      expect(outboxTx.objectStore(STORE_SYNC_OUTBOX).indexNames.contains(INDEX_OUTBOX_BY_NOTEBOOK_SEQ)).toBe(true);
    } finally {
      upgraded.close();
    }
  });

  it('fails safely with UnsupportedStorageVersionError when encountering a future v3 database without deleting newer data', async () => {
    const dbName = 'mrn-prep-future-v3';
    const futureDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 3);
      req.onupgradeneeded = () => {
        const s = req.result.createObjectStore('notebooks', { keyPath: 'id' });
        s.put({ id: 'future-note', futureField: true });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    futureDb.close();

    await expect(openResearchNotebooksV2(dbName)).rejects.toBeInstanceOf(
      UnsupportedStorageVersionError,
    );

    // Verify future v3 data remains completely intact
    const verifyFuture = await new Promise<unknown>((resolve, reject) => {
      const req = indexedDB.open(dbName, 3);
      req.onsuccess = () => {
        const tx = req.result.transaction('notebooks', 'readonly');
        const g = tx.objectStore('notebooks').get('future-note');
        tx.oncomplete = () => {
          req.result.close();
          resolve(g.result);
        };
      };
      req.onerror = () => reject(req.error);
    });
    expect(verifyFuture).toEqual({ id: 'future-note', futureField: true });
  });

  it('validates dormant CloudNotebookLink & OutboxOperation contracts and enforces duplicate rejection, ordering, and multi-store atomic rollback', async () => {
    const validLink: CloudNotebookLink = {
      localNotebookId: 'legacy_nb_01',
      cloudNotebookId: '11111111-1111-4111-8111-111111111111',
      linkedAccountUserId: '22222222-2222-4222-8222-222222222222',
      syncConsentAt: '2026-11-21T20:00:00.000Z',
      lastSyncedRemoteRevision: 0,
      lastSyncedLocalRevision: 2,
      syncState: 'idle',
    };
    expect(validateCloudNotebookLink(validLink).ok).toBe(true);

    // Rejects privilege / credential injection
    expect(validateCloudNotebookLink({ ...validLink, role: 'owner' }).ok).toBe(false);
    expect(validateCloudNotebookLink({ ...validLink, accessToken: 'secret' }).ok).toBe(false);
    expect(validateCloudNotebookLink({ ...validLink, cloudNotebookId: 'not-a-uuid' }).ok).toBe(false);

    const makeOutboxOp = (
      clientOpId: string,
      localSeq: number,
      localNotebookId = 'legacy_nb_01',
    ): OutboxOperationRecord => ({
      clientOpId,
      localNotebookId,
      cloudNotebookId: '11111111-1111-4111-8111-111111111111',
      localSeq,
      baseRemoteRevision: 1,
      envelope: {
        protocolVersion: 1,
        schemaVersion: 2,
        clientOpId,
        opType: 'cell.upsert',
        payload: { cellId: 'c1', cellType: 'markdown', source: `Edit ${localSeq}` },
      },
      createdAt: '2026-11-21T20:01:00.000Z',
      attemptCount: 0,
    });

    // Rejects embedded execution outputs inside outbox envelope payload
    const badExecOp = makeOutboxOp('op-bad-exec-01', 1);
    expect(
      validateOutboxOperation({
        ...badExecOp,
        envelope: {
          ...badExecOp.envelope,
          payload: { ...badExecOp.envelope.payload, outputs: ['42'] },
        },
      }).ok,
    ).toBe(false);

    const db = await openResearchNotebooksV2('mrn-prep-outbox');
    try {
      await putDormantCloudLink(db, validLink);
      expect(await getDormantCloudLink(db, 'legacy_nb_01')).toEqual(validLink);

      // OQ-SYNC-01 pure revocation transition: marks link revoked without mutating input or deleting local copy
      const revokedLink = transitionCloudLinkOnRevocation(validLink);
      expect(revokedLink.syncState).toBe('revoked');
      expect(revokedLink.localNotebookId).toBe(validLink.localNotebookId);
      expect(validLink.syncState).toBe('idle');
      expect(validateCloudNotebookLink(revokedLink).ok).toBe(true);
      await putDormantCloudLink(db, revokedLink);
      expect((await getDormantCloudLink(db, 'legacy_nb_01'))?.syncState).toBe('revoked');

      // Enqueue out of seq order -> index query returns strictly ordered by localSeq & notebook-scoped
      await enqueueDormantOutboxOp(db, makeOutboxOp('op-seq-0002', 2));
      await enqueueDormantOutboxOp(db, makeOutboxOp('op-seq-0001', 1));
      await enqueueDormantOutboxOp(db, makeOutboxOp('op-other-0001', 1, 'other_nb_02'));

      const nb1Ops = await listDormantOutboxOpsForNotebook(db, 'legacy_nb_01');
      expect(nb1Ops.map((o) => o.localSeq)).toEqual([1, 2]);
      expect(nb1Ops.map((o) => o.clientOpId)).toEqual(['op-seq-0001', 'op-seq-0002']);

      // Duplicate clientOpId rejected atomically
      await expect(enqueueDormantOutboxOp(db, makeOutboxOp('op-seq-0001', 3))).rejects.toThrow();

      // Atomic multi-store rollback: if outbox insert fails (duplicate clientOpId), notebook write ALSO rolls back!
      const committedNb: Notebook = {
        id: 'nb_atomic_01',
        schema: 2,
        title: 'Original Title',
        created: '2026-11-21T20:00:00.000Z',
        updated: '2026-11-21T20:00:00.000Z',
        revision: 1,
        cells: [],
        edges: [],
      };
      await atomicSaveNotebookAndEnqueueOutbox(
        db,
        committedNb,
        makeOutboxOp('op-atomic-01', 1, 'nb_atomic_01'),
      );

      // Attempt update with colliding clientOpId -> ENTIRE transaction aborts; title remains 'Original Title'!
      await expect(
        atomicSaveNotebookAndEnqueueOutbox(
          db,
          { ...committedNb, title: 'Should Roll Back', revision: 2 },
          makeOutboxOp('op-atomic-01', 2, 'nb_atomic_01'),
        ),
      ).rejects.toThrow();

      const storedAfterRollback = (await readAllRawNotebooks(db)).find(
        (n) => (n as Notebook).id === 'nb_atomic_01',
      ) as Notebook;
      expect(storedAfterRollback.title).toBe('Original Title');
      expect(storedAfterRollback.revision).toBe(1);
    } finally {
      db.close();
    }
  });

  it('keeps Backup v2 exports strictly account-free and portable; restored notebooks remain local-only', async () => {
    // Ordinary local notebook saved via existing v1 storage.ts
    const saved = await save({
      ...create(),
      title: 'Portable Research Draft',
      cells: [{ id: 'c-1', type: 'markdown', source: '$$E = mc^2$$', order: 0 }],
      edges: [],
    });

    const exported = await prepareExport();
    expect(exported).toContain('Portable Research Draft');
    expect(exported).not.toContain('cloud_links');
    expect(exported).not.toContain('sync_outbox');
    expect(exported).not.toContain('linkedAccountUserId');
    expect(exported).not.toContain('cloudNotebookId');

    // Restore into a clean device -> local-only copy with new local ID, zero cloud links
    globalThis.indexedDB = new IDBFactory();
    const preview = await prepareImport(exported);
    const restored = await commitImport(preview);
    expect(restored).toHaveLength(1);
    expect(restored[0].title).toBe('Portable Research Draft');
    expect(restored[0].id).not.toBe(saved.id);
  });
});
