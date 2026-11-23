import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BackupError,
  commitImport,
  evaluateBackupExportCompatibility,
  prepareExport,
  prepareImport,
} from './application/backup';
import {
  createInitialSessionSyncState,
  hydrateSessionForNotebook,
} from './application/notebookSessionSync';
import {
  buildBootstrapSnapshotEnvelope,
  convertLocalNotebookToSharedDocument,
  diffNotebooksToDocumentOperations,
  evaluateCloudSyncCompatibility,
} from './application/syncDocumentAdapter';
import {
  DEFAULT_LEAN_CELL_CONFIG,
  DEFAULT_PLOT_CELL_CONFIG,
  DEFAULT_PYTHON_CELL_CONFIG,
  createLeanCell,
  createMarkdownCell,
  createPlotCell,
  createPythonCell,
} from './domain/notebookCells';
import {
  createMultiCellNotebookDraft,
  migrateNotebookToV3,
  type NotebookV3,
} from './domain/notebookSchema';
import {
  MixedCellOverwriteError,
  StorageConflictError,
  create,
  getCloudLink,
  getStoredNotebook,
  list,
  listAllStoredNotebooks,
  listOutboxOperations,
  save,
  saveCloudLink,
  saveMultiCellNotebook,
  saveNotebookEdges,
  type Notebook,
  type NotebookV1,
} from './storage';

const CLOUD_UUID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal('indexedDB', new IDBFactory());
});

async function inspectDatabaseMeta(): Promise<{ version: number; stores: string[] }> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('research-notebooks');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const version = db.version;
  const stores = Array.from(db.objectStoreNames).sort();
  db.close();
  return { version, stores };
}

function buildFourCellNotebook(id = 'nb-four-cell-1'): NotebookV3 {
  const md = createMarkdownCell({ id: 'c_md', source: '# Spectral Problem\n\n$\\lambda_1 > 0$', order: 0 });
  const plot = createPlotCell({
    id: 'c_plot',
    source: 'sin(x) / x',
    order: 1,
    config: { xMin: -12, xMax: 12, samples: 300 },
  });
  const py = createPythonCell({ id: 'c_py', source: 'import math\nval = math.pi ** 2 / 6\n', order: 2 });
  const lean = createLeanCell({ id: 'c_lean', source: 'theorem demo : 2 + 2 = 4 := rfl\n', order: 3 });
  if (!md.ok || !plot.ok || !py.ok || !lean.ok) throw new Error('Expected valid cells');

  return {
    ...createMultiCellNotebookDraft({ id, title: 'Four-Cell Research Notebook' }),
    cells: [md.value, plot.value, py.value, lean.value],
    edges: [
      { id: 'e_py_plot', kind: 'data', source: 'c_py', target: 'c_plot' },
      { id: 'e_ref_1', kind: 'reference', source: 'c_md', target: 'c_lean' },
      { id: 'e_ref_2', kind: 'reference', source: 'c_lean', target: 'c_md' },
    ],
  };
}

