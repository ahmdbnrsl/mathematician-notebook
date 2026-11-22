/**
 * CLOUD-01B — Manual HTTP Client for `CLOUD-01A` Document Synchronization API.
 *
 * Security & offline-first guarantees:
 * - Invoked ONLY by explicit user actions (Enable cloud sync / Sync now).
 * - Never starts timers, polling loops, or automatic retries.
 * - Uses `credentials: 'include'` and `cache: 'no-store'` with HttpOnly server sessions.
 * - Never sends outputs, execution state, credentials, or local-only metadata fields.
 */

import {
  DEFAULT_CLOUD_TIMEOUT_MS,
  fetchWithTimeout,
  resolveCloudApiBaseUrl,
  type FetchLike,
} from './cloudAccountClient';
import type { CloudNotebookRole } from './cloudNotebooksClient';
import type {
  BootstrapSnapshotEnvelope,
  ClientDocumentOperation,
  SharedNotebookDocument,
} from './syncDocumentAdapter';

export interface ClientOperationBatchRequest {
  readonly protocolVersion: 1;
  readonly schemaVersion: 2;
  readonly baseRevision: number;
  readonly operations: readonly ClientDocumentOperation[];
}

export interface CloudDocumentSyncState {
  readonly notebookId: string;
  readonly accessRole: CloudNotebookRole;
  readonly isOwner: boolean;
  readonly metadataRevision: number;
  readonly documentHeadRevision: number;
  readonly latestSnapshotRevision: number | null;
  readonly bootstrapped: boolean;
}

export interface CloudDocumentSnapshot {
  readonly snapshotId: string;
  readonly notebookId: string;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentSha256: string;
  readonly byteSize: number;
  readonly document: SharedNotebookDocument;
  readonly createdByUserId: string;
  readonly createdAt: string;
}

export interface CommittedCloudOperation {
  readonly operationId?: string;
  readonly notebookId: string;
  readonly revision: number;
  readonly clientOpId: string;
  readonly actorUserId: string;
  readonly opType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export type CloudDocumentSyncError =
  | { readonly kind: 'unauthenticated'; readonly message: string }
  | { readonly kind: 'forbidden'; readonly message: string }
  | { readonly kind: 'not_found'; readonly message: string }
  | { readonly kind: 'validation'; readonly code: string; readonly message: string }
  | {
      readonly kind: 'already_bootstrapped';
      readonly message: string;
      readonly documentHeadRevision: number | null;
    }
  | { readonly kind: 'not_bootstrapped'; readonly message: string }
  | {
      readonly kind: 'sync_conflict';
      readonly message: string;
      readonly currentHeadRevision: number | null;
      readonly expectedBaseRevision: number | null;
      readonly missingOperationsCount: number;
    }
  | {
      readonly kind: 'partial_duplicate_batch';
      readonly message: string;
      readonly duplicateClientOpIds: readonly string[];
      readonly documentHeadRevision: number | null;
    }
  | { readonly kind: 'revision_overflow'; readonly message: string }
  | { readonly kind: 'conflict'; readonly message: string }
  | { readonly kind: 'payload_too_large'; readonly code: string; readonly message: string }
  | {
      readonly kind: 'rate_limited';
      readonly message: string;
      readonly retryAfterSeconds: number | null;
    }
  | { readonly kind: 'sync_disabled'; readonly message: string }
  | { readonly kind: 'schema_not_ready'; readonly message: string }
  | { readonly kind: 'timeout'; readonly message: string }
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string };

export type CloudDocumentSyncResult<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly error: CloudDocumentSyncError };

export interface CloudSyncClientOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}

const SYNC_WRITE_TIMEOUT_MS = 15_000;

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parseRetryAfterHeader(res: Response): number | null {
  const raw = res.headers.get('retry-after');
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const delta = Math.ceil((dateMs - Date.now()) / 1000);
    return delta > 0 ? delta : 1;
  }
  return null;
}

