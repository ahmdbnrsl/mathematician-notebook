import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { requireAuthenticatedSession, requireCsrfOrigin } from '@/lib/authorization';
import {
  AlreadyNotebookMemberError,
  InvalidInvitationError,
} from '@/lib/cloudSharingRepository';
import { INVITATION_ACCEPT_RATE_LIMIT, consumeRateLimit } from '@/lib/rateLimit';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  parseBoundedJsonObject,
  validateAllowedFields,
  validateInvitationToken,
} from '@/lib/validation';

export const dynamic = 'force-dynamic';

const ACCEPT_ALLOWED_FIELDS = new Set(['token']);

export async function POST(request: Request) {
  const runtime = getCloudAuthRuntime();
  const csrfDenied = requireCsrfOrigin(request, runtime.config);
  if (csrfDenied) return csrfDenied;

  const authResult = await requireAuthenticatedSession(request, runtime);
  if (!authResult.ok) return authResult.response;

  const sharingRepo = runtime.sharingRepository;
  if (!sharingRepo) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Cloud sharing storage is not configured on this server.',
      },
      { status: 503, request, config: runtime.config },
    );
  }

  const rateDecision = consumeRateLimit(
    INVITATION_ACCEPT_RATE_LIMIT,
    authResult.auth.user.id,
    runtime.now(),
  );
  if (!rateDecision.allowed) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'RATE_LIMITED',
        message: 'Too many invitation attempts. Please wait a moment before trying again.',
      },
      {
        status: 429,
        request,
        config: runtime.config,
        retryAfterSeconds: rateDecision.retryAfterSeconds,
      },
    );
  }

  const bodyResult = await parseBoundedJsonObject(request);
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  const fieldsCheck = validateAllowedFields(bodyResult.value, ACCEPT_ALLOWED_FIELDS);
  if (!fieldsCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: fieldsCheck.error, message: fieldsCheck.message },
      { status: fieldsCheck.status, request, config: runtime.config },
    );
  }

  const tokenCheck = validateInvitationToken(bodyResult.value.token);
  if (!tokenCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: tokenCheck.error, message: tokenCheck.message },
      { status: tokenCheck.status, request, config: runtime.config },
    );
  }

  try {
    const accepted = await sharingRepo.acceptInvitation({
      actorUserId: authResult.auth.user.id,
      rawToken: tokenCheck.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      {
        ok: true,
        notebook: accepted.notebook,
        membershipId: accepted.membershipId,
        role: accepted.role,
      },
      { status: 200, request, config: runtime.config },
    );
  } catch (error) {
    if (error instanceof InvalidInvitationError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'INVITATION_INVALID_OR_EXPIRED',
          message: error.message,
        },
        { status: 400, request, config: runtime.config },
      );
    }
    if (error instanceof AlreadyNotebookMemberError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'ALREADY_MEMBER',
          message: error.message,
          existingRole: error.existingRole,
        },
        { status: 409, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not accept this invitation right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'POST, OPTIONS');
}
