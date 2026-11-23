import { beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { prepareExport, prepareImport, commitImport, BACKUP_LIMITS } from './backup';
import { create, save, list, insertCopies, type Notebook, type PersistedEdge } from '../storage';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal('indexedDB', new IDBFactory());
});

const source = '<script>never()</script>\n$\\alpha$\n```lean\nunsafe\n```';
const note = (): Notebook => ({
  ...create(),
  cells: [{ id: crypto.randomUUID(), type: 'markdown' as const, source, order: 0 }],
  edges: [],
});

async function payload() {
  await save(note());
  return prepareExport(new Date('2026-11-13T00:00:00Z'));
}

it('exports deterministic complete content (version 2) and prepares without writing', async () => {
  const text = await payload();
  expect(JSON.parse(text).version).toBe(2);
  expect(await prepareExport(new Date('2026-11-13T00:00:00Z'))).toBe(text);
  const p = prepareImport(text);
  expect(p.cells).toBe(1);
  expect(p.edges).toBe(0);
  expect((await list()).notebooks).toHaveLength(1);
  expect(Object.isFrozen(p.titles)).toBe(true);
});

it('imports legacy version 1 backups and upgrades copies cleanly to schema 2', async () => {
  const legacyBackup = JSON.stringify({
    format: 'mathematical-research-notebook-backup',
    version: 1,
    exportedAt: '2026-11-13T00:00:00.000Z',
    notebooks: [
      {
        id: 'legacy-1',
        schema: 1,
        title: 'Legacy Research',
        created: '2026-11-13T00:00:00.000Z',
        updated: '2026-11-13T00:00:00.000Z',
        revision: 2,
        cells: [{ id: 'legacy-cell', type: 'markdown', source, order: 0 }],
      },
    ],
  });
  const preview = prepareImport(legacyBackup);
  expect(preview.notebooks).toBe(1);
  expect(preview.cells).toBe(1);
  expect(preview.edges).toBe(0);
  const [imported] = await commitImport(preview);
  expect(imported.schema).toBe(2);
  expect(imported.edges).toEqual([]);
  expect(imported.id).not.toBe('legacy-1');
  expect(imported.cells[0].id).not.toBe('legacy-cell');
  expect(imported.cells[0].source).toBe(source);
});

it('round trips data dependencies, cyclic references, and missing-parent grouping with fresh remapped UUIDs', async () => {
  const c1 = crypto.randomUUID();
  const c2 = crypto.randomUUID();
  const c3 = crypto.randomUUID();
  const deletedParent = crypto.randomUUID();
  const edges: PersistedEdge[] = [
    { id: crypto.randomUUID(), kind: 'data', source: c1, target: c2 },
    { id: crypto.randomUUID(), kind: 'reference', source: c1, target: c2 },
    { id: crypto.randomUUID(), kind: 'reference', source: c2, target: c1 },
    // Two children sharing the same deleted missing parent
    { id: crypto.randomUUID(), kind: 'data', source: deletedParent, target: c2 },
    { id: crypto.randomUUID(), kind: 'data', source: deletedParent, target: c3 },
  ];
  const original = await save({
    ...create(),
    title: 'Graph Export',
    cells: [
      { id: c1, type: 'markdown', source: '# A', order: 0 },
      { id: c2, type: 'markdown', source: '# B', order: 1 },
      { id: c3, type: 'markdown', source: '# C', order: 2 },
    ],
    edges,
  });

  const exported = await prepareExport(new Date('2026-11-19T00:00:00Z'));
  const preview = prepareImport(exported);
  expect(preview.notebooks).toBe(1);
  expect(preview.cells).toBe(3);
  expect(preview.edges).toBe(5);

  const [copy] = await commitImport(preview);
  expect(copy.id).not.toBe(original.id);
  const [nc1, nc2, nc3] = copy.cells.map((c) => c.id);
  expect(new Set([nc1, nc2, nc3, c1, c2, c3]).size).toBe(6);

  // Edge IDs are all freshly minted and distinct from originals.
  const originalEdgeIds = new Set(original.edges.map((e) => e.id));
  for (const edge of copy.edges) {
    expect(originalEdgeIds.has(edge.id)).toBe(false);
  }

  // Live data edge and bidirectional references remapped accurately.
  expect(copy.edges.some((e) => e.kind === 'data' && e.source === nc1 && e.target === nc2)).toBe(true);
  expect(copy.edges.some((e) => e.kind === 'reference' && e.source === nc1 && e.target === nc2)).toBe(true);
  expect(copy.edges.some((e) => e.kind === 'reference' && e.source === nc2 && e.target === nc1)).toBe(true);

  // Both missing-parent edges share ONE new synthetic missing-parent UUID that never collides with live cells.
  const copyLiveIds = new Set([nc1, nc2, nc3, c1, c2, c3]);
  const missingEdges = copy.edges.filter((e) => !copyLiveIds.has(e.source));
  expect(missingEdges).toHaveLength(2);
  expect(missingEdges[0].source).toBe(missingEdges[1].source);
  expect(missingEdges[0].source).not.toBe(deletedParent);
  expect(new Set(missingEdges.map((e) => e.target))).toEqual(new Set([nc2, nc3]));
});

