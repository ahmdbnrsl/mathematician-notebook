import { describe, expect, it } from 'vitest';
import {
  CELL_KIND_CAPABILITIES,
  DEFAULT_LEAN_CELL_CONFIG,
  DEFAULT_PLOT_CELL_CONFIG,
  DEFAULT_PYTHON_CELL_CONFIG,
  SUPPORTED_CELL_KINDS,
  createLeanCell,
  createMarkdownCell,
  createPlotCell,
  createPythonCell,
  evaluateNotebookEditorCompatibility,
  getCellKindCapability,
  inspectNotebookCellKinds,
  validateLeanCellConfig,
  validateNotebookCell,
  validatePlotCellConfig,
  validatePythonCellConfig,
} from './notebookCells';
import {
  SIGMATH_STORAGE_VERSIONS,
  createMultiCellNotebookDraft,
  migrateNotebookToV3,
  projectNotebookToV2IfMarkdownOnly,
  validateNotebookV3,
  validateStoredNotebookRecord,
  type NotebookRecordV1,
  type NotebookRecordV2,
  type NotebookV3,
} from './notebookSchema';

describe('CELL-CORE-01A notebookCells — four-cell domain contract', () => {
  it('validates all four recognized cell categories and preserves exact source verbatim', () => {
    expect(SUPPORTED_CELL_KINDS).toEqual(['markdown', 'plot', 'python', 'lean']);

    const mdSource = '# Theorem\n\n$$\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$$';
    const plotSource = 'sin(x) + 0.25 * cos(3*x)';
    const pySource = 'def zeta_partial(n: int) -> float:\n    return sum(1.0 / (k * k) for k in range(1, n + 1))\n';
    const leanSource = 'theorem add_comm_demo (a b : Nat) : a + b = b + a := Nat.add_comm a b\n';

    const md = createMarkdownCell({ id: 'cell_md_1', source: mdSource, order: 0 });
    const plot = createPlotCell({
      id: 'cell_plot_1',
      source: plotSource,
      order: 1,
      config: { coordinateSystem: 'cartesian_2d', variable: 'x', xMin: -6.28, xMax: 6.28, samples: 512, xLabel: 'x', yLabel: 'f(x)' },
    });
    const py = createPythonCell({ id: 'cell_py_1', source: pySource, order: 2 });
    const lean = createLeanCell({ id: 'cell_lean_1', source: leanSource, order: 3 });

    expect(md.ok && md.value.source === mdSource && md.value.type === 'markdown').toBe(true);
    expect(plot.ok && plot.value.source === plotSource && plot.value.type === 'plot').toBe(true);
    expect(py.ok && py.value.source === pySource && py.value.type === 'python').toBe(true);
    expect(lean.ok && lean.value.source === leanSource && lean.value.type === 'lean').toBe(true);

    if (plot.ok) {
      expect(plot.value.config.configVersion).toBe(1);
      expect(plot.value.config.samples).toBe(512);
    }
    if (py.ok) {
      expect(py.value.config).toEqual(DEFAULT_PYTHON_CELL_CONFIG);
      expect(py.value.config.executionMode).toBe('manual');
    }
    if (lean.ok) {
      expect(lean.value.config).toEqual(DEFAULT_LEAN_CELL_CONFIG);
      expect(lean.value.config.executionMode).toBe('manual');
    }
  });

  it('rejects unsupported kinds, malformed configs, bad bounds, non-manual executionMode, and forbidden output/credential fields', () => {
    const unknownKind = validateNotebookCell({
      id: 'c1',
      type: 'julia',
      source: '1 + 1',
      order: 0,
      config: {},
    });
    expect(unknownKind.ok).toBe(false);
    if (!unknownKind.ok) expect(unknownKind.code).toBe('UNSUPPORTED_CELL_KIND');

    // Invalid plot bounds (xMin >= xMax, NaN, out-of-range samples, bad variable)
    expect(validatePlotCellConfig({ ...DEFAULT_PLOT_CELL_CONFIG, xMin: 5, xMax: 5 }).ok).toBe(false);
    expect(validatePlotCellConfig({ ...DEFAULT_PLOT_CELL_CONFIG, xMin: Number.NaN }).ok).toBe(false);
    expect(validatePlotCellConfig({ ...DEFAULT_PLOT_CELL_CONFIG, yMin: 10, yMax: 2 }).ok).toBe(false);
    expect(validatePlotCellConfig({ ...DEFAULT_PLOT_CELL_CONFIG, samples: 4 }).ok).toBe(false);
    expect(validatePlotCellConfig({ ...DEFAULT_PLOT_CELL_CONFIG, variable: '1bad' }).ok).toBe(false);
    expect(validatePlotCellConfig({ ...DEFAULT_PLOT_CELL_CONFIG, configVersion: 2 }).ok).toBe(false);
    expect(validatePlotCellConfig({ ...DEFAULT_PLOT_CELL_CONFIG, arbitraryExtra: true }).ok).toBe(false);

    // Non-manual Python/Lean executionMode rejected
    expect(validatePythonCellConfig({ ...DEFAULT_PYTHON_CELL_CONFIG, executionMode: 'auto' }).ok).toBe(false);
    expect(validateLeanCellConfig({ ...DEFAULT_LEAN_CELL_CONFIG, executionMode: 'on_open' }).ok).toBe(false);
    expect(validatePythonCellConfig({ ...DEFAULT_PYTHON_CELL_CONFIG, configVersion: 9 }).ok).toBe(false);

    // Forbidden execution output & credential fields rejected everywhere
    const withOutput = validateNotebookCell({
      id: 'c_py',
      type: 'python',
      source: 'print(1)',
      order: 0,
      config: DEFAULT_PYTHON_CELL_CONFIG,
      outputs: ['1'],
    });
    expect(withOutput.ok).toBe(false);
    if (!withOutput.ok) expect(withOutput.code).toBe('FORBIDDEN_FIELD');

    const withToken = validateNotebookCell({
      id: 'c_md',
      type: 'markdown',
      source: 'hi',
      order: 0,
      accessToken: 'secret',
    });
    expect(withToken.ok).toBe(false);
    if (!withToken.ok) expect(withToken.code).toBe('FORBIDDEN_FIELD');

    // Invalid ID & non-contiguous expected order rejected
    expect(validateNotebookCell({ id: '../escape', type: 'markdown', source: '', order: 0 }).ok).toBe(false);
    expect(validateNotebookCell({ id: 'c1', type: 'markdown', source: '', order: 2 }, 0).ok).toBe(false);
  });

  it('exposes honest editor/runtime capability contract (four-cell editing enabled, Backup v3 supported, zero execution, Cloud Sync v1 Markdown-only)', () => {
    expect(getCellKindCapability('markdown')).toMatchObject({
      editorStatus: 'supported',
      canCreateInCurrentEditor: true,
      canEditInCurrentEditor: true,
      canExecuteInCurrentApp: false,
      cloudSyncV1Supported: true,
      backupV2Supported: true,
      backupV3Supported: true,
    });
    for (const kind of ['plot', 'python', 'lean'] as const) {
      expect(CELL_KIND_CAPABILITIES[kind]).toMatchObject({
        editorStatus: 'supported',
        canCreateInCurrentEditor: true,
        canEditInCurrentEditor: true,
        canExecuteInCurrentApp: false,
        cloudSyncV1Supported: false,
        backupV2Supported: false,
        backupV3Supported: true,
      });
      expect(CELL_KIND_CAPABILITIES[kind].unavailableReason).toBeTruthy();
    }

    const mdCompat = evaluateNotebookEditorCompatibility([{ type: 'markdown' }]);
    expect(mdCompat.editableInMarkdownWorkspace).toBe(true);
    expect(mdCompat.unsupportedKinds).toEqual([]);

    const mixedCompat = evaluateNotebookEditorCompatibility([
      { type: 'markdown' },
      { type: 'python' },
      { type: 'lean' },
    ]);
    expect(mixedCompat.editableInMarkdownWorkspace).toBe(false);
    expect(mixedCompat.unsupportedKinds).toEqual(['python', 'lean']);
    expect(mixedCompat.reason).toContain('Python');
    expect(mixedCompat.reason).toContain('Lean 4');
  });
});

