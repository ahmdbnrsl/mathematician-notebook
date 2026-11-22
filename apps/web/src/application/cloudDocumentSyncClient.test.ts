import { describe, expect, it, vi } from 'vitest';
import {
  bootstrapCloudDocument,
  getCloudSnapshot,
  getCloudSyncState,
  listCloudOperations,
  pushCloudOperations,
} from './cloudDocumentSyncClient';

const CLOUD_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('cloudDocumentSyncClient', () => {
  it('calls GET /sync/state with credentials:include and cache:no-store', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        ok: true,
        state: {
          notebookId: CLOUD_ID,
          accessRole: 'owner',
          isOwner: true,
          metadataRevision: 2,
          documentHeadRevision: 0,
          latestSnapshotRevision: null,
          bootstrapped: false,
        },
      }),
    );

    const res = await getCloudSyncState(CLOUD_ID, {
      baseUrl: 'http://127.0.0.1:4000',
      fetchImpl: fetchMock,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.state.bootstrapped).toBe(false);
      expect(res.state.isOwner).toBe(true);
    }
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://127.0.0.1:4000/api/v1/notebooks/${CLOUD_ID}/sync/state`);
    expect(init?.credentials).toBe('include');
    expect(init?.cache).toBe('no-store');
  });

  it('calls POST /sync/bootstrap and parses snapshot confirmation', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          ok: true,
          created: true,
          documentHeadRevision: 1,
          snapshot: {
            snapshotId: 'snap-1',
            notebookId: CLOUD_ID,
            revision: 1,
            schemaVersion: 2,
            contentSha256: 'a'.repeat(64),
            byteSize: 64,
            document: { schemaVersion: 2, cells: [], edges: [] },
            createdByUserId: USER_ID,
            createdAt: '2026-11-22T10:00:00.000Z',
          },
        },
        201,
      ),
    );

    const res = await bootstrapCloudDocument(
      CLOUD_ID,
      {
        protocolVersion: 1,
        schemaVersion: 2,
        clientOpId: 'bootstrap-12345678',
        opType: 'document.bootstrap',
        document: { schemaVersion: 2, cells: [], edges: [] },
        contentSha256: 'a'.repeat(64),
      },
      { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchMock },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.created).toBe(true);
      expect(res.documentHeadRevision).toBe(1);
      expect(res.snapshot.snapshotId).toBe('snap-1');
    }
  });

  it('supports GET /sync/snapshot, GET /ops, and POST /ops', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          snapshot: {
            snapshotId: 'snap-1',
            notebookId: CLOUD_ID,
            revision: 1,
            schemaVersion: 2,
            contentSha256: 'b'.repeat(64),
            byteSize: 40,
            document: { schemaVersion: 2, cells: [], edges: [] },
            createdByUserId: USER_ID,
            createdAt: '2026-11-22T10:00:00.000Z',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          notebookId: CLOUD_ID,
          documentHeadRevision: 2,
          afterRevision: 1,
          operations: [
            {
              operationId: 'op-row-1',
              notebookId: CLOUD_ID,
              revision: 2,
              clientOpId: 'op-12345678',
              actorUserId: USER_ID,
              opType: 'cell.upsert',
              payload: { cellId: 'c1', cellType: 'markdown', source: 'Hi' },
              createdAt: '2026-11-22T10:05:00.000Z',
            },
          ],
          hasMore: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          replayed: false,
          previousRevision: 1,
          documentHeadRevision: 2,
          committedOperations: [
            {
              operationId: 'op-row-1',
              notebookId: CLOUD_ID,
              revision: 2,
              clientOpId: 'op-12345678',
              actorUserId: USER_ID,
              opType: 'cell.upsert',
              payload: { cellId: 'c1', cellType: 'markdown', source: 'Hi' },
              createdAt: '2026-11-22T10:05:00.000Z',
            },
          ],
        }),
      );

    const snapRes = await getCloudSnapshot(CLOUD_ID, {
      baseUrl: 'http://127.0.0.1:4000',
      fetchImpl: fetchMock,
    });
    expect(snapRes.ok).toBe(true);

    const listRes = await listCloudOperations(
      CLOUD_ID,
      { afterRevision: 1, limit: 50 },
      { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchMock },
    );
    expect(listRes.ok).toBe(true);
    if (listRes.ok) {
      expect(listRes.operations).toHaveLength(1);
      expect(listRes.hasMore).toBe(false);
    }

    const pushRes = await pushCloudOperations(
      CLOUD_ID,
      {
        protocolVersion: 1,
        schemaVersion: 2,
        baseRevision: 1,
        operations: [
          {
            protocolVersion: 1,
            schemaVersion: 2,
            clientOpId: 'op-12345678',
            opType: 'cell.upsert',
            payload: { cellId: 'c1', cellType: 'markdown', source: 'Hi' },
          },
        ],
      },
      { baseUrl: 'http://127.0.0.1:4000', fetchImpl: fetchMock },
    );
    expect(pushRes.ok).toBe(true);
    if (pushRes.ok) {
      expect(pushRes.documentHeadRevision).toBe(2);
      expect(pushRes.committedOperations[0]?.clientOpId).toBe('op-12345678');
    }
  });

  it('classifies HTTP 401, 403, 404, 409 subcodes, 413, 429, 503, and network errors accurately', async () => {
    const cases: Array<{
      name: string;
      response: () => Promise<Response>;
      expectedKind: string;
      extraCheck?: (err: unknown) => void;
    }> = [
      {
        name: '401 unauthenticated',
        response: async () => jsonResponse({ error: 'UNAUTHENTICATED' }, 401),
        expectedKind: 'unauthenticated',
      },
      {
        name: '403 forbidden',
        response: async () => jsonResponse({ error: 'FORBIDDEN' }, 403),
        expectedKind: 'forbidden',
      },
      {
        name: '404 revoked/not found',
        response: async () => jsonResponse({ error: 'NOTEBOOK_NOT_FOUND' }, 404),
        expectedKind: 'not_found',
      },
      {
        name: '409 ALREADY_BOOTSTRAPPED',
        response: async () =>
          jsonResponse({ error: 'ALREADY_BOOTSTRAPPED', documentHeadRevision: 3 }, 409),
        expectedKind: 'already_bootstrapped',
      },
      {
        name: '409 SYNC_CONFLICT',
        response: async () =>
          jsonResponse(
            {
              error: 'SYNC_CONFLICT',
              conflict: {
                currentHeadRevision: 4,
                expectedBaseRevision: 2,
                missingOperations: [{ revision: 3 }, { revision: 4 }],
              },
            },
            409,
          ),
        expectedKind: 'sync_conflict',
        extraCheck: (err) => {
          const e = err as { currentHeadRevision: number; missingOperationsCount: number };
          expect(e.currentHeadRevision).toBe(4);
          expect(e.missingOperationsCount).toBe(2);
        },
      },
      {
        name: '409 PARTIAL_DUPLICATE_BATCH',
        response: async () =>
          jsonResponse(
            {
              error: 'PARTIAL_DUPLICATE_BATCH',
              duplicateClientOpIds: ['op-11111111'],
              documentHeadRevision: 5,
            },
            409,
          ),
        expectedKind: 'partial_duplicate_batch',
        extraCheck: (err) => {
          const e = err as { duplicateClientOpIds: string[]; documentHeadRevision: number };
          expect(e.duplicateClientOpIds).toEqual(['op-11111111']);
          expect(e.documentHeadRevision).toBe(5);
        },
      },
      {
        name: '409 REVISION_OVERFLOW',
        response: async () => jsonResponse({ error: 'REVISION_OVERFLOW' }, 409),
        expectedKind: 'revision_overflow',
      },
      {
        name: '413 payload too large',
        response: async () => jsonResponse({ error: 'OPERATION_BATCH_TOO_LARGE' }, 413),
        expectedKind: 'payload_too_large',
      },
      {
        name: '429 rate limited with Retry-After',
        response: async () =>
          jsonResponse({ error: 'RATE_LIMITED' }, 429, { 'Retry-After': '45' }),
        expectedKind: 'rate_limited',
        extraCheck: (err) => {
          expect((err as { retryAfterSeconds: number }).retryAfterSeconds).toBe(45);
        },
      },
      {
        name: '503 SYNC_NOT_ENABLED',
        response: async () => jsonResponse({ error: 'SYNC_NOT_ENABLED' }, 503),
        expectedKind: 'sync_disabled',
      },
      {
        name: '503 SYNC_SCHEMA_NOT_READY',
        response: async () => jsonResponse({ error: 'SYNC_SCHEMA_NOT_READY' }, 503),
        expectedKind: 'schema_not_ready',
      },
      {
        name: 'network error',
        response: async () => {
          throw new TypeError('Failed to fetch');
        },
        expectedKind: 'network',
      },
    ];

    for (const tc of cases) {
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(tc.response);
      const res = await getCloudSyncState(CLOUD_ID, {
        baseUrl: 'http://127.0.0.1:4000',
        fetchImpl: fetchMock,
      });
      expect(res.ok, tc.name).toBe(false);
      if (!res.ok) {
        expect(res.error.kind, tc.name).toBe(tc.expectedKind);
        tc.extraCheck?.(res.error);
      }
    }
  });
});
