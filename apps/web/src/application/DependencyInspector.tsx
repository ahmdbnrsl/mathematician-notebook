import { useEffect, useState, type FormEvent } from 'react';
import type { DependencyInspectorController } from './useNotebookController';
import {
  SESSION_LOCAL_DISCLOSURE,
  formatBlockingReason,
  formatCellLabel,
  formatMissingCellLabel,
  resolveCellLabel,
} from './notebookSessionSync';
import './dependencyInspector.css';

export interface DependencyInspectorToggleProps {
  readonly open: boolean;
  readonly controlsId: string;
  readonly missingParentCount: number;
  readonly onToggle: () => void;
}

export function DependencyInspectorToggle({
  open,
  controlsId,
  missingParentCount,
  onToggle,
}: DependencyInspectorToggleProps) {
  return (
    <button
      type="button"
      className="inspector-toggle"
      aria-expanded={open}
      aria-controls={controlsId}
      aria-label="Dependencies & Readiness"
      onClick={onToggle}
    >
      Inspector
      {missingParentCount > 0 ? (
        <span className="inspector-toggle-alert" aria-hidden="true" />
      ) : null}
    </button>
  );
}

export interface DependencyInspectorProps {
  readonly id: string;
  readonly open: boolean;
  readonly controller: DependencyInspectorController;
  readonly onClose: () => void;
}

function statusBadgeClass(status: string): string {
  if (status === 'blocked' || status === 'failed') return 'inspector-badge is-blocked';
  if (status === 'succeeded') return 'inspector-badge is-fresh';
  return 'inspector-badge';
}

function freshnessBadgeClass(freshness: string): string {
  if (freshness === 'missing_dependency') return 'inspector-badge is-blocked';
  if (freshness === 'stale') return 'inspector-badge is-stale';
  if (freshness === 'fresh') return 'inspector-badge is-fresh';
  return 'inspector-badge';
}