function parseSyncState(raw: unknown): CloudDocumentSyncState | null {
  if (!isPlainRecord(raw)) return null;
  const role = raw.accessRole;
  if (
    typeof raw.notebookId !== 'string' ||
    !raw.notebookId ||
    (role !== 'owner' && role !== 'editor' && role !== 'viewer') ||
    typeof raw.isOwner !== 'boolean' ||
    typeof raw.metadataRevision !== 'number' ||
    typeof raw.documentHeadRevision !== 'number' ||
    (raw.latestSnapshotRevision !== null && typeof raw.latestSnapshotRevision !== 'number') ||
    typeof raw.bootstrapped !== 'boolean'
  ) {
    return null;
  }
  return Object.freeze({
    notebookId: raw.notebookId,
    accessRole: role,
    isOwner: role === 'owner' && raw.isOwner,
    metadataRevision: raw.metadataRevision,
    documentHeadRevision: raw.documentHeadRevision,
    latestSnapshotRevision: raw.latestSnapshotRevision,
    bootstrapped: raw.bootstrapped,
  });
}

function parseSnapshot(raw: unknown): CloudDocumentSnapshot | null {
  if (!isPlainRecord(raw)) return null;
  if (
    typeof raw.snapshotId !== 'string' ||
    typeof raw.notebookId !== 'string' ||
    typeof raw.revision !== 'number' ||
    typeof raw.schemaVersion !== 'number' ||
    typeof raw.contentSha256 !== 'string' ||
    typeof raw.byteSize !== 'number' ||
    !isPlainRecord(raw.document) ||
    typeof raw.createdByUserId !== 'string' ||
    typeof raw.createdAt !== 'string'
  ) {
    return null;
  }
  return Object.freeze({
    snapshotId: raw.snapshotId,
    notebookId: raw.notebookId,
    revision: raw.revision,
    schemaVersion: raw.schemaVersion,
    contentSha256: raw.contentSha256,
    byteSize: raw.byteSize,
    document: raw.document as unknown as SharedNotebookDocument,
    createdByUserId: raw.createdByUserId,
    createdAt: raw.createdAt,
  });
}

function parseCommittedOperation(raw: unknown): CommittedCloudOperation | null {
  if (!isPlainRecord(raw)) return null;
  if (
    (raw.operationId !== undefined && typeof raw.operationId !== 'string') ||
    typeof raw.notebookId !== 'string' ||
    !raw.notebookId ||
    typeof raw.revision !== 'number' ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision < 1 ||
    typeof raw.clientOpId !== 'string' ||
    !raw.clientOpId ||
    typeof raw.actorUserId !== 'string' ||
    !raw.actorUserId ||
    typeof raw.opType !== 'string' ||
    !raw.opType ||
    !isPlainRecord(raw.payload) ||
    typeof raw.createdAt !== 'string'
  ) {
    return null;
  }
  return Object.freeze({
    ...(typeof raw.operationId === 'string' ? { operationId: raw.operationId } : {}),
    notebookId: raw.notebookId,
    revision: raw.revision,
    clientOpId: raw.clientOpId,
    actorUserId: raw.actorUserId,
    opType: raw.opType,
    payload: raw.payload,
    createdAt: raw.createdAt,
  });
}

