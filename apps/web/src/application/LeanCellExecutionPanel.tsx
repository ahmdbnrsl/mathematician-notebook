import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Info,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import {
  formatConciseRuntimeIdentity,
  formatRuntimeIdentity,
} from './leanExecutionClient';
import type {
  LeanCellExecutionView,
  LeanCellLifecycle,
  LeanHostCapabilityStatus,
} from './useLeanExecution';
import type { ExecutionOutputStream } from './pythonExecutionClient';
import './pythonExecution.css';
import './leanExecution.css';

function leanHostBadgeMeta(status: LeanHostCapabilityStatus): {
  readonly label: string;
  readonly tone: 'neutral' | 'success' | 'warning' | 'danger';
} {
  switch (status.kind) {
    case 'ready':
      return { label: 'Local Lean host ready', tone: 'success' };
    case 'checking':
      return { label: 'Checking host…', tone: 'warning' };
    case 'diagnostic_only':
      return { label: 'Diagnostic-only host', tone: 'neutral' };
    case 'runtime_unavailable':
      return { label: 'Lean unavailable', tone: 'warning' };
    case 'incompatible':
      return { label: 'Host incompatible', tone: 'danger' };
    case 'not_connected':
      return { label: 'Host not connected', tone: 'neutral' };
  }
}

