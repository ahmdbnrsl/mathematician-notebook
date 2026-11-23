import { describe, expect, it } from 'vitest';
import type { Notebook } from '../storage';
import type {
  CloudDocumentSnapshot,
  CloudDocumentSyncState,
  CommittedCloudOperation,
} from './cloudDocumentSyncClient';
import {
  analyzeAndPlanConflictResolution,
  downloadAndPlanConflictResolution,
  isProposalStillValidForContext,
  sanitizePlainTextPreview,
} from './conflictResolutionEngine';
import {
  SYNC_DOCUMENT_SCHEMA_VERSION,
  SYNC_PROTOCOL_VERSION,
  computeSnapshotSha256Hex,
  encodeCanonicalSnapshotBytes,
  type ClientDocumentOperation,
  type SharedDocumentCell,
  type SharedDocumentEdge,
  type SharedNotebookDocument,
} from './syncDocumentAdapter';

const CLOUD_ID = '11111111-1111-4111-8111-111111111111';

function makeDoc(
  cells: Array<{ id: string; source: string }>,
  edges: Array<{ id: string; kind: 'data' | 'reference'; source: string; target: string }> = [],
): SharedNotebookDocument {
  return Object.freeze({
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    cells: Object.freeze(
      cells.map(
        (c, order): SharedDocumentCell =>
          Object.freeze({
            id: c.id,
            type: 'markdown' as const,
            source: c.source,
            order,
          }),
      ),
    ),
    edges: Object.freeze(
      edges.map(
        (e): SharedDocumentEdge =>
          Object.freeze({
            id: e.id,
            kind: e.kind,
            source: e.source,
            target: e.target,
          }),
      ),
    ),
  });
}

function makeLocalNotebook(doc: SharedNotebookDocument, revision = 2): Notebook {
  return {
    id: 'local-nb-046b',
    schema: 2,
    title: 'Conflict Research Notebook',
    created: '2026-11-20T00:00:00.000Z',
    updated: '2026-11-23T00:00:00.000Z',
    revision,
    cells: doc.cells.map((c) => ({
      id: c.id,
      type: 'markdown',
      source: c.source,
      order: c.order,
    })),
    edges: doc.edges.map((e) => ({
      id: e.id,
      kind: e.kind,
      source: e.source,
      target: e.target,
    })),
  };
}

function makeClientOp(
  clientOpId: string,
  op:
    | { opType: 'cell.upsert'; payload: { cellId: string; cellType: 'markdown'; source: string; insertAfterCellId?: string | null } }
    | { opType: 'cell.delete'; payload: { cellId: string } }
    | { opType: 'cell.reorder'; payload: { orderedCellIds: readonly string[] } }
    | { opType: 'edge.upsert'; payload: { edgeId: string; kind: 'data' | 'reference'; sourceCellId: string; targetCellId: string } }
    | { opType: 'edge.delete'; payload: { edgeId: string } },
): ClientDocumentOperation {
  return Object.freeze({
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    clientOpId,
    ...op,
  }) as ClientDocumentOperation;
}

function makeCommittedOp(
  revision: number,
  clientOpId: string,
  opType: string,
  payload: Record<string, unknown>,
  notebookId = CLOUD_ID,
): CommittedCloudOperation {
  return Object.freeze({
    notebookId,
    revision,
    clientOpId,
    actorUserId: 'remote-user-2',
    opType,
    payload: Object.freeze(payload),
    createdAt: '2026-11-23T01:00:00.000Z',
  });
}