async function parseSyncErrorResponse(res: Response): Promise<CloudDocumentSyncError> {
  let code = '';
  let serverMessage = '';
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (isPlainRecord(parsed)) {
      body = parsed;
      if (typeof parsed.error === 'string') code = parsed.error;
      if (typeof parsed.message === 'string') serverMessage = parsed.message;
    }
  } catch {
    // Non-JSON error body handled by HTTP status fallback below.
  }

  if (res.status === 401) {
    return {
      kind: 'unauthenticated',
      message: serverMessage || 'Your cloud session expired. Sign in again before syncing.',
    };
  }
  if (res.status === 403) {
    return {
      kind: 'forbidden',
      message:
        serverMessage ||
        'You do not have permission to write to this cloud notebook. Local changes remain safely saved on this device.',
    };
  }
  if (res.status === 404) {
    return {
      kind: 'not_found',
      message:
        serverMessage ||
        'Cloud notebook access was revoked or the notebook no longer exists. Your local copy remains untouched.',
    };
  }
  if (res.status === 409) {
    if (code === 'ALREADY_BOOTSTRAPPED') {
      return {
        kind: 'already_bootstrapped',
        message:
          serverMessage ||
          'This cloud notebook already contains synced document history and cannot be overwritten.',
        documentHeadRevision:
          typeof body.documentHeadRevision === 'number' ? body.documentHeadRevision : null,
      };
    }
    if (code === 'DOCUMENT_NOT_BOOTSTRAPPED') {
      return {
        kind: 'not_bootstrapped',
        message:
          serverMessage ||
          'Cloud document has not been bootstrapped yet. Enable cloud sync first.',
      };
    }
    if (code === 'SYNC_CONFLICT') {
      const conflictObj = isPlainRecord(body.conflict) ? body.conflict : null;
      const missingOps = Array.isArray(conflictObj?.missingOperations)
        ? conflictObj.missingOperations.length
        : 0;
      return {
        kind: 'sync_conflict',
        message:
          serverMessage ||
          'Cloud notebook has newer remote revisions. Sync stopped to protect your local changes.',
        currentHeadRevision:
          typeof conflictObj?.currentHeadRevision === 'number'
            ? conflictObj.currentHeadRevision
            : null,
        expectedBaseRevision:
          typeof conflictObj?.expectedBaseRevision === 'number'
            ? conflictObj.expectedBaseRevision
            : null,
        missingOperationsCount: missingOps,
      };
    }
    if (code === 'PARTIAL_DUPLICATE_BATCH') {
      const dupes = Array.isArray(body.duplicateClientOpIds)
        ? body.duplicateClientOpIds.filter((id): id is string => typeof id === 'string')
        : [];
      return {
        kind: 'partial_duplicate_batch',
        message:
          serverMessage ||
          'Part of this batch was already committed on the server. Confirmed operations were pruned; click Sync now to push remaining changes.',
        duplicateClientOpIds: Object.freeze(dupes),
        documentHeadRevision:
          typeof body.documentHeadRevision === 'number' ? body.documentHeadRevision : null,
      };
    }
    if (code === 'REVISION_OVERFLOW') {
      return {
        kind: 'revision_overflow',
        message:
          serverMessage ||
          'This cloud notebook reached the maximum supported document revision ceiling.',
      };
    }
    return {
      kind: 'conflict',
      message: serverMessage || 'Cloud document conflict detected. Your local copy is preserved.',
    };
  }
  if (res.status === 413) {
    return {
      kind: 'payload_too_large',
      code: code || 'PAYLOAD_TOO_LARGE',
      message:
        serverMessage ||
        'Payload exceeds the cloud synchronization size limit (4 MiB snapshot / 256 KiB batch).',
    };
  }
  if (res.status === 429) {
    const headerSeconds = parseRetryAfterHeader(res);
    const bodySeconds =
      typeof body.retryAfterSeconds === 'number' &&
      Number.isFinite(body.retryAfterSeconds) &&
      body.retryAfterSeconds > 0
        ? Math.ceil(body.retryAfterSeconds)
        : null;
    const retryAfterSeconds = headerSeconds ?? bodySeconds;
    return {
      kind: 'rate_limited',
      message: retryAfterSeconds
        ? `Cloud sync is rate limited. Wait about ${retryAfterSeconds} seconds before clicking Sync now again.`
        : serverMessage || 'Cloud sync is temporarily rate limited. Wait briefly before retrying.',
      retryAfterSeconds,
    };
  }
  if (res.status === 503) {
    if (code === 'SYNC_NOT_ENABLED') {
      return {
        kind: 'sync_disabled',
        message:
          serverMessage ||
          'Cloud document synchronization is not currently enabled on the cloud server. Your notebook remains safely saved locally.',
      };
    }
    if (code === 'SYNC_SCHEMA_NOT_READY') {
      return {
        kind: 'schema_not_ready',
        message:
          serverMessage ||
          'Cloud synchronization storage is not ready on the server yet. Your notebook remains safely saved locally.',
      };
    }
    return {
      kind: 'unavailable',
      message:
        serverMessage ||
        'Cloud synchronization service is currently unavailable. Your notebook remains safely saved locally.',
    };
  }
  if (res.status === 400 || res.status === 422) {
    return {
      kind: 'validation',
      code: code || 'VALIDATION_ERROR',
      message: serverMessage || 'Cloud server rejected the sync payload.',
    };
  }
  return {
    kind: 'unavailable',
    message:
      serverMessage ||
      `Cloud sync failed with HTTP ${res.status}. Your local notebook and pending queue remain intact.`,
  };
}

