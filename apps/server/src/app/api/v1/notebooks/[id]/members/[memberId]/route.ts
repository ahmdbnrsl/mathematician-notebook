import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import {
  authorizeNotebookAccess,
  requireAuthenticatedSession,
  requireCsrfOrigin,
} from '@/lib/authorization';
import {
  NotebookForbiddenError,
  NotebookNotFoundError,
  OwnershipProtectionError,
} from '@/lib/cloudNotebookRepository';
import { MembershipNotFoundError } from '@/lib/cloudSharingRepository';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  parseBoundedJsonObject,
  parseUuidParam,
  validateAllowedFields,
  validateShareRole,
} from '@/lib/validation';

export const dynamic = 'force-dynamic';

const UPDATE_ROLE_ALLOWED_FIELDS = new Set(['role']);

interface RouteContext {
  readonly params: Promise<{ readonly id: string; readonly memberId: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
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

  const { id, memberId } = await context.params;
  const idCheck = parseUuidParam(id, 'notebook ID');
  if (!idCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: idCheck.error, message: idCheck.message },
      { status: idCheck.status, request, config: runtime.config },
    );
  }
  const memberCheck = parseUuidParam(memberId, 'membership ID');
  if (!memberCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: memberCheck.error, message: memberCheck.message },
      { status: memberCheck.status, request, config: runtime.config },
    );
  }

  const bodyResult = await parseBoundedJsonObject(request);
  if (!bodyResult.ok) {
    return jsonApiResponse(
      { ok: false, error: bodyResult.error, message: bodyResult.message },
      { status: bodyResult.status, request, config: runtime.config },
    );
  }

  const fieldsCheck = validateAllowedFields(bodyResult.value, UPDATE_ROLE_ALLOWED_FIELDS);
  if (!fieldsCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: fieldsCheck.error, message: fieldsCheck.message },
      { status: fieldsCheck.status, request, config: runtime.config },
    );
  }

  const roleCheck = validateShareRole(bodyResult.value.role);
  if (!roleCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: roleCheck.error, message: roleCheck.message },
      { status: roleCheck.status, request, config: runtime.config },
    );
  }

  try {
    const authz = await authorizeNotebookAccess(
      notebookRepo,
      authResult.auth.user.id,
      idCheck.value,
      'manage_members',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const member = await sharingRepo.updateMemberRole({
      actorUserId: authResult.auth.user.id,
      notebookId: idCheck.value,
      membershipId: memberCheck.value,
      role: roleCheck.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      { ok: true, member },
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
          message: 'Only the cloud notebook owner can update member roles.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    if (error instanceof MembershipNotFoundError) {
      return jsonApiResponse(
        { ok: false, error: 'MEMBERSHIP_NOT_FOUND', message: 'Member not found.' },
        { status: 404, request, config: runtime.config },
      );
    }
    if (error instanceof OwnershipProtectionError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'OWNER_PROTECTED',
          message: 'The notebook owner role cannot be changed.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not update the member role right now. Please try again.',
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

  const { id, memberId } = await context.params;
  const idCheck = parseUuidParam(id, 'notebook ID');
  if (!idCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: idCheck.error, message: idCheck.message },
      { status: idCheck.status, request, config: runtime.config },
    );
  }
  const memberCheck = parseUuidParam(memberId, 'membership ID');
  if (!memberCheck.ok) {
    return jsonApiResponse(
      { ok: false, error: memberCheck.error, message: memberCheck.message },
      { status: memberCheck.status, request, config: runtime.config },
    );
  }

  try {
    const authz = await authorizeNotebookAccess(
      notebookRepo,
      authResult.auth.user.id,
      idCheck.value,
      'manage_members',
    );
    if (!authz.ok) {
      return jsonApiResponse(
        { ok: false, error: authz.error, message: authz.message },
        { status: authz.status, request, config: runtime.config },
      );
    }

    const result = await sharingRepo.revokeMember({
      actorUserId: authResult.auth.user.id,
      notebookId: idCheck.value,
      membershipId: memberCheck.value,
      now: runtime.now(),
    });
    return jsonApiResponse(
      {
        ok: true,
        revokedMembershipId: result.revokedMembershipId,
        revokedAt: result.revokedAt,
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
          message: 'Only the cloud notebook owner can remove members.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    if (error instanceof MembershipNotFoundError) {
      return jsonApiResponse(
        { ok: false, error: 'MEMBERSHIP_NOT_FOUND', message: 'Member not found.' },
        { status: 404, request, config: runtime.config },
      );
    }
    if (error instanceof OwnershipProtectionError) {
      return jsonApiResponse(
        {
          ok: false,
          error: 'OWNER_PROTECTED',
          message: 'The notebook owner cannot be removed from their own notebook.',
        },
        { status: 403, request, config: runtime.config },
      );
    }
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not remove this member right now. Please try again.',
      },
      { status: 503, request, config: runtime.config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'PATCH, DELETE, OPTIONS');
}
