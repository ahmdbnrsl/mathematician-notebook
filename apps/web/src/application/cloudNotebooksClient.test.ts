import { describe, expect, it, vi } from 'vitest';
import {
  createCloudNotebook,
  deleteCloudNotebook,
  listCloudNotebooks,
  renameCloudNotebook,
} from './cloudNotebooksClient';
import type { FetchLike } from './cloudAccountClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const SAMPLE_NOTEBOOK = {
  id: '11111111-1111-4111-8111-111111111111',
  ownerUserId: '22222222-2222-4222-8222-222222222222',
  title: 'Galois Cohomology Notes',
  schemaVersion: 2,
  metadataRevision: 1,
  documentHeadRevision: 0,
  createdAt: '2026-11-21T06:00:00.000Z',
  updatedAt: '2026-11-21T06:00:00.000Z',
  deletedAt: null,
  accessRole: 'owner',
  isOwner: true,
  contentSynced: false,
};

describe('cloudNotebooksClient', () => {
  it('lists accessible cloud notebooks with pagination cursor and credentials include', async () => {
    const fetchMock: FetchLike = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        notebooks: [SAMPLE_NOTEBOOK],
        nextCursor: 'cursor-abc',
        hasMore: true,
      }),
    );

    const res = await listCloudNotebooks({ limit: 10, cursor: 'prev-1', fetchImpl: fetchMock });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    expect(res.notebooks).toHaveLength(1);
    expect(res.notebooks[0].title).toBe('Galois Cohomology Notes');
    expect(res.notebooks[0].contentSynced).toBe(false);
    expect(res.hasMore).toBe(true);
    expect(res.nextCursor).toBe('cursor-abc');

    const [url, init] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toContain('/api/v1/notebooks?limit=10&cursor=prev-1');
    expect(init.credentials).toBe('include');
  });

  it('creates empty cloud notebook metadata only with idempotency key and zero document cells', async () => {
    const fetchMock: FetchLike = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, created: true, notebook: SAMPLE_NOTEBOOK }, 201));

    const res = await createCloudNotebook({
      title: 'Galois Cohomology Notes',
      idempotencyKey: 'key-12345678',
      fetchImpl: fetchMock,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    expect(res.created).toBe(true);
    expect(res.notebook.id).toBe(SAMPLE_NOTEBOOK.id);

    const [, init] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(String(init.body))).toEqual({
      title: 'Galois Cohomology Notes',
      idempotencyKey: 'key-12345678',
    });
  });

  it('surfaces 409 rename conflicts with latest server title and revision for safe recovery', async () => {
    const fetchMock: FetchLike = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        {
          ok: false,
          error: 'REVISION_CONFLICT',
          message: 'This cloud notebook was updated elsewhere.',
          conflict: {
            currentTitle: 'Server Updated Title',
            currentMetadataRevision: 3,
            updatedAt: '2026-11-21T06:05:00.000Z',
          },
        },
        409,
      ),
    );

    const res = await renameCloudNotebook({
      notebookId: SAMPLE_NOTEBOOK.id,
      title: 'My Draft Title',
      expectedMetadataRevision: 1,
      fetchImpl: fetchMock,
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('expected conflict error');
    expect(res.error.kind).toBe('conflict');
    if (res.error.kind === 'conflict') {
      expect(res.error.conflict?.currentTitle).toBe('Server Updated Title');
      expect(res.error.conflict?.currentMetadataRevision).toBe(3);
    }
  });

  it('handles soft-delete success, 401 session expiry, 403 forbidden, and network outage cleanly', async () => {
    const fetchMock: FetchLike = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          deletedId: SAMPLE_NOTEBOOK.id,
          deletedAt: '2026-11-21T06:10:00.000Z',
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: 'UNAUTHENTICATED' }, 401))
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: 'FORBIDDEN' }, 403))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const del = await deleteCloudNotebook({
      notebookId: SAMPLE_NOTEBOOK.id,
      expectedMetadataRevision: 1,
      fetchImpl: fetchMock,
    });
    expect(del.ok).toBe(true);

    const unauth = await listCloudNotebooks({ fetchImpl: fetchMock });
    expect(unauth.ok).toBe(false);
    if (!unauth.ok) expect(unauth.error.kind).toBe('unauthenticated');

    const forbidden = await renameCloudNotebook({
      notebookId: SAMPLE_NOTEBOOK.id,
      title: 'Nope',
      expectedMetadataRevision: 1,
      fetchImpl: fetchMock,
    });
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.error.kind).toBe('forbidden');

    const offline = await createCloudNotebook({
      title: 'Offline Retry',
      idempotencyKey: 'retry-key-0001',
      fetchImpl: fetchMock,
    });
    expect(offline.ok).toBe(false);
    if (!offline.ok) expect(offline.error.kind).toBe('unavailable');

    const rateAndNotFoundFetch: FetchLike = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'RATE_LIMITED' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '20' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ ok: false, error: 'NOTEBOOK_NOT_FOUND', message: 'Cloud notebook not found.' }, 404),
      );

    const rateLimited = await listCloudNotebooks({ fetchImpl: rateAndNotFoundFetch });
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.error.kind).toBe('rate_limited');
      if (rateLimited.error.kind === 'rate_limited') {
        expect(rateLimited.error.retryAfterSeconds).toBe(20);
      }
    }

    const notFound = await renameCloudNotebook({
      notebookId: SAMPLE_NOTEBOOK.id,
      title: 'Gone',
      expectedMetadataRevision: 1,
      fetchImpl: rateAndNotFoundFetch,
    });
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) {
      expect(notFound.error.kind).toBe('not_found');
      expect(notFound.error.message).toBe(
        'This notebook is no longer available to your account. The cloud list has been refreshed.',
      );
    }
  });
});