function classifyNetworkFailure(error: unknown): CloudDocumentSyncError {
  if (isAbortError(error)) {
    return {
      kind: 'timeout',
      message:
        'Cloud sync request timed out. Pending changes remain queued locally; retry manually when ready.',
    };
  }
  return {
    kind: 'network',
    message:
      'Could not reach the cloud sync API. Your local notebook and queued operations remain safely preserved.',
  };
}

export async function getCloudSyncState(
  cloudNotebookId: string,
  options: CloudSyncClientOptions = {},
): Promise<CloudDocumentSyncResult<{ readonly state: CloudDocumentSyncState }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${baseUrl}/api/v1/notebooks/${encodeURIComponent(cloudNotebookId)}/sync/state`;
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
    if (!res.ok) {
      return { ok: false, error: await parseSyncErrorResponse(res) };
    }
    const body: unknown = await res.json();
    const state = isPlainRecord(body) ? parseSyncState(body.state) : null;
    if (!state) {
      return {
        ok: false,
        error: {
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected sync state response.',
        },
      };
    }
    return { ok: true, state };
  } catch (error) {
    return { ok: false, error: classifyNetworkFailure(error) };
  }
}

export async function bootstrapCloudDocument(
  cloudNotebookId: string,
  envelope: BootstrapSnapshotEnvelope,
  options: CloudSyncClientOptions = {},
): Promise<
  CloudDocumentSyncResult<{
    readonly created: boolean;
    readonly documentHeadRevision: number;
    readonly snapshot: CloudDocumentSnapshot;
  }>
> {
  const baseUrl = resolveCloudApiBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${baseUrl}/api/v1/notebooks/${encodeURIComponent(cloudNotebookId)}/sync/bootstrap`;
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(envelope),
      },
      options.timeoutMs ?? SYNC_WRITE_TIMEOUT_MS,
    );
    if (!res.ok) {
      return { ok: false, error: await parseSyncErrorResponse(res) };
    }
    const body: unknown = await res.json();
    if (!isPlainRecord(body)) {
      return {
        ok: false,
        error: {
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected bootstrap response.',
        },
      };
    }
    const snapshot = parseSnapshot(body.snapshot);
    const created = body.created === true;
    const documentHeadRevision =
      typeof body.documentHeadRevision === 'number'
        ? body.documentHeadRevision
        : snapshot?.revision ?? null;
    if (!snapshot || documentHeadRevision === null) {
      return {
        ok: false,
        error: {
          kind: 'unavailable',
          message: 'Cloud server returned an incomplete bootstrap confirmation.',
        },
      };
    }
    return { ok: true, created, documentHeadRevision, snapshot };
  } catch (error) {
    return { ok: false, error: classifyNetworkFailure(error) };
  }
}

