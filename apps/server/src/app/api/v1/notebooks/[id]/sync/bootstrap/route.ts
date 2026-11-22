import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { requireAuthenticatedSession, requireCsrfOrigin } from '@/lib/authorization';
import { SYNC_BOOTSTRAP_RATE_LIMIT, consumeRateLimit } from '@/lib/rateLimit';
import { getCloudAuthRuntime } from '@/lib/runtime';
import { SYNC_ENGINE_LIMITS } from '@/lib/syncDocumentEngine';
import { mapSyncErrorToResponse, requireDocumentSyncReady } from '@/lib/syncHttp';
import { parseBoundedJsonObject, parseUuidParam } from '@/lib/validation';

export const dynamic = 'force-dynamic';

// Allow up to 4 MiB canonical snapshot + bounded JSON envelope overhead; exact 4 MiB
// canonical byte limit is enforced inside validateBootstrapSnapshot / syncDocumentEngine.
const MAX_BOOTSTRAP_HTTP_BODY_BYTES = SYNC_ENGINE_LIMITS.maxSnapshotBytes + 64 * 1024;

interface RouteContext {
  readonly params: Promise<{ readonly id: string }>;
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
    SYNC_BOOTSTRAP_RATE_LIMIT,
    `${authResult.auth.user.id}:${idCheck.value}`,
    runtime.now(),
  );
  if (!rate.allowed) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'RATE_LIMITED',
        message: 'Too many document bootstrap requests. Please wait before trying again.',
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
    maxBytes: MAX_BOOTSTRAP_HTTP_BODY_BYTES,
  });
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  try {
    const result = await gate.repo.bootstrapDocument({
      actorUserId: authResult.auth.user.id,
      notebookId: idCheck.value,
      rawEnvelope: bodyResult.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      {
        ok: true,
        created: result.created,
        documentHeadRevision: result.documentHeadRevision,
        snapshot: result.snapshot,
      },
      { status: result.created ? 201 : 200, request, config: runtime.config },
    );
  } catch (error) {
    return mapSyncErrorToResponse(error, request, runtime.config);
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'POST, OPTIONS');
}
