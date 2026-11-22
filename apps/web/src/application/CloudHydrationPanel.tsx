import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  CloudOff,
  Download,
  RefreshCw,
  ShieldOff,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertBanner, Badge, Button, Spinner, type BadgeTone } from '../components/ui';
import { materializeDownloadedCloudNotebook, type Notebook } from '../storage';
import type { CloudNotebookItem, CloudNotebookRole } from './cloudNotebooksClient';
import {
  downloadAndVerifyCloudNotebook,
  type CloudHydrationError,
  type CloudHydrationStage,
  type PreparedCloudHydration,
} from './remoteHydrationEngine';
import { formatByteSize } from './syncDocumentAdapter';

export interface CloudHydrationPanelProps {
  readonly apiBaseUrl: string;
  readonly notebook: CloudNotebookItem;
  readonly onBack: () => void;
  readonly onSessionExpired: (message: string) => void;
  readonly onNotebookRevoked: (notebookId: string) => void;
  readonly onImportedLocalNotebook: (created: Notebook) => Promise<void> | void;
  readonly onOpenLocalNotebook: (localNotebookId: string) => void;
}

type HydrationViewState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'downloading' }
  | { readonly kind: 'verifying' }
  | { readonly kind: 'ready'; readonly prepared: PreparedCloudHydration }
  | { readonly kind: 'importing'; readonly prepared: PreparedCloudHydration }
  | {
      readonly kind: 'imported';
      readonly prepared: PreparedCloudHydration;
      readonly created: Notebook;
    }
  | { readonly kind: 'error'; readonly error: CloudHydrationError }
  | {
      readonly kind: 'import_error';
      readonly prepared: PreparedCloudHydration;
      readonly message: string;
    };

function formatRoleLabel(role: CloudNotebookRole): string {
  switch (role) {
    case 'owner':
      return 'Owner';
    case 'editor':
      return 'Editor';
    case 'viewer':
      return 'Viewer';
  }
}

function statusBadge(state: HydrationViewState): {
  readonly tone: BadgeTone;
  readonly label: string;
} {
  switch (state.kind) {
    case 'checking':
      return { tone: 'accent', label: 'Checking cloud notebook' };
    case 'downloading':
      return { tone: 'accent', label: 'Downloading' };
    case 'verifying':
      return { tone: 'accent', label: 'Verifying document' };
    case 'ready':
    case 'importing':
    case 'import_error':
      return { tone: 'success', label: 'Ready to import' };
    case 'imported':
      return { tone: 'success', label: 'Imported locally' };
    case 'error':
      switch (state.error.kind) {
        case 'remote_changed':
          return { tone: 'warning', label: 'Remote changed' };
        case 'revoked':
          return { tone: 'danger', label: 'Access revoked' };
        case 'unavailable':
        case 'not_bootstrapped':
        case 'rate_limited':
          return { tone: 'warning', label: 'Unavailable' };
        case 'forbidden':
        case 'unauthenticated':
        case 'verification_failed':
          return { tone: 'danger', label: 'Unavailable' };
      }
  }
}

