/**
 * Pure client for Cloud Notebook Ownership metadata API (`CLOUD-00C`).
 *
 * Security & offline-first guarantees:
 * - Only manages cloud notebook metadata (title, ownership, role, revisions).
 * - Never uploads local notebook document contents or links local IndexedDB IDs silently.
 * - Uses `credentials: 'include'` for HttpOnly server sessions only.
 * - Preserves caller-supplied creation idempotency keys across retries.
 */

import {
  DEFAULT_CLOUD_TIMEOUT_MS,
  fetchWithTimeout,
  resolveCloudApiBaseUrl,
  type FetchLike,
} from './cloudAccountClient';

export type CloudNotebookRole = 'owner' | 'editor' | 'viewer';

export interface CloudNotebookItem {
  readonly id: string;
  readonly ownerUserId: string;
  readonly title: string;
  readonly schemaVersion: number;
  readonly metadataRevision: number;
  readonly documentHeadRevision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly accessRole: CloudNotebookRole;
  readonly isOwner: boolean;
  readonly contentSynced: false;
}

export interface CloudNotebookConflictInfo {
  readonly currentTitle: string;
  readonly currentMetadataRevision: number;
  readonly updatedAt: string;
}

export type CloudNotebookError =
  | { readonly kind: 'unauthenticated'; readonly message: string }
  | { readonly kind: 'forbidden'; readonly message: string }
  | { readonly kind: 'not_found'; readonly message: string }
  | { readonly kind: 'validation'; readonly message: string }
  | { readonly kind: 'idempotency_deleted'; readonly message: string }
  | {
      readonly kind: 'conflict';
      readonly message: string;
      readonly conflict: CloudNotebookConflictInfo | null;
    }
  | {
      readonly kind: 'rate_limited';
      readonly message: string;
      readonly retryAfterSeconds: number | null;
    }
  | { readonly kind: 'timeout'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string };

export type CloudNotebookResult<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly error: CloudNotebookError };

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function parseNotebookItem(raw: unknown): CloudNotebookItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const role = obj.accessRole;
  if (
    typeof obj.id !== 'string' ||
    !obj.id ||
    typeof obj.ownerUserId !== 'string' ||
    !obj.ownerUserId ||
    typeof obj.title !== 'string' ||
    typeof obj.schemaVersion !== 'number' ||
    typeof obj.metadataRevision !== 'number' ||
    typeof obj.documentHeadRevision !== 'number' ||
    typeof obj.createdAt !== 'string' ||
    typeof obj.updatedAt !== 'string' ||
    (role !== 'owner' && role !== 'editor' && role !== 'viewer')
  ) {
    return null;
  }
  return Object.freeze({
    id: obj.id,
    ownerUserId: obj.ownerUserId,
    title: obj.title,
    schemaVersion: obj.schemaVersion,
    metadataRevision: obj.metadataRevision,
    documentHeadRevision: obj.documentHeadRevision,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
    accessRole: role,
    isOwner: role === 'owner' && obj.isOwner === true,
    contentSynced: false as const,
  });
}

async function parseErrorResponse(res: Response): Promise<CloudNotebookError> {
  let code = '';
  let serverMessage = '';
  let conflict: CloudNotebookConflictInfo | null = null;
  try {
    const body = (await res.json()) as {
      error?: unknown;
      message?: unknown;
      conflict?: {
        currentTitle?: unknown;
        currentMetadataRevision?: unknown;
        updatedAt?: unknown;
      };
    };
    if (typeof body.error === 'string') code = body.error;
    if (typeof body.message === 'string') serverMessage = body.message;
    if (
      body.conflict &&
      typeof body.conflict.currentTitle === 'string' &&
      typeof body.conflict.currentMetadataRevision === 'number' &&
      typeof body.conflict.updatedAt === 'string'
    ) {
      conflict = Object.freeze({
        currentTitle: body.conflict.currentTitle,
        currentMetadataRevision: body.conflict.currentMetadataRevision,
        updatedAt: body.conflict.updatedAt,
      });
    }
  } catch {
    /* ignore non-JSON error body */
  }

  if (res.status === 401) {
    return Object.freeze({
      kind: 'unauthenticated',
      message: 'Your cloud session expired. Sign in with Google again to continue.',
    });
  }
  if (res.status === 403) {
    return Object.freeze({
      kind: 'forbidden',
      message: serverMessage || 'Only the cloud notebook owner can make this change.',
    });
  }
  if (res.status === 404) {
    return Object.freeze({
      kind: 'not_found',
      message: 'This notebook is no longer available to your account. The cloud list has been refreshed.',
    });
  }
  if (res.status === 409) {
    if (code === 'IDEMPOTENCY_KEY_ALREADY_DELETED') {
      return Object.freeze({
        kind: 'idempotency_deleted',
        message: 'That cloud record was already deleted. Start a fresh creation request if you still want a new record.',
      });
    }
    return Object.freeze({
      kind: 'conflict',
      message:
        serverMessage ||
        'This cloud notebook was updated elsewhere. Review the latest title before retrying.',
      conflict,
    });
  }
  if (res.status === 429) {
    const rawRetry = res.headers.get('retry-after');
    const parsedRetry = rawRetry ? Number.parseInt(rawRetry, 10) : Number.NaN;
    return Object.freeze({
      kind: 'rate_limited',
      message:
        serverMessage || 'Too many cloud requests right now. Please wait a moment before trying again.',
      retryAfterSeconds: Number.isFinite(parsedRetry) ? parsedRetry : null,
    });
  }
  if (res.status === 400 || res.status === 413 || res.status === 415) {
    return Object.freeze({
      kind: 'validation',
      message: serverMessage || 'Please check the notebook title and try again.',
    });
  }
  return Object.freeze({
    kind: 'unavailable',
    message:
      "Can't reach cloud notebook storage right now. Your local notebooks are still available offline.",
  });
}

