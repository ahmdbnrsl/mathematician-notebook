import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import {
  authorizeNotebookAccess,
  requireAuthenticatedSession,
  requireCsrfOrigin,
} from '@/lib/authorization';
import {
  NotebookNotFoundError,
  OwnershipProtectionError,
} from '@/lib/cloudNotebookRepository';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  parseBoundedJsonObject,
  parseUuidParam,
  validateAllowedFields,
} from '@/lib/validation';

export const dynamic = 'force-dynamic';

const LEAVE_ALLOWED_FIELDS = new Set<string>();

interface RouteContext {
  readonly params: Promise<{ readonly id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const runtime = getCloudAuthRuntime();
  const csrfDenied = requireCsrfOrigin(request, runtime.config);
  if (csrfDenied) return csrfDenied;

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

  const bodyResult = await parseBoundedJsonObject(request, { allowEmpty: true });
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  const fieldsCheck = validateAllowedFields(bodyResult.value, LEAVE_ALLOWED_FIELDS);
  if (!fieldsCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: fieldsCheck.error, message: fieldsCheck.message },
      { status: fieldsCheck.status, request, config: runtime.config },
    );
  }

  try {
    const authz = await authorizeNotebookAccess(
      notebookRepo,
      authResult.auth.user.id,
      idCheck.value,
      'leave_notebook',
    );
    if (!authz.ok) {
      const errorCode =
        authz.status === 403 && authz.message.includes('owners cannot leave')
          ? 'OWNER_PROTECTED'
          : authz.error;
      return jsonApiResponse(
        { ok: false, error: errorCode, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const result = await sharingRepo.leaveNotebook({
      actorUserId: authResult.auth.user.id,
      notebookId: idCheck.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      {
        ok: true,
        leftNotebookId: result.leftNotebookId,
        leftAt: result.leftAt,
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
    if (error instanceof OwnershipProtectionError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'OWNER_PROTECTED',
          message: 'Notebook owners cannot leave their own cloud notebook.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not leave this shared notebook right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'POST, OPTIONS');
}
