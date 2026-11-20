import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  DEFAULT_CLOUD_API_URL,
  buildGoogleSignInUrl,
  checkCloudAccountStatus,
  signOutCloudAccount,
  type CloudAccountState,
} from './cloudAccountClient';
import {
  createCloudNotebook,
  deleteCloudNotebook,
  listCloudNotebooks,
  renameCloudNotebook,
  type CloudNotebookConflictInfo,
  type CloudNotebookError,
  type CloudNotebookItem,
} from './cloudNotebooksClient';
import './cloudWorkspace.css';

export type CloudDialogTab = 'account' | 'notebooks';

export interface CloudOpenRequest {
  readonly id: number;
  readonly tab: CloudDialogTab;
}

export interface CloudAccountControlsProps {
  readonly apiBaseUrl?: string;
  readonly openRequest?: CloudOpenRequest | null;
}

function triggerAriaLabel(state: CloudAccountState): string {
  switch (state.kind) {
    case 'authenticated':
      return 'Cloud account · signed in';
    case 'checking':
    case 'authenticating':
    case 'signing_out':
      return 'Cloud account · checking';
    case 'unavailable':
    case 'storage_error':
      return 'Cloud account · unavailable';
    case 'unconfigured':
    case 'signed_out':
    case 'guest':
      return 'Cloud account · local guest';
  }
}

function formatRoleLabel(role: CloudNotebookItem['accessRole']): string {
  switch (role) {
    case 'owner':
      return 'Owner';
    case 'editor':
      return 'Editor';
    case 'viewer':
      return 'Viewer';
  }
}