export async function listCloudNotebooks(options: {
  readonly apiBaseUrl?: string;
  readonly limit?: number;
  readonly cursor?: string | null;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
} = {}): Promise<
  CloudNotebookResult<{
    readonly notebooks: readonly CloudNotebookItem[];
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  }>
> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const url = new URL('/api/v1/notebooks', baseUrl);
  if (options.limit !== undefined) url.searchParams.set('limit', String(options.limit));
  if (options.cursor) url.searchParams.set('cursor', options.cursor);

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      url.toString(),
      { method: 'GET', credentials: 'include', cache: 'no-store' },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? {
              kind: 'timeout',
              message: 'Loading cloud notebooks timed out. Try again when ready.',
            }
          : {
              kind: 'unavailable',
              message:
                "Can't connect to your cloud notebooks right now. Your local notebooks are still available.",
            },
      ),
    };
  }

  if (!res.ok) {
    return { ok: false, error: await parseErrorResponse(res) };
  }

  try {
    const body = (await res.json()) as {
      ok?: unknown;
      notebooks?: unknown;
      nextCursor?: unknown;
      hasMore?: unknown;
    };
    if (body.ok !== true || !Array.isArray(body.notebooks)) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud notebooks returned an unexpected response.',
        }),
      };
    }
    const notebooks: CloudNotebookItem[] = [];
    for (const item of body.notebooks) {
      const parsed = parseNotebookItem(item);
      if (parsed) notebooks.push(parsed);
    }
    return {
      ok: true,
      notebooks: Object.freeze(notebooks),
      nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null,
      hasMore: body.hasMore === true,
    };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the cloud notebooks response.',
      }),
    };
  }
}

export async function createCloudNotebook(options: {
  readonly apiBaseUrl?: string;
  readonly title: string;
  readonly idempotencyKey: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudNotebookResult<{ readonly notebook: CloudNotebookItem; readonly created: boolean }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks`,
      {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: options.title,
          idempotencyKey: options.idempotencyKey,
        }),
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? {
              kind: 'timeout',
              message:
                'Creating the cloud notebook record timed out. You can safely retry without creating a duplicate.',
            }
          : {
              kind: 'unavailable',
              message:
                "Can't connect to save this cloud notebook record. You can safely retry once connected—no duplicate will be created.",
            },
      ),
    };
  }

  if (!res.ok) {
    return { ok: false, error: await parseErrorResponse(res) };
  }

  try {
    const body = (await res.json()) as { ok?: unknown; created?: unknown; notebook?: unknown };
    const notebook = parseNotebookItem(body.notebook);
    if (body.ok !== true || !notebook) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an invalid notebook record.',
        }),
      };
    }
    return { ok: true, notebook, created: body.created !== false };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the created cloud notebook response.',
      }),
    };
  }
}

export async function renameCloudNotebook(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly title: string;
  readonly expectedMetadataRevision: number;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudNotebookResult<{ readonly notebook: CloudNotebookItem }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}`,
      {
        method: 'PATCH',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: options.title,
          expectedMetadataRevision: options.expectedMetadataRevision,
        }),
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Renaming timed out. Try again when ready.' }
          : {
              kind: 'unavailable',
              message: "Can't connect to rename this cloud notebook right now.",
            },
      ),
    };
  }

  if (!res.ok) {
    return { ok: false, error: await parseErrorResponse(res) };
  }

  try {
    const body = (await res.json()) as { ok?: unknown; notebook?: unknown };
    const notebook = parseNotebookItem(body.notebook);
    if (body.ok !== true || !notebook) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an invalid updated notebook record.',
        }),
      };
    }
    return { ok: true, notebook };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the renamed cloud notebook response.',
      }),
    };
  }
}

export async function deleteCloudNotebook(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly expectedMetadataRevision?: number;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudNotebookResult<{ readonly deletedId: string; readonly deletedAt: string }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  const init: RequestInit = {
    method: 'DELETE',
    credentials: 'include',
    cache: 'no-store',
    ...(options.expectedMetadataRevision !== undefined
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedMetadataRevision: options.expectedMetadataRevision }),
        }
      : {}),
  };

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}`,
      init,
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Deleting the cloud record timed out. Refresh to check its status.' }
          : {
              kind: 'unavailable',
              message: "Can't connect to delete this cloud notebook right now. Local notebooks are unaffected.",
            },
      ),
    };
  }

  if (!res.ok) {
    return { ok: false, error: await parseErrorResponse(res) };
  }

  try {
    const body = (await res.json()) as { ok?: unknown; deletedId?: unknown; deletedAt?: unknown };
    if (body.ok !== true || typeof body.deletedId !== 'string' || typeof body.deletedAt !== 'string') {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected deletion response.',
        }),
      };
    }
    return { ok: true, deletedId: body.deletedId, deletedAt: body.deletedAt };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the deletion response.',
      }),
    };
  }
}
