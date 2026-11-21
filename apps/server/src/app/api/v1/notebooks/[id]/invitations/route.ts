import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import {
  authorizeNotebookAccess,
  requireAuthenticatedSession,
  requireCsrfOrigin,
} from '@/lib/authorization';
import {
  NotebookForbiddenError,
  NotebookNotFoundError,
} from '@/lib/cloudNotebookRepository';
import { InvitationLimitExceededError } from '@/lib/cloudSharingRepository';
import { INVITATION_CREATE_RATE_LIMIT, consumeRateLimit } from '@/lib/rateLimit';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  parseBoundedJsonObject,
  parseUuidParam,
  validateAllowedFields,
  validateInviteExpiresInHours,
  validateShareRole,
} from '@/lib/validation';

export const dynamic = 'force-dynamic';

const CREATE_INVITATION_ALLOWED_FIELDS = new Set(['targetRole', 'expiresInHours']);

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
      'manage_invitations',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const invitations = await sharingRepo.listInvitations(
      authResult.auth.user.id,
      idCheck.value,
      runtime.now(),
    );
    return jsonApiResponse(
      { ok: true, notebookId: idCheck.value, invitations },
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
          message: 'Only the cloud notebook owner can view sharing invitations.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not load sharing invitations right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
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

  const bodyResult = await parseBoundedJsonObject(request);
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  const fieldsCheck = validateAllowedFields(bodyResult.value, CREATE_INVITATION_ALLOWED_FIELDS);
  if (!fieldsCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: fieldsCheck.error, message: fieldsCheck.message },
      { status: fieldsCheck.status, request, config: runtime.config },
    );
  }

  const roleCheck = validateShareRole(bodyResult.value.targetRole);
  if (!roleCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: roleCheck.error, message: roleCheck.message },
      { status: roleCheck.status, request, config: runtime.config },
    );
  }

  const expiryCheck = validateInviteExpiresInHours(bodyResult.value.expiresInHours);
  if (!expiryCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: expiryCheck.error, message: expiryCheck.message },
      { status: expiryCheck.status, request, config: runtime.config },
    );
  }

  try {
    const authz = await authorizeNotebookAccess(
      notebookRepo,
      authResult.auth.user.id,
      idCheck.value,
      'invite_members',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const rateDecision = consumeRateLimit(
      INVITATION_CREATE_RATE_LIMIT,
      authResult.auth.user.id,
      runtime.now(),
    );
    if (!rateDecision.allowed) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'RATE_LIMITED',
          message: 'Too many sharing invitations created recently. Please wait a moment and try again.',
        },
        {
          status: 429,
          request,
          config: runtime.config,
          retryAfterSeconds: rateDecision.retryAfterSeconds,
        },
      );
    }

    const created = await sharingRepo.createInvitation({
      actorUserId: authResult.auth.user.id,
      notebookId: idCheck.value,
      targetRole: roleCheck.value,
      expiresInHours: expiryCheck.value,
      now: runtime.now(),
    });

    return jsonApiResponse(
      {
        ok: true,
        invitation: created.invitation,
        inviteToken: created.rawToken,
      },
      { status: 201, request, config: runtime.config },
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
          message: 'Only the cloud notebook owner can create sharing invitations.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    if (error instanceof InvitationLimitExceededError) {
      return jsonApiResponse(
        { ok: false, error: 'INVITATION_LIMIT_REACHED', message: error.message },
        { status: 409, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not create the sharing invitation right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, POST, OPTIONS');
}
