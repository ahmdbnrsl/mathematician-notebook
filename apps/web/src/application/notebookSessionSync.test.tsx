import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Notebook, PersistedEdge } from '../storage';
import {
  applySelectSessionCell,
  applySessionCellEdited,
  applySessionCellInserted,
  applySessionCellRemoved,
  applySessionLinkData,
  applySessionLinkReference,
  applySessionUnlinkData,
  applySessionUnlinkReference,
  buildInspectorSnapshot,
  clearSessionFeedback,
  createInitialSessionSyncState,
  extractPersistedEdges,
  formatCellLabel,
  hasUnpersistedCellStructure,
  hasUnsavedEdges,
  hydrateSessionForNotebook,
  markEdgesSaveFailed,
  markEdgesSaved,
  markNotebookPersisted,
} from './notebookSessionSync';
import { DependencyInspector, DependencyInspectorToggle } from './DependencyInspector';
import type { DependencyInspectorController } from './useNotebookController';

function makeNotebook(
  id: string,
  cells: Array<{ id: string; source: string; order: number }>,
  options?: {
    title?: string;
    revision?: number;
    edges?: PersistedEdge[];
  },
): Notebook {
  return {
    id,
    schema: 2,
    title: options?.title ?? 'Research Notebook',
    created: '2026-11-19T00:00:00.000Z',
    updated: '2026-11-19T00:00:00.000Z',
    revision: options?.revision ?? 1,
    cells: cells.map((cell) => ({
      id: cell.id,
      type: 'markdown' as const,
      source: cell.source,
      order: cell.order,
    })),
    edges: options?.edges ?? [],
  };
}

function makeController(
  state: ReturnType<typeof createInitialSessionSyncState>,
): DependencyInspectorController {
  return {
    snapshot: buildInspectorSnapshot(state),
    selectCell: () => undefined,
    linkData: () => undefined,
    unlinkData: () => undefined,
    linkRef: () => undefined,
    unlinkRef: () => undefined,
    retrySaveEdges: () => undefined,
    clearFeedback: () => undefined,
  };
}