describe('CELL-CORE-01A safe IndexedDB v3 multi-cell persistence & compatibility gates', () => {
  it('saves and reopens Schema v3 four-cell notebooks without bumping IndexedDB beyond v3 or touching unrelated notebooks', async () => {
    // Seed an unrelated legacy Markdown notebook first.
    const unrelated = await save({
      ...create(),
      title: 'Unrelated Markdown Study',
      cells: [{ id: 'u1', type: 'markdown', source: 'Intact prose', order: 0 }],
    });

    const draft = buildFourCellNotebook();
    const saved = await saveMultiCellNotebook(draft);
    expect(saved.schema).toBe(3);
    expect(saved.revision).toBe(1);
    expect(saved.cells).toEqual(draft.cells);
    expect(saved.edges.map((e) => e.id)).toEqual(['e_py_plot', 'e_ref_1', 'e_ref_2']);

    // Verify IndexedDB database version stayed strictly at v3 with the exact 4 stores!
    const meta = await inspectDatabaseMeta();
    expect(meta.version).toBe(3);
    expect(meta.stores).toEqual([
      'bootstrap_attempts',
      'cloud_links',
      'notebooks',
      'sync_outbox',
    ]);

    // Reopen via getStoredNotebook & listAllStoredNotebooks -> exact source & config preserved.
    const reopened = await getStoredNotebook(saved.id);
    expect(reopened).toEqual(saved);

    const all = await listAllStoredNotebooks();
    expect(all.invalid).toBe(0);
    expect(all.notebooks).toHaveLength(2);

    // Legacy list() preserves unrelated Markdown notebook, counts valid mixed v3 separately from invalid!
    const legacyList = await list();
    expect(legacyList.invalid).toBe(0);
    expect(legacyList.multiCellCount).toBe(1);
    expect(legacyList.notebooks).toEqual([unrelated]);

    // Session hydration preserves all 4 cell IDs & persisted edges without executing anything:
    const hydrated = hydrateSessionForNotebook(createInitialSessionSyncState(), saved, {
      forceReset: true,
    });
    expect(hydrated.session.cellOrder).toEqual(['c_md', 'c_plot', 'c_py', 'c_lean']);
    expect(hydrated.persistedEdges.map((e) => e.id)).toEqual(['e_py_plot', 'e_ref_1', 'e_ref_2']);
  });

  it('blocks legacy Markdown-only save() from overwriting a stored Schema v3 mixed-cell record', async () => {
    const savedV3 = await saveMultiCellNotebook(buildFourCellNotebook('nb-protected-v3'));

    // Simulate an older Markdown-only editor attempting to save over the same notebook ID:
    const staleMarkdownOverwrite: Notebook = {
      id: savedV3.id,
      schema: 2,
      title: 'Overwritten by legacy editor',
      created: savedV3.created,
      updated: savedV3.updated,
      revision: savedV3.revision,
      cells: [{ id: 'c_md', type: 'markdown', source: 'Stripped all non-Markdown cells', order: 0 }],
      edges: [],
    };

    await expect(save(staleMarkdownOverwrite)).rejects.toBeInstanceOf(MixedCellOverwriteError);

    // Stored Schema v3 record MUST remain 100% untouched!
    expect(await getStoredNotebook(savedV3.id)).toEqual(savedV3);
  });

  it('preserves Schema v3 cell kinds & configs during saveNotebookEdges and enforces multi-tab revision conflicts', async () => {
    const savedV3 = await saveMultiCellNotebook(buildFourCellNotebook('nb-edges-v3'));

    // Add a valid data edge c_md -> c_lean via saveNotebookEdges:
    const edgeRes = await saveNotebookEdges(savedV3.id, savedV3.revision, [
      ...savedV3.edges,
      { id: 'e_md_lean', kind: 'data', source: 'c_md', target: 'c_lean' },
    ]);
    expect(edgeRes.revision).toBe(2);

    const afterEdges = await getStoredNotebook(savedV3.id);
    expect(afterEdges?.schema).toBe(3);
    if (afterEdges?.schema === 3) {
      expect(afterEdges.cells).toEqual(savedV3.cells);
      expect(afterEdges.edges.map((e) => e.id)).toContain('e_md_lean');
    }

    // Delete parent c_py while retaining missing-parent data edge e_py_plot (DEC-005):
    const deletedParent: NotebookV3 = {
      ...(afterEdges as NotebookV3),
      cells: (afterEdges as NotebookV3).cells
        .filter((c) => c.id !== 'c_py')
        .map((c, order) => ({ ...c, order })),
    };
    const afterParentDelete = await saveMultiCellNotebook(deletedParent);
    expect(afterParentDelete.revision).toBe(3);
    expect(afterParentDelete.edges.some((e) => e.id === 'e_py_plot')).toBe(true);

    // Multi-tab simultaneous write race: only one succeeds, stale tab receives StorageConflictError!
    const results = await Promise.allSettled([
      saveMultiCellNotebook({ ...afterParentDelete, title: 'Tab A edit' }),
      saveMultiCellNotebook({ ...afterParentDelete, title: 'Tab B edit' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    await expect(saveMultiCellNotebook(afterParentDelete)).rejects.toBeInstanceOf(
      StorageConflictError,
    );
  });

  it('gates Cloud Sync strictly for mixed-cell notebooks without losing sources, emitting partial ops, or unlinking cloud links', async () => {
    // 1. Start with a linked Markdown-only notebook.
    const mdNote = await save({
      ...create(),
      title: 'Cloud Linked Notebook',
      cells: [{ id: 'c1', type: 'markdown', source: 'Synced prose', order: 0 }],
    });
    await saveCloudLink({
      localNotebookId: mdNote.id,
      cloudNotebookId: CLOUD_UUID,
      linkedAccountUserId: ACCOUNT_UUID,
      syncConsentAt: '2026-11-23T01:00:00.000Z',
      lastSyncedRemoteRevision: 1,
      lastSyncedLocalRevision: mdNote.revision,
      syncState: 'idle',
    });

    // 2. Upgrade locally to Schema v3 adding Python + Lean cells.
    const upgradedDraft: NotebookV3 = {
      ...migrateNotebookToV3(mdNote),
      cells: [
        { id: 'c1', type: 'markdown', source: 'Synced prose', order: 0 },
        { id: 'c_py', type: 'python', source: 'x = 42', order: 1, config: DEFAULT_PYTHON_CELL_CONFIG },
        { id: 'c_lean', type: 'lean', source: 'theorem t : True := trivial', order: 2, config: DEFAULT_LEAN_CELL_CONFIG },
      ],
    };
    const savedMixed = await saveMultiCellNotebook(upgradedDraft);
    expect(savedMixed.schema).toBe(3);
    expect(savedMixed.revision).toBe(mdNote.revision + 1);

    // Cloud link MUST remain preserved (NEVER auto-unlinked!) and outbox MUST have ZERO lossy partial ops!
    const linkAfter = await getCloudLink(mdNote.id);
    expect(linkAfter?.cloudNotebookId).toBe(CLOUD_UUID);
    expect(linkAfter?.lastSyncedRemoteRevision).toBe(1);
    expect(await listOutboxOperations(mdNote.id)).toHaveLength(0);

    // Cloud sync adapter & compatibility gate MUST strictly reject mixed-cell serialization/bootstrap/diff:
    const compat = evaluateCloudSyncCompatibility(savedMixed);
    expect(compat.compatible).toBe(false);
    if (!compat.compatible) {
      expect(compat.code).toBe('UNSUPPORTED_CELL_KINDS');
      expect(compat.unsupportedKinds).toEqual(['python', 'lean']);
    }

    const converted = convertLocalNotebookToSharedDocument(savedMixed);
    expect(converted.ok).toBe(false);
    if (!converted.ok) expect(converted.code).toBe('UNSUPPORTED_CELL_KINDS');

    const bootstrap = await buildBootstrapSnapshotEnvelope(savedMixed, 'bootstrap-mixed-0001');
    expect(bootstrap.ok).toBe(false);
    if (!bootstrap.ok) expect(bootstrap.code).toBe('UNSUPPORTED_CELL_KINDS');

    expect(() =>
      diffNotebooksToDocumentOperations(
        mdNote,
        savedMixed as unknown as Notebook,
      ),
    ).toThrow(/Markdown-only/);
  });

  it('preserves Backup v1/v2 round trips for Markdown libraries while strictly refusing lossy mixed-cell Backup v2 export or import', async () => {
    // 1. Markdown-only Backup v2 export & v1 import work unchanged:
    const mdNote = await save({
      ...create(),
      title: 'Markdown Roundtrip',
      cells: [{ id: 'c1', type: 'markdown', source: 'Proof $x^2 \\ge 0$', order: 0 }],
    });
    const exportedMd = await prepareExport(new Date('2026-11-23T00:00:00.000Z'));
    const preview = prepareImport(exportedMd);
    expect(preview.notebooks).toBe(1);
    const imported = await commitImport(preview);
    expect(imported).toHaveLength(1);
    expect(imported[0].cells[0].source).toBe('Proof $x^2 \\ge 0$');

    // Backup v1 legacy envelope import still works:
    const v1Record: NotebookV1 = {
      id: 'legacy-backup-1',
      schema: 1,
      title: 'Legacy V1 Backup',
      created: '2026-11-01T00:00:00.000Z',
      updated: '2026-11-01T00:00:00.000Z',
      revision: 1,
      cells: [{ id: 'lc1', type: 'markdown', source: 'Legacy text', order: 0 }],
    };
    const v1Preview = prepareImport(
      JSON.stringify({
        format: 'mathematical-research-notebook-backup',
        version: 1,
        exportedAt: '2026-11-01T00:00:00.000Z',
        notebooks: [v1Record],
      }),
    );
    expect(v1Preview.notebooks).toBe(1);

    // 2. Adding a Schema v3 mixed-cell notebook causes Backup v2 prepareExport() to refuse cleanly (zero partial/lossy export):
    const mixed = await saveMultiCellNotebook(buildFourCellNotebook('nb-mixed-backup'));
    const compat = evaluateBackupExportCompatibility([mdNote, mixed]);
    expect(compat.compatible).toBe(false);
    if (!compat.compatible) {
      expect(compat.code).toBe('MIXED_CELL_EXPORT_UNSUPPORTED');
      expect(compat.affectedNotebookIds).toEqual(['nb-mixed-backup']);
      expect(compat.unsupportedKinds).toEqual(['plot', 'python', 'lean']);
    }

    await expect(prepareExport()).rejects.toBeInstanceOf(BackupError);
    await expect(prepareExport()).rejects.toThrow(/Plot, Python, or Lean/);

    // 3. Attempting to smuggle a Plot/Python/Lean cell inside a Backup v2 JSON import is rejected without converting to Markdown:
    const badImportJson = JSON.stringify({
      format: 'mathematical-research-notebook-backup',
      version: 2,
      exportedAt: '2026-11-23T00:00:00.000Z',
      notebooks: [
        {
          id: 'smuggled-1',
          schema: 2,
          title: 'Smuggled Plot',
          created: '2026-11-23T00:00:00.000Z',
          updated: '2026-11-23T00:00:00.000Z',
          revision: 1,
          cells: [
            {
              id: 'p1',
              type: 'plot',
              source: 'sin(x)',
              order: 0,
              config: DEFAULT_PLOT_CELL_CONFIG,
            },
          ],
          edges: [],
        },
      ],
    });
    expect(() => prepareImport(badImportJson)).toThrow(BackupError);
  });
});
