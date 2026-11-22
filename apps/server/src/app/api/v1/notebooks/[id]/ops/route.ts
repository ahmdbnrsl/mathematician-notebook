import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { requireAuthenticatedSession, requireCsrfOrigin } from '@/lib/authorization';
import { SYNC_OPS_PUSH_RATE_LIMIT, consumeRateLimit } from '@/lib/rateLimit';
import { getCloudAuthRuntime } from '@/lib/runtime';
import { SYNC_ENGINE_LIMITS } from '@/lib/syncDocumentEngine';
import {
  mapSyncErrorToResponse,
  parseSyncOpsQuery,
  requireDocumentSyncReady,
} from '@/lib/syncHttp';
import { parseBoundedJsonObject, parseUuidParam } from '@/lib/validation';

export const dynamic = 'force-dynamic';

// Allow small HTTP formatting overhead while exact 256 KiB UTF-8 batch limit
// is enforced authoritatively inside validateOperationBatch (syncDocumentEngine).
const MAX_OPS_PUSH_HTTP_BODY_BYTES = SYNC_ENGINE_LIMITS.maxOperationBatchBytes + 16 * 1024;

interface RouteContext {
  readonly params: Promise<{ readonly id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const runtime = getCloudAuthRuntime();
  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) return authResult.response;

  const gate = requireDocumentSyncReady(request, runtime);
  if (!gate.ok) return gate.response;

  const { id } = await context.params;
  const idCheck = parseUuidParam(id);
  if (!idCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: idCheck.error, message: idCheck.message },
      { status: idCheck.status, request, config: runtime.config },
    );
  }

  let reqUrl: URL;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return jsonApiResponse(
      { ok: false, error: 'INVALID_REQUEST_URL', message: 'Invalid request URL.' },
      { status: 400, request, config: runtime.config },
    );
  }

  const queryCheck = parseSyncOpsQuery(reqUrl);
  if (!queryCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: queryCheck.error, message: queryCheck.message },
      { status: queryCheck.status, request, config: runtime.config },
    );
  }

  try {
    const result = await gate.repo.listOperations({
      userId: authResult.auth.user.id,
      notebookId: idCheck.value,
      afterRevision: queryCheck.value.afterRevision,
      limit: queryCheck.value.limit,
    });
    return jsonApiResponse(
      {
        ok: true,
        notebookId: result.notebookId,
        documentHeadRevision: result.documentHeadRevision,
        afterRevision: result.afterRevision,
        operations: result.operations,
        hasMore: result.hasMore,
      },
      { status: 200, request, config: runtime.config },
    );
  } catch (error) {
    return mapSyncErrorToResponse(error, request, runtime.config);
  }
}

export async function POST(request: Request, context: RouteContext) {
  const runtime = getCloudAuthRuntime();
  const csrfDenied = requireCsrfOrigin(request, runtime.config);
  if (csrfDenied) return csrfDenied;

  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) return authResult.response;

  const gate = requireDocumentSyncReady(request, runtime);
  if (!gate.ok) return gate.response;

  const { id } = await context.params;
  const idCheck = parseUuidParam(id);
  if (!idCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: idCheck.error, message: idCheck.message },
      { status: idCheck.status, request, config: runtime.config },
    );
  }

  const rate = consumeRateLimit(
    SYNC_OPS_PUSH_RATE_LIMIT,
    `${authResult.auth.user.id}:${idCheck.value}`,
    runtime.now(),
  );
  if (!rate.allowed) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'RATE_LIMITED',
        message: 'Too many document sync requests right now. Please wait before trying again.',
      },
      {
        status: 429,
        request,
        config: runtime.config,
        retryAfterSeconds: rate.retryAfterSeconds,
      },
    );
  }

  const bodyResult = await parseBoundedJsonObject(request, {
    maxBytes: MAX_OPS_PUSH_HTTP_BODY_BYTES,
  });
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  try {
    const result = await gate.repo.pushOperations({
      actorUserId: authResult.auth.user.id,
      notebookId: idCheck.value,
      rawBatch: bodyResult.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      {
        ok: true,
        replayed: result.replayed,
        previousRevision: result.previousRevision,
        documentHeadRevision: result.documentHeadRevision,
        committedOperations: result.committedOperations,
      },
      { status: 200, request, config: runtime.config },
    );
  } catch (error) {
    return mapSyncErrorToResponse(error, request, runtime.config);
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, POST, OPTIONS');
}