describe('notebookSessionSync', () => {
  it('hydrates persisted cells and edges in document reading order without fabricating provenance', () => {
    const restoredEdges: PersistedEdge[] = [
      { id: 'dep-1', kind: 'data', source: 'c1', target: 'c2' },
      { id: 'ref-1', kind: 'reference', source: 'c2', target: 'c1' },
    ];
    const notebook = makeNotebook(
      'nb-1',
      [
        { id: 'c2', source: '# Lemma 2', order: 1 },
        { id: 'c1', source: '# Definition 1', order: 0 },
      ],
      { edges: restoredEdges },
    );

    const state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    const snapshot = buildInspectorSnapshot(state);

    expect(snapshot.notebookId).toBe('nb-1');
    expect(snapshot.epoch).toBe(1);
    expect(snapshot.edgePersistence).toEqual({ kind: 'saved' });
    expect(snapshot.readModel.cells.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(snapshot.readModel.dataEdges).toHaveLength(1);
    expect(snapshot.readModel.referenceEdges).toHaveLength(1);
    expect(snapshot.selectedCell?.id).toBe('c1');

    for (const cell of snapshot.readModel.cells) {
      expect(cell.executionStatus).toBe('idle');
      expect(cell.freshness).toBe('stale');
      expect(cell.isResultCurrent).toBe(false);
      expect(cell.hasRunHistory).toBe(false);
      expect(cell.lastOutcome).toBeNull();
      expect(cell.lastSuccessfulOutcome).toBeNull();
    }
  });

  it('allocates collision-resistant edge IDs that never collide with restored legacy or UUID edge IDs', () => {
    const notebook = makeNotebook(
      'nb-1',
      [
        { id: 'c1', source: '# A', order: 0 },
        { id: 'c2', source: '# B', order: 1 },
        { id: 'c3', source: '# C', order: 2 },
      ],
      {
        edges: [{ id: 'dep-1', kind: 'data', source: 'c1', target: 'c2' }],
      },
    );

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    const candidates = ['dep-1', 'c1', 'nb-1', 'fresh-stable-edge-id'];
    let idx = 0;
    state = applySessionLinkData(state, 'c2', 'c3', () => candidates[idx++] ?? crypto.randomUUID());

    const edges = extractPersistedEdges(state.session);
    expect(edges.map((e) => e.id).sort()).toEqual(['dep-1', 'fresh-stable-edge-id']);
  });

  it('handles empty notebooks and no-notebook state without duplicate resets', () => {
    const initial = createInitialSessionSyncState();
    const stillEmpty = hydrateSessionForNotebook(initial, null);
    expect(stillEmpty).toBe(initial);

    const emptyNotebook = makeNotebook('nb-empty', []);
    const hydrated = hydrateSessionForNotebook(initial, emptyNotebook);
    expect(hydrated.notebookId).toBe('nb-empty');
    expect(hydrated.epoch).toBe(1);
    expect(hydrated.selectedCellId).toBeNull();
    expect(buildInspectorSnapshot(hydrated).readModel.cells).toEqual([]);

    // Re-hydrating the same notebook ID (e.g. after save or re-render) preserves state.
    const savedCopy = { ...emptyNotebook, revision: 2 };
    expect(hydrateSessionForNotebook(hydrated, savedCopy)).toBe(hydrated);
  });

  it('conservatively defers edge persistence when cells are inserted or deleted until full notebook save', () => {
    const notebook = makeNotebook('nb-1', [{ id: 'c1', source: 'x = 1', order: 0 }], {
      revision: 1,
    });

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    expect(hasUnpersistedCellStructure(state)).toBe(false);

    // Insert unsaved cell c2 and link c1 -> c2 -> must stay pending_notebook_save.
    state = applySessionCellInserted(state, 'nb-1', 'c2', 1, 'y = x + 1');
    expect(hasUnpersistedCellStructure(state)).toBe(true);

    state = applySessionLinkData(state, 'c1', 'c2');
    expect(state.edgePersistence.kind).toBe('pending_notebook_save');
    expect(hasUnsavedEdges(state)).toBe(true);

    // Full notebook save commits cells + edges together and transitions to saved.
    const saved: Notebook = {
      ...notebook,
      revision: 2,
      cells: [
        { id: 'c1', type: 'markdown', source: 'x = 1', order: 0 },
        { id: 'c2', type: 'markdown', source: 'y = x + 1', order: 1 },
      ],
      edges: extractPersistedEdges(state.session),
    };
    state = markNotebookPersisted(state, saved);
    expect(hasUnpersistedCellStructure(state)).toBe(false);
    expect(hasUnsavedEdges(state)).toBe(false);
    expect(state.edgePersistence).toEqual({ kind: 'saved' });
  });

  it('preserves newer in-memory edges when an older edge write completes and keeps edits on failure/conflict', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: '# A', order: 0 },
      { id: 'c2', source: '# B', order: 1 },
      { id: 'c3', source: '# C', order: 2 },
    ]);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionLinkData(state, 'c1', 'c2');
    const firstSnapshotEdges = extractPersistedEdges(state.session);
    expect(state.edgePersistence).toEqual({ kind: 'saving' });

    // A second link arrives before the first save completes.
    state = applySessionLinkData(state, 'c2', 'c3');
    const secondSnapshotEdges = extractPersistedEdges(state.session);

    // First write completes -> must NOT claim 'saved' while second edge is still unpersisted.
    state = markEdgesSaved(state, 'nb-1', firstSnapshotEdges);
    expect(state.edgePersistence).toEqual({ kind: 'saving' });
    expect(extractPersistedEdges(state.session)).toEqual(secondSnapshotEdges);

    // Failure preserves both edges without discarding them.
    state = markEdgesSaveFailed(state, 'nb-1', 'Another tab changed this notebook.', true);
    expect(state.edgePersistence).toEqual({
      kind: 'failed',
      message: 'Another tab changed this notebook.',
      conflict: true,
    });
    expect(extractPersistedEdges(state.session)).toEqual(secondSnapshotEdges);

    // Completing the second snapshot transitions cleanly to saved.
    state = markEdgesSaved(state, 'nb-1', secondSnapshotEdges);
    expect(state.edgePersistence).toEqual({ kind: 'saved' });
  });

  it('mirrors source-edit stale propagation without mutating persistent notebook or blocking edge saves', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: 'x = 1', order: 0 },
      { id: 'c2', source: 'y = x + 1', order: 1 },
    ]);
    const frozenSnapshotBefore = JSON.stringify(notebook);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionLinkData(state, 'c1', 'c2');
    state = markEdgesSaved(state, 'nb-1', extractPersistedEdges(state.session));

    // Editing unchanged text is a strict no-op.
    const unchanged = applySessionCellEdited(state, 'nb-1', 'c1', 'x = 1');
    expect(unchanged).toBe(state);

    // Editing Markdown source updates revision and propagates stale notice while structure stays committed.
    const edited = applySessionCellEdited(state, 'nb-1', 'c1', 'x = 2');
    expect(hasUnpersistedCellStructure(edited)).toBe(false);
    const snapshot = buildInspectorSnapshot(edited);
    const parent = snapshot.readModel.cells.find((c) => c.id === 'c1')!;
    const child = snapshot.readModel.cells.find((c) => c.id === 'c2')!;

    expect(parent.sourceRevision).toBe(1);
    expect(parent.freshness).toBe('stale');
    expect(child.freshness).toBe('stale');
    expect(child.executionStatus).toBe('idle');
    expect(edited.feedback?.kind).toBe('info');
    expect(edited.feedback?.message).toContain('1 downstream cell marked stale');
    expect(JSON.stringify(notebook)).toBe(frozenSnapshotBefore);
  });

  it('rejects cyclic data dependencies, self-dependencies, and duplicate edges without mutating session', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: '# Setup', order: 0 },
      { id: 'c2', source: '# Step', order: 1 },
    ]);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionLinkData(state, 'c1', 'c2');
    const sessionBefore = state.session;

    const cyclic = applySessionLinkData(state, 'c2', 'c1');
    expect(cyclic.session).toBe(sessionBefore);
    expect(cyclic.feedback?.kind).toBe('error');
    expect(cyclic.feedback?.code).toBe('CYCLE_DETECTED');
    expect(cyclic.feedback?.message).toContain('Cyclic data dependency rejected');

    const selfDep = applySessionLinkData(state, 'c1', 'c1');
    expect(selfDep.session).toBe(sessionBefore);
    expect(selfDep.feedback?.kind).toBe('error');
    expect(selfDep.feedback?.code).toBe('SELF_DEPENDENCY');

    const duplicate = applySessionLinkData(state, 'c1', 'c2');
    expect(duplicate.session).toBe(sessionBefore);
    expect(duplicate.feedback?.kind).toBe('error');
    expect(duplicate.feedback?.code).toBe('DUPLICATE_EDGE');
  });

  it('preserves downstream cells with missing-parent diagnostics on parent deletion and recovers on explicit unlink', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: '# Axiom', order: 0 },
      { id: 'c2', source: '# Theorem', order: 1 },
    ]);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionLinkData(state, 'c1', 'c2');
    state = applySelectSessionCell(state, 'c1');

    state = applySessionCellRemoved(state, 'nb-1', 'c1');
    let snapshot = buildInspectorSnapshot(state);

    expect(snapshot.readModel.cells.map((c) => c.id)).toEqual(['c2']);
    expect(snapshot.selectedCell?.id).toBe('c2');
    expect(snapshot.selectedCell?.executionStatus).toBe('blocked');
    expect(snapshot.selectedCell?.freshness).toBe('missing_dependency');
    expect(snapshot.readModel.diagnostics.missingParents).toHaveLength(1);
    expect(snapshot.selectedExecutionOrder?.ok).toBe(false);
    expect(snapshot.notebookExecutionOrder.ok).toBe(false);

    const brokenEdgeId = snapshot.readModel.diagnostics.missingParents[0].edgeId;
    state = applySessionUnlinkData(state, brokenEdgeId);
    snapshot = buildInspectorSnapshot(state);

    expect(snapshot.selectedCell?.executionStatus).toBe('idle');
    expect(snapshot.selectedCell?.freshness).toBe('stale');
    expect(snapshot.selectedCell?.isResultCurrent).toBe(false);
    expect(snapshot.readModel.diagnostics.missingParents).toHaveLength(0);
    expect(snapshot.selectedExecutionOrder?.ok).toBe(true);
    expect(snapshot.notebookExecutionOrder.ok).toBe(true);
  });

  it('isolates bidirectional and cyclic research references from execution order and readiness', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: '# Note A', order: 0 },
      { id: 'c2', source: '# Note B', order: 1 },
    ]);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionLinkReference(state, 'c1', 'c2');
    state = applySessionLinkReference(state, 'c2', 'c1');

    let snapshot = buildInspectorSnapshot(state);
    expect(snapshot.readModel.referenceEdges).toHaveLength(2);
    expect(snapshot.readModel.dataEdges).toHaveLength(0);
    expect(snapshot.notebookExecutionOrder.ok).toBe(true);

    state = applySessionUnlinkReference(state, snapshot.readModel.referenceEdges[0].id);
    snapshot = buildInspectorSnapshot(state);
    expect(snapshot.readModel.referenceEdges).toHaveLength(1);

    const cleared = clearSessionFeedback(state);
    expect(cleared.feedback).toBeNull();
    expect(cleared.session).toBe(state.session);
  });

  it('formats concise deterministic cell labels without exposing $$ delimiters or mutating source', () => {
    const singleLineMath = '$$\\int_0^1 x^2\\,dx$$';
    const multiLineMath = '$$\n\\int_{-\\infty}^{+\\infty} e^{-x^2}\\,dx\n$$';
    const longHeading = '# A very long research observation about asymptotic convergence rates';

    expect(formatCellLabel({ id: 'c1', order: 0, source: '' })).toBe('Cell 01 — Empty cell');
    expect(formatCellLabel({ id: 'c2', order: 1, source: '$$\n$$   ' })).toBe('Cell 02 — Empty cell');

    const singleLabel = formatCellLabel({ id: 'c3', order: 2, source: singleLineMath });
    expect(singleLabel).toBe('Cell 03 — \\int_0^1 x^2 dx');
    expect(singleLabel).not.toContain('$$');

    const multiLabel = formatCellLabel({ id: 'c4', order: 3, source: multiLineMath });
    expect(multiLabel.startsWith('Cell 04 — \\int_')).toBe(true);
    expect(multiLabel).not.toContain('$$');
    expect(multiLabel.endsWith('…')).toBe(true);

    const headingLabel = formatCellLabel({ id: 'c5', order: 4, source: longHeading });
    expect(headingLabel.startsWith('Cell 05 — A very long research')).toBe(true);
    expect(headingLabel.endsWith('…')).toBe(true);
    expect(headingLabel.length).toBeLessThanOrEqual(40);
  });

  it('clears stale error feedback when switching to a different cell', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: '# One', order: 0 },
      { id: 'c2', source: '# Two', order: 1 },
    ]);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionLinkData(state, 'c1', 'c2');
    state = applySessionLinkData(state, 'c1', 'c2');
    expect(state.feedback?.kind).toBe('error');
    expect(state.feedback?.code).toBe('DUPLICATE_EDGE');

    expect(applySelectSessionCell(state, 'c1').feedback?.kind).toBe('error');
    const switched = applySelectSessionCell(state, 'c2');
    expect(switched.selectedCellId).toBe('c2');
    expect(switched.feedback).toBeNull();
  });

  it('resets session cleanly when switching notebooks and ignores stale async completions from previous notebook', () => {
    const nbA = makeNotebook(
      'nb-a',
      [
        { id: 'a1', source: '# A1', order: 0 },
        { id: 'a2', source: '# A2', order: 1 },
      ],
      { edges: [{ id: 'ea-1', kind: 'data', source: 'a1', target: 'a2' }] },
    );
    const nbB = makeNotebook('nb-b', [{ id: 'b1', source: '# B1', order: 0 }]);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), nbA);
    expect(buildInspectorSnapshot(state).readModel.dataEdges).toHaveLength(1);

    state = hydrateSessionForNotebook(state, nbB, { forceReset: true });
    expect(state.notebookId).toBe('nb-b');
    expect(state.epoch).toBe(2);
    expect(buildInspectorSnapshot(state).readModel.dataEdges).toHaveLength(0);
    expect(buildInspectorSnapshot(state).readModel.cells.map((c) => c.id)).toEqual(['b1']);

    // Late cell and persistence events carrying Notebook A's ID must be ignored safely.
    expect(applySessionCellInserted(state, 'nb-a', 'a3', 0, 'late')).toBe(state);
    expect(applySessionCellEdited(state, 'nb-a', 'a1', 'late edit')).toBe(state);
    expect(applySessionCellRemoved(state, 'nb-a', 'a1')).toBe(state);
    expect(markEdgesSaved(state, 'nb-a', nbA.edges)).toBe(state);
    expect(markEdgesSaveFailed(state, 'nb-a', 'late error', false)).toBe(state);
    expect(markNotebookPersisted(state, nbA)).toBe(state);
  });
});

