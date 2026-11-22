import {
  ArrowRight,
  BookOpen,
  Cloud,
  Download,
  KeyRound,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
  User,
  Users,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertBanner,
  Avatar,
  Badge,
  Button,
  DialogHeader,
  Disclosure,
  EmptyState,
  GoogleSignInButton,
  SigmathBrandMark,
  Spinner,
  StatusDot,
} from '../components/ui';
import { CloudHydrationPanel } from './CloudHydrationPanel';
import { CloudSharePanel } from './CloudSharePanel';
import {
  createSuccessFeedback,
  createUnavailableNotebookFeedback,
  formatCreateNotebookSuccessFeedback,
  formatInviteAcceptedFeedback,
  formatNotebookErrorFeedback,
  formatRenameNotebookSuccessFeedback,
  formatSharingErrorFeedback,
  type CloudFeedback,
} from './cloudFeedback';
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
  type CloudNotebookItem,
} from './cloudNotebooksClient';
import {
  acceptNotebookInvitation,
  extractInviteTokenFromLocationHash,
  hasInviteHashParam,
  parseInviteTokenInput,
} from './cloudSharingClient';
import './cloudWorkspace.css';

export type CloudDialogTab = 'account' | 'notebooks';

export interface CloudOpenRequest {
  readonly id: number;
  readonly tab: CloudDialogTab;
}

export interface CloudSignOutRequest {
  readonly id: number;
}

export interface CloudAccountControlsProps {
  readonly apiBaseUrl?: string;
  readonly openRequest?: CloudOpenRequest | null;
  readonly signOutRequest?: CloudSignOutRequest | null;
  readonly renderTrigger?: boolean;
  readonly onStateChange?: (state: CloudAccountState) => void;
  readonly onRefreshLibrary?: () => Promise<void>;
  readonly onOpenLocalNotebook?: (localNotebookId: string) => boolean | void;
}

