import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_V2_FILENAME,
  BACKUP_V3_FILENAME,
  commitImport,
  prepareExport,
  prepareExportV3,
  prepareImport,
  prepareImportAgainstLibrary,
  prepareSmartExport,
} from './backup';
import {
  createLeanCell,
  createMarkdownCell,
  createPlotCell,
  createPythonCell,
} from '../domain/notebookCells';
import { createMultiCellNotebookDraft, type NotebookV3 } from '../domain/notebookSchema';
import {
  create,
  listAllStoredNotebooks,
  save,
  saveMultiCellNotebook,
  saveNewNotebook,
  saveNotebookEdges,
} from '../storage';
import {
  createNotebookSession,
  reorderSessionCell,
} from './notebookSessionBridge';
import {
  applySessionCellReordered,
  createInitialSessionSyncState,
  hasUnpersistedCellStructure,
  hydrateSessionForNotebook,
  markNotebookPersisted,
} from './notebookSessionSync';

async function clearDb() {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase('research-notebooks');
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

function buildFourCellNotebook(overrides?: Partial<NotebookV3>): NotebookV3 {
  const draft = createMultiCellNotebookDraft({
    id: overrides?.id ?? 'nb_four_cell',
    title: overrides?.title ?? 'Four-Cell Spectral Analysis',
    now: '2026-11-20T01:00:00.000Z',
  });
  const md = createMarkdownCell({
    id: 'cell_md',
    source: '# Hypothesis\n\nConsider $f(x) = \\sin(x) + \\frac{1}{2}\\cos(2x)$.',
    order: 0,
  });
  const plot = createPlotCell({
    id: 'cell_plot',
    source: 'sin(x) + 0.5 * cos(2*x)',
    order: 1,
    config: {
      coordinateSystem: 'cartesian_2d',
      variable: 'x',
      xMin: -6.28,
      xMax: 6.28,
      yMin: -2,
      yMax: 2,
      samples: 512,
      showGrid: true,
      xLabel: 'x (rad)',
      yLabel: 'f(x)',
    },
  });
  const py = createPythonCell({
    id: 'cell_py',
    source: 'import sympy as sp\nx = sp.Symbol("x")\nexpr = sp.sin(x) + sp.Rational(1, 2)*sp.cos(2*x)',
    order: 2,
  });
  const lean = createLeanCell({
    id: 'cell_lean',
    source: 'theorem spec_identity : True := by trivial',
    order: 3,
  });
  if (!md.ok || !plot.ok || !py.ok || !lean.ok) {
    throw new Error('Expected valid fixture cells');
  }
  return {
    ...draft,
    cells: [md.value, plot.value, py.value, lean.value],
    edges: [
      { id: 'edge_py_plot', kind: 'data', source: 'cell_py', target: 'cell_plot' },
      { id: 'edge_missing_a', kind: 'data', source: 'deleted_parent_alpha', target: 'cell_py' },
      { id: 'edge_missing_b', kind: 'data', source: 'deleted_parent_alpha', target: 'cell_lean' },
      { id: 'edge_ref_md_lean', kind: 'reference', source: 'cell_md', target: 'cell_lean' },
      { id: 'edge_ref_lean_md', kind: 'reference', source: 'cell_lean', target: 'cell_md' },
    ],
    ...overrides,
  };
}

describe('CELL-CORE-01B Backup v3 lossless round-trip & smart export', () => {
  beforeEach(async () => {
    await clearDb();
  });

  it('prepareSmartExport emits Backup v2 for Markdown-only libraries and Backup v3 for mixed-cell libraries', async () => {
    const mdNote = await saveNewNotebook({
      ...create(),
      title: 'Markdown Only',
      cells: [{ id: 'c1', type: 'markdown', source: 'Euler $e^{i\\pi}+1=0$', order: 0 }],
    });

    const smartV2 = await prepareSmartExport(new Date('2026-11-24T00:00:00.000Z'));
    expect(smartV2.version).toBe(2);
    expect(smartV2.filename).toBe(BACKUP_V2_FILENAME);
    expect(JSON.parse(smartV2.text).version).toBe(2);

    // Add a mixed-cell Schema v3 notebook
    await saveMultiCellNotebook(buildFourCellNotebook());

    // Legacy v2 export MUST continue to refuse mixed-cell libraries
    await expect(prepareExport()).rejects.toThrow(/Plot, Python, or Lean/);

    // Smart export automatically upgrades to lossless Backup v3 with distinct filename
    const smartV3 = await prepareSmartExport(new Date('2026-11-24T00:00:00.000Z'));
    expect(smartV3.version).toBe(3);
    expect(smartV3.filename).toBe(BACKUP_V3_FILENAME);
    const parsed = JSON.parse(smartV3.text);
    expect(parsed.version).toBe(3);
    expect(parsed.notebooks).toHaveLength(2);
    expect(parsed.notebooks.find((n: { id: string }) => n.id === mdNote.id)?.schema).toBe(3);
    // Verify ZERO forbidden fields or outputs leaked
    expect(smartV3.text).not.toContain('accessToken');
    expect(smartV3.text).not.toContain('executionResult');
  });

  it('losslessly round-trips all 4 cell kinds, Plot/Python/Lean configs, cell order, edges, and missing-parent equivalence groups', async () => {
    const original = await saveMultiCellNotebook(buildFourCellNotebook());
    const exportedText = await prepareExportV3(new Date('2026-11-24T02:00:00.000Z'));

    // Preview against existing library detects exact duplicate by default
    const dupPreview = await prepareImportAgainstLibrary(exportedText);
    expect(dupPreview.envelopeVersion).toBe(3);
    expect(dupPreview.hasNonMarkdownCells).toBe(true);
    expect(dupPreview.cellKindCounts).toEqual({ markdown: 1, plot: 1, python: 1, lean: 1 });
    expect(dupPreview.exactDuplicates).toBe(1);
    expect(dupPreview.items[0].status).toBe('exact_duplicate');
    expect(dupPreview.items[0].defaultSelected).toBe(false);

    // Explicitly force importing as a fresh copy
    const importedCopies = await commitImport(dupPreview, { selectedIndices: [0] });
    expect(importedCopies).toHaveLength(1);
    const copy = importedCopies[0];
    expect(copy.schema).toBe(3);
    expect(copy.id).not.toBe(original.id);
    expect(copy.title).toBe(original.title);
    expect(copy.cells.map((c) => c.type)).toEqual(['markdown', 'plot', 'python', 'lean']);
    expect(copy.cells.map((c) => c.order)).toEqual([0, 1, 2, 3]);
    expect(copy.cells.map((c) => c.source)).toEqual(original.cells.map((c) => c.source));
    // Every cell ID remapped freshly
    for (let i = 0; i < copy.cells.length; i += 1) {
      expect(copy.cells[i].id).not.toBe(original.cells[i].id);
    }
    // Plot config preserved bit-for-bit
    const copyPlot = copy.cells[1];
    const origPlot = original.cells[1];
    expect(copyPlot.type === 'plot' && origPlot.type === 'plot' && copyPlot.config).toEqual(
      origPlot.type === 'plot' ? origPlot.config : null,
    );

    // Edges remapped cleanly and missing-parent equivalence preserved
    expect(copy.edges).toHaveLength(5);
    const missingEdges = copy.edges.filter(
      (e) => e.kind === 'data' && !copy.cells.some((c) => c.id === e.source),
    );
    expect(missingEdges).toHaveLength(2);
    expect(missingEdges[0].source).toBe(missingEdges[1].source);
    expect(missingEdges[0].source).not.toBe('deleted_parent_alpha');

    // Original record untouched in IndexedDB
    const stored = (await listAllStoredNotebooks()).notebooks;
    expect(stored).toHaveLength(2);
    expect(stored.find((n) => n.id === original.id)).toEqual(original);
  });

  it('duplicate detection distinguishes different cell kinds and Plot config parameters', async () => {
    await saveMultiCellNotebook(buildFourCellNotebook());

    // Change only Plot xMax while keeping identical title and sources
    const modified = buildFourCellNotebook({ id: 'nb_modified_plot' });
    const modPlot = modified.cells[1];
    if (modPlot.type !== 'plot') throw new Error('expected plot cell');
    const modifiedEnvelope = JSON.stringify({
      format: 'mathematical-research-notebook-backup',
      version: 3,
      exportedAt: '2026-11-24T02:00:00.000Z',
      notebooks: [
        {
          ...modified,
          cells: [
            modified.cells[0],
            { ...modPlot, config: { ...modPlot.config, xMax: 12.56 } },
            modified.cells[2],
            modified.cells[3],
          ],
        },
      ],
    });

    const preview = await prepareImportAgainstLibrary(modifiedEnvelope);
    expect(preview.exactDuplicates).toBe(0);
    expect(preview.possibleMatches).toBe(1);
    expect(preview.items[0].status).toBe('possible_match');
    expect(preview.items[0].defaultSelected).toBe(true);
  });

  it('rejects malformed Plot configs, unknown cell kinds, forbidden keys, cycles, and Backup v4 without modifying storage', async () => {
    const valid = buildFourCellNotebook();
    const plotCell = valid.cells[1];
    if (plotCell.type !== 'plot') throw new Error('expected plot');

    // Invalid Plot xMin >= xMax
    const badPlotBounds = JSON.stringify({
      format: 'mathematical-research-notebook-backup',
      version: 3,
      exportedAt: '2026-11-24T02:00:00.000Z',
      notebooks: [
        {
          ...valid,
          cells: [
            valid.cells[0],
            { ...plotCell, config: { ...plotCell.config, xMin: 10, xMax: -10 } },
          ],
          edges: [],
        },
      ],
    });
    expect(() => prepareImport(badPlotBounds)).toThrow(/xMin/i);

    // Unknown cell kind
    const unknownKind = JSON.stringify({
      format: 'mathematical-research-notebook-backup',
      version: 3,
      exportedAt: '2026-11-24T02:00:00.000Z',
      notebooks: [
        {
          ...valid,
          cells: [{ id: 'c_bad', type: 'julia', source: '1+1', order: 0 }],
          edges: [],
        },
      ],
    });
    expect(() => prepareImport(unknownKind)).toThrow(/unsupported/i);

    // Forbidden execution output key inside cell
    const withOutput = JSON.stringify({
      format: 'mathematical-research-notebook-backup',
      version: 3,
      exportedAt: '2026-11-24T02:00:00.000Z',
      notebooks: [
        {
          ...valid,
          cells: [{ ...valid.cells[2], outputs: ['secret'] }],
          edges: [],
        },
      ],
    });
    expect(() => prepareImport(withOutput)).toThrow(/forbidden/i);

    // Cyclic data dependency
    const cyclic = JSON.stringify({
      format: 'mathematical-research-notebook-backup',
      version: 3,
      exportedAt: '2026-11-24T02:00:00.000Z',
      notebooks: [
        {
          ...valid,
          edges: [
            { id: 'e1', kind: 'data', source: 'cell_py', target: 'cell_plot' },
            { id: 'e2', kind: 'data', source: 'cell_plot', target: 'cell_py' },
          ],
        },
      ],
    });
    expect(() => prepareImport(cyclic)).toThrow(/cycle/i);

    // Unsupported future Backup v4
    const futureV4 = JSON.stringify({
      format: 'mathematical-research-notebook-backup',
      version: 4,
      exportedAt: '2026-11-24T02:00:00.000Z',
      notebooks: [],
    });
    expect(() => prepareImport(futureV4)).toThrow(/version/i);

    expect((await listAllStoredNotebooks()).notebooks).toHaveLength(0);
  });

  it('saveNotebookEdges preserves Schema v3 cell kinds and Plot configs intact', async () => {
    const saved = await saveMultiCellNotebook(buildFourCellNotebook({ edges: [] }));
    const edgeRes = await saveNotebookEdges(saved.id, saved.revision, [
      { id: 'e_new_data', kind: 'data', source: 'cell_py', target: 'cell_plot' },
    ]);
    expect(edgeRes.revision).toBe(saved.revision + 1);
    const listed = (await listAllStoredNotebooks()).notebooks;
    expect(listed).toHaveLength(1);
    expect(listed[0].schema).toBe(3);
    if (listed[0].schema !== 3) throw new Error('expected schema 3');
    expect(listed[0].cells).toEqual(saved.cells);
    expect(listed[0].edges).toEqual([
      { id: 'e_new_data', kind: 'data', source: 'cell_py', target: 'cell_plot' },
    ]);
  });

  it('reordering cells in NotebookSessionBridge & NotebookSessionSync preserves IDs/edges and marks unpersisted structure until save', async () => {
    const created = createNotebookSession({
      cells: [
        { id: 'c1', source: 'first' },
        { id: 'c2', source: 'second' },
        { id: 'c3', source: 'third' },
      ],
      edges: [{ id: 'e1', kind: 'data', sourceCellId: 'c1', targetCellId: 'c3' }],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const reordered = reorderSessionCell(created.value, 0, 2);
    expect(reordered.ok).toBe(true);
    if (!reordered.ok) return;
    expect(reordered.value.cellOrder).toEqual(['c2', 'c3', 'c1']);
    expect(reordered.value.readiness.graph.edges.size).toBe(1);

    // Out-of-bounds indices fail cleanly
    expect(reorderSessionCell(created.value, -1, 1).ok).toBe(false);
    expect(reorderSessionCell(created.value, 0, 5).ok).toBe(false);

    // SessionSync marks unpersisted cell structure on reorder until persisted
    const persisted = await save(
      await saveNewNotebook({
        ...create(),
        title: 'Reorder Sync Test',
        cells: [
          { id: 'c1', type: 'markdown', source: 'A', order: 0 },
          { id: 'c2', type: 'markdown', source: 'B', order: 1 },
        ],
      }),
    );
    let sync = hydrateSessionForNotebook(createInitialSessionSyncState(), persisted, {
      forceReset: true,
    });
    expect(hasUnpersistedCellStructure(sync)).toBe(false);
    sync = applySessionCellReordered(sync, persisted.id, 0, 1);
    expect(sync.session.cellOrder).toEqual(['c2', 'c1']);
    expect(hasUnpersistedCellStructure(sync)).toBe(true);

    const savedReordered = await save({
      ...persisted,
      cells: [
        { ...persisted.cells[1], order: 0 },
        { ...persisted.cells[0], order: 1 },
      ],
    });
    sync = markNotebookPersisted(sync, savedReordered);
    expect(hasUnpersistedCellStructure(sync)).toBe(false);
  });
});