describe('DependencyInspector component rendering', () => {
  it('renders collapsed state as empty and toggle with accessible attributes', () => {
    const state = createInitialSessionSyncState();
    const collapsed = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={false}
        controller={makeController(state)}
        onClose={() => undefined}
      />,
    );
    expect(collapsed).toBe('');

    const toggleHtml = renderToStaticMarkup(
      <DependencyInspectorToggle
        open={false}
        controlsId="dependency-inspector-panel"
        missingParentCount={0}
        onToggle={() => undefined}
      />,
    );
    expect(toggleHtml).toContain('aria-label="Dependencies &amp; Readiness"');
    expect(toggleHtml).toContain('aria-expanded="false"');
    expect(toggleHtml).toContain('aria-controls="dependency-inspector-panel"');
  });

  it('renders 3-tab inspector views (Relationships, Readiness, Diagnostics), truthful persistence states, and zero role=status collisions', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: '# Definitions', order: 0 },
      { id: 'c2', source: '# Result', order: 1 },
    ]);

    const savedState = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    const relationshipsHtml = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={true}
        controller={makeController(savedState)}
        onClose={() => undefined}
      />,
    );
    expect(relationshipsHtml).toContain('Saved locally');
    expect(relationshipsHtml).toContain('role="tablist"');
    expect(relationshipsHtml).toContain('Depends on');
    expect(relationshipsHtml).toContain('Used by');
    expect(relationshipsHtml).toContain('Research References');
    expect(relationshipsHtml).not.toContain('role="status"');

    const readinessHtml = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={true}
        initialTab="readiness"
        controller={makeController(savedState)}
        onClose={() => undefined}
      />,
    );
    expect(readinessHtml).toContain('Execution Readiness');
    expect(readinessHtml).toContain('Run cell (unavailable)');
    expect(readinessHtml).toContain('disabled=""');
    expect(readinessHtml).toContain('Not run');
    expect(readinessHtml).toContain('Technical details');
    expect(readinessHtml).toContain('Valid Dependency Order');

    const cleanDiagHtml = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={true}
        initialTab="diagnostics"
        controller={makeController(savedState)}
        onClose={() => undefined}
      />,
    );
    expect(cleanDiagHtml).toContain('No Issues Detected');

    // Pending state after deleting parent before saving -> Diagnostics tab surfaces missing parent
    let pendingState = applySessionLinkData(savedState, 'c1', 'c2');
    pendingState = applySessionCellRemoved(pendingState, 'nb-1', 'c1');
    const pendingDiagHtml = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={true}
        initialTab="diagnostics"
        controller={makeController(pendingState)}
        onClose={() => undefined}
      />,
    );
    expect(pendingDiagHtml).toContain('Pending notebook save');
    expect(pendingDiagHtml).toContain('Missing Required Parents');
    expect(pendingDiagHtml).toContain('Remove broken link');
    expect(pendingDiagHtml).toContain('Dismiss');

    // Transient failure exposes explicit Retry save button; conflict omits Retry save.
    const failedState = markEdgesSaveFailed(savedState, 'nb-1', 'Quota exceeded.', false);
    const failedHtml = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={true}
        initialTab="diagnostics"
        controller={makeController(failedState)}
        onClose={() => undefined}
      />,
    );
    expect(failedHtml).toContain('Save failed — retry');
    expect(failedHtml).toContain('Retry save');

    const conflictState = markEdgesSaveFailed(
      savedState,
      'nb-1',
      'Another tab changed this notebook.',
      true,
    );
    const conflictHtml = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={true}
        initialTab="diagnostics"
        controller={makeController(conflictState)}
        onClose={() => undefined}
      />,
    );
    expect(conflictHtml).toContain('Save conflict');
    expect(conflictHtml).not.toContain('Retry save');
  });
});