export function DependencyInspector({
  id,
  open,
  controller,
  onClose,
}: DependencyInspectorProps) {
  const [dataSource, setDataSource] = useState('');
  const [dataTarget, setDataTarget] = useState('');
  const [refSource, setRefSource] = useState('');
  const [refTarget, setRefTarget] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('dialog[open]')) return;
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const { snapshot } = controller;
  const { readModel, selectedCell, selectedExecutionOrder, notebookExecutionOrder, feedback } =
    snapshot;
  const cells = readModel.cells;
  const liveIds = new Set<string>(cells.map((cell) => cell.id));
  const defaultSource = cells[0]?.id ?? '';
  const defaultTarget = cells[1]?.id ?? cells[0]?.id ?? '';
  const effectiveDataSource = liveIds.has(dataSource) ? dataSource : defaultSource;
  const effectiveDataTarget = liveIds.has(dataTarget) ? dataTarget : defaultTarget;
  const effectiveRefSource = liveIds.has(refSource) ? refSource : defaultSource;
  const effectiveRefTarget = liveIds.has(refTarget) ? refTarget : defaultTarget;

  const incomingDataEdges = selectedCell
    ? readModel.dataEdges.filter(
        (edge) => edge.target === selectedCell.id && liveIds.has(edge.source),
      )
    : [];
  const outgoingDataEdges = selectedCell
    ? readModel.dataEdges.filter(
        (edge) => edge.source === selectedCell.id && liveIds.has(edge.target),
      )
    : [];

  function handleLinkData(event: FormEvent) {
    event.preventDefault();
    if (!effectiveDataSource || !effectiveDataTarget) return;
    controller.linkData(effectiveDataSource, effectiveDataTarget);
  }

  function handleLinkRef(event: FormEvent) {
    event.preventDefault();
    if (!effectiveRefSource || !effectiveRefTarget) return;
    controller.linkRef(effectiveRefSource, effectiveRefTarget);
  }

  return (
    <section
      id={id}
      className="dependency-inspector"
      aria-labelledby="dependency-inspector-heading"
    >
      <div className="inspector-header">
        <h2 id="dependency-inspector-heading">Dependencies &amp; Readiness</h2>
        <button
          type="button"
          className="inspector-close"
          aria-label="Close Dependencies & Readiness"
          onClick={onClose}
        >
          Close
        </button>
      </div>

      <div className="inspector-body">
        <p className="inspector-disclosure" data-testid="session-local-disclosure">
          {SESSION_LOCAL_DISCLOSURE}
        </p>

        {feedback ? (
          feedback.kind === 'error' ? (
            <p className="inspector-feedback is-error" role="alert" data-testid="inspector-error">
              {feedback.message}
            </p>
          ) : (
            <p className="inspector-feedback" aria-live="polite" data-testid="inspector-feedback">
              {feedback.message}
            </p>
          )
        ) : null}

        {snapshot.notebookId === null ? (
          <p className="inspector-empty">
            Open or create a notebook to inspect cell dependencies, research references, and execution readiness.
          </p>
        ) : cells.length === 0 || !selectedCell ? (
          <p className="inspector-empty">
            This notebook has no cells yet. Add a Markdown cell to inspect dependencies and readiness.
          </p>
        ) : (
          <>
            <div className="inspector-section">
              <div className="inspector-field">
                <label htmlFor="inspector-cell-select">Selected cell</label>
                <select
                  id="inspector-cell-select"
                  className="inspector-select"
                  value={selectedCell.id}
                  onChange={(event) => controller.selectCell(event.target.value)}
                >
                  {cells.map((cell) => (
                    <option key={cell.id} value={cell.id}>
                      {formatCellLabel(cell)}
                    </option>
                  ))}
                </select>
              </div>

              <h3>Execution Readiness &amp; Freshness</h3>
              <dl className="inspector-meta">
                <dt>Execution status</dt>
                <dd>
                  <span
                    className={statusBadgeClass(selectedCell.executionStatus)}
                    data-testid="inspector-execution-status"
                  >
                    {selectedCell.executionStatus}
                  </span>
                </dd>
                <dt>Freshness</dt>
                <dd>
                  <span
                    className={freshnessBadgeClass(selectedCell.freshness)}
                    data-testid="inspector-freshness"
                  >
                    {selectedCell.freshness}
                  </span>
                </dd>
                <dt>Source revision</dt>
                <dd>
                  <span className="inspector-mono" data-testid="inspector-source-revision">
                    r{selectedCell.sourceRevision}
                  </span>
                </dd>
                <dt>Result current</dt>
                <dd data-testid="inspector-result-current">
                  {selectedCell.isResultCurrent
                    ? 'Yes'
                    : selectedCell.hasRunHistory
                      ? 'No (stale)'
                      : 'No (not executed)'}
                </dd>
                <dt>Run history</dt>
                <dd data-testid="inspector-run-history">
                  {selectedCell.lastOutcome
                    ? `${selectedCell.lastOutcome.status} (${selectedCell.lastOutcome.runId})`
                    : 'None recorded'}
                </dd>
                <dt>Eligibility</dt>
                <dd data-testid="inspector-eligibility">
                  {selectedCell.blockingReasons.length > 0
                    ? selectedCell.blockingReasons
                        .map((reason) => formatBlockingReason(reason, cells))
                        .join(' ')
                    : 'Ready for manual run (runtime unavailable)'}
                </dd>
              </dl>

              <div className="inspector-run-row">
                <button
                  type="button"
                  className="inspector-run-disabled"
                  disabled
                  aria-describedby="inspector-run-note"
                >
                  Run cell (unavailable)
                </button>
                <p id="inspector-run-note" className="inspector-note">
                  Local Python and Lean runtimes are not connected in this prototype. Cells are never executed automatically.
                </p>
              </div>
            </div>

            {readModel.diagnostics.missingParents.length > 0 ? (
              <div
                className="inspector-section is-warning"
                data-testid="inspector-missing-parents"
              >
                <h3>Missing Required Parents</h3>
                <p className="inspector-note">
                  Dependent cells are preserved when a parent is deleted and are not reassigned automatically.
                </p>
                <ul className="inspector-list">
                  {readModel.diagnostics.missingParents.map((diagnostic) => {
                    const childLabel = resolveCellLabel(cells, diagnostic.childId);
                    const missingLabel = formatMissingCellLabel(diagnostic.missingParentId);
                    return (
                      <li key={diagnostic.edgeId} className="inspector-list-item">
                        <span className="inspector-list-label">
                          <strong>{childLabel}</strong> requires{' '}
                          <code title={diagnostic.missingParentId}>{missingLabel}</code>
                        </span>
                        <button
                          type="button"
                          className="inspector-action-btn"
                          aria-label={`Remove broken dependency from ${missingLabel} to ${childLabel}`}
                          onClick={() => controller.unlinkData(diagnostic.edgeId)}
                        >
                          Remove broken link
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            <div className="inspector-section" data-testid="inspector-data-section">
              <h3>Data Dependencies</h3>
              <p className="inspector-note">
                Directed acyclic execution links. Editing an upstream parent marks downstream children stale.
              </p>

              <h4>Direct data parents ({incomingDataEdges.length})</h4>
              {incomingDataEdges.length === 0 ? (
                <p className="inspector-note">No direct data parents for this cell.</p>
              ) : (
                <ul className="inspector-list" data-testid="inspector-data-parents">
                  {incomingDataEdges.map((edge) => {
                    const parentLabel = resolveCellLabel(cells, edge.source);
                    return (
                      <li key={edge.id} className="inspector-list-item">
                        <span className="inspector-list-label">{parentLabel}</span>
                        <button
                          type="button"
                          className="inspector-action-btn"
                          aria-label={`Unlink data parent ${parentLabel}`}
                          onClick={() => controller.unlinkData(edge.id)}
                        >
                          Unlink
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <h4>Direct data children ({outgoingDataEdges.length})</h4>
              {outgoingDataEdges.length === 0 ? (
                <p className="inspector-note">No direct data children for this cell.</p>
              ) : (
                <ul className="inspector-list" data-testid="inspector-data-children">
                  {outgoingDataEdges.map((edge) => {
                    const childLabel = resolveCellLabel(cells, edge.target);
                    return (
                      <li key={edge.id} className="inspector-list-item">
                        <span className="inspector-list-label">{childLabel}</span>
                        <button
                          type="button"
                          className="inspector-action-btn"
                          aria-label={`Unlink data child ${childLabel}`}
                          onClick={() => controller.unlinkData(edge.id)}
                        >
                          Unlink
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <form className="inspector-form" onSubmit={handleLinkData}>
                <div className="inspector-field">
                  <label htmlFor="inspector-data-source">Parent cell (upstream)</label>
                  <select
                    id="inspector-data-source"
                    className="inspector-select"
                    value={effectiveDataSource}
                    onChange={(event) => setDataSource(event.target.value)}
                  >
                    {cells.map((cell) => (
                      <option key={cell.id} value={cell.id}>
                        {formatCellLabel(cell)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="inspector-field">
                  <label htmlFor="inspector-data-target">Child cell (downstream)</label>
                  <select
                    id="inspector-data-target"
                    className="inspector-select"
                    value={effectiveDataTarget}
                    onChange={(event) => setDataTarget(event.target.value)}
                  >
                    {cells.map((cell) => (
                      <option key={cell.id} value={cell.id}>
                        {formatCellLabel(cell)}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="submit" className="inspector-form-submit">
                  Link data dependency
                </button>
              </form>
            </div>

            <div className="inspector-section" data-testid="inspector-reference-section">
              <h3>Research References</h3>
              <p className="inspector-note">
                Conceptual cross-references may be bidirectional or cyclic and do not affect freshness or execution order.
              </p>

              {selectedCell.referenceEdges.length === 0 ? (
                <p className="inspector-note">No research references linked to this cell.</p>
              ) : (
                <ul className="inspector-list" data-testid="inspector-reference-list">
                  {selectedCell.referenceEdges.map((edge) => {
                    const sourceLabel = resolveCellLabel(cells, edge.source);
                    const targetLabel = resolveCellLabel(cells, edge.target);
                    return (
                      <li key={edge.id} className="inspector-list-item">
                        <span className="inspector-list-label">
                          {sourceLabel} → {targetLabel}
                        </span>
                        <button
                          type="button"
                          className="inspector-action-btn"
                          aria-label={`Unlink reference from ${sourceLabel} to ${targetLabel}`}
                          onClick={() => controller.unlinkRef(edge.id)}
                        >
                          Unlink
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <form className="inspector-form" onSubmit={handleLinkRef}>
                <div className="inspector-field">
                  <label htmlFor="inspector-ref-source">Reference from</label>
                  <select
                    id="inspector-ref-source"
                    className="inspector-select"
                    value={effectiveRefSource}
                    onChange={(event) => setRefSource(event.target.value)}
                  >
                    {cells.map((cell) => (
                      <option key={cell.id} value={cell.id}>
                        {formatCellLabel(cell)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="inspector-field">
                  <label htmlFor="inspector-ref-target">Reference to</label>
                  <select
                    id="inspector-ref-target"
                    className="inspector-select"
                    value={effectiveRefTarget}
                    onChange={(event) => setRefTarget(event.target.value)}
                  >
                    {cells.map((cell) => (
                      <option key={cell.id} value={cell.id}>
                        {formatCellLabel(cell)}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="submit" className="inspector-form-submit">
                  Link reference
                </button>
              </form>
            </div>

            <div className="inspector-section" data-testid="inspector-order-section">
              <h3>Valid Dependency Ordering</h3>

              <h4>Selected cell upstream order</h4>
              {selectedExecutionOrder?.ok ? (
                <ol className="inspector-order-list" data-testid="selected-execution-order">
                  {selectedExecutionOrder.value.orderedCellIds.map((cellId) => (
                    <li key={cellId}>{resolveCellLabel(cells, cellId)}</li>
                  ))}
                </ol>
              ) : (
                <p className="inspector-note" data-testid="selected-execution-order-blocked">
                  {selectedExecutionOrder ? selectedExecutionOrder.error.message : 'Unavailable.'}
                </p>
              )}

              <h4>Whole-notebook dependency order</h4>
              {notebookExecutionOrder.ok ? (
                <ol className="inspector-order-list" data-testid="notebook-execution-order">
                  {notebookExecutionOrder.value.orderedCellIds.map((cellId) => (
                    <li key={cellId}>{resolveCellLabel(cells, cellId)}</li>
                  ))}
                </ol>
              ) : (
                <p className="inspector-note" data-testid="notebook-execution-order-blocked">
                  {notebookExecutionOrder.error.message}
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