function formatTimestamp(iso: string): string {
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

function profileInitial(displayName: string | null, email: string | null): string {
  const source = (displayName ?? email ?? 'G').trim();
  return (source[0] ?? 'G').toUpperCase();
}

function mergeUniqueNotebooks(
  existing: readonly CloudNotebookItem[],
  incoming: readonly CloudNotebookItem[],
): CloudNotebookItem[] {
  const byId = new Map<string, CloudNotebookItem>();
  for (const item of existing) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  return Array.from(byId.values());
}

export function CloudAccountControls({
  apiBaseUrl = DEFAULT_CLOUD_API_URL,
  openRequest = null,
}: CloudAccountControlsProps = {}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const accountTabRef = useRef<HTMLButtonElement>(null);
  const notebooksTabRef = useRef<HTMLButtonElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);

  // Monotonic epoch invalidates stale async cloud requests on logout or newer status checks.
  const authEpoch = useRef(0);

  const [activeTab, setActiveTab] = useState<CloudDialogTab>('account');
  const [state, setState] = useState<CloudAccountState>({ kind: 'guest' });

  // Cloud Notebook metadata state (strictly cleared immediately on logout or session expiry).
  const [notebooks, setNotebooks] = useState<readonly CloudNotebookItem[]>([]);
  const [hasLoadedNotebooks, setHasLoadedNotebooks] = useState(false);
  const [loadingNotebooks, setLoadingNotebooks] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [notebooksError, setNotebooksError] = useState<CloudNotebookError | null>(null);
  const [notebooksNotice, setNotebooksNotice] = useState('');

  // Create form state with preserved idempotency key across safe retries.
  const [createTitle, setCreateTitle] = useState('');
  const [pendingCreateKey, setPendingCreateKey] = useState<string | null>(null);
  const [creatingNotebook, setCreatingNotebook] = useState(false);
  const [createError, setCreateError] = useState<CloudNotebookError | null>(null);

  // Inline rename state with optimistic concurrency 409 conflict recovery.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameExpectedRev, setRenameExpectedRev] = useState<number>(1);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [renameError, setRenameError] = useState<CloudNotebookError | null>(null);
  const [renameConflict, setRenameConflict] = useState<CloudNotebookConflictInfo | null>(null);

  // Deliberate soft-delete confirmation state.
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<CloudNotebookError | null>(null);

  function clearCloudNotebookState() {
    setNotebooks([]);
    setHasLoadedNotebooks(false);
    setLoadingNotebooks(false);
    setNextCursor(null);
    setHasMore(false);
    setNotebooksError(null);
    setNotebooksNotice('');
    setCreateTitle('');
    setPendingCreateKey(null);
    setCreatingNotebook(false);
    setCreateError(null);
    setRenamingId(null);
    setRenameDraft('');
    setRenameExpectedRev(1);
    setRenamingBusy(false);
    setRenameError(null);
    setRenameConflict(null);
    setDeletingId(null);
    setDeletingBusy(false);
    setDeleteError(null);
  }

  function handleSessionExpiredDuringNotebookOp(message: string) {
    authEpoch.current += 1;
    clearCloudNotebookState();
    setState((prev) => {
      if (prev.kind === 'authenticated' || prev.kind === 'signing_out') {
        return {
          kind: 'signed_out',
          health: prev.health,
          sessionExpired: true,
          message,
        };
      }
      return { kind: 'unavailable', message };
    });
    setActiveTab('account');
  }

  async function refreshStatus(previouslyAuthenticated = false) {
    const seq = ++authEpoch.current;
    setState({ kind: 'checking' });
    const next = await checkCloudAccountStatus({
      apiBaseUrl,
      previouslyAuthenticated,
    });
    if (authEpoch.current !== seq) return;
    if (next.kind !== 'authenticated') {
      clearCloudNotebookState();
    }
    setState(next);
  }

  function openModal(tab: CloudDialogTab = 'account') {
    setActiveTab(tab);
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
    }
    void refreshStatus(state.kind === 'authenticated');
  }

  // Only auto-verify when returning explicitly from Google OAuth callback (?cloud_auth=completed).
  // Ordinary offline guest page loads fire ZERO cloud network requests.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('cloud_auth') === 'completed') {
      params.delete('cloud_auth');
      const nextSearch = params.toString();
      const cleanedUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', cleanedUrl);
      setActiveTab('account');
      if (dialog.current && !dialog.current.open) {
        dialog.current.showModal();
      }
      void refreshStatus(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // External open request (e.g., from EmptyWorkspaceGuide)
  const lastOpenId = useRef<number>(0);
  useEffect(() => {
    if (openRequest && openRequest.id !== lastOpenId.current) {
      lastOpenId.current = openRequest.id;
      openModal(openRequest.tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  // Focus inline rename input when opened.
  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  // Focus safe Cancel button first when delete confirmation opens.
  useEffect(() => {
    if (deletingId) {
      cancelDeleteRef.current?.focus();
    }
  }, [deletingId]);

  async function handleLoadNotebooks(cursorToLoad: string | null = null) {
    if (state.kind !== 'authenticated' || loadingNotebooks) return;
    const seq = authEpoch.current;
    setLoadingNotebooks(true);
    setNotebooksError(null);
    if (!cursorToLoad) setNotebooksNotice('');

    const result = await listCloudNotebooks({
      apiBaseUrl,
      limit: 25,
      cursor: cursorToLoad,
    });
    if (authEpoch.current !== seq) return;
    setLoadingNotebooks(false);

    if (!result.ok) {
      if (result.error.kind === 'unauthenticated') {
        handleSessionExpiredDuringNotebookOp(result.error.message);
        return;
      }
      setNotebooksError(result.error);
      return;
    }

    setHasLoadedNotebooks(true);
    setNotebooks((prev) =>
      cursorToLoad ? mergeUniqueNotebooks(prev, result.notebooks) : result.notebooks,
    );
    setNextCursor(result.nextCursor);
    setHasMore(result.hasMore);
  }

  async function handleCreateSubmit(reuseExistingKey = false) {
    if (state.kind !== 'authenticated' || creatingNotebook) return;
    const trimmed = createTitle.trim();
    if (!trimmed) {
      setCreateError({
        kind: 'validation',
        message: 'Enter a title for the new cloud notebook record.',
      });
      return;
    }
    const seq = authEpoch.current;
    const idempotencyKey =
      reuseExistingKey && pendingCreateKey ? pendingCreateKey : crypto.randomUUID();
    setPendingCreateKey(idempotencyKey);
    setCreatingNotebook(true);
    setCreateError(null);
    setNotebooksNotice('');

    const result = await createCloudNotebook({
      apiBaseUrl,
      title: trimmed,
      idempotencyKey,
    });
    if (authEpoch.current !== seq) return;
    setCreatingNotebook(false);

    if (!result.ok) {
      if (result.error.kind === 'unauthenticated') {
        handleSessionExpiredDuringNotebookOp(result.error.message);
        return;
      }
      if (result.error.kind === 'idempotency_deleted' || result.error.kind === 'validation') {
        setPendingCreateKey(null);
      }
      setCreateError(result.error);
      return;
    }

    setCreateTitle('');
    setPendingCreateKey(null);
    setCreateError(null);
    setHasLoadedNotebooks(true);
    setNotebooks((prev) => [
      result.notebook,
      ...prev.filter((item) => item.id !== result.notebook.id),
    ]);
    setNotebooksNotice(
      result.created
        ? `Created cloud notebook record "${result.notebook.title}" (metadata only).`
        : `Recovered existing cloud notebook record "${result.notebook.title}" without duplicating.`,
    );
  }

  function startRename(item: CloudNotebookItem) {
    setDeletingId(null);
    setDeleteError(null);
    setRenamingId(item.id);
    setRenameDraft(item.title);
    setRenameExpectedRev(item.metadataRevision);
    setRenameError(null);
    setRenameConflict(null);
    setNotebooksNotice('');
  }

  async function submitRename(notebookId: string, overrideRevision?: number) {
    if (state.kind !== 'authenticated' || renamingBusy) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameError({
        kind: 'validation',
        message: 'Notebook title cannot be empty.',
      });
      return;
    }
    const seq = authEpoch.current;
    const expectedRevision = overrideRevision ?? renameExpectedRev;
    setRenamingBusy(true);
    setRenameError(null);
    setRenameConflict(null);

    const result = await renameCloudNotebook({
      apiBaseUrl,
      notebookId,
      title: trimmed,
      expectedMetadataRevision: expectedRevision,
    });
    if (authEpoch.current !== seq) return;
    setRenamingBusy(false);

    if (!result.ok) {
      if (result.error.kind === 'unauthenticated') {
        handleSessionExpiredDuringNotebookOp(result.error.message);
        return;
      }
      if (result.error.kind === 'conflict' && result.error.conflict) {
        const conflict = result.error.conflict;
        setRenameConflict(conflict);
        setRenameExpectedRev(conflict.currentMetadataRevision);
        setNotebooks((prev) =>
          prev.map((item) =>
            item.id === notebookId
              ? {
                  ...item,
                  title: conflict.currentTitle,
                  metadataRevision: conflict.currentMetadataRevision,
                  updatedAt: conflict.updatedAt,
                }
              : item,
          ),
        );
      }
      if (result.error.kind === 'not_found') {
        setNotebooks((prev) => prev.filter((item) => item.id !== notebookId));
        setRenamingId(null);
        setNotebooksError(result.error);
        return;
      }
      setRenameError(result.error);
      return;
    }

    setNotebooks((prev) =>
      prev.map((item) => (item.id === notebookId ? result.notebook : item)),
    );
    setRenamingId(null);
    setRenameDraft('');
    setRenameError(null);
    setRenameConflict(null);
    setNotebooksNotice(`Renamed cloud notebook record to "${result.notebook.title}".`);
  }

  function startDelete(item: CloudNotebookItem) {
    setRenamingId(null);
    setRenameError(null);
    setRenameConflict(null);
    setDeletingId(item.id);
    setDeleteError(null);
    setNotebooksNotice('');
  }

  async function confirmDelete(item: CloudNotebookItem) {
    if (state.kind !== 'authenticated' || deletingBusy) return;
    const seq = authEpoch.current;
    setDeletingBusy(true);
    setDeleteError(null);

    const result = await deleteCloudNotebook({
      apiBaseUrl,
      notebookId: item.id,
      expectedMetadataRevision: item.metadataRevision,
    });
    if (authEpoch.current !== seq) return;
    setDeletingBusy(false);

    if (!result.ok) {
      if (result.error.kind === 'unauthenticated') {
        handleSessionExpiredDuringNotebookOp(result.error.message);
        return;
      }
      if (result.error.kind === 'not_found') {
        setNotebooks((prev) => prev.filter((n) => n.id !== item.id));
        setDeletingId(null);
        setNotebooksNotice(`"${item.title}" was already removed in another session.`);
        return;
      }
      setDeleteError(result.error);
      return;
    }

    setNotebooks((prev) => prev.filter((n) => n.id !== item.id));
    setDeletingId(null);
    setDeleteError(null);
    setNotebooksNotice(
      `Removed cloud record "${item.title}". Local notebooks on this device were not changed.`,
    );
  }

  function handleSignOut() {
    if (state.kind !== 'authenticated') return;
    const { health, user } = state;
    const seq = ++authEpoch.current;
    // Immediately clear visible cloud notebook data so signed-in data never lingers.
    clearCloudNotebookState();
    setState({ kind: 'signing_out', health, user });
    setActiveTab('account');

    void signOutCloudAccount({ apiBaseUrl, health }).then((next) => {
      if (authEpoch.current === seq) {
        setState(next);
      }
    });
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next: CloudDialogTab =
        event.key === 'Home'
          ? 'account'
          : event.key === 'End'
            ? 'notebooks'
            : activeTab === 'account'
              ? 'notebooks'
              : 'account';
      setActiveTab(next);
      (next === 'account' ? accountTabRef : notebooksTabRef).current?.focus();
    }
  }

  const busy =
    state.kind === 'checking' || state.kind === 'authenticating' || state.kind === 'signing_out';
  const canSignIn = state.kind === 'signed_out';
  const isSignedIn = state.kind === 'authenticated';
  const healthSummary =
    state.kind === 'authenticated' ||
    state.kind === 'signed_out' ||
    state.kind === 'unconfigured' ||
    state.kind === 'storage_error' ||
    state.kind === 'authenticating' ||
    state.kind === 'signing_out'
      ? state.health
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`cloud-account-toggle ${isSignedIn ? 'is-signed-in' : ''}`}
        aria-haspopup="dialog"
        aria-label={triggerAriaLabel(state)}
        onClick={() => openModal('account')}
      >
        {isSignedIn ? <span className="cloud-signed-dot" aria-hidden="true" /> : null}
        <span className="cloud-toggle-full">Account</span>
        <span className="cloud-toggle-compact" aria-hidden="true">
          Cloud
        </span>
      </button>

      <dialog
        className="cloud-account"
        ref={dialog}
        aria-labelledby="cloud-account-heading"
        onClose={() => {
          triggerRef.current?.focus();
        }}
      >
        <div className="cloud-dialog-header">
          <div>
            <h2 id="cloud-account-heading">Cloud account</h2>
            <p className="cloud-subtitle">
              Optional Google sign-in and cloud notebook metadata records.
            </p>
          </div>
          <button
            type="button"
            className="cloud-close-icon"
            aria-label="Close cloud account"
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            ✕
          </button>
        </div>

        <div className="cloud-tabs" role="tablist" aria-label="Cloud sections">
          <button
            ref={accountTabRef}
            id="cloud-tab-account"
            type="button"
            role="tab"
            className={`cloud-tab ${activeTab === 'account' ? 'is-active' : ''}`}
            aria-selected={activeTab === 'account'}
            aria-controls="cloud-panel-account"
            tabIndex={activeTab === 'account' ? 0 : -1}
            onClick={() => setActiveTab('account')}
            onKeyDown={handleTabKeyDown}
          >
            Account
          </button>
          <button
            ref={notebooksTabRef}
            id="cloud-tab-notebooks"
            type="button"
            role="tab"
            className={`cloud-tab ${activeTab === 'notebooks' ? 'is-active' : ''}`}
            aria-selected={activeTab === 'notebooks'}
            aria-controls="cloud-panel-notebooks"
            tabIndex={activeTab === 'notebooks' ? 0 : -1}
            onClick={() => setActiveTab('notebooks')}
            onKeyDown={handleTabKeyDown}
          >
            Cloud notebooks
            {isSignedIn && hasLoadedNotebooks ? (
              <span className="cloud-tab-count">{notebooks.length}</span>
            ) : null}
          </button>
        </div>

        {activeTab === 'account' ? (
          <div
            id="cloud-panel-account"
            role="tabpanel"
            aria-labelledby="cloud-tab-account"
            className="cloud-tabpanel"
          >
            <div className="cloud-boundary-card" aria-label="Local and cloud storage separation">
              <div className="cloud-boundary-row">
                <span className="cloud-boundary-label">This device</span>
                <span className="cloud-boundary-value" data-testid="cloud-workspace-mode">
                  {isSignedIn
                    ? 'Local notebooks stay offline · Signed in with Google'
                    : 'Local guest mode (offline-first)'}
                </span>
              </div>
              <div className="cloud-boundary-row">
                <span className="cloud-boundary-label">Cloud sync</span>
                <span className="cloud-boundary-value" data-testid="cloud-sync-status">
                  Cloud notebook syncing isn&apos;t available yet. Your notebooks remain on this
                  device.
                </span>
              </div>
            </div>

            {state.kind === 'authenticated' ? (
              <section className="cloud-profile" aria-label="Verified cloud profile">
                <div className="cloud-profile-row">
                  <div className="cloud-avatar" aria-hidden="true">
                    {profileInitial(state.user.displayName, state.user.email)}
                  </div>
                  <div className="cloud-profile-copy">
                    <div className="cloud-profile-head">
                      <strong>{state.user.displayName ?? state.user.email ?? 'Google account'}</strong>
                      <span className="cloud-provider-badge">Google</span>
                    </div>
                    {state.user.email ? (
                      <p className="cloud-profile-email">{state.user.email}</p>
                    ) : null}
                    <p className="cloud-profile-verified">Verified session active</p>
                  </div>
                </div>
                <div className="cloud-profile-cta">
                  <button
                    type="button"
                    className="cloud-secondary-btn"
                    onClick={() => setActiveTab('notebooks')}
                  >
                    Manage cloud notebooks →
                  </button>
                </div>
              </section>
            ) : null}

            {state.kind === 'unavailable' ||
            state.kind === 'storage_error' ||
            (state.kind === 'signed_out' && state.sessionExpired) ? (
              <p className="cloud-alert" role="alert" data-testid="cloud-account-alert">
                {state.message}
              </p>
            ) : (
              <p className="cloud-status-note" aria-live="polite" data-testid="cloud-account-status">
                {state.kind === 'checking'
                  ? 'Checking your cloud account connection…'
                  : state.kind === 'authenticating'
                    ? 'Redirecting to Google sign-in…'
                    : state.kind === 'signing_out'
                      ? 'Signing out and clearing cloud session…'
                      : state.kind === 'unconfigured' || state.kind === 'signed_out'
                        ? state.message
                        : state.kind === 'authenticated'
                          ? 'Your Google account is connected. Local notebooks are never uploaded automatically.'
                          : 'Local guest mode is active. Check connection to sign in with Google.'}
              </p>
            )}

            <details className="cloud-details">
              <summary>Technical details</summary>
              <dl className="cloud-meta">
                <dt>Cloud API</dt>
                <dd data-testid="cloud-api-status">
                  {state.kind === 'guest'
                    ? 'Not checked'
                    : state.kind === 'checking'
                      ? 'Checking…'
                      : state.kind === 'unavailable'
                        ? 'Unavailable'
                        : state.kind === 'unconfigured'
                          ? 'Reachable (sign-in not configured)'
                          : state.kind === 'storage_error'
                            ? 'Reachable (storage unavailable)'
                            : 'Available'}
                </dd>
                {healthSummary ? (
                  <>
                    <dt>API / Protocol</dt>
                    <dd>
                      <code>
                        {healthSummary.apiVersion} · protocol v{healthSummary.protocolVersion}
                      </code>
                    </dd>
                  </>
                ) : null}
                {state.kind === 'authenticated' ? (
                  <>
                    <dt>User ID</dt>
                    <dd>
                      <code>{state.user.id}</code>
                    </dd>
                    <dt>Session expires</dt>
                    <dd>{formatTimestamp(state.expiresAt)}</dd>
                  </>
                ) : null}
              </dl>
            </details>

            <div className="cloud-actions">
              {state.kind === 'authenticated' ? (
                <button type="button" disabled={busy} onClick={handleSignOut}>
                  Sign out
                </button>
              ) : (
                <button
                  type="button"
                  className={canSignIn ? 'cloud-primary-btn' : undefined}
                  disabled={busy || !canSignIn}
                  onClick={() => {
                    if (state.kind !== 'signed_out') return;
                    authEpoch.current += 1;
                    setState({ kind: 'authenticating', health: state.health });
                    window.location.assign(buildGoogleSignInUrl(apiBaseUrl, window.location.origin));
                  }}
                >
                  {state.kind === 'signed_out' && state.sessionExpired
                    ? 'Sign in with Google again'
                    : 'Sign in with Google'}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void refreshStatus(state.kind === 'authenticated')}
              >
                {state.kind === 'unavailable' || state.kind === 'storage_error'
                  ? 'Retry connection'
                  : 'Check status'}
              </button>
              <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>
                Close account
              </button>
            </div>
          </div>
        ) : (
          <div
            id="cloud-panel-notebooks"
            role="tabpanel"
            aria-labelledby="cloud-tab-notebooks"
            className="cloud-tabpanel"
          >
            <p className="cloud-nb-explainer">
              <strong>Cloud metadata records only.</strong> These records belong to your Google
              account and store title and ownership details. Local notebooks in your sidebar remain
              separate on this device and are never uploaded automatically.
            </p>

            {state.kind !== 'authenticated' ? (
              <div className="cloud-nb-signedout">
                <p>
                  {state.kind === 'unavailable' || state.kind === 'storage_error'
                    ? state.message
                    : 'Sign in with Google on the Account tab to view or create cloud notebook metadata records. Your local notebooks continue working offline.'}
                </p>
                <div className="cloud-actions">
                  {state.kind === 'signed_out' ? (
                    <button
                      type="button"
                      className="cloud-primary-btn"
                      onClick={() => {
                        authEpoch.current += 1;
                        setState({ kind: 'authenticating', health: state.health });
                        window.location.assign(
                          buildGoogleSignInUrl(apiBaseUrl, window.location.origin),
                        );
                      }}
                    >
                      Sign in with Google
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void refreshStatus(false)}
                  >
                    {state.kind === 'unavailable' ? 'Retry connection' : 'Check status'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <form
                  className="cloud-nb-create"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleCreateSubmit(false);
                  }}
                >
                  <label htmlFor="cloud-nb-title-input" className="cloud-nb-label">
                    New cloud notebook record
                  </label>
                  <div className="cloud-nb-create-row">
                    <input
                      id="cloud-nb-title-input"
                      type="text"
                      maxLength={200}
                      placeholder="e.g., Spectral Sequence Notes"
                      disabled={creatingNotebook}
                      value={createTitle}
                      onChange={(e) => {
                        setCreateTitle(e.target.value);
                        if (pendingCreateKey) setPendingCreateKey(null);
                        if (createError) setCreateError(null);
                      }}
                    />
                    <button
                      type="submit"
                      className="cloud-primary-btn"
                      disabled={creatingNotebook || !createTitle.trim()}
                    >
                      {creatingNotebook ? 'Creating…' : 'Create record'}
                    </button>
                  </div>
                  <p className="cloud-nb-hint">
                    Creates an empty metadata-only record owned by your Google account. No local
                    cells are uploaded.
                  </p>
                  {createError ? (
                    <div className="cloud-alert" role="alert">
                      <span>{createError.message}</span>
                      {pendingCreateKey &&
                      (createError.kind === 'unavailable' || createError.kind === 'timeout') ? (
                        <button
                          type="button"
                          className="cloud-inline-retry"
                          disabled={creatingNotebook}
                          onClick={() => void handleCreateSubmit(true)}
                        >
                          Retry safely
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </form>

                <div className="cloud-nb-toolbar">
                  <span className="cloud-nb-summary" aria-live="polite">
                    {loadingNotebooks
                      ? 'Loading cloud notebook records…'
                      : hasLoadedNotebooks
                        ? `${notebooks.length} accessible ${notebooks.length === 1 ? 'record' : 'records'}`
                        : 'Cloud notebook records have not been loaded yet.'}
                  </span>
                  <button
                    type="button"
                    disabled={loadingNotebooks}
                    onClick={() => void handleLoadNotebooks(null)}
                  >
                    {hasLoadedNotebooks ? 'Refresh list' : 'Load cloud notebooks'}
                  </button>
                </div>

                {notebooksNotice ? (
                  <p className="cloud-notice" aria-live="polite" data-testid="cloud-nb-notice">
                    {notebooksNotice}
                  </p>
                ) : null}

                {notebooksError ? (
                  <div className="cloud-alert" role="alert">
                    <span>{notebooksError.message}</span>
                    <button
                      type="button"
                      className="cloud-inline-retry"
                      disabled={loadingNotebooks}
                      onClick={() => void handleLoadNotebooks(null)}
                    >
                      Try again
                    </button>
                  </div>
                ) : null}

                {hasLoadedNotebooks && notebooks.length === 0 && !loadingNotebooks ? (
                  <p className="cloud-nb-empty">
                    No cloud notebook records yet. Create an empty record above, or keep working
                    offline with your local notebooks.
                  </p>
                ) : null}

                {notebooks.length > 0 ? (
                  <ul className="cloud-nb-list" aria-label="Accessible cloud notebook records">
                    {notebooks.map((item) => {
                      const isRenaming = renamingId === item.id;
                      const isDeleting = deletingId === item.id;
                      return (
                        <li key={item.id} className="cloud-nb-card">
                          <div className="cloud-nb-card-head">
                            <strong className="cloud-nb-title">{item.title}</strong>
                            <div className="cloud-nb-badges">
                              <span className={`cloud-role-badge role-${item.accessRole}`}>
                                {formatRoleLabel(item.accessRole)}
                              </span>
                              <span className="cloud-meta-badge">Metadata only</span>
                            </div>
                          </div>

                          <p className="cloud-nb-timestamps">
                            Updated {formatTimestamp(item.updatedAt)} · Created{' '}
                            {formatTimestamp(item.createdAt)} · Rev {item.metadataRevision}
                          </p>
                          <p className="cloud-nb-sync-note">
                            Document content isn&apos;t synced yet — this record stores title and
                            ownership metadata only.
                          </p>

                          {isRenaming ? (
                            <form
                              className="cloud-nb-rename"
                              onSubmit={(event) => {
                                event.preventDefault();
                                void submitRename(item.id);
                              }}
                            >
                              <label htmlFor={`rename-${item.id}`} className="cloud-sr-only">
                                New title for {item.title}
                              </label>
                              <input
                                ref={renameInputRef}
                                id={`rename-${item.id}`}
                                type="text"
                                maxLength={200}
                                disabled={renamingBusy}
                                value={renameDraft}
                                onChange={(e) => {
                                  setRenameDraft(e.target.value);
                                  if (renameError) setRenameError(null);
                                }}
                              />
                              <div className="cloud-nb-inline-actions">
                                <button
                                  type="submit"
                                  className="cloud-primary-btn"
                                  disabled={renamingBusy || !renameDraft.trim()}
                                >
                                  {renamingBusy ? 'Saving…' : 'Save name'}
                                </button>
                                <button
                                  type="button"
                                  disabled={renamingBusy}
                                  onClick={() => {
                                    setRenamingId(null);
                                    setRenameError(null);
                                    setRenameConflict(null);
                                  }}
                                >
                                  Cancel
                                </button>
                              </div>
                              {renameError ? (
                                <div className="cloud-alert" role="alert">
                                  <span>{renameError.message}</span>
                                  {renameConflict ? (
                                    <div className="cloud-conflict-actions">
                                      <small>
                                        Latest on server: &ldquo;{renameConflict.currentTitle}&rdquo;
                                        (rev {renameConflict.currentMetadataRevision})
                                      </small>
                                      <button
                                        type="button"
                                        className="cloud-inline-retry"
                                        disabled={renamingBusy}
                                        onClick={() =>
                                          void submitRename(
                                            item.id,
                                            renameConflict.currentMetadataRevision,
                                          )
                                        }
                                      >
                                        Apply my title on rev {renameConflict.currentMetadataRevision}
                                      </button>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </form>
                          ) : isDeleting ? (
                            <div
                              className="cloud-nb-delete-confirm"
                              role="region"
                              aria-label={`Confirm deletion of ${item.title}`}
                            >
                              <p>
                                <strong>Remove &ldquo;{item.title}&rdquo; from cloud records?</strong>
                              </p>
                              <p className="cloud-nb-delete-note">
                                This removes only this cloud metadata record from your Google
                                account. Local notebooks stored on this device will not be affected.
                              </p>
                              {deleteError ? (
                                <p className="cloud-alert" role="alert">
                                  {deleteError.message}
                                </p>
                              ) : null}
                              <div className="cloud-nb-inline-actions">
                                <button
                                  ref={cancelDeleteRef}
                                  type="button"
                                  disabled={deletingBusy}
                                  onClick={() => {
                                    setDeletingId(null);
                                    setDeleteError(null);
                                  }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="cloud-danger-btn"
                                  disabled={deletingBusy}
                                  onClick={() => void confirmDelete(item)}
                                >
                                  {deletingBusy ? 'Removing…' : 'Delete cloud record'}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="cloud-nb-card-actions">
                              {item.isOwner ? (
                                <>
                                  <button type="button" onClick={() => startRename(item)}>
                                    Rename
                                  </button>
                                  <button
                                    type="button"
                                    className="cloud-danger-ghost"
                                    onClick={() => startDelete(item)}
                                  >
                                    Delete
                                  </button>
                                </>
                              ) : (
                                <span className="cloud-readonly-note">
                                  Read-only metadata · Only the owner can rename or delete
                                </span>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}

                {hasMore && nextCursor ? (
                  <div className="cloud-nb-more">
                    <button
                      type="button"
                      disabled={loadingNotebooks}
                      onClick={() => void handleLoadNotebooks(nextCursor)}
                    >
                      {loadingNotebooks ? 'Loading…' : 'Load more records'}
                    </button>
                  </div>
                ) : null}
              </>
            )}

            <div className="cloud-actions cloud-footer-actions">
              <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>
                Close account
              </button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