export function CloudHydrationPanel({
  apiBaseUrl,
  notebook,
  onBack,
  onSessionExpired,
  onNotebookRevoked,
  onImportedLocalNotebook,
  onOpenLocalNotebook,
}: CloudHydrationPanelProps) {
  const [view, setView] = useState<HydrationViewState>({ kind: 'checking' });
  const runEpochRef = useRef(0);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;
  const onNotebookRevokedRef = useRef(onNotebookRevoked);
  onNotebookRevokedRef.current = onNotebookRevoked;

  const runDownload = useCallback(async () => {
    const epoch = ++runEpochRef.current;
    setView({ kind: 'checking' });

    const result = await downloadAndVerifyCloudNotebook({
      cloudNotebookId: notebook.id,
      title: notebook.title,
      clientOptions: { baseUrl: apiBaseUrl },
      onStageChange: (stage: CloudHydrationStage) => {
        if (runEpochRef.current !== epoch) return;
        setView({ kind: stage });
      },
    });
    if (runEpochRef.current !== epoch) return;

    if (!result.ok) {
      if (result.error.kind === 'unauthenticated') {
        onSessionExpiredRef.current(result.error.message);
        return;
      }
      if (result.error.kind === 'revoked') {
        onNotebookRevokedRef.current(notebook.id);
      }
      setView({ kind: 'error', error: result.error });
      return;
    }

    setView({ kind: 'ready', prepared: result.value });
  }, [apiBaseUrl, notebook.id, notebook.title]);

  useEffect(() => {
    backButtonRef.current?.focus();
    void runDownload();
    return () => {
      runEpochRef.current += 1;
    };
  }, [runDownload]);

  async function handleConfirmImport(prepared: PreparedCloudHydration) {
    const epoch = ++runEpochRef.current;
    setView({ kind: 'importing', prepared });
    try {
      const created = await materializeDownloadedCloudNotebook({
        title: prepared.title,
        document: prepared.verified.document,
      });
      if (runEpochRef.current !== epoch) return;
      await onImportedLocalNotebook(created);
      if (runEpochRef.current !== epoch) return;
      setView({ kind: 'imported', prepared, created });
    } catch (error) {
      if (runEpochRef.current !== epoch) return;
      setView({
        kind: 'import_error',
        prepared,
        message:
          error instanceof Error
            ? error.message
            : 'Could not save the downloaded notebook to browser IndexedDB. Existing local notebooks remain untouched.',
      });
    }
  }

  const badge = statusBadge(view);
  const busy =
    view.kind === 'checking' ||
    view.kind === 'downloading' ||
    view.kind === 'verifying' ||
    view.kind === 'importing';

  return (
    <section
      className="cloud-hydration-panel"
      aria-label={`Download ${notebook.title} to this device`}
      data-testid="cloud-hydration-panel"
    >
      <div className="cloud-share-header">
        <Button
          ref={backButtonRef}
          size="sm"
          variant="ghost"
          disabled={view.kind === 'importing'}
          leadingIcon={<ArrowLeft size={13} aria-hidden="true" />}
          onClick={onBack}
          data-testid="cloud-hydration-back-btn"
        >
          Back to cloud notebooks
        </Button>
        <Badge tone={badge.tone}>
          <span data-testid="cloud-hydration-status">{badge.label}</span>
        </Badge>
      </div>

      <div className="cloud-hydration-title-block">
        <h3>{notebook.title}</h3>
        <div className="cloud-nb-badges">
          <Badge tone={notebook.isOwner ? 'success' : notebook.accessRole === 'editor' ? 'accent' : 'neutral'}>
            {formatRoleLabel(notebook.accessRole)}
          </Badge>
          <span className="cloud-hydration-mono">{notebook.id}</span>
        </div>
      </div>

      {(view.kind === 'checking' || view.kind === 'downloading' || view.kind === 'verifying') && (
        <div className="cloud-hydration-progress" role="status" aria-live="polite">
          <Spinner size={15} />
          <span>
            {view.kind === 'checking'
              ? 'Checking cloud notebook state and membership…'
              : view.kind === 'downloading'
                ? 'Downloading baseline snapshot and committed operations…'
                : 'Verifying SHA-256 integrity, schema, and dependency graph…'}
          </span>
        </div>
      )}

      {(view.kind === 'ready' || view.kind === 'importing' || view.kind === 'import_error') && (
        <div className="cloud-hydration-review" data-testid="cloud-hydration-preview">
          <p className="cloud-hydration-copy">
            Remote history passed SHA-256 integrity, contiguous revision, and dependency graph
            checks. Confirm below to create a new local notebook on this device.
          </p>

          <dl className="cloud-hydration-meta">
            <div>
              <dt>Verified cloud revision</dt>
              <dd className="cloud-hydration-mono" data-testid="cloud-hydration-rev">
                r{view.prepared.verified.verifiedRevision}
              </dd>
            </div>
            <div>
              <dt>History verified</dt>
              <dd className="cloud-hydration-mono">
                Snapshot r{view.prepared.verified.snapshotRevision} +{' '}
                {view.prepared.verified.replayedOperationCount}{' '}
                {view.prepared.verified.replayedOperationCount === 1 ? 'op' : 'ops'}
              </dd>
            </div>
            <div>
              <dt>Cells &amp; edges</dt>
              <dd>
                {view.prepared.verified.cellCount}{' '}
                {view.prepared.verified.cellCount === 1 ? 'cell' : 'cells'},{' '}
                {view.prepared.verified.edgeCount}{' '}
                {view.prepared.verified.edgeCount === 1 ? 'edge' : 'edges'}
              </dd>
            </div>
            <div>
              <dt>Verified size</dt>
              <dd className="cloud-hydration-mono">
                {formatByteSize(view.prepared.verified.canonicalByteSize)}
              </dd>
            </div>
          </dl>

          {view.prepared.verified.previewSnippets.length > 0 && (
            <div className="cloud-hydration-snippets" aria-label="Plain-text content preview">
              <div className="cloud-hydration-snippets-label">
                Plain-text preview (no code or HTML executed):
              </div>
              <ol>
                {view.prepared.verified.previewSnippets.map((snippet, index) => (
                  <li key={index}>{snippet}</li>
                ))}
              </ol>
            </div>
          )}

          <p className="cloud-hydration-disclosure">
            {view.prepared.accessRole === 'viewer'
              ? 'Viewer access is read-only: this downloads as an explicitly unlinked local copy on this device and will never become a writable cloud link.'
              : 'Downloads as a new unlinked local notebook on this device. Existing local notebooks and Backup v2 portability remain completely untouched.'}
          </p>

          {view.kind === 'import_error' && (
            <AlertBanner tone="error" role="alert" testId="cloud-hydration-error">
              {view.message}
            </AlertBanner>
          )}

          <div className="cloud-nb-inline-actions">
            <Button
              variant="primary"
              size="sm"
              loading={view.kind === 'importing'}
              disabled={busy}
              leadingIcon={<Download size={13} aria-hidden="true" />}
              onClick={() => void handleConfirmImport(view.prepared)}
              data-testid="cloud-hydration-confirm-btn"
            >
              {view.kind === 'importing' ? 'Importing locally…' : 'Confirm local import'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={onBack}
              data-testid="cloud-hydration-cancel-btn"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {view.kind === 'imported' && (
        <div className="cloud-hydration-imported" data-testid="cloud-hydration-imported">
          <AlertBanner tone="success" role="status">
            <strong>Imported locally (unlinked copy): </strong>
            Created “{view.created.title}” from verified cloud revision r
            {view.prepared.verified.verifiedRevision}. Existing local notebooks were not modified.
          </AlertBanner>

          <dl className="cloud-hydration-meta">
            <div>
              <dt>New local notebook ID</dt>
              <dd className="cloud-hydration-mono" data-testid="cloud-hydration-local-id">
                {view.created.id}
              </dd>
            </div>
            <div>
              <dt>Cells &amp; edges saved</dt>
              <dd>
                {view.created.cells.length}{' '}
                {view.created.cells.length === 1 ? 'cell' : 'cells'},{' '}
                {view.created.edges.length}{' '}
                {view.created.edges.length === 1 ? 'edge' : 'edges'}
              </dd>
            </div>
          </dl>

          <div className="cloud-nb-inline-actions">
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<BookOpen size={13} aria-hidden="true" />}
              onClick={() => onOpenLocalNotebook(view.created.id)}
              data-testid="cloud-hydration-open-btn"
            >
              Open local notebook
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<CheckCircle2 size={13} aria-hidden="true" />}
              onClick={onBack}
            >
              Done
            </Button>
          </div>
        </div>
      )}

      {view.kind === 'error' && (
        <div className="cloud-hydration-error-box" data-testid="cloud-hydration-error-box">
          <AlertBanner
            tone={
              view.error.kind === 'remote_changed' ||
              view.error.kind === 'not_bootstrapped' ||
              view.error.kind === 'rate_limited' ||
              view.error.kind === 'unavailable'
                ? 'warning'
                : 'error'
            }
            role="alert"
            testId="cloud-hydration-error"
          >
            <span className="cloud-hydration-error-inline">
              {view.error.kind === 'revoked' ? (
                <ShieldOff size={14} aria-hidden="true" />
              ) : view.error.kind === 'remote_changed' ? (
                <AlertTriangle size={14} aria-hidden="true" />
              ) : (
                <CloudOff size={14} aria-hidden="true" />
              )}
              <span>{view.error.message}</span>
            </span>
          </AlertBanner>

          <div className="cloud-nb-inline-actions">
            {view.error.kind !== 'revoked' && view.error.kind !== 'not_bootstrapped' && (
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
                onClick={() => void runDownload()}
                data-testid="cloud-hydration-retry-btn"
              >
                Download again
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onBack}>
              Back to cloud notebooks
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
