/**
 * LEAN-EXEC-01B — Transient In-Memory React Controller for Opt-In Local Lean 4 Checking.
 *
 * Strictly in-memory ONLY:
 * - Never writes execution capabilities, lifecycle state, diagnostics, stdout, stderr,
 *   or exit metadata to IndexedDB `notebooks`, Schema v3 cells, Backup v3, or Cloud Sync payloads.
 * - Never triggers automatic checking on open, import, edit, save, reconnect, or graph change.
 * - Enforces single-cell eligibility guards (saved, unlinked local notebook, standalone Lean 4
 *   cell with zero incoming `'data'` edges, UTF-8 byte ceiling, connected experimental host with
 *   `lean_available: true`, and shared single-slot admission across Python and Lean).
 * - Protects against stale results by binding every check to an immutable submitted snapshot
 *   (language `'lean'`, host epoch, request ID, notebook ID, saved revision, cell ID, exact
 *   source + SHA-256, and incoming data edge IDs).
 * - Preserves active session across routine 10-second `/probe` keepalive `'checking'` states.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CloudNotebookLink, EditableNotebook } from '../storage';
import type { AuthorizedExecutionTransport, ConnectionState } from './agentClient';
import type { SharedExecutionSlotController } from './executionAdmission';
import {
  LEAN_EXEC_LIMITS,
  LEAN_EXEC_PROTOCOL_VERSION,
  cancelLeanExecution,
  computeLeanSourceSha256Hex,
  deriveLeanMathematicalOutcome,
  describeLeanTerminalReason,
  fetchLeanCapabilities,
  formatRuntimeIdentity,
  generateExecutionRequestId,
  isLeanTerminalExecutionState,
  parseLeanDiagnostics,
  pollLeanExecutionStatus,
  prepareLeanExecution,
  validateAndEncodeLeanSource,
  type LeanCapabilitiesResponse,
  type LeanCorrelationExpectation,
  type LeanExecutionStatusResponse,
  type LeanMathematicalOutcome,
  type LeanTerminalExecutionState,
  type ParsedLeanDiagnosticsResult,
} from './leanExecutionClient';
import {
  PythonExecutionClientError,
  type ActiveExecutionState,
  type ValidatedRuntimeIdentity,
} from './pythonExecutionClient';

export type LeanHostCapabilityStatus =
  | Readonly<{ kind: 'not_connected'; reason: string }>
  | Readonly<{ kind: 'checking' }>
  | Readonly<{ kind: 'diagnostic_only'; reason: string }>
  | Readonly<{ kind: 'runtime_unavailable'; hostEpoch: string; reason: string }>
  | Readonly<{ kind: 'incompatible'; reason: string }>
  | Readonly<{ kind: 'ready'; capabilities: LeanCapabilitiesResponse }>;

export type LeanEligibilityBlockCode =
  | 'host_not_connected'
  | 'host_checking'
  | 'host_diagnostic_only'
  | 'host_runtime_unavailable'
  | 'host_incompatible'
  | 'run_already_active'
  | 'notebook_unsaved'
  | 'notebook_cloud_linked'
  | 'not_lean_cell'
  | 'has_incoming_data_dependencies'
  | 'invalid_source';

export type LeanCellEligibility =
  | Readonly<{ eligible: true; byteLength: number }>
  | Readonly<{
      eligible: false;
      code: LeanEligibilityBlockCode;
      reason: string;
      byteLength: number;
    }>;

export interface SubmittedLeanSnapshot {
  readonly language: 'lean';
  readonly hostEpoch: string;
  readonly requestId: string;
  readonly sessionId: string;
  readonly notebookId: string;
  readonly notebookRevision: number;
  readonly cellId: string;
  readonly source: string;
  readonly sourceSha256: string;
  readonly incomingDataEdgeIds: readonly string[];
  readonly submittedAtIso: string;
}

export type LeanCellLifecycle =
  | 'ready'
  | ActiveExecutionState
  | LeanTerminalExecutionState
  | 'host_disconnected';

export interface LeanCellExecutionRecord {
  readonly key: string;
  readonly submitted: SubmittedLeanSnapshot;
  readonly lifecycle: ActiveExecutionState | LeanTerminalExecutionState | 'host_disconnected';
  readonly response: LeanExecutionStatusResponse | null;
  readonly diagnostics: ParsedLeanDiagnosticsResult | null;
  readonly mathematicalOutcome: LeanMathematicalOutcome | null;
  readonly notice: string | null;
  readonly cancelPending: boolean;
  readonly updatedAtIso: string;
}

export interface LeanCellExecutionView {
  readonly cellId: string;
  readonly hostStatus: LeanHostCapabilityStatus;
  readonly eligibility: LeanCellEligibility;
  readonly lifecycle: LeanCellLifecycle;
  readonly mathematicalOutcome: LeanMathematicalOutcome | null;
  readonly isActive: boolean;
  readonly isOtherRunActive: boolean;
  readonly canCheck: boolean;
  readonly canCancel: boolean;
  readonly cancelPending: boolean;
  readonly isStale: boolean;
  readonly staleReasons: readonly string[];
  readonly record: LeanCellExecutionRecord | null;
  readonly runtimeIdentity: string | null;
}

export interface LeanExecutionController {
  readonly hostStatus: LeanHostCapabilityStatus;
  readonly activeCellKey: string | null;
  readonly observedRuntime: ValidatedRuntimeIdentity | null;
  readonly disconnectedDuringRun: boolean;
  readonly refreshCapabilities: () => Promise<void>;
  readonly getCellView: (cellId: string) => LeanCellExecutionView;
  readonly checkCell: (cellId: string) => Promise<void>;
  readonly cancelCell: (cellId: string) => Promise<void>;
  readonly clearOutput: (cellId: string) => void;
}

function cellRecordKey(notebookId: string, cellId: string): string {
  return `${notebookId}:${cellId}`;
}

export function evaluateLeanCellEligibility(args: {
  readonly hostStatus: LeanHostCapabilityStatus;
  readonly activeRunKey: string | null;
  readonly activeRunLanguage?: 'python' | 'lean' | null;
  readonly notebook: EditableNotebook | null;
  readonly dirty: boolean;
  readonly hasUnsavedWork: boolean;
  readonly cloudLink: CloudNotebookLink | null;
  readonly cellId: string;
  readonly incomingDataEdgeIds: readonly string[];
}): LeanCellEligibility {
  const {
    hostStatus,
    activeRunKey,
    activeRunLanguage = null,
    notebook,
    dirty,
    hasUnsavedWork,
    cloudLink,
    cellId,
    incomingDataEdgeIds,
  } = args;

  const cell = notebook?.cells.find((c) => c.id === cellId) ?? null;
  const sourceCheck = cell
    ? validateAndEncodeLeanSource(cell.source, LEAN_EXEC_LIMITS.maxSourceUtf8Bytes)
    : { ok: false as const, message: 'Lean 4 cell not found.', byteLength: 0 };

  if (!cell || cell.type !== 'lean') {
    return Object.freeze({
      eligible: false as const,
      code: 'not_lean_cell' as const,
      reason: 'Only Lean 4 cells can be checked with the local Lean host.',
      byteLength: sourceCheck.byteLength,
    });
  }

  switch (hostStatus.kind) {
    case 'not_connected':
      return Object.freeze({
        eligible: false as const,
        code: 'host_not_connected' as const,
        reason: hostStatus.reason,
        byteLength: sourceCheck.byteLength,
      });
    case 'checking':
      return Object.freeze({
        eligible: false as const,
        code: 'host_checking' as const,
        reason: 'Checking local Lean execution host capabilities…',
        byteLength: sourceCheck.byteLength,
      });
    case 'diagnostic_only':
      return Object.freeze({
        eligible: false as const,
        code: 'host_diagnostic_only' as const,
        reason: hostStatus.reason,
        byteLength: sourceCheck.byteLength,
      });
    case 'runtime_unavailable':
      return Object.freeze({
        eligible: false as const,
        code: 'host_runtime_unavailable' as const,
        reason: hostStatus.reason,
        byteLength: sourceCheck.byteLength,
      });
    case 'incompatible':
      return Object.freeze({
        eligible: false as const,
        code: 'host_incompatible' as const,
        reason: hostStatus.reason,
        byteLength: sourceCheck.byteLength,
      });
    case 'ready':
      break;
  }

  if (activeRunKey !== null) {
    const busyReason =
      activeRunLanguage === 'python'
        ? 'A Python execution request is currently active on this host. Wait for it to finish or cancel it before checking Lean.'
        : 'Another Lean review or checking request is currently active on this host.';
    return Object.freeze({
      eligible: false as const,
      code: 'run_already_active' as const,
      reason: busyReason,
      byteLength: sourceCheck.byteLength,
    });
  }

  if (!notebook || dirty || hasUnsavedWork || notebook.revision < 1) {
    return Object.freeze({
      eligible: false as const,
      code: 'notebook_unsaved' as const,
      reason: 'Save this local notebook before checking a Lean 4 cell.',
      byteLength: sourceCheck.byteLength,
    });
  }

  if (cloudLink !== null) {
    return Object.freeze({
      eligible: false as const,
      code: 'notebook_cloud_linked' as const,
      reason:
        'Single-cell local Lean checking is currently restricted to unlinked local notebooks.',
      byteLength: sourceCheck.byteLength,
    });
  }

  if (incomingDataEdgeIds.length > 0) {
    return Object.freeze({
      eligible: false as const,
      code: 'has_incoming_data_dependencies' as const,
      reason:
        'This Lean cell has incoming data dependencies. Only standalone core Lean cells without incoming data dependencies can be checked in this slice.',
      byteLength: sourceCheck.byteLength,
    });
  }

  if (!sourceCheck.ok) {
    return Object.freeze({
      eligible: false as const,
      code: 'invalid_source' as const,
      reason: sourceCheck.message.replace(/^Python source/, 'Lean source'),
      byteLength: sourceCheck.byteLength,
    });
  }

  return Object.freeze({ eligible: true as const, byteLength: sourceCheck.byteLength });
}

/**
 * Pure stale-result evaluator comparing an immutable submitted Lean snapshot against
 * the current editor/graph/host state.
 */
