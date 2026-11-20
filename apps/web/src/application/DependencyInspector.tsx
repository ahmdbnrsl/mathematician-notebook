import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { DependencyInspectorController } from './useNotebookController';
import {
  formatBlockingReason,
  formatCellLabel,
  formatMissingCellLabel,
  resolveCellLabel,
  type EdgePersistenceStatus,
} from './notebookSessionSync';
import './dependencyInspector.css';

export type InspectorTab = 'relationships' | 'readiness' | 'diagnostics';

const INSPECTOR_TABS: readonly { readonly id: InspectorTab; readonly label: string }[] = [
  { id: 'relationships', label: 'Relationships' },
  { id: 'readiness', label: 'Readiness' },
  { id: 'diagnostics', label: 'Diagnostics' },
];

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
      <span className="inspector-toggle-full">Inspector</span>
      <span className="inspector-toggle-compact" aria-hidden="true">
        Deps
      </span>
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
  readonly initialTab?: InspectorTab;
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

function describeFreshnessLabel(freshness: string, hasRunHistory: boolean): string {
  if (freshness === 'missing_dependency') return 'Missing prerequisite';
  if (freshness === 'fresh') return 'Up to date';
  return hasRunHistory ? 'Outdated since last run' : 'Not run yet';
}

function describeOutputState(isResultCurrent: boolean, hasRunHistory: boolean): string {
  if (isResultCurrent) return 'Current output';
  if (hasRunHistory) return 'Stale output — rerun required';
  return 'Not run (no execution recorded)';
}

function persistenceStripMeta(status: EdgePersistenceStatus): {
  readonly label: string;
  readonly detail: string | null;
  readonly tone: 'neutral' | 'saved' | 'pending' | 'error';
  readonly canRetry: boolean;
} {
  switch (status.kind) {
    case 'idle':
      return {
        label: 'Local notebook storage',
        detail: 'Links save locally with each notebook; readiness resets on reload.',
        tone: 'neutral',
        canRetry: false,
      };
    case 'saved':
      return {
        label: 'Saved locally',
        detail: null,
        tone: 'saved',
        canRetry: false,
      };
    case 'saving':
      return {
        label: 'Saving links…',
        detail: null,
        tone: 'pending',
        canRetry: false,
      };
    case 'pending_notebook_save':
      return {
        label: 'Pending notebook save',
        detail: status.reason,
        tone: 'pending',
        canRetry: false,
      };
    case 'failed':
      return {
        label: status.conflict ? 'Save conflict' : 'Save failed — retry',
        detail: status.message,
        tone: 'error',
        canRetry: !status.conflict,
      };
  }
}

