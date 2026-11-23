import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  acknowledgeSyncedOutboxBatch,
  completePendingBootstrapAtomically,
  deletePendingBootstrapAttempt,
  getCloudLink,
  getPendingBootstrapAttempt,
  listCloudLinks,
  listOutboxOperations,
  listPendingBootstrapAttempts,
  markCloudLinkRevoked,
  prunePartialDuplicateOutboxOps,
  recordOutboxAttempt,
  recordPendingBootstrapRetryAttempt,
  savePendingBootstrapAttempt,
  updateCloudLinkState,
  type CloudNotebookLink,
  type EditableNotebook,
  type OutboxOperationRecord,
  type PendingBootstrapAttempt,
} from '../storage';
import type { CloudAccountState } from './cloudAccountClient';
import {
  bootstrapCloudDocument,
  getCloudSyncState,
  pushCloudOperations,
  type CloudDocumentSyncError,
  type CloudDocumentSyncState,
} from './cloudDocumentSyncClient';
import {
  downloadAndPlanConflictResolution,
  isProposalStillValidForContext,
  type ConflictReviewStage,
  type VerifiedConflictReviewResult,
} from './conflictResolutionEngine';
import { listCloudNotebooks, type CloudNotebookItem } from './cloudNotebooksClient';
import {
  SYNC_DOCUMENT_SCHEMA_VERSION,
  buildBootstrapSnapshotEnvelope,
  buildNextOperationPushBatch,
  computeSnapshotSha256Hex,
  convertLocalNotebookToSharedDocument,
  evaluateCloudSyncCompatibility,
  generateStableClientOpId,
  type ClientDocumentOperation,
  type CloudSyncCompatibilityResult,
} from './syncDocumentAdapter';

export type PendingBootstrapBlockReason =
  | 'signed_out'
  | 'account_mismatch'
  | 'unsaved_work'
  | 'local_changed'
  | null;

export type CloudSyncDisplayStatus =
  | 'local_only'
  | 'ready_to_link'
  | 'awaiting_confirmation'
  | 'linked'
  | 'pending'
  | 'syncing'
  | 'conflict'
  | 'revoked'
  | 'unavailable';

export type LinkFlowPhase =
  | 'idle'
  | 'loading_candidates'
  | 'selecting'
  | 'inspecting'
  | 'awaiting_confirmation'
  | 'bootstrapping';

export interface CloudSyncNotice {
  readonly tone: 'info' | 'success' | 'warning' | 'error';
  readonly title: string;
  readonly message: string;
  readonly retryAfterSeconds?: number | null;
}

export interface LinkFlowState {
  readonly phase: LinkFlowPhase;
  readonly candidates: readonly CloudNotebookItem[];
  readonly selectedCloudNotebook: CloudNotebookItem | null;
  readonly remoteState: CloudDocumentSyncState | null;
  readonly snapshotByteSize: number | null;
  readonly pendingBootstrapClientOpId: string | null;
}

export type ConflictReviewState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'loading'; stage: ConflictReviewStage }>
  | Readonly<{
      kind: 'ready';
      result: VerifiedConflictReviewResult;
      previewPrepared: boolean;
      previewPreparedAt: string | null;
      rechecking: boolean;
    }>
  | Readonly<{
      kind: 'stale';
      previousHeadRevision: number;
      currentHeadRevision: number | null;
      reason: 'remote_head_changed' | 'local_state_changed';
      message: string;
    }>
  | Readonly<{
      kind: 'error';
      title: string;
      message: string;
      retryAfterSeconds?: number | null;
    }>;

export interface CloudDocumentSyncController {
  readonly loadingLocal: boolean;
  readonly cloudCompatibility: CloudSyncCompatibilityResult;
  readonly link: CloudNotebookLink | null;
  readonly pendingBootstrap: PendingBootstrapAttempt | null;
  readonly pendingBootstrapBlockReason: PendingBootstrapBlockReason;
  readonly pendingOps: readonly OutboxOperationRecord[];
  readonly syncing: boolean;
  readonly displayStatus: CloudSyncDisplayStatus;
  readonly linkFlow: LinkFlowState;
  readonly conflictReview: ConflictReviewState;
  readonly notice: CloudSyncNotice | null;
  readonly lastSyncedSummary: string | null;
  readonly refreshLocalState: () => Promise<void>;
  readonly startLinkFlow: () => Promise<void>;
  readonly selectCandidateCloudNotebook: (cloudNotebookId: string) => Promise<void>;
  readonly confirmBootstrapLink: () => Promise<void>;
  readonly retryPendingBootstrap: () => Promise<void>;
  readonly discardPendingBootstrap: () => Promise<void>;
  readonly cancelLinkFlow: () => void;
  readonly syncNow: () => Promise<void>;
  readonly reviewConflict: () => Promise<void>;
  readonly recheckConflictRemoteState: () => Promise<void>;
  readonly prepareConflictPreview: () => Promise<void>;
  readonly keepLocalCopyUnchanged: () => void;
  readonly cancelConflictReview: () => void;
  readonly clearNotice: () => void;
}

const INITIAL_CONFLICT_REVIEW: ConflictReviewState = Object.freeze({ kind: 'idle' });

const INITIAL_LINK_FLOW: LinkFlowState = Object.freeze({
  phase: 'idle',
  candidates: Object.freeze([]),
  selectedCloudNotebook: null,
  remoteState: null,
  snapshotByteSize: null,
  pendingBootstrapClientOpId: null,
});

function noticeFromSyncError(error: CloudDocumentSyncError): CloudSyncNotice {
  switch (error.kind) {
    case 'sync_disabled':
      return {
        tone: 'warning',
        title: 'Cloud sync unavailable on server',
        message: error.message,
      };
    case 'schema_not_ready':
      return {
        tone: 'warning',
        title: 'Cloud sync storage not ready',
        message: error.message,
      };
    case 'already_bootstrapped':
      return {
        tone: 'warning',
        title: 'Cloud notebook already has synced history',
        message:
          error.documentHeadRevision !== null
            ? `This cloud notebook already contains synced document history (revision r${error.documentHeadRevision}). Choose an empty owned cloud notebook instead; existing remote history will not be overwritten.`
            : error.message,
      };
    case 'sync_conflict':
      return {
        tone: 'warning',
        title: 'Sync conflict detected',
        message:
          error.currentHeadRevision !== null
            ? `Cloud revision r${error.currentHeadRevision} is ahead of your last synced revision${
                error.expectedBaseRevision !== null ? ` (r${error.expectedBaseRevision})` : ''
              }. Sync stopped to protect your local notebook and queued changes.`
            : error.message,
      };
    case 'partial_duplicate_batch':
      return {
        tone: 'info',
        title: 'Partial batch already committed',
        message: error.message,
      };
    case 'payload_too_large':
      return {
        tone: 'error',
        title: 'Sync payload limit exceeded',
        message: error.message,
      };
    case 'rate_limited':
      return {
        tone: 'warning',
        title: 'Cloud sync rate limited',
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      };
    case 'not_found':
      return {
        tone: 'warning',
        title: 'Cloud access revoked',
        message:
          'Cloud access to this notebook was revoked or removed. Cloud sync has stopped, and your full local notebook remains safely saved on this device.',
      };
    case 'unauthenticated':
      return {
        tone: 'warning',
        title: 'Sign-in required',
        message: error.message,
      };
    case 'forbidden':
      return {
        tone: 'error',
        title: 'Write permission denied',
        message: error.message,
      };
    case 'revision_overflow':
      return {
        tone: 'error',
        title: 'Revision ceiling reached',
        message: error.message,
      };
    case 'timeout':
    case 'network':
      return {
        tone: 'warning',
        title: 'Cloud API unreachable',
        message: error.message,
      };
    default:
      return {
        tone: 'error',
        title: 'Cloud sync error',
        message: error.message,
      };
  }
}