it('round trips exact inert source with new IDs and repeated explicit copies', async () => {
  const text = await payload();
  const before = (await list()).notebooks[0];
  for (let i = 0; i < 2; i++) {
    const p = prepareImport(text);
    const [n] = await commitImport(p);
    expect(n.id).not.toBe(before.id);
    expect(n.cells[0].id).not.toBe(before.cells[0].id);
    expect(n.cells[0].source).toBe(source);
    expect(n.revision).toBe(1);
    await expect(commitImport(p)).rejects.toThrow('consumed');
  }
  expect((await list()).notebooks).toHaveLength(3);
  expect((await list()).notebooks.find((n) => n.id === before.id)).toEqual(before);
});

it('sorts notebooks by ID without reordering cells', async () => {
  await save({ ...note(), id: 'z' });
  await save({ ...note(), id: 'a' });
  expect(
    JSON.parse(await prepareExport()).notebooks.map((n: { id: string }) => n.id),
  ).toEqual(['a', 'z']);
});

it('rejects malformed JSON and oversized bytes', () => {
  for (const text of ['{', 'null', '[]', 'x'.repeat(BACKUP_LIMITS.bytes + 1)]) {
    expect(() => prepareImport(text)).toThrow();
  }
});

it('rejects future versions, extras, duplicate IDs, cyclic data edges, and invalid shapes/order/types', async () => {
  const c1 = 'cell-one';
  const c2 = 'cell-two';
  await save({
    ...create(),
    cells: [
      { id: c1, type: 'markdown', source: '1', order: 0 },
      { id: c2, type: 'markdown', source: '2', order: 1 },
    ],
    edges: [{ id: 'edge-1', kind: 'data', source: c1, target: c2 }],
  });
  const original = JSON.parse(await prepareExport(new Date('2026-11-19T00:00:00Z')));

  for (const change of [
    (x: any) => (x.version = 3),
    (x: any) => (x.extra = true),
    (x: any) => (x.notebooks[0].schema = 3),
    (x: any) => (x.notebooks[0].schema = 1),
    (x: any) => x.notebooks.push(x.notebooks[0]),
    (x: any) => (x.notebooks[0].cells[0].id = x.notebooks[0].id),
    (x: any) => (x.notebooks[0].cells[0].order = 9),
    (x: any) => (x.notebooks[0].cells[0].type = 'lean'),
    (x: any) => (x.notebooks[0].cells = null),
    (x: any) => (x.notebooks[0].title = ''),
    // Cyclic data dependency
    (x: any) => x.notebooks[0].edges.push({ id: 'edge-2', kind: 'data', source: c2, target: c1 }),
    // Duplicate semantic edge
    (x: any) => x.notebooks[0].edges.push({ id: 'edge-dup', kind: 'data', source: c1, target: c2 }),
    // Duplicate edge ID
    (x: any) => x.notebooks[0].edges.push({ id: 'edge-1', kind: 'reference', source: c1, target: c2 }),
    // Edge ID collides with cell ID
    (x: any) => (x.notebooks[0].edges[0].id = c1),
    // Extra property on edge
    (x: any) => (x.notebooks[0].edges[0].extra = true),
    // Invalid edge kind
    (x: any) => (x.notebooks[0].edges[0].kind = 'invalid'),
  ]) {
    const x = structuredClone(original);
    change(x);
    expect(() => prepareImport(JSON.stringify(x))).toThrow();
  }
});

it('rejects collection/string/edge limits and pollution-shaped fields', async () => {
  const text = await payload();
  const x = JSON.parse(text);
  x.notebooks[0].cells[0].source = 'x'.repeat(BACKUP_LIMITS.source + 1);
  expect(() => prepareImport(JSON.stringify(x))).toThrow('oversized');
  x.notebooks[0].cells[0].source = 'ok';
  x.notebooks = Array(101).fill(x.notebooks[0]);
  expect(() => prepareImport(JSON.stringify(x))).toThrow('count');

  const tooManyEdges = JSON.parse(text);
  tooManyEdges.notebooks[0].edges = Array.from({ length: BACKUP_LIMITS.edgesPerNotebook + 1 }, (_, i) => ({
    id: `e-${i}`,
    kind: 'reference',
    source: 'a',
    target: 'b',
  }));
  expect(() => prepareImport(JSON.stringify(tooManyEdges))).toThrow('edge');

  expect(() =>
    prepareImport(
      ((rawText) =>
        rawText.replace('"version": 2', '"__proto__": {"polluted": true}, "version": 2'))(text),
    ),
  ).toThrow('fields');
  expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
});

