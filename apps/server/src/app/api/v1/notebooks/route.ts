import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { requireAuthenticatedSession, requireCsrfOrigin } from '@/lib/authorization';
import { IdempotencyDeletedError } from '@/lib/cloudNotebookRepository';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  parseBoundedJsonObject,
  parseListPagination,
  validateAllowedFields,
  validateIdempotencyKey,
  validateNotebookTitle,
} from '@/lib/validation';

export const dynamic = 'force-dynamic';

const CREATE_ALLOWED_FIELDS = new Set(['title', 'idempotencyKey']);

export async function GET(request: Request) {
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

  let reqUrl: URL;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return jsonApiResponse(
      { ok: false, error: 'INVALID_REQUEST_URL', message: 'Invalid request URL.' },
      { status: 400, request, config: runtime.config },
    );
  }

  const pagination = parseListPagination(reqUrl);
  if (!pagination.ok) {
    return jsonApiResponse(
      { ok: false, error: pagination.error, message: pagination.message },
      { status: pagination.status, request, config: runtime.config },
    );
  }

  try {
    const result = await notebookRepo.listAccessibleNotebooks(
      authResult.auth.user.id,
      pagination.value,
    );
    return jsonApiResponse(
      {
        ok: true,
        notebooks: result.notebooks,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      },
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

export async function POST(request: Request) {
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

  const bodyResult = await parseBoundedJsonObject(request);
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  const fieldsCheck = validateAllowedFields(bodyResult.value, CREATE_ALLOWED_FIELDS);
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

  const keyCheck = validateIdempotencyKey(bodyResult.value.idempotencyKey);
  if (!keyCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: keyCheck.error, message: keyCheck.message },
      { status: keyCheck.status, request, config: runtime.config },
    );
  }

  try {
    const result = await notebookRepo.createNotebook({
      ownerUserId: authResult.auth.user.id,
      title: titleCheck.value,
      idempotencyKey: keyCheck.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      {
        ok: true,
        created: result.created,
        notebook: result.notebook,
      },
      { status: result.created ? 201 : 200, request, config: runtime.config },
    );
  } catch (error) {
    if (error instanceof IdempotencyDeletedError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'IDEMPOTENCY_KEY_ALREADY_DELETED',
          message:
            'A cloud notebook record created with this request key was already deleted. Start a new creation request.',
        },
        { status: 409, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not save the cloud notebook record right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, POST, OPTIONS');
}