async function makeVerifiedSnapshot(
  doc: SharedNotebookDocument,
  revision: number,
  notebookId = CLOUD_ID,
): Promise<CloudDocumentSnapshot> {
  const bytes = encodeCanonicalSnapshotBytes(doc);
  const sha = await computeSnapshotSha256Hex(doc);
  return Object.freeze({
    snapshotId: `snap-${revision}`,
    notebookId,
    revision,
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    contentSha256: sha,
    byteSize: bytes.byteLength,
    document: doc,
    createdByUserId: 'owner-user-1',
    createdAt: '2026-11-23T00:00:00.000Z',
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('conflictResolutionEngine — pure Phase A & Phase B analysis and planning', () => {
  it('produces a deterministic safe_merge for independent edits on different cells', async () => {
    const ancestor = makeDoc([
      { id: 'c1', source: 'Theorem 1 (base)' },
      { id: 'c2', source: 'Lemma 1 (base)' },
    ]);
    const local = makeDoc([
      { id: 'c1', source: 'Theorem 1 (local proof)' },
      { id: 'c2', source: 'Lemma 1 (base)' },
    ]);
    const remote = makeDoc([
      { id: 'c1', source: 'Theorem 1 (base)' },
      { id: 'c2', source: 'Lemma 1 (remote refinement)' },
    ]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 3,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-op-0001', {
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: 'Theorem 1 (local proof)' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'remote-op-0001', 'cell.upsert', {
          cellId: 'c2',
          cellType: 'markdown',
          source: 'Lemma 1 (remote refinement)',
        }),
      ],
    });

    expect(plan.status).toBe('safe_merge');
    expect(plan.provablySafeAutoPreserve).toBe(true);
    expect(plan.allSourcesPreserved).toBe(true);
    expect(plan.ancestorVerified).toBe(true);
    expect(plan.conflictCopies).toHaveLength(0);
    expect(plan.quarantinedEdges).toHaveLength(0);
    expect(plan.proposedDocument?.cells.map((c) => [c.id, c.source])).toEqual([
      ['c1', 'Theorem 1 (local proof)'],
      ['c2', 'Lemma 1 (remote refinement)'],
    ]);
    expect(plan.independentChanges.localEditedCellIds).toEqual(['c1']);
    expect(plan.independentChanges.remoteEditedCellIds).toEqual(['c2']);

    // Determinism check: second invocation yields identical fingerprint.
    const plan2 = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 3,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-op-0001', {
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: 'Theorem 1 (local proof)' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'remote-op-0001', 'cell.upsert', {
          cellId: 'c2',
          cellType: 'markdown',
          source: 'Lemma 1 (remote refinement)',
        }),
      ],
    });
    expect(plan2.proposalFingerprint).toBe(plan.proposalFingerprint);
  });

  it('preserves BOTH local and remote text verbatim for same-cell concurrent edits (DEC-SYNC-06)', async () => {
    const ancestor = makeDoc([{ id: 'c1', source: 'Base conjecture' }]);
    const local = makeDoc([{ id: 'c1', source: 'Local derivation: $\\sum_{n=1}^{\\infty} n^{-2} = \\pi^2/6$' }]);
    const remote = makeDoc([{ id: 'c1', source: 'Remote derivation: Euler product proof' }]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'editor',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-edit-01', {
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: local.cells[0].source },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'remote-edit-01', 'cell.upsert', {
          cellId: 'c1',
          cellType: 'markdown',
          source: remote.cells[0].source,
        }),
      ],
    });

    expect(plan.status).toBe('conflict_copies_required');
    expect(plan.provablySafeAutoPreserve).toBe(false);
    expect(plan.allSourcesPreserved).toBe(true);
    expect(plan.categories).toContain('same_cell_edit');
    expect(plan.conflictCopies).toHaveLength(1);
    const copy = plan.conflictCopies[0];
    expect(copy.originalCellId).toBe('c1');
    expect(copy.conflictCopyCellId).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(copy.conflictCopyCellId).not.toBe('c1');
    expect(copy.source).toBe(local.cells[0].source);
    expect(copy.canonicalRemoteSource).toBe(remote.cells[0].source);

    // Canonical remote stays on original cellId; local sits immediately after as conflict copy.
    expect(plan.proposedDocument?.cells).toHaveLength(2);
    expect(plan.proposedDocument?.cells[0]).toMatchObject({
      id: 'c1',
      source: remote.cells[0].source,
      order: 0,
    });
    expect(plan.proposedDocument?.cells[1]).toMatchObject({
      id: copy.conflictCopyCellId,
      source: local.cells[0].source,
      order: 1,
    });
  });

  it('preserves local edits when remote deletes the cell (local_edit_vs_remote_delete)', async () => {
    const ancestor = makeDoc([
      { id: 'c1', source: 'Intro' },
      { id: 'c2', source: 'Draft lemma' },
    ]);
    const local = makeDoc([
      { id: 'c1', source: 'Intro' },
      { id: 'c2', source: 'Completed local proof of lemma' },
    ]);
    const remote = makeDoc([{ id: 'c1', source: 'Intro' }]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-op-edit2', {
          opType: 'cell.upsert',
          payload: { cellId: 'c2', cellType: 'markdown', source: 'Completed local proof of lemma' },
        }),
      ],
      remoteOperations: [makeCommittedOp(2, 'remote-del-2', 'cell.delete', { cellId: 'c2' })],
    });

    expect(plan.status).toBe('conflict_copies_required');
    expect(plan.allSourcesPreserved).toBe(true);
    expect(plan.categories).toContain('local_edit_vs_remote_delete');
    expect(plan.conflictCopies).toHaveLength(1);
    expect(plan.conflictCopies[0].source).toBe('Completed local proof of lemma');
    expect(plan.proposedDocument?.cells.some((c) => c.source === 'Completed local proof of lemma')).toBe(true);
  });

  it('preserves remote edits when local deletes the cell (remote_edit_vs_local_delete)', async () => {
    const ancestor = makeDoc([
      { id: 'c1', source: 'Intro' },
      { id: 'c2', source: 'Draft lemma' },
    ]);
    const local = makeDoc([{ id: 'c1', source: 'Intro' }]);
    const remote = makeDoc([
      { id: 'c1', source: 'Intro' },
      { id: 'c2', source: 'Verified remote theorem' },
    ]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-del-2', {
          opType: 'cell.delete',
          payload: { cellId: 'c2' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'remote-edit-2', 'cell.upsert', {
          cellId: 'c2',
          cellType: 'markdown',
          source: 'Verified remote theorem',
        }),
      ],
    });

    expect(plan.status).toBe('conflict_copies_required');
    expect(plan.allSourcesPreserved).toBe(true);
    expect(plan.categories).toContain('remote_edit_vs_local_delete');
    expect(plan.proposedDocument?.cells.find((c) => c.id === 'c2')?.source).toBe(
      'Verified remote theorem',
    );
  });

  it('preserves all surviving cells and emits explicit notice on concurrent cell reorder + insertion', async () => {
    const ancestor = makeDoc([
      { id: 'c1', source: 'A' },
      { id: 'c2', source: 'B' },
      { id: 'c3', source: 'C' },
    ]);
    const local = makeDoc([
      { id: 'c3', source: 'C' },
      { id: 'c1', source: 'A' },
      { id: 'c2', source: 'B' },
    ]);
    const remote = makeDoc([
      { id: 'c2', source: 'B' },
      { id: 'c1', source: 'A' },
      { id: 'c4', source: 'D (remote insert)' },
      { id: 'c3', source: 'C' },
    ]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 3,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-reord-1', {
          opType: 'cell.reorder',
          payload: { orderedCellIds: ['c3', 'c1', 'c2'] },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'remote-reord-1', 'cell.reorder', {
          orderedCellIds: ['c2', 'c1', 'c3'],
        }),
        makeCommittedOp(3, 'remote-ins-4', 'cell.upsert', {
          cellId: 'c4',
          cellType: 'markdown',
          source: 'D (remote insert)',
          insertAfterCellId: 'c1',
        }),
      ],
    });

    expect(plan.status).toBe('conflict_copies_required');
    expect(plan.categories).toContain('cell_order_conflict');
    expect(plan.proposedDocument?.cells.map((c) => c.id).sort()).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(plan.proposedDocument?.cells.map((c) => c.order)).toEqual([0, 1, 2, 3]);
  });

  it('quarantines cycle-inducing data edges while keeping valid acyclic DAG and permitting cyclic reference edges', async () => {
    const ancestor = makeDoc([
      { id: 'c1', source: 'Step 1' },
      { id: 'c2', source: 'Step 2' },
    ]);
    // Local adds data c2 -> c1 AND reference c2 -> c1.
    const local = makeDoc(
      [
        { id: 'c1', source: 'Step 1' },
        { id: 'c2', source: 'Step 2' },
      ],
      [
        { id: 'e_local_data', kind: 'data', source: 'c2', target: 'c1' },
        { id: 'e_local_ref', kind: 'reference', source: 'c2', target: 'c1' },
      ],
    );
    // Remote adds data c1 -> c2 AND reference c1 -> c2.
    const remote = makeDoc(
      [
        { id: 'c1', source: 'Step 1' },
        { id: 'c2', source: 'Step 2' },
      ],
      [
        { id: 'e_remote_data', kind: 'data', source: 'c1', target: 'c2' },
        { id: 'e_remote_ref', kind: 'reference', source: 'c1', target: 'c2' },
      ],
    );

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 3,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-e-data', {
          opType: 'edge.upsert',
          payload: { edgeId: 'e_local_data', kind: 'data', sourceCellId: 'c2', targetCellId: 'c1' },
        }),
        makeClientOp('local-e-ref', {
          opType: 'edge.upsert',
          payload: { edgeId: 'e_local_ref', kind: 'reference', sourceCellId: 'c2', targetCellId: 'c1' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'rem-e-data', 'edge.upsert', {
          edgeId: 'e_remote_data',
          kind: 'data',
          sourceCellId: 'c1',
          targetCellId: 'c2',
        }),
        makeCommittedOp(3, 'rem-e-ref', 'edge.upsert', {
          edgeId: 'e_remote_ref',
          kind: 'reference',
          sourceCellId: 'c1',
          targetCellId: 'c2',
        }),
      ],
    });

    expect(plan.status).toBe('conflict_copies_required');
    expect(plan.provablySafeAutoPreserve).toBe(false);
    expect(plan.categories).toContain('data_dependency_cycle');

    // Cycle-inducing local data edge MUST be quarantined and excluded from proposedDocument.
    expect(plan.quarantinedEdges).toHaveLength(1);
    expect(plan.quarantinedEdges[0].edge.id).toBe('e_local_data');
    expect(plan.quarantinedEdges[0].reason).toBe('data_dependency_cycle');

    const proposedEdgeIds = plan.proposedDocument?.edges.map((e) => e.id).sort();
    // Both cyclic reference edges AND remote data edge remain intact!
    expect(proposedEdgeIds).toEqual(['e_local_ref', 'e_remote_data', 'e_remote_ref']);
  });

  it('retains DEC-005 missing-parent data edge explicitly when remote deletes parent cell', async () => {
    const ancestor = makeDoc(
      [
        { id: 'parent', source: 'Definitions' },
        { id: 'child', source: 'Corollary' },
      ],
      [{ id: 'e_dep', kind: 'data', source: 'parent', target: 'child' }],
    );
    const local = makeDoc(
      [
        { id: 'parent', source: 'Definitions' },
        { id: 'child', source: 'Corollary (expanded locally)' },
      ],
      [{ id: 'e_dep', kind: 'data', source: 'parent', target: 'child' }],
    );
    const remote = makeDoc(
      [{ id: 'child', source: 'Corollary' }],
      [{ id: 'e_dep', kind: 'data', source: 'parent', target: 'child' }],
    );

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-child-edit', {
          opType: 'cell.upsert',
          payload: { cellId: 'child', cellType: 'markdown', source: 'Corollary (expanded locally)' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'remote-del-parent', 'cell.delete', { cellId: 'parent' }),
      ],
    });

    expect(plan.status).toBe('safe_merge');
    expect(plan.categories).toContain('missing_parent_retained');
    expect(plan.proposedDocument?.edges).toEqual([
      { id: 'e_dep', kind: 'data', source: 'parent', target: 'child' },
    ]);
    expect(plan.proposedDocument?.cells.find((c) => c.id === 'child')?.source).toBe(
      'Corollary (expanded locally)',
    );
  });

  it('returns explicit unresolved result when common ancestor is missing (never invents a silent merge)', async () => {
    const local = makeDoc([{ id: 'c1', source: 'Local draft' }]);
    const remote = makeDoc([{ id: 'c1', source: 'Remote compacted snapshot' }]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 5,
      localRevision: 2,
      ancestorDocument: null,
      ancestorUnavailableReason: 'snapshot_past_base_revision',
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [],
      remoteOperations: [],
    });

    expect(plan.status).toBe('unresolved');
    expect(plan.ancestorVerified).toBe(false);
    expect(plan.provablySafeAutoPreserve).toBe(false);
    expect(plan.proposedDocument).toBeNull();
    expect(plan.categories).toContain('missing_common_ancestor');
    expect(plan.unresolvedReasons.length).toBeGreaterThan(0);
    expect(plan.suggestedManualActions.length).toBeGreaterThan(0);
  });

  it('refuses to trust ancestor when local outbox lineage does not match committed local notebook', async () => {
    const ancestor = makeDoc([{ id: 'c1', source: 'Base' }]);
    // Local notebook claims edited text, yet pending outbox is empty -> lineage mismatch!
    const local = makeDoc([{ id: 'c1', source: 'Unexplained local divergence' }]);
    const remote = makeDoc([{ id: 'c1', source: 'Remote edit' }]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 3,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [],
      remoteOperations: [
        makeCommittedOp(2, 'rem-op-1', 'cell.upsert', {
          cellId: 'c1',
          cellType: 'markdown',
          source: 'Remote edit',
        }),
      ],
    });

    expect(plan.status).toBe('unresolved');
    expect(plan.categories).toContain('local_lineage_mismatch');
    expect(plan.proposedDocument).toBeNull();
  });

  it('rejects unsupported remote cell types cleanly as unresolved', async () => {
    const ancestor = makeDoc([{ id: 'c1', source: 'Base' }]);
    const unsupportedRemote = {
      schemaVersion: 2,
      cells: [{ id: 'c1', type: 'python', source: 'import os', order: 0 }],
      edges: [],
    } as unknown as SharedNotebookDocument;

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 1,
      ancestorDocument: ancestor,
      localDocument: ancestor,
      remoteHeadDocument: unsupportedRemote,
      localOperations: [],
      remoteOperations: [],
    });

    expect(plan.status).toBe('unresolved');
    expect(plan.categories).toContain('unsupported_history');
    expect(plan.proposedDocument).toBeNull();
  });

  it('flags Viewer role as read-only while still allowing non-mutating conflict inspection', async () => {
    const ancestor = makeDoc([{ id: 'c1', source: 'Base' }]);
    const local = makeDoc([{ id: 'c1', source: 'Local note' }]);
    const remote = makeDoc([{ id: 'c1', source: 'Remote note' }]);

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'viewer',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('local-v-1', {
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: 'Local note' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'remote-v-1', 'cell.upsert', {
          cellId: 'c1',
          cellType: 'markdown',
          source: 'Remote note',
        }),
      ],
    });

    expect(plan.canPushInFuturePhase).toBe(false);
    expect(plan.categories).toContain('viewer_readonly');
    expect(plan.allSourcesPreserved).toBe(true);
  });

  it('invalidates a stale proposal whenever remote head or local outbox changes', async () => {
    const ancestor = makeDoc([{ id: 'c1', source: 'Base' }]);
    const local = makeDoc([{ id: 'c1', source: 'Local' }]);
    const remote = makeDoc([{ id: 'c1', source: 'Remote' }]);
    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('op-local-1', {
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: 'Local' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'op-remote-1', 'cell.upsert', {
          cellId: 'c1',
          cellType: 'markdown',
          source: 'Remote',
        }),
      ],
    });

    expect(
      isProposalStillValidForContext(plan, {
        cloudNotebookId: CLOUD_ID,
        remoteHeadRevision: 2,
        localRevision: 2,
        outboxClientOpIds: ['op-local-1'],
      }),
    ).toEqual({ valid: true });

    const staleHead = isProposalStillValidForContext(plan, {
      cloudNotebookId: CLOUD_ID,
      remoteHeadRevision: 3,
      localRevision: 2,
      outboxClientOpIds: ['op-local-1'],
    });
    expect(staleHead.valid).toBe(false);
    if (!staleHead.valid) {
      expect(staleHead.reason).toBe('remote_head_changed');
    }

    const staleLocal = isProposalStillValidForContext(plan, {
      cloudNotebookId: CLOUD_ID,
      remoteHeadRevision: 2,
      localRevision: 3,
      outboxClientOpIds: ['op-local-1', 'op-local-2'],
    });
    expect(staleLocal.valid).toBe(false);
    if (!staleLocal.valid) {
      expect(staleLocal.reason).toBe('local_state_changed');
    }
  });

  it('sanitizes control characters and preserves untrusted text strictly as plain text preview', () => {
    const raw = '<script>alert(1)</script>\u0000\u0007\n\n\nProof line';
    const preview = sanitizePlainTextPreview(raw);
    expect(preview).toContain('<script>alert(1)</script>');
    expect(preview).not.toContain('\u0000');
    expect(preview).not.toContain('\u0007');
  });
});

