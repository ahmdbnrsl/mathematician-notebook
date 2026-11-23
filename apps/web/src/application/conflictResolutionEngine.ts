/**
 * CLOUD-01C Phase 2A — Pure Conflict Detection, Classification & Non-Mutating
 * Conflict-Preserving Resolution Planning Engine.
 *
 * Non-negotiable invariants (DEC-SYNC-06 / DEC-005 / DEC-023):
 * - Conflicting research source is NEVER silently discarded (no silent LWW).
 * - Common ancestor is STRICTLY verified from a verified snapshot + contiguous ops
 *   AND verified against local/remote lineage — NEVER inferred from revision numbers.
 * - Zero IndexedDB mutations and zero automatic pushes/rebases.
 * - Zero cell execution or untrusted HTML rendering; previews are sanitized plain text.
 * - Acyclic `'data'` DAG is strictly enforced; cycle-inducing edges are explicitly
 *   quarantined for user review while cyclic `'reference'` edges remain permitted.
 * - Missing-parent `'data'` edges (`DEC-005`) are preserved without silent deletion.
 * - If any conflict cannot be reliably classified, returns explicit `status: 'unresolved'`
 *   with reasons and suggested manual actions instead of inventing a merge.
 */

import { sortEdges, validateNotebookEdges, type Notebook } from '../storage';
import {
  getCloudSnapshot,
  getCloudSyncState,
  listCloudOperations,
  type CloudDocumentSyncError,
  type CloudDocumentSyncState,
  type CloudSyncClientOptions,
  type CommittedCloudOperation,
} from './cloudDocumentSyncClient';
import type { CloudNotebookRole } from './cloudNotebooksClient';
import {
  HYDRATION_OPS_PAGE_LIMIT,
  MAX_HYDRATION_PAGES,
  applySingleCommittedOperation,
  validateRemoteSharedDocument,
  verifyRemoteSnapshot,
  type RemoteVerificationErrorCode,
} from './remoteHydrationEngine';
import {
  MAX_POSTGRES_INTEGER_REVISION,
  SYNC_DOCUMENT_SCHEMA_VERSION,
  canonicalizeSharedDocument,
  computeSnapshotSha256Hex,
  convertLocalNotebookToSharedDocument,
  formatByteSize,
  type ClientDocumentOperation,
  type SharedDocumentCell,
  type SharedDocumentEdge,
  type SharedNotebookDocument,
} from './syncDocumentAdapter';

const LOCAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const UTF8_ENCODER = new TextEncoder();

export type ConflictCategory =
  | 'same_cell_edit'
  | 'local_edit_vs_remote_delete'
  | 'remote_edit_vs_local_delete'
  | 'cell_order_conflict'
  | 'edge_conflict'
  | 'data_dependency_cycle'
  | 'missing_parent_retained'
  | 'missing_common_ancestor'
  | 'local_lineage_mismatch'
  | 'unsupported_history'
  | 'viewer_readonly'
  | 'no_divergence';

export type ConflictResolutionStatus =
  | 'safe_merge'
  | 'conflict_copies_required'
  | 'unresolved';

export type AncestorUnavailableReason =
  | 'snapshot_past_base_revision'
  | 'remote_history_rewound'
  | 'missing_base_snapshot'
  | 'remote_not_bootstrapped';

export interface ConflictFinding {
  readonly id: string;
  readonly category: ConflictCategory;
  readonly severity: 'info' | 'warning' | 'blocking';
  readonly title: string;
  readonly detail: string;
  readonly cellId?: string;
  readonly conflictCopyCellId?: string;
  readonly edgeId?: string;
  readonly ancestorPreview?: string | null;
  readonly localPreview?: string | null;
  readonly remotePreview?: string | null;
}

export interface ProposedConflictCopy {
  readonly conflictCopyCellId: string;
  readonly originalCellId: string;
  readonly reason:
    | 'same_cell_edit'
    | 'local_edit_vs_remote_delete'
    | 'remote_edit_vs_local_delete';
  readonly preservedBranch: 'local' | 'remote';
  readonly keptCanonicalBranch: 'remote';
  readonly restoredInPlace: boolean;
  readonly attributionLabel: string;
  readonly source: string;
  readonly sourcePreview: string;
  readonly canonicalRemoteSource: string | null;
  readonly canonicalRemotePreview: string | null;
}

export type QuarantinedEdgeReason =
  | 'data_dependency_cycle'
  | 'edge_definition_conflict'
  | 'local_edge_edit_vs_remote_delete'
  | 'edge_id_collision'
  | 'duplicate_edge_tuple'
  | 'target_cell_deleted'
  | 'source_cell_deleted';

export interface QuarantinedEdge {
  readonly edge: SharedDocumentEdge;
  readonly origin: 'local' | 'remote';
  readonly reason: QuarantinedEdgeReason;
  readonly detail: string;
}

export interface IndependentChangeSummary {
  readonly localEditedCellIds: readonly string[];
  readonly localAddedCellIds: readonly string[];
  readonly localDeletedCellIds: readonly string[];
  readonly remoteEditedCellIds: readonly string[];
  readonly remoteAddedCellIds: readonly string[];
  readonly remoteDeletedCellIds: readonly string[];
  readonly localEdgeAdditions: number;
  readonly remoteEdgeAdditions: number;
}

export interface ConflictAnalysisInput {
  readonly cloudNotebookId: string;
  readonly accessRole: CloudNotebookRole;
  readonly lastSyncedRemoteRevision: number;
  readonly remoteHeadRevision: number;
  readonly localRevision: number;
  readonly ancestorDocument: SharedNotebookDocument | null;
  readonly ancestorUnavailableReason?: AncestorUnavailableReason | null;
  readonly localDocument: SharedNotebookDocument;
  readonly remoteHeadDocument: SharedNotebookDocument;
  readonly localOperations: readonly ClientDocumentOperation[];
  readonly remoteOperations: readonly CommittedCloudOperation[];
  readonly verifyLocalLineage?: boolean;
  readonly verifyRemoteLineage?: boolean;
}

export interface ConflictResolutionPlan {
  readonly cloudNotebookId: string;
  readonly accessRole: CloudNotebookRole;
  readonly status: ConflictResolutionStatus;
  readonly provablySafeAutoPreserve: boolean;
  readonly allSourcesPreserved: boolean;
  readonly canPushInFuturePhase: boolean;
  readonly lastSyncedRemoteRevision: number;
  readonly remoteHeadRevision: number;
  readonly localRevision: number;
  readonly pendingOutboxCount: number;
  readonly outboxClientOpIds: readonly string[];
  readonly remoteOperationsCount: number;
  readonly ancestorVerified: boolean;
  readonly ancestorSha256: string | null;
  readonly localSha256: string;
  readonly remoteHeadSha256: string;
  readonly proposedDocument: SharedNotebookDocument | null;
  readonly proposedByteSize: number | null;
  readonly proposedSha256: string | null;
  readonly proposalFingerprint: string;
  readonly categories: readonly ConflictCategory[];
  readonly findings: readonly ConflictFinding[];
  readonly conflictCopies: readonly ProposedConflictCopy[];
  readonly quarantinedEdges: readonly QuarantinedEdge[];
  readonly independentChanges: IndependentChangeSummary;
  readonly unresolvedReasons: readonly string[];
  readonly suggestedManualActions: readonly string[];
}

export type ConflictReviewStage = 'checking' | 'downloading' | 'analyzing';

export type ConflictFetchError =
  | { readonly kind: 'revoked'; readonly message: string }
  | { readonly kind: 'unauthenticated'; readonly message: string }
  | { readonly kind: 'forbidden'; readonly message: string }
  | {
      readonly kind: 'rate_limited';
      readonly message: string;
      readonly retryAfterSeconds: number | null;
    }
  | { readonly kind: 'unavailable'; readonly message: string }
  | {
      readonly kind: 'remote_changed';
      readonly previousHeadRevision: number;
      readonly currentHeadRevision: number;
      readonly message: string;
    }
  | {
      readonly kind: 'verification_failed';
      readonly code: RemoteVerificationErrorCode;
      readonly message: string;
    }
  | {
      readonly kind: 'local_invalid';
      readonly message: string;
    };

export interface VerifiedConflictReviewResult {
  readonly remoteState: CloudDocumentSyncState;
  readonly snapshotRevision: number;
  readonly plan: ConflictResolutionPlan;
  readonly verifiedAt: string;
}

export type ConflictDownloadResult =
  | Readonly<{ ok: true; value: VerifiedConflictReviewResult }>
  | Readonly<{ ok: false; error: ConflictFetchError }>;

/**
 * Produces a strictly plain-text, bounded preview string for untrusted local/remote cell
 * sources. Never interprets HTML, Markdown, or executable code.
 */
export function sanitizePlainTextPreview(source: string, maxChars = 280): string {
  // Strip ASCII control chars except \n and \t so untrusted text cannot corrupt terminal/UI rendering.
  const cleaned = source
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return '(Empty Markdown cell)';
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
}

