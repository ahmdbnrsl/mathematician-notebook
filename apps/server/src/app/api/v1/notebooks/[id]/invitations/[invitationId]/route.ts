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
import {
  InvitationAlreadyAcceptedError,
  InvitationNotFoundError,
} from '@/lib/cloudSharingRepository';
import { getCloudAuthRuntime } from '@/lib/runtime';
import { parseUuidParam } from '@/lib/validation';

export const dynamic = 'force-dynamic';

interface RouteContext {
  readonly params: Promise<{ readonly id: string; readonly invitationId: string }>;
}

export async function DELETE(request: Request, context: RouteContext) {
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

  const { id, invitationId } = await context.params;
  const idCheck = parseUuidParam(id, 'notebook ID');
  if (!idCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: idCheck.error, message: idCheck.message },
      { status: idCheck.status, request, config: runtime.config },
    );
  }
  const inviteCheck = parseUuidParam(invitationId, 'invitation ID');
  if (!inviteCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: inviteCheck.error, message: inviteCheck.message },
      { status: inviteCheck.status, request, config: runtime.config },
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

    const invitation = await sharingRepo.revokeInvitation({
      actorUserId: authResult.auth.user.id,
      notebookId: idCheck.value,
      invitationId: inviteCheck.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      { ok: true, invitation },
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
          message: 'Only the cloud notebook owner can revoke sharing invitations.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    if (error instanceof InvitationNotFoundError) {
      return jsonApiResponse(
        { ok: false, error: 'INVITATION_NOT_FOUND', message: 'Invitation not found.' },
        { status: 404, request, config: runtime.config },
      );
    }
    if (error instanceof InvitationAlreadyAcceptedError) {
      return jsonApiResponse(
        { ok: false, error: 'INVITATION_ALREADY_ACCEPTED', message: error.message },
        { status: 409, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not revoke this invitation right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'DELETE, OPTIONS');
}