describe('downloadAndPlanConflictResolution — bounded remote verification & error handling', () => {
  it('reconstructs verified ancestor + remote head across snapshot & ops and confirms final sync state', async () => {
    const baseDoc = makeDoc([{ id: 'c1', source: 'r1 base' }]);
    const r2Ancestor = makeDoc([{ id: 'c1', source: 'r2 ancestor' }]);
    const localDoc = makeDoc([
      { id: 'c1', source: 'r2 ancestor' },
      { id: 'c_local', source: 'local new cell' },
    ]);
    const snapR1 = await makeVerifiedSnapshot(baseDoc, 1);

    const stateR3: CloudDocumentSyncState = {
      notebookId: CLOUD_ID,
      accessRole: 'owner',
      isOwner: true,
      metadataRevision: 1,
      documentHeadRevision: 3,
      latestSnapshotRevision: 1,
      bootstrapped: true,
    };

    const ops = [
      makeCommittedOp(2, 'rem-op-2', 'cell.upsert', {
        cellId: 'c1',
        cellType: 'markdown',
        source: 'r2 ancestor',
      }),
      makeCommittedOp(3, 'rem-op-3', 'cell.upsert', {
        cellId: 'c_remote',
        cellType: 'markdown',
        source: 'remote r3 cell',
        insertAfterCellId: 'c1',
      }),
    ];

    let stateCalls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/sync/state')) {
        stateCalls += 1;
        return jsonResponse({ state: stateR3 });
      }
      if (url.endsWith('/sync/snapshot')) {
        return jsonResponse({ snapshot: snapR1 });
      }
      if (url.includes('/ops?')) {
        return jsonResponse({
          notebookId: CLOUD_ID,
          documentHeadRevision: 3,
          afterRevision: 1,
          operations: ops,
          hasMore: false,
        });
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    };

    const res = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(localDoc, 4),
      lastSyncedRemoteRevision: 2,
      pendingOutboxOps: [
        makeClientOp('local-op-add', {
          opType: 'cell.upsert',
          payload: {
            cellId: 'c_local',
            cellType: 'markdown',
            source: 'local new cell',
            insertAfterCellId: 'c1',
          },
        }),
      ],
      clientOptions: { baseUrl: 'http://mock.cloud', fetchImpl },
    });

    expect(stateCalls).toBe(2); // Initial check + final consistency recheck!
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.plan.ancestorVerified).toBe(true);
      expect(res.value.plan.ancestorSha256).toBe(await computeSnapshotSha256Hex(r2Ancestor));
      expect(res.value.plan.status).toBe('safe_merge');
      expect(res.value.plan.provablySafeAutoPreserve).toBe(true);
      expect(res.value.plan.proposedDocument?.cells.map((c) => c.id)).toEqual([
        'c1',
        'c_remote',
        'c_local',
      ]);
    }
  });

  it('returns unresolved missing_common_ancestor when server snapshot revision is newer than lastSyncedRemoteRevision', async () => {
    const compactedR4 = makeDoc([{ id: 'c1', source: 'Compacted r4 content' }]);
    const localDoc = makeDoc([{ id: 'c1', source: 'Local edits from r1' }]);
    const snapR4 = await makeVerifiedSnapshot(compactedR4, 4);

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/sync/state')) {
        return jsonResponse({
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 4,
            latestSnapshotRevision: 4,
            bootstrapped: true,
          },
        });
      }
      if (url.endsWith('/sync/snapshot')) {
        return jsonResponse({ snapshot: snapR4 });
      }
      return jsonResponse({ error: 'UNEXPECTED' }, 500);
    };

    const res = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(localDoc, 2),
      lastSyncedRemoteRevision: 1,
      pendingOutboxOps: [
        makeClientOp('local-1', {
          opType: 'cell.upsert',
          payload: { cellId: 'c1', cellType: 'markdown', source: 'Local edits from r1' },
        }),
      ],
      clientOptions: { baseUrl: 'http://mock.cloud', fetchImpl },
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.plan.status).toBe('unresolved');
      expect(res.value.plan.categories).toContain('missing_common_ancestor');
      expect(res.value.plan.proposedDocument).toBeNull();
    }
  });

  it('rejects corrupted snapshot SHA-256 cleanly', async () => {
    const baseDoc = makeDoc([{ id: 'c1', source: 'Base' }]);
    const badSnap = {
      ...(await makeVerifiedSnapshot(baseDoc, 1)),
      contentSha256: '0'.repeat(64),
    };

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/sync/state')) {
        return jsonResponse({
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 1,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        });
      }
      if (url.endsWith('/sync/snapshot')) {
        return jsonResponse({ snapshot: badSnap });
      }
      return jsonResponse({}, 404);
    };

    const res = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(baseDoc, 1),
      lastSyncedRemoteRevision: 1,
      pendingOutboxOps: [],
      clientOptions: { baseUrl: 'http://mock.cloud', fetchImpl },
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.kind).toBe('verification_failed');
      if (res.error.kind === 'verification_failed') {
        expect(res.error.code).toBe('SNAPSHOT_INTEGRITY_MISMATCH');
      }
    }
  });

  it('rejects revision gaps, duplicates, out-of-order ops, concurrent head changes, and 404 revocation', async () => {
    const baseDoc = makeDoc([{ id: 'c1', source: 'Base' }]);
    const snapR1 = await makeVerifiedSnapshot(baseDoc, 1);

    // 1. Revision gap (r1 -> r3 missing r2)
    const gapRes = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(baseDoc, 1),
      lastSyncedRemoteRevision: 1,
      pendingOutboxOps: [],
      clientOptions: {
        baseUrl: 'http://mock.cloud',
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/sync/state')) {
            return jsonResponse({
              state: {
                notebookId: CLOUD_ID,
                accessRole: 'owner',
                isOwner: true,
                metadataRevision: 1,
                documentHeadRevision: 3,
                latestSnapshotRevision: 1,
                bootstrapped: true,
              },
            });
          }
          if (url.endsWith('/sync/snapshot')) return jsonResponse({ snapshot: snapR1 });
          return jsonResponse({
            notebookId: CLOUD_ID,
            documentHeadRevision: 3,
            afterRevision: 1,
            operations: [
              makeCommittedOp(3, 'op-gap', 'cell.upsert', {
                cellId: 'c1',
                cellType: 'markdown',
                source: 'Skipped r2',
              }),
            ],
            hasMore: false,
          });
        },
      },
    });
    expect(gapRes.ok).toBe(false);
    if (!gapRes.ok && gapRes.error.kind === 'verification_failed') {
      expect(gapRes.error.code).toBe('REVISION_GAP');
    }

    // 2. Concurrent head advance between initial state and final recheck
    let calls = 0;
    const staleRes = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(baseDoc, 1),
      lastSyncedRemoteRevision: 1,
      pendingOutboxOps: [],
      clientOptions: {
        baseUrl: 'http://mock.cloud',
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/sync/state')) {
            calls += 1;
            return jsonResponse({
              state: {
                notebookId: CLOUD_ID,
                accessRole: 'owner',
                isOwner: true,
                metadataRevision: 1,
                documentHeadRevision: calls === 1 ? 2 : 3,
                latestSnapshotRevision: 1,
                bootstrapped: true,
              },
            });
          }
          if (url.endsWith('/sync/snapshot')) return jsonResponse({ snapshot: snapR1 });
          return jsonResponse({
            notebookId: CLOUD_ID,
            documentHeadRevision: 2,
            afterRevision: 1,
            operations: [
              makeCommittedOp(2, 'op-2', 'cell.upsert', {
                cellId: 'c1',
                cellType: 'markdown',
                source: 'Updated r2',
              }),
            ],
            hasMore: false,
          });
        },
      },
    });
    expect(staleRes.ok).toBe(false);
    if (!staleRes.ok) {
      expect(staleRes.error.kind).toBe('remote_changed');
    }

    // 3. Duplicate revision & out-of-order revision
    const dupRes = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(baseDoc, 1),
      lastSyncedRemoteRevision: 1,
      pendingOutboxOps: [],
      clientOptions: {
        baseUrl: 'http://mock.cloud',
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/sync/state')) {
            return jsonResponse({
              state: {
                notebookId: CLOUD_ID,
                accessRole: 'owner',
                isOwner: true,
                metadataRevision: 1,
                documentHeadRevision: 2,
                latestSnapshotRevision: 1,
                bootstrapped: true,
              },
            });
          }
          if (url.endsWith('/sync/snapshot')) return jsonResponse({ snapshot: snapR1 });
          return jsonResponse({
            notebookId: CLOUD_ID,
            documentHeadRevision: 2,
            afterRevision: 1,
            operations: [
              makeCommittedOp(1, 'op-dup', 'cell.upsert', {
                cellId: 'c1',
                cellType: 'markdown',
                source: 'Dup r1',
              }),
            ],
            hasMore: false,
          });
        },
      },
    });
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok && dupRes.error.kind === 'verification_failed') {
      expect(dupRes.error.code).toBe('REVISION_DUPLICATE');
    }

    const outOfOrderRes = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(baseDoc, 1),
      lastSyncedRemoteRevision: 1,
      pendingOutboxOps: [],
      clientOptions: {
        baseUrl: 'http://mock.cloud',
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/sync/state')) {
            return jsonResponse({
              state: {
                notebookId: CLOUD_ID,
                accessRole: 'owner',
                isOwner: true,
                metadataRevision: 1,
                documentHeadRevision: 3,
                latestSnapshotRevision: 1,
                bootstrapped: true,
              },
            });
          }
          if (url.endsWith('/sync/snapshot')) return jsonResponse({ snapshot: snapR1 });
          return jsonResponse({
            notebookId: CLOUD_ID,
            documentHeadRevision: 3,
            afterRevision: 1,
            operations: [
              makeCommittedOp(2, 'op-2', 'cell.upsert', {
                cellId: 'c1',
                cellType: 'markdown',
                source: 'Rev 2',
              }),
              makeCommittedOp(1, 'op-1-ooo', 'cell.upsert', {
                cellId: 'c1',
                cellType: 'markdown',
                source: 'Out of order',
              }),
            ],
            hasMore: false,
          });
        },
      },
    });
    expect(outOfOrderRes.ok).toBe(false);
    if (!outOfOrderRes.ok && outOfOrderRes.error.kind === 'verification_failed') {
      expect(outOfOrderRes.error.code).toBe('REVISION_OUT_OF_ORDER');
    }

    // 4. Revoked membership (404)
    const revokedRes = await downloadAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      localNotebook: makeLocalNotebook(baseDoc, 1),
      lastSyncedRemoteRevision: 1,
      pendingOutboxOps: [],
      clientOptions: {
        baseUrl: 'http://mock.cloud',
        fetchImpl: async () => jsonResponse({ error: 'NOT_FOUND', message: 'Not found' }, 404),
      },
    });
    expect(revokedRes.ok).toBe(false);
    if (!revokedRes.ok) {
      expect(revokedRes.error.kind).toBe('revoked');
    }
  });

  it('quarantines duplicate edge tuples created concurrently under different edge IDs', async () => {
    const ancestor = makeDoc([
      { id: 'c1', source: 'A' },
      { id: 'c2', source: 'B' },
    ]);
    const local = makeDoc(
      [
        { id: 'c1', source: 'A' },
        { id: 'c2', source: 'B' },
      ],
      [{ id: 'e_local', kind: 'data', source: 'c1', target: 'c2' }],
    );
    const remote = makeDoc(
      [
        { id: 'c1', source: 'A' },
        { id: 'c2', source: 'B' },
      ],
      [{ id: 'e_remote', kind: 'data', source: 'c1', target: 'c2' }],
    );

    const plan = await analyzeAndPlanConflictResolution({
      cloudNotebookId: CLOUD_ID,
      accessRole: 'owner',
      lastSyncedRemoteRevision: 1,
      remoteHeadRevision: 2,
      localRevision: 2,
      ancestorDocument: ancestor,
      localDocument: local,
      remoteHeadDocument: remote,
      localOperations: [
        makeClientOp('loc-e', {
          opType: 'edge.upsert',
          payload: { edgeId: 'e_local', kind: 'data', sourceCellId: 'c1', targetCellId: 'c2' },
        }),
      ],
      remoteOperations: [
        makeCommittedOp(2, 'rem-e', 'edge.upsert', {
          edgeId: 'e_remote',
          kind: 'data',
          sourceCellId: 'c1',
          targetCellId: 'c2',
        }),
      ],
    });

    expect(plan.status).toBe('conflict_copies_required');
    expect(plan.categories).toContain('edge_conflict');
    expect(plan.quarantinedEdges).toHaveLength(1);
    expect(plan.quarantinedEdges[0].reason).toBe('duplicate_edge_tuple');
    expect(plan.quarantinedEdges[0].edge.id).toBe('e_local');
    expect(plan.proposedDocument?.edges.map((e) => e.id)).toEqual(['e_remote']);
  });
});