async function sha256HexOfString(text: string): Promise<string> {
  const bytes = UTF8_ENCODER.encode(text);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function edgeEquals(a: SharedDocumentEdge, b: SharedDocumentEdge): boolean {
  return a.kind === b.kind && a.source === b.source && a.target === b.target;
}

function edgeTupleKey(edge: Pick<SharedDocumentEdge, 'kind' | 'source' | 'target'>): string {
  return `${edge.kind}\u0000${edge.source}\u0000${edge.target}`;
}

/**
 * Deterministically allocates a valid, collision-free conflict-copy cell ID
 * matching `^[A-Za-z0-9_-]{1,128}$` that collides with no existing cell or edge ID.
 */
function allocateConflictCopyCellId(
  originalCellId: string,
  tag: 'local' | 'restored',
  shortHash: string,
  usedIds: Set<string>,
): string {
  const safeBase = originalCellId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 72) || 'cell';
  const suffix = `_${tag}_${shortHash.slice(0, 10)}`;
  let candidate = `conflict_${safeBase}${suffix}`.slice(0, 128);
  let counter = 2;
  while (usedIds.has(candidate) || !LOCAL_ID_PATTERN.test(candidate)) {
    const disambig = `_${counter}`;
    const prefixMax = Math.max(1, 128 - disambig.length);
    candidate = `conflict_${safeBase}${suffix}`.slice(0, prefixMax) + disambig;
    counter += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function replayOperationsSequentially(
  baseDocument: SharedNotebookDocument,
  operations: readonly CommittedCloudOperation[],
  notebookId: string,
): { readonly ok: true; readonly document: SharedNotebookDocument } | { readonly ok: false; readonly message: string } {
  let doc = baseDocument;
  for (const op of operations) {
    if (op.opType === 'document.bootstrap') {
      return {
        ok: false,
        message: `Unexpected document.bootstrap operation encountered during conflict lineage replay (rev ${op.revision}).`,
      };
    }
    const applied = applySingleCommittedOperation(doc, op, notebookId);
    if (!applied.ok) {
      return { ok: false, message: applied.message };
    }
    doc = applied.value;
  }
  return { ok: true, document: doc };
}

function adaptClientOpsToSyntheticCommitted(
  cloudNotebookId: string,
  localOperations: readonly ClientDocumentOperation[],
): readonly CommittedCloudOperation[] {
  return localOperations.map((op, index) =>
    Object.freeze({
      notebookId: cloudNotebookId,
      revision: index + 1,
      clientOpId: op.clientOpId,
      actorUserId: 'local-outbox',
      opType: op.opType,
      payload: op.payload as unknown as Readonly<Record<string, unknown>>,
      createdAt: '',
    }),
  );
}

function buildProposalFingerprintPayload(args: {
  readonly cloudNotebookId: string;
  readonly lastSyncedRemoteRevision: number;
  readonly remoteHeadRevision: number;
  readonly localRevision: number;
  readonly ancestorSha256: string | null;
  readonly localSha256: string;
  readonly remoteHeadSha256: string;
  readonly proposedSha256: string | null;
  readonly outboxClientOpIds: readonly string[];
  readonly status: ConflictResolutionStatus;
}): string {
  return JSON.stringify({
    ancestorSha256: args.ancestorSha256,
    cloudNotebookId: args.cloudNotebookId.toLowerCase(),
    lastSyncedRemoteRevision: args.lastSyncedRemoteRevision,
    localRevision: args.localRevision,
    localSha256: args.localSha256,
    outboxClientOpIds: args.outboxClientOpIds,
    proposedSha256: args.proposedSha256,
    remoteHeadRevision: args.remoteHeadRevision,
    remoteHeadSha256: args.remoteHeadSha256,
    status: args.status,
  });
}

function uniqueCategories(findings: readonly ConflictFinding[]): readonly ConflictCategory[] {
  const seen = new Set<ConflictCategory>();
  const ordered: ConflictCategory[] = [];
  for (const finding of findings) {
    if (!seen.has(finding.category)) {
      seen.add(finding.category);
      ordered.push(finding.category);
    }
  }
  return Object.freeze(ordered);
}

function emptyIndependentSummary(): IndependentChangeSummary {
  return Object.freeze({
    localEditedCellIds: Object.freeze([]),
    localAddedCellIds: Object.freeze([]),
    localDeletedCellIds: Object.freeze([]),
    remoteEditedCellIds: Object.freeze([]),
    remoteAddedCellIds: Object.freeze([]),
    remoteDeletedCellIds: Object.freeze([]),
    localEdgeAdditions: 0,
    remoteEdgeAdditions: 0,
  });
}

function buildUnresolvedComparisonFindings(
  localDocument: SharedNotebookDocument,
  remoteHeadDocument: SharedNotebookDocument,
): readonly ConflictFinding[] {
  const findings: ConflictFinding[] = [];
  const localById = new Map(localDocument.cells.map((c) => [c.id, c]));
  const remoteById = new Map(remoteHeadDocument.cells.map((c) => [c.id, c]));
  const seenIds = new Set<string>([...localById.keys(), ...remoteById.keys()]);

  for (const cellId of seenIds) {
    const localCell = localById.get(cellId) ?? null;
    const remoteCell = remoteById.get(cellId) ?? null;
    if (localCell && remoteCell && localCell.source !== remoteCell.source) {
      findings.push(
        Object.freeze({
          id: `diff-cell-${cellId}`,
          category: 'same_cell_edit',
          severity: 'warning',
          title: `Cell '${cellId}' differs between local and remote`,
          detail:
            'Without a verified common ancestor, Sigmath Notebook cannot determine which side edited this cell or merge them automatically. Both versions are shown below as plain text.',
          cellId,
          ancestorPreview: null,
          localPreview: sanitizePlainTextPreview(localCell.source),
          remotePreview: sanitizePlainTextPreview(remoteCell.source),
        }),
      );
    }
  }
  return Object.freeze(findings);
}

/**
 * Pure deterministic conflict classifier and non-mutating resolution planner.
 * Performs ZERO network calls and ZERO IndexedDB writes.
 */
export async function analyzeAndPlanConflictResolution(
  input: ConflictAnalysisInput,
): Promise<ConflictResolutionPlan> {
  const normalizedCloudId = input.cloudNotebookId.toLowerCase();
  const outboxClientOpIds = Object.freeze(input.localOperations.map((op) => op.clientOpId));
  const canPushInFuturePhase =
    input.accessRole === 'owner' || input.accessRole === 'editor';

  // Helper to construct a strictly typed unresolved plan with immutable fingerprint.
  async function finalizeUnresolved(args: {
    readonly category: ConflictCategory;
    readonly title: string;
    readonly reasons: readonly string[];
    readonly manualActions: readonly string[];
    readonly extraFindings?: readonly ConflictFinding[];
    readonly localSha256: string;
    readonly remoteHeadSha256: string;
    readonly ancestorSha256: string | null;
  }): Promise<ConflictResolutionPlan> {
    const findings: ConflictFinding[] = [
      Object.freeze({
        id: `unresolved-${args.category}`,
        category: args.category,
        severity: 'blocking',
        title: args.title,
        detail: args.reasons.join(' '),
      }),
      ...(args.extraFindings ?? []),
    ];
    if (input.accessRole === 'viewer') {
      findings.push(
        Object.freeze({
          id: 'viewer-readonly',
          category: 'viewer_readonly',
          severity: 'warning',
          title: 'Cloud role is Viewer (read-only)',
          detail:
            'Your cloud membership role is Viewer. Even after reviewing remote changes, pushing merged edits to this cloud notebook requires Editor or Owner permission.',
        }),
      );
    }
    const fingerprint = await sha256HexOfString(
      buildProposalFingerprintPayload({
        cloudNotebookId: normalizedCloudId,
        lastSyncedRemoteRevision: input.lastSyncedRemoteRevision,
        remoteHeadRevision: input.remoteHeadRevision,
        localRevision: input.localRevision,
        ancestorSha256: args.ancestorSha256,
        localSha256: args.localSha256,
        remoteHeadSha256: args.remoteHeadSha256,
        proposedSha256: null,
        outboxClientOpIds,
        status: 'unresolved',
      }),
    );
    return Object.freeze({
      cloudNotebookId: normalizedCloudId,
      accessRole: input.accessRole,
      status: 'unresolved' as const,
      provablySafeAutoPreserve: false,
      allSourcesPreserved: false,
      canPushInFuturePhase,
      lastSyncedRemoteRevision: input.lastSyncedRemoteRevision,
      remoteHeadRevision: input.remoteHeadRevision,
      localRevision: input.localRevision,
      pendingOutboxCount: input.localOperations.length,
      outboxClientOpIds,
      remoteOperationsCount: input.remoteOperations.length,
      ancestorVerified: false,
      ancestorSha256: args.ancestorSha256,
      localSha256: args.localSha256,
      remoteHeadSha256: args.remoteHeadSha256,
      proposedDocument: null,
      proposedByteSize: null,
      proposedSha256: null,
      proposalFingerprint: fingerprint,
      categories: uniqueCategories(findings),
      findings: Object.freeze(findings),
      conflictCopies: Object.freeze([]),
      quarantinedEdges: Object.freeze([]),
      independentChanges: emptyIndependentSummary(),
      unresolvedReasons: Object.freeze([...args.reasons]),
      suggestedManualActions: Object.freeze([...args.manualActions]),
    });
  }

  // 1. Validate local and remote documents strictly before any analysis.
  const localValid = validateRemoteSharedDocument(input.localDocument, normalizedCloudId);
  const remoteValid = validateRemoteSharedDocument(input.remoteHeadDocument, normalizedCloudId);
  const fallbackLocalSha = localValid.ok
    ? await computeSnapshotSha256Hex(localValid.value.document)
    : await sha256HexOfString(JSON.stringify(input.localDocument ?? null));
  const fallbackRemoteSha = remoteValid.ok
    ? await computeSnapshotSha256Hex(remoteValid.value.document)
    : await sha256HexOfString(JSON.stringify(input.remoteHeadDocument ?? null));

  if (!localValid.ok) {
    return finalizeUnresolved({
      category: 'unsupported_history',
      title: 'Local notebook document cannot be classified for cloud merge',
      reasons: [localValid.message],
      manualActions: [
        'Keep your local copy unchanged and fix the invalid local notebook structure before reviewing conflicts again.',
      ],
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      ancestorSha256: null,
    });
  }

  if (!remoteValid.ok) {
    return finalizeUnresolved({
      category: 'unsupported_history',
      title: 'Remote cloud document uses unsupported schema, cell types, or invalid structure',
      reasons: [remoteValid.message],
      manualActions: [
        'Keep your local copy unchanged.',
        'Do not overwrite remote history; verify that all clients use compatible Markdown schemaVersion 2 documents.',
      ],
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      ancestorSha256: null,
    });
  }

  const localDoc = localValid.value.document;
  const remoteDoc = remoteValid.value.document;

  if (
    !Number.isSafeInteger(input.lastSyncedRemoteRevision) ||
    !Number.isSafeInteger(input.remoteHeadRevision) ||
    input.lastSyncedRemoteRevision < 1 ||
    input.remoteHeadRevision < 1 ||
    input.remoteHeadRevision < input.lastSyncedRemoteRevision
  ) {
    return finalizeUnresolved({
      category: 'missing_common_ancestor',
      title: 'Remote revision history is inconsistent with last synced revision',
      reasons: [
        `Cloud head revision r${input.remoteHeadRevision} cannot be reconciled with last confirmed local link revision r${input.lastSyncedRemoteRevision}.`,
      ],
      manualActions: [
        'Keep your local copy unchanged.',
        'Download the remote cloud notebook as a separate local copy from Cloud Notebooks if you want to compare them manually.',
      ],
      extraFindings: buildUnresolvedComparisonFindings(localDoc, remoteDoc),
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      ancestorSha256: null,
    });
  }

  // 2. Common ancestor MUST be explicitly verified — NEVER inferred from revision numbers!
  if (!input.ancestorDocument) {
    const reasonText =
      input.ancestorUnavailableReason === 'snapshot_past_base_revision'
        ? `The cloud server's earliest available snapshot is newer than your last confirmed revision r${input.lastSyncedRemoteRevision}, so the exact common ancestor cannot be reconstructed.`
        : input.ancestorUnavailableReason === 'remote_history_rewound'
          ? `Remote cloud revision r${input.remoteHeadRevision} is behind your last confirmed revision r${input.lastSyncedRemoteRevision}.`
          : `The verified common ancestor at revision r${input.lastSyncedRemoteRevision} is unavailable.`;

    return finalizeUnresolved({
      category: 'missing_common_ancestor',
      title: 'Verified common ancestor unavailable — automatic merge blocked',
      reasons: [reasonText],
      manualActions: [
        'Keep your local copy unchanged — none of your local edits or queued outbox operations were modified.',
        'Download the latest cloud notebook as a separate local copy from Cloud Notebooks to compare both notebooks side by side.',
      ],
      extraFindings: buildUnresolvedComparisonFindings(localDoc, remoteDoc),
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      ancestorSha256: null,
    });
  }

  const ancestorValid = validateRemoteSharedDocument(input.ancestorDocument, normalizedCloudId);
  if (!ancestorValid.ok) {
    return finalizeUnresolved({
      category: 'unsupported_history',
      title: 'Common ancestor document failed structural verification',
      reasons: [ancestorValid.message],
      manualActions: ['Keep your local copy unchanged and inspect remote history manually.'],
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      ancestorSha256: null,
    });
  }

  const ancestorDoc = ancestorValid.value.document;
  const ancestorSha256 = await computeSnapshotSha256Hex(ancestorDoc);

  // 3. Verify local lineage: replaying local durable outbox ops onto ancestor MUST yield localDoc.
  if (input.verifyLocalLineage !== false) {
    const localReplay = replayOperationsSequentially(
      ancestorDoc,
      adaptClientOpsToSyntheticCommitted(normalizedCloudId, input.localOperations),
      normalizedCloudId,
    );
    if (!localReplay.ok) {
      return finalizeUnresolved({
        category: 'unsupported_history',
        title: 'Pending local operations could not be replayed onto the common ancestor',
        reasons: [localReplay.message],
        manualActions: [
          'Keep your local copy unchanged. Your saved local notebook and durable outbox remain intact.',
          'Download the cloud notebook as a separate local copy to compare manually.',
        ],
        extraFindings: buildUnresolvedComparisonFindings(localDoc, remoteDoc),
        localSha256: fallbackLocalSha,
        remoteHeadSha256: fallbackRemoteSha,
        ancestorSha256,
      });
    }
    if (canonicalizeSharedDocument(localReplay.document) !== canonicalizeSharedDocument(localDoc)) {
      return finalizeUnresolved({
        category: 'local_lineage_mismatch',
        title: 'Local notebook state does not match ancestor plus pending outbox operations',
        reasons: [
          `Replaying ${input.localOperations.length} pending outbox operation(s) onto verified revision r${input.lastSyncedRemoteRevision} did not match your current saved local notebook (v${input.localRevision}). Sigmath Notebook will not guess a merge base.`,
        ],
        manualActions: [
          'Keep your local copy unchanged so no local research is lost.',
          'Download the remote cloud notebook as a separate local copy from Cloud Notebooks and reconcile manually.',
        ],
        extraFindings: buildUnresolvedComparisonFindings(localDoc, remoteDoc),
        localSha256: fallbackLocalSha,
        remoteHeadSha256: fallbackRemoteSha,
        ancestorSha256,
      });
    }
  }

  // 4. Verify remote lineage: replaying remote ops onto ancestor MUST yield remoteDoc.
  if (input.verifyRemoteLineage !== false) {
    const remoteReplay = replayOperationsSequentially(
      ancestorDoc,
      input.remoteOperations,
      normalizedCloudId,
    );
    if (!remoteReplay.ok) {
      return finalizeUnresolved({
        category: 'unsupported_history',
        title: 'Remote operations could not be replayed cleanly onto the common ancestor',
        reasons: [remoteReplay.message],
        manualActions: [
          'Keep your local copy unchanged.',
          'Wait for remote history verification or download the remote notebook as a separate local copy.',
        ],
        localSha256: fallbackLocalSha,
        remoteHeadSha256: fallbackRemoteSha,
        ancestorSha256,
      });
    }
    if (canonicalizeSharedDocument(remoteReplay.document) !== canonicalizeSharedDocument(remoteDoc)) {
      return finalizeUnresolved({
        category: 'local_lineage_mismatch',
        title: 'Remote head document does not match ancestor plus downloaded operations',
        reasons: [
          `Replaying remote operations r${input.lastSyncedRemoteRevision + 1}..r${input.remoteHeadRevision} onto r${input.lastSyncedRemoteRevision} did not match the verified remote head.`,
        ],
        manualActions: [
          'Recheck remote state and retry conflict review.',
          'Keep your local copy unchanged in the meantime.',
        ],
        localSha256: fallbackLocalSha,
        remoteHeadSha256: fallbackRemoteSha,
        ancestorSha256,
      });
    }
  }

  // 5. Three-way deterministic cell analysis & conflict-preserving planning (DEC-SYNC-06).
  const ancestorCells = new Map(ancestorDoc.cells.map((c) => [c.id, c]));
  const localCells = new Map(localDoc.cells.map((c) => [c.id, c]));
  const remoteCells = new Map(remoteDoc.cells.map((c) => [c.id, c]));

  const allCellIdsOrdered: string[] = [];
  const seenCellIdSet = new Set<string>();
  for (const list of [ancestorDoc.cells, remoteDoc.cells, localDoc.cells]) {
    for (const c of list) {
      if (!seenCellIdSet.has(c.id)) {
        seenCellIdSet.add(c.id);
        allCellIdsOrdered.push(c.id);
      }
    }
  }

  // Reserve EVERY known cell ID and edge ID so generated conflict copies NEVER collide.
  const usedIds = new Set<string>([
    normalizedCloudId,
    ...seenCellIdSet,
    ...ancestorDoc.edges.map((e) => e.id),
    ...localDoc.edges.map((e) => e.id),
    ...remoteDoc.edges.map((e) => e.id),
  ]);

  const findings: ConflictFinding[] = [];
  const conflictCopies: ProposedConflictCopy[] = [];
  const proposedCellContentById = new Map<string, SharedDocumentCell>();
  const conflictCopyPlacementAfter = new Map<string, string[]>(); // anchorCellId -> conflictCopyIds
  const unanchoredConflictCopies: string[] = [];

  const localEditedCellIds: string[] = [];
  const localAddedCellIds: string[] = [];
  const localDeletedCellIds: string[] = [];
  const remoteEditedCellIds: string[] = [];
  const remoteAddedCellIds: string[] = [];
  const remoteDeletedCellIds: string[] = [];

  // Track every competing non-empty source version so we can prove zero source loss!
  const requiredPreservedSources: Array<{ readonly branch: 'local' | 'remote'; readonly cellId: string; readonly source: string }> = [];

  for (const cellId of allCellIdsOrdered) {
    const baseCell = ancestorCells.get(cellId) ?? null;
    const localCell = localCells.get(cellId) ?? null;
    const remoteCell = remoteCells.get(cellId) ?? null;

    if (baseCell) {
      const localChanged = localCell !== null && localCell.source !== baseCell.source;
      const remoteChanged = remoteCell !== null && remoteCell.source !== baseCell.source;

      if (localCell && remoteCell) {
        if (!localChanged && !remoteChanged) {
          proposedCellContentById.set(cellId, remoteCell);
        } else if (localChanged && !remoteChanged) {
          localEditedCellIds.push(cellId);
          proposedCellContentById.set(cellId, localCell);
          requiredPreservedSources.push({ branch: 'local', cellId, source: localCell.source });
        } else if (!localChanged && remoteChanged) {
          remoteEditedCellIds.push(cellId);
          proposedCellContentById.set(cellId, remoteCell);
          requiredPreservedSources.push({ branch: 'remote', cellId, source: remoteCell.source });
        } else if (localCell.source === remoteCell.source) {
          // Both sides converged to identical content.
          proposedCellContentById.set(cellId, remoteCell);
          requiredPreservedSources.push({ branch: 'remote', cellId, source: remoteCell.source });
        } else {
          // SAME-CELL CONCURRENT EDIT: Keep canonical remote on cellId AND preserve verbatim local in conflict copy!
          const copyHash = await sha256HexOfString(`${cellId}\u0000${localCell.source}\u0000${remoteCell.source}`);
          const conflictCopyCellId = allocateConflictCopyCellId(cellId, 'local', copyHash, usedIds);

          proposedCellContentById.set(cellId, remoteCell);
          proposedCellContentById.set(
            conflictCopyCellId,
            Object.freeze({
              id: conflictCopyCellId,
              type: 'markdown' as const,
              source: localCell.source,
              order: 0,
            }),
          );
          const list = conflictCopyPlacementAfter.get(cellId) ?? [];
          list.push(conflictCopyCellId);
          conflictCopyPlacementAfter.set(cellId, list);

          requiredPreservedSources.push({ branch: 'remote', cellId, source: remoteCell.source });
          requiredPreservedSources.push({ branch: 'local', cellId, source: localCell.source });

          conflictCopies.push(
            Object.freeze({
              conflictCopyCellId,
              originalCellId: cellId,
              reason: 'same_cell_edit',
              preservedBranch: 'local',
              keptCanonicalBranch: 'remote',
              restoredInPlace: false,
              attributionLabel: `Local edits preserved as conflict copy alongside canonical remote r${input.remoteHeadRevision}`,
              source: localCell.source,
              sourcePreview: sanitizePlainTextPreview(localCell.source),
              canonicalRemoteSource: remoteCell.source,
              canonicalRemotePreview: sanitizePlainTextPreview(remoteCell.source),
            }),
          );
          findings.push(
            Object.freeze({
              id: `same-cell-${cellId}`,
              category: 'same_cell_edit',
              severity: 'warning',
              title: `Concurrent edits to cell '${cellId}'`,
              detail: `Both your local notebook and cloud revision r${input.remoteHeadRevision} modified cell '${cellId}'. Canonical remote text stays on '${cellId}' and your full local text is preserved in conflict-copy cell '${conflictCopyCellId}'.`,
              cellId,
              conflictCopyCellId,
              ancestorPreview: sanitizePlainTextPreview(baseCell.source),
              localPreview: sanitizePlainTextPreview(localCell.source),
              remotePreview: sanitizePlainTextPreview(remoteCell.source),
            }),
          );
        }
      } else if (localCell && !remoteCell) {
        // Remote deleted cellId.
        if (!localChanged) {
          remoteDeletedCellIds.push(cellId);
        } else {
          // LOCAL EDIT VS REMOTE DELETE: Preserve verbatim local source in restoration conflict-copy cell!
          const copyHash = await sha256HexOfString(`restore\u0000${cellId}\u0000${localCell.source}`);
          const conflictCopyCellId = allocateConflictCopyCellId(cellId, 'restored', copyHash, usedIds);

          proposedCellContentById.set(
            conflictCopyCellId,
            Object.freeze({
              id: conflictCopyCellId,
              type: 'markdown' as const,
              source: localCell.source,
              order: 0,
            }),
          );
          // Anchor near nearest surviving predecessor from localDoc.cells.
          const localIdx = localDoc.cells.findIndex((c) => c.id === cellId);
          let nearestAnchor: string | null = null;
          for (let j = localIdx - 1; j >= 0; j -= 1) {
            const predId = localDoc.cells[j].id;
            if (remoteCells.has(predId) || localCells.has(predId)) {
              if (predId !== cellId) {
                nearestAnchor = predId;
                break;
              }
            }
          }
          if (nearestAnchor) {
            const list = conflictCopyPlacementAfter.get(nearestAnchor) ?? [];
            list.push(conflictCopyCellId);
            conflictCopyPlacementAfter.set(nearestAnchor, list);
          } else {
            unanchoredConflictCopies.push(conflictCopyCellId);
          }

          requiredPreservedSources.push({ branch: 'local', cellId, source: localCell.source });

          conflictCopies.push(
            Object.freeze({
              conflictCopyCellId,
              originalCellId: cellId,
              reason: 'local_edit_vs_remote_delete',
              preservedBranch: 'local',
              keptCanonicalBranch: 'remote',
              restoredInPlace: false,
              attributionLabel: `Local edits preserved in '${conflictCopyCellId}' after remote deleted '${cellId}'`,
              source: localCell.source,
              sourcePreview: sanitizePlainTextPreview(localCell.source),
              canonicalRemoteSource: null,
              canonicalRemotePreview: '(Deleted on cloud)',
            }),
          );
          findings.push(
            Object.freeze({
              id: `local-edit-remote-delete-${cellId}`,
              category: 'local_edit_vs_remote_delete',
              severity: 'warning',
              title: `Local edits to cell '${cellId}' conflict with remote deletion`,
              detail: `Cell '${cellId}' was deleted in cloud history while you edited it locally. Your local research source is preserved verbatim in conflict-copy cell '${conflictCopyCellId}'.`,
              cellId,
              conflictCopyCellId,
              ancestorPreview: sanitizePlainTextPreview(baseCell.source),
              localPreview: sanitizePlainTextPreview(localCell.source),
              remotePreview: null,
            }),
          );
        }
      } else if (!localCell && remoteCell) {
        // Local deleted cellId.
        if (!remoteChanged) {
          localDeletedCellIds.push(cellId);
        } else {
          // REMOTE EDIT VS LOCAL DELETE: Preserve canonical remote edited cell so remote edits are never discarded!
          proposedCellContentById.set(cellId, remoteCell);
          requiredPreservedSources.push({ branch: 'remote', cellId, source: remoteCell.source });

          conflictCopies.push(
            Object.freeze({
              conflictCopyCellId: cellId,
              originalCellId: cellId,
              reason: 'remote_edit_vs_local_delete',
              preservedBranch: 'remote',
              keptCanonicalBranch: 'remote',
              restoredInPlace: true,
              attributionLabel: `Remote edits at r${input.remoteHeadRevision} preserved in '${cellId}' after local deletion`,
              source: remoteCell.source,
              sourcePreview: sanitizePlainTextPreview(remoteCell.source),
              canonicalRemoteSource: remoteCell.source,
              canonicalRemotePreview: sanitizePlainTextPreview(remoteCell.source),
            }),
          );
          findings.push(
            Object.freeze({
              id: `remote-edit-local-delete-${cellId}`,
              category: 'remote_edit_vs_local_delete',
              severity: 'warning',
              title: `Remote edits to cell '${cellId}' conflict with local deletion`,
              detail: `You deleted cell '${cellId}' locally while cloud revision r${input.remoteHeadRevision} modified its content. The edited remote cell is preserved in place so no research text is silently discarded.`,
              cellId,
              conflictCopyCellId: cellId,
              ancestorPreview: sanitizePlainTextPreview(baseCell.source),
              localPreview: null,
              remotePreview: sanitizePlainTextPreview(remoteCell.source),
            }),
          );
        }
      }
    } else {
      // Cell did NOT exist in common ancestor (newly created).
      if (localCell && !remoteCell) {
        localAddedCellIds.push(cellId);
        proposedCellContentById.set(cellId, localCell);
        requiredPreservedSources.push({ branch: 'local', cellId, source: localCell.source });
      } else if (!localCell && remoteCell) {
        remoteAddedCellIds.push(cellId);
        proposedCellContentById.set(cellId, remoteCell);
        requiredPreservedSources.push({ branch: 'remote', cellId, source: remoteCell.source });
      } else if (localCell && remoteCell) {
        if (localCell.source === remoteCell.source) {
          proposedCellContentById.set(cellId, remoteCell);
          requiredPreservedSources.push({ branch: 'remote', cellId, source: remoteCell.source });
        } else {
          const copyHash = await sha256HexOfString(`create\u0000${cellId}\u0000${localCell.source}`);
          const conflictCopyCellId = allocateConflictCopyCellId(cellId, 'local', copyHash, usedIds);
          proposedCellContentById.set(cellId, remoteCell);
          proposedCellContentById.set(
            conflictCopyCellId,
            Object.freeze({
              id: conflictCopyCellId,
              type: 'markdown' as const,
              source: localCell.source,
              order: 0,
            }),
          );
          const list = conflictCopyPlacementAfter.get(cellId) ?? [];
          list.push(conflictCopyCellId);
          conflictCopyPlacementAfter.set(cellId, list);

          requiredPreservedSources.push({ branch: 'remote', cellId, source: remoteCell.source });
          requiredPreservedSources.push({ branch: 'local', cellId, source: localCell.source });

          conflictCopies.push(
            Object.freeze({
              conflictCopyCellId,
              originalCellId: cellId,
              reason: 'same_cell_edit',
              preservedBranch: 'local',
              keptCanonicalBranch: 'remote',
              restoredInPlace: false,
              attributionLabel: `Concurrent new cell '${cellId}' preserved as conflict copy '${conflictCopyCellId}'`,
              source: localCell.source,
              sourcePreview: sanitizePlainTextPreview(localCell.source),
              canonicalRemoteSource: remoteCell.source,
              canonicalRemotePreview: sanitizePlainTextPreview(remoteCell.source),
            }),
          );
          findings.push(
            Object.freeze({
              id: `same-id-insert-${cellId}`,
              category: 'same_cell_edit',
              severity: 'warning',
              title: `Both local and remote inserted cell '${cellId}' with different content`,
              detail: `Canonical remote text remains on '${cellId}', and your local version is preserved in conflict-copy cell '${conflictCopyCellId}'.`,
              cellId,
              conflictCopyCellId,
              ancestorPreview: null,
              localPreview: sanitizePlainTextPreview(localCell.source),
              remotePreview: sanitizePlainTextPreview(remoteCell.source),
            }),
          );
        }
      }
    }
  }

  // 6. Deterministic Cell Ordering & Order Conflict Detection.
  const survivingCommonAncestorIds = ancestorDoc.cells
    .map((c) => c.id)
    .filter((id) => proposedCellContentById.has(id) && localCells.has(id) && remoteCells.has(id));
  const localCommonOrder = localDoc.cells
    .map((c) => c.id)
    .filter((id) => survivingCommonAncestorIds.includes(id));
  const remoteCommonOrder = remoteDoc.cells
    .map((c) => c.id)
    .filter((id) => survivingCommonAncestorIds.includes(id));

  const sequencesDiffer = (a: readonly string[], b: readonly string[]): boolean =>
    a.length !== b.length || a.some((val, idx) => val !== b[idx]);

  const localReorderedCommon = sequencesDiffer(survivingCommonAncestorIds, localCommonOrder);
  const remoteReorderedCommon = sequencesDiffer(survivingCommonAncestorIds, remoteCommonOrder);
  const localHasReorderOp = input.localOperations.some((op) => op.opType === 'cell.reorder');
  const remoteHasReorderOp = input.remoteOperations.some((op) => op.opType === 'cell.reorder');

  const localReordered = localReorderedCommon || localHasReorderOp;
  const remoteReordered = remoteReorderedCommon || remoteHasReorderOp;

  const baseOrderIds: string[] = [];
  const placedBaseIds = new Set<string>();

  const insertAnchored = (
    targetList: string[],
    placedSet: Set<string>,
    sourceList: readonly SharedDocumentCell[],
    idsToInsert: readonly string[],
  ) => {
    for (const id of idsToInsert) {
      if (placedSet.has(id) || !proposedCellContentById.has(id)) continue;
      const idxInSource = sourceList.findIndex((c) => c.id === id);
      let insertIndex = 0;
      let foundPred = false;
      for (let j = idxInSource - 1; j >= 0; j -= 1) {
        const predId = sourceList[j].id;
        const posInTarget = targetList.indexOf(predId);
        if (posInTarget >= 0) {
          insertIndex = posInTarget + 1;
          foundPred = true;
          break;
        }
      }
      if (foundPred) {
        // Advance past cells already anchored after the same predecessor from the other branch
        // so canonical remote insertions stay ahead of local-only insertions at the same anchor.
        const sourceIdSet = new Set(sourceList.map((c) => c.id));
        while (insertIndex < targetList.length && !sourceIdSet.has(targetList[insertIndex])) {
          insertIndex += 1;
        }
      } else {
        // Insert at start if it was at index 0 in source, else append deterministically.
        insertIndex = idxInSource === 0 ? 0 : targetList.length;
      }
      targetList.splice(insertIndex, 0, id);
      placedSet.add(id);
    }
  };

  if (localReordered && !remoteReordered) {
    // Preserve local's explicit order of surviving cells, then anchor remote-only surviving cells.
    for (const c of localDoc.cells) {
      if (proposedCellContentById.has(c.id)) {
        baseOrderIds.push(c.id);
        placedBaseIds.add(c.id);
      }
    }
    const remoteOnlySurvivors = remoteDoc.cells
      .map((c) => c.id)
      .filter((id) => proposedCellContentById.has(id) && !placedBaseIds.has(id));
    insertAnchored(baseOrderIds, placedBaseIds, remoteDoc.cells, remoteOnlySurvivors);
  } else {
    // Use canonical remote order of surviving cells, then anchor local-only surviving cells.
    for (const c of remoteDoc.cells) {
      if (proposedCellContentById.has(c.id)) {
        baseOrderIds.push(c.id);
        placedBaseIds.add(c.id);
      }
    }
    const localOnlySurvivors = localDoc.cells
      .map((c) => c.id)
      .filter((id) => proposedCellContentById.has(id) && !placedBaseIds.has(id));
    insertAnchored(baseOrderIds, placedBaseIds, localDoc.cells, localOnlySurvivors);
  }

  // Detect explicit order conflict:
  // (a) Both sides reordered surviving cells into different sequences, OR
  // (b) One side reordered while the other side inserted/deleted cells.
  const orderConflictDetected =
    (localReordered && remoteReordered && sequencesDiffer(localCommonOrder, remoteCommonOrder)) ||
    (localHasReorderOp &&
      (remoteAddedCellIds.length > 0 || remoteDeletedCellIds.length > 0)) ||
    (remoteHasReorderOp &&
      (localAddedCellIds.length > 0 || localDeletedCellIds.length > 0));

  if (orderConflictDetected) {
    findings.push(
      Object.freeze({
        id: 'cell-order-conflict',
        category: 'cell_order_conflict',
        severity: 'warning',
        title: 'Concurrent cell reordering or structural positioning conflict',
        detail: `Cell ordering changed concurrently between local (${localDoc.cells.length} cells) and remote r${input.remoteHeadRevision} (${remoteDoc.cells.length} cells). All surviving cells are preserved in a deterministic proposed order for your review.`,
      }),
    );
  }

  // Splice newly allocated conflict-copy cells directly after their anchor cell (or at end).
  const finalOrderedCellIds: string[] = [];
  const emittedFinalIds = new Set<string>();
  for (const id of baseOrderIds) {
    if (!emittedFinalIds.has(id)) {
      finalOrderedCellIds.push(id);
      emittedFinalIds.add(id);
    }
    const copies = conflictCopyPlacementAfter.get(id);
    if (copies) {
      for (const copyId of copies) {
        if (!emittedFinalIds.has(copyId) && proposedCellContentById.has(copyId)) {
          finalOrderedCellIds.push(copyId);
          emittedFinalIds.add(copyId);
        }
      }
    }
  }
  for (const [anchorId, copies] of conflictCopyPlacementAfter.entries()) {
    if (!emittedFinalIds.has(anchorId)) {
      for (const copyId of copies) {
        if (!emittedFinalIds.has(copyId) && proposedCellContentById.has(copyId)) {
          finalOrderedCellIds.push(copyId);
          emittedFinalIds.add(copyId);
        }
      }
    }
  }
  for (const copyId of unanchoredConflictCopies) {
    if (!emittedFinalIds.has(copyId) && proposedCellContentById.has(copyId)) {
      finalOrderedCellIds.push(copyId);
      emittedFinalIds.add(copyId);
    }
  }
  // Safety sweep: ensure NO cell in proposedCellContentById was ever omitted.
  for (const id of proposedCellContentById.keys()) {
    if (!emittedFinalIds.has(id)) {
      finalOrderedCellIds.push(id);
      emittedFinalIds.add(id);
    }
  }

  const proposedCells: SharedDocumentCell[] = finalOrderedCellIds.map((id, index) => {
    const cell = proposedCellContentById.get(id)!;
    return Object.freeze({
      id: cell.id,
      type: 'markdown' as const,
      source: cell.source,
      order: index,
    });
  });
  const proposedCellIdSet = new Set(proposedCells.map((c) => c.id));

  // 7. Three-way Edge Merge, DEC-005 Missing-Parent Preservation & Data-DAG Cycle Quarantine.
  const ancestorEdges = new Map(ancestorDoc.edges.map((e) => [e.id, e]));
  const localEdges = new Map(localDoc.edges.map((e) => [e.id, e]));
  const remoteEdges = new Map(remoteDoc.edges.map((e) => [e.id, e]));
  const allEdgeIds = Array.from(
    new Set([...ancestorEdges.keys(), ...localEdges.keys(), ...remoteEdges.keys()]),
  ).sort(compareStrings);

  interface CandidateEdge {
    readonly edge: SharedDocumentEdge;
    readonly origin: 'shared' | 'remote' | 'local';
  }

  const candidateEdges: CandidateEdge[] = [];
  const quarantinedEdges: QuarantinedEdge[] = [];
  let localEdgeAdditions = 0;
  let remoteEdgeAdditions = 0;

  for (const edgeId of allEdgeIds) {
    const baseEdge = ancestorEdges.get(edgeId) ?? null;
    const localEdge = localEdges.get(edgeId) ?? null;
    const remoteEdge = remoteEdges.get(edgeId) ?? null;

    if (baseEdge) {
      const localModified = localEdge !== null && !edgeEquals(localEdge, baseEdge);
      const remoteModified = remoteEdge !== null && !edgeEquals(remoteEdge, baseEdge);

      if (localEdge && remoteEdge) {
        if (!localModified && !remoteModified) {
          candidateEdges.push({ edge: remoteEdge, origin: 'shared' });
        } else if (localModified && !remoteModified) {
          candidateEdges.push({ edge: localEdge, origin: 'local' });
        } else if (!localModified && remoteModified) {
          candidateEdges.push({ edge: remoteEdge, origin: 'remote' });
        } else if (edgeEquals(localEdge, remoteEdge)) {
          candidateEdges.push({ edge: remoteEdge, origin: 'remote' });
        } else {
          candidateEdges.push({ edge: remoteEdge, origin: 'remote' });
          quarantinedEdges.push(
            Object.freeze({
              edge: localEdge,
              origin: 'local',
              reason: 'edge_definition_conflict',
              detail: `Both local and remote modified edge '${edgeId}'. Remote definition (${remoteEdge.kind} ${remoteEdge.source} -> ${remoteEdge.target}) is kept; local definition (${localEdge.kind} ${localEdge.source} -> ${localEdge.target}) is quarantined for review.`,
            }),
          );
          findings.push(
            Object.freeze({
              id: `edge-conflict-${edgeId}`,
              category: 'edge_conflict',
              severity: 'warning',
              title: `Concurrent edits to dependency edge '${edgeId}'`,
              detail: `Local changed edge '${edgeId}' to ${localEdge.kind} (${localEdge.source} -> ${localEdge.target}) while remote changed it to ${remoteEdge.kind} (${remoteEdge.source} -> ${remoteEdge.target}).`,
              edgeId,
            }),
          );
        }
      } else if (localEdge && !remoteEdge) {
        if (localModified) {
          quarantinedEdges.push(
            Object.freeze({
              edge: localEdge,
              origin: 'local',
              reason: 'local_edge_edit_vs_remote_delete',
              detail: `Local modified edge '${edgeId}' (${localEdge.kind} ${localEdge.source} -> ${localEdge.target}) while remote removed it. Quarantined for review.`,
            }),
          );
          findings.push(
            Object.freeze({
              id: `edge-edit-vs-delete-${edgeId}`,
              category: 'edge_conflict',
              severity: 'warning',
              title: `Local edge edit '${edgeId}' conflicts with remote deletion`,
              detail: `Edge '${edgeId}' was modified locally (${localEdge.source} -> ${localEdge.target}) and removed remotely.`,
              edgeId,
            }),
          );
        }
      } else if (!localEdge && remoteEdge) {
        if (remoteModified) {
          candidateEdges.push({ edge: remoteEdge, origin: 'remote' });
          findings.push(
            Object.freeze({
              id: `remote-edge-edit-vs-local-delete-${edgeId}`,
              category: 'edge_conflict',
              severity: 'warning',
              title: `Remote edge edit '${edgeId}' conflicts with local deletion`,
              detail: `You deleted edge '${edgeId}' locally while remote modified it (${remoteEdge.kind} ${remoteEdge.source} -> ${remoteEdge.target}). The remote edge is preserved for review.`,
              edgeId,
            }),
          );
        }
      }
    } else {
      // Newly created edge.
      if (localEdge && !remoteEdge) {
        localEdgeAdditions += 1;
        candidateEdges.push({ edge: localEdge, origin: 'local' });
      } else if (!localEdge && remoteEdge) {
        remoteEdgeAdditions += 1;
        candidateEdges.push({ edge: remoteEdge, origin: 'remote' });
      } else if (localEdge && remoteEdge) {
        if (edgeEquals(localEdge, remoteEdge)) {
          candidateEdges.push({ edge: remoteEdge, origin: 'remote' });
        } else {
          candidateEdges.push({ edge: remoteEdge, origin: 'remote' });
          quarantinedEdges.push(
            Object.freeze({
              edge: localEdge,
              origin: 'local',
              reason: 'edge_id_collision',
              detail: `Both local and remote created edge ID '${edgeId}' with different endpoints. Remote edge is kept; local edge (${localEdge.kind} ${localEdge.source} -> ${localEdge.target}) is quarantined.`,
            }),
          );
          findings.push(
            Object.freeze({
              id: `edge-id-collision-${edgeId}`,
              category: 'edge_conflict',
              severity: 'warning',
              title: `Edge identifier '${edgeId}' created concurrently on both sides`,
              detail: `Local edge (${localEdge.source} -> ${localEdge.target}) is quarantined while remote edge (${remoteEdge.source} -> ${remoteEdge.target}) is kept.`,
              edgeId,
            }),
          );
        }
      }
    }
  }

  // Endpoint filter respecting DEC-005 (missing-parent data edges & broken reference edges retained).
  const endpointFiltered: CandidateEdge[] = [];
  for (const item of candidateEdges) {
    const { edge, origin } = item;
    if (edge.kind === 'data') {
      if (!proposedCellIdSet.has(edge.target)) {
        if (origin === 'local' || origin === 'remote') {
          quarantinedEdges.push(
            Object.freeze({
              edge,
              origin,
              reason: 'target_cell_deleted',
              detail: `Data edge '${edge.id}' (${edge.source} -> ${edge.target}) targets a cell deleted by the other branch and was quarantined.`,
            }),
          );
          findings.push(
            Object.freeze({
              id: `edge-target-deleted-${edge.id}`,
              category: 'edge_conflict',
              severity: 'warning',
              title: `Data dependency '${edge.id}' targets a deleted cell`,
              detail: `Cell '${edge.target}' was deleted on the other branch, so data edge '${edge.source} -> ${edge.target}' is quarantined for review.`,
              edgeId: edge.id,
            }),
          );
        }
        continue;
      }
      if (!proposedCellIdSet.has(edge.source)) {
        // DEC-005: Missing-parent data edge is RETAINED explicitly!
        findings.push(
          Object.freeze({
            id: `missing-parent-${edge.id}`,
            category: 'missing_parent_retained',
            severity: 'info',
            title: `Missing-parent dependency '${edge.id}' retained (DEC-005)`,
            detail: `Parent cell '${edge.source}' was deleted, while child cell '${edge.target}' survives. Data dependency '${edge.id}' is explicitly retained instead of silently deleting downstream dependencies.`,
            edgeId: edge.id,
          }),
        );
      }
      endpointFiltered.push(item);
    } else {
      // 'reference' edge: source must exist in proposed cells; target may be missing (broken ref retained).
      if (!proposedCellIdSet.has(edge.source)) {
        if (origin === 'local' || origin === 'remote') {
          quarantinedEdges.push(
            Object.freeze({
              edge,
              origin,
              reason: 'source_cell_deleted',
              detail: `Reference edge '${edge.id}' (${edge.source} -> ${edge.target}) originates from a deleted cell and was quarantined.`,
            }),
          );
          findings.push(
            Object.freeze({
              id: `ref-source-deleted-${edge.id}`,
              category: 'edge_conflict',
              severity: 'warning',
              title: `Reference link '${edge.id}' originates from a deleted cell`,
              detail: `Cell '${edge.source}' was deleted on the other branch, so reference edge '${edge.source} -> ${edge.target}' is quarantined for review.`,
              edgeId: edge.id,
            }),
          );
        }
        continue;
      }
      if (!proposedCellIdSet.has(edge.target)) {
        findings.push(
          Object.freeze({
            id: `broken-ref-${edge.id}`,
            category: 'missing_parent_retained',
            severity: 'info',
            title: `Reference link '${edge.id}' retained with missing target`,
            detail: `Target cell '${edge.target}' was deleted while referencing cell '${edge.source}' survives. Reference edge '${edge.id}' is retained for inspection.`,
            edgeId: edge.id,
          }),
        );
      }
      endpointFiltered.push(item);
    }
  }

  // Deduplicate identical (kind, source, target) tuples deterministically: shared > remote > local.
  const originPriority: Record<CandidateEdge['origin'], number> = {
    shared: 0,
    remote: 1,
    local: 2,
  };
  endpointFiltered.sort((a, b) => {
    const pDiff = originPriority[a.origin] - originPriority[b.origin];
    return pDiff !== 0 ? pDiff : compareStrings(a.edge.id, b.edge.id);
  });

  const acceptedBeforeDag: CandidateEdge[] = [];
  const seenTuples = new Set<string>();
  for (const item of endpointFiltered) {
    const key = edgeTupleKey(item.edge);
    if (seenTuples.has(key)) {
      quarantinedEdges.push(
        Object.freeze({
          edge: item.edge,
          origin: item.origin === 'local' ? 'local' : 'remote',
          reason: 'duplicate_edge_tuple',
          detail: `Edge '${item.edge.id}' duplicates an existing ${item.edge.kind} edge (${item.edge.source} -> ${item.edge.target}) and was quarantined.`,
        }),
      );
      findings.push(
        Object.freeze({
          id: `dup-edge-${item.edge.id}`,
          category: 'edge_conflict',
          severity: 'warning',
          title: `Duplicate ${item.edge.kind} edge (${item.edge.source} -> ${item.edge.target})`,
          detail: `Both branches created a ${item.edge.kind} edge from '${item.edge.source}' to '${item.edge.target}'. Duplicate edge '${item.edge.id}' is quarantined.`,
          edgeId: item.edge.id,
        }),
      );
      continue;
    }
    seenTuples.add(key);
    acceptedBeforeDag.push(item);
  }

  // Incremental DAG validation: keep canonical shared/remote edges first, then test each local edge.
  // Cyclic `'reference'` edges pass `validateNotebookEdges` cleanly and are NEVER quarantined.
  const proposedEdges: SharedDocumentEdge[] = [];
  const dagCellsInput = proposedCells.map((c) => ({
    id: c.id,
    type: 'markdown' as const,
    source: c.source,
    order: c.order,
  }));

  for (const item of acceptedBeforeDag) {
    const trialEdges = [...proposedEdges, item.edge];
    const check = validateNotebookEdges(
      normalizedCloudId,
      dagCellsInput,
      trialEdges.map((e) => ({ id: e.id, kind: e.kind, source: e.source, target: e.target })),
    );
    if (check.ok) {
      proposedEdges.push(item.edge);
    } else {
      quarantinedEdges.push(
        Object.freeze({
          edge: item.edge,
          origin: item.origin === 'local' ? 'local' : 'remote',
          reason: 'data_dependency_cycle',
          detail: `Adding ${item.origin} data edge '${item.edge.id}' (${item.edge.source} -> ${item.edge.target}) creates a cycle in the data dependency graph (${check.message}). Excluded from auto-merged DAG and quarantined for explicit user resolution.`,
        }),
      );
      findings.push(
        Object.freeze({
          id: `data-cycle-${item.edge.id}`,
          category: 'data_dependency_cycle',
          severity: 'blocking',
          title: `Data dependency cycle quarantined (${item.edge.source} -> ${item.edge.target})`,
          detail: `Combining local and remote data edges introduces a directed cycle involving edge '${item.edge.id}' (${item.edge.source} -> ${item.edge.target}). Sigmath Notebook excluded this edge from the proposed acyclic DAG and quarantined it for your review.`,
          edgeId: item.edge.id,
        }),
      );
    }
  }

  const sortedProposedEdges = sortEdges(proposedEdges).map((e) =>
    Object.freeze({
      id: e.id,
      kind: e.kind,
      source: e.source,
      target: e.target,
    }),
  );

  const candidateProposedDoc: SharedNotebookDocument = Object.freeze({
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    cells: Object.freeze(proposedCells),
    edges: Object.freeze(sortedProposedEdges),
  });

  // 8. Final structural, DAG & 4 MiB / 1,000-cell / 5,000-edge validation of proposedDocument.
  const finalValidation = validateRemoteSharedDocument(candidateProposedDoc, normalizedCloudId);
  if (!finalValidation.ok) {
    return finalizeUnresolved({
      category: 'unsupported_history',
      title: 'Conflict-preserving merge exceeds notebook sync limits',
      reasons: [
        `Preserving all competing research versions produced a document that failed validation: ${finalValidation.message}`,
      ],
      manualActions: [
        'Keep your local copy unchanged — no content was truncated or discarded.',
        'Download the remote cloud notebook as a separate local copy and split or prune cells manually so the notebook remains within the 4 MiB / 1,000-cell / 5,000-edge ceiling.',
      ],
      extraFindings: findings,
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      ancestorSha256,
    });
  }

  const proposedDocument = finalValidation.value.document;
  const proposedByteSize = finalValidation.value.byteSize;
  const proposedSha256 = await computeSnapshotSha256Hex(proposedDocument);

  // 9. Runtime DEC-SYNC-06 self-verification: prove every required local & remote edited source
  //    appears verbatim in proposedDocument.cells.
  const proposedSources = new Set(proposedDocument.cells.map((c) => c.source));
  const allSourcesPreserved = requiredPreservedSources.every((req) =>
    proposedSources.has(req.source),
  );
  if (!allSourcesPreserved) {
    return finalizeUnresolved({
      category: 'unsupported_history',
      title: 'Source preservation invariant check failed',
      reasons: [
        'Internal safety check could not verify that every edited local and remote cell source was preserved verbatim.',
      ],
      manualActions: ['Keep your local copy unchanged and compare notebooks manually.'],
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      ancestorSha256,
    });
  }

  if (input.accessRole === 'viewer') {
    findings.push(
      Object.freeze({
        id: 'viewer-readonly',
        category: 'viewer_readonly',
        severity: 'warning',
        title: 'Cloud role is Viewer (read-only)',
        detail:
          'Your membership on this cloud notebook is Viewer. You can review remote changes and keep your local copy offline, but pushing merged edits to the cloud requires Editor or Owner permission.',
      }),
    );
  }

  const hasAnyConflictCategory = findings.some(
    (f) =>
      f.category === 'same_cell_edit' ||
      f.category === 'local_edit_vs_remote_delete' ||
      f.category === 'remote_edit_vs_local_delete' ||
      f.category === 'cell_order_conflict' ||
      f.category === 'edge_conflict' ||
      f.category === 'data_dependency_cycle',
  );

  if (
    !hasAnyConflictCategory &&
    input.remoteHeadRevision === input.lastSyncedRemoteRevision &&
    input.localOperations.length === 0
  ) {
    findings.push(
      Object.freeze({
        id: 'no-divergence',
        category: 'no_divergence',
        severity: 'info',
        title: 'No competing changes detected',
        detail: `Local notebook and cloud revision r${input.remoteHeadRevision} match the verified baseline.`,
      }),
    );
  }

  const status: ConflictResolutionStatus = hasAnyConflictCategory
    ? 'conflict_copies_required'
    : 'safe_merge';
  const provablySafeAutoPreserve =
    status === 'safe_merge' &&
    conflictCopies.length === 0 &&
    quarantinedEdges.length === 0;

  const suggestedManualActions: string[] = [];
  if (status === 'safe_merge') {
    suggestedManualActions.push(
      'All local and remote changes affect disjoint parts of the notebook with a verified common ancestor and valid acyclic data graph.',
    );
    suggestedManualActions.push(
      'In Phase 2A this preview is read-only — your local notebook and outbox remain untouched until apply/rebase is introduced in Phase 2B.',
    );
  } else {
    if (conflictCopies.length > 0) {
      suggestedManualActions.push(
        `Review all ${conflictCopies.length} proposed conflict-preservation cell(s) to confirm both local and remote text are intact.`,
      );
    }
    if (quarantinedEdges.length > 0) {
      suggestedManualActions.push(
        `Review all ${quarantinedEdges.length} quarantined dependency edge(s) (including any data dependency cycle) before applying a merge in a future phase.`,
      );
    }
    suggestedManualActions.push(
      'Choose "Keep local copy unchanged" at any time to continue working offline with your local notebook and durable outbox intact.',
    );
  }
  if (input.accessRole === 'viewer') {
    suggestedManualActions.push(
      'Request Editor access from the notebook owner if you intend to upload local edits to this cloud notebook.',
    );
  }

  const proposalFingerprint = await sha256HexOfString(
    buildProposalFingerprintPayload({
      cloudNotebookId: normalizedCloudId,
      lastSyncedRemoteRevision: input.lastSyncedRemoteRevision,
      remoteHeadRevision: input.remoteHeadRevision,
      localRevision: input.localRevision,
      ancestorSha256,
      localSha256: fallbackLocalSha,
      remoteHeadSha256: fallbackRemoteSha,
      proposedSha256,
      outboxClientOpIds,
      status,
    }),
  );

  return Object.freeze({
    cloudNotebookId: normalizedCloudId,
    accessRole: input.accessRole,
    status,
    provablySafeAutoPreserve,
    allSourcesPreserved,
    canPushInFuturePhase,
    lastSyncedRemoteRevision: input.lastSyncedRemoteRevision,
    remoteHeadRevision: input.remoteHeadRevision,
    localRevision: input.localRevision,
    pendingOutboxCount: input.localOperations.length,
    outboxClientOpIds,
    remoteOperationsCount: input.remoteOperations.length,
    ancestorVerified: true,
    ancestorSha256,
    localSha256: fallbackLocalSha,
    remoteHeadSha256: fallbackRemoteSha,
    proposedDocument,
    proposedByteSize,
    proposedSha256,
    proposalFingerprint,
    categories: uniqueCategories(findings),
    findings: Object.freeze(findings),
    conflictCopies: Object.freeze(conflictCopies),
    quarantinedEdges: Object.freeze(quarantinedEdges),
    independentChanges: Object.freeze({
      localEditedCellIds: Object.freeze(localEditedCellIds),
      localAddedCellIds: Object.freeze(localAddedCellIds),
      localDeletedCellIds: Object.freeze(localDeletedCellIds),
      remoteEditedCellIds: Object.freeze(remoteEditedCellIds),
      remoteAddedCellIds: Object.freeze(remoteAddedCellIds),
      remoteDeletedCellIds: Object.freeze(remoteDeletedCellIds),
      localEdgeAdditions,
      remoteEdgeAdditions,
    }),
    unresolvedReasons: Object.freeze([]),
    suggestedManualActions: Object.freeze(suggestedManualActions),
  });
}

/**
 * Verifies whether a previously computed `ConflictResolutionPlan` is still bound to
 * the exact same cloud head revision, local revision, and pending outbox sequence.
 */
export function isProposalStillValidForContext(
  plan: ConflictResolutionPlan,
  current: {
    readonly cloudNotebookId: string;
    readonly remoteHeadRevision: number;
    readonly localRevision: number;
    readonly outboxClientOpIds: readonly string[];
  },
):
  | Readonly<{ valid: true }>
  | Readonly<{
      valid: false;
      reason: 'notebook_mismatch' | 'remote_head_changed' | 'local_state_changed';
      message: string;
    }> {
  if (plan.cloudNotebookId.toLowerCase() !== current.cloudNotebookId.toLowerCase()) {
    return Object.freeze({
      valid: false,
      reason: 'notebook_mismatch',
      message: 'This conflict proposal belongs to a different cloud notebook.',
    });
  }
  if (plan.remoteHeadRevision !== current.remoteHeadRevision) {
    return Object.freeze({
      valid: false,
      reason: 'remote_head_changed',
      message: `Cloud head revision changed from r${plan.remoteHeadRevision} to r${current.remoteHeadRevision} since this conflict review began. The outdated proposal was rejected — run Review conflict details again.`,
    });
  }
  const sameOutbox =
    plan.outboxClientOpIds.length === current.outboxClientOpIds.length &&
    plan.outboxClientOpIds.every((id, idx) => id === current.outboxClientOpIds[idx]);
  if (plan.localRevision !== current.localRevision || !sameOutbox) {
    return Object.freeze({
      valid: false,
      reason: 'local_state_changed',
      message:
        'Your local notebook or pending outbox changed since this conflict review began. Run Review conflict details again to build a fresh preview.',
    });
  }
  return Object.freeze({ valid: true });
}

function mapSyncErrorToConflictFetchError(error: CloudDocumentSyncError): ConflictFetchError {
  switch (error.kind) {
    case 'not_found':
      return {
        kind: 'revoked',
        message:
          'Cloud access was revoked or this notebook no longer exists. Your local notebook and pending edits remain safely saved on this device.',
      };
    case 'unauthenticated':
      return { kind: 'unauthenticated', message: error.message };
    case 'forbidden':
      return { kind: 'forbidden', message: error.message };
    case 'rate_limited':
      return {
        kind: 'rate_limited',
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      };
    default:
      return { kind: 'unavailable', message: error.message };
  }
}

/**
 * Explicit user-triggered remote conflict reconstruction & planning orchestrator:
 * 1. Validates local committed notebook (zero mutation).
 * 2. `GET /sync/state` → captures target remote head & membership role.
 * 3. `GET /sync/snapshot` → strictly verifies schema, forbidden keys, UTF-8 byte size, & SHA-256.
 * 4. Bounded paginated `GET /ops` from `snapshot.revision` to `targetHead` (rejects gaps,
 *    duplicates, out-of-order ops, page ceiling breaches, and concurrent head changes).
 * 5. Reconstructs verified `ancestorDocument` at `lastSyncedRemoteRevision` ONLY when
 *    `snapshot.revision <= lastSyncedRemoteRevision` (otherwise marks ancestor missing —
 *    NEVER infers an ancestor from revision numbers!) and replays `remoteHeadDocument`.
 * 6. Final `GET /sync/state` consistency recheck so stale remote heads are rejected immediately.
 * 7. Runs pure `analyzeAndPlanConflictResolution(...)` and returns an immutable plan.
 *
 * Writes ZERO data to IndexedDB and pushes ZERO operations to the server.
 */
export async function downloadAndPlanConflictResolution(args: {
  readonly cloudNotebookId: string;
  readonly localNotebook: Pick<Notebook, 'id' | 'revision' | 'title' | 'created' | 'updated'> & {
    readonly schema: 1 | 2 | 3;
    readonly cells: readonly { readonly id: string; readonly type: string; readonly source: string; readonly order: number }[];
    readonly edges?: readonly { readonly id: string; readonly kind: 'data' | 'reference'; readonly source: string; readonly target: string }[];
  };
  readonly lastSyncedRemoteRevision: number;
  readonly pendingOutboxOps: readonly ClientDocumentOperation[];
  readonly clientOptions?: CloudSyncClientOptions;
  readonly maxPages?: number;
  readonly onStageChange?: (stage: ConflictReviewStage) => void;
}): Promise<ConflictDownloadResult> {
  const maxPages = args.maxPages ?? MAX_HYDRATION_PAGES;
  const convertedLocal = convertLocalNotebookToSharedDocument(
    args.localNotebook as unknown as Parameters<typeof convertLocalNotebookToSharedDocument>[0],
  );
  if (!convertedLocal.ok) {
    return {
      ok: false,
      error: {
        kind: 'local_invalid',
        message: convertedLocal.message,
      },
    };
  }
  const localDoc = convertedLocal.value.document;

  args.onStageChange?.('checking');
  const initialStateRes = await getCloudSyncState(args.cloudNotebookId, args.clientOptions);
  if (!initialStateRes.ok) {
    return { ok: false, error: mapSyncErrorToConflictFetchError(initialStateRes.error) };
  }
  const initialState = initialStateRes.state;

  if (!initialState.bootstrapped || initialState.documentHeadRevision < 1) {
    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: args.cloudNotebookId,
      accessRole: initialState.accessRole,
      lastSyncedRemoteRevision: args.lastSyncedRemoteRevision,
      remoteHeadRevision: Math.max(0, initialState.documentHeadRevision),
      localRevision: args.localNotebook.revision,
      ancestorDocument: null,
      ancestorUnavailableReason: 'remote_not_bootstrapped',
      localDocument: localDoc,
      remoteHeadDocument: localDoc,
      localOperations: args.pendingOutboxOps,
      remoteOperations: [],
    });
    return {
      ok: true,
      value: Object.freeze({
        remoteState: initialState,
        snapshotRevision: 0,
        plan,
        verifiedAt: new Date().toISOString(),
      }),
    };
  }

  const targetHead = initialState.documentHeadRevision;
  if (
    !Number.isSafeInteger(targetHead) ||
    targetHead > MAX_POSTGRES_INTEGER_REVISION
  ) {
    return {
      ok: false,
      error: {
        kind: 'verification_failed',
        code: 'REVISION_MISMATCH',
        message: `Remote head revision '${targetHead}' exceeds supported PostgreSQL INTEGER bounds.`,
      },
    };
  }

  args.onStageChange?.('downloading');
  const snapshotRes = await getCloudSnapshot(args.cloudNotebookId, args.clientOptions);
  if (!snapshotRes.ok) {
    return { ok: false, error: mapSyncErrorToConflictFetchError(snapshotRes.error) };
  }
  const snapshot = snapshotRes.snapshot;
  if (snapshot.revision > targetHead) {
    return {
      ok: false,
      error: {
        kind: 'remote_changed',
        previousHeadRevision: targetHead,
        currentHeadRevision: snapshot.revision,
        message: `Cloud notebook advanced from r${targetHead} to r${snapshot.revision} during conflict inspection. Click Review conflict details again for a consistent view.`,
      },
    };
  }

  const verifiedSnap = await verifyRemoteSnapshot(args.cloudNotebookId, snapshot);
  if (!verifiedSnap.ok) {
    return {
      ok: false,
      error: {
        kind: 'verification_failed',
        code: verifiedSnap.code,
        message: verifiedSnap.message,
      },
    };
  }

  // Bounded paginated download of all trailing committed ops from snapshot.revision + 1 .. targetHead.
  const collectedOps: CommittedCloudOperation[] = [];
  let cursor = verifiedSnap.value.revision;
  let pageCount = 0;

  while (cursor < targetHead) {
    pageCount += 1;
    if (pageCount > maxPages) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'PAGINATION_LIMIT_EXCEEDED',
          message: `Remote operation history exceeded the ${maxPages}-page conflict download limit.`,
        },
      };
    }

    const pageRes = await listCloudOperations(
      args.cloudNotebookId,
      { afterRevision: cursor, limit: HYDRATION_OPS_PAGE_LIMIT },
      args.clientOptions,
    );
    if (!pageRes.ok) {
      return { ok: false, error: mapSyncErrorToConflictFetchError(pageRes.error) };
    }
    if (pageRes.notebookId.toLowerCase() !== args.cloudNotebookId.toLowerCase()) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'INVALID_IDENTIFIER',
          message: 'Operations page notebookId did not match the linked cloud notebook.',
        },
      };
    }
    if (pageRes.documentHeadRevision !== targetHead) {
      return {
        ok: false,
        error: {
          kind: 'remote_changed',
          previousHeadRevision: targetHead,
          currentHeadRevision: pageRes.documentHeadRevision,
          message: `Cloud notebook advanced from r${targetHead} to r${pageRes.documentHeadRevision} while downloading operations. Start a fresh conflict review.`,
        },
      };
    }
    if (pageRes.operations.length === 0) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'TRUNCATED_HISTORY',
          message: `Remote operation stream ended prematurely at r${cursor}, short of head r${targetHead}.`,
        },
      };
    }

    for (const op of pageRes.operations) {
      if (op.notebookId.toLowerCase() !== args.cloudNotebookId.toLowerCase()) {
        return {
          ok: false,
          error: {
            kind: 'verification_failed',
            code: 'INVALID_IDENTIFIER',
            message: `Operation at rev ${op.revision} belongs to a different cloud notebook.`,
          },
        };
      }
      const expectedNext = cursor + 1;
      if (op.revision === cursor) {
        return {
          ok: false,
          error: {
            kind: 'verification_failed',
            code: 'REVISION_DUPLICATE',
            message: `Duplicate remote operation at revision r${op.revision}.`,
          },
        };
      }
      if (op.revision < cursor) {
        return {
          ok: false,
          error: {
            kind: 'verification_failed',
            code: 'REVISION_OUT_OF_ORDER',
            message: `Out-of-order remote operation r${op.revision} after r${cursor}.`,
          },
        };
      }
      if (op.revision > expectedNext) {
        return {
          ok: false,
          error: {
            kind: 'verification_failed',
            code: 'REVISION_GAP',
            message: `Missing remote operation(s): expected r${expectedNext}, received r${op.revision}.`,
          },
        };
      }
      collectedOps.push(op);
      cursor = op.revision;
    }

    if (!pageRes.hasMore && cursor < targetHead) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'TRUNCATED_HISTORY',
          message: `Remote operation stream reported no further pages at r${cursor}, short of head r${targetHead}.`,
        },
      };
    }
  }

  args.onStageChange?.('analyzing');

  // Replay verified snapshot + contiguous operations, capturing exact ancestorDocument ONLY
  // if snapshot.revision <= lastSyncedRemoteRevision <= targetHead.
  let currentDoc = verifiedSnap.value.document;
  let currentRev = verifiedSnap.value.revision;
  let ancestorDocument: SharedNotebookDocument | null =
    currentRev === args.lastSyncedRemoteRevision ? currentDoc : null;
  let ancestorUnavailableReason: AncestorUnavailableReason | null = null;
  const remoteOpsAfterAncestor: CommittedCloudOperation[] = [];

  if (targetHead < args.lastSyncedRemoteRevision) {
    ancestorUnavailableReason = 'remote_history_rewound';
  } else if (verifiedSnap.value.revision > args.lastSyncedRemoteRevision) {
    ancestorUnavailableReason = 'snapshot_past_base_revision';
  }

  for (const op of collectedOps) {
    if (op.opType === 'document.bootstrap') {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: 'UNSUPPORTED_OPERATION_TYPE',
          message: `Unexpected document.bootstrap operation at trailing revision r${op.revision}.`,
        },
      };
    }
    const applied = applySingleCommittedOperation(currentDoc, op, args.cloudNotebookId);
    if (!applied.ok) {
      return {
        ok: false,
        error: {
          kind: 'verification_failed',
          code: applied.code,
          message: applied.message,
        },
      };
    }
    currentDoc = applied.value;
    currentRev = op.revision;
    if (currentRev === args.lastSyncedRemoteRevision && ancestorUnavailableReason === null) {
      ancestorDocument = currentDoc;
    } else if (currentRev > args.lastSyncedRemoteRevision) {
      remoteOpsAfterAncestor.push(op);
    }
  }

  if (currentRev !== targetHead) {
    return {
      ok: false,
      error: {
        kind: 'verification_failed',
        code: 'TRUNCATED_HISTORY',
        message: `Replayed remote history ended at r${currentRev}, short of expected head r${targetHead}.`,
      },
    };
  }

  const finalRemoteCheck = validateRemoteSharedDocument(currentDoc, args.cloudNotebookId);
  if (!finalRemoteCheck.ok) {
    return {
      ok: false,
      error: {
        kind: 'verification_failed',
        code: finalRemoteCheck.code,
        message: finalRemoteCheck.message,
      },
    };
  }

  // Final head-consistency recheck before producing any conflict plan.
  const confirmStateRes = await getCloudSyncState(args.cloudNotebookId, args.clientOptions);
  if (!confirmStateRes.ok) {
    return { ok: false, error: mapSyncErrorToConflictFetchError(confirmStateRes.error) };
  }
  if (confirmStateRes.state.documentHeadRevision !== targetHead) {
    return {
      ok: false,
      error: {
        kind: 'remote_changed',
        previousHeadRevision: targetHead,
        currentHeadRevision: confirmStateRes.state.documentHeadRevision,
        message: `Cloud notebook advanced from r${targetHead} to r${confirmStateRes.state.documentHeadRevision} before conflict analysis completed. Start a fresh conflict review.`,
      },
    };
  }

  const plan = await analyzeAndPlanConflictResolution({
    cloudNotebookId: args.cloudNotebookId,
    accessRole: confirmStateRes.state.accessRole,
    lastSyncedRemoteRevision: args.lastSyncedRemoteRevision,
    remoteHeadRevision: targetHead,
    localRevision: args.localNotebook.revision,
    ancestorDocument,
    ancestorUnavailableReason,
    localDocument: localDoc,
    remoteHeadDocument: finalRemoteCheck.value.document,
    localOperations: args.pendingOutboxOps,
    remoteOperations: Object.freeze(remoteOpsAfterAncestor),
  });

  return {
    ok: true,
    value: Object.freeze({
      remoteState: confirmStateRes.state,
      snapshotRevision: verifiedSnap.value.revision,
      plan,
      verifiedAt: new Date().toISOString(),
    }),
  };
}

