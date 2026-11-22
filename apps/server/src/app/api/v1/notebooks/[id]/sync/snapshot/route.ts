import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { requireAuthenticatedSession } from '@/lib/authorization';
import { getCloudAuthRuntime } from '@/lib/runtime';
import { mapSyncErrorToResponse, requireDocumentSyncReady } from '@/lib/syncHttp';
import { parseUuidParam } from '@/lib/validation';

export const dynamic = 'force-dynamic';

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

  try {
    const snapshot = await gate.repo.getLatestSnapshot({
      userId: authResult.auth.user.id,
      notebookId: idCheck.value,
    });
    return jsonApiResponse({ ok: true, snapshot }, { status: 200, request, config: runtime.config });
  } catch (error) {
    return mapSyncErrorToResponse(error, request, runtime.config);
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, OPTIONS');
}