export function DependencyInspector({
  id,
  open,
  controller,
  onClose,
  initialTab = 'relationships',
}: DependencyInspectorProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>(initialTab);
  const [dataSource, setDataSource] = useState('');
  const [dataTarget, setDataTarget] = useState('');
  const [refSource, setRefSource] = useState('');
  const [refTarget, setRefTarget] = useState('');
  const tabRefs = useRef<Partial<Record<InspectorTab, HTMLButtonElement | null>>>({});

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
  const {
    readModel,
    selectedCell,
    selectedExecutionOrder,
    notebookExecutionOrder,
    edgePersistence,
    feedback,
  } = snapshot;
  const persistenceMeta = persistenceStripMeta(edgePersistence);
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

  const diagnosticIssueCount =
    readModel.diagnostics.missingParents.length +
    (edgePersistence.kind === 'failed' ? 1 : 0) +
    (feedback?.kind === 'error' ? 1 : 0);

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

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % INSPECTOR_TABS.length;
    else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length;
    } else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = INSPECTOR_TABS.length - 1;

    if (nextIndex !== null) {
      event.preventDefault();
      const nextTab = INSPECTOR_TABS[nextIndex].id;
      setActiveTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    }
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
        <div
          className={`inspector-persistence is-${persistenceMeta.tone}`}
          data-testid="inspector-persistence-banner"
        >
          <div className="inspector-persistence-head">
            <span className="inspector-persistence-label-wrap">
              <span className="inspector-persistence-dot" aria-hidden="true" />
              <span
                className="inspector-persistence-label"
                data-testid="inspector-persistence-status"
              >
                {persistenceMeta.label}
              </span>
            </span>
            {persistenceMeta.canRetry ? (
              <button
                type="button"
                className="inspector-action-btn"
                onClick={controller.retrySaveEdges}
              >
                Retry save
              </button>
            ) : null}
          </div>
          {persistenceMeta.detail ? (
            <p className="inspector-persistence-detail" aria-live="polite">
              {persistenceMeta.detail}
            </p>
          ) : null}
        </div>

        {snapshot.notebookId === null ? (
          <p className="inspector-empty">
            Open or create a notebook to inspect cell relationships, readiness, and diagnostics.
          </p>
        ) : cells.length === 0 || !selectedCell ? (
          <p className="inspector-empty">
            This notebook has no cells yet. Add a Markdown cell to link relationships and inspect
            readiness.
          </p>
        ) : (
          <>
            <div className="inspector-cell-picker">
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

            {feedback ? (
              <div
                className={`inspector-feedback-row${feedback.kind === 'error' ? ' is-error' : ''}`}
              >
                {feedback.kind === 'error' ? (
                  <p className="inspector-feedback-text" role="alert" data-testid="inspector-error">
                    {feedback.message}
                  </p>
                ) : (
                  <p
                    className="inspector-feedback-text"
                    aria-live="polite"
                    data-testid="inspector-feedback"
                  >
                    {feedback.message}
                  </p>
                )}
                <button
                  type="button"
                  className="inspector-dismiss"
                  aria-label="Dismiss message"
                  onClick={controller.clearFeedback}
                >
                  Dismiss
                </button>
              </div>
            ) : null}

            <div className="inspector-tabs" role="tablist" aria-label="Inspector sections">
              {INSPECTOR_TABS.map((tab, index) => {
                const isSelected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[tab.id] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`inspector-tab-${tab.id}`}
                    className="inspector-tab"
                    aria-selected={isSelected}
                    aria-controls={`inspector-tabpanel-${tab.id}`}
                    tabIndex={isSelected ? 0 : -1}
                    onClick={() => setActiveTab(tab.id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                  >
                    <span>{tab.label}</span>
                    {tab.id === 'diagnostics' && diagnosticIssueCount > 0 ? (
                      <span
                        className="inspector-tab-count"
                        data-testid="diagnostics-issue-count"
                      >
                        {diagnosticIssueCount}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {activeTab === 'relationships' ? (
              <div
                role="tabpanel"
                id="inspector-tabpanel-relationships"
                aria-labelledby="inspector-tab-relationships"
                className="inspector-tabpanel"
              >
                {selectedCell.missingParents.length > 0 ? (
                  <div className="inspector-inline-alert">
                    <span>
                      {selectedCell.missingParents.length} missing{' '}
                      {selectedCell.missingParents.length === 1 ? 'prerequisite' : 'prerequisites'}{' '}
                      blocking this cell.
                    </span>
                    <button
                      type="button"
                      className="inspector-action-btn"
                      onClick={() => setActiveTab('diagnostics')}
                    >
                      View diagnostics
                    </button>
                  </div>
                ) : null}

                <div className="inspector-section" data-testid="inspector-data-section">
                  <div className="inspector-section-head">
                    <h3>Execution Dependencies</h3>
                    <span className="inspector-count">{readModel.dataEdges.length} total</span>
                  </div>
                  <p className="inspector-note">
                    Directed acyclic links. Editing an upstream cell marks downstream cells stale.
                  </p>

                  <div className="inspector-subgroup">
                    <h4>
                      <span>Depends on</span>
                      <span className="inspector-count">{incomingDataEdges.length}</span>
                    </h4>
                    {incomingDataEdges.length === 0 ? (
                      <p className="inspector-note">No direct prerequisites for this cell.</p>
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
                  </div>

                  <div className="inspector-subgroup">
                    <h4>
                      <span>Used by</span>
                      <span className="inspector-count">{outgoingDataEdges.length}</span>
                    </h4>
                    {outgoingDataEdges.length === 0 ? (
                      <p className="inspector-note">No downstream cells depend on this cell.</p>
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
                  </div>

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
                  <div className="inspector-section-head">
                    <h3>Research References</h3>
                    <span className="inspector-count">{selectedCell.referenceEdges.length}</span>
                  </div>
                  <p className="inspector-note">
                    Conceptual cross-references may be bidirectional or cyclic and do not affect
                    readiness or execution order.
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
              </div>
            ) : null}

            {activeTab === 'readiness' ? (
              <div
                role="tabpanel"
                id="inspector-tabpanel-readiness"
                aria-labelledby="inspector-tab-readiness"
                className="inspector-tabpanel"
              >
                <div className="inspector-section">
                  <h3>Execution Readiness</h3>

                  <div className="inspector-status-grid">
                    <div className="inspector-status-tile">
                      <span className="inspector-tile-label">Model status</span>
                      <span
                        className={statusBadgeClass(selectedCell.executionStatus)}
                        data-testid="inspector-execution-status"
                      >
                        {selectedCell.executionStatus}
                      </span>
                      <span className="inspector-tile-detail" data-testid="inspector-run-state">
                        {selectedCell.lastOutcome === null
                          ? 'Not run'
                          : `Last: ${selectedCell.lastOutcome.status}`}
                      </span>
                    </div>

                    <div className="inspector-status-tile">
                      <span className="inspector-tile-label">Output freshness</span>
                      <span
                        className={freshnessBadgeClass(selectedCell.freshness)}
                        data-testid="inspector-freshness"
                      >
                        {selectedCell.freshness}
                      </span>
                      <span
                        className="inspector-tile-detail"
                        data-testid="inspector-freshness-detail"
                      >
                        {describeFreshnessLabel(selectedCell.freshness, selectedCell.hasRunHistory)}
                      </span>
                    </div>
                  </div>

                  <dl className="inspector-meta">
                    <dt>Output state</dt>
                    <dd data-testid="inspector-result-current">
                      {describeOutputState(
                        selectedCell.isResultCurrent,
                        selectedCell.hasRunHistory,
                      )}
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

                  {selectedCell.missingParents.length > 0 ? (
                    <p className="inspector-note">
                      This cell is blocked by {selectedCell.missingParents.length} missing{' '}
                      {selectedCell.missingParents.length === 1 ? 'prerequisite' : 'prerequisites'}.
                      Open <strong>Diagnostics</strong> to remove broken links.
                    </p>
                  ) : null}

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
                      Local Python and Lean runtimes are not connected in this prototype. Cells are
                      never executed automatically.
                    </p>
                  </div>

                  <details className="inspector-details">
                    <summary>Technical details</summary>
                    <dl className="inspector-meta">
                      <dt>Source revision</dt>
                      <dd className="inspector-mono" data-testid="inspector-source-revision">
                        r{selectedCell.sourceRevision}
                      </dd>
                      <dt>Run history</dt>
                      <dd data-testid="inspector-run-history">
                        {selectedCell.lastOutcome
                          ? `${selectedCell.lastOutcome.status} (${selectedCell.lastOutcome.runId})`
                          : 'None recorded'}
                      </dd>
                      <dt>Cell ID</dt>
                      <dd className="inspector-mono">{selectedCell.id}</dd>
                    </dl>
                  </details>
                </div>

                <div className="inspector-section" data-testid="inspector-order-section">
                  <h3>Valid Dependency Order</h3>

                  <div className="inspector-subgroup">
                    <h4>Selected cell upstream order</h4>
                    {selectedExecutionOrder?.ok ? (
                      <ol className="inspector-order-list" data-testid="selected-execution-order">
                        {selectedExecutionOrder.value.orderedCellIds.map((cellId) => (
                          <li key={cellId}>{resolveCellLabel(cells, cellId)}</li>
                        ))}
                      </ol>
                    ) : (
                      <p className="inspector-note" data-testid="selected-execution-order-blocked">
                        {selectedExecutionOrder
                          ? selectedExecutionOrder.error.message
                          : 'Unavailable.'}
                      </p>
                    )}
                  </div>

                  <div className="inspector-subgroup">
                    <h4>Whole-notebook order</h4>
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
                </div>
              </div>
            ) : null}

            {activeTab === 'diagnostics' ? (
              <div
                role="tabpanel"
                id="inspector-tabpanel-diagnostics"
                aria-labelledby="inspector-tab-diagnostics"
                className="inspector-tabpanel"
              >
                {readModel.diagnostics.missingParents.length > 0 ? (
                  <div
                    className="inspector-section is-warning"
                    data-testid="inspector-missing-parents"
                  >
                    <div className="inspector-section-head">
                      <h3>Missing Required Parents</h3>
                      <span className="inspector-count">
                        {readModel.diagnostics.missingParents.length}
                      </span>
                    </div>
                    <p className="inspector-note">
                      Dependent cells are preserved when a parent is deleted and are never
                      reassigned automatically. Remove a broken link to unblock the cell.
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

                {edgePersistence.kind === 'failed' ? (
                  <div className="inspector-section is-warning">
                    <div className="inspector-section-head">
                      <h3>{edgePersistence.conflict ? 'Revision Conflict' : 'Storage Failure'}</h3>
                      {!edgePersistence.conflict ? (
                        <button
                          type="button"
                          className="inspector-action-btn"
                          onClick={controller.retrySaveEdges}
                        >
                          Retry save
                        </button>
                      ) : null}
                    </div>
                    <p className="inspector-note">{edgePersistence.message}</p>
                  </div>
                ) : null}

                {feedback?.kind === 'error' ? (
                  <div className="inspector-section is-warning">
                    <div className="inspector-section-head">
                      <h3>Invalid Relationship</h3>
                      <button
                        type="button"
                        className="inspector-action-btn"
                        onClick={controller.clearFeedback}
                      >
                        Dismiss
                      </button>
                    </div>
                    <p className="inspector-note">{feedback.message}</p>
                  </div>
                ) : null}

                {diagnosticIssueCount === 0 ? (
                  <div className="inspector-section" data-testid="inspector-diagnostics-clean">
                    <h3>No Issues Detected</h3>
                    <p className="inspector-note">
                      All data dependencies in this notebook are acyclic, have live prerequisites,
                      and match local storage.
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
