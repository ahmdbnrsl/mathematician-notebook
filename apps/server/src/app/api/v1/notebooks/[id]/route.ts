import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import {
  authorizeNotebookAccess,
  requireAuthenticatedSession,
  requireCsrfOrigin,
} from '@/lib/authorization';
import {
  NotebookForbiddenError,
  NotebookNotFoundError,
  RenameConflictError,
} from '@/lib/cloudNotebookRepository';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  parseBoundedJsonObject,
  parseUuidParam,
  validateAllowedFields,
  validateMetadataRevision,
  validateNotebookTitle,
} from '@/lib/validation';

export const dynamic = 'force-dynamic';

const RENAME_ALLOWED_FIELDS = new Set(['title', 'expectedMetadataRevision']);
const DELETE_ALLOWED_FIELDS = new Set(['expectedMetadataRevision']);

interface RouteContext {
  readonly params: Promise<{ readonly id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const runtime = getCloudAuthRuntime();
  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) return authResult.response;

  const notebookRepo = runtime.notebookRepository;
  if (!notebookRepo) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Cloud notebook storage is not configured on this server.',
      },
      { status: 503, request, config: runtime.config },
    );
  }

  const { id } = await context.params;
  const idCheck = parseUuidParam(id);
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
      'view_metadata',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      { ok: true, notebook: authz.notebook },
      { status: 200, request, config: runtime.config },
    );
  } catch {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Cloud notebook storage is temporarily unavailable. Please try again later.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const runtime = getCloudAuthRuntime();
  const csrfDenied = requireCsrfOrigin(request, runtime.config);
  if (csrfDenied) return csrfDenied;

  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) return authResult.response;

  const notebookRepo = runtime.notebookRepository;
  if (!notebookRepo) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Cloud notebook storage is not configured on this server.',
      },
      { status: 503, request, config: runtime.config },
    );
  }

  const { id } = await context.params;
  const idCheck = parseUuidParam(id);
  if (!idCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: idCheck.error, message: idCheck.message },
      { status: idCheck.status, request, config: runtime.config },
    );
  }

  const bodyResult = await parseBoundedJsonObject(request);
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  const fieldsCheck = validateAllowedFields(bodyResult.value, RENAME_ALLOWED_FIELDS);
  if (!fieldsCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: fieldsCheck.error, message: fieldsCheck.message },
      { status: fieldsCheck.status, request, config: runtime.config },
    );
  }

  const titleCheck = validateNotebookTitle(bodyResult.value.title);
  if (!titleCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: titleCheck.error, message: titleCheck.message },
      { status: titleCheck.status, request, config: runtime.config },
    );
  }

  const revCheck = validateMetadataRevision(bodyResult.value.expectedMetadataRevision);
  if (!revCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: revCheck.error, message: revCheck.message },
      { status: revCheck.status, request, config: runtime.config },
    );
  }

  try {
    const authz = await authorizeNotebookAccess(
      notebookRepo,
      authResult.auth.user.id,
      idCheck.value,
      'rename_metadata',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const updated = await notebookRepo.renameNotebook({
      userId: authResult.auth.user.id,
      notebookId: idCheck.value,
      title: titleCheck.value,
      expectedMetadataRevision: revCheck.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      { ok: true, notebook: updated },
      { status: 200, request, config: runtime.config },
    );
  } catch (error) {
    if (error instanceof NotebookNotFoundError) {
      return jsonApiResponse(
        { ok: false, error: 'NOTEBOOK_NOT_FOUND', message: 'Cloud notebook not found.' },
        { status: 404, request, config: runtime.config },
      );
    }
    if (error instanceof NotebookForbiddenError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'FORBIDDEN',
          message: 'Only the cloud notebook owner can rename this record.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    if (error instanceof RenameConflictError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'REVISION_CONFLICT',
          message:
            'This cloud notebook was updated elsewhere. Review the latest title before renaming again.',
          conflict: {
            currentTitle: error.currentTitle,
            currentMetadataRevision: error.currentMetadataRevision,
            updatedAt: error.updatedAt,
          },
        },
        { status: 409, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not rename the cloud notebook record right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const runtime = getCloudAuthRuntime();
  const csrfDenied = requireCsrfOrigin(request, runtime.config);
  if (csrfDenied) return csrfDenied;

  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) return authResult.response;

  const notebookRepo = runtime.notebookRepository;
  if (!notebookRepo) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Cloud notebook storage is not configured on this server.',
      },
      { status: 503, request, config: runtime.config },
    );
  }

  const { id } = await context.params;
  const idCheck = parseUuidParam(id);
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

  const fieldsCheck = validateAllowedFields(bodyResult.value, DELETE_ALLOWED_FIELDS);
  if (!fieldsCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: fieldsCheck.error, message: fieldsCheck.message },
      { status: fieldsCheck.status, request, config: runtime.config },
    );
  }

  let expectedMetadataRevision: number | undefined;
  if (bodyResult.value.expectedMetadataRevision !== undefined) {
    const revCheck = validateMetadataRevision(bodyResult.value.expectedMetadataRevision);
    if (!revCheck.ok) {
      return jsonApiResponse(
        { ok: false, error: revCheck.error, message: revCheck.message },
        { status: revCheck.status, request, config: runtime.config },
      );
    }
    expectedMetadataRevision = revCheck.value;
  }

  try {
    const authz = await authorizeNotebookAccess(
      notebookRepo,
      authResult.auth.user.id,
      idCheck.value,
      'soft_delete',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const result = await notebookRepo.softDeleteNotebook({
      userId: authResult.auth.user.id,
      notebookId: idCheck.value,
      expectedMetadataRevision,
      now: runtime.now(),
    });

    return jsonApiResponse(
      {
        ok: true,
        deletedId: result.deletedId,
        deletedAt: result.deletedAt,
        metadataRevision: result.metadataRevision,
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
    if (error instanceof NotebookForbiddenError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'FORBIDDEN',
          message: 'Only the cloud notebook owner can delete this record.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    if (error instanceof RenameConflictError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'REVISION_CONFLICT',
          message:
            'This cloud notebook changed before deletion. Refresh your cloud notebooks and try again.',
          conflict: {
            currentTitle: error.currentTitle,
            currentMetadataRevision: error.currentMetadataRevision,
            updatedAt: error.updatedAt,
          },
        },
        { status: 409, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not delete the cloud notebook record right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, PATCH, DELETE, OPTIONS');
}
