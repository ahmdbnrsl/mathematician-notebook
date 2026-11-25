import React, { useEffect, useRef, useState } from 'react';
import type {
  CellViewKind,
  NotebookWorkspaceProps,
  PlotConfigPatch,
  PlotConfigUpdateResult,
  PlotConfigView,
  PlotCoordinateSystemView,
} from '../contracts/notebook-view';

const DEFAULT_PLOT_VIEW: PlotConfigView = {
  coordinateSystem: 'cartesian_2d',
  variable: 'x',
  xMin: -10,
  xMax: 10,
  yMin: null,
  yMax: null,
  samples: 256,
  showGrid: true,
  xLabel: '',
  yLabel: '',
};

interface PlotConfigEditorProps {
  readonly cellId: string;
  readonly index: number;
  readonly config: PlotConfigView;
  readonly disabled: boolean;
  readonly onUpdate?: (id: string, patch: PlotConfigPatch) => PlotConfigUpdateResult;
}

function PlotConfigEditor({
  cellId,
  index,
  config,
  disabled,
  onUpdate,
}: PlotConfigEditorProps) {
  const [variableDraft, setVariableDraft] = useState(config.variable);
  const [xMinDraft, setXMinDraft] = useState(String(config.xMin));
  const [xMaxDraft, setXMaxDraft] = useState(String(config.xMax));
  const [yMinDraft, setYMinDraft] = useState(config.yMin === null ? '' : String(config.yMin));
  const [yMaxDraft, setYMaxDraft] = useState(config.yMax === null ? '' : String(config.yMax));
  const [samplesDraft, setSamplesDraft] = useState(String(config.samples));
  const [validationError, setValidationError] = useState('');
  const [expanded, setExpanded] = useState(true);

  useEffect(() => {
    setVariableDraft(config.variable);
    setXMinDraft(String(config.xMin));
    setXMaxDraft(String(config.xMax));
    setYMinDraft(config.yMin === null ? '' : String(config.yMin));
    setYMaxDraft(config.yMax === null ? '' : String(config.yMax));
    setSamplesDraft(String(config.samples));
  }, [
    cellId,
    config.variable,
    config.xMin,
    config.xMax,
    config.yMin,
    config.yMax,
    config.samples,
  ]);

  function commitPatch(patch: PlotConfigPatch) {
    if (!onUpdate) return;
    const result = onUpdate(cellId, patch);
    if (!result.ok) {
      setValidationError(result.error);
      return;
    }
    setValidationError('');
  }

  function commitRequiredNumber(raw: string, field: 'xMin' | 'xMax' | 'samples', integer = false) {
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) {
      setValidationError(`Plot ${field} must be a valid finite number.`);
      return;
    }
    if (integer && !Number.isInteger(parsed)) {
      setValidationError(`Plot ${field} must be an integer.`);
      return;
    }
    commitPatch({ [field]: parsed });
  }

  function commitOptionalNumber(raw: string, field: 'yMin' | 'yMax') {
    const trimmed = raw.trim();
    if (!trimmed) {
      commitPatch({ [field]: null });
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setValidationError(`Plot ${field} must be blank (auto) or a finite number.`);
      return;
    }
    commitPatch({ [field]: parsed });
  }

  const n = index + 1;
  const configBodyId = `plot-config-body-${cellId}`;
  const coordLabel =
    config.coordinateSystem === 'cartesian_2d'
      ? 'Cartesian 2D'
      : config.coordinateSystem === 'parametric_2d'
        ? 'Parametric 2D'
        : 'Polar 2D';

  return (
    <div
      className={`plot-config-panel ${expanded ? 'is-expanded' : 'is-collapsed'}`}
      data-testid={`plot-config-${cellId}`}
    >
      <div className="plot-config-bar">
        <div className="plot-config-summary" data-testid={`plot-config-summary-${cellId}`}>
          <span className="plot-config-summary-title">Plot settings</span>
          <span className="plot-config-summary-meta">
            {coordLabel} · {config.variable} ∈ [{config.xMin}, {config.xMax}] · {config.samples}{' '}
            samples · {config.showGrid ? 'Grid on' : 'Grid off'}
          </span>
        </div>
        <button
          type="button"
          className="plot-config-toggle"
          aria-expanded={expanded}
          aria-controls={configBodyId}
          aria-label={expanded ? `Hide plot settings ${n}` : `Show plot settings ${n}`}
          data-testid={`plot-config-toggle-${cellId}`}
          onClick={() => setExpanded((open) => !open)}
        >
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          <span>{expanded ? 'Hide settings' : 'Show settings'}</span>
        </button>
      </div>

      {expanded && (
        <div id={configBodyId} className="plot-config-body">
          <div className="plot-config-grid">
        <label className="plot-field">
          <span>Coordinate system</span>
          <select
            aria-label={`Plot coordinate system ${n}`}
            disabled={disabled || !onUpdate}
            value={config.coordinateSystem}
            onChange={(e) =>
              commitPatch({ coordinateSystem: e.target.value as PlotCoordinateSystemView })
            }
          >
            <option value="cartesian_2d">Cartesian 2D</option>
            <option value="parametric_2d">Parametric 2D</option>
            <option value="polar_2d">Polar 2D</option>
          </select>
        </label>

        <label className="plot-field">
          <span>Variable</span>
          <input
            type="text"
            aria-label={`Plot variable ${n}`}
            disabled={disabled || !onUpdate}
            maxLength={16}
            value={variableDraft}
            onChange={(e) => {
              const next = e.target.value;
              setVariableDraft(next);
              commitPatch({ variable: next });
            }}
          />
        </label>

        <label className="plot-field">
          <span>X min</span>
          <input
            type="number"
            step="any"
            aria-label={`Plot xMin ${n}`}
            disabled={disabled || !onUpdate}
            value={xMinDraft}
            onChange={(e) => {
              const next = e.target.value;
              setXMinDraft(next);
              commitRequiredNumber(next, 'xMin');
            }}
          />
        </label>

        <label className="plot-field">
          <span>X max</span>
          <input
            type="number"
            step="any"
            aria-label={`Plot xMax ${n}`}
            disabled={disabled || !onUpdate}
            value={xMaxDraft}
            onChange={(e) => {
              const next = e.target.value;
              setXMaxDraft(next);
              commitRequiredNumber(next, 'xMax');
            }}
          />
        </label>

        <label className="plot-field">
          <span>Y min (optional)</span>
          <input
            type="number"
            step="any"
            placeholder="Auto"
            aria-label={`Plot yMin ${n}`}
            disabled={disabled || !onUpdate}
            value={yMinDraft}
            onChange={(e) => {
              const next = e.target.value;
              setYMinDraft(next);
              commitOptionalNumber(next, 'yMin');
            }}
          />
        </label>

        <label className="plot-field">
          <span>Y max (optional)</span>
          <input
            type="number"
            step="any"
            placeholder="Auto"
            aria-label={`Plot yMax ${n}`}
            disabled={disabled || !onUpdate}
            value={yMaxDraft}
            onChange={(e) => {
              const next = e.target.value;
              setYMaxDraft(next);
              commitOptionalNumber(next, 'yMax');
            }}
          />
        </label>

        <label className="plot-field">
          <span>Samples (16–2000)</span>
          <input
            type="number"
            min={16}
            max={2000}
            step={1}
            aria-label={`Plot samples ${n}`}
            disabled={disabled || !onUpdate}
            value={samplesDraft}
            onChange={(e) => {
              const next = e.target.value;
              setSamplesDraft(next);
              commitRequiredNumber(next, 'samples', true);
            }}
          />
        </label>

        <div className="plot-field plot-field-switch">
          <span id={`plot-grid-label-${cellId}`} className="plot-field-heading">
            Gridlines
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={config.showGrid}
            aria-label={`Plot show grid ${n}`}
            data-testid={`plot-grid-switch-${cellId}`}
            className={`plot-switch ${config.showGrid ? 'is-checked' : ''}`}
            disabled={disabled || !onUpdate}
            onClick={() => commitPatch({ showGrid: !config.showGrid })}
          >
            <span className="plot-switch-track" aria-hidden="true">
              <span className="plot-switch-thumb" />
            </span>
            <span className="plot-switch-text">
              {config.showGrid ? 'Show grid' : 'Grid hidden'}
            </span>
          </button>
        </div>

        <label className="plot-field">
          <span>X axis label</span>
          <input
            type="text"
            maxLength={120}
            placeholder="Optional x label"
            aria-label={`Plot xLabel ${n}`}
            disabled={disabled || !onUpdate}
            value={config.xLabel}
            onChange={(e) => commitPatch({ xLabel: e.target.value })}
          />
        </label>

        <label className="plot-field">
          <span>Y axis label</span>
          <input
            type="text"
            maxLength={120}
            placeholder="Optional y label"
            aria-label={`Plot yLabel ${n}`}
            disabled={disabled || !onUpdate}
            value={config.yLabel}
            onChange={(e) => commitPatch({ yLabel: e.target.value })}
          />
        </label>
          </div>
        </div>
      )}

      {validationError && (
        <p role="alert" className="plot-config-error" data-testid="plot-config-error">
          {validationError}
        </p>
      )}
    </div>
  );
}

