import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  GitBranch,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { AlertBanner, Badge, Button, type BadgeTone } from '../components/ui';
import type { CloudNotebookLink, EditableNotebook } from '../storage';
import type { CloudAccountState } from './cloudAccountClient';
import {
  formatConflictCategoryLabel,
  formatProposedDocumentSummary,
  type ConflictCategory,
  type ConflictResolutionPlan,
} from './conflictResolutionEngine';
import type { CloudDocumentSyncController } from './useCloudDocumentSync';

export interface ConflictReviewPanelProps {
  readonly notebook: EditableNotebook;
  readonly link: CloudNotebookLink;
  readonly hasUnsavedWork: boolean;
  readonly busy: boolean;
  readonly cloudState: CloudAccountState;
  readonly cloudSync: CloudDocumentSyncController;
  readonly onOpenCloudAccount: () => void;
}

function categoryBadgeTone(category: ConflictCategory): BadgeTone {
  switch (category) {
    case 'data_dependency_cycle':
    case 'missing_common_ancestor':
    case 'local_lineage_mismatch':
    case 'unsupported_history':
      return 'danger';
    case 'same_cell_edit':
    case 'local_edit_vs_remote_delete':
    case 'remote_edit_vs_local_delete':
    case 'cell_order_conflict':
    case 'edge_conflict':
    case 'viewer_readonly':
      return 'warning';
    case 'missing_parent_retained':
    case 'no_divergence':
      return 'neutral';
  }
}

function safetyBadge(plan: ConflictResolutionPlan): {
  readonly tone: BadgeTone;
  readonly label: string;
  readonly detail: string;
} {
  if (plan.status === 'unresolved') {
    return {
      tone: 'danger',
      label: 'Unresolved — manual comparison required',
      detail:
        'Automatic conflict preservation is blocked because the common ancestor, lineage, or sync bounds could not be verified.',
    };
  }
  if (plan.provablySafeAutoPreserve) {
    return {
      tone: 'success',
      label: 'Provably safe (disjoint changes)',
      detail:
        'Verified common ancestor and disjoint edits produce a valid acyclic data graph with zero competing cell edits.',
    };
  }
  return {
    tone: 'warning',
    label: 'Preservation preview — manual review needed',
    detail:
      'All competing research sources are preserved verbatim via conflict copies and/or quarantined edges; review before any future merge phase.',
  };
}

function formatRoleLabel(role: 'owner' | 'editor' | 'viewer'): string {
  if (role === 'owner') return 'Owner';
  if (role === 'editor') return 'Editor';
  return 'Viewer (read-only)';
}