it('rolls back a whole batch on duplicate existing key', async () => {
  const existing = await save(note());
  const fresh = note();
  await expect(insertCopies([fresh, { ...existing, revision: 0 }])).rejects.toThrow('aborted');
  expect((await list()).notebooks).toEqual([existing]);
});

it('keeps concurrent owner changes and rejects concurrent consumption', async () => {
  const text = await payload();
  const p = prepareImport(text);
  await save(note());
  const a = commitImport(p);
  await expect(commitImport(p)).rejects.toThrow('committing');
  await a;
  expect((await list()).notebooks).toHaveLength(3);
});

it('reports unavailable storage without consuming preparation', async () => {
  const p = prepareImport(await payload());
  const factory = indexedDB;
  vi.stubGlobal('indexedDB', undefined);
  await expect(prepareExport()).rejects.toThrow('complete library');
  await expect(commitImport(p)).rejects.toThrow('no copies');
  vi.stubGlobal('indexedDB', factory);
  await commitImport(p);
});

it('refuses export when any stored record is unsupported', async () => {
  await payload();
  const db = await new Promise<IDBDatabase>((r, reject) => {
    const q = indexedDB.open('research-notebooks');
    q.onsuccess = () => r(q.result);
    q.onerror = () => reject(q.error);
  });
  await new Promise<void>((r) => {
    const t = db.transaction('notebooks', 'readwrite');
    t.objectStore('notebooks').add({ id: 'future', schema: 99 });
    t.oncomplete = () => r();
  });
  db.close();
  await expect(prepareExport()).rejects.toThrow('unsupported');
});

it('aborts all copies on injected quota failure and permits explicit retry', async () => {
  const text = await payload();
  const spy = vi
    .spyOn(IDBObjectStore.prototype, 'add')
    .mockImplementation(function (this: IDBObjectStore) {
      throw new DOMException('full', 'QuotaExceededError');
    });
  const p = prepareImport(text);
  await expect(commitImport(p)).rejects.toThrow('no copies');
  spy.mockRestore();
  expect((await list()).notebooks).toHaveLength(1);
  await commitImport(p);
});

