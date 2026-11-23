import {
  AlertTriangle,
  ArrowLeft,
  Cloud,
  CloudOff,
  CloudUpload,
  GitBranch,
  HardDrive,
  Link2,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldOff,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { AlertBanner, Badge, Button, type BadgeTone } from '../components/ui';
import { inspectNotebookCellKinds } from '../domain/notebookCells';
import type { EditableNotebook } from '../storage';
import type { CloudAccountState } from './cloudAccountClient';
import type { CloudDialogTab } from './CloudAccountControls';
import { ConflictReviewPanel } from './ConflictReviewPanel';
import { formatByteSize } from './syncDocumentAdapter';
import type {
  CloudDocumentSyncController,
  CloudSyncDisplayStatus,
} from './useCloudDocumentSync';
import {
  validateLocalNotebookTitle,
  type RenameNotebookResult,
} from './useNotebookController';

export interface NotebookSettingsViewProps {
  readonly notebook: EditableNotebook;
  readonly dirty: boolean;
  readonly hasUnsavedWork: boolean;
  readonly busy: boolean;
  readonly saveError: string;
  readonly missingParentCount: number;
  readonly cloudState: CloudAccountState;
  readonly cloudSync: CloudDocumentSyncController;
  readonly onRenameNotebook: (nextTitle: string) => Promise<RenameNotebookResult>;
  readonly onBackToEditor: () => void;
  readonly onOpenInspector: () => void;
  readonly onOpenCloud: (tab: CloudDialogTab) => void;
}

function syncStatusBadgeMeta(status: CloudSyncDisplayStatus): {
  readonly tone: BadgeTone;
  readonly label: string;
} {
  switch (status) {
    case 'local_only':
      return { tone: 'neutral', label: 'Local only' };
    case 'ready_to_link':
      return { tone: 'accent', label: 'Ready to link' };
    case 'awaiting_confirmation':
      return { tone: 'warning', label: 'Awaiting confirmation' };
    case 'linked':
      return { tone: 'success', label: 'Linked' };
    case 'pending':
      return { tone: 'warning', label: 'Pending changes' };
    case 'syncing':
      return { tone: 'accent', label: 'Syncing' };
    case 'conflict':
      return { tone: 'warning', label: 'Conflict' };
    case 'revoked':
      return { tone: 'danger', label: 'Revoked' };
    case 'unavailable':
      return { tone: 'warning', label: 'Unavailable' };
  }
}

function renderSyncStatusIcon(status: CloudSyncDisplayStatus) {
  switch (status) {
    case 'local_only':
    case 'unavailable':
      return <CloudOff size={12} aria-hidden="true" />;
    case 'ready_to_link':
      return <Link2 size={12} aria-hidden="true" />;
    case 'awaiting_confirmation':
      return <ShieldAlert size={12} aria-hidden="true" />;
    case 'linked':
      return <Cloud size={12} aria-hidden="true" />;
    case 'pending':
      return <CloudUpload size={12} aria-hidden="true" />;
    case 'syncing':
      return <RefreshCw size={12} aria-hidden="true" />;
    case 'conflict':
      return <AlertTriangle size={12} aria-hidden="true" />;
    case 'revoked':
      return <ShieldOff size={12} aria-hidden="true" />;
  }
}

function formatFullTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function NotebookSettingsView({
  notebook,
  dirty,
  hasUnsavedWork,
  busy,
  saveError,
  missingParentCount,
  cloudState,
  cloudSync,
  onRenameNotebook,
  onBackToEditor,
  onOpenInspector,
  onOpenCloud,
}: NotebookSettingsViewProps) {
  const titleInputId = useId();
  const [titleDraft, setTitleDraft] = useState(notebook.title);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: 'success' | 'error';
    readonly message: string;
  } | null>(null);

  // Sync draft strictly when switching to a different notebook ID or after an external save updates title.
  useEffect(() => {
    setTitleDraft(notebook.title);
    setFeedback(null);
  }, [notebook.id, notebook.title]);

  async function handleSubmitRename() {
    if (saving || busy) return;
    const validated = validateLocalNotebookTitle(titleDraft);
    if (!validated.ok) {
      setFeedback({ tone: 'error', message: validated.error });
      return;
    }
    setSaving(true);
    setFeedback(null);
    const outcome = await onRenameNotebook(validated.title);
    setSaving(false);
    if (!outcome.ok) {
      setFeedback({ tone: 'error', message: outcome.error });
      return;
    }
    setTitleDraft(outcome.saved.title);
    setFeedback({ tone: 'success', message: 'Notebook title saved locally.' });
  }

  return (
    <div
      className="sig-page sig-settings"
      data-view="notebook-settings"
      data-notebook-id={notebook.id}
    >
      <header className="sig-settings-header">
        <div className="sig-settings-breadcrumb-row">
          <Button size="sm" variant="ghost" onClick={onBackToEditor}>
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back to editor</span>
          </Button>
          <Badge tone="neutral">Notebook-scoped</Badge>
        </div>
        <h1 className="sig-page-title">Notebook Settings</h1>
        <p className="sig-page-subtitle">
          Identity, local storage metadata, and dependency diagnostics for{' '}
          <strong>{notebook.title}</strong>.
        </p>
      </header>

      <div className="sig-settings-stack">
        <section className="sig-settings-card" aria-labelledby="nb-settings-identity-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="nb-settings-identity-heading">Notebook Title</h2>
              <p>
                Update this notebook&apos;s local title in browser IndexedDB without altering cell
                contents, notebook identity, or separate cloud metadata.
              </p>
            </div>
            <Badge tone={hasUnsavedWork || dirty ? 'warning' : 'success'}>
              {hasUnsavedWork || dirty ? 'Unsaved local changes' : 'Saved locally'}
            </Badge>
          </div>

          <form
            className="sig-rename-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmitRename();
            }}
          >
            <label htmlFor={titleInputId} className="sig-field-label">
              Notebook title
            </label>
            <div className="sig-rename-form-row">
              <input
                id={titleInputId}
                type="text"
                className="ds-input sig-rename-input"
                value={titleDraft}
                maxLength={220}
                disabled={saving || busy}
                onChange={(event) => {
                  setTitleDraft(event.target.value);
                  if (feedback) setFeedback(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setTitleDraft(notebook.title);
                    setFeedback(null);
                  }
                }}
              />
              <Button type="submit" variant="primary" disabled={saving || busy}>
                <Pencil size={14} aria-hidden="true" />
                <span>{saving ? 'Saving…' : 'Save title'}</span>
              </Button>
            </div>

            {feedback && (
              <AlertBanner
                tone={feedback.tone}
                role={feedback.tone === 'error' ? 'alert' : 'status'}
              >
                {feedback.message}
              </AlertBanner>
            )}
            {saveError && !feedback && (
              <AlertBanner tone="error" role="alert">
                {saveError}
              </AlertBanner>
            )}
          </form>
        </section>

        <section className="sig-settings-card" aria-labelledby="nb-settings-metadata-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="nb-settings-metadata-heading">Local Storage Details</h2>
              <p>Read-only storage metadata for this local notebook record.</p>
            </div>
            <Badge tone="neutral">
              <HardDrive size={12} aria-hidden="true" />
              <span>Local IndexedDB</span>
            </Badge>
          </div>

          <dl className="sig-meta-grid">
            <div className="sig-meta-item">
              <dt>Notebook ID</dt>
              <dd className="sig-mono" data-testid="notebook-settings-id">
                {notebook.id}
              </dd>
            </div>
            <div className="sig-meta-item">
              <dt>Cells</dt>
              <dd data-testid="notebook-settings-cells">
                {(() => {
                  const summary = inspectNotebookCellKinds(notebook.cells);
                  if (summary.isMarkdownOnly) return notebook.cells.length;
                  const parts: string[] = [];
                  if (summary.counts.markdown > 0) parts.push(`${summary.counts.markdown} Markdown`);
                  if (summary.counts.plot > 0) parts.push(`${summary.counts.plot} Plot`);
                  if (summary.counts.python > 0) parts.push(`${summary.counts.python} Python`);
                  if (summary.counts.lean > 0) parts.push(`${summary.counts.lean} Lean 4`);
                  return `${notebook.cells.length} (${parts.join(', ')})`;
                })()}
              </dd>
            </div>
            <div className="sig-meta-item">
              <dt>Dependency edges</dt>
              <dd>{notebook.edges.length}</dd>
            </div>
            <div className="sig-meta-item">
              <dt>Local revision</dt>
              <dd className="sig-mono">
                v{notebook.revision} · Schema v{notebook.schema}
              </dd>
            </div>
            <div className="sig-meta-item">
              <dt>Last updated</dt>
              <dd>{formatFullTimestamp(notebook.updated)}</dd>
            </div>
            <div className="sig-meta-item">
              <dt>Save status</dt>
              <dd>{hasUnsavedWork || dirty ? 'Unsaved local changes' : 'Saved locally'}</dd>
            </div>
          </dl>
        </section>

        <section className="sig-settings-card" aria-labelledby="nb-settings-inspector-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="nb-settings-inspector-heading">Dependencies &amp; Readiness</h2>
              <p>
                Inspect directed data dependencies, conceptual references, and missing-parent
                diagnostics for this notebook.
              </p>
            </div>
            {missingParentCount > 0 ? (
              <Badge tone="warning">
                {missingParentCount} missing {missingParentCount === 1 ? 'parent' : 'parents'}
              </Badge>
            ) : (
              <Badge tone="neutral">Graph intact</Badge>
            )}
          </div>
          <div className="sig-settings-actions">
            <Button variant="secondary" onClick={onOpenInspector}>
              <GitBranch size={14} aria-hidden="true" />
              <span>Open Dependency Inspector</span>
            </Button>
          </div>
        </section>

        <section
          className="sig-settings-card"
          aria-labelledby="nb-settings-cloud-heading"
          data-testid="cloud-sync-card"
        >
          {(() => {
            const badgeMeta = syncStatusBadgeMeta(cloudSync.displayStatus);
            const { link, pendingOps, linkFlow, notice, syncing, cloudCompatibility } = cloudSync;
            const mixedCellBlocked = !cloudCompatibility.compatible;
            const localVsCloudSummary = link
              ? link.syncState === 'revoked'
                ? 'Revoked — local copy preserved offline'
                : mixedCellBlocked
                  ? 'Saved locally · mixed-cell sync unsupported (cloud link preserved)'
                  : hasUnsavedWork || dirty
                    ? 'Unsaved editor draft (save locally first)'
                    : pendingOps.length > 0
                      ? 'Saved locally · not yet synced to cloud'
                      : link.syncState === 'conflict'
                        ? 'Conflict — remote revision ahead'
                        : 'Saved locally · synced to cloud'
              : mixedCellBlocked
                ? 'Local-only (mixed-cell cloud sync not yet available)'
                : 'Local-only (unlinked)';

            return (
              <>
                <div className="sig-settings-card-head">
                  <div>
                    <h2 id="nb-settings-cloud-heading">Cloud Synchronization</h2>
                    <p>
                      <strong>Saved locally is separate from synced to cloud.</strong> Edits always
                      save to browser IndexedDB first and are never uploaded automatically without
                      your explicit action.
                    </p>
                  </div>
                  <Badge tone={badgeMeta.tone}>
                    {renderSyncStatusIcon(cloudSync.displayStatus)}
                    <span data-testid="cloud-sync-status-badge">{badgeMeta.label}</span>
                  </Badge>
                </div>

                {mixedCellBlocked && (
                  <AlertBanner tone="warning" role="status" testId="cloud-sync-multicell-gate">
                    <strong>Cloud sync does not support mixed-cell notebooks yet: </strong>
                    {cloudCompatibility.message}
                  </AlertBanner>
                )}

                {notice && (
                  <AlertBanner
                    tone={notice.tone}
                    role={notice.tone === 'error' || notice.tone === 'warning' ? 'alert' : 'status'}
                    testId="cloud-sync-notice"
                  >
                    <strong>{notice.title}: </strong>
                    {notice.message}
                  </AlertBanner>
                )}

                {!link ? (
                  <>
                    <p className="sig-sync-copy">
                      Local-only (unlinked) — stored strictly on this device until you explicitly
                      link it to an empty owned cloud notebook.
                    </p>

                    {cloudSync.pendingBootstrap && linkFlow.phase === 'idle' && (
                      <div
                        className="sig-sync-panel is-confirm"
                        data-testid="cloud-sync-recovery-panel"
                      >
                        <div className="sig-sync-panel-head">
                          <h3>Interrupted initial cloud upload detected</h3>
                          <p>
                            An earlier snapshot upload did not receive confirmation before finishing
                            or reloading. Nothing is uploaded automatically — choose whether to
                            retry with the exact original operation identity or discard this pending
                            attempt.
                          </p>
                        </div>

                        <dl className="sig-meta-grid">
                          <div className="sig-meta-item">
                            <dt>Cloud destination</dt>
                            <dd>{cloudSync.pendingBootstrap.cloudNotebookTitle}</dd>
                          </div>
                          <div className="sig-meta-item">
                            <dt>Operation ID</dt>
                            <dd className="sig-mono" data-testid="cloud-sync-recovery-op-id">
                              {cloudSync.pendingBootstrap.clientOpId}
                            </dd>
                          </div>
                          <div className="sig-meta-item">
                            <dt>Recorded snapshot</dt>
                            <dd className="sig-mono">
                              v{cloudSync.pendingBootstrap.localRevision} ·{' '}
                              {formatByteSize(cloudSync.pendingBootstrap.snapshotByteSize)} ·{' '}
                              {cloudSync.pendingBootstrap.attemptCount}{' '}
                              {cloudSync.pendingBootstrap.attemptCount === 1
                                ? 'attempt'
                                : 'attempts'}
                            </dd>
                          </div>
                        </dl>

                        {cloudSync.pendingBootstrapBlockReason === 'local_changed' && (
                          <AlertBanner tone="warning" role="alert" testId="cloud-sync-recovery-block">
                            This local notebook changed after the interrupted upload (recorded at v
                            {cloudSync.pendingBootstrap.localRevision}, now v{notebook.revision}).
                            The original operation ID cannot be reused for modified content. Discard
                            this pending attempt to start a fresh link; your local edits remain
                            safe.
                          </AlertBanner>
                        )}
                        {cloudSync.pendingBootstrapBlockReason === 'account_mismatch' && (
                          <AlertBanner tone="warning" role="alert" testId="cloud-sync-recovery-block">
                            This interrupted upload belongs to a different Google account. Switch
                            back to the original account before retrying, or discard this pending
                            attempt.
                          </AlertBanner>
                        )}
                        {cloudSync.pendingBootstrapBlockReason === 'unsaved_work' && (
                          <AlertBanner tone="warning" role="alert" testId="cloud-sync-recovery-block">
                            Save or revert unsaved editor edits before retrying the original
                            snapshot upload.
                          </AlertBanner>
                        )}

                        <div className="sig-settings-actions">
                          {cloudSync.pendingBootstrapBlockReason === 'signed_out' ? (
                            <Button
                              variant="secondary"
                              onClick={() => onOpenCloud('account')}
                              data-testid="cloud-sync-recovery-signin-btn"
                            >
                              <Cloud size={14} aria-hidden="true" />
                              <span>Sign in to recover upload</span>
                            </Button>
                          ) : (
                            <Button
                              variant="primary"
                              disabled={
                                syncing ||
                                busy ||
                                cloudSync.pendingBootstrapBlockReason !== null
                              }
                              onClick={() => void cloudSync.retryPendingBootstrap()}
                              data-testid="cloud-sync-retry-bootstrap-btn"
                            >
                              <RefreshCw size={14} aria-hidden="true" />
                              <span>
                                {syncing ? 'Checking & retrying…' : 'Retry upload safely'}
                              </span>
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            disabled={syncing || busy}
                            onClick={() => void cloudSync.discardPendingBootstrap()}
                            data-testid="cloud-sync-discard-bootstrap-btn"
                          >
                            Discard pending attempt
                          </Button>
                        </div>
                      </div>
                    )}

                    {!cloudSync.pendingBootstrap && linkFlow.phase === 'idle' && (
                      <div className="sig-settings-actions">
                        {cloudState.kind === 'authenticated' ? (
                          <Button
                            variant="primary"
                            onClick={() => void cloudSync.startLinkFlow()}
                            disabled={syncing || busy || mixedCellBlocked}
                            data-testid="cloud-sync-enable-btn"
                          >
                            <Link2 size={14} aria-hidden="true" />
                            <span>Enable cloud sync</span>
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="secondary"
                              onClick={() => onOpenCloud('account')}
                              data-testid="cloud-sync-signin-btn"
                            >
                              <Cloud size={14} aria-hidden="true" />
                              <span>Sign in via Cloud Account</span>
                            </Button>
                            <span className="sig-sync-hint">
                              Guest mode stays 100% offline with zero cloud uploads.
                            </span>
                          </>
                        )}
                        {cloudState.kind === 'authenticated' && hasUnsavedWork && (
                          <span className="sig-sync-hint">
                            Save your local changes before enabling cloud sync.
                          </span>
                        )}
                      </div>
                    )}

                    {linkFlow.phase === 'loading_candidates' && (
                      <div className="sig-sync-panel" role="status">
                        <p className="sig-sync-copy">Loading your owned cloud notebooks…</p>
                        <div className="sig-settings-actions">
                          <Button variant="ghost" size="sm" onClick={cloudSync.cancelLinkFlow}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}

                    {(linkFlow.phase === 'selecting' || linkFlow.phase === 'inspecting') && (
                      <div className="sig-sync-panel" data-testid="cloud-sync-candidate-panel">
                        <div className="sig-sync-panel-head">
                          <h3>Select an empty owned cloud notebook</h3>
                          <p>
                            Only owned cloud notebooks that are not already linked on this device
                            appear below. Existing remote document history will never be
                            overwritten.
                          </p>
                        </div>

                        {linkFlow.candidates.length === 0 ? (
                          <div className="sig-sync-empty">
                            <p className="sig-sync-copy">
                              No unlinked owned cloud notebooks found yet. Create a cloud notebook
                              first, then refresh this list.
                            </p>
                            <div className="sig-settings-actions">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => onOpenCloud('notebooks')}
                              >
                                Open Cloud Notebooks
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void cloudSync.startLinkFlow()}
                              >
                                Refresh list
                              </Button>
                              <Button variant="ghost" size="sm" onClick={cloudSync.cancelLinkFlow}>
                                Cancel
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <ul
                              className="sig-sync-candidate-list"
                              aria-label="Eligible cloud notebooks"
                            >
                              {linkFlow.candidates.map((candidate) => (
                                <li key={candidate.id} className="sig-sync-candidate-item">
                                  <div className="sig-sync-candidate-meta">
                                    <strong>{candidate.title}</strong>
                                    <span className="sig-mono">{candidate.id}</span>
                                  </div>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={linkFlow.phase === 'inspecting' || syncing || busy}
                                    onClick={() =>
                                      void cloudSync.selectCandidateCloudNotebook(candidate.id)
                                    }
                                    data-testid={`cloud-sync-pick-${candidate.id}`}
                                  >
                                    {linkFlow.phase === 'inspecting' &&
                                    linkFlow.selectedCloudNotebook?.id === candidate.id
                                      ? 'Checking…'
                                      : 'Select destination'}
                                  </Button>
                                </li>
                              ))}
                            </ul>
                            <div className="sig-settings-actions">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void cloudSync.startLinkFlow()}
                                disabled={linkFlow.phase === 'inspecting'}
                              >
                                Refresh list
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={cloudSync.cancelLinkFlow}
                                disabled={linkFlow.phase === 'inspecting'}
                              >
                                Cancel
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {(linkFlow.phase === 'awaiting_confirmation' ||
                      linkFlow.phase === 'bootstrapping') &&
                      linkFlow.selectedCloudNotebook && (
                        <div
                          className="sig-sync-panel is-confirm"
                          data-testid="cloud-sync-confirm-panel"
                        >
                          <div className="sig-sync-panel-head">
                            <h3>Confirm initial cloud snapshot upload</h3>
                            <p>
                              Review what will be uploaded before linking. Nothing is sent until you
                              confirm below.
                            </p>
                          </div>

                          <dl className="sig-meta-grid">
                            <div className="sig-meta-item">
                              <dt>Local notebook</dt>
                              <dd>
                                {notebook.title} ({notebook.cells.length}{' '}
                                {notebook.cells.length === 1 ? 'cell' : 'cells'},{' '}
                                {notebook.edges.length}{' '}
                                {notebook.edges.length === 1 ? 'edge' : 'edges'})
                              </dd>
                            </div>
                            <div className="sig-meta-item">
                              <dt>Cloud destination</dt>
                              <dd>{linkFlow.selectedCloudNotebook.title}</dd>
                            </div>
                            <div className="sig-meta-item">
                              <dt>Canonical snapshot size</dt>
                              <dd className="sig-mono" data-testid="cloud-sync-snapshot-bytes">
                                {linkFlow.snapshotByteSize !== null
                                  ? `${formatByteSize(linkFlow.snapshotByteSize)} / 4 MiB max`
                                  : '—'}
                              </dd>
                            </div>
                          </dl>

                          <p className="sig-sync-disclosure">
                            Only Markdown cell sources and dependency edges will be uploaded.
                            Execution outputs, runtime state, and credentials are never uploaded.
                            After linking, future local edits queue offline until you manually click{' '}
                            <strong>Sync now</strong>.
                          </p>

                          <div className="sig-settings-actions">
                            <Button
                              variant="primary"
                              disabled={
                                linkFlow.phase === 'bootstrapping' || syncing || hasUnsavedWork
                              }
                              onClick={() => void cloudSync.confirmBootstrapLink()}
                              data-testid="cloud-sync-confirm-btn"
                            >
                              <CloudUpload size={14} aria-hidden="true" />
                              <span>
                                {linkFlow.phase === 'bootstrapping'
                                  ? 'Uploading snapshot…'
                                  : 'Confirm & upload snapshot'}
                              </span>
                            </Button>
                            <Button
                              variant="ghost"
                              disabled={linkFlow.phase === 'bootstrapping' || syncing}
                              onClick={cloudSync.cancelLinkFlow}
                              data-testid="cloud-sync-cancel-btn"
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}
                  </>
                ) : (
                  <>
                    <dl className="sig-meta-grid">
                      <div className="sig-meta-item">
                        <dt>Cloud notebook ID</dt>
                        <dd className="sig-mono" data-testid="cloud-sync-linked-id">
                          {link.cloudNotebookId}
                        </dd>
                      </div>
                      <div className="sig-meta-item">
                        <dt>Last synced cloud revision</dt>
                        <dd className="sig-mono" data-testid="cloud-sync-remote-rev">
                          r{link.lastSyncedRemoteRevision}
                        </dd>
                      </div>
                      <div className="sig-meta-item">
                        <dt>Pending local operations</dt>
                        <dd className="sig-mono" data-testid="cloud-sync-pending-count">
                          {pendingOps.length}
                        </dd>
                      </div>
                      <div className="sig-meta-item">
                        <dt>Local vs cloud state</dt>
                        <dd data-testid="cloud-sync-local-vs-cloud">{localVsCloudSummary}</dd>
                      </div>
                      <div className="sig-meta-item">
                        <dt>Last synced local revision</dt>
                        <dd className="sig-mono">v{link.lastSyncedLocalRevision}</dd>
                      </div>
                      <div className="sig-meta-item">
                        <dt>Consent recorded</dt>
                        <dd>{formatFullTimestamp(link.syncConsentAt)}</dd>
                      </div>
                    </dl>

                    {link.syncState === 'revoked' ? (
                      <p className="sig-sync-copy" data-testid="cloud-sync-revoked-copy">
                        Cloud access to this notebook was revoked. Synchronization has stopped
                        automatically, and your complete local notebook remains editable on this
                        device.
                      </p>
                    ) : (
                      <>
                        {link.syncState === 'conflict' && !mixedCellBlocked && (
                          <ConflictReviewPanel
                            notebook={notebook}
                            link={link}
                            hasUnsavedWork={hasUnsavedWork}
                            busy={busy}
                            cloudState={cloudState}
                            cloudSync={cloudSync}
                            onOpenCloudAccount={() => onOpenCloud('account')}
                          />
                        )}
                        <div className="sig-settings-actions">
                          <Button
                            variant={link.syncState === 'conflict' ? 'secondary' : 'primary'}
                            onClick={() => void cloudSync.syncNow()}
                            disabled={
                              syncing ||
                              busy ||
                              mixedCellBlocked ||
                              cloudState.kind !== 'authenticated'
                            }
                            data-testid="cloud-sync-now-btn"
                          >
                            <RefreshCw size={14} aria-hidden="true" />
                            <span>{syncing ? 'Syncing…' : 'Sync now'}</span>
                          </Button>
                          {cloudState.kind !== 'authenticated' && (
                            <Button
                              variant="secondary"
                              onClick={() => onOpenCloud('account')}
                              data-testid="cloud-sync-signin-to-push-btn"
                            >
                              <Cloud size={14} aria-hidden="true" />
                              <span>Sign in to sync</span>
                            </Button>
                          )}
                          {cloudSync.lastSyncedSummary && (
                            <span className="sig-sync-hint">{cloudSync.lastSyncedSummary}</span>
                          )}
                        </div>
                      </>
                    )}
                  </>
                )}
              </>
            );
          })()}
        </section>
      </div>
    </div>
  );
}