export function formatConflictCategoryLabel(category: ConflictCategory): string {
  switch (category) {
    case 'same_cell_edit':
      return 'Same-cell edit';
    case 'local_edit_vs_remote_delete':
      return 'Local edit vs remote delete';
    case 'remote_edit_vs_local_delete':
      return 'Remote edit vs local delete';
    case 'cell_order_conflict':
      return 'Cell order conflict';
    case 'edge_conflict':
      return 'Edge conflict';
    case 'data_dependency_cycle':
      return 'Data dependency cycle';
    case 'missing_parent_retained':
      return 'Missing parent retained';
    case 'missing_common_ancestor':
      return 'Missing common ancestor';
    case 'local_lineage_mismatch':
      return 'Lineage mismatch';
    case 'unsupported_history':
      return 'Unsupported history';
    case 'viewer_readonly':
      return 'Viewer read-only';
    case 'no_divergence':
      return 'No divergence';
  }
}

export function formatProposedDocumentSummary(plan: ConflictResolutionPlan): string {
  if (!plan.proposedDocument || plan.proposedByteSize === null) {
    return 'No automatic merge proposal available';
  }
  const c = plan.proposedDocument.cells.length;
  const e = plan.proposedDocument.edges.length;
  return `${c} ${c === 1 ? 'cell' : 'cells'} · ${e} ${e === 1 ? 'edge' : 'edges'} · ${formatByteSize(plan.proposedByteSize)} / 4 MiB max`;
}
