import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Play,
  Square,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import {
  formatConciseRuntimeIdentity,
  formatRuntimeIdentity,
  type ExecutionOutputStream,
} from './pythonExecutionClient';
import type {
  CellExecutionLifecycle,
  HostCapabilityStatus,
  PythonCellExecutionView,
} from './usePythonExecution';
import './pythonExecution.css';

function hostBadgeMeta(status: HostCapabilityStatus): {
  readonly label: string;
  readonly tone: 'neutral' | 'success' | 'warning' | 'danger';
} {
  switch (status.kind) {
    case 'ready':
      return { label: 'Local host ready', tone: 'success' };
    case 'checking':
      return { label: 'Checking host…', tone: 'warning' };
    case 'diagnostic_only':
      return { label: 'Diagnostic-only host', tone: 'neutral' };
    case 'runtime_unavailable':
      return { label: 'Runtime unavailable', tone: 'warning' };
    case 'incompatible':
      return { label: 'Host incompatible', tone: 'danger' };
    case 'not_connected':
      return { label: 'Host not connected', tone: 'neutral' };
  }
}

function lifecycleMeta(lifecycle: CellExecutionLifecycle): {
  readonly label: string;
  readonly tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
} {
  switch (lifecycle) {
    case 'ready':
      return { label: 'Ready', tone: 'neutral' };
    case 'awaiting_review':
      return { label: 'Awaiting native approval', tone: 'warning' };
    case 'running':
      return { label: 'Running', tone: 'accent' };
    case 'cancel_requested':
      return { label: 'Cancellation requested', tone: 'warning' };
    case 'completed':
      return { label: 'Completed', tone: 'success' };
    case 'python_error':
      return { label: 'Python error', tone: 'danger' };
    case 'denied':
      return { label: 'Denied', tone: 'neutral' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'warning' };
    case 'timed_out':
      return { label: 'Timed out', tone: 'danger' };
    case 'output_limit':
      return { label: 'Output limit', tone: 'warning' };
    case 'resource_limit':
      return { label: 'Resource limit', tone: 'danger' };
    case 'host_disconnected':
      return { label: 'Host disconnected', tone: 'danger' };
    case 'failed':
      return { label: 'Failed', tone: 'danger' };
  }
}

function formatDuration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatHexPreview(hex: string): string {
  if (hex.length === 0) return '';
  const pairs: string[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    pairs.push(hex.slice(i, i + 2));
  }
  return pairs.join(' ');
}

function formatStreamForCopy(label: string, stream: ExecutionOutputStream | null): string {
  if (!stream || stream.data.length === 0) return '';
  if (stream.encoding === 'hex') {
    return `[${label} (hex, ${stream.data.length / 2} bytes)]\n${formatHexPreview(stream.data)}`;
  }
  return stream.data;
}

export interface PythonCellToolbarProps {
  readonly index: number;
  readonly view: PythonCellExecutionView;
  readonly busy: boolean;
  readonly onRun: () => void;
  readonly onCancel: () => void;
}

export function PythonCellToolbar({
  index,
  view,
  busy,
  onRun,
  onCancel,
}: PythonCellToolbarProps) {
  const n = index + 1;
  const hostMeta = hostBadgeMeta(view.hostStatus);
  const lifeMeta = lifecycleMeta(view.lifecycle);
  const runDisabled = busy || !view.canRun;
  const runTitle = view.eligibility.eligible
    ? 'Submit immutable Python source snapshot for manual native review'
    : view.eligibility.reason;

  return (
    <div className="py-exec-toolbar-group" data-testid={`python-toolbar-${view.cellId}`}>
      <button
        type="button"
        className={`py-exec-run-btn ${runDisabled ? '' : 'is-ready'}`}
        aria-label={`Run Python cell ${n}`}
        data-testid="python-run-btn"
        title={runTitle}
        disabled={runDisabled}
        onClick={onRun}
      >
        <Play size={11} aria-hidden="true" />
        <span>Run</span>
      </button>

      {view.canCancel && (
        <button
          type="button"
          className="py-exec-cancel-btn"
          aria-label={`Cancel Python cell ${n}`}
          data-testid="python-cancel-btn"
          disabled={view.cancelPending}
          onClick={onCancel}
        >
          <Square size={10} aria-hidden="true" />
          <span>{view.cancelPending ? 'Cancelling…' : 'Cancel'}</span>
        </button>
      )}

      <span
        className={`py-exec-pill is-${hostMeta.tone}`}
        data-testid="python-host-status"
      >
        <span className={`py-exec-dot is-${hostMeta.tone}`} aria-hidden="true" />
        <span>{hostMeta.label}</span>
      </span>

      {(view.record !== null || view.hostStatus.kind === 'ready') && (
        <span
          className={`py-exec-pill is-${lifeMeta.tone}`}
          data-testid="python-lifecycle-badge"
        >
          {lifeMeta.label}
        </span>
      )}

      {view.isStale && view.record !== null && (
        <span
          className="py-exec-pill is-warning"
          data-testid="python-stale-badge"
        >
          <AlertTriangle size={11} aria-hidden="true" />
          <span>Stale result</span>
        </span>
      )}
    </div>
  );
}

