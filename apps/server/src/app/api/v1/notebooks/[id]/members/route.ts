import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { authorizeNotebookAccess, requireAuthenticatedSession } from '@/lib/authorization';
import { NotebookNotFoundError } from '@/lib/cloudNotebookRepository';
import { getCloudAuthRuntime } from '@/lib/runtime';
import { parseUuidParam } from '@/lib/validation';

export const dynamic = 'force-dynamic';

interface RouteContext {
  readonly params: Promise<{ readonly id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const runtime = getCloudAuthRuntime();
  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) return authResult.response;

  const notebookRepo = runtime.notebookRepository;
  const sharingRepo = runtime.sharingRepository;
  if (!notebookRepo || !sharingRepo) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Cloud sharing storage is not configured on this server.',
      },
      { status: 503, request, config: runtime.config },
    );
  }

  const { id } = await context.params;
  const idCheck = parseUuidParam(id, 'notebook ID');
  if (!idCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: idCheck.error, message: idCheck.message },
      { status: idCheck.status, request, config: runtime.config },
    );
  }

  try {
    const authz = await authorizeNotebookAccess(
      notebookRepo,
      authResult.auth.user.id,
      idCheck.value,
      'view_members',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const members = await sharingRepo.listMembers(authResult.auth.user.id, idCheck.value);
    return jsonApiResponse(
      {
        ok: true,
        notebookId: idCheck.value,
        currentUserRole: authz.notebook.accessRole,
        members,
      },
      { status: 200, request, config: runtime.config },
    );
  } catch (error) {
    if (error instanceof NotebookNotFoundError) {
      return jsonApiResponse(
        { ok: false, error: 'NOTEBOOK_NOT_FOUND', message: 'Cloud notebook not found.' },
        { status: 404, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not load notebook members right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, OPTIONS');
}