export function useCloudDocumentSync(args: {
  readonly notebook: EditableNotebook | null;
  readonly hasUnsavedWork: boolean;
  readonly cloudState: CloudAccountState;
}): CloudDocumentSyncController {
  const { notebook, hasUnsavedWork, cloudState } = args;
  const notebookId = notebook?.id ?? null;
  const notebookRevision = notebook?.revision ?? 0;
  const cloudCompatibility = useMemo<CloudSyncCompatibilityResult>(
    () =>
      notebook
        ? evaluateCloudSyncCompatibility(notebook)
        : Object.freeze({
            compatible: true as const,
            schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
          }),
    [notebook],
  );

  const [loadingLocal, setLoadingLocal] = useState(false);
  const [link, setLink] = useState<CloudNotebookLink | null>(null);
  const [pendingBootstrap, setPendingBootstrap] = useState<PendingBootstrapAttempt | null>(null);
  const [pendingBootstrapContentMatches, setPendingBootstrapContentMatches] = useState<boolean>(true);
  const [pendingOps, setPendingOps] = useState<readonly OutboxOperationRecord[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [serverUnavailable, setServerUnavailable] = useState(false);
  const [linkFlow, setLinkFlow] = useState<LinkFlowState>(INITIAL_LINK_FLOW);
  const [conflictReview, setConflictReview] = useState<ConflictReviewState>(INITIAL_CONFLICT_REVIEW);
  const [notice, setNotice] = useState<CloudSyncNotice | null>(null);
  const [lastSyncedSummary, setLastSyncedSummary] = useState<string | null>(null);

  // Track latest notebookId across async boundaries so switching notebooks cancels stale updates.
  const activeIdRef = useRef<string | null>(notebookId);
  activeIdRef.current = notebookId;

  const refreshLocalState = useCallback(async () => {
    const id = activeIdRef.current;
    if (!id) {
      setLink(null);
      setPendingBootstrap(null);
      setPendingBootstrapContentMatches(true);
      setPendingOps([]);
      setLoadingLocal(false);
      return;
    }
    setLoadingLocal(true);
    try {
      const [storedLink, storedOps, storedAttempt] = await Promise.all([
        getCloudLink(id),
        listOutboxOperations(id),
        getPendingBootstrapAttempt(id),
      ]);
      if (activeIdRef.current !== id) return;
      setLink(storedLink);
      setPendingOps(storedOps);
      setPendingBootstrap(storedLink ? null : storedAttempt);
    } catch (error) {
      if (activeIdRef.current !== id) return;
      setNotice({
        tone: 'error',
        title: 'Local sync storage error',
        message:
          error instanceof Error
            ? error.message
            : 'Could not read local cloud sync status from IndexedDB.',
      });
    } finally {
      if (activeIdRef.current === id) {
        setLoadingLocal(false);
      }
    }
  }, []);

  // Verify locally whether the saved notebook still matches any durable pending bootstrap attempt.
  // ZERO network calls are triggered here.
  useEffect(() => {
    let cancelled = false;
    if (!notebook || !pendingBootstrap) {
      setPendingBootstrapContentMatches(true);
      return;
    }
    if (notebook.revision !== pendingBootstrap.localRevision) {
      setPendingBootstrapContentMatches(false);
      return;
    }
    const converted = convertLocalNotebookToSharedDocument(notebook);
    if (!converted.ok) {
      setPendingBootstrapContentMatches(false);
      return;
    }
    void computeSnapshotSha256Hex(converted.value.document)
      .then((sha) => {
        if (!cancelled) {
          setPendingBootstrapContentMatches(
            sha.toLowerCase() === pendingBootstrap.contentSha256.toLowerCase(),
          );
        }
      })
      .catch(() => {
        if (!cancelled) setPendingBootstrapContentMatches(false);
      });
    return () => {
      cancelled = true;
    };
  }, [notebook, pendingBootstrap]);

  // Reset transient link-wizard and conflict-review state when switching to a different notebook.
  useEffect(() => {
    setLinkFlow(INITIAL_LINK_FLOW);
    setConflictReview(INITIAL_CONFLICT_REVIEW);
    setNotice(null);
    setServerUnavailable(false);
    setLastSyncedSummary(null);
    setSyncing(false);
  }, [notebookId]);

  // Read local-only IndexedDB link & outbox state whenever active notebook or saved revision changes.
  // ZERO network calls are triggered here.
  const prevRevisionRef = useRef<{ id: string | null; rev: number }>({
    id: notebookId,
    rev: notebookRevision,
  });
  useEffect(() => {
    const prev = prevRevisionRef.current;
    if (prev.id === notebookId && notebookRevision > prev.rev) {
      // Clear stale "Synced" / "Cloud sync enabled" success notices after a newer local save.
      setNotice((current) => (current?.tone === 'success' ? null : current));
      // Invalidate any open conflict review if the user saved newer local edits (ZERO network calls).
      setConflictReview((current) => {
        if (current.kind !== 'ready') return current;
        if (current.result.plan.localRevision === notebookRevision) return current;
        return Object.freeze({
          kind: 'stale',
          previousHeadRevision: current.result.plan.remoteHeadRevision,
          currentHeadRevision: null,
          reason: 'local_state_changed',
          message: `Your local notebook advanced to v${notebookRevision} after this conflict review began. Click Review conflict details again to build a fresh preview.`,
        });
      });
    }
    prevRevisionRef.current = { id: notebookId, rev: notebookRevision };
    void refreshLocalState();
  }, [notebookId, notebookRevision, refreshLocalState]);

  const cancelLinkFlow = useCallback(() => {
    setLinkFlow(INITIAL_LINK_FLOW);
    setNotice(null);
    setServerUnavailable(false);
  }, []);

  const clearNotice = useCallback(() => {
    setNotice(null);
  }, []);

  const startLinkFlow = useCallback(async () => {
    if (!notebook || syncing) return;
    if (link || pendingBootstrap) return;
    if (!cloudCompatibility.compatible) {
      setNotice({
        tone: 'warning',
        title: 'Cloud sync does not support mixed-cell notebooks yet',
        message: cloudCompatibility.message,
      });
      return;
    }
    if (cloudState.kind !== 'authenticated') {
      setNotice({
        tone: 'info',
        title: 'Sign in to enable cloud sync',
        message: 'Sign in with Google from Cloud Account first to link this local notebook.',
      });
      return;
    }
    if (hasUnsavedWork) {
      setNotice({
        tone: 'warning',
        title: 'Save local changes first',
        message:
          'Save your local notebook edits before enabling cloud sync so the initial snapshot matches your saved work.',
      });
      return;
    }

    const startId = notebook.id;
    setNotice(null);
    setServerUnavailable(false);
    setLinkFlow({
      ...INITIAL_LINK_FLOW,
      phase: 'loading_candidates',
    });

    const [cloudResult, existingLinks, existingAttempts] = await Promise.all([
      listCloudNotebooks(),
      listCloudLinks().catch(() => [] as CloudNotebookLink[]),
      listPendingBootstrapAttempts().catch(() => [] as PendingBootstrapAttempt[]),
    ]);
    if (activeIdRef.current !== startId) return;

    if (!cloudResult.ok) {
      setLinkFlow(INITIAL_LINK_FLOW);
      if (cloudResult.error.kind === 'unavailable' || cloudResult.error.kind === 'timeout') {
        setServerUnavailable(true);
      }
      setNotice({
        tone: 'warning',
        title: 'Could not load cloud notebooks',
        message: cloudResult.error.message,
      });
      return;
    }

    const reservedCloudIds = new Set<string>([
      ...existingLinks.map((item) => item.cloudNotebookId.toLowerCase()),
      ...existingAttempts.map((item) => item.cloudNotebookId.toLowerCase()),
    ]);
    const eligibleOwned = cloudResult.notebooks.filter(
      (item) =>
        item.isOwner &&
        item.accessRole === 'owner' &&
        !reservedCloudIds.has(item.id.toLowerCase()),
    );

    setLinkFlow({
      phase: 'selecting',
      candidates: Object.freeze(eligibleOwned),
      selectedCloudNotebook: null,
      remoteState: null,
      snapshotByteSize: null,
      pendingBootstrapClientOpId: null,
    });
  }, [cloudCompatibility, cloudState.kind, hasUnsavedWork, link, notebook, pendingBootstrap, syncing]);

  const selectCandidateCloudNotebook = useCallback(
    async (cloudNotebookId: string) => {
      if (!notebook || syncing) return;
      if (hasUnsavedWork) {
        setNotice({
          tone: 'warning',
          title: 'Save local changes first',
          message:
            'Save your local notebook edits before inspecting or uploading a snapshot to the cloud.',
        });
        return;
      }

      const candidate = linkFlow.candidates.find((c) => c.id === cloudNotebookId) ?? null;
      if (!candidate) return;

      // Validate local document deterministically before hitting any remote sync endpoint.
      const converted = convertLocalNotebookToSharedDocument(notebook);
      if (!converted.ok) {
        setNotice({
          tone: 'error',
          title: 'Notebook cannot be synced yet',
          message: converted.message,
        });
        return;
      }

      const startId = notebook.id;
      setNotice(null);
      setServerUnavailable(false);
      setLinkFlow((prev) => ({
        ...prev,
        phase: 'inspecting',
        selectedCloudNotebook: candidate,
        remoteState: null,
        snapshotByteSize: converted.value.byteSize,
        pendingBootstrapClientOpId: null,
      }));

      const stateResult = await getCloudSyncState(candidate.id);
      if (activeIdRef.current !== startId) return;

      if (!stateResult.ok) {
        const errNotice = noticeFromSyncError(stateResult.error);
        if (
          stateResult.error.kind === 'sync_disabled' ||
          stateResult.error.kind === 'schema_not_ready' ||
          stateResult.error.kind === 'unavailable' ||
          stateResult.error.kind === 'network' ||
          stateResult.error.kind === 'timeout'
        ) {
          setServerUnavailable(true);
        }
        setNotice(errNotice);
        setLinkFlow((prev) => ({
          ...prev,
          phase: 'selecting',
          selectedCloudNotebook: null,
          remoteState: null,
          snapshotByteSize: null,
          pendingBootstrapClientOpId: null,
        }));
        return;
      }

      const remoteState = stateResult.state;
      if (!remoteState.isOwner) {
        setNotice({
          tone: 'error',
          title: 'Owner permission required',
          message: 'Only the owner of a cloud notebook can bootstrap its initial synced snapshot.',
        });
        setLinkFlow((prev) => ({
          ...prev,
          phase: 'selecting',
          selectedCloudNotebook: null,
          remoteState: null,
          snapshotByteSize: null,
          pendingBootstrapClientOpId: null,
        }));
        return;
      }

      if (remoteState.bootstrapped || remoteState.documentHeadRevision > 0) {
        setNotice({
          tone: 'warning',
          title: 'Cloud notebook already has synced history',
          message: `“${candidate.title}” already has synced document history at revision r${remoteState.documentHeadRevision}. Choose an empty owned cloud notebook instead; Sigmath Notebook will not overwrite existing remote history.`,
        });
        setLinkFlow((prev) => ({
          ...prev,
          phase: 'selecting',
          selectedCloudNotebook: null,
          remoteState: null,
          snapshotByteSize: null,
          pendingBootstrapClientOpId: null,
        }));
        return;
      }

      setLinkFlow((prev) => ({
        ...prev,
        phase: 'awaiting_confirmation',
        selectedCloudNotebook: candidate,
        remoteState,
        snapshotByteSize: converted.value.byteSize,
        pendingBootstrapClientOpId: generateStableClientOpId('bootstrap'),
      }));
    },
    [hasUnsavedWork, linkFlow.candidates, notebook, syncing],
  );

  const confirmBootstrapLink = useCallback(async () => {
    if (!notebook || syncing) return;
    if (!cloudCompatibility.compatible) {
      setNotice({
        tone: 'warning',
        title: 'Cloud sync does not support mixed-cell notebooks yet',
        message: cloudCompatibility.message,
      });
      return;
    }
    if (cloudState.kind !== 'authenticated') {
      setNotice({
        tone: 'warning',
        title: 'Sign-in required',
        message: 'Sign in with Google before confirming the cloud upload.',
      });
      return;
    }
    if (hasUnsavedWork) {
      setNotice({
        tone: 'warning',
        title: 'Save local changes first',
        message: 'Save your local edits before uploading the initial snapshot to the cloud.',
      });
      return;
    }
    if (
      linkFlow.phase !== 'awaiting_confirmation' ||
      !linkFlow.selectedCloudNotebook ||
      !linkFlow.pendingBootstrapClientOpId
    ) {
      return;
    }

    const startId = notebook.id;
    const destination = linkFlow.selectedCloudNotebook;
    const bootstrapClientOpId = linkFlow.pendingBootstrapClientOpId;

    const built = await buildBootstrapSnapshotEnvelope(notebook, bootstrapClientOpId);
    if (activeIdRef.current !== startId) return;
    if (!built.ok) {
      setNotice({
        tone: 'error',
        title: 'Cannot prepare snapshot',
        message: built.message,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    let recordedAttempt: PendingBootstrapAttempt;
    try {
      // Persist durable bootstrap intent BEFORE sending any network request so
      // reloads or lost responses retain the exact immutable clientOpId & SHA-256.
      recordedAttempt = await savePendingBootstrapAttempt({
        localNotebookId: notebook.id,
        cloudNotebookId: destination.id,
        cloudNotebookTitle: destination.title,
        linkedAccountUserId: cloudState.user.id,
        clientOpId: bootstrapClientOpId,
        localRevision: notebook.revision,
        contentSha256: built.value.envelope.contentSha256,
        snapshotByteSize: built.value.byteSize,
        createdAt: nowIso,
        lastAttemptAt: nowIso,
        attemptCount: 1,
      });
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setNotice({
        tone: 'error',
        title: 'Could not record pending upload locally',
        message:
          error instanceof Error
            ? error.message
            : 'IndexedDB failed to persist bootstrap recovery intent. Nothing was uploaded to the cloud.',
      });
      return;
    }
    if (activeIdRef.current !== startId) return;

    setPendingBootstrap(recordedAttempt);
    setPendingBootstrapContentMatches(true);
    setNotice(null);
    setServerUnavailable(false);
    setSyncing(true);
    setLinkFlow((prev) => ({ ...prev, phase: 'bootstrapping' }));

    const result = await bootstrapCloudDocument(destination.id, built.value.envelope);
    if (activeIdRef.current !== startId) return;

    if (!result.ok) {
      setSyncing(false);
      if (
        result.error.kind === 'sync_disabled' ||
        result.error.kind === 'schema_not_ready' ||
        result.error.kind === 'unavailable' ||
        result.error.kind === 'network' ||
        result.error.kind === 'timeout'
      ) {
        setServerUnavailable(true);
      }
      if (result.error.kind === 'already_bootstrapped') {
        // NEVER treat ALREADY_BOOTSTRAPPED as proof our attempt succeeded.
        setNotice({
          tone: 'warning',
          title: 'Cloud destination already contains unrelated history',
          message:
            'The cloud notebook was already bootstrapped by another operation. Your local notebook was NOT linked and remains safely saved locally. Discard this pending attempt to pick another destination.',
        });
      } else {
        setNotice(noticeFromSyncError(result.error));
      }
      // Collapse transient wizard so the durable PendingBootstrapAttempt recovery panel is authoritative.
      setLinkFlow(INITIAL_LINK_FLOW);
      return;
    }

    // Verify authoritative server confirmation matches our exact destination & content hash.
    if (
      result.snapshot.notebookId.toLowerCase() !== destination.id.toLowerCase() ||
      result.snapshot.contentSha256.toLowerCase() !== built.value.envelope.contentSha256.toLowerCase() ||
      result.snapshot.revision < 1
    ) {
      setSyncing(false);
      setLinkFlow(INITIAL_LINK_FLOW);
      setNotice({
        tone: 'error',
        title: 'Cloud bootstrap verification mismatch',
        message:
          'The server response did not match the expected destination or canonical snapshot SHA-256. Your local notebook was NOT linked and remains untouched.',
      });
      return;
    }

    const remoteAdvanced = result.documentHeadRevision > result.snapshot.revision;
    try {
      const savedLink = await completePendingBootstrapAtomically({
        localNotebookId: notebook.id,
        cloudLink: {
          localNotebookId: notebook.id,
          cloudNotebookId: destination.id,
          linkedAccountUserId: cloudState.user.id,
          syncConsentAt: nowIso,
          lastSyncedRemoteRevision: result.snapshot.revision,
          lastSyncedLocalRevision: notebook.revision,
          syncState: remoteAdvanced ? 'conflict' : 'idle',
        },
      });
      if (activeIdRef.current !== startId) return;
      setPendingBootstrap(null);
      setLink(savedLink);
      setPendingOps([]);
      setLinkFlow(INITIAL_LINK_FLOW);
      setLastSyncedSummary(
        `Cloud revision r${result.snapshot.revision} confirmed (${new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })})`,
      );
      setNotice(
        remoteAdvanced
          ? {
              tone: 'warning',
              title: 'Cloud sync linked — newer remote revisions exist',
              message: `Initial snapshot was confirmed at r${result.snapshot.revision}, while the cloud head is already at r${result.documentHeadRevision}. Local edits remain preserved without automatic overwrite.`,
            }
          : {
              tone: 'success',
              title: 'Cloud sync enabled',
              message: `Linked to “${destination.title}” and confirmed initial snapshot at cloud revision r${result.snapshot.revision}. Future edits remain local until you click Sync now.`,
            },
      );
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setLinkFlow(INITIAL_LINK_FLOW);
      setNotice({
        tone: 'error',
        title: 'Could not save local link',
        message:
          error instanceof Error
            ? error.message
            : 'Cloud snapshot succeeded, but saving the local link in IndexedDB failed. Your pending attempt remains saved for safe recovery.',
      });
    } finally {
      if (activeIdRef.current === startId) {
        setSyncing(false);
      }
    }
  }, [cloudCompatibility, cloudState, hasUnsavedWork, linkFlow, notebook, syncing]);

  const retryPendingBootstrap = useCallback(async () => {
    if (!notebook || !pendingBootstrap || link || syncing) return;
    if (!cloudCompatibility.compatible) {
      setNotice({
        tone: 'warning',
        title: 'Cloud sync does not support mixed-cell notebooks yet',
        message: cloudCompatibility.message,
      });
      return;
    }
    if (cloudState.kind !== 'authenticated') {
      setNotice({
        tone: 'warning',
        title: 'Sign-in required to recover upload',
        message: 'Sign in with the same Google account that initiated this upload before retrying.',
      });
      return;
    }
    if (cloudState.user.id.toLowerCase() !== pendingBootstrap.linkedAccountUserId.toLowerCase()) {
      setNotice({
        tone: 'error',
        title: 'Different cloud account signed in',
        message:
          'This pending upload belongs to a different Google account. Switch to the original account or discard the pending attempt.',
      });
      return;
    }
    if (hasUnsavedWork) {
      setNotice({
        tone: 'warning',
        title: 'Unsaved editor edits present',
        message:
          'Pending bootstrap recovery can only retry the exact original snapshot. Save or revert your edits, or discard this pending attempt.',
      });
      return;
    }

    const startId = notebook.id;
    const attempt = pendingBootstrap;
    const built = await buildBootstrapSnapshotEnvelope(notebook, attempt.clientOpId);
    if (activeIdRef.current !== startId) return;
    if (!built.ok) {
      setNotice({
        tone: 'error',
        title: 'Cannot verify local snapshot',
        message: built.message,
      });
      return;
    }
    if (
      notebook.revision !== attempt.localRevision ||
      built.value.envelope.contentSha256.toLowerCase() !== attempt.contentSha256.toLowerCase()
    ) {
      setPendingBootstrapContentMatches(false);
      setNotice({
        tone: 'warning',
        title: 'Local notebook changed since the interrupted upload',
        message:
          'Refusing to reuse the original bootstrap operation ID for modified content. Discard this pending attempt to start a fresh link with your updated notebook; your local edits remain safe.',
      });
      return;
    }

    setNotice(null);
    setServerUnavailable(false);
    setSyncing(true);

    try {
      const updatedAttempt = await recordPendingBootstrapRetryAttempt(notebook.id);
      if (activeIdRef.current !== startId) return;
      if (updatedAttempt) setPendingBootstrap(updatedAttempt);
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setSyncing(false);
      setNotice({
        tone: 'error',
        title: 'Local recovery storage failed',
        message:
          error instanceof Error
            ? error.message
            : 'Could not update the pending bootstrap attempt in IndexedDB. No network upload was sent.',
      });
      return;
    }

    const result = await bootstrapCloudDocument(attempt.cloudNotebookId, built.value.envelope);
    if (activeIdRef.current !== startId) return;

    if (!result.ok) {
      setSyncing(false);
      if (
        result.error.kind === 'sync_disabled' ||
        result.error.kind === 'schema_not_ready' ||
        result.error.kind === 'unavailable' ||
        result.error.kind === 'network' ||
        result.error.kind === 'timeout'
      ) {
        setServerUnavailable(true);
      }
      if (result.error.kind === 'already_bootstrapped') {
        setNotice({
          tone: 'error',
          title: 'Destination already bootstrapped by another operation',
          message:
            'The cloud notebook already holds remote history that does not match your original bootstrap operation ID. Your local notebook was NOT linked and remains preserved locally.',
        });
      } else {
        setNotice(noticeFromSyncError(result.error));
      }
      return;
    }

    if (
      result.snapshot.notebookId.toLowerCase() !== attempt.cloudNotebookId.toLowerCase() ||
      result.snapshot.contentSha256.toLowerCase() !== attempt.contentSha256.toLowerCase() ||
      result.snapshot.revision < 1
    ) {
      setSyncing(false);
      setNotice({
        tone: 'error',
        title: 'Remote bootstrap identity mismatch',
        message:
          'Server confirmation did not match the original cloud destination or snapshot SHA-256. Local notebook remains unlinked and intact.',
      });
      return;
    }

    const remoteAdvanced = result.documentHeadRevision > result.snapshot.revision;
    try {
      const savedLink = await completePendingBootstrapAtomically({
        localNotebookId: notebook.id,
        cloudLink: {
          localNotebookId: notebook.id,
          cloudNotebookId: attempt.cloudNotebookId,
          linkedAccountUserId: attempt.linkedAccountUserId,
          syncConsentAt: attempt.createdAt,
          lastSyncedRemoteRevision: result.snapshot.revision,
          lastSyncedLocalRevision: notebook.revision,
          syncState: remoteAdvanced ? 'conflict' : 'idle',
        },
      });
      if (activeIdRef.current !== startId) return;
      setPendingBootstrap(null);
      setLink(savedLink);
      setPendingOps([]);
      setLastSyncedSummary(
        `Cloud revision r${result.snapshot.revision} confirmed (${new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })})`,
      );
      setNotice(
        remoteAdvanced
          ? {
              tone: 'warning',
              title: 'Bootstrap recovered — newer remote revisions exist',
              message: `Original snapshot at r${result.snapshot.revision} was confirmed idempotently, and the cloud head is now r${result.documentHeadRevision}. Local edits remain preserved without automatic overwrite.`,
            }
          : {
              tone: 'success',
              title: result.created ? 'Cloud sync enabled' : 'Interrupted cloud upload recovered',
              message: result.created
                ? `Linked to “${attempt.cloudNotebookTitle}” and confirmed initial snapshot at cloud revision r${result.snapshot.revision}.`
                : `Recovered your earlier upload to “${attempt.cloudNotebookTitle}” idempotently at cloud revision r${result.snapshot.revision} without creating duplicate history.`,
            },
      );
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setNotice({
        tone: 'error',
        title: 'Could not persist recovered cloud link',
        message:
          error instanceof Error
            ? error.message
            : 'Server confirmed the snapshot, but IndexedDB failed to commit the cloud link. Retry recovery once storage is available.',
      });
    } finally {
      if (activeIdRef.current === startId) {
        setSyncing(false);
      }
    }
  }, [cloudCompatibility, cloudState, hasUnsavedWork, link, notebook, pendingBootstrap, syncing]);

  const discardPendingBootstrap = useCallback(async () => {
    if (!notebook || !pendingBootstrap || syncing) return;
    const startId = notebook.id;
    try {
      await deletePendingBootstrapAttempt(notebook.id);
      if (activeIdRef.current !== startId) return;
      setPendingBootstrap(null);
      setPendingBootstrapContentMatches(true);
      setServerUnavailable(false);
      setNotice({
        tone: 'info',
        title: 'Pending upload cleared',
        message:
          'Removed the interrupted upload record locally. Your local notebook remains intact and unlinked.',
      });
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setNotice({
        tone: 'error',
        title: 'Could not clear pending upload',
        message:
          error instanceof Error ? error.message : 'Failed to clear pending upload record.',
      });
    }
  }, [notebook, pendingBootstrap, syncing]);

  const syncNow = useCallback(async () => {
    if (!notebook || !link || syncing) return;
    if (!cloudCompatibility.compatible) {
      setNotice({
        tone: 'warning',
        title: 'Cloud sync does not support mixed-cell notebooks yet',
        message: cloudCompatibility.message,
      });
      return;
    }
    if (link.syncState === 'revoked') {
      setNotice({
        tone: 'warning',
        title: 'Cloud access revoked',
        message:
          'Cloud synchronization is disabled for this notebook because cloud access was revoked. Your local copy remains editable offline.',
      });
      return;
    }
    if (cloudState.kind !== 'authenticated') {
      setNotice({
        tone: 'warning',
        title: 'Sign in required',
        message: 'Sign in with Google from Cloud Account before clicking Sync now.',
      });
      return;
    }
    if (link.linkedAccountUserId.toLowerCase() !== cloudState.user.id.toLowerCase()) {
      setNotice({
        tone: 'error',
        title: 'Different cloud account signed in',
        message:
          'This notebook is linked to a different Google account. Switch to the linked account before syncing.',
      });
      return;
    }
    if (hasUnsavedWork) {
      setNotice({
        tone: 'warning',
        title: 'Save local changes first',
        message:
          'You have unsaved edits in the editor. Click Save notebook locally first, then click Sync now to upload committed operations.',
      });
      return;
    }

    const startId = notebook.id;
    setNotice(null);
    setServerUnavailable(false);
    setSyncing(true);

    try {
      let currentLink = (await getCloudLink(startId)) ?? link;
      let queue = await listOutboxOperations(startId);
      if (activeIdRef.current !== startId) return;

      // Case A: No queued operations — verify remote head status explicitly on user request.
      if (queue.length === 0) {
        const stateRes = await getCloudSyncState(currentLink.cloudNotebookId);
        if (activeIdRef.current !== startId) return;

        if (!stateRes.ok) {
          if (stateRes.error.kind === 'not_found') {
            const revoked = await markCloudLinkRevoked(startId);
            if (activeIdRef.current !== startId) return;
            if (revoked) setLink(revoked);
            setNotice(noticeFromSyncError(stateRes.error));
            return;
          }
          if (
            stateRes.error.kind === 'sync_disabled' ||
            stateRes.error.kind === 'schema_not_ready' ||
            stateRes.error.kind === 'unavailable' ||
            stateRes.error.kind === 'network' ||
            stateRes.error.kind === 'timeout'
          ) {
            setServerUnavailable(true);
          }
          setNotice(noticeFromSyncError(stateRes.error));
          return;
        }

        if (stateRes.state.documentHeadRevision > currentLink.lastSyncedRemoteRevision) {
          const conflictLink = await updateCloudLinkState(startId, (cur) => ({
            ...cur,
            syncState: 'conflict',
          }));
          if (activeIdRef.current !== startId) return;
          if (conflictLink) setLink(conflictLink);
          setNotice({
            tone: 'warning',
            title: 'Remote notebook has newer changes',
            message: `Cloud revision r${stateRes.state.documentHeadRevision} is ahead of your last synced revision r${currentLink.lastSyncedRemoteRevision}. Your local copy is preserved without automatic overwrite.`,
          });
          return;
        }

        const idleLink = await updateCloudLinkState(startId, (cur) => ({
          ...cur,
          syncState: 'idle',
        }));
        if (activeIdRef.current !== startId) return;
        if (idleLink) setLink(idleLink);
        setLastSyncedSummary(`Up to date at cloud revision r${stateRes.state.documentHeadRevision}`);
        setNotice({
          tone: 'success',
          title: 'Already up to date',
          message: `No pending local document operations. Confirmed cloud revision r${stateRes.state.documentHeadRevision}.`,
        });
        return;
      }

      // Case B: Push bounded batches from durable outbox sequentially during this explicit manual click.
      let totalPushedOps = 0;
      let latestRemoteRev = currentLink.lastSyncedRemoteRevision;

      while (queue.length > 0) {
        const batchResult = buildNextOperationPushBatch(
          queue.map((rec) => rec.envelope as unknown as ClientDocumentOperation),
          latestRemoteRev,
        );
        if (!batchResult.ok) {
          const errLink = await updateCloudLinkState(startId, (cur) => ({
            ...cur,
            syncState: 'error',
          }));
          if (activeIdRef.current !== startId) return;
          if (errLink) setLink(errLink);
          setNotice({
            tone: 'error',
            title: 'Operation batch exceeds sync limits',
            message: batchResult.message,
          });
          return;
        }

        const batch = batchResult.value;
        const batchClientOpIds = batch.operations.map((op) => op.clientOpId);
        await recordOutboxAttempt(batchClientOpIds);
        if (activeIdRef.current !== startId) return;

        const pushRes = await pushCloudOperations(currentLink.cloudNotebookId, {
          protocolVersion: batch.protocolVersion,
          schemaVersion: batch.schemaVersion,
          baseRevision: batch.baseRevision,
          operations: batch.operations,
        });
        if (activeIdRef.current !== startId) return;

        if (!pushRes.ok) {
          const err = pushRes.error;
          if (err.kind === 'not_found') {
            const revoked = await markCloudLinkRevoked(startId);
            if (activeIdRef.current !== startId) return;
            if (revoked) setLink(revoked);
            setNotice(noticeFromSyncError(err));
            return;
          }

          if (err.kind === 'sync_conflict') {
            const conflictLink = await updateCloudLinkState(startId, (cur) => ({
              ...cur,
              syncState: 'conflict',
            }));
            if (activeIdRef.current !== startId) return;
            if (conflictLink) setLink(conflictLink);
            setPendingOps(await listOutboxOperations(startId));
            setNotice(noticeFromSyncError(err));
            return;
          }

          if (err.kind === 'partial_duplicate_batch') {
            const pruned = await prunePartialDuplicateOutboxOps({
              localNotebookId: startId,
              duplicateClientOpIds: err.duplicateClientOpIds,
              newRemoteRevision: err.documentHeadRevision ?? latestRemoteRev,
            });
            if (activeIdRef.current !== startId) return;
            setLink(pruned.link);
            setPendingOps(await listOutboxOperations(startId));
            setNotice(noticeFromSyncError(err));
            return;
          }

          if (
            err.kind === 'sync_disabled' ||
            err.kind === 'schema_not_ready' ||
            err.kind === 'unavailable' ||
            err.kind === 'network' ||
            err.kind === 'timeout'
          ) {
            setServerUnavailable(true);
          }

          const refreshedQueue = await listOutboxOperations(startId);
          if (activeIdRef.current !== startId) return;
          setPendingOps(refreshedQueue);
          setNotice(noticeFromSyncError(err));
          return;
        }

        const ack = await acknowledgeSyncedOutboxBatch({
          localNotebookId: startId,
          syncedClientOpIds: batchClientOpIds,
          newRemoteRevision: pushRes.documentHeadRevision,
          syncedLocalRevision: notebook.revision,
        });
        if (activeIdRef.current !== startId) return;

        currentLink = ack.link;
        latestRemoteRev = ack.link.lastSyncedRemoteRevision;
        totalPushedOps += batchClientOpIds.length;
        setLink(currentLink);
        queue = await listOutboxOperations(startId);
        if (activeIdRef.current !== startId) return;
        setPendingOps(queue);
      }

      setLastSyncedSummary(
        `Cloud revision r${latestRemoteRev} confirmed (${new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })})`,
      );
      setNotice({
        tone: 'success',
        title: 'Synced to cloud',
        message: `Uploaded ${totalPushedOps} ${
          totalPushedOps === 1 ? 'operation' : 'operations'
        }. Cloud document is now at revision r${latestRemoteRev}.`,
      });
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setNotice({
        tone: 'error',
        title: 'Sync failed',
        message:
          error instanceof Error
            ? error.message
            : 'Unexpected error while syncing. Your local notebook and queued operations remain safe.',
      });
    } finally {
      if (activeIdRef.current === startId) {
        setSyncing(false);
      }
    }
  }, [cloudCompatibility, cloudState, hasUnsavedWork, link, notebook, syncing]);

  const conflictReviewRef = useRef<ConflictReviewState>(conflictReview);
  conflictReviewRef.current = conflictReview;

  const cancelConflictReview = useCallback(() => {
    setConflictReview(INITIAL_CONFLICT_REVIEW);
  }, []);

  const keepLocalCopyUnchanged = useCallback(() => {
    setConflictReview(INITIAL_CONFLICT_REVIEW);
    setNotice({
      tone: 'info',
      title: 'Local copy kept unchanged',
      message:
        'Your local notebook and pending operations remain safely preserved on this device. No local data or cloud history was modified.',
    });
  }, []);

  const reviewConflict = useCallback(async () => {
    if (!notebook || !link || syncing) return;
    if (!cloudCompatibility.compatible) {
      setNotice({
        tone: 'warning',
        title: 'Cloud sync does not support mixed-cell notebooks yet',
        message: cloudCompatibility.message,
      });
      return;
    }
    if (link.syncState === 'revoked') {
      setNotice({
        tone: 'warning',
        title: 'Cloud access revoked',
        message:
          'Cloud access to this notebook was revoked. Your local notebook remains editable offline.',
      });
      return;
    }
    if (cloudState.kind !== 'authenticated') {
      setNotice({
        tone: 'warning',
        title: 'Sign in required to review conflict',
        message: 'Sign in with Google from Cloud Account before inspecting remote cloud revisions.',
      });
      return;
    }
    if (link.linkedAccountUserId.toLowerCase() !== cloudState.user.id.toLowerCase()) {
      setNotice({
        tone: 'error',
        title: 'Different cloud account signed in',
        message:
          'This notebook is linked to a different Google account. Switch to the linked account before reviewing conflict details.',
      });
      return;
    }
    if (hasUnsavedWork) {
      setNotice({
        tone: 'warning',
        title: 'Save local changes first',
        message:
          'Save your local editor edits before reviewing conflict details so the preview compares your committed local notebook and durable outbox.',
      });
      return;
    }

    const startId = notebook.id;
    setNotice(null);
    setConflictReview(Object.freeze({ kind: 'loading', stage: 'checking' }));

    try {
      const [currentLink, currentOutbox] = await Promise.all([
        getCloudLink(startId),
        listOutboxOperations(startId),
      ]);
      if (activeIdRef.current !== startId) return;
      const effectiveLink = currentLink ?? link;
      if (effectiveLink.syncState === 'revoked') {
        setLink(effectiveLink);
        setConflictReview(INITIAL_CONFLICT_REVIEW);
        return;
      }
      setPendingOps(currentOutbox);

      const res = await downloadAndPlanConflictResolution({
        cloudNotebookId: effectiveLink.cloudNotebookId,
        localNotebook: notebook,
        lastSyncedRemoteRevision: effectiveLink.lastSyncedRemoteRevision,
        pendingOutboxOps: currentOutbox.map(
          (rec) => rec.envelope as unknown as ClientDocumentOperation,
        ),
        onStageChange: (stage) => {
          if (activeIdRef.current === startId) {
            setConflictReview(Object.freeze({ kind: 'loading', stage }));
          }
        },
      });
      if (activeIdRef.current !== startId) return;

      if (!res.ok) {
        const err = res.error;
        if (err.kind === 'revoked') {
          const revoked = await markCloudLinkRevoked(startId);
          if (activeIdRef.current !== startId) return;
          if (revoked) setLink(revoked);
          setConflictReview(INITIAL_CONFLICT_REVIEW);
          setNotice({
            tone: 'warning',
            title: 'Cloud access revoked',
            message: err.message,
          });
          return;
        }
        if (err.kind === 'remote_changed') {
          setConflictReview(
            Object.freeze({
              kind: 'stale',
              previousHeadRevision: err.previousHeadRevision,
              currentHeadRevision: err.currentHeadRevision,
              reason: 'remote_head_changed',
              message: err.message,
            }),
          );
          return;
        }
        if (err.kind === 'unavailable') {
          setServerUnavailable(true);
        }
        setConflictReview(
          Object.freeze({
            kind: 'error',
            title:
              err.kind === 'verification_failed'
                ? 'Remote verification failed'
                : err.kind === 'rate_limited'
                  ? 'Cloud API rate limited'
                  : err.kind === 'unauthenticated'
                    ? 'Sign-in required'
                    : err.kind === 'forbidden'
                      ? 'Permission denied'
                      : err.kind === 'local_invalid'
                        ? 'Local notebook invalid for sync'
                        : 'Could not load conflict details',
            message: err.message,
            retryAfterSeconds: err.kind === 'rate_limited' ? err.retryAfterSeconds : null,
          }),
        );
        return;
      }

      setServerUnavailable(false);
      setConflictReview(
        Object.freeze({
          kind: 'ready',
          result: res.value,
          previewPrepared: false,
          previewPreparedAt: null,
          rechecking: false,
        }),
      );
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setConflictReview(
        Object.freeze({
          kind: 'error',
          title: 'Conflict review failed',
          message:
            error instanceof Error
              ? error.message
              : 'Unexpected error while analyzing remote conflict. Your local notebook and outbox remain untouched.',
        }),
      );
    }
  }, [cloudCompatibility, cloudState, hasUnsavedWork, link, notebook, syncing]);

  const recheckConflictRemoteState = useCallback(async () => {
    if (!notebook || !link || syncing) return;
    if (cloudState.kind !== 'authenticated') {
      setNotice({
        tone: 'warning',
        title: 'Sign in required',
        message: 'Sign in with Google before rechecking remote cloud state.',
      });
      return;
    }
    if (link.linkedAccountUserId.toLowerCase() !== cloudState.user.id.toLowerCase()) {
      setNotice({
        tone: 'error',
        title: 'Different cloud account signed in',
        message: 'Switch back to the linked Google account before rechecking remote state.',
      });
      return;
    }

    const currentReview = conflictReviewRef.current;
    const expectedHead =
      currentReview.kind === 'ready'
        ? currentReview.result.plan.remoteHeadRevision
        : currentReview.kind === 'stale'
          ? currentReview.previousHeadRevision
          : link.lastSyncedRemoteRevision;

    const startId = notebook.id;
    setNotice(null);
    if (currentReview.kind === 'ready') {
      setConflictReview(Object.freeze({ ...currentReview, rechecking: true }));
    }

    const stateRes = await getCloudSyncState(link.cloudNotebookId);
    if (activeIdRef.current !== startId) return;

    if (!stateRes.ok) {
      if (stateRes.error.kind === 'not_found') {
        const revoked = await markCloudLinkRevoked(startId);
        if (activeIdRef.current !== startId) return;
        if (revoked) setLink(revoked);
        setConflictReview(INITIAL_CONFLICT_REVIEW);
        setNotice(noticeFromSyncError(stateRes.error));
        return;
      }
      if (currentReview.kind === 'ready') {
        setConflictReview(Object.freeze({ ...currentReview, rechecking: false }));
      }
      if (
        stateRes.error.kind === 'sync_disabled' ||
        stateRes.error.kind === 'schema_not_ready' ||
        stateRes.error.kind === 'unavailable' ||
        stateRes.error.kind === 'network' ||
        stateRes.error.kind === 'timeout'
      ) {
        setServerUnavailable(true);
      }
      setNotice(noticeFromSyncError(stateRes.error));
      return;
    }

    setServerUnavailable(false);
    const liveHead = stateRes.state.documentHeadRevision;
    if (currentReview.kind === 'ready' && liveHead !== expectedHead) {
      setConflictReview(
        Object.freeze({
          kind: 'stale',
          previousHeadRevision: expectedHead,
          currentHeadRevision: liveHead,
          reason: 'remote_head_changed',
          message: `Cloud head revision changed from r${expectedHead} to r${liveHead}. The previous conflict preview is now stale and was rejected — click Review conflict details to inspect r${liveHead}.`,
        }),
      );
      return;
    }

    if (currentReview.kind === 'ready') {
      setConflictReview(Object.freeze({ ...currentReview, rechecking: false }));
    }
    // IMPORTANT: Never clear `link.syncState === 'conflict'` merely because the server is reachable.
    setNotice({
      tone: 'info',
      title: 'Remote state rechecked',
      message: `Cloud head is still at revision r${liveHead} (last synced r${link.lastSyncedRemoteRevision}). Conflict status remains active and your local notebook is untouched.`,
    });
  }, [cloudState, link, notebook, syncing]);

  const prepareConflictPreview = useCallback(async () => {
    if (!notebook || !link || syncing) return;
    if (!cloudCompatibility.compatible) {
      setNotice({
        tone: 'warning',
        title: 'Cloud sync does not support mixed-cell notebooks yet',
        message: cloudCompatibility.message,
      });
      return;
    }
    const currentReview = conflictReviewRef.current;
    if (currentReview.kind !== 'ready') return;
    const { plan } = currentReview.result;
    if (!plan.proposedDocument) return;

    if (cloudState.kind !== 'authenticated') {
      setNotice({
        tone: 'warning',
        title: 'Sign in required',
        message: 'Sign in with Google before verifying the conflict-preserving preview.',
      });
      return;
    }
    if (link.linkedAccountUserId.toLowerCase() !== cloudState.user.id.toLowerCase()) {
      setNotice({
        tone: 'error',
        title: 'Different cloud account signed in',
        message: 'Switch back to the linked Google account before verifying this preview.',
      });
      return;
    }
    if (hasUnsavedWork) {
      setNotice({
        tone: 'warning',
        title: 'Unsaved editor edits present',
        message:
          'Save or revert unsaved editor edits, then run Review conflict details again so the preview matches your saved notebook.',
      });
      return;
    }

    const startId = notebook.id;
    setNotice(null);
    setConflictReview(Object.freeze({ ...currentReview, rechecking: true }));

    // Verify local revision + durable outbox still match the exact proposal binding.
    const currentOutbox = await listOutboxOperations(startId);
    if (activeIdRef.current !== startId) return;
    const localContextCheck = isProposalStillValidForContext(plan, {
      cloudNotebookId: link.cloudNotebookId,
      remoteHeadRevision: plan.remoteHeadRevision,
      localRevision: notebook.revision,
      outboxClientOpIds: currentOutbox.map((op) => op.clientOpId),
    });
    if (!localContextCheck.valid) {
      setConflictReview(
        Object.freeze({
          kind: 'stale',
          previousHeadRevision: plan.remoteHeadRevision,
          currentHeadRevision: null,
          reason: 'local_state_changed',
          message: localContextCheck.message,
        }),
      );
      return;
    }

    // Re-check live remote head revision right before marking the Phase 2A preview verified.
    const stateRes = await getCloudSyncState(link.cloudNotebookId);
    if (activeIdRef.current !== startId) return;
    if (!stateRes.ok) {
      if (stateRes.error.kind === 'not_found') {
        const revoked = await markCloudLinkRevoked(startId);
        if (activeIdRef.current !== startId) return;
        if (revoked) setLink(revoked);
        setConflictReview(INITIAL_CONFLICT_REVIEW);
        setNotice(noticeFromSyncError(stateRes.error));
        return;
      }
      setConflictReview(Object.freeze({ ...currentReview, rechecking: false }));
      setNotice(noticeFromSyncError(stateRes.error));
      return;
    }

    const remoteContextCheck = isProposalStillValidForContext(plan, {
      cloudNotebookId: link.cloudNotebookId,
      remoteHeadRevision: stateRes.state.documentHeadRevision,
      localRevision: notebook.revision,
      outboxClientOpIds: currentOutbox.map((op) => op.clientOpId),
    });
    if (!remoteContextCheck.valid) {
      setConflictReview(
        Object.freeze({
          kind: 'stale',
          previousHeadRevision: plan.remoteHeadRevision,
          currentHeadRevision: stateRes.state.documentHeadRevision,
          reason: 'remote_head_changed',
          message: remoteContextCheck.message,
        }),
      );
      return;
    }

    // Phase 2A STRICT NON-MUTATING PREVIEW: ZERO IndexedDB writes, ZERO operation pushes.
    const preparedAt = new Date().toISOString();
    setConflictReview(
      Object.freeze({
        ...currentReview,
        previewPrepared: true,
        previewPreparedAt: preparedAt,
        rechecking: false,
      }),
    );
    setNotice({
      tone: 'info',
      title: 'Conflict-preserving preview verified (read-only)',
      message: `Verified against cloud revision r${plan.remoteHeadRevision} (fingerprint ${plan.proposalFingerprint.slice(0, 12)}). No local notebook data, outbox operations, or cloud revisions were modified in Phase 2A.`,
    });
  }, [cloudCompatibility, cloudState, hasUnsavedWork, link, notebook, syncing]);

  const pendingBootstrapBlockReason = useMemo<PendingBootstrapBlockReason>(() => {
    if (!pendingBootstrap) return null;
    if (cloudState.kind !== 'authenticated') return 'signed_out';
    if (cloudState.user.id.toLowerCase() !== pendingBootstrap.linkedAccountUserId.toLowerCase()) {
      return 'account_mismatch';
    }
    if (hasUnsavedWork) return 'unsaved_work';
    if (
      !cloudCompatibility.compatible ||
      !pendingBootstrapContentMatches ||
      notebook?.revision !== pendingBootstrap.localRevision
    ) {
      return 'local_changed';
    }
    return null;
  }, [
    cloudCompatibility.compatible,
    cloudState,
    hasUnsavedWork,
    notebook?.revision,
    pendingBootstrap,
    pendingBootstrapContentMatches,
  ]);

  const displayStatus = useMemo<CloudSyncDisplayStatus>(() => {
    if (syncing || linkFlow.phase === 'bootstrapping' || linkFlow.phase === 'inspecting') {
      return 'syncing';
    }
    if (link) {
      if (link.syncState === 'revoked') return 'revoked';
      if (link.syncState === 'conflict') return 'conflict';
      if (serverUnavailable) return 'unavailable';
      if (pendingOps.length > 0 || link.syncState === 'pending') return 'pending';
      return 'linked';
    }
    if (serverUnavailable) return 'unavailable';
    if (pendingBootstrap || linkFlow.phase === 'awaiting_confirmation') {
      return 'awaiting_confirmation';
    }
    if (linkFlow.phase === 'loading_candidates' || linkFlow.phase === 'selecting') {
      return 'ready_to_link';
    }
    return 'local_only';
  }, [link, linkFlow.phase, pendingBootstrap, pendingOps.length, serverUnavailable, syncing]);

  return {
    loadingLocal,
    cloudCompatibility,
    link,
    pendingBootstrap,
    pendingBootstrapBlockReason,
    pendingOps,
    syncing,
    displayStatus,
    linkFlow,
    conflictReview,
    notice,
    lastSyncedSummary,
    refreshLocalState,
    startLinkFlow,
    selectCandidateCloudNotebook,
    confirmBootstrapLink,
    retryPendingBootstrap,
    discardPendingBootstrap,
    cancelLinkFlow,
    syncNow,
    reviewConflict,
    recheckConflictRemoteState,
    prepareConflictPreview,
    keepLocalCopyUnchanged,
    cancelConflictReview,
    clearNotice,
  };
}