export function NotebookWorkspace({
  applicationActions,
  embedded = false,
  theme,
  themeNotice,
  items,
  note,
  dirty,
  busy,
  loading,
  error,
  invalid,
  previews,
  active,
  sidebar,
  state,
  toggleTheme,
  toggleSidebar,
  newNote,
  select,
  persist,
  refresh,
  rename,
  updateSource,
  insert,
  reorder,
  updatePlotConfig,
  remove,
  mode,
  previewAll,
  activate,
  renderMarkdown,
  renderPlot,
  renderPythonToolbar,
  renderPythonOutput,
  renderLeanToolbar,
  renderLeanOutput,
  renderCodeEditor,
}: NotebookWorkspaceProps) {
  const isSimulatedNotice = Boolean(themeNotice && /simulation|fixture/i.test(themeNotice));
  const isBusy = busy || loading;
  const previousIdsBeforeInsertRef = useRef<Set<string> | null>(null);
  const pendingEditFocusIdRef = useRef<string | null>(null);
  const pendingPreviewFocusIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!note) {
      previousIdsBeforeInsertRef.current = null;
      pendingEditFocusIdRef.current = null;
      pendingPreviewFocusIdRef.current = null;
      return;
    }

    if (previousIdsBeforeInsertRef.current) {
      const prevIds = previousIdsBeforeInsertRef.current;
      previousIdsBeforeInsertRef.current = null;
      const insertedCell = note.cells.find((cell) => !prevIds.has(cell.id));
      if (insertedCell) {
        activate(insertedCell.id);
        const textarea = document.getElementById(
          `source-${insertedCell.id}`,
        ) as HTMLTextAreaElement | null;
        textarea?.focus();
        textarea?.scrollIntoView({ block: 'nearest' });
      }
    }

    if (pendingEditFocusIdRef.current) {
      const targetId = pendingEditFocusIdRef.current;
      pendingEditFocusIdRef.current = null;
      if (!previews.has(targetId)) {
        const textarea = document.getElementById(
          `source-${targetId}`,
        ) as HTMLTextAreaElement | null;
        textarea?.focus();
        textarea?.scrollIntoView({ block: 'nearest' });
      }
    }

    if (pendingPreviewFocusIdRef.current) {
      const targetId = pendingPreviewFocusIdRef.current;
      pendingPreviewFocusIdRef.current = null;
      if (previews.has(targetId)) {
        const previewEl = document.getElementById(`preview-${targetId}`);
        previewEl?.focus();
      }
    }
  }, [note, previews, activate]);

  function isMarkdownCell(id: string): boolean {
    const cell = note?.cells.find((item) => item.id === id);
    return (cell?.type ?? 'markdown') === 'markdown';
  }

  function closePreviousEditorIfSwitching(nextId: string) {
    if (active && active !== nextId && isMarkdownCell(active) && !previews.has(active)) {
      mode(active, true);
    }
  }

  function handleSelectCell(id: string) {
    if (active !== id) {
      closePreviousEditorIfSwitching(id);
      activate(id);
    }
  }

  function handleInsert(at: number, kind: CellViewKind = 'markdown') {
    if (active && isMarkdownCell(active) && !previews.has(active)) {
      mode(active, true);
    }
    if (note) {
      previousIdsBeforeInsertRef.current = new Set(note.cells.map((cell) => cell.id));
    }
    insert(at, kind);
  }

  function handleEnterEdit(id: string) {
    if (busy) return;
    closePreviousEditorIfSwitching(id);
    pendingEditFocusIdRef.current = id;
    activate(id);
    mode(id, false);
  }

  function handleFinishEdit(id: string, restorePreviewFocus: boolean) {
    if (busy) return;
    if (restorePreviewFocus) {
      pendingPreviewFocusIdRef.current = id;
    }
    activate(id);
    mode(id, true);
  }

  function handleWorkspaceMouseDown(e: React.MouseEvent<HTMLElement>) {
    if (busy || !active || !isMarkdownCell(active) || previews.has(active)) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(
        '.cell, .insertion, .document-header, .document-alerts, .blank-notebook, .welcome',
      )
    ) {
      return;
    }
    mode(active, true);
  }

  function renderReorderButtons(index: number, total: number) {
    if (!reorder) return null;
    return (
      <>
        <button
          type="button"
          className="cell-action-btn cell-move-btn"
          aria-label={`Move cell ${index + 1} up`}
          title="Move cell up"
          disabled={busy || index === 0}
          onClick={() => reorder(index, index - 1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="cell-action-btn cell-move-btn"
          aria-label={`Move cell ${index + 1} down`}
          title="Move cell down"
          disabled={busy || index >= total - 1}
          onClick={() => reorder(index, index + 1)}
        >
          ↓
        </button>
        <span className="action-divider" aria-hidden="true" />
      </>
    );
  }

  function renderInsertionBar(at: number, placement: 'above' | 'below') {
    return (
      <div className="insertion" role="group" aria-label={`Insert cell at position ${at + 1}`}>
        <div className="insertion-group">
          <button type="button" disabled={busy} onClick={() => handleInsert(at, 'markdown')}>
            {placement === 'above' ? '＋ Insert Markdown above' : '＋ Add Markdown cell'}
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={placement === 'above' ? 'Insert Plot cell above' : `Add Plot cell after ${at}`}
            onClick={() => handleInsert(at, 'plot')}
          >
            ＋ Plot
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={
              placement === 'above' ? 'Insert Python cell above' : `Add Python cell after ${at}`
            }
            onClick={() => handleInsert(at, 'python')}
          >
            ＋ Python
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={
              placement === 'above' ? 'Insert Lean 4 cell above' : `Add Lean 4 cell after ${at}`
            }
            onClick={() => handleInsert(at, 'lean')}
          >
            ＋ Lean 4
          </button>
        </div>
      </div>
    );
  }

  const markdownCells = note
    ? note.cells.filter((cell) => (cell.type ?? 'markdown') === 'markdown')
    : [];
  const allMarkdownPreviewing =
    markdownCells.length > 0 && markdownCells.every((cell) => previews.has(cell.id));

  const documentContent = (
    <>
      <div className="document-header">
        <div className={`document-header-inner ${note ? '' : 'is-empty-selection'}`}>
          <div className="title-row">
            {note ? (
              <input
                aria-label="Notebook title"
                title="Click to rename notebook"
                className="title"
                disabled={busy}
                value={note.title}
                placeholder="Untitled notebook"
                onChange={(e) => rename(e.target.value)}
              />
            ) : (
              <h1>Research workspace</h1>
            )}
            <div className="document-actions">
              <span
                role="status"
                className={`save-state ${dirty ? 'dirty' : ''} ${error ? 'failed' : ''} ${
                  busy ? 'is-busy' : ''
                }`}
              >
                <span className="save-icon" aria-hidden="true">
                  {busy ? '◌' : error ? '!' : dirty ? '●' : '✓'}
                </span>{' '}
                {state}
              </span>
              {note && markdownCells.length > 0 && (
                <button
                  type="button"
                  className="toolbar-action"
                  disabled={busy}
                  onClick={() => previewAll()}
                >
                  {allMarkdownPreviewing ? 'Edit selected' : 'Preview all'}
                </button>
              )}
              <button
                type="button"
                className="primary"
                disabled={!note || busy || !dirty}
                onClick={persist}
              >
                Save notebook
              </button>
            </div>
          </div>
        </div>
      </div>

      {(error || invalid > 0) && (
        <div className={`document-alerts ${note ? '' : 'is-empty-selection'}`}>
          {error && (
            <div role="alert" className="error">
              <span>{error}</span>
              <button type="button" disabled={busy} onClick={() => refresh()}>
                Refresh saved list
              </button>
            </div>
          )}
          {invalid > 0 && (
            <p role="alert" className="error">
              {invalid} unsupported or malformed records were left untouched and hidden.
            </p>
          )}
        </div>
      )}

      {!note ? (
        <section className="welcome">
          <h2>Select or create a notebook to begin.</h2>
          <p>
            Keep conjectures, observations, plot specifications, Python scripts, and Lean 4
            theorems together in a structured local research notebook.
          </p>
          <button
            type="button"
            className="primary"
            disabled={busy || loading}
            onClick={newNote}
          >
            Create notebook
          </button>
        </section>
      ) : (
        <article aria-label="Notebook document">
          {note.cells.length === 0 ? (
            <section className="blank-notebook">
              <h2>Begin with a question.</h2>
              <p>
                Add a Markdown cell for prose and LaTeX, a Plot specification cell, a Python 3
                source cell, or a Lean 4 theorem cell.
              </p>
              <div className="blank-notebook-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => handleInsert(0, 'markdown')}
                >
                  ＋ Add Markdown cell
                </button>
                <button
                  type="button"
                  className="blank-kind-btn"
                  disabled={busy}
                  onClick={() => handleInsert(0, 'plot')}
                >
                  ＋ Add Plot
                </button>
                <button
                  type="button"
                  className="blank-kind-btn"
                  disabled={busy}
                  onClick={() => handleInsert(0, 'python')}
                >
                  ＋ Add Python
                </button>
                <button
                  type="button"
                  className="blank-kind-btn"
                  disabled={busy}
                  onClick={() => handleInsert(0, 'lean')}
                >
                  ＋ Add Lean 4
                </button>
              </div>
            </section>
          ) : (
            <>
              {renderInsertionBar(0, 'above')}
              {note.cells.map((c, i) => {
                const kind: CellViewKind = c.type ?? 'markdown';
                const isPreview = kind === 'markdown' && previews.has(c.id);
                const isSelected = active === c.id;
                const totalCells = note.cells.length;

                const sectionLabel =
                  kind === 'plot'
                    ? `Plot cell ${i + 1}`
                    : kind === 'python'
                      ? `Python cell ${i + 1}`
                      : kind === 'lean'
                        ? `Lean 4 cell ${i + 1}`
                        : `Markdown cell ${i + 1}`;

                return (
                  <React.Fragment key={c.id}>
                    <section
                      className={`cell cell-kind-${kind} ${isSelected ? 'selected' : ''} ${
                        isPreview ? 'is-preview' : 'is-editing'
                      }`}
                      data-cell-kind={kind}
                      data-cell-id={c.id}
                      aria-label={sectionLabel}
                      onFocusCapture={(e) => {
                        if (!(e.target as HTMLElement).closest('button')) handleSelectCell(c.id);
                      }}
                      onMouseDownCapture={(e) => {
                        if (!(e.target as HTMLElement).closest('button')) {
                          handleSelectCell(c.id);
                        }
                      }}
                    >
                      <div className="gutter" aria-hidden="true">
                        <span className="gutter-index">{String(i + 1).padStart(2, '0')}</span>
                      </div>
                      <div className="cell-body">
                        {kind === 'markdown' ? (
                          isPreview ? (
                            <>
                              <div className="cell-toolbar cell-toolbar-reading">
                                <span className="cell-kind">Markdown</span>
                                <div className="cell-actions">
                                  {renderReorderButtons(i, totalCells)}
                                  <button
                                    type="button"
                                    className="cell-action-btn"
                                    aria-label={`Edit cell ${i + 1}`}
                                    disabled={busy}
                                    onClick={() => handleEnterEdit(c.id)}
                                  >
                                    Edit
                                  </button>
                                  <span className="action-divider" aria-hidden="true" />
                                  <button
                                    type="button"
                                    className="delete"
                                    aria-label={`Delete cell ${i + 1}`}
                                    disabled={busy}
                                    onClick={() => remove(c.id)}
                                  >
                                    Delete
                                  </button>
                                </div>
                              </div>
                              <div
                                id={`preview-${c.id}`}
                                className="prose"
                                tabIndex={0}
                                aria-label={`Markdown preview ${i + 1}. Double-click or press Enter to edit.`}
                                onDoubleClick={() => handleEnterEdit(c.id)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && e.target === e.currentTarget) {
                                    e.preventDefault();
                                    handleEnterEdit(c.id);
                                  }
                                }}
                              >
                                {renderMarkdown(c.source)}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="cell-toolbar cell-toolbar-editing">
                                <span className="cell-kind">Markdown · Editing</span>
                                <div className="cell-actions">
                                  {renderReorderButtons(i, totalCells)}
                                  <button
                                    type="button"
                                    className="cell-action-btn cell-done-btn"
                                    aria-label={`Done editing cell ${i + 1}`}
                                    disabled={busy}
                                    onClick={() => handleFinishEdit(c.id, true)}
                                  >
                                    Done
                                  </button>
                                  <span className="action-divider" aria-hidden="true" />
                                  <button
                                    type="button"
                                    className="delete"
                                    aria-label={`Delete cell ${i + 1}`}
                                    disabled={busy}
                                    onClick={() => remove(c.id)}
                                  >
                                    Delete
                                  </button>
                                </div>
                              </div>
                              <div className="cell-editor-split">
                                <div className="source-wrap">
                                  <textarea
                                    id={`source-${c.id}`}
                                    aria-label={`Markdown source ${i + 1}`}
                                    spellCheck={false}
                                    disabled={busy}
                                    value={c.source}
                                    placeholder={
                                      '# A research question\n\nWrite an observation, conjecture, or next step…'
                                    }
                                    onChange={(e) => updateSource(c.id, e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.nativeEvent.isComposing) return;
                                      if (e.key === 'Escape') {
                                        e.preventDefault();
                                        handleFinishEdit(c.id, true);
                                      } else if (e.key === 'Enter' && e.shiftKey) {
                                        e.preventDefault();
                                        handleFinishEdit(c.id, true);
                                      }
                                    }}
                                  />
                                </div>
                                <div
                                  className="live-preview-pane"
                                  aria-label={`Live Markdown preview ${i + 1}`}
                                >
                                  <div className="live-preview-header">
                                    <span className="live-preview-label">Live preview</span>
                                  </div>
                                  <div className="prose prose-live">
                                    {renderMarkdown(c.source)}
                                  </div>
                                </div>
                              </div>
                            </>
                          )
                        ) : kind === 'plot' ? (
                          <>
                            <div className="cell-toolbar cell-toolbar-editing">
                              <div className="cell-kind-group">
                                <span className="cell-kind cell-kind-badge is-plot">
                                  Interactive Plot
                                </span>
                                <span className="cell-mode-pill">
                                  {(c.plotConfig ?? DEFAULT_PLOT_VIEW).coordinateSystem ===
                                  'cartesian_2d'
                                    ? 'Cartesian 2D'
                                    : (c.plotConfig ?? DEFAULT_PLOT_VIEW).coordinateSystem ===
                                        'parametric_2d'
                                      ? 'Parametric 2D'
                                      : 'Polar 2D'}
                                </span>
                              </div>
                              <div className="cell-actions">
                                {renderReorderButtons(i, totalCells)}
                                <button
                                  type="button"
                                  className="delete"
                                  aria-label={`Delete cell ${i + 1}`}
                                  disabled={busy}
                                  onClick={() => remove(c.id)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                            <div className="structured-cell-content">
                              <div className="plot-expression-wrap">
                                <label
                                  htmlFor={`source-${c.id}`}
                                  className="cell-field-label"
                                >
                                  Mathematical expression (declarative text — not JavaScript)
                                </label>
                                <textarea
                                  id={`source-${c.id}`}
                                  className="code-editor plot-expression-editor"
                                  aria-label={`Plot expression ${i + 1}`}
                                  spellCheck={false}
                                  autoCapitalize="off"
                                  autoCorrect="off"
                                  disabled={busy}
                                  value={c.source}
                                  placeholder="sin(x) + 0.5 * cos(2*x)"
                                  onChange={(e) => updateSource(c.id, e.target.value)}
                                />
                              </div>
                              {renderPlot ? (
                                renderPlot(c.source, c.plotConfig ?? DEFAULT_PLOT_VIEW, {
                                  cellId: c.id,
                                  index: i,
                                  theme,
                                })
                              ) : (
                                <div
                                  className="cell-runtime-notice"
                                  role="status"
                                  data-testid="cell-runtime-status"
                                >
                                  <strong>Plot renderer unavailable in standalone preview</strong>
                                  <span>
                                    {' '}
                                    — Expression and plot parameters are saved locally as
                                    declarative specification data.
                                  </span>
                                </div>
                              )}
                              <PlotConfigEditor
                                cellId={c.id}
                                index={i}
                                config={c.plotConfig ?? DEFAULT_PLOT_VIEW}
                                disabled={busy}
                                onUpdate={updatePlotConfig}
                              />
                            </div>
                          </>
                        ) : kind === 'python' ? (
                          <>
                            <div className="cell-toolbar cell-toolbar-editing">
                              <div className="cell-kind-group">
                                <span className="cell-kind cell-kind-badge is-python">
                                  Python 3
                                </span>
                                {renderPythonToolbar ? (
                                  renderPythonToolbar({
                                    cellId: c.id,
                                    index: i,
                                    source: c.source,
                                    theme,
                                    busy,
                                  })
                                ) : (
                                  <span className="cell-mode-pill">Manual execution</span>
                                )}
                              </div>
                              <div className="cell-actions">
                                {renderReorderButtons(i, totalCells)}
                                <button
                                  type="button"
                                  className="delete"
                                  aria-label={`Delete cell ${i + 1}`}
                                  disabled={busy}
                                  onClick={() => remove(c.id)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                            <div className="structured-cell-content">
                              <div className="source-wrap">
                                {renderCodeEditor ? (
                                  renderCodeEditor({
                                    cellId: c.id,
                                    index: i,
                                    language: 'python',
                                    ariaLabel: `Python source ${i + 1}`,
                                    source: c.source,
                                    placeholder:
                                      '# Python 3 source (stored locally as plain text, never auto-executed)\nimport sympy as sp',
                                    disabled: busy,
                                    onChange: (next) => updateSource(c.id, next),
                                  })
                                ) : (
                                  <textarea
                                    id={`source-${c.id}`}
                                    className="code-editor"
                                    aria-label={`Python source ${i + 1}`}
                                    spellCheck={false}
                                    autoCapitalize="off"
                                    autoCorrect="off"
                                    disabled={busy}
                                    value={c.source}
                                    placeholder={
                                      '# Python 3 source (stored locally as plain text, never auto-executed)\nimport sympy as sp'
                                    }
                                    onChange={(e) => updateSource(c.id, e.target.value)}
                                  />
                                )}
                              </div>
                              {renderPythonOutput ? (
                                renderPythonOutput({
                                  cellId: c.id,
                                  index: i,
                                  source: c.source,
                                  theme,
                                  busy,
                                })
                              ) : (
                                <div
                                  className="cell-runtime-notice"
                                  role="status"
                                  data-testid="cell-runtime-status"
                                >
                                  <strong>Python runtime not connected</strong>
                                  <span>
                                    {' '}
                                    — Source is stored locally as plain text and is never
                                    auto-executed.
                                  </span>
                                </div>
                              )}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="cell-toolbar cell-toolbar-editing">
                              <div className="cell-kind-group">
                                <span className="cell-kind cell-kind-badge is-lean">Lean 4</span>
                                {renderLeanToolbar ? (
                                  renderLeanToolbar({
                                    cellId: c.id,
                                    index: i,
                                    source: c.source,
                                    theme,
                                    busy: isBusy,
                                  })
                                ) : (
                                  <span className="cell-mode-pill">Manual verification</span>
                                )}
                              </div>
                              <div className="cell-actions">
                                {renderReorderButtons(i, totalCells)}
                                <button
                                  type="button"
                                  className="delete"
                                  aria-label={`Delete cell ${i + 1}`}
                                  disabled={busy}
                                  onClick={() => remove(c.id)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                            <div className="structured-cell-content">
                              <div className="source-wrap">
                                {renderCodeEditor ? (
                                  renderCodeEditor({
                                    cellId: c.id,
                                    index: i,
                                    language: 'lean',
                                    ariaLabel: `Lean 4 source ${i + 1}`,
                                    source: c.source,
                                    placeholder:
                                      '-- Lean 4 source (stored locally as plain text, never auto-checked)\ntheorem trivial_truth : True := trivial',
                                    disabled: busy,
                                    onChange: (next) => updateSource(c.id, next),
                                  })
                                ) : (
                                  <textarea
                                    id={`source-${c.id}`}
                                    className="code-editor"
                                    aria-label={`Lean 4 source ${i + 1}`}
                                    spellCheck={false}
                                    autoCapitalize="off"
                                    autoCorrect="off"
                                    disabled={busy}
                                    value={c.source}
                                    placeholder={
                                      '-- Lean 4 source (stored locally as plain text, never auto-checked)\ntheorem trivial_truth : True := trivial'
                                    }
                                    onChange={(e) => updateSource(c.id, e.target.value)}
                                  />
                                )}
                              </div>
                              {renderLeanOutput ? (
                                renderLeanOutput({
                                  cellId: c.id,
                                  index: i,
                                  source: c.source,
                                  theme,
                                  busy: isBusy,
                                })
                              ) : (
                                <div
                                  className="cell-runtime-notice"
                                  role="status"
                                  data-testid="cell-runtime-status"
                                >
                                  <strong>Lean proof checker not connected</strong>
                                  <span>
                                    {' '}
                                    — Source is stored locally as plain text. No proof checking or
                                    goal state is active.
                                  </span>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </section>
                    {renderInsertionBar(i + 1, 'below')}
                  </React.Fragment>
                );
              })}
            </>
          )}
        </article>
      )}
    </>
  );

  if (embedded) {
    return (
      <div className={`workspace is-embedded ${isBusy ? 'is-busy' : ''}`}>
        <div
          className="workspace-document-pane"
          aria-busy={isBusy || undefined}
          onMouseDown={handleWorkspaceMouseDown}
        >
          {documentContent}
        </div>
      </div>
    );
  }

  return (
    <div className={`workspace ${sidebar ? '' : 'rail-hidden'} ${isBusy ? 'is-busy' : ''}`}>
      <header className="appbar">
        <button
          type="button"
          className="icon-button"
          aria-label={sidebar ? 'Hide notebook sidebar' : 'Show notebook sidebar'}
          aria-expanded={sidebar}
          aria-controls="library"
          onClick={() => toggleSidebar()}
        >
          ☰
        </button>
        <div className="brand">
          <img
            src="/brand/sigmath-mark.webp"
            alt=""
            aria-hidden="true"
            width={25}
            height={20}
            className="brand-mark-img"
            decoding="async"
          />
          <span className="brand-name">Sigmath Notebook</span>
        </div>
        <div className="appbar-actions">
          {themeNotice && (
            <span role="status" className="preview-notice" title={themeNotice}>
              {isSimulatedNotice ? 'Preview mode — changes not saved' : themeNotice}
            </span>
          )}
          {applicationActions != null &&
            typeof applicationActions !== 'boolean' && (
              <div className="application-actions">{applicationActions}</div>
            )}
          <button
            type="button"
            className="theme-toggle"
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
            onClick={toggleTheme}
          >
            <span aria-hidden="true">{theme === 'light' ? '◐' : '☼'}</span>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
        </div>
      </header>

      <aside id="library" hidden={!sidebar} aria-busy={loading || undefined}>
        <div className="rail-top">
          <div className="rail-heading">
            <h2>Notebooks</h2>
            <span className="count" aria-label={`${items.length} notebooks`}>
              {items.length}
            </span>
          </div>
          <button
            type="button"
            className="primary new-notebook"
            disabled={busy || loading}
            onClick={newNote}
          >
            <span aria-hidden="true">＋</span> New notebook
          </button>
        </div>

        {loading ? (
          <p role="status" className="rail-message is-loading">
            Opening library…
          </p>
        ) : items.length === 0 ? (
          <p className="rail-message">No saved notebooks yet.</p>
        ) : (
          <nav aria-label="Saved notebooks">
            {items.map((n) => (
              <button
                type="button"
                disabled={busy}
                aria-current={note?.id === n.id ? 'page' : undefined}
                key={n.id}
                onClick={() => select(n.id)}
              >
                <span className="nav-copy">
                  <strong>{n.title}</strong>
                  <small>
                    {n.cellCount} {n.cellCount === 1 ? 'cell' : 'cells'}
                    {n.updatedLabel ? ` · ${n.updatedLabel}` : ''}
                  </small>
                </span>
              </button>
            ))}
          </nav>
        )}
      </aside>

      <main aria-busy={isBusy || undefined} onMouseDown={handleWorkspaceMouseDown}>
        {documentContent}
      </main>
    </div>
  );
}