const AUTH_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  cancelled: 'Google sign-in was cancelled. You remain in local guest mode.',
  expired: 'Your sign-in link expired. Please continue with Google again.',
  invalid_state: 'Sign-in could not be verified. Please try continuing with Google again.',
  verification_failed: 'Could not verify your Google identity. Please try again.',
  storage_unavailable: 'Cloud account storage is temporarily unavailable. Your local notebooks are unaffected.',
  unconfigured: "Cloud sign-in isn't configured on this server yet.",
});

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
  signOutRequest = null,
  renderTrigger = true,
  onStateChange,
  onRefreshLibrary,
  onOpenLocalNotebook,
}: CloudAccountControlsProps = {}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const accountTabRef = useRef<HTMLButtonElement>(null);
  const notebooksTabRef = useRef<HTMLButtonElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);

  const authEpoch = useRef(0);

  const [activeTab, setActiveTab] = useState<CloudDialogTab>('account');
  const [state, setState] = useState<CloudAccountState>({ kind: 'guest' });
  const [authCallbackNotice, setAuthCallbackNotice] = useState<string | null>(null);

  const [notebooks, setNotebooks] = useState<readonly CloudNotebookItem[]>([]);
  const [hasLoadedNotebooks, setHasLoadedNotebooks] = useState(false);
  const [loadingNotebooks, setLoadingNotebooks] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [notebooksFeedback, setNotebooksFeedback] = useState<CloudFeedback | null>(null);

  const [createTitle, setCreateTitle] = useState('');
  const [pendingCreateKey, setPendingCreateKey] = useState<string | null>(null);
  const [creatingNotebook, setCreatingNotebook] = useState(false);
  const [createFeedback, setCreateFeedback] = useState<CloudFeedback | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameExpectedRev, setRenameExpectedRev] = useState<number>(1);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [renameFeedback, setRenameFeedback] = useState<CloudFeedback | null>(null);
  const [renameConflict, setRenameConflict] = useState<CloudNotebookConflictInfo | null>(null);

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<CloudFeedback | null>(null);

  const [sharingNotebookId, setSharingNotebookId] = useState<string | null>(null);
  const [hydratingNotebook, setHydratingNotebook] = useState<CloudNotebookItem | null>(null);

  // Pending invite token held strictly in memory (never localStorage/query/OAuth URL).
  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(null);
  const [inviteSourceWasHash, setInviteSourceWasHash] = useState(false);
  const [inviteManualOpen, setInviteManualOpen] = useState(false);
  const [inviteDraft, setInviteDraft] = useState('');
  const [acceptingInvite, setAcceptingInvite] = useState(false);
  const [inviteAcceptFeedback, setInviteAcceptFeedback] = useState<CloudFeedback | null>(null);

  function clearCloudNotebookState(options: { preservePendingInvite?: boolean } = {}) {
    setNotebooks([]);
    setHasLoadedNotebooks(false);
    setLoadingNotebooks(false);
    setNextCursor(null);
    setHasMore(false);
    setNotebooksFeedback(null);
    setCreateTitle('');
    setPendingCreateKey(null);
    setCreatingNotebook(false);
    setCreateFeedback(null);
    setRenamingId(null);
    setRenameDraft('');
    setRenameExpectedRev(1);
    setRenamingBusy(false);
    setRenameFeedback(null);
    setRenameConflict(null);
    setDeletingId(null);
    setDeletingBusy(false);
    setDeleteFeedback(null);
    setSharingNotebookId(null);
    setHydratingNotebook(null);
    setInviteManualOpen(false);
    setInviteDraft('');
    setAcceptingInvite(false);
    setInviteAcceptFeedback(null);
    if (!options.preservePendingInvite) {
      setPendingInviteToken(null);
      setInviteSourceWasHash(false);
    }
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

  async function refreshStatus(
    previouslyAuthenticated = false,
    options: { preservePendingInvite?: boolean } = {},
  ) {
    const seq = ++authEpoch.current;
    setState({ kind: 'checking' });
    const next = await checkCloudAccountStatus({
      apiBaseUrl,
      previouslyAuthenticated,
    });
    if (authEpoch.current !== seq) return;
    if (next.kind !== 'authenticated') {
      clearCloudNotebookState({ preservePendingInvite: options.preservePendingInvite });
    } else {
      setAuthCallbackNotice(null);
    }
    setState(next);
  }

  function openModal(tab: CloudDialogTab = 'account') {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setActiveTab(tab);
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
    }
    void refreshStatus(state.kind === 'authenticated', {
      preservePendingInvite: pendingInviteToken !== null,
    });
  }

  useEffect(() => {
    onStateChange?.(state);
  }, [state, onStateChange]);

  // Detect explicit Google OAuth return (?cloud_auth=...) OR private invite fragment (#invite=...).
  // Immediately clears `#invite=` from the URL bar so raw tokens never linger in history.
  // Ordinary offline guest page loads fire ZERO cloud network requests.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authStatus = params.get('cloud_auth');
    const authError = params.get('cloud_auth_error');
    const hasInviteHash = hasInviteHashParam(window.location.hash);
    const hashToken = extractInviteTokenFromLocationHash(window.location.hash);

    if (hasInviteHash) {
      const cleanedUrl = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', cleanedUrl);
      if (hashToken) {
        setPendingInviteToken(hashToken);
        setInviteSourceWasHash(true);
        setInviteAcceptFeedback(null);
      } else {
        setPendingInviteToken(null);
        setInviteSourceWasHash(false);
        setInviteManualOpen(true);
        setInviteAcceptFeedback(
          formatSharingErrorFeedback({
            kind: 'invalid_invitation',
            message: 'This invitation link or code is invalid or has expired.',
          }),
        );
      }
      setActiveTab('notebooks');
      if (dialog.current && !dialog.current.open) {
        dialog.current.showModal();
      }
      void refreshStatus(false, { preservePendingInvite: hashToken !== null });
      return;
    }

    if (authStatus === 'completed' || authError) {
      params.delete('cloud_auth');
      params.delete('cloud_auth_error');
      const nextSearch = params.toString();
      const cleanedUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', cleanedUrl);
      if (authError && AUTH_ERROR_MESSAGES[authError]) {
        setAuthCallbackNotice(AUTH_ERROR_MESSAGES[authError]);
      }
      setActiveTab('account');
      if (dialog.current && !dialog.current.open) {
        dialog.current.showModal();
      }
      void refreshStatus(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function handleHashChange() {
      if (!hasInviteHashParam(window.location.hash)) return;
      const hashToken = extractInviteTokenFromLocationHash(window.location.hash);
      const cleanedUrl = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', cleanedUrl);
      setSharingNotebookId(null);
    setHydratingNotebook(null);
      if (hashToken) {
        setPendingInviteToken(hashToken);
        setInviteSourceWasHash(true);
        setInviteAcceptFeedback(null);
      } else {
        setPendingInviteToken(null);
        setInviteSourceWasHash(false);
        setInviteManualOpen(true);
        setInviteAcceptFeedback(
          formatSharingErrorFeedback({
            kind: 'invalid_invitation',
            message: 'This invitation link or code is invalid or has expired.',
          }),
        );
      }
      setActiveTab('notebooks');
      if (dialog.current && !dialog.current.open) {
        dialog.current.showModal();
      }
      void refreshStatus(state.kind === 'authenticated', {
        preservePendingInvite: hashToken !== null,
      });
    }
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.kind]);

  const lastOpenId = useRef<number>(0);
  useEffect(() => {
    if (openRequest && openRequest.id !== lastOpenId.current) {
      lastOpenId.current = openRequest.id;
      openModal(openRequest.tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  const lastSignOutId = useRef<number>(0);
  useEffect(() => {
    if (signOutRequest && signOutRequest.id !== lastSignOutId.current) {
      lastSignOutId.current = signOutRequest.id;
      handleSignOut();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signOutRequest]);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  useEffect(() => {
    if (deletingId) {
      cancelDeleteRef.current?.focus();
    }
  }, [deletingId]);

  async function handleLoadNotebooks(
    cursorToLoad: string | null = null,
    options: { readonly preserveFeedback?: CloudFeedback | null } = {},
  ) {
    if (state.kind !== 'authenticated' || loadingNotebooks) return;
    const seq = authEpoch.current;
    setLoadingNotebooks(true);
    if (options.preserveFeedback !== undefined) {
      setNotebooksFeedback(options.preserveFeedback);
    } else if (!cursorToLoad) {
      setNotebooksFeedback(null);
    }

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
      setNotebooksFeedback(formatNotebookErrorFeedback(result.error));
      return;
    }

    setHasLoadedNotebooks(true);
    setNotebooks((prev) =>
      cursorToLoad ? mergeUniqueNotebooks(prev, result.notebooks) : result.notebooks,
    );
    setNextCursor(result.nextCursor);
    setHasMore(result.hasMore);
  }

  function handleNotebookUnavailable(goneId: string) {
    setSharingNotebookId(null);
    setHydratingNotebook(null);
    setRenamingId((prev) => (prev === goneId ? null : prev));
    setDeletingId((prev) => (prev === goneId ? null : prev));
    setRenameFeedback(null);
    setRenameConflict(null);
    setDeleteFeedback(null);
    setNotebooks((prev) => prev.filter((item) => item.id !== goneId));
    const safeFeedback = createUnavailableNotebookFeedback();
    setNotebooksFeedback(safeFeedback);
    void handleLoadNotebooks(null, { preserveFeedback: safeFeedback });
  }

  async function handleCreateSubmit(reuseExistingKey = false) {
    if (state.kind !== 'authenticated' || creatingNotebook) return;
    const trimmed = createTitle.trim();
    if (!trimmed) {
      setCreateFeedback(
        formatNotebookErrorFeedback({
          kind: 'validation',
          message: 'Enter a title for the new cloud notebook record.',
        }),
      );
      return;
    }
    const seq = authEpoch.current;
    const idempotencyKey =
      reuseExistingKey && pendingCreateKey ? pendingCreateKey : crypto.randomUUID();
    setPendingCreateKey(idempotencyKey);
    setCreatingNotebook(true);
    setCreateFeedback(null);
    setNotebooksFeedback(null);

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
      setCreateFeedback(formatNotebookErrorFeedback(result.error));
      return;
    }

    setCreateTitle('');
    setPendingCreateKey(null);
    setCreateFeedback(null);
    setHasLoadedNotebooks(true);
    setNotebooks((prev) => [
      result.notebook,
      ...prev.filter((item) => item.id !== result.notebook.id),
    ]);
    setNotebooksFeedback(
      formatCreateNotebookSuccessFeedback(trimmed, result.notebook.title, result.created),
    );
  }

  function startRename(item: CloudNotebookItem) {
    setDeletingId(null);
    setDeleteFeedback(null);
    setRenamingId(item.id);
    setRenameDraft(item.title);
    setRenameExpectedRev(item.metadataRevision);
    setRenameFeedback(null);
    setRenameConflict(null);
    setNotebooksFeedback(null);
  }

  async function submitRename(notebookId: string, overrideRevision?: number) {
    if (state.kind !== 'authenticated' || renamingBusy) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameFeedback(
        formatNotebookErrorFeedback({
          kind: 'validation',
          message: 'Notebook title cannot be empty.',
        }),
      );
      return;
    }
    const seq = authEpoch.current;
    const expectedRevision = overrideRevision ?? renameExpectedRev;
    setRenamingBusy(true);
    setRenameFeedback(null);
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
        handleNotebookUnavailable(notebookId);
        return;
      }
      setRenameFeedback(formatNotebookErrorFeedback(result.error));
      return;
    }

    setNotebooks((prev) =>
      prev.map((item) => (item.id === notebookId ? result.notebook : item)),
    );
    setRenamingId(null);
    setRenameDraft('');
    setRenameFeedback(null);
    setRenameConflict(null);
    setNotebooksFeedback(formatRenameNotebookSuccessFeedback(trimmed, result.notebook.title));
  }

  function startDelete(item: CloudNotebookItem) {
    setRenamingId(null);
    setRenameFeedback(null);
    setRenameConflict(null);
    setDeletingId(item.id);
    setDeleteFeedback(null);
    setNotebooksFeedback(null);
  }

  async function confirmDelete(item: CloudNotebookItem) {
    if (state.kind !== 'authenticated' || deletingBusy) return;
    const seq = authEpoch.current;
    setDeletingBusy(true);
    setDeleteFeedback(null);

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
        handleNotebookUnavailable(item.id);
        return;
      }
      setDeleteFeedback(formatNotebookErrorFeedback(result.error));
      return;
    }

    setNotebooks((prev) => prev.filter((n) => n.id !== item.id));
    setDeletingId(null);
    setDeleteFeedback(null);
    setNotebooksFeedback(
      createSuccessFeedback(`Removed "${item.title}". Local notebooks remain unchanged.`),
    );
  }

  function handleSignOut() {
    if (state.kind !== 'authenticated') return;
    const { health, user } = state;
    const seq = ++authEpoch.current;
    clearCloudNotebookState();
    setAuthCallbackNotice(null);
    setState({ kind: 'signing_out', health, user });
    setActiveTab('account');

    void signOutCloudAccount({ apiBaseUrl, health }).then((next) => {
      if (authEpoch.current === seq) {
        setState(next);
      }
    });
  }

  function handlePrepareManualInvite() {
    const parsed = parseInviteTokenInput(inviteDraft);
    if (!parsed) {
      setInviteAcceptFeedback(
        formatSharingErrorFeedback({
          kind: 'validation',
          message: 'Paste a valid invite link (#invite=…) or invite code.',
        }),
      );
      return;
    }
    setInviteAcceptFeedback(null);
    setPendingInviteToken(parsed);
    setInviteSourceWasHash(false);
    setInviteDraft('');
    setInviteManualOpen(false);
  }

  async function handleConfirmAcceptInvite() {
    if (state.kind !== 'authenticated' || !pendingInviteToken || acceptingInvite) return;
    const seq = authEpoch.current;
    setAcceptingInvite(true);
    setInviteAcceptFeedback(null);
    setNotebooksFeedback(null);

    const result = await acceptNotebookInvitation({
      apiBaseUrl,
      token: pendingInviteToken,
    });
    if (authEpoch.current !== seq) return;
    setAcceptingInvite(false);

    if (!result.ok) {
      if (result.error.kind === 'unauthenticated') {
        handleSessionExpiredDuringNotebookOp(result.error.message);
        return;
      }
      setInviteAcceptFeedback(formatSharingErrorFeedback(result.error));
      return;
    }

    setPendingInviteToken(null);
    setInviteSourceWasHash(false);
    setInviteAcceptFeedback(null);
    setHasLoadedNotebooks(true);
    setNotebooks((prev) => [
      result.notebook,
      ...prev.filter((item) => item.id !== result.notebook.id),
    ]);
    setNotebooksFeedback(formatInviteAcceptedFeedback(result.notebook.title, result.role));
  }

  function dismissPendingInvite() {
    setPendingInviteToken(null);
    setInviteSourceWasHash(false);
    setInviteAcceptFeedback(null);
  }

  function openSharePanel(item: CloudNotebookItem) {
    setRenamingId(null);
    setDeletingId(null);
    setNotebooksFeedback(null);
    setSharingNotebookId(item.id);
  }

  function startGoogleSignIn() {
    if (state.kind !== 'signed_out') return;
    authEpoch.current += 1;
    setAuthCallbackNotice(null);
    // Security invariant: drop any in-memory invite token before leaving for Google OAuth
    // and never attach invite tokens to the OAuth redirect URL.
    setPendingInviteToken(null);
    setInviteSourceWasHash(false);
    setState({ kind: 'authenticating', health: state.health });
    window.location.assign(buildGoogleSignInUrl(apiBaseUrl, window.location.origin));
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (
      event.key === 'ArrowRight' ||
      event.key === 'ArrowLeft' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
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
  const sharingNotebook = sharingNotebookId
    ? notebooks.find((n) => n.id === sharingNotebookId) ?? null
    : null;
  const ownedNotebooks = notebooks.filter((n) => n.isOwner);
  const sharedNotebooks = notebooks.filter((n) => !n.isOwner);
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
      {renderTrigger && (
        <>
          <span className="topbar-actions-divider" aria-hidden="true" />
          <button
            ref={triggerRef}
            type="button"
            className={`cloud-account-toggle topbar-tool-btn ${isSignedIn ? 'is-signed-in' : ''}`}
            aria-haspopup="dialog"
            aria-label={triggerAriaLabel(state)}
            onClick={() => openModal('account')}
          >
            {isSignedIn ? (
              <StatusDot tone="success" />
            ) : (
              <User size={14} className="topbar-btn-icon" aria-hidden="true" />
            )}
            <span className="cloud-toggle-full">Account</span>
            <span className="cloud-toggle-compact" aria-hidden="true">
              Cloud
            </span>
          </button>
        </>
      )}

      <dialog
        className="ds-dialog cloud-account"
        ref={dialog}
        aria-labelledby="cloud-account-heading"
        onCancel={(event) => {
          // If a Radix Select listbox popup is currently open inside this top-layer dialog,
          // let Escape dismiss ONLY the dropdown menu (restoring trigger focus) rather than
          // closing the entire Cloud Account dialog.
          if (dialog.current?.querySelector('[role="listbox"]')) {
            event.preventDefault();
          }
        }}
        onClose={() => {
          const opener = openerRef.current;
          openerRef.current = null;
          if (opener && opener.isConnected) {
            opener.focus();
          } else {
            triggerRef.current?.focus();
          }
        }}
      >
        <DialogHeader
          headingId="cloud-account-heading"
          title="Cloud account"
          subtitle="Sigmath Notebook — Google sign-in and cloud notebook records."
          icon={<SigmathBrandMark size={24} />}
          closeLabel="Close cloud account"
          closeDisabled={busy}
          onClose={() => dialog.current?.close()}
        />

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
            <User size={13} aria-hidden="true" />
            <span>Account</span>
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
            <Cloud size={13} aria-hidden="true" />
            <span>Cloud notebooks</span>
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
            {authCallbackNotice ? (
              <AlertBanner tone="warning" role="alert">
                {authCallbackNotice}
              </AlertBanner>
            ) : null}

            {state.kind === 'authenticated' ? (
              <section className="cloud-profile" aria-label="Verified cloud profile">
                <div className="cloud-profile-row">
                  <Avatar
                    name={state.user.displayName}
                    email={state.user.email}
                    src={state.user.avatarUrl}
                  />
                  <div className="cloud-profile-copy">
                    <div className="cloud-profile-head">
                      <strong>{state.user.displayName ?? state.user.email ?? 'Google account'}</strong>
                      <Badge tone="success">Google</Badge>
                    </div>
                    {state.user.email ? (
                      <p className="cloud-profile-email">{state.user.email}</p>
                    ) : null}
                    <p className="cloud-profile-verified" data-testid="cloud-workspace-mode">
                      Verified session · Local notebooks stay offline
                    </p>
                  </div>
                </div>
                <div className="cloud-profile-cta">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setActiveTab('notebooks')}
                  >
                    <span>Manage cloud notebooks</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </Button>
                </div>
              </section>
            ) : (
              <section className="cloud-signin-card" aria-label="Sign in with Google">
                <div className="cloud-signin-head">
                  <span className="cloud-workspace-pill" data-testid="cloud-workspace-mode">
                    <StatusDot tone={state.kind === 'checking' ? 'warning' : 'neutral'} />
                    {state.kind === 'checking'
                      ? 'Checking cloud status…'
                      : 'Local guest mode (offline-first)'}
                  </span>
                </div>
                <p className="cloud-signin-desc">
                  Sign in with Google to manage cloud notebook records. Your local notebooks stay on
                  this device and are never uploaded automatically.
                </p>
                <GoogleSignInButton
                  fullWidth
                  loading={state.kind === 'authenticating'}
                  disabled={busy || !canSignIn}
                  label={
                    state.kind === 'authenticating'
                      ? 'Redirecting to Google…'
                      : state.kind === 'signed_out' && state.sessionExpired
                        ? 'Continue with Google again'
                        : 'Continue with Google'
                  }
                  onClick={startGoogleSignIn}
                />
              </section>
            )}

            <div className="cloud-sync-strip" data-testid="cloud-sync-status">
              <Cloud size={14} aria-hidden="true" />
              <span>
                Cloud notebook syncing isn&apos;t available yet. Your notebooks remain on this
                device.
              </span>
            </div>

            {state.kind === 'unavailable' ||
            state.kind === 'storage_error' ||
            (state.kind === 'signed_out' && state.sessionExpired) ? (
              <AlertBanner tone="error" role="alert" testId="cloud-account-alert">
                {state.message}
              </AlertBanner>
            ) : state.kind === 'checking' || state.kind === 'signing_out' ? (
              <p className="cloud-status-note cloud-status-inline" aria-live="polite" data-testid="cloud-account-status">
                <Spinner size={13} />
                <span>
                  {state.kind === 'checking'
                    ? 'Checking cloud connection…'
                    : 'Signing out and clearing cloud session…'}
                </span>
              </p>
            ) : state.kind === 'unconfigured' ||
              (state.kind === 'signed_out' &&
                !state.sessionExpired &&
                state.message.startsWith('Signed out')) ? (
              <p className="cloud-status-note" aria-live="polite" data-testid="cloud-account-status">
                {state.message}
              </p>
            ) : null}

            <Disclosure summary="Technical details">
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
            </Disclosure>

            <div className="ds-dialog-footer cloud-dialog-footer">
              <div className="cloud-footer-left">
                {state.kind === 'authenticated' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    leadingIcon={<LogOut size={13} aria-hidden="true" />}
                    onClick={handleSignOut}
                  >
                    Sign out
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
                  onClick={() => void refreshStatus(state.kind === 'authenticated')}
                >
                  {state.kind === 'unavailable' || state.kind === 'storage_error'
                    ? 'Retry connection'
                    : 'Check status'}
                </Button>
              </div>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => dialog.current?.close()}>
                Close account
              </Button>
            </div>
          </div>
        ) : (
          <div
            id="cloud-panel-notebooks"
            role="tabpanel"
            aria-labelledby="cloud-tab-notebooks"
            className="cloud-tabpanel"
          >
            {pendingInviteToken ? (
              <section
                className="cloud-invite-accept-card"
                aria-label="Private notebook invitation"
                data-testid="cloud-invite-accept-card"
              >
                <div className="cloud-fresh-invite-head">
                  <strong>Accept private notebook invitation</strong>
                  <Badge tone="accent">Metadata access</Badge>
                </div>
                {state.kind === 'authenticated' ? (
                  <>
                    <p className="cloud-share-subcopy">
                      Accepting grants your Google account access to this shared cloud notebook
                      record. Local notebooks on this device stay separate and are never uploaded or
                      auto-executed.
                    </p>
                    {inviteAcceptFeedback ? (
                      <AlertBanner
                        tone={inviteAcceptFeedback.tone}
                        role={inviteAcceptFeedback.liveRegion}
                        testId="cloud-invite-accept-error"
                      >
                        {inviteAcceptFeedback.message}
                      </AlertBanner>
                    ) : null}
                    <div className="cloud-nb-inline-actions">
                      <Button
                        size="sm"
                        variant="primary"
                        loading={acceptingInvite}
                        disabled={acceptingInvite}
                        onClick={() => void handleConfirmAcceptInvite()}
                      >
                        {acceptingInvite ? 'Accepting…' : 'Accept invitation'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={acceptingInvite}
                        onClick={dismissPendingInvite}
                      >
                        Dismiss
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="cloud-share-subcopy">
                      {inviteSourceWasHash
                        ? 'Sign in with Google to accept this invitation. For security, the invite link is removed from the address bar and never sent to Google—open or paste it again after signing in.'
                        : 'Sign in with Google to accept this invitation.'}
                    </p>
                    <div className="cloud-nb-inline-actions">
                      {state.kind === 'signed_out' ? (
                        <GoogleSignInButton
                          label="Continue with Google"
                          onClick={startGoogleSignIn}
                        />
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={dismissPendingInvite}>
                        Dismiss
                      </Button>
                    </div>
                  </>
                )}
              </section>
            ) : null}

            {state.kind !== 'authenticated' ? (
              <EmptyState
                icon={<Cloud size={20} aria-hidden="true" />}
                title="Sign in to view cloud notebook records"
                description={
                  state.kind === 'unavailable' || state.kind === 'storage_error'
                    ? state.message
                    : 'Cloud records store title, ownership, and sharing roles only. Local notebooks remain on this device.'
                }
                action={
                  <div className="cloud-actions">
                    {state.kind === 'signed_out' ? (
                      <GoogleSignInButton label="Continue with Google" onClick={startGoogleSignIn} />
                    ) : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
                      onClick={() =>
                        void refreshStatus(false, {
                          preservePendingInvite: pendingInviteToken !== null,
                        })
                      }
                    >
                      {state.kind === 'unavailable' ? 'Retry connection' : 'Check status'}
                    </Button>
                  </div>
                }
              />
            ) : hydratingNotebook ? (
              <CloudHydrationPanel
                apiBaseUrl={apiBaseUrl}
                notebook={hydratingNotebook}
                onBack={() => {
                  setHydratingNotebook(null);
                  setNotebooksFeedback(null);
                }}
                onSessionExpired={handleSessionExpiredDuringNotebookOp}
                onNotebookRevoked={(revokedId) => {
                  setNotebooks((prev) => prev.filter((item) => item.id !== revokedId));
                }}
                onImportedLocalNotebook={async () => {
                  await onRefreshLibrary?.();
                }}
                onOpenLocalNotebook={(localNotebookId) => {
                  const navigated = onOpenLocalNotebook?.(localNotebookId);
                  if (navigated !== false) {
                    setHydratingNotebook(null);
                    dialog.current?.close();
                  }
                }}
              />
            ) : sharingNotebook ? (
              <CloudSharePanel
                apiBaseUrl={apiBaseUrl}
                notebook={sharingNotebook}
                portalContainer={dialog.current}
                onBack={() => {
                  setSharingNotebookId(null);
    setHydratingNotebook(null);
                  setNotebooksFeedback(null);
                }}
                onLeftNotebook={(leftId, leftTitle) => {
                  setSharingNotebookId(null);
    setHydratingNotebook(null);
                  setNotebooks((prev) => prev.filter((item) => item.id !== leftId));
                  setNotebooksFeedback(
                    createSuccessFeedback(
                      `Left "${leftTitle}". Local notebooks on this device are unaffected.`,
                    ),
                  );
                }}
                onNotebookGone={handleNotebookUnavailable}
                onSessionExpired={handleSessionExpiredDuringNotebookOp}
              />
            ) : (
              <>
                <p className="cloud-nb-explainer">
                  <strong>Metadata records only</strong> — manage your cloud notebooks and private
                  sharing. Local notebooks on this device stay separate and are never uploaded.
                </p>

                <form
                  className="cloud-nb-create"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleCreateSubmit(false);
                  }}
                >
                  <label htmlFor="cloud-nb-title-input" className="ds-label">
                    New cloud notebook record
                  </label>
                  <div className="cloud-nb-create-row">
                    <input
                      id="cloud-nb-title-input"
                      className="ds-input"
                      type="text"
                      maxLength={200}
                      placeholder="e.g., Spectral Sequence Notes"
                      disabled={creatingNotebook}
                      value={createTitle}
                      onChange={(e) => {
                        setCreateTitle(e.target.value);
                        if (pendingCreateKey) setPendingCreateKey(null);
                        if (createFeedback) setCreateFeedback(null);
                      }}
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      loading={creatingNotebook}
                      disabled={creatingNotebook || !createTitle.trim()}
                      leadingIcon={<Plus size={14} aria-hidden="true" />}
                    >
                      {creatingNotebook ? 'Creating…' : 'Create record'}
                    </Button>
                  </div>
                  {createFeedback ? (
                    <AlertBanner
                      tone={createFeedback.tone}
                      role={createFeedback.liveRegion}
                      action={
                        pendingCreateKey && createFeedback.retryable ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={creatingNotebook}
                            onClick={() => void handleCreateSubmit(true)}
                          >
                            Retry safely
                          </Button>
                        ) : null
                      }
                    >
                      {createFeedback.message}
                    </AlertBanner>
                  ) : null}
                </form>

                <div className="cloud-nb-toolbar">
                  <span className="cloud-nb-summary" aria-live="polite">
                    {loadingNotebooks
                      ? 'Loading cloud records…'
                      : hasLoadedNotebooks
                        ? `${notebooks.length} accessible ${notebooks.length === 1 ? 'record' : 'records'}`
                        : 'Not loaded yet'}
                  </span>
                  <div className="cloud-nb-toolbar-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      leadingIcon={<KeyRound size={12} aria-hidden="true" />}
                      onClick={() => {
                        setInviteManualOpen((prev) => !prev);
                        setInviteAcceptFeedback(null);
                      }}
                    >
                      Accept invite
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={loadingNotebooks}
                      loading={loadingNotebooks}
                      leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
                      onClick={() => void handleLoadNotebooks(null)}
                    >
                      {hasLoadedNotebooks ? 'Refresh list' : 'Load cloud notebooks'}
                    </Button>
                  </div>
                </div>

                {inviteManualOpen ? (
                  <form
                    className="cloud-nb-create"
                    onSubmit={(event) => {
                      event.preventDefault();
                      handlePrepareManualInvite();
                    }}
                  >
                    <label htmlFor="cloud-invite-code-input" className="ds-label">
                      Paste invite link or code
                    </label>
                    <div className="cloud-nb-create-row">
                      <input
                        id="cloud-invite-code-input"
                        className="ds-input cloud-mono-input"
                        type="text"
                        placeholder="Paste #invite=… link or invite code"
                        value={inviteDraft}
                        onChange={(e) => {
                          setInviteDraft(e.target.value);
                          if (inviteAcceptFeedback) setInviteAcceptFeedback(null);
                        }}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        disabled={!inviteDraft.trim()}
                      >
                        Review invite
                      </Button>
                    </div>
                    {inviteAcceptFeedback && !pendingInviteToken ? (
                      <AlertBanner
                        tone={inviteAcceptFeedback.tone}
                        role={inviteAcceptFeedback.liveRegion}
                      >
                        {inviteAcceptFeedback.message}
                      </AlertBanner>
                    ) : null}
                  </form>
                ) : null}

                {notebooksFeedback ? (
                  <AlertBanner
                    tone={notebooksFeedback.tone}
                    role={notebooksFeedback.liveRegion}
                    testId={
                      notebooksFeedback.liveRegion === 'alert'
                        ? 'cloud-nb-error'
                        : 'cloud-nb-notice'
                    }
                    action={
                      notebooksFeedback.retryable ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={loadingNotebooks}
                          onClick={() => void handleLoadNotebooks(null)}
                        >
                          Try again
                        </Button>
                      ) : null
                    }
                  >
                    {notebooksFeedback.message}
                  </AlertBanner>
                ) : null}

                {hasLoadedNotebooks && notebooks.length === 0 && !loadingNotebooks ? (
                  <EmptyState
                    icon={<BookOpen size={18} aria-hidden="true" />}
                    title="No cloud notebook records yet"
                    description="Create a metadata record above or accept a private invite link. Local notebooks remain on this device."
                  />
                ) : null}

                {notebooks.length > 0 ? (
                  <div className="cloud-nb-groups">
                    {ownedNotebooks.length > 0 ? (
                      <section className="cloud-nb-group" aria-label="My cloud notebooks">
                        <div className="cloud-nb-group-head">
                          <h3 className="cloud-nb-group-title">My cloud notebooks</h3>
                          <span className="cloud-nb-summary">{ownedNotebooks.length}</span>
                        </div>
                        <ul className="cloud-nb-list" aria-label="Owned cloud notebook records">
                          {ownedNotebooks.map((item) => {
                            const isRenaming = renamingId === item.id;
                            const isDeleting = deletingId === item.id;
                            return (
                              <li key={item.id} className="cloud-nb-card">
                                <div className="cloud-nb-card-head">
                                  <strong className="cloud-nb-title">{item.title}</strong>
                                  <div className="cloud-nb-badges">
                                    <Badge tone="success">Owner</Badge>
                                    <Badge>Metadata only</Badge>
                                  </div>
                                </div>

                                <p className="cloud-nb-timestamps">
                                  Updated {formatTimestamp(item.updatedAt)} · Rev{' '}
                                  {item.metadataRevision}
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
                                      className="ds-input"
                                      type="text"
                                      maxLength={200}
                                      disabled={renamingBusy}
                                      value={renameDraft}
                                      onChange={(e) => {
                                        setRenameDraft(e.target.value);
                                        if (renameFeedback) setRenameFeedback(null);
                                      }}
                                    />
                                    <div className="cloud-nb-inline-actions">
                                      <Button
                                        type="submit"
                                        size="sm"
                                        variant="primary"
                                        loading={renamingBusy}
                                        disabled={renamingBusy || !renameDraft.trim()}
                                      >
                                        {renamingBusy ? 'Saving…' : 'Save name'}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={renamingBusy}
                                        onClick={() => {
                                          setRenamingId(null);
                                          setRenameFeedback(null);
                                          setRenameConflict(null);
                                        }}
                                      >
                                        Cancel
                                      </Button>
                                    </div>
                                    {renameFeedback ? (
                                      <AlertBanner
                                        tone={renameFeedback.tone}
                                        role={renameFeedback.liveRegion}
                                        action={
                                          renameConflict ? (
                                            <div className="cloud-conflict-actions">
                                              <small>
                                                Latest on server: &ldquo;
                                                {renameConflict.currentTitle}
                                                &rdquo; (rev{' '}
                                                {renameConflict.currentMetadataRevision})
                                              </small>
                                              <Button
                                                size="sm"
                                                variant="secondary"
                                                disabled={renamingBusy}
                                                onClick={() =>
                                                  void submitRename(
                                                    item.id,
                                                    renameConflict.currentMetadataRevision,
                                                  )
                                                }
                                              >
                                                Apply my title on rev{' '}
                                                {renameConflict.currentMetadataRevision}
                                              </Button>
                                            </div>
                                          ) : null
                                        }
                                      >
                                        {renameFeedback.message}
                                      </AlertBanner>
                                    ) : null}
                                  </form>
                                ) : isDeleting ? (
                                  <div
                                    className="cloud-nb-delete-confirm"
                                    role="region"
                                    aria-label={`Confirm deletion of ${item.title}`}
                                  >
                                    <p>
                                      <strong>Remove &ldquo;{item.title}&rdquo;?</strong>
                                    </p>
                                    <p className="cloud-nb-delete-note">
                                      Removes only this cloud metadata record. Local notebooks
                                      stored on this device will not be affected.
                                    </p>
                                    {deleteFeedback ? (
                                      <AlertBanner
                                        tone={deleteFeedback.tone}
                                        role={deleteFeedback.liveRegion}
                                      >
                                        {deleteFeedback.message}
                                      </AlertBanner>
                                    ) : null}
                                    <div className="cloud-nb-inline-actions">
                                      <Button
                                        ref={cancelDeleteRef}
                                        size="sm"
                                        variant="secondary"
                                        disabled={deletingBusy}
                                        onClick={() => {
                                          setDeletingId(null);
                                          setDeleteFeedback(null);
                                        }}
                                      >
                                        Cancel
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="danger"
                                        loading={deletingBusy}
                                        disabled={deletingBusy}
                                        onClick={() => void confirmDelete(item)}
                                      >
                                        {deletingBusy ? 'Removing…' : 'Delete cloud record'}
                                      </Button>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="cloud-nb-card-actions">
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      leadingIcon={<Download size={12} aria-hidden="true" />}
                                      onClick={() => {
                                        setRenamingId(null);
                                        setDeletingId(null);
                                        setSharingNotebookId(null);
                                        setHydratingNotebook(item);
                                      }}
                                      data-testid={`cloud-download-${item.id}`}
                                    >
                                      Download to this device
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      leadingIcon={<Share2 size={12} aria-hidden="true" />}
                                      onClick={() => openSharePanel(item)}
                                    >
                                      Share
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      leadingIcon={<Pencil size={12} aria-hidden="true" />}
                                      onClick={() => startRename(item)}
                                    >
                                      Rename
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="cloud-danger-text"
                                      leadingIcon={<Trash2 size={12} aria-hidden="true" />}
                                      onClick={() => startDelete(item)}
                                    >
                                      Delete
                                    </Button>
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    ) : null}

                    {sharedNotebooks.length > 0 ? (
                      <section className="cloud-nb-group" aria-label="Shared with me">
                        <div className="cloud-nb-group-head">
                          <h3 className="cloud-nb-group-title">Shared with me</h3>
                          <span className="cloud-nb-summary">{sharedNotebooks.length}</span>
                        </div>
                        <ul className="cloud-nb-list" aria-label="Shared cloud notebook records">
                          {sharedNotebooks.map((item) => (
                            <li key={item.id} className="cloud-nb-card">
                              <div className="cloud-nb-card-head">
                                <strong className="cloud-nb-title">{item.title}</strong>
                                <div className="cloud-nb-badges">
                                  <Badge tone={item.accessRole === 'editor' ? 'accent' : 'neutral'}>
                                    {formatRoleLabel(item.accessRole)}
                                  </Badge>
                                  <Badge>Metadata only</Badge>
                                </div>
                              </div>
                              <p className="cloud-nb-timestamps">
                                Updated {formatTimestamp(item.updatedAt)} · Rev{' '}
                                {item.metadataRevision}
                              </p>
                              <div className="cloud-nb-card-actions">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  leadingIcon={<Download size={12} aria-hidden="true" />}
                                  onClick={() => {
                                    setSharingNotebookId(null);
                                    setHydratingNotebook(item);
                                  }}
                                  data-testid={`cloud-download-${item.id}`}
                                >
                                  Download to this device
                                </Button>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  leadingIcon={<Users size={12} aria-hidden="true" />}
                                  onClick={() => openSharePanel(item)}
                                >
                                  Access &amp; leave
                                </Button>
                                <span className="cloud-readonly-note">
                                  Owner required to rename or delete
                                </span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ) : null}
                  </div>
                ) : null}

                {hasMore && nextCursor ? (
                  <div className="cloud-nb-more">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={loadingNotebooks}
                      loading={loadingNotebooks}
                      onClick={() => void handleLoadNotebooks(nextCursor)}
                    >
                      Load more records
                    </Button>
                  </div>
                ) : null}
              </>
            )}

            <div className="ds-dialog-footer">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => dialog.current?.close()}>
                Close account
              </Button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
