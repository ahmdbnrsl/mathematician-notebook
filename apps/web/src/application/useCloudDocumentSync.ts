import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  acknowledgeSyncedOutboxBatch,
  getCloudLink,
  listCloudLinks,
  listOutboxOperations,
  markCloudLinkRevoked,
  prunePartialDuplicateOutboxOps,
  recordOutboxAttempt,
  saveCloudLink,
  updateCloudLinkState,
  type CloudNotebookLink,
  type Notebook,
  type OutboxOperationRecord,
} from '../storage';
import type { CloudAccountState } from './cloudAccountClient';
import {
  bootstrapCloudDocument,
  getCloudSyncState,
  pushCloudOperations,
  type CloudDocumentSyncError,
  type CloudDocumentSyncState,
} from './cloudDocumentSyncClient';
import { listCloudNotebooks, type CloudNotebookItem } from './cloudNotebooksClient';
import {
  buildBootstrapSnapshotEnvelope,
  buildNextOperationPushBatch,
  convertLocalNotebookToSharedDocument,
  generateStableClientOpId,
  type ClientDocumentOperation,
} from './syncDocumentAdapter';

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

export interface CloudDocumentSyncController {
  readonly loadingLocal: boolean;
  readonly link: CloudNotebookLink | null;
  readonly pendingOps: readonly OutboxOperationRecord[];
  readonly syncing: boolean;
  readonly displayStatus: CloudSyncDisplayStatus;
  readonly linkFlow: LinkFlowState;
  readonly notice: CloudSyncNotice | null;
  readonly lastSyncedSummary: string | null;
  readonly refreshLocalState: () => Promise<void>;
  readonly startLinkFlow: () => Promise<void>;
  readonly selectCandidateCloudNotebook: (cloudNotebookId: string) => Promise<void>;
  readonly confirmBootstrapLink: () => Promise<void>;
  readonly cancelLinkFlow: () => void;
  readonly syncNow: () => Promise<void>;
  readonly clearNotice: () => void;
}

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
  readonly notebook: Notebook | null;
  readonly hasUnsavedWork: boolean;
  readonly cloudState: CloudAccountState;
}): CloudDocumentSyncController {
  const { notebook, hasUnsavedWork, cloudState } = args;
  const notebookId = notebook?.id ?? null;
  const notebookRevision = notebook?.revision ?? 0;

  const [loadingLocal, setLoadingLocal] = useState(false);
  const [link, setLink] = useState<CloudNotebookLink | null>(null);
  const [pendingOps, setPendingOps] = useState<readonly OutboxOperationRecord[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [serverUnavailable, setServerUnavailable] = useState(false);
  const [linkFlow, setLinkFlow] = useState<LinkFlowState>(INITIAL_LINK_FLOW);
  const [notice, setNotice] = useState<CloudSyncNotice | null>(null);
  const [lastSyncedSummary, setLastSyncedSummary] = useState<string | null>(null);

  // Track latest notebookId across async boundaries so switching notebooks cancels stale updates.
  const activeIdRef = useRef<string | null>(notebookId);
  activeIdRef.current = notebookId;

  const refreshLocalState = useCallback(async () => {
    const id = activeIdRef.current;
    if (!id) {
      setLink(null);
      setPendingOps([]);
      setLoadingLocal(false);
      return;
    }
    setLoadingLocal(true);
    try {
      const [storedLink, storedOps] = await Promise.all([
        getCloudLink(id),
        listOutboxOperations(id),
      ]);
      if (activeIdRef.current !== id) return;
      setLink(storedLink);
      setPendingOps(storedOps);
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

  // Reset transient link-wizard state when switching to a different notebook.
  useEffect(() => {
    setLinkFlow(INITIAL_LINK_FLOW);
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
    if (link) return;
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

    const [cloudResult, existingLinks] = await Promise.all([
      listCloudNotebooks(),
      listCloudLinks().catch(() => [] as CloudNotebookLink[]),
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

    const linkedCloudIds = new Set(existingLinks.map((item) => item.cloudNotebookId.toLowerCase()));
    const eligibleOwned = cloudResult.notebooks.filter(
      (item) =>
        item.isOwner &&
        item.accessRole === 'owner' &&
        !linkedCloudIds.has(item.id.toLowerCase()),
    );

    setLinkFlow({
      phase: 'selecting',
      candidates: Object.freeze(eligibleOwned),
      selectedCloudNotebook: null,
      remoteState: null,
      snapshotByteSize: null,
      pendingBootstrapClientOpId: null,
    });
  }, [cloudState.kind, hasUnsavedWork, link, notebook, syncing]);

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
      setNotice(noticeFromSyncError(result.error));
      // Keep awaiting_confirmation & identical pendingBootstrapClientOpId so manual retry is idempotent!
      setLinkFlow((prev) => ({
        ...prev,
        phase:
          result.error.kind === 'already_bootstrapped' || result.error.kind === 'not_found'
            ? 'selecting'
            : 'awaiting_confirmation',
      }));
      return;
    }

    try {
      const savedLink = await saveCloudLink({
        localNotebookId: notebook.id,
        cloudNotebookId: destination.id,
        linkedAccountUserId: cloudState.user.id,
        syncConsentAt: new Date().toISOString(),
        lastSyncedRemoteRevision: result.documentHeadRevision,
        lastSyncedLocalRevision: notebook.revision,
        syncState: 'idle',
      });
      if (activeIdRef.current !== startId) return;
      setLink(savedLink);
      setPendingOps([]);
      setLinkFlow(INITIAL_LINK_FLOW);
      setLastSyncedSummary(
        `Cloud revision r${result.documentHeadRevision} confirmed (${new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })})`,
      );
      setNotice({
        tone: 'success',
        title: 'Cloud sync enabled',
        message: `Linked to “${destination.title}” and confirmed initial snapshot at cloud revision r${result.documentHeadRevision}. Future edits remain local until you click Sync now.`,
      });
    } catch (error) {
      if (activeIdRef.current !== startId) return;
      setNotice({
        tone: 'error',
        title: 'Could not save local link',
        message:
          error instanceof Error
            ? error.message
            : 'Cloud snapshot succeeded, but saving the local link in IndexedDB failed.',
      });
    } finally {
      if (activeIdRef.current === startId) {
        setSyncing(false);
      }
    }
  }, [cloudState, hasUnsavedWork, linkFlow, notebook, syncing]);

  const syncNow = useCallback(async () => {
    if (!notebook || !link || syncing) return;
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
  }, [cloudState, hasUnsavedWork, link, notebook, syncing]);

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
    if (linkFlow.phase === 'awaiting_confirmation') return 'awaiting_confirmation';
    if (linkFlow.phase === 'loading_candidates' || linkFlow.phase === 'selecting') {
      return 'ready_to_link';
    }
    return 'local_only';
  }, [link, linkFlow.phase, pendingOps.length, serverUnavailable, syncing]);

  return {
    loadingLocal,
    link,
    pendingOps,
    syncing,
    displayStatus,
    linkFlow,
    notice,
    lastSyncedSummary,
    refreshLocalState,
    startLinkFlow,
    selectCandidateCloudNotebook,
    confirmBootstrapLink,
    cancelLinkFlow,
    syncNow,
    clearNotice,
  };
}