it('classifies exact duplicates with remapped IDs, distinguishes same-title edits and missing-parent groups, and supports selective/zero-write import', async () => {
  const c1 = crypto.randomUUID();
  const c2 = crypto.randomUUID();
  const c3 = crypto.randomUUID();
  const deletedParent = crypto.randomUUID();

  // Existing library notebook with live data edge + shared missing-parent group on c2 & c3
  const existing = await save({
    ...create(),
    title: 'Shared Theory',
    cells: [
      { id: c1, type: 'markdown', source: '# Axiom', order: 0 },
      { id: c2, type: 'markdown', source: '# Lemma', order: 1 },
      { id: c3, type: 'markdown', source: '# Corollary', order: 2 },
    ],
    edges: [
      { id: crypto.randomUUID(), kind: 'data', source: c1, target: c2 },
      { id: crypto.randomUUID(), kind: 'data', source: deletedParent, target: c2 },
      { id: crypto.randomUUID(), kind: 'data', source: deletedParent, target: c3 },
    ],
  });

  // Candidate 0: exact duplicate with completely different notebook/cell/edge/missing-parent UUIDs and timestamps
  const r1 = crypto.randomUUID();
  const r2 = crypto.randomUUID();
  const r3 = crypto.randomUUID();
  const remappedMissing = crypto.randomUUID();
  const exactCopy: Notebook = {
    id: crypto.randomUUID(),
    schema: 2,
    title: 'Shared Theory',
    created: '2020-01-01T00:00:00.000Z',
    updated: '2020-01-02T00:00:00.000Z',
    revision: 9,
    cells: [
      { id: r1, type: 'markdown', source: '# Axiom', order: 0 },
      { id: r2, type: 'markdown', source: '# Lemma', order: 1 },
      { id: r3, type: 'markdown', source: '# Corollary', order: 2 },
    ],
    edges: [
      { id: crypto.randomUUID(), kind: 'data', source: r1, target: r2 },
      { id: crypto.randomUUID(), kind: 'data', source: remappedMissing, target: r2 },
      { id: crypto.randomUUID(), kind: 'data', source: remappedMissing, target: r3 },
    ],
  };

  // Candidate 1: same title & cells, but TWO distinct missing parents instead of ONE shared group -> possible_match!
  const s1 = crypto.randomUUID();
  const s2 = crypto.randomUUID();
  const s3 = crypto.randomUUID();
  const diffMissingGrouping: Notebook = {
    id: crypto.randomUUID(),
    schema: 2,
    title: 'Shared Theory',
    created: '2026-11-19T00:00:00.000Z',
    updated: '2026-11-19T00:00:00.000Z',
    revision: 1,
    cells: [
      { id: s1, type: 'markdown', source: '# Axiom', order: 0 },
      { id: s2, type: 'markdown', source: '# Lemma', order: 1 },
      { id: s3, type: 'markdown', source: '# Corollary', order: 2 },
    ],
    edges: [
      { id: crypto.randomUUID(), kind: 'data', source: s1, target: s2 },
      { id: crypto.randomUUID(), kind: 'data', source: crypto.randomUUID(), target: s2 },
      { id: crypto.randomUUID(), kind: 'data', source: crypto.randomUUID(), target: s3 },
    ],
  };

  // Candidate 2: same title, different Markdown content -> possible_match!
  const sameTitleDifferentContent: Notebook = {
    id: crypto.randomUUID(),
    schema: 2,
    title: 'Shared Theory',
    created: '2026-11-19T00:00:00.000Z',
    updated: '2026-11-19T00:00:00.000Z',
    revision: 1,
    cells: [{ id: crypto.randomUUID(), type: 'markdown', source: '# Revised Axiom', order: 0 }],
    edges: [],
  };

  // Candidate 3: completely new notebook -> new!
  const brandNew: Notebook = {
    id: crypto.randomUUID(),
    schema: 2,
    title: 'Fresh Notebook',
    created: '2026-11-19T00:00:00.000Z',
    updated: '2026-11-19T00:00:00.000Z',
    revision: 1,
    cells: [{ id: crypto.randomUUID(), type: 'markdown', source: '# New', order: 0 }],
    edges: [],
  };

  // Candidate 4: orphaned edge between two missing nodes -> conservatively possible_match!
  const orphanPair: Notebook = {
    id: crypto.randomUUID(),
    schema: 2,
    title: 'Shared Theory',
    created: '2026-11-19T00:00:00.000Z',
    updated: '2026-11-19T00:00:00.000Z',
    revision: 1,
    cells: [
      { id: crypto.randomUUID(), type: 'markdown', source: '# Axiom', order: 0 },
      { id: crypto.randomUUID(), type: 'markdown', source: '# Lemma', order: 1 },
      { id: crypto.randomUUID(), type: 'markdown', source: '# Corollary', order: 2 },
    ],
    edges: [{ id: crypto.randomUUID(), kind: 'data', source: crypto.randomUUID(), target: crypto.randomUUID() }],
  };

  const backupJson = JSON.stringify({
    format: 'mathematical-research-notebook-backup',
    version: 2,
    exportedAt: '2026-11-20T00:00:00.000Z',
    notebooks: [exactCopy, diffMissingGrouping, sameTitleDifferentContent, brandNew, orphanPair],
  });

  const preview = prepareImport(backupJson, [existing]);
  expect(preview.exactDuplicates).toBe(1);
  expect(preview.possibleMatches).toBe(3);
  expect(preview.items.map((i) => i.status)).toEqual([
    'exact_duplicate',
    'possible_match',
    'possible_match',
    'new',
    'possible_match',
  ]);
  expect(preview.items[0].defaultSelected).toBe(false);
  expect(preview.items[1].defaultSelected).toBe(true);
  expect(preview.items[2].defaultSelected).toBe(true);
  expect(preview.items[3].defaultSelected).toBe(true);
  expect(preview.items[4].defaultSelected).toBe(true);

  // Zero-selection import performs NO IndexedDB writes.
  const addSpy = vi.spyOn(IDBObjectStore.prototype, 'add');
  const zeroResult = await commitImport(preview, { selectedIndices: [] });
  expect(zeroResult).toEqual([]);
  expect(addSpy).not.toHaveBeenCalled();
  expect((await list()).notebooks).toEqual([existing]);
  addSpy.mockRestore();

  // Selective import of only the new notebook + explicit import of the exact duplicate.
  const preview2 = prepareImport(backupJson, [existing]);
  const selected = await commitImport(preview2, { selectedIndices: [0, 3] });
  expect(selected).toHaveLength(2);
  expect(selected.map((n) => n.title)).toEqual(['Shared Theory', 'Fresh Notebook']);
  const after = (await list()).notebooks;
  expect(after).toHaveLength(3);
  expect(after.find((n) => n.id === existing.id)).toEqual(existing);
});

it('rejects forged preparation objects', async () => {
  await expect(
    commitImport({
      envelopeVersion: 2,
      notebooks: 1,
      cells: 0,
      edges: 0,
      hasNonMarkdownCells: false,
      cellKindCounts: { markdown: 0, plot: 0, python: 0, lean: 0 },
      titles: [],
      items: [],
      exactDuplicates: 0,
      possibleMatches: 0,
    }),
  ).rejects.toThrow('missing');
});