describe('CELL-CORE-01A notebookSchema — versioning, idempotent migrations & graph invariants', () => {
  it('explicitly distinguishes IndexedDB v3, Notebook Schema v1/v2/v3, Backup v2, and Cloud Sync v2', () => {
    expect(SIGMATH_STORAGE_VERSIONS.indexedDbVersion).toBe(3);
    expect(SIGMATH_STORAGE_VERSIONS.notebookRecordSchemas).toEqual({
      legacyMarkdownV1: 1,
      markdownWithEdgesV2: 2,
      multiCellWithEdgesV3: 3,
    });
    expect(SIGMATH_STORAGE_VERSIONS.backupEnvelopeVersions.currentExport).toBe(2);
    expect(SIGMATH_STORAGE_VERSIONS.cloudSync).toEqual({
      protocolVersion: 1,
      documentSchemaVersion: 2,
    });
  });

  it('validates Schema v1/v2/v3, migrates v1/v2 deterministically & idempotently to v3, and rejects future Schema v4', () => {
    const v1: NotebookRecordV1 = {
      id: 'legacy_v1',
      schema: 1,
      title: 'Legacy Notes',
      created: '2026-11-01T00:00:00.000Z',
      updated: '2026-11-01T01:00:00.000Z',
      revision: 2,
      cells: [{ id: 'c1', type: 'markdown', source: 'Euler $e^{i\\pi}+1=0$', order: 0 }],
    };
    expect(validateStoredNotebookRecord(v1).ok).toBe(true);

    const v3FromV1 = migrateNotebookToV3(v1);
    expect(v3FromV1.schema).toBe(3);
    expect(v3FromV1.edges).toEqual([]);
    expect(v3FromV1.cells).toEqual(v1.cells);
    // Strict idempotence:
    expect(migrateNotebookToV3(v3FromV1)).toEqual(v3FromV1);

    const v2: NotebookRecordV2 = {
      id: 'v2_graph',
      schema: 2,
      title: 'Graph Notes',
      created: '2026-11-10T00:00:00.000Z',
      updated: '2026-11-10T01:00:00.000Z',
      revision: 4,
      cells: [
        { id: 'c1', type: 'markdown', source: 'Def', order: 0 },
        { id: 'c2', type: 'markdown', source: 'Thm', order: 1 },
      ],
      edges: [{ id: 'e1', kind: 'data', source: 'c1', target: 'c2' }],
    };
    const v3FromV2 = migrateNotebookToV3(v2);
    expect(v3FromV2.edges).toEqual(v2.edges);
    expect(migrateNotebookToV3(v3FromV2)).toEqual(v3FromV2);

    // Markdown-only v3 projects losslessly back to v2:
    const backToV2 = projectNotebookToV2IfMarkdownOnly(v3FromV2);
    expect(backToV2.ok).toBe(true);
    if (backToV2.ok) expect(backToV2.value).toEqual(v2);

    // Unsupported future schema v4 rejected cleanly:
    const v4 = validateStoredNotebookRecord({ ...v3FromV2, schema: 4 });
    expect(v4.ok).toBe(false);
    if (!v4.ok) expect(v4.code).toBe('UNSUPPORTED_SCHEMA_VERSION');

    // Schema v2 record trying to embed a Python cell is rejected cleanly:
    const illegalV2 = validateStoredNotebookRecord({
      ...v2,
      cells: [{ id: 'c1', type: 'python', source: 'x = 1', order: 0, config: DEFAULT_PYTHON_CELL_CONFIG }],
      edges: [],
    });
    expect(illegalV2.ok).toBe(false);
  });

  it('enforces acyclic data DAG, allows cyclic references, retains DEC-005 missing parents, and refuses lossy v2 projection on mixed v3 notebooks', () => {
    const draft = createMultiCellNotebookDraft({ id: 'nb_mixed_graph', title: 'Four-Cell Research' });
    const cMd = createMarkdownCell({ id: 'c_md', source: '# Hypothesis', order: 0 });
    const cPy = createPythonCell({ id: 'c_py', source: 'xs = [1, 2, 3]', order: 1 });
    const cPlot = createPlotCell({ id: 'c_plot', source: 'x^2', order: 2 });
    const cLean = createLeanCell({ id: 'c_lean', source: 'theorem t : True := trivial', order: 3 });
    if (!cMd.ok || !cPy.ok || !cPlot.ok || !cLean.ok) throw new Error('expected valid cells');

    // Valid DAG + cyclic reference edges + missing-parent data edge (DEC-005)
    const validMixed: NotebookV3 = {
      ...draft,
      cells: [cMd.value, cPy.value, cPlot.value, cLean.value],
      edges: [
        { id: 'e_data_1', kind: 'data', source: 'c_py', target: 'c_plot' },
        { id: 'e_missing_parent', kind: 'data', source: 'deleted_parent_cell', target: 'c_lean' },
        { id: 'e_ref_ab', kind: 'reference', source: 'c_md', target: 'c_lean' },
        { id: 'e_ref_ba', kind: 'reference', source: 'c_lean', target: 'c_md' },
      ],
    };
    const checked = validateNotebookV3(validMixed);
    expect(checked.ok).toBe(true);
    expect(inspectNotebookCellKinds(validMixed.cells)).toEqual({
      totalCells: 4,
      isMarkdownOnly: false,
      counts: { markdown: 1, plot: 1, python: 1, lean: 1 },
      nonMarkdownKinds: ['python', 'plot', 'lean'],
    });

    // Lossy projection to v2 MUST fail cleanly:
    const proj = projectNotebookToV2IfMarkdownOnly(validMixed);
    expect(proj.ok).toBe(false);
    if (!proj.ok) {
      expect(proj.code).toBe('MIXED_CELL_TYPES_UNSUPPORTED');
      expect(proj.unsupportedKinds).toEqual(['python', 'plot', 'lean']);
    }

    // Cyclic data dependency across mixed cell kinds MUST be rejected:
    const cyclicMixed: NotebookV3 = {
      ...validMixed,
      edges: [
        { id: 'e1', kind: 'data', source: 'c_py', target: 'c_plot' },
        { id: 'e2', kind: 'data', source: 'c_plot', target: 'c_lean' },
        { id: 'e3', kind: 'data', source: 'c_lean', target: 'c_py' },
      ],
    };
    const cycRes = validateNotebookV3(cyclicMixed);
    expect(cycRes.ok).toBe(false);
    if (!cycRes.ok) expect(cycRes.code).toBe('INVALID_EDGES');

    // Duplicate cell IDs rejected:
    const dupCells = validateNotebookV3({
      ...draft,
      cells: [cMd.value, { ...cPy.value, id: 'c_md', order: 1 }],
      edges: [],
    });
    expect(dupCells.ok).toBe(false);
    if (!dupCells.ok) expect(dupCells.code).toBe('DUPLICATE_CELL_ID');
  });
});
