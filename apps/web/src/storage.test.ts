import 'fake-indexeddb/auto';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  StorageConflictError,
  create,
  list,
  save,
  saveNotebookEdges,
  valid,
  type Notebook,
  type NotebookV1,
  type PersistedEdge,
} from './storage';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal('indexedDB', new IDBFactory());
});

async function putRaw(record: unknown) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('research-notebooks');
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('notebooks')) {
        r.result.createObjectStore('notebooks', { keyPath: 'id' });
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('notebooks', 'readwrite');
      tx.objectStore('notebooks').put(record);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function getRaw(id: string): Promise<unknown> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('research-notebooks');
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('notebooks')) {
        r.result.createObjectStore('notebooks', { keyPath: 'id' });
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction('notebooks');
      const req = tx.objectStore('notebooks').get(id);
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

describe('local notebooks', () => {
  it('creates, renames, saves ordered cells and reopens', async () => {
    let n = await save(create());
    n.title = 'Prime observations';
    n.cells = [
      { id: crypto.randomUUID(), type: 'markdown', source: '# First', order: 0 },
      { id: crypto.randomUUID(), type: 'markdown', source: 'Second', order: 1 },
    ];
    n = await save(n);
    expect((await list()).notebooks.find((x) => x.id === n.id)).toEqual(n);
    n.cells = n.cells.slice(1).map((c, order) => ({ ...c, order }));
    n = await save(n);
    expect((await list()).notebooks.find((x) => x.id === n.id)?.cells).toEqual(n.cells);
  });

  it('rejects stale and simultaneous writes without overwriting', async () => {
    const n = await save(create());
    const results = await Promise.allSettled([
      save({ ...n, title: 'One' }),
      save({ ...n, title: 'Two' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expect(save(n)).rejects.toThrow('Another tab');
  });

  it('rejects malformed and future records', async () => {
    expect(valid(null)).toBe(false);
    expect(valid({ ...create(), schema: 3 })).toBe(false);
    const n = create();
    n.cells = [{ id: 'x', type: 'markdown', source: '', order: 1 }];
    expect(valid(n)).toBe(false);
    await expect(save(n)).rejects.toThrow('invalid');
  });

  it('leaves unsupported stored records untouched', async () => {
    await putRaw({ id: 'bad-record', schema: 99, untouched: true });
    expect((await list()).invalid).toBe(1);
    expect(await getRaw('bad-record')).toEqual({ id: 'bad-record', schema: 99, untouched: true });
  });

  it('reads legacy schema-1 notebooks without modifying stored bytes and lazily upgrades on save', async () => {
    const legacy: NotebookV1 = {
      id: 'legacy-nb-1',
      schema: 1,
      title: 'Legacy Research',
      created: '2026-11-10T00:00:00.000Z',
      updated: '2026-11-10T00:00:00.000Z',
      revision: 3,
      cells: [{ id: 'legacy-cell-1', type: 'markdown', source: 'Legacy $x^2$', order: 0 }],
    };
    await putRaw(legacy);

    const listed = await list();
    expect(listed.invalid).toBe(0);
    expect(listed.notebooks).toHaveLength(1);
    expect(listed.notebooks[0]).toEqual({ ...legacy, schema: 2, edges: [] });

    // Stored bytes in IndexedDB remain strictly untouched schema-1 until an authorized write.
    expect(await getRaw('legacy-nb-1')).toEqual(legacy);

    // Authorized save upgrades atomically to schema-2 while preserving content and identity.
    const upgraded = await save(listed.notebooks[0]);
    expect(upgraded.schema).toBe(2);
    expect(upgraded.revision).toBe(4);
    expect(upgraded.cells).toEqual(legacy.cells);
    expect(upgraded.edges).toEqual([]);
    expect(await getRaw('legacy-nb-1')).toEqual(upgraded);
  });

  it('persists schema-2 data dependencies, cyclic references, and missing-parent edges across reopen', async () => {
    const c1 = crypto.randomUUID();
    const c2 = crypto.randomUUID();
    const eData: PersistedEdge = { id: 'edge-data-1', kind: 'data', source: c1, target: c2 };
    const eRefA: PersistedEdge = { id: 'edge-ref-b', kind: 'reference', source: c2, target: c1 };
    const eRefB: PersistedEdge = { id: 'edge-ref-a', kind: 'reference', source: c1, target: c2 };

    let n: Notebook = {
      ...create(),
      title: 'Graph Notebook',
      cells: [
        { id: c1, type: 'markdown', source: '# A', order: 0 },
        { id: c2, type: 'markdown', source: '# B', order: 1 },
      ],
      edges: [eRefA, eData, eRefB],
    };
    n = await save(n);
    expect(n.edges.map((e) => e.id)).toEqual(['edge-data-1', 'edge-ref-a', 'edge-ref-b']);

    const reopened = (await list()).notebooks.find((item) => item.id === n.id)!;
    expect(reopened.edges).toEqual(n.edges);

    // Delete parent c1 while retaining the missing-parent data edge -> survives save and reopen.
    const afterDelete = await save({
      ...reopened,
      cells: [{ id: c2, type: 'markdown', source: '# B', order: 0 }],
      edges: [eData],
    });
    expect(afterDelete.edges).toEqual([eData]);
    expect((await list()).notebooks.find((item) => item.id === n.id)?.edges).toEqual([eData]);
  });

  it('rejects cyclic data dependencies, self-edges, duplicates, and ID collisions', async () => {
    const c1 = 'cell-a';
    const c2 = 'cell-b';
    const base: Notebook = {
      ...create(),
      cells: [
        { id: c1, type: 'markdown', source: 'A', order: 0 },
        { id: c2, type: 'markdown', source: 'B', order: 1 },
      ],
      edges: [],
    };

    const cyclic: Notebook = {
      ...base,
      edges: [
        { id: 'e1', kind: 'data', source: c1, target: c2 },
        { id: 'e2', kind: 'data', source: c2, target: c1 },
      ],
    };
    expect(valid(cyclic)).toBe(false);
    await expect(save(cyclic)).rejects.toThrow('invalid');

    const selfLoop: Notebook = {
      ...base,
      edges: [{ id: 'e1', kind: 'data', source: c1, target: c1 }],
    };
    expect(valid(selfLoop)).toBe(false);

    const dupSemantic: Notebook = {
      ...base,
      edges: [
        { id: 'e1', kind: 'data', source: c1, target: c2 },
        { id: 'e2', kind: 'data', source: c1, target: c2 },
      ],
    };
    expect(valid(dupSemantic)).toBe(false);

    const idCollision: Notebook = {
      ...base,
      edges: [{ id: c1, kind: 'data', source: c1, target: c2 }],
    };
    expect(valid(idCollision)).toBe(false);
  });

  it('saveNotebookEdges commits edges atomically without touching stored title/cells, rejects unsaved cells, and rejects conflicts', async () => {
    const c1 = crypto.randomUUID();
    const c2 = crypto.randomUUID();
    const saved = await save({
      ...create(),
      title: 'Committed Title',
      cells: [
        { id: c1, type: 'markdown', source: 'Committed source 1', order: 0 },
        { id: c2, type: 'markdown', source: 'Committed source 2', order: 1 },
      ],
      edges: [],
    });

    const edge: PersistedEdge = { id: crypto.randomUUID(), kind: 'data', source: c1, target: c2 };
    const res = await saveNotebookEdges(saved.id, saved.revision, [edge]);
    expect(res.revision).toBe(saved.revision + 1);
    expect(res.edges).toEqual([edge]);

    // Stored title and cells remain strictly unchanged.
    const reloaded = (await list()).notebooks.find((x) => x.id === saved.id)!;
    expect(reloaded.title).toBe('Committed Title');
    expect(reloaded.cells).toEqual(saved.cells);
    expect(reloaded.edges).toEqual([edge]);

    // Rejects new edge pointing to an unsaved/nonexistent cell.
    await expect(
      saveNotebookEdges(saved.id, res.revision, [
        edge,
        { id: crypto.randomUUID(), kind: 'data', source: c2, target: 'unsaved-cell-3' },
      ]),
    ).rejects.toThrow('unsaved cell');

    // Rejects stale revision conflict with StorageConflictError without overwriting stored edges.
    await expect(saveNotebookEdges(saved.id, saved.revision, [])).rejects.toBeInstanceOf(
      StorageConflictError,
    );
    expect((await list()).notebooks.find((x) => x.id === saved.id)?.edges).toEqual([edge]);

    // Rolls back cleanly on an interrupted/aborted IndexedDB write.
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(saveNotebookEdges(saved.id, res.revision, [])).rejects.toThrow();
    spy.mockRestore();
    expect((await list()).notebooks.find((x) => x.id === saved.id)?.edges).toEqual([edge]);
  });
});

describe('Markdown safety', () => {
  it('renders headings lists code links and emphasis without raw HTML or unsafe URLs', () => {
    const html = renderToStaticMarkup(
      createElement(
        Markdown,
        { skipHtml: true },
        '# Title\n\n- **bold**\n\n```js\nalert(1)\n```\n\n[safe](https://example.com) [bad](javascript:alert%281%29)\n\n<script>alert(1)</script><img src=x onerror=alert(1)>',
      ),
    );
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<code');
    expect(html).toContain('https://example.com');
    expect(html).not.toMatch(/<script|<img|javascript:|onerror=/);
  });
});
