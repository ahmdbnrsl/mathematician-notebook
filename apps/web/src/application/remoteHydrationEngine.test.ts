import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { CloudDocumentSnapshot, CommittedCloudOperation } from './cloudDocumentSyncClient';
import {
  downloadAndVerifyCloudNotebook,
  validateRemoteSharedDocument,
  verifyAndReplayRemoteHistory,
  verifyRemoteSnapshot,
} from './remoteHydrationEngine';
import {
  encodeCanonicalSnapshotBytes,
  type SharedNotebookDocument,
} from './syncDocumentAdapter';

const CLOUD_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeValidSnapshot(
  document: SharedNotebookDocument,
  overrides: Partial<CloudDocumentSnapshot> = {},
): CloudDocumentSnapshot {
  const bytes = encodeCanonicalSnapshotBytes(document);
  const sha = createHash('sha256').update(bytes).digest('hex');
  return {
    snapshotId: 'snap-1',
    notebookId: CLOUD_ID,
    revision: 1,
    schemaVersion: 2,
    contentSha256: sha,
    byteSize: bytes.byteLength,
    document,
    createdByUserId: USER_ID,
    createdAt: '2026-11-23T01:00:00.000Z',
    ...overrides,
  };
}

function makeOp(
  revision: number,
  opType: string,
  payload: Record<string, unknown>,
  overrides: Partial<CommittedCloudOperation> = {},
): CommittedCloudOperation {
  return {
    notebookId: CLOUD_ID,
    revision,
    clientOpId: `op-rev-${revision.toString().padStart(6, '0')}`,
    actorUserId: USER_ID,
    opType,
    payload,
    createdAt: '2026-11-23T01:05:00.000Z',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('CLOUD-01C Phase 1 remoteHydrationEngine', () => {
  it('verifies a valid Unicode + LaTeX baseline snapshot with exact UTF-8 byte & SHA-256 parity', async () => {
    const doc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [
        {
          id: 'c1',
          type: 'markdown',
          source: 'Integral $\\int_{\\mathbb{R}} e^{-x^2}\\,dx = \\sqrt{\\pi}$ — ∑∞ π',
          order: 0,
        },
      ],
      edges: [],
    };
    const snap = makeValidSnapshot(doc);
    const verified = await verifyRemoteSnapshot(CLOUD_ID, snap);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.value.sha256).toBe(snap.contentSha256);
      expect(verified.value.byteSize).toBe(snap.byteSize);
    }
  });

  it('rejects corrupted SHA-256, forbidden fields, unsupported cell types, and oversized payloads', async () => {
    const baseDoc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [{ id: 'c1', type: 'markdown', source: 'Clean', order: 0 }],
      edges: [],
    };
    const tamperedSnap = makeValidSnapshot(baseDoc, { contentSha256: '0'.repeat(64) });
    const badSha = await verifyRemoteSnapshot(CLOUD_ID, tamperedSnap);
    expect(badSha.ok).toBe(false);
    if (!badSha.ok) expect(badSha.code).toBe('SNAPSHOT_INTEGRITY_MISMATCH');

    const withOutputs = validateRemoteSharedDocument({
      schemaVersion: 2,
      cells: [{ id: 'c1', type: 'markdown', source: 'x', order: 0, outputs: ['leaked'] }],
      edges: [],
    });
    expect(withOutputs.ok).toBe(false);
    if (!withOutputs.ok) expect(withOutputs.code).toBe('FORBIDDEN_FIELD');

    const pythonCell = validateRemoteSharedDocument({
      schemaVersion: 2,
      cells: [{ id: 'c1', type: 'python', source: 'print(1)', order: 0 }],
      edges: [],
    });
    expect(pythonCell.ok).toBe(false);
    if (!pythonCell.ok) expect(pythonCell.code).toBe('UNSUPPORTED_CELL_TYPE');

    // > 4 MiB UTF-8 via 45 cells of 98,000 ASCII chars (~4.41 MiB)
    const hugeCells = Array.from({ length: 45 }, (_, i) => ({
      id: `c${i}`,
      type: 'markdown' as const,
      source: 'x'.repeat(98_000),
      order: i,
    }));
    const oversized = validateRemoteSharedDocument({
      schemaVersion: 2,
      cells: hugeCells,
      edges: [],
    });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.code).toBe('SNAPSHOT_TOO_LARGE');
  });

  it('rejects revision gaps, duplicates, out-of-order ops, and dependency cycles during replay', async () => {
    const baseDoc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [
        { id: 'c1', type: 'markdown', source: 'A', order: 0 },
        { id: 'c2', type: 'markdown', source: 'B', order: 1 },
      ],
      edges: [{ id: 'e1', kind: 'data', source: 'c1', target: 'c2' }],
    };
    const snap = makeValidSnapshot(baseDoc);

    // Gap: r1 -> r3
    const gap = await verifyAndReplayRemoteHistory({
      cloudNotebookId: CLOUD_ID,
      snapshot: snap,
      operations: [makeOp(3, 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'A2' })],
      expectedHeadRevision: 3,
    });
    expect(gap.ok).toBe(false);
    if (!gap.ok) expect(gap.code).toBe('REVISION_GAP');

    // Duplicate: r2, r2
    const dup = await verifyAndReplayRemoteHistory({
      cloudNotebookId: CLOUD_ID,
      snapshot: snap,
      operations: [
        makeOp(2, 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'A2' }),
        makeOp(2, 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'A3' }),
      ],
      expectedHeadRevision: 2,
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.code).toBe('REVISION_DUPLICATE');

    // Out-of-order: r2, r1
    const ooo = await verifyAndReplayRemoteHistory({
      cloudNotebookId: CLOUD_ID,
      snapshot: snap,
      operations: [
        makeOp(2, 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'A2' }),
        makeOp(1, 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'A0' }),
      ],
      expectedHeadRevision: 2,
    });
    expect(ooo.ok).toBe(false);
    if (!ooo.ok) expect(ooo.code).toBe('REVISION_OUT_OF_ORDER');

    // Dependency cycle: e2 c2 -> c1 closes cycle with e1 c1 -> c2
    const cycle = await verifyAndReplayRemoteHistory({
      cloudNotebookId: CLOUD_ID,
      snapshot: snap,
      operations: [
        makeOp(2, 'edge.upsert', {
          edgeId: 'e2',
          kind: 'data',
          sourceCellId: 'c2',
          targetCellId: 'c1',
        }),
      ],
      expectedHeadRevision: 2,
    });
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) expect(cycle.code).toBe('CYCLE_DETECTED');
  });

  it('downloads and replays a snapshot plus multiple paginated operation pages cleanly (including Viewer role and DEC-005 missing-parent retention)', async () => {
    const baseDoc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [{ id: 'c1', type: 'markdown', source: 'Definition 1', order: 0 }],
      edges: [],
    };
    const snap = makeValidSnapshot(baseDoc);
    const stages: string[] = [];

    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. Initial GET /sync/state (Viewer role, head r5)
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'viewer',
            isOwner: false,
            metadataRevision: 1,
            documentHeadRevision: 5,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        }),
      )
      // 2. GET /sync/snapshot (rev 1)
      .mockResolvedValueOnce(jsonResponse({ ok: true, snapshot: snap }))
      // 3. Page 1 GET /ops?afterRevision=1 (r2..r3, hasMore: true)
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          notebookId: CLOUD_ID,
          documentHeadRevision: 5,
          afterRevision: 1,
          hasMore: true,
          operations: [
            makeOp(2, 'cell.upsert', {
              cellId: 'c2',
              cellType: 'markdown',
              source: 'Lemma 1: $\\alpha + \\beta$',
              insertAfterCellId: 'c1',
            }),
            makeOp(3, 'edge.upsert', {
              edgeId: 'e1',
              kind: 'data',
              sourceCellId: 'c1',
              targetCellId: 'c2',
            }),
          ],
        }),
      )
      // 4. Page 2 GET /ops?afterRevision=3 (r4..r5, hasMore: false)
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          notebookId: CLOUD_ID,
          documentHeadRevision: 5,
          afterRevision: 3,
          hasMore: false,
          operations: [
            makeOp(4, 'cell.reorder', { orderedCellIds: ['c2', 'c1'] }),
            makeOp(5, 'cell.delete', { cellId: 'c1' }),
          ],
        }),
      )
      // 5. Post-replay head consistency GET /sync/state (still r5)
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'viewer',
            isOwner: false,
            metadataRevision: 1,
            documentHeadRevision: 5,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        }),
      );

    const res = await downloadAndVerifyCloudNotebook({
      cloudNotebookId: CLOUD_ID,
      title: 'Shared Analysis',
      clientOptions: { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchMock },
      onStageChange: (stage) => stages.push(stage),
    });

    expect(stages).toEqual(['checking', 'downloading', 'verifying']);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.accessRole).toBe('viewer');
    expect(res.value.isOwner).toBe(false);
    expect(res.value.verified.verifiedRevision).toBe(5);
    expect(res.value.verified.replayedOperationCount).toBe(4);
    expect(res.value.verified.document.cells).toEqual([
      { id: 'c2', type: 'markdown', source: 'Lemma 1: $\\alpha + \\beta$', order: 0 },
    ]);
    // DEC-005: deleting parent c1 retains missing-parent data edge e1 pointing to surviving c2!
    expect(res.value.verified.document.edges).toEqual([
      { id: 'e1', kind: 'data', source: 'c1', target: 'c2' },
    ]);
  });

  it('detects concurrent remote head changes mid-download and on final consistency recheck', async () => {
    const snap = makeValidSnapshot({
      schemaVersion: 2,
      cells: [{ id: 'c1', type: 'markdown', source: 'Start', order: 0 }],
      edges: [],
    });

    // Case 1: head advances during GET /ops pagination
    const fetchMidChange = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 2,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true, snapshot: snap }))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          notebookId: CLOUD_ID,
          documentHeadRevision: 3, // Changed concurrently!
          afterRevision: 1,
          hasMore: false,
          operations: [
            makeOp(2, 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'v2' }),
          ],
        }),
      );

    const midRes = await downloadAndVerifyCloudNotebook({
      cloudNotebookId: CLOUD_ID,
      title: 'Concurrent Doc',
      clientOptions: { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchMidChange },
    });
    expect(midRes.ok).toBe(false);
    if (!midRes.ok) expect(midRes.error.kind).toBe('remote_changed');

    // Case 2: head advances right before final GET /sync/state recheck
    const fetchLateChange = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 1,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true, snapshot: snap }))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 2, // Changed concurrently!
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        }),
      );

    const lateRes = await downloadAndVerifyCloudNotebook({
      cloudNotebookId: CLOUD_ID,
      title: 'Concurrent Doc',
      clientOptions: { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchLateChange },
    });
    expect(lateRes.ok).toBe(false);
    if (!lateRes.ok) expect(lateRes.error.kind).toBe('remote_changed');
  });

  it('enforces bounded pagination and maps 401/403/404/409/429/503/network failures accurately', async () => {
    const snap = makeValidSnapshot({
      schemaVersion: 2,
      cells: [{ id: 'c1', type: 'markdown', source: 'Base', order: 0 }],
      edges: [],
    });

    // Pagination ceiling (maxPages: 1 when 2 pages needed)
    const fetchOverCap = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          state: {
            notebookId: CLOUD_ID,
            accessRole: 'owner',
            isOwner: true,
            metadataRevision: 1,
            documentHeadRevision: 3,
            latestSnapshotRevision: 1,
            bootstrapped: true,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true, snapshot: snap }))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          notebookId: CLOUD_ID,
          documentHeadRevision: 3,
          afterRevision: 1,
          hasMore: true,
          operations: [
            makeOp(2, 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'v2' }),
          ],
        }),
      );

    const capped = await downloadAndVerifyCloudNotebook({
      cloudNotebookId: CLOUD_ID,
      title: 'Capped',
      maxPages: 1,
      clientOptions: { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchOverCap },
    });
    expect(capped.ok).toBe(false);
    if (!capped.ok && capped.error.kind === 'verification_failed') {
      expect(capped.error.code).toBe('PAGINATION_LIMIT_EXCEEDED');
    }

    const errorCases: Array<{
      name: string;
      impl: () => Promise<Response>;
      expectedKind: string;
    }> = [
      {
        name: '401',
        impl: async () => jsonResponse({ error: 'UNAUTHENTICATED' }, 401),
        expectedKind: 'unauthenticated',
      },
      {
        name: '403',
        impl: async () => jsonResponse({ error: 'FORBIDDEN' }, 403),
        expectedKind: 'forbidden',
      },
      {
        name: '404 revoked',
        impl: async () => jsonResponse({ error: 'NOTEBOOK_NOT_FOUND' }, 404),
        expectedKind: 'revoked',
      },
      {
        name: '409 not bootstrapped',
        impl: async () => jsonResponse({ error: 'DOCUMENT_NOT_BOOTSTRAPPED' }, 409),
        expectedKind: 'not_bootstrapped',
      },
      {
        name: '429 rate limited',
        impl: async () => jsonResponse({ error: 'RATE_LIMITED' }, 429, { 'Retry-After': '20' }),
        expectedKind: 'rate_limited',
      },
      {
        name: '503 sync disabled',
        impl: async () => jsonResponse({ error: 'SYNC_NOT_ENABLED' }, 503),
        expectedKind: 'unavailable',
      },
      {
        name: 'network error',
        impl: async () => {
          throw new TypeError('Failed to fetch');
        },
        expectedKind: 'unavailable',
      },
    ];

    for (const tc of errorCases) {
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(tc.impl);
      const res = await downloadAndVerifyCloudNotebook({
        cloudNotebookId: CLOUD_ID,
        title: 'Err',
        clientOptions: { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchMock },
      });
      expect(res.ok, tc.name).toBe(false);
      if (!res.ok) expect(res.error.kind, tc.name).toBe(tc.expectedKind);
    }
  });
});