export function ConflictReviewPanel({
  notebook,
  link,
  hasUnsavedWork,
  busy,
  cloudState,
  cloudSync,
  onOpenCloudAccount,
}: ConflictReviewPanelProps) {
  const { conflictReview, pendingOps, syncing } = cloudSync;
  const accountMismatch =
    cloudState.kind === 'authenticated' &&
    cloudState.user.id.toLowerCase() !== link.linkedAccountUserId.toLowerCase();

  return (
    <div className="sig-sync-panel sig-conflict-panel" data-testid="cloud-conflict-review-panel">
      <div className="sig-sync-panel-head sig-conflict-head">
        <div className="sig-conflict-head-copy">
          <h3>Sync Conflict Review</h3>
          <p>
            Cloud history advanced past your last confirmed revision (r
            {link.lastSyncedRemoteRevision}). Inspect verified remote changes and preview a
            non-destructive preservation plan without modifying your local notebook or durable
            outbox.
          </p>
        </div>
        <Badge tone="warning">
          <AlertTriangle size={12} aria-hidden="true" />
          <span>Read-only preview (Phase 2A)</span>
        </Badge>
      </div>

      {cloudState.kind !== 'authenticated' && (
        <AlertBanner tone="warning" role="alert" testId="cloud-conflict-signin-guard">
          Sign in with the linked Google account before reviewing remote revisions. Your local
          notebook (v{notebook.revision}) and {pendingOps.length} queued{' '}
          {pendingOps.length === 1 ? 'operation' : 'operations'} remain safely preserved offline.
        </AlertBanner>
      )}

      {accountMismatch && (
        <AlertBanner tone="error" role="alert" testId="cloud-conflict-account-guard">
          This notebook is linked to a different Google account. Switch to the linked account to
          inspect remote conflict details; your local copy remains untouched.
        </AlertBanner>
      )}

      {hasUnsavedWork && (
        <AlertBanner tone="warning" role="alert" testId="cloud-conflict-unsaved-guard">
          Save your unsaved editor edits locally before running conflict review so the preview
          matches your committed IndexedDB revision and durable outbox.
        </AlertBanner>
      )}

      {conflictReview.kind === 'idle' && (
        <>
          <p className="sig-sync-copy">
            No remote data is downloaded automatically on reload. Click{' '}
            <strong>Review conflict details</strong> when you are ready to verify the remote
            snapshot, trailing operations, and common ancestor.
          </p>
          <div className="sig-settings-actions">
            {cloudState.kind !== 'authenticated' ? (
              <Button
                variant="secondary"
                onClick={onOpenCloudAccount}
                data-testid="cloud-conflict-signin-btn"
              >
                <span>Sign in to review conflict</span>
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={syncing || busy || accountMismatch || hasUnsavedWork}
                onClick={() => void cloudSync.reviewConflict()}
                data-testid="cloud-conflict-review-btn"
              >
                <ShieldAlert size={14} aria-hidden="true" />
                <span>Review conflict details</span>
              </Button>
            )}
            <Button
              variant="ghost"
              disabled={syncing || busy}
              onClick={cloudSync.keepLocalCopyUnchanged}
              data-testid="cloud-conflict-keep-local-btn"
            >
              <span>Keep local copy unchanged</span>
            </Button>
          </div>
        </>
      )}

      {conflictReview.kind === 'loading' && (
        <div className="sig-conflict-loading" role="status" data-testid="cloud-conflict-loading">
          <RefreshCw size={14} aria-hidden="true" className="sig-spin" />
          <span>
            {conflictReview.stage === 'checking'
              ? 'Checking current cloud head revision…'
              : conflictReview.stage === 'downloading'
                ? 'Downloading and verifying snapshot SHA-256 & contiguous operations…'
                : 'Verifying common ancestor and building non-mutating preservation plan…'}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={cloudSync.cancelConflictReview}
            data-testid="cloud-conflict-cancel-btn"
          >
            Cancel review
          </Button>
        </div>
      )}

      {conflictReview.kind === 'error' && (
        <div className="sig-conflict-feedback" data-testid="cloud-conflict-error">
          <AlertBanner tone="error" role="alert">
            <strong>{conflictReview.title}: </strong>
            {conflictReview.message}
          </AlertBanner>
          <p className="sig-sync-copy">
            Your local notebook (v{notebook.revision}) and {pendingOps.length} queued{' '}
            {pendingOps.length === 1 ? 'operation' : 'operations'} remain untouched. Conflict status
            remains active until resolved safely.
          </p>
          <div className="sig-settings-actions">
            <Button
              variant="primary"
              disabled={syncing || busy || cloudState.kind !== 'authenticated' || accountMismatch}
              onClick={() => void cloudSync.reviewConflict()}
              data-testid="cloud-conflict-retry-btn"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Retry conflict review</span>
            </Button>
            <Button
              variant="ghost"
              disabled={syncing || busy}
              onClick={cloudSync.keepLocalCopyUnchanged}
              data-testid="cloud-conflict-keep-local-btn"
            >
              Keep local copy unchanged
            </Button>
            <Button
              variant="ghost"
              disabled={syncing || busy}
              onClick={cloudSync.cancelConflictReview}
              data-testid="cloud-conflict-cancel-btn"
            >
              Cancel review
            </Button>
          </div>
        </div>
      )}

      {conflictReview.kind === 'stale' && (
        <div className="sig-conflict-feedback" data-testid="cloud-conflict-stale">
          <AlertBanner tone="warning" role="alert">
            <strong>Conflict preview rejected (stale state): </strong>
            {conflictReview.message}
          </AlertBanner>
          <p className="sig-sync-copy">
            Sigmath Notebook refused to continue with an outdated proposal. Your local notebook (v
            {notebook.revision}) and {pendingOps.length} pending{' '}
            {pendingOps.length === 1 ? 'operation' : 'operations'} remain intact.
          </p>
          <div className="sig-settings-actions">
            <Button
              variant="primary"
              disabled={
                syncing || busy || cloudState.kind !== 'authenticated' || accountMismatch || hasUnsavedWork
              }
              onClick={() => void cloudSync.reviewConflict()}
              data-testid="cloud-conflict-refresh-btn"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Review conflict details again</span>
            </Button>
            <Button
              variant="ghost"
              disabled={syncing || busy}
              onClick={cloudSync.keepLocalCopyUnchanged}
              data-testid="cloud-conflict-keep-local-btn"
            >
              Keep local copy unchanged
            </Button>
            <Button
              variant="ghost"
              disabled={syncing || busy}
              onClick={cloudSync.cancelConflictReview}
              data-testid="cloud-conflict-cancel-btn"
            >
              Cancel review
            </Button>
          </div>
        </div>
      )}

      {conflictReview.kind === 'ready' && (() => {
        const { plan } = conflictReview.result;
        const safety = safetyBadge(plan);
        return (
          <div className="sig-conflict-body" data-testid="cloud-conflict-plan">
            <dl className="sig-meta-grid">
              <div className="sig-meta-item">
                <dt>Local saved revision</dt>
                <dd className="sig-mono" data-testid="conflict-local-rev">
                  v{plan.localRevision}
                </dd>
              </div>
              <div className="sig-meta-item">
                <dt>Last confirmed cloud rev</dt>
                <dd className="sig-mono" data-testid="conflict-base-rev">
                  r{plan.lastSyncedRemoteRevision}
                </dd>
              </div>
              <div className="sig-meta-item">
                <dt>Current verified remote rev</dt>
                <dd className="sig-mono" data-testid="conflict-remote-rev">
                  r{plan.remoteHeadRevision}
                </dd>
              </div>
              <div className="sig-meta-item">
                <dt>Pending outbox ops</dt>
                <dd className="sig-mono" data-testid="conflict-outbox-count">
                  {plan.pendingOutboxCount}
                </dd>
              </div>
              <div className="sig-meta-item">
                <dt>Cloud membership role</dt>
                <dd data-testid="conflict-role">{formatRoleLabel(plan.accessRole)}</dd>
              </div>
              <div className="sig-meta-item">
                <dt>Common ancestor</dt>
                <dd data-testid="conflict-ancestor-status">
                  {plan.ancestorVerified
                    ? `Verified at r${plan.lastSyncedRemoteRevision}`
                    : 'Unverifiable'}
                </dd>
              </div>
            </dl>

            <div className="sig-conflict-safety-row" data-testid="conflict-safety-summary">
              <div className="sig-conflict-safety-badges">
                <Badge tone={safety.tone}>
                  {plan.provablySafeAutoPreserve ? (
                    <ShieldCheck size={12} aria-hidden="true" />
                  ) : (
                    <ShieldAlert size={12} aria-hidden="true" />
                  )}
                  <span data-testid="conflict-safety-label">{safety.label}</span>
                </Badge>
                {plan.categories.map((cat) => (
                  <Badge key={cat} tone={categoryBadgeTone(cat)}>
                    <span data-testid={`conflict-cat-${cat}`}>
                      {formatConflictCategoryLabel(cat)}
                    </span>
                  </Badge>
                ))}
              </div>
              <p className="sig-sync-copy">{safety.detail}</p>
              <p className="sig-sync-hint" data-testid="conflict-proposed-summary">
                Proposed result: {formatProposedDocumentSummary(plan)} · Proposal fingerprint{' '}
                <span className="sig-mono">{plan.proposalFingerprint.slice(0, 12)}</span>
              </p>
            </div>

            {conflictReview.previewPrepared && (
              <AlertBanner
                tone="info"
                role="status"
                testId="cloud-conflict-preview-prepared"
              >
                <strong>Non-mutating preservation preview verified: </strong>
                Proposal <span className="sig-mono">{plan.proposalFingerprint.slice(0, 12)}</span>{' '}
                was re-verified against live cloud revision r{plan.remoteHeadRevision}. Your local
                notebook, durable outbox ({plan.pendingOutboxCount} queued), and remote cloud
                history have <strong>not</strong> been modified. Applying a merge and rebasing
                operations are deferred to Phase 2B.
              </AlertBanner>
            )}

            {plan.status === 'unresolved' && plan.unresolvedReasons.length > 0 && (
              <div className="sig-conflict-section" data-testid="conflict-unresolved-box">
                <h4 className="sig-conflict-section-title">Why automatic preservation is blocked</h4>
                <ul className="sig-conflict-list">
                  {plan.unresolvedReasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}

            {plan.findings.length > 0 && (
              <div className="sig-conflict-section" data-testid="conflict-findings-list">
                <h4 className="sig-conflict-section-title">
                  Detected changes &amp; conflicts ({plan.findings.length})
                </h4>
                <ul className="sig-conflict-finding-items">
                  {plan.findings.map((finding) => (
                    <li
                      key={finding.id}
                      className={`sig-conflict-finding is-${finding.severity}`}
                      data-testid={`conflict-finding-${finding.category}`}
                    >
                      <div className="sig-conflict-finding-head">
                        <strong>{finding.title}</strong>
                        <Badge tone={categoryBadgeTone(finding.category)}>
                          {formatConflictCategoryLabel(finding.category)}
                        </Badge>
                      </div>
                      <p className="sig-sync-copy">{finding.detail}</p>

                      {(finding.localPreview !== undefined ||
                        finding.remotePreview !== undefined) && (
                        <div className="sig-conflict-diff-grid">
                          <div className="sig-conflict-preview-box">
                            <span className="sig-conflict-preview-label">
                              Local version (plain text)
                            </span>
                            <pre className="sig-conflict-pre" data-testid="conflict-local-preview">
                              {finding.localPreview ?? '(Deleted locally)'}
                            </pre>
                          </div>
                          <div className="sig-conflict-preview-box">
                            <span className="sig-conflict-preview-label">
                              Remote r{plan.remoteHeadRevision} (plain text)
                            </span>
                            <pre className="sig-conflict-pre" data-testid="conflict-remote-preview">
                              {finding.remotePreview ?? '(Deleted on cloud)'}
                            </pre>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {plan.conflictCopies.length > 0 && (
              <div className="sig-conflict-section" data-testid="conflict-copies-section">
                <h4 className="sig-conflict-section-title">
                  <Copy size={13} aria-hidden="true" />
                  <span>
                    Proposed conflict-preservation cells ({plan.conflictCopies.length})
                  </span>
                </h4>
                <ul className="sig-conflict-finding-items">
                  {plan.conflictCopies.map((copy) => (
                    <li
                      key={copy.conflictCopyCellId}
                      className="sig-conflict-finding is-info"
                      data-testid="conflict-copy-item"
                    >
                      <div className="sig-conflict-finding-head">
                        <span className="sig-mono">{copy.conflictCopyCellId}</span>
                        <Badge tone="accent">
                          {copy.restoredInPlace
                            ? 'Preserved in place'
                            : `Copy alongside ${copy.originalCellId}`}
                        </Badge>
                      </div>
                      <p className="sig-sync-copy">{copy.attributionLabel}</p>
                      <pre className="sig-conflict-pre" data-testid="conflict-copy-source">
                        {copy.sourcePreview}
                      </pre>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {plan.quarantinedEdges.length > 0 && (
              <div className="sig-conflict-section" data-testid="conflict-quarantined-edges">
                <h4 className="sig-conflict-section-title">
                  <GitBranch size={13} aria-hidden="true" />
                  <span>
                    Quarantined dependency edges ({plan.quarantinedEdges.length})
                  </span>
                </h4>
                <ul className="sig-conflict-finding-items">
                  {plan.quarantinedEdges.map((item) => (
                    <li
                      key={`${item.edge.id}-${item.reason}`}
                      className="sig-conflict-finding is-blocking"
                      data-testid="conflict-quarantined-edge-item"
                    >
                      <div className="sig-conflict-finding-head">
                        <span className="sig-mono">
                          {item.edge.id}: {item.edge.kind} ({item.edge.source} -&gt;{' '}
                          {item.edge.target})
                        </span>
                        <Badge tone="danger">{item.reason}</Badge>
                      </div>
                      <p className="sig-sync-copy">{item.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {plan.suggestedManualActions.length > 0 && (
              <div className="sig-conflict-section">
                <h4 className="sig-conflict-section-title">Next steps &amp; safety guarantees</h4>
                <ul className="sig-conflict-list">
                  {plan.suggestedManualActions.map((action, idx) => (
                    <li key={idx}>{action}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="sig-sync-disclosure" data-testid="conflict-phase2a-disclosure">
              <strong>Phase 2A non-mutating preview:</strong> All remote text above is rendered
              strictly as plain text and is never executed. Neither your local IndexedDB notebook,
              your durable outbox, nor remote cloud revisions have been modified.
            </p>

            <div className="sig-settings-actions">
              {plan.proposedDocument !== null && (
                <Button
                  variant="primary"
                  disabled={
                    syncing ||
                    busy ||
                    conflictReview.rechecking ||
                    cloudState.kind !== 'authenticated' ||
                    accountMismatch ||
                    hasUnsavedWork
                  }
                  onClick={() => void cloudSync.prepareConflictPreview()}
                  data-testid="cloud-conflict-prepare-preview-btn"
                >
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>
                    {conflictReview.rechecking
                      ? 'Verifying remote head…'
                      : conflictReview.previewPrepared
                        ? 'Re-verify conflict-preserving preview'
                        : 'Prepare conflict-preserving preview'}
                  </span>
                </Button>
              )}
              <Button
                variant="secondary"
                disabled={
                  syncing ||
                  busy ||
                  conflictReview.rechecking ||
                  cloudState.kind !== 'authenticated' ||
                  accountMismatch
                }
                onClick={() => void cloudSync.recheckConflictRemoteState()}
                data-testid="cloud-conflict-recheck-btn"
              >
                <RefreshCw size={14} aria-hidden="true" />
                <span>{conflictReview.rechecking ? 'Rechecking…' : 'Recheck remote state'}</span>
              </Button>
              <Button
                variant="ghost"
                disabled={syncing || busy || conflictReview.rechecking}
                onClick={cloudSync.keepLocalCopyUnchanged}
                data-testid="cloud-conflict-keep-local-btn"
              >
                <span>Keep local copy unchanged</span>
              </Button>
              <Button
                variant="ghost"
                disabled={syncing || busy || conflictReview.rechecking}
                onClick={cloudSync.cancelConflictReview}
                data-testid="cloud-conflict-cancel-btn"
              >
                <X size={14} aria-hidden="true" />
                <span>Cancel review</span>
              </Button>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