export function evaluateLeanResultStaleness(args: {
  readonly submitted: SubmittedLeanSnapshot;
  readonly currentHostEpoch: string | null;
  readonly currentNotebookId: string | null;
  readonly currentNotebookRevision: number | null;
  readonly currentCellExists: boolean;
  readonly currentCellSource: string | null;
  readonly currentIncomingDataEdgeIds: readonly string[];
}): readonly string[] {
  const {
    submitted,
    currentHostEpoch,
    currentNotebookId,
    currentNotebookRevision,
    currentCellExists,
    currentCellSource,
    currentIncomingDataEdgeIds,
  } = args;

  const reasons: string[] = [];
  if (submitted.language !== 'lean') {
    reasons.push('Result language does not match Lean 4.');
  }
  if (currentNotebookId !== submitted.notebookId) {
    reasons.push('Active notebook changed since submission.');
  }
  if (!currentCellExists) {
    reasons.push('Lean cell was removed after submission.');
  } else if (currentCellSource !== submitted.source) {
    reasons.push('Lean cell source was edited after submission.');
  }
  if (
    currentNotebookRevision !== null &&
    currentNotebookRevision !== submitted.notebookRevision
  ) {
    reasons.push(
      `Saved notebook revision changed (submitted at v${submitted.notebookRevision}, now v${currentNotebookRevision}).`,
    );
  }
  if (currentHostEpoch !== null && currentHostEpoch !== submitted.hostEpoch) {
    reasons.push('Local execution host restarted with a new host epoch.');
  }
  const prevEdges = [...submitted.incomingDataEdgeIds].sort().join(',');
  const currEdges = [...currentIncomingDataEdgeIds].sort().join(',');
  if (prevEdges !== currEdges) {
    reasons.push('Incoming data dependencies changed since submission.');
  }
  return Object.freeze(reasons);
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function useLeanExecution(args: {
  readonly agentState: ConnectionState;
  readonly transport: AuthorizedExecutionTransport | null;
  readonly sharedSlot?: SharedExecutionSlotController;
  readonly activeNotebook: EditableNotebook | null;
  readonly dirty: boolean;
  readonly hasUnsavedWork: boolean;
  readonly cloudLink: CloudNotebookLink | null;
  readonly incomingDataEdgeIdsByCell: ReadonlyMap<string, readonly string[]>;
  readonly pollIntervalMs?: number;
  readonly maxPollDurationMs?: number;
}): LeanExecutionController {
  const {
    agentState,
    transport,
    sharedSlot,
    activeNotebook,
    dirty,
    hasUnsavedWork,
    cloudLink,
    incomingDataEdgeIdsByCell,
    pollIntervalMs = LEAN_EXEC_LIMITS.pollIntervalMs,
    maxPollDurationMs = LEAN_EXEC_LIMITS.maxPollDurationMs,
  } = args;

  const [hostStatus, setHostStatus] = useState<LeanHostCapabilityStatus>({
    kind: 'not_connected',
    reason: 'Lean proof checker not connected. Connect the opt-in local execution host in Local Agent.',
  });
  const [records, setRecords] = useState<Readonly<Record<string, LeanCellExecutionRecord>>>({});
  const [activeCellKey, setActiveCellKey] = useState<string | null>(null);
  const [observedRuntime, setObservedRuntime] = useState<ValidatedRuntimeIdentity | null>(null);
  const [disconnectedDuringRun, setDisconnectedDuringRun] = useState(false);

  const recordsRef = useRef(records);
  recordsRef.current = records;
  const activeRunRef = useRef<{
    readonly key: string;
    readonly submitted: SubmittedLeanSnapshot;
    readonly abort: AbortController;
  } | null>(null);
  const transportRef = useRef<AuthorizedExecutionTransport | null>(transport);
  transportRef.current = transport;
  const sharedSlotRef = useRef<SharedExecutionSlotController | undefined>(sharedSlot);
  sharedSlotRef.current = sharedSlot;
  const hostStatusRef = useRef<LeanHostCapabilityStatus>(hostStatus);
  hostStatusRef.current = hostStatus;
  const activeNotebookRef = useRef<EditableNotebook | null>(activeNotebook);
  activeNotebookRef.current = activeNotebook;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const hasUnsavedWorkRef = useRef(hasUnsavedWork);
  hasUnsavedWorkRef.current = hasUnsavedWork;
  const cloudLinkRef = useRef<CloudNotebookLink | null>(cloudLink);
  cloudLinkRef.current = cloudLink;
  const incomingEdgesRef = useRef(incomingDataEdgeIdsByCell);
  incomingEdgesRef.current = incomingDataEdgeIdsByCell;

  const capabilityAbortRef = useRef<AbortController | null>(null);

  const commitRecord = useCallback((record: LeanCellExecutionRecord) => {
    if (record.response?.runtime) {
      setObservedRuntime(record.response.runtime);
    }
    if (record.lifecycle === 'host_disconnected') {
      setDisconnectedDuringRun(true);
    }
    setRecords((prev) => {
      const next = { ...prev, [record.key]: record };
      recordsRef.current = next;
      return next;
    });
  }, []);

  const releaseActiveRun = useCallback((requestId: string) => {
    if (activeRunRef.current?.submitted.requestId === requestId) {
      activeRunRef.current = null;
      setActiveCellKey(null);
    }
    sharedSlotRef.current?.release(requestId);
  }, []);

  const isSubmittedCellDeleted = useCallback((submitted: SubmittedLeanSnapshot): boolean => {
    const latestNote = activeNotebookRef.current;
    return Boolean(
      latestNote &&
        latestNote.id === submitted.notebookId &&
        !latestNote.cells.some((c) => c.id === submitted.cellId),
    );
  }, []);

  const markActiveRunDisconnected = useCallback(
    (reason: string) => {
      const live = activeRunRef.current;
      if (!live) return;
      live.abort.abort();
      releaseActiveRun(live.submitted.requestId);
      if (isSubmittedCellDeleted(live.submitted)) return;
      const existing = recordsRef.current[live.key];
      commitRecord({
        key: live.key,
        submitted: live.submitted,
        lifecycle: 'host_disconnected',
        response: existing?.response ?? null,
        diagnostics: existing?.diagnostics ?? null,
        mathematicalOutcome: null,
        notice: reason,
        cancelPending: false,
        updatedAtIso: new Date().toISOString(),
      });
    },
    [commitRecord, isSubmittedCellDeleted, releaseActiveRun],
  );

  const probeCapabilities = useCallback(
    async (activeTransport: AuthorizedExecutionTransport) => {
      capabilityAbortRef.current?.abort();
      const abort = new AbortController();
      capabilityAbortRef.current = abort;
      setHostStatus({ kind: 'checking' });

      try {
        const caps = await fetchLeanCapabilities(activeTransport, abort.signal);
        if (abort.signal.aborted || transportRef.current?.sessionId !== activeTransport.sessionId) {
          return;
        }
        if (!caps.lean_available) {
          setHostStatus({
            kind: 'runtime_unavailable',
            hostEpoch: caps.host_epoch,
            reason:
              'Local execution host is connected, but the managed Lean 4 toolchain is unavailable or quarantined.',
          });
          return;
        }
        setHostStatus({ kind: 'ready', capabilities: caps });
      } catch (err) {
        if (abort.signal.aborted || transportRef.current?.sessionId !== activeTransport.sessionId) {
          return;
        }
        if (err instanceof PythonExecutionClientError) {
          if (err.kind === 'diagnostic_only') {
            setHostStatus({
              kind: 'diagnostic_only',
              reason:
                'Connected local agent does not expose experimental Lean 4 checking endpoints.',
            });
            return;
          }
          if (err.kind === 'protocol_error' || err.kind === 'mismatch') {
            setHostStatus({ kind: 'incompatible', reason: err.message });
            return;
          }
          if (
            err.kind === 'unauthenticated' ||
            err.kind === 'origin' ||
            err.kind === 'agent_stopping'
          ) {
            setHostStatus({ kind: 'not_connected', reason: err.message });
            return;
          }
        }
        setHostStatus({
          kind: 'not_connected',
          reason:
            err instanceof Error
              ? err.message
              : 'Could not verify local Lean execution host capabilities.',
        });
      }
    },
    [],
  );

  // Discover Lean capabilities once per authenticated local session; preserve session across routine
  // 10-second `/probe` keepalive `'checking'` states while the same transport stays valid.
  const lastProbedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const sessionAlive =
      (agentState.kind === 'connected' || agentState.kind === 'checking') && transport !== null;
    if (!sessionAlive) {
      capabilityAbortRef.current?.abort();
      lastProbedSessionRef.current = null;
      setObservedRuntime(null);
      if (agentState.kind === 'unpaired' || agentState.kind === 'pairing') {
        setDisconnectedDuringRun(false);
      }
      const reason =
        agentState.kind === 'disconnected'
          ? 'Lean proof checker not connected (local agent disconnected).'
          : agentState.kind === 'incompatible'
            ? 'Lean proof checker unavailable (local agent protocol incompatible).'
            : agentState.kind === 'error'
              ? 'Lean proof checker not connected (local agent unavailable).'
              : 'Lean proof checker not connected. Connect the opt-in local execution host in Local Agent.';
      setHostStatus({ kind: 'not_connected', reason });
      markActiveRunDisconnected(
        'Local host disconnected while Lean checking was active. Termination of any running Lean process is unconfirmed — check the native Windows host window.',
      );
      return;
    }

    if (lastProbedSessionRef.current !== transport.sessionId) {
      lastProbedSessionRef.current = transport.sessionId;
      setObservedRuntime(null);
      setDisconnectedDuringRun(false);
      void probeCapabilities(transport);
    }
  }, [agentState.kind, transport, probeCapabilities, markActiveRunDisconnected]);

  // Purge UI records for deleted cells in the active notebook so deleted-cell diagnostics never linger.
  // Do NOT prematurely abort polling or release the shared native execution slot: deleting a cell in
  // the editor does not free the native host's active slot until the host confirms a terminal state.
  useEffect(() => {
    if (!activeNotebook) return;
    const liveIds = new Set(activeNotebook.cells.map((c) => c.id));
    const prefix = `${activeNotebook.id}:`;

    setRecords((prev) => {
      let changed = false;
      const next: Record<string, LeanCellExecutionRecord> = {};
      for (const [k, rec] of Object.entries(prev)) {
        if (k.startsWith(prefix) && !liveIds.has(rec.submitted.cellId)) {
          changed = true;
          continue;
        }
        next[k] = rec;
      }
      if (!changed) return prev;
      recordsRef.current = next;
      return next;
    });
  }, [activeNotebook]);

  // Cleanup timers/requests/slot on unmount.
  useEffect(() => {
    return () => {
      capabilityAbortRef.current?.abort();
      if (activeRunRef.current) {
        const reqId = activeRunRef.current.submitted.requestId;
        activeRunRef.current.abort.abort();
        activeRunRef.current = null;
        sharedSlotRef.current?.release(reqId);
      }
    };
  }, []);

  const refreshCapabilities = useCallback(async () => {
    const activeTransport = transportRef.current;
    if (!activeTransport) return;
    lastProbedSessionRef.current = activeTransport.sessionId;
    await probeCapabilities(activeTransport);
  }, [probeCapabilities]);

  const checkCell = useCallback(
    async (cellId: string) => {
      const currentTransport = transportRef.current;
      const currentHost = hostStatusRef.current;
      const notebook = activeNotebookRef.current;
      if (!currentTransport || currentHost.kind !== 'ready' || !notebook) return;
      if (activeRunRef.current !== null) return;

      const currentSlot = sharedSlotRef.current?.activeSlot ?? null;
      const incoming = incomingEdgesRef.current.get(cellId) ?? [];
      const eligibility = evaluateLeanCellEligibility({
        hostStatus: currentHost,
        activeRunKey: currentSlot?.key ?? activeRunRef.current,
        activeRunLanguage: currentSlot?.language ?? null,
        notebook,
        dirty: dirtyRef.current,
        hasUnsavedWork: hasUnsavedWorkRef.current,
        cloudLink: cloudLinkRef.current,
        cellId,
        incomingDataEdgeIds: incoming,
      });
      if (!eligibility.eligible) return;

      const cell = notebook.cells.find((c) => c.id === cellId);
      if (!cell || cell.type !== 'lean') return;

      const key = cellRecordKey(notebook.id, cell.id);
      const requestId = generateExecutionRequestId();

      // Synchronous shared single-slot admission guard across Python and Lean
      if (sharedSlotRef.current && !sharedSlotRef.current.tryAcquire({ language: 'lean', key, requestId })) {
        return;
      }

      const abort = new AbortController();

      let digest: { readonly sha256: string };
      try {
        digest = await computeLeanSourceSha256Hex(cell.source);
      } catch (err) {
        sharedSlotRef.current?.release(requestId);
        commitRecord({
          key,
          submitted: {
            language: 'lean',
            hostEpoch: currentHost.capabilities.host_epoch,
            requestId,
            sessionId: currentTransport.sessionId,
            notebookId: notebook.id,
            notebookRevision: notebook.revision,
            cellId: cell.id,
            source: cell.source,
            sourceSha256: '0'.repeat(64),
            incomingDataEdgeIds: Object.freeze([...incoming]),
            submittedAtIso: new Date().toISOString(),
          },
          lifecycle: 'failed',
          response: null,
          diagnostics: null,
          mathematicalOutcome: null,
          notice:
            err instanceof Error
              ? err.message
              : 'Could not hash Lean source bytes via Web Crypto.',
          cancelPending: false,
          updatedAtIso: new Date().toISOString(),
        });
        return;
      }

      const submitted: SubmittedLeanSnapshot = Object.freeze({
        language: 'lean' as const,
        hostEpoch: currentHost.capabilities.host_epoch,
        requestId,
        sessionId: currentTransport.sessionId,
        notebookId: notebook.id,
        notebookRevision: notebook.revision,
        cellId: cell.id,
        source: cell.source,
        sourceSha256: digest.sha256,
        incomingDataEdgeIds: Object.freeze([...incoming]),
        submittedAtIso: new Date().toISOString(),
      });

      const correlation: LeanCorrelationExpectation = {
        language: 'lean',
        hostEpoch: submitted.hostEpoch,
        requestId: submitted.requestId,
        notebookId: submitted.notebookId,
        notebookRevision: submitted.notebookRevision,
        cellId: submitted.cellId,
        sourceSha256: submitted.sourceSha256,
      };

      activeRunRef.current = { key, submitted, abort };
      setActiveCellKey(key);
      commitRecord({
        key,
        submitted,
        lifecycle: 'awaiting_review',
        response: null,
        diagnostics: null,
        mathematicalOutcome: null,
        notice:
          'Submitted immutable Lean source snapshot. Review the source and approve or decline in the native Windows host window.',
        cancelPending: false,
        updatedAtIso: new Date().toISOString(),
      });

      const isStillLive = () =>
        !abort.signal.aborted &&
        activeRunRef.current?.submitted.requestId === submitted.requestId &&
        transportRef.current?.sessionId === submitted.sessionId;

      const finishRun = (
        lifecycle: LeanTerminalExecutionState | 'host_disconnected',
        response: LeanExecutionStatusResponse | null,
        notice: string | null,
      ) => {
        releaseActiveRun(submitted.requestId);
        // Never attach terminal result if cell was already deleted from its notebook.
        const latestNote = activeNotebookRef.current;
        if (
          latestNote &&
          latestNote.id === submitted.notebookId &&
          !latestNote.cells.some((c) => c.id === submitted.cellId)
        ) {
          return;
        }
        const diagnostics =
          response && (response.stdout !== null || response.stderr !== null)
            ? parseLeanDiagnostics(response.stdout, response.stderr, submitted.source)
            : null;
        const mathematicalOutcome =
          lifecycle === 'host_disconnected'
            ? null
            : deriveLeanMathematicalOutcome(lifecycle, diagnostics);
        commitRecord({
          key,
          submitted,
          lifecycle,
          response,
          diagnostics,
          mathematicalOutcome,
          notice,
          cancelPending: false,
          updatedAtIso: new Date().toISOString(),
        });
      };

      try {
        const prepared = await prepareLeanExecution(
          currentTransport,
          {
            version: LEAN_EXEC_PROTOCOL_VERSION,
            host_epoch: submitted.hostEpoch,
            request_id: submitted.requestId,
            notebook_id: submitted.notebookId,
            notebook_revision: submitted.notebookRevision,
            cell_id: submitted.cellId,
            source: submitted.source,
            source_sha256: submitted.sourceSha256,
          },
          abort.signal,
        );

        if (!isStillLive()) return;

        if (isLeanTerminalExecutionState(prepared.state)) {
          finishRun(
            prepared.state,
            prepared,
            describeLeanTerminalReason(prepared.state, prepared.reason),
          );
          return;
        }

        if (!isSubmittedCellDeleted(submitted)) {
          commitRecord({
            key,
            submitted,
            lifecycle: prepared.state,
            response: prepared,
            diagnostics: null,
            mathematicalOutcome: null,
            notice:
              prepared.state === 'awaiting_review'
                ? 'Awaiting manual approval in the native Windows host window.'
                : null,
            cancelPending: prepared.state === 'cancel_requested',
            updatedAtIso: new Date().toISOString(),
          });
        }

        const pollStartedAt = Date.now();
        let consecutiveErrors = 0;

        while (isStillLive()) {
          if (Date.now() - pollStartedAt >= maxPollDurationMs) {
            finishRun(
              'host_disconnected',
              recordsRef.current[key]?.response ?? null,
              'Status polling reached its bounded lifetime without a terminal result. Check the native Windows host window to confirm Lean process status.',
            );
            return;
          }

          await pause(pollIntervalMs);
          if (!isStillLive()) return;

          const activeTransport = transportRef.current;
          if (!activeTransport || activeTransport.sessionId !== submitted.sessionId) {
            finishRun(
              'host_disconnected',
              recordsRef.current[key]?.response ?? null,
              'Local host session ended during Lean checking. Process termination is unconfirmed.',
            );
            return;
          }

          try {
            const polled = await pollLeanExecutionStatus(
              activeTransport,
              correlation,
              abort.signal,
            );
            if (!isStillLive()) return;
            consecutiveErrors = 0;

            if (isLeanTerminalExecutionState(polled.state)) {
              if (
                polled.reason === 'cleanup_unconfirmed' ||
                polled.reason === 'staging_cleanup_failed'
              ) {
                setHostStatus({
                  kind: 'runtime_unavailable',
                  hostEpoch: submitted.hostEpoch,
                  reason:
                    'Local execution host is quarantined because cleanup could not be confirmed. Restart the host before checking again.',
                });
              }
              finishRun(
                polled.state,
                polled,
                describeLeanTerminalReason(polled.state, polled.reason),
              );
              return;
            }

            if (!isSubmittedCellDeleted(submitted)) {
              const existing = recordsRef.current[key];
              commitRecord({
                key,
                submitted,
                lifecycle: polled.state,
                response: polled,
                diagnostics: null,
                mathematicalOutcome: null,
                notice:
                  polled.state === 'cancel_requested'
                    ? 'Cancellation requested — awaiting native host confirmation.'
                    : polled.state === 'running'
                      ? 'Checking reviewed Lean 4 source snapshot locally.'
                      : 'Awaiting manual approval in the native Windows host window.',
                cancelPending:
                  polled.state === 'cancel_requested' || Boolean(existing?.cancelPending),
                updatedAtIso: new Date().toISOString(),
              });
            }
          } catch (pollErr) {
            if (!isStillLive()) return;
            if (pollErr instanceof PythonExecutionClientError) {
              if (
                pollErr.kind === 'protocol_error' ||
                pollErr.kind === 'mismatch' ||
                pollErr.kind === 'unknown_request' ||
                pollErr.kind === 'stale_epoch'
              ) {
                finishRun('failed', null, pollErr.message);
                return;
              }
              if (pollErr.kind === 'cleanup_unconfirmed') {
                setHostStatus({
                  kind: 'runtime_unavailable',
                  hostEpoch: submitted.hostEpoch,
                  reason: pollErr.message,
                });
                finishRun('failed', null, pollErr.message);
                return;
              }
              if (
                pollErr.kind === 'unauthenticated' ||
                pollErr.kind === 'origin' ||
                pollErr.kind === 'agent_stopping'
              ) {
                finishRun(
                  'host_disconnected',
                  recordsRef.current[key]?.response ?? null,
                  'Local host session ended or host stopped while Lean checking was active. Process termination is unconfirmed.',
                );
                return;
              }
            }
            consecutiveErrors += 1;
            if (consecutiveErrors >= LEAN_EXEC_LIMITS.maxConsecutivePollErrors) {
              finishRun(
                'host_disconnected',
                recordsRef.current[key]?.response ?? null,
                'Lost connection to the local execution host while polling Lean status. Process termination is unconfirmed — check the native Windows host window.',
              );
              return;
            }
          }
        }
      } catch (err) {
        if (!isStillLive()) return;
        if (err instanceof PythonExecutionClientError) {
          // Never automatically retry prepare when response delivery is uncertain.
          if (
            err.kind === 'unauthenticated' ||
            err.kind === 'network' ||
            err.kind === 'aborted' ||
            err.kind === 'agent_stopping'
          ) {
            finishRun(
              'host_disconnected',
              null,
              'Lost connection to the local execution host before Lean prepare confirmation. Check the native Windows host window before retrying manually.',
            );
            return;
          }
          if (err.kind === 'cleanup_unconfirmed') {
            setHostStatus({
              kind: 'runtime_unavailable',
              hostEpoch: submitted.hostEpoch,
              reason: err.message,
            });
            finishRun('failed', null, err.message);
            return;
          }
          finishRun('failed', null, err.message);
          return;
        }
        finishRun(
          'failed',
          null,
          err instanceof Error ? err.message : 'Lean checking request failed.',
        );
      }
    },
    [commitRecord, isSubmittedCellDeleted, maxPollDurationMs, pollIntervalMs, releaseActiveRun],
  );

  const cancelCell = useCallback(
    async (cellId: string) => {
      const live = activeRunRef.current;
      const notebook = activeNotebookRef.current;
      const activeTransport = transportRef.current;
      if (!live || !notebook || !activeTransport) return;
      const key = cellRecordKey(notebook.id, cellId);
      if (live.key !== key) return;

      const existing = recordsRef.current[key];
      commitRecord({
        key,
        submitted: live.submitted,
        lifecycle: 'cancel_requested',
        response: existing?.response ?? null,
        diagnostics: existing?.diagnostics ?? null,
        mathematicalOutcome: null,
        notice: 'Cancellation requested — awaiting native host confirmation.',
        cancelPending: true,
        updatedAtIso: new Date().toISOString(),
      });

      try {
        const res = await cancelLeanExecution(
          activeTransport,
          {
            language: 'lean',
            hostEpoch: live.submitted.hostEpoch,
            requestId: live.submitted.requestId,
            notebookId: live.submitted.notebookId,
            notebookRevision: live.submitted.notebookRevision,
            cellId: live.submitted.cellId,
            sourceSha256: live.submitted.sourceSha256,
          },
          live.abort.signal,
        );
        if (activeRunRef.current?.submitted.requestId !== live.submitted.requestId) return;

        if (isLeanTerminalExecutionState(res.state)) {
          live.abort.abort();
          releaseActiveRun(live.submitted.requestId);
          const diagnostics =
            res.stdout !== null || res.stderr !== null
              ? parseLeanDiagnostics(res.stdout, res.stderr, live.submitted.source)
              : null;
          commitRecord({
            key,
            submitted: live.submitted,
            lifecycle: res.state,
            response: res,
            diagnostics,
            mathematicalOutcome: deriveLeanMathematicalOutcome(res.state, diagnostics),
            notice: describeLeanTerminalReason(res.state, res.reason),
            cancelPending: false,
            updatedAtIso: new Date().toISOString(),
          });
          return;
        }

        commitRecord({
          key,
          submitted: live.submitted,
          lifecycle: res.state,
          response: res,
          diagnostics: null,
          mathematicalOutcome: null,
          notice: 'Cancellation requested — awaiting native host confirmation.',
          cancelPending: true,
          updatedAtIso: new Date().toISOString(),
        });
      } catch (err) {
        if (activeRunRef.current?.submitted.requestId !== live.submitted.requestId) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Cancellation request could not be confirmed by the local host.';
        commitRecord({
          key,
          submitted: live.submitted,
          lifecycle: existing?.lifecycle ?? 'cancel_requested',
          response: existing?.response ?? null,
          diagnostics: existing?.diagnostics ?? null,
          mathematicalOutcome: null,
          notice: `${message} Cancellation is not yet confirmed.`,
          cancelPending: false,
          updatedAtIso: new Date().toISOString(),
        });
      }
    },
    [commitRecord, releaseActiveRun],
  );

  const clearOutput = useCallback((cellId: string) => {
    const notebook = activeNotebookRef.current;
    if (!notebook) return;
    const key = cellRecordKey(notebook.id, cellId);
    if (activeRunRef.current?.key === key) return;
    setRecords((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      recordsRef.current = next;
      return next;
    });
  }, []);

  const getCellView = useCallback(
    (cellId: string): LeanCellExecutionView => {
      const notebook = activeNotebook;
      const incoming = incomingDataEdgeIdsByCell.get(cellId) ?? [];
      const key = notebook ? cellRecordKey(notebook.id, cellId) : null;
      const record = key ? (records[key] ?? null) : null;
      const isActive = key !== null && activeCellKey === key;

      const globalSlot = sharedSlot?.activeSlot ?? null;
      const effectiveActiveKey = globalSlot ? globalSlot.key : activeCellKey;
      const effectiveActiveLanguage = globalSlot
        ? globalSlot.language
        : activeCellKey
          ? 'lean'
          : null;
      const isOtherRunActive =
        effectiveActiveKey !== null &&
        !(effectiveActiveLanguage === 'lean' && effectiveActiveKey === key);

      const eligibility = evaluateLeanCellEligibility({
        hostStatus,
        activeRunKey: effectiveActiveKey,
        activeRunLanguage: effectiveActiveLanguage,
        notebook,
        dirty,
        hasUnsavedWork,
        cloudLink,
        cellId,
        incomingDataEdgeIds: incoming,
      });

      const currentCell = notebook?.cells.find((c) => c.id === cellId) ?? null;
      const currentHostEpoch =
        hostStatus.kind === 'ready'
          ? hostStatus.capabilities.host_epoch
          : hostStatus.kind === 'runtime_unavailable'
            ? hostStatus.hostEpoch
            : null;

      const staleReasons = record
        ? evaluateLeanResultStaleness({
            submitted: record.submitted,
            currentHostEpoch,
            currentNotebookId: notebook?.id ?? null,
            currentNotebookRevision: notebook?.revision ?? null,
            currentCellExists: currentCell !== null,
            currentCellSource: currentCell?.source ?? null,
            currentIncomingDataEdgeIds: incoming,
          })
        : Object.freeze([]);

      const lifecycle: LeanCellLifecycle = record ? record.lifecycle : 'ready';
      const runtimeIdentity = formatRuntimeIdentity(record?.response?.runtime ?? null);

      return Object.freeze({
        cellId,
        hostStatus,
        eligibility,
        lifecycle,
        mathematicalOutcome: record?.mathematicalOutcome ?? null,
        isActive,
        isOtherRunActive,
        canCheck: eligibility.eligible && !isActive,
        canCancel:
          isActive &&
          (lifecycle === 'awaiting_review' ||
            lifecycle === 'running' ||
            lifecycle === 'cancel_requested'),
        cancelPending: Boolean(record?.cancelPending),
        isStale: staleReasons.length > 0,
        staleReasons,
        record,
        runtimeIdentity,
      });
    },
    [
      activeCellKey,
      activeNotebook,
      cloudLink,
      dirty,
      hasUnsavedWork,
      hostStatus,
      incomingDataEdgeIdsByCell,
      records,
      sharedSlot?.activeSlot,
    ],
  );

  return {
    hostStatus,
    activeCellKey,
    observedRuntime,
    disconnectedDuringRun,
    refreshCapabilities,
    getCellView,
    checkCell,
    cancelCell,
    clearOutput,
  };
}