export async function getCloudSnapshot(
  cloudNotebookId: string,
  options: CloudSyncClientOptions = {},
): Promise<CloudDocumentSyncResult<{ readonly snapshot: CloudDocumentSnapshot }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${baseUrl}/api/v1/notebooks/${encodeURIComponent(cloudNotebookId)}/sync/snapshot`;
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
    if (!res.ok) {
      return { ok: false, error: await parseSyncErrorResponse(res) };
    }
    const body: unknown = await res.json();
    const snapshot = isPlainRecord(body) ? parseSnapshot(body.snapshot) : null;
    if (!snapshot) {
      return {
        ok: false,
        error: {
          kind: 'unavailable',
          message: 'Cloud server returned an invalid snapshot payload.',
        },
      };
    }
    return { ok: true, snapshot };
  } catch (error) {
    return { ok: false, error: classifyNetworkFailure(error) };
  }
}

export async function listCloudOperations(
  cloudNotebookId: string,
  params: { readonly afterRevision: number; readonly limit?: number },
  options: CloudSyncClientOptions = {},
): Promise<
  CloudDocumentSyncResult<{
    readonly notebookId: string;
    readonly documentHeadRevision: number;
    readonly afterRevision: number;
    readonly operations: readonly CommittedCloudOperation[];
    readonly hasMore: boolean;
  }>
> {
  const baseUrl = resolveCloudApiBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const qs = new URLSearchParams({
    afterRevision: String(params.afterRevision),
  });
  if (params.limit !== undefined) {
    qs.set('limit', String(params.limit));
  }
  const url = `${baseUrl}/api/v1/notebooks/${encodeURIComponent(cloudNotebookId)}/ops?${qs.toString()}`;
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
    if (!res.ok) {
      return { ok: false, error: await parseSyncErrorResponse(res) };
    }
    const body: unknown = await res.json();
    if (
      !isPlainRecord(body) ||
      typeof body.notebookId !== 'string' ||
      typeof body.documentHeadRevision !== 'number' ||
      typeof body.afterRevision !== 'number' ||
      !Array.isArray(body.operations) ||
      typeof body.hasMore !== 'boolean'
    ) {
      return {
        ok: false,
        error: {
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected operations response.',
        },
      };
    }
    const operations: CommittedCloudOperation[] = [];
    for (const item of body.operations) {
      const parsed = parseCommittedOperation(item);
      if (!parsed) {
        return {
          ok: false,
          error: {
            kind: 'unavailable',
            message: 'Cloud server returned a malformed operation entry.',
          },
        };
      }
      operations.push(parsed);
    }
    return {
      ok: true,
      notebookId: body.notebookId,
      documentHeadRevision: body.documentHeadRevision,
      afterRevision: body.afterRevision,
      operations: Object.freeze(operations),
      hasMore: body.hasMore,
    };
  } catch (error) {
    return { ok: false, error: classifyNetworkFailure(error) };
  }
}

export async function pushCloudOperations(
  cloudNotebookId: string,
  batch: ClientOperationBatchRequest,
  options: CloudSyncClientOptions = {},
): Promise<
  CloudDocumentSyncResult<{
    readonly replayed: boolean;
    readonly previousRevision: number;
    readonly documentHeadRevision: number;
    readonly committedOperations: readonly CommittedCloudOperation[];
  }>
> {
  const baseUrl = resolveCloudApiBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${baseUrl}/api/v1/notebooks/${encodeURIComponent(cloudNotebookId)}/ops`;
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(batch),
      },
      options.timeoutMs ?? SYNC_WRITE_TIMEOUT_MS,
    );
    if (!res.ok) {
      return { ok: false, error: await parseSyncErrorResponse(res) };
    }
    const body: unknown = await res.json();
    if (
      !isPlainRecord(body) ||
      typeof body.replayed !== 'boolean' ||
      typeof body.previousRevision !== 'number' ||
      typeof body.documentHeadRevision !== 'number' ||
      !Array.isArray(body.committedOperations)
    ) {
      return {
        ok: false,
        error: {
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected operation push confirmation.',
        },
      };
    }
    const committedOperations: CommittedCloudOperation[] = [];
    for (const item of body.committedOperations) {
      const parsed = parseCommittedOperation(item);
      if (!parsed) {
        return {
          ok: false,
          error: {
            kind: 'unavailable',
            message: 'Cloud server returned a malformed committed operation entry.',
          },
        };
      }
      committedOperations.push(parsed);
    }
    return {
      ok: true,
      replayed: body.replayed,
      previousRevision: body.previousRevision,
      documentHeadRevision: body.documentHeadRevision,
      committedOperations: Object.freeze(committedOperations),
    };
  } catch (error) {
    return { ok: false, error: classifyNetworkFailure(error) };
  }
}