function leanStatusMeta(
  lifecycle: LeanCellLifecycle,
  outcome: LeanCellExecutionView['mathematicalOutcome'],
): {
  readonly label: string;
  readonly tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
} {
  if (lifecycle === 'completed') {
    if (outcome === 'accepted_with_warnings') {
      return { label: 'Accepted with warnings', tone: 'warning' };
    }
    return { label: 'Accepted by Lean', tone: 'success' };
  }
  switch (lifecycle) {
    case 'ready':
      return { label: 'Ready', tone: 'neutral' };
    case 'awaiting_review':
      return { label: 'Awaiting native approval', tone: 'warning' };
    case 'running':
      return { label: 'Checking', tone: 'accent' };
    case 'cancel_requested':
      return { label: 'Cancellation requested', tone: 'warning' };
    case 'lean_error':
      return { label: 'Lean error', tone: 'danger' };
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

export interface LeanCellToolbarProps {
  readonly index: number;
  readonly view: LeanCellExecutionView;
  readonly busy: boolean;
  readonly onCheck: () => void;
  readonly onCancel: () => void;
}

export function LeanCellToolbar({
  index,
  view,
  busy,
  onCheck,
  onCancel,
}: LeanCellToolbarProps) {
  const n = index + 1;
  const hostMeta = leanHostBadgeMeta(view.hostStatus);
  const statusMeta = leanStatusMeta(view.lifecycle, view.mathematicalOutcome);
  const checkDisabled = busy || !view.canCheck;
  const checkTitle = view.eligibility.eligible
    ? 'Submit immutable Lean 4 source snapshot for manual native review'
    : view.eligibility.reason;

  return (
    <div className="py-exec-toolbar-group" data-testid={`lean-toolbar-${view.cellId}`}>
      <button
        type="button"
        className={`py-exec-run-btn lean-check-btn ${checkDisabled ? '' : 'is-ready'}`}
        aria-label={`Check Proof in Lean cell ${n}`}
        data-testid="lean-check-btn"
        title={checkTitle}
        disabled={checkDisabled}
        onClick={onCheck}
      >
        <CheckCircle2 size={12} aria-hidden="true" />
        <span>Check Proof</span>
      </button>

      {view.canCancel && (
        <button
          type="button"
          className="py-exec-cancel-btn"
          aria-label={`Cancel Lean check ${n}`}
          data-testid="lean-cancel-btn"
          disabled={view.cancelPending}
          onClick={onCancel}
        >
          <Square size={10} aria-hidden="true" />
          <span>{view.cancelPending ? 'Cancelling…' : 'Cancel'}</span>
        </button>
      )}

      <span className={`py-exec-pill is-${hostMeta.tone}`} data-testid="lean-host-status">
        <span className={`py-exec-dot is-${hostMeta.tone}`} aria-hidden="true" />
        <span>{hostMeta.label}</span>
      </span>

      {(view.record !== null || view.hostStatus.kind === 'ready') && (
        <span
          className={`py-exec-pill is-${statusMeta.tone}`}
          data-testid="lean-lifecycle-badge"
        >
          {statusMeta.label}
        </span>
      )}

      {view.isStale && view.record !== null && (
        <span className="py-exec-pill is-warning" data-testid="lean-stale-badge">
          <AlertTriangle size={11} aria-hidden="true" />
          <span>Stale result</span>
        </span>
      )}
    </div>
  );
}

export interface LeanCellOutputProps {
  readonly index: number;
  readonly view: LeanCellExecutionView;
  readonly onClearOutput: () => void;
}

export function LeanCellOutput({ index, view, onClearOutput }: LeanCellOutputProps) {
  const n = index + 1;
  const [collapsed, setCollapsed] = useState(false);
  const [showRawStreams, setShowRawStreams] = useState(false);
  const [copied, setCopied] = useState(false);

  const { record, eligibility, hostStatus, isStale, staleReasons } = view;
  const response = record?.response ?? null;
  const diagnostics = record?.diagnostics ?? null;
  const statusMeta = leanStatusMeta(view.lifecycle, view.mathematicalOutcome);
  const durationLabel = formatDuration(response?.duration_ms);
  const conciseRuntime = formatConciseRuntimeIdentity(response?.runtime ?? null);
  const formattedRuntime = formatRuntimeIdentity(response?.runtime ?? null);

  const hasParsedDiagnostics = Boolean(diagnostics && diagnostics.items.length > 0);
  const hasStdout = Boolean(response?.stdout && response.stdout.data.length > 0);
  const hasStderr = Boolean(response?.stderr && response.stderr.data.length > 0);
  const hasStreams = response?.stdout !== null || response?.stderr !== null;
  const hasCopyableContent = hasParsedDiagnostics || hasStdout || hasStderr;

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
  const showNonCertificationNotice =
    record !== null &&
    (record.lifecycle === 'completed' || record.lifecycle === 'lean_error');

  // Always show raw streams if there are unparsed stdout lines, stderr text, hex output,
  // no structured diagnostics, or the user explicitly toggles Raw output.
  const shouldRenderRawSection =
    showRawStreams || Boolean(diagnostics?.hasRawFallback) || (!hasParsedDiagnostics && (hasStdout || hasStderr));

  async function handleCopy() {
    const parts: string[] = [];
    if (diagnostics && diagnostics.items.length > 0) {
      for (const item of diagnostics.items) {
        const loc = item.location
          ? `line ${item.location.line}, col ${item.location.column}`
          : item.locationOutOfBounds
            ? 'location unverified'
            : 'no location';
        parts.push(`[${item.severity} · ${loc}] ${item.message}`);
      }
    }
    if (response?.stdout && response.stdout.data.length > 0 && (!hasParsedDiagnostics || showRawStreams)) {
      parts.push(formatStreamForCopy('stdout', response.stdout));
    }
    if (response?.stderr && response.stderr.data.length > 0) {
      parts.push(formatStreamForCopy('stderr', response.stderr));
    }
    const text = parts.join('\n\n');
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
    <div className="py-exec-panel lean-exec-panel" data-testid={`lean-exec-panel-${view.cellId}`}>
      {/* Truthful status / eligibility / native approval notice */}
      <div
        className="cell-runtime-notice py-exec-status-line"
        role="status"
        data-testid="cell-runtime-status"
      >
        {hostStatus.kind === 'ready' && eligibility.eligible ? (
          <>
            <strong>Local Lean 4 ready</strong>
            <span>
              {conciseRuntime ? ` (${conciseRuntime})` : ''} — Manual Check Proof submits this
              exact saved standalone core Lean snapshot for native Windows review. Lean
              metaprogramming can run with your local Windows user permissions (not a hostile-code
              sandbox), and checking is not theorem-level proof certification.
            </span>
          </>
        ) : !eligibility.eligible ? (
          <>
            <strong>
              {eligibility.code === 'host_not_connected'
                ? 'Lean proof checker not connected'
                : eligibility.code === 'host_diagnostic_only'
                  ? 'Diagnostic-only local host'
                  : eligibility.code === 'host_runtime_unavailable'
                    ? 'Lean runtime unavailable'
                    : eligibility.code === 'host_incompatible'
                      ? 'Incompatible execution host'
                      : eligibility.code === 'host_checking'
                        ? 'Checking local execution host'
                        : eligibility.code === 'run_already_active'
                          ? 'Execution in progress'
                          : eligibility.code === 'notebook_unsaved'
                            ? 'Save notebook to check'
                            : eligibility.code === 'notebook_cloud_linked'
                              ? 'Local unlinked notebooks only'
                              : eligibility.code === 'has_incoming_data_dependencies'
                                ? 'Standalone Lean cells only'
                                : 'Source ineligible for check'}
            </strong>
            <span> — {eligibility.reason}</span>
          </>
        ) : null}
      </div>

      {/* Stale-result warning banner */}
      {record && isStale && (
        <div className="py-exec-banner is-warning" role="alert" data-testid="lean-stale-banner">
          <AlertTriangle size={14} aria-hidden="true" className="py-exec-banner-icon" />
          <div>
            <strong>Stale result:</strong> Diagnostics below belong to an earlier submitted
            snapshot (<code>{record.submitted.sourceSha256.slice(0, 12)}</code>), not the current
            cell state. {staleReasons.join(' ')}
          </div>
        </div>
      )}

      {/* Active / Disconnect / Failure lifecycle banner */}
      {record &&
        (view.isActive ||
          record.lifecycle === 'host_disconnected' ||
          record.lifecycle === 'failed') && (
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
            data-testid="lean-lifecycle-banner"
          >
            <div>
              <strong>{statusMeta.label}</strong>
              <span>
                {' '}
                —{' '}
                {record.notice ??
                  (record.lifecycle === 'awaiting_review'
                    ? 'Approve or decline this Lean snapshot in the native Windows host window.'
                    : record.lifecycle === 'running'
                      ? 'Checking reviewed Lean 4 source snapshot locally.'
                      : record.lifecycle === 'cancel_requested'
                        ? 'Cancellation requested — awaiting native host confirmation.'
                        : 'Lean check did not complete.')}
              </span>
              <div className="py-exec-correlation-meta">
                Request <code>{record.submitted.requestId.slice(0, 12)}</code> · Digest{' '}
                <code>{record.submitted.sourceSha256.slice(0, 12)}</code> · Saved rev v
                {record.submitted.notebookRevision}
              </div>
            </div>
          </div>
        )}

      {/* Terminal Diagnostics & Output Panel */}
      {record && (response !== null || (!view.isActive && record.notice)) && (
        <div
          className={`py-exec-output-card ${isStale ? 'is-stale' : ''}`}
          data-testid="lean-output-panel"
        >
          <div className="py-exec-output-header">
            <div className="py-exec-output-meta">
              <span className={`py-exec-pill is-${statusMeta.tone}`} data-testid="lean-output-state">
                {statusMeta.label}
              </span>
              {diagnostics && hasParsedDiagnostics && (
                <span className="py-exec-meta-item" data-testid="lean-diagnostic-counts">
                  {diagnostics.errorCount > 0 ? `${diagnostics.errorCount} err` : null}
                  {diagnostics.errorCount > 0 && diagnostics.warningCount > 0 ? ' · ' : null}
                  {diagnostics.warningCount > 0 ? `${diagnostics.warningCount} warn` : null}
                  {(diagnostics.errorCount > 0 || diagnostics.warningCount > 0) &&
                  diagnostics.infoCount > 0
                    ? ' · '
                    : null}
                  {diagnostics.infoCount > 0 ? `${diagnostics.infoCount} info` : null}
                </span>
              )}
              {response && response.exit_code !== null && (
                <span className="py-exec-meta-item" data-testid="lean-exit-code">
                  Exit {response.exit_code}
                </span>
              )}
              {conciseRuntime && (
                <span className="py-exec-meta-item is-runtime" data-testid="lean-runtime-summary">
                  {conciseRuntime}
                </span>
              )}
              {durationLabel && (
                <span
                  className="py-exec-meta-item"
                  title="Total elapsed time including staging, native review, Lean checking, and settlement"
                >
                  {durationLabel}
                </span>
              )}
              {hasCleanupWarning && (
                <span className="py-exec-pill is-danger" data-testid="lean-cleanup-warning">
                  Cleanup attention required
                </span>
              )}
            </div>

            <div className="py-exec-output-actions">
              {hasParsedDiagnostics && (hasStdout || hasStderr) && (
                <button
                  type="button"
                  className="py-exec-icon-btn"
                  aria-pressed={showRawStreams}
                  aria-label={`Toggle raw Lean streams ${n}`}
                  data-testid="lean-toggle-raw-btn"
                  onClick={() => setShowRawStreams((v) => !v)}
                >
                  <Terminal size={12} aria-hidden="true" />
                  <span>{showRawStreams ? 'Hide raw' : 'Raw'}</span>
                </button>
              )}
              {hasCopyableContent && (
                <button
                  type="button"
                  className="py-exec-icon-btn"
                  aria-label={`Copy Lean diagnostics ${n}`}
                  data-testid="lean-copy-output-btn"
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
                aria-label={collapsed ? `Expand Lean diagnostics ${n}` : `Collapse Lean diagnostics ${n}`}
                data-testid="lean-toggle-output-btn"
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
                aria-label={`Clear Lean output ${n}`}
                data-testid="lean-clear-output-btn"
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
              {showNonCertificationNotice && (
                <p className="lean-cert-disclaimer" data-testid="lean-certification-disclaimer">
                  Process checking reports Lean 4 compiler diagnostics only. Acceptance does not
                  establish theorem-level proof certification or audit <code>sorry</code>,{' '}
                  <code>admit</code>, custom axioms, or metaprogramming.
                </p>
              )}

              {showTerminalNotice && record?.notice && (
                <p className="py-exec-termination-detail" data-testid="lean-termination-detail">
                  {record.notice}
                </p>
              )}

              {/* Structured Lean Diagnostics List */}
              {diagnostics && hasParsedDiagnostics && (
                <ul
                  className="lean-diag-list"
                  aria-label={`Lean diagnostics ${n}`}
                  data-testid="lean-diagnostics-list"
                >
                  {diagnostics.items.map((item, idx) => (
                    <li
                      key={idx}
                      className={`lean-diag-item is-${item.severity}`}
                      data-testid={`lean-diagnostic-${item.severity}`}
                    >
                      <div className="lean-diag-head">
                        <span className={`lean-diag-severity is-${item.severity}`}>
                          {item.severity === 'error' ? (
                            <AlertCircle size={12} aria-hidden="true" />
                          ) : item.severity === 'warning' ? (
                            <AlertTriangle size={12} aria-hidden="true" />
                          ) : (
                            <Info size={12} aria-hidden="true" />
                          )}
                          <span>
                            {item.severity === 'error'
                              ? 'Error'
                              : item.severity === 'warning'
                                ? 'Warning'
                                : 'Info'}
                          </span>
                        </span>
                        {item.location ? (
                          <span className="lean-diag-loc" data-testid="lean-diagnostic-location">
                            Line {item.location.line}, Col {item.location.column}
                            {item.location.endLine !== null && item.location.endColumn !== null
                              ? `–${item.location.endLine}:${item.location.endColumn}`
                              : ''}
                          </span>
                        ) : item.locationOutOfBounds ? (
                          <span
                            className="lean-diag-loc is-unverified"
                            data-testid="lean-diagnostic-location-unverified"
                          >
                            Location outside source bounds
                          </span>
                        ) : null}
                        {item.caption && <span className="lean-diag-caption">{item.caption}</span>}
                      </div>
                      <pre className="lean-diag-message">{item.message}</pre>
                    </li>
                  ))}
                </ul>
              )}

              {diagnostics && diagnostics.truncatedCount > 0 && (
                <p className="py-exec-termination-detail">
                  {diagnostics.truncatedCount} additional diagnostic line(s) omitted due to the
                  bounded display ceiling.
                </p>
              )}

              {/* Raw stdout/stderr fallback (always plain text or hex) */}
              {shouldRenderRawSection && hasStdout && response?.stdout && (
                <div
                  className="py-exec-stream is-stdout"
                  role="region"
                  aria-label={`Lean stdout ${n}`}
                  data-testid="lean-stdout"
                >
                  <div className="py-exec-stream-head">
                    <span>
                      {diagnostics &&
                      diagnostics.unparsedStdoutLines.length > 0 &&
                      !showRawStreams &&
                      hasParsedDiagnostics
                        ? 'stdout (unparsed fallback)'
                        : 'stdout'}
                    </span>
                    <span className="py-exec-encoding-tag" data-testid="lean-stdout-encoding">
                      {response.stdout.encoding === 'hex'
                        ? `Binary (hex · ${response.stdout.data.length / 2} B)`
                        : 'UTF-8 plain text'}
                    </span>
                  </div>
                  <pre className="py-exec-stream-pre">
                    {response.stdout.encoding === 'hex'
                      ? formatHexPreview(response.stdout.data)
                      : !showRawStreams &&
                          hasParsedDiagnostics &&
                          diagnostics &&
                          diagnostics.unparsedStdoutLines.length > 0
                        ? diagnostics.unparsedStdoutLines.join('\n')
                        : response.stdout.data}
                  </pre>
                </div>
              )}

              {shouldRenderRawSection && hasStderr && response?.stderr && (
                <div
                  className="py-exec-stream is-stderr"
                  role="region"
                  aria-label={`Lean stderr ${n}`}
                  data-testid="lean-stderr"
                >
                  <div className="py-exec-stream-head">
                    <span>stderr</span>
                    <span className="py-exec-encoding-tag" data-testid="lean-stderr-encoding">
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

              {hasStreams && !hasParsedDiagnostics && !hasStdout && !hasStderr && (
                <p className="py-exec-empty-stream" data-testid="lean-empty-output">
                  No diagnostics or output emitted by Lean.
                </p>
              )}

              {(formattedRuntime || durationLabel || showCleanupMeta) && (
                <details
                  className={`py-exec-details ${hasCleanupWarning ? 'is-danger' : ''}`}
                  open={autoOpenDetails || undefined}
                  data-testid="lean-runtime-details"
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
                        <dd data-testid="lean-runtime-identity">{formattedRuntime}</dd>
                      </>
                    )}
                    {durationLabel && (
                      <>
                        <dt>Timing</dt>
                        <dd data-testid="lean-duration">
                          {durationLabel} total (incl. review)
                        </dd>
                      </>
                    )}
                    {showCleanupMeta && response && (
                      <>
                        <dt>Process &amp; pipes</dt>
                        <dd data-testid="lean-cleanup-state">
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