export interface PythonCellOutputProps {
  readonly index: number;
  readonly view: PythonCellExecutionView;
  readonly onClearOutput: () => void;
}

export function PythonCellOutput({
  index,
  view,
  onClearOutput,
}: PythonCellOutputProps) {
  const n = index + 1;
  const [collapsed, setCollapsed] = useState(false);
  const [copied, setCopied] = useState(false);

  const { record, eligibility, hostStatus, isStale, staleReasons } = view;
  const response = record?.response ?? null;
  const lifeMeta = lifecycleMeta(view.lifecycle);
  const durationLabel = formatDuration(response?.duration_ms);
  const conciseRuntime = formatConciseRuntimeIdentity(response?.runtime ?? null);
  const formattedRuntime = formatRuntimeIdentity(response?.runtime ?? null);
  const hasStdout = Boolean(response?.stdout && response.stdout.data.length > 0);
  const hasStderr = Boolean(response?.stderr && response.stderr.data.length > 0);
  const hasStreams = response?.stdout !== null || response?.stderr !== null;
  const showCleanupMeta =
    response !== null && (response.cleanup_confirmed !== null || response.pipes_closed !== null);
  const hasCleanupWarning =
    response !== null && (response.cleanup_confirmed === false || response.pipes_closed === false);
  const autoOpenDetails =
    hasCleanupWarning ||
    record?.lifecycle === 'failed' ||
    record?.lifecycle === 'host_disconnected' ||
    record?.lifecycle === 'resource_limit' ||
    record?.lifecycle === 'output_limit';
  const showTerminalNotice =
    Boolean(record?.notice) &&
    !view.isActive &&
    record?.lifecycle !== 'host_disconnected' &&
    record?.lifecycle !== 'failed';

  async function handleCopy() {
    const parts: string[] = [];
    if (response?.stdout && response.stdout.data.length > 0) {
      parts.push(formatStreamForCopy('stdout', response.stdout));
    }
    if (response?.stderr && response.stderr.data.length > 0) {
      parts.push(formatStreamForCopy('stderr', response.stderr));
    }
    const text = parts.join('\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard permission unavailable */
    }
  }

  return (
    <div className="py-exec-panel" data-testid={`python-exec-panel-${view.cellId}`}>
      {/* Truthful status / eligibility / native approval notice */}
      <div
        className="cell-runtime-notice py-exec-status-line"
        role="status"
        data-testid="cell-runtime-status"
      >
        {hostStatus.kind === 'ready' && eligibility.eligible ? (
          <>
            <strong>Local Python ready</strong>
            <span>
              {conciseRuntime ? ` (${conciseRuntime})` : ''} — Manual Run submits this exact saved
              snapshot for native Windows review. Reviewed code executes with your local Windows
              user permissions (not a hostile-code sandbox).
            </span>
          </>
        ) : !eligibility.eligible ? (
          <>
            <strong>
              {eligibility.code === 'host_not_connected'
                ? 'Python runtime not connected'
                : eligibility.code === 'host_diagnostic_only'
                  ? 'Diagnostic-only local host'
                  : eligibility.code === 'host_runtime_unavailable'
                    ? 'Python runtime unavailable'
                    : eligibility.code === 'host_incompatible'
                      ? 'Incompatible execution host'
                      : eligibility.code === 'host_checking'
                        ? 'Checking local execution host'
                        : eligibility.code === 'run_already_active'
                          ? 'Execution in progress'
                          : eligibility.code === 'notebook_unsaved'
                            ? 'Save notebook to run'
                            : eligibility.code === 'notebook_cloud_linked'
                              ? 'Local unlinked notebooks only'
                              : eligibility.code === 'has_incoming_data_dependencies'
                                ? 'Standalone Python cells only'
                                : 'Source ineligible for run'}
            </strong>
            <span> — {eligibility.reason}</span>
          </>
        ) : null}
      </div>

      {/* Stale-result warning banner (never present mismatched output as current) */}
      {record && isStale && (
        <div
          className="py-exec-banner is-warning"
          role="alert"
          data-testid="python-stale-banner"
        >
          <AlertTriangle size={14} aria-hidden="true" className="py-exec-banner-icon" />
          <div>
            <strong>Stale result:</strong> Output below belongs to an earlier submitted snapshot (
            <code>{record.submitted.sourceSha256.slice(0, 12)}</code>), not the current cell state.{' '}
            {staleReasons.join(' ')}
          </div>
        </div>
      )}

      {/* Active / Disconnect / Failure lifecycle notice */}
      {record && (view.isActive || record.lifecycle === 'host_disconnected' || record.lifecycle === 'failed') && (
        <div
          className={`py-exec-banner ${
            record.lifecycle === 'host_disconnected' || record.lifecycle === 'failed'
              ? 'is-danger'
              : 'is-info'
          }`}
          role={
            record.lifecycle === 'host_disconnected' || record.lifecycle === 'failed'
              ? 'alert'
              : 'status'
          }
          data-testid="python-lifecycle-banner"
        >
          <div>
            <strong>{lifeMeta.label}</strong>
            <span>
              {' '}
              —{' '}
              {record.notice ??
                (record.lifecycle === 'awaiting_review'
                  ? 'Approve or decline this snapshot in the native Windows host window.'
                  : record.lifecycle === 'running'
                    ? 'Executing reviewed Python snapshot locally.'
                    : record.lifecycle === 'cancel_requested'
                      ? 'Cancellation requested — awaiting native host confirmation.'
                      : 'Execution did not complete.')}
            </span>
            <div className="py-exec-correlation-meta">
              Request <code>{record.submitted.requestId.slice(0, 12)}</code> · Digest{' '}
              <code>{record.submitted.sourceSha256.slice(0, 12)}</code> · Saved rev v
              {record.submitted.notebookRevision}
            </div>
          </div>
        </div>
      )}

      {/* Terminal Output Panel */}
      {record && (response !== null || (!view.isActive && record.notice)) && (
        <div
          className={`py-exec-output-card ${isStale ? 'is-stale' : ''}`}
          data-testid="python-output-panel"
        >
          <div className="py-exec-output-header">
            <div className="py-exec-output-meta">
              <span className={`py-exec-pill is-${lifeMeta.tone}`} data-testid="python-output-state">
                {lifeMeta.label}
              </span>
              {response && response.exit_code !== null && (
                <span className="py-exec-meta-item" data-testid="python-exit-code">
                  Exit {response.exit_code}
                </span>
              )}
              {conciseRuntime && (
                <span className="py-exec-meta-item is-runtime" data-testid="python-runtime-summary">
                  {conciseRuntime}
                </span>
              )}
              {durationLabel && (
                <span
                  className="py-exec-meta-item"
                  title="Total elapsed time including staging, native review, and settlement"
                >
                  {durationLabel}
                </span>
              )}
              {hasCleanupWarning && (
                <span className="py-exec-pill is-danger" data-testid="python-cleanup-warning">
                  Cleanup attention required
                </span>
              )}
            </div>

            <div className="py-exec-output-actions">
              {(hasStdout || hasStderr) && (
                <button
                  type="button"
                  className="py-exec-icon-btn"
                  aria-label={`Copy Python output ${n}`}
                  data-testid="python-copy-output-btn"
                  onClick={() => void handleCopy()}
                >
                  {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              )}
              <button
                type="button"
                className="py-exec-icon-btn"
                aria-expanded={!collapsed}
                aria-label={collapsed ? `Expand Python output ${n}` : `Collapse Python output ${n}`}
                data-testid="python-toggle-output-btn"
                onClick={() => setCollapsed((c) => !c)}
              >
                {collapsed ? (
                  <ChevronRight size={12} aria-hidden="true" />
                ) : (
                  <ChevronDown size={12} aria-hidden="true" />
                )}
                <span>{collapsed ? 'Expand' : 'Collapse'}</span>
              </button>
              <button
                type="button"
                className="py-exec-icon-btn"
                aria-label={`Clear Python output ${n}`}
                data-testid="python-clear-output-btn"
                disabled={view.isActive}
                onClick={onClearOutput}
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>Clear</span>
              </button>
            </div>
          </div>

          {!collapsed && (
            <div className="py-exec-output-body">
              {showTerminalNotice && record?.notice && (
                <p className="py-exec-termination-detail" data-testid="python-termination-detail">
                  {record.notice}
                </p>
              )}

              {hasStdout && response?.stdout && (
                <div
                  className="py-exec-stream is-stdout"
                  role="region"
                  aria-label={`Python stdout ${n}`}
                  data-testid="python-stdout"
                >
                  <div className="py-exec-stream-head">
                    <span>stdout</span>
                    <span className="py-exec-encoding-tag" data-testid="python-stdout-encoding">
                      {response.stdout.encoding === 'hex'
                        ? `Binary (hex · ${response.stdout.data.length / 2} B)`
                        : 'UTF-8 plain text'}
                    </span>
                  </div>
                  <pre className="py-exec-stream-pre">
                    {response.stdout.encoding === 'hex'
                      ? formatHexPreview(response.stdout.data)
                      : response.stdout.data}
                  </pre>
                </div>
              )}

              {hasStderr && response?.stderr && (
                <div
                  className="py-exec-stream is-stderr"
                  role="region"
                  aria-label={`Python stderr ${n}`}
                  data-testid="python-stderr"
                >
                  <div className="py-exec-stream-head">
                    <span>stderr</span>
                    <span className="py-exec-encoding-tag" data-testid="python-stderr-encoding">
                      {response.stderr.encoding === 'hex'
                        ? `Binary (hex · ${response.stderr.data.length / 2} B)`
                        : 'UTF-8 plain text'}
                    </span>
                  </div>
                  <pre className="py-exec-stream-pre">
                    {response.stderr.encoding === 'hex'
                      ? formatHexPreview(response.stderr.data)
                      : response.stderr.data}
                  </pre>
                </div>
              )}

              {hasStreams && !hasStdout && !hasStderr && (
                <p className="py-exec-empty-stream" data-testid="python-empty-output">
                  No stdout or stderr output produced.
                </p>
              )}

              {(formattedRuntime || durationLabel || showCleanupMeta) && (
                <details
                  className={`py-exec-details ${hasCleanupWarning ? 'is-danger' : ''}`}
                  open={autoOpenDetails || undefined}
                  data-testid="python-runtime-details"
                >
                  <summary className="py-exec-details-summary">
                    <span>Execution &amp; runtime details</span>
                    {showCleanupMeta && response && (
                      <span className="py-exec-details-hint">
                        {response.cleanup_confirmed === true && response.pipes_closed === true
                          ? 'Cleanup & pipes verified'
                          : 'Inspect cleanup status'}
                      </span>
                    )}
                  </summary>
                  <dl className="py-exec-details-grid">
                    {formattedRuntime && (
                      <>
                        <dt>Runtime</dt>
                        <dd data-testid="python-runtime-identity">{formattedRuntime}</dd>
                      </>
                    )}
                    {durationLabel && (
                      <>
                        <dt>Timing</dt>
                        <dd data-testid="python-duration">
                          {durationLabel} total (incl. review)
                        </dd>
                      </>
                    )}
                    {showCleanupMeta && response && (
                      <>
                        <dt>Process &amp; pipes</dt>
                        <dd data-testid="python-cleanup-state">
                          {response.cleanup_confirmed === true
                            ? 'Cleanup confirmed'
                            : response.cleanup_confirmed === false
                              ? 'Cleanup unconfirmed'
                              : 'Cleanup unavailable'}
                          {response.pipes_closed === true
                            ? ' · Pipes closed'
                            : response.pipes_closed === false
                              ? ' · Pipes open'
                              : ''}
                        </dd>
                      </>
                    )}
                    <dt>Snapshot</dt>
                    <dd>
                      Request <code>{record.submitted.requestId.slice(0, 12)}</code> · Digest{' '}
                      <code>{record.submitted.sourceSha256.slice(0, 12)}</code> · Rev v
                      {record.submitted.notebookRevision}
                    </dd>
                  </dl>
                </details>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
