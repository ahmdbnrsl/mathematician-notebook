import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Notebook } from '../storage';
import {
  SESSION_LOCAL_DISCLOSURE,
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
  formatCellLabel,
  hydrateSessionForNotebook,
} from './notebookSessionSync';
import { DependencyInspector, DependencyInspectorToggle } from './DependencyInspector';
import type { DependencyInspectorController } from './useNotebookController';

function makeNotebook(
  id: string,
  cells: Array<{ id: string; source: string; order: number }>,
  title = 'Research Notebook',
): Notebook {
  return {
    id,
    schema: 1,
    title,
    created: '2026-11-19T00:00:00.000Z',
    updated: '2026-11-19T00:00:00.000Z',
    revision: 1,
    cells: cells.map((cell) => ({
      id: cell.id,
      type: 'markdown' as const,
      source: cell.source,
      order: cell.order,
    })),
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
    clearFeedback: () => undefined,
  };
}

describe('notebookSessionSync', () => {
  it('hydrates existing notebook cells in document reading order without fabricating provenance', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c2', source: '# Lemma 2', order: 1 },
      { id: 'c1', source: '# Definition 1', order: 0 },
    ]);

    const state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    const snapshot = buildInspectorSnapshot(state);

    expect(snapshot.notebookId).toBe('nb-1');
    expect(snapshot.epoch).toBe(1);
    expect(snapshot.readModel.cells.map((c) => c.id)).toEqual(['c1', 'c2']);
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

  it('mirrors cell insertion, source-edit stale propagation, and no-op edits without mutating persistent notebook', () => {
    const notebook = makeNotebook('nb-1', [{ id: 'c1', source: 'x = 1', order: 0 }]);
    const frozenSnapshotBefore = JSON.stringify(notebook);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionCellInserted(state, 'nb-1', 'c2', 1, 'y = x + 1');
    state = applySessionLinkData(state, 'c1', 'c2');

    // Editing unchanged text is a strict no-op.
    const unchanged = applySessionCellEdited(state, 'nb-1', 'c1', 'x = 1');
    expect(unchanged).toBe(state);

    // Editing parent source updates revision and propagates stale notice to child.
    const edited = applySessionCellEdited(state, 'nb-1', 'c1', 'x = 2');
    const snapshot = buildInspectorSnapshot(edited);
    const parent = snapshot.readModel.cells.find((c) => c.id === 'c1')!;
    const child = snapshot.readModel.cells.find((c) => c.id === 'c2')!;

    expect(parent.sourceRevision).toBe(1);
    expect(parent.freshness).toBe('stale');
    expect(child.freshness).toBe('stale');
    expect(child.executionStatus).toBe('idle');
    expect(edited.feedback?.kind).toBe('info');
    expect(edited.feedback?.message).toContain('1 downstream cell marked stale');

    // Persistent notebook object was never mutated.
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

    // Cycle: c2 -> c1
    const cyclic = applySessionLinkData(state, 'c2', 'c1');
    expect(cyclic.session).toBe(sessionBefore);
    expect(cyclic.feedback?.kind).toBe('error');
    expect(cyclic.feedback?.code).toBe('CYCLE_DETECTED');
    expect(cyclic.feedback?.message).toContain('Cyclic data dependency rejected');

    // Self dependency: c1 -> c1
    const selfDep = applySessionLinkData(state, 'c1', 'c1');
    expect(selfDep.session).toBe(sessionBefore);
    expect(selfDep.feedback?.kind).toBe('error');
    expect(selfDep.feedback?.code).toBe('SELF_DEPENDENCY');

    // Duplicate edge: c1 -> c2 again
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

    // Delete parent c1: c2 must survive, become selected, and surface missing parent.
    state = applySessionCellRemoved(state, 'nb-1', 'c1');
    let snapshot = buildInspectorSnapshot(state);

    expect(snapshot.readModel.cells.map((c) => c.id)).toEqual(['c2']);
    expect(snapshot.selectedCell?.id).toBe('c2');
    expect(snapshot.selectedCell?.executionStatus).toBe('blocked');
    expect(snapshot.selectedCell?.freshness).toBe('missing_dependency');
    expect(snapshot.readModel.diagnostics.missingParents).toHaveLength(1);
    expect(snapshot.selectedExecutionOrder?.ok).toBe(false);
    expect(snapshot.notebookExecutionOrder.ok).toBe(false);

    // Explicitly remove the broken link: c2 recovers to idle + stale (never fresh).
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
    expect(snapshot.readModel.cells[0].executionStatus).toBe('idle');
    expect(snapshot.readModel.cells[1].executionStatus).toBe('idle');

    // Unlink one reference edge cleanly.
    state = applySessionUnlinkReference(state, snapshot.readModel.referenceEdges[0].id);
    snapshot = buildInspectorSnapshot(state);
    expect(snapshot.readModel.referenceEdges).toHaveLength(1);

    // Clearing feedback leaves graph untouched.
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

    // Selecting the same cell keeps the error visible; selecting another cell clears it.
    expect(applySelectSessionCell(state, 'c1').feedback?.kind).toBe('error');
    const switched = applySelectSessionCell(state, 'c2');
    expect(switched.selectedCellId).toBe('c2');
    expect(switched.feedback).toBeNull();
  });

  it('resets session cleanly when switching notebooks and ignores stale events from previous notebook', () => {
    const nbA = makeNotebook('nb-a', [
      { id: 'a1', source: '# A1', order: 0 },
      { id: 'a2', source: '# A2', order: 1 },
    ]);
    const nbB = makeNotebook('nb-b', [{ id: 'b1', source: '# B1', order: 0 }]);

    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), nbA);
    state = applySessionLinkData(state, 'a1', 'a2');
    state = applySessionLinkReference(state, 'a1', 'a2');
    expect(buildInspectorSnapshot(state).readModel.dataEdges).toHaveLength(1);

    // Switch to Notebook B -> links reset and epoch advances.
    state = hydrateSessionForNotebook(state, nbB, { forceReset: true });
    expect(state.notebookId).toBe('nb-b');
    expect(state.epoch).toBe(2);
    expect(buildInspectorSnapshot(state).readModel.dataEdges).toHaveLength(0);
    expect(buildInspectorSnapshot(state).readModel.referenceEdges).toHaveLength(0);
    expect(buildInspectorSnapshot(state).readModel.cells.map((c) => c.id)).toEqual(['b1']);

    // Late/stale events carrying Notebook A's ID must be ignored safely.
    expect(applySessionCellInserted(state, 'nb-a', 'a3', 0, 'late')).toBe(state);
    expect(applySessionCellEdited(state, 'nb-a', 'a1', 'late edit')).toBe(state);
    expect(applySessionCellRemoved(state, 'nb-a', 'a1')).toBe(state);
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

  it('renders disclosure, disabled execution control, missing-parent diagnostics, and zero fake save controls', () => {
    const notebook = makeNotebook('nb-1', [
      { id: 'c1', source: '# Definitions', order: 0 },
      { id: 'c2', source: '# Result', order: 1 },
    ]);
    let state = hydrateSessionForNotebook(createInitialSessionSyncState(), notebook);
    state = applySessionLinkData(state, 'c1', 'c2');
    state = applySessionCellRemoved(state, 'nb-1', 'c1');

    const html = renderToStaticMarkup(
      <DependencyInspector
        id="dependency-inspector-panel"
        open={true}
        controller={makeController(state)}
        onClose={() => undefined}
      />,
    );

    expect(html).toContain('Dependencies &amp; Readiness');
    expect(html).toContain(SESSION_LOCAL_DISCLOSURE);
    expect(html).toContain('Missing Required Parents');
    expect(html).toContain('Remove broken link');
    expect(html).toContain('Run cell (unavailable)');
    expect(html).toContain('disabled=""');
    expect(html).toContain('Not run');
    expect(html).toContain('Dismiss');
    expect(html).toContain('Data Dependencies');
    expect(html).toContain('Research References');
    expect(html).toContain('Valid Dependency Ordering');
    expect(html).not.toMatch(/save dependencies/i);
    expect(html).not.toContain('role="status"');
  });
});
