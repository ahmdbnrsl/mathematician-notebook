import type { NextResponse } from 'next/server';
import { jsonApiResponse } from './apiResponse';
import type {
  CloudNotebookRecord,
  CloudNotebookRepository,
  NotebookRole,
} from './cloudNotebookRepository';
import type { CloudServerConfig } from './config';
import type { ActiveSessionLookup } from './identityRepository';
import type { CloudAuthRuntime } from './runtime';
import {
  SESSION_COOKIE_NAME,
  hashSessionToken,
  isCsrfOriginAllowed,
  parseCookies,
  serializeClearedCookie,
} from './sessionCookie';

export type NotebookAction =
  | 'list_metadata'
  | 'view_metadata'
  | 'rename_metadata'
  | 'soft_delete'
  | 'view_members'
  | 'invite_members'
  | 'manage_invitations'
  | 'manage_members'
  | 'leave_notebook'
  | 'edit_content';

/**
 * Authoritative role permission matrix for CLOUD-00C + CLOUD-00D (extensible for CLOUD-01 sync).
 * `edit_content` remains explicitly deferred until CLOUD-01.
 */
export const ROLE_ACTION_MATRIX: Readonly<
  Record<NotebookRole, Readonly<Record<NotebookAction, boolean>>>
> = Object.freeze({
  owner: Object.freeze({
    list_metadata: true,
    view_metadata: true,
    rename_metadata: true,
    soft_delete: true,
    view_members: true,
    invite_members: true,
    manage_invitations: true,
    manage_members: true,
    leave_notebook: false,
    edit_content: false,
  }),
  editor: Object.freeze({
    list_metadata: true,
    view_metadata: true,
    rename_metadata: false,
    soft_delete: false,
    view_members: true,
    invite_members: false,
    manage_invitations: false,
    manage_members: false,
    leave_notebook: true,
    edit_content: false,
  }),
  viewer: Object.freeze({
    list_metadata: true,
    view_metadata: true,
    rename_metadata: false,
    soft_delete: false,
    view_members: true,
    invite_members: false,
    manage_invitations: false,
    manage_members: false,
    leave_notebook: true,
    edit_content: false,
  }),
});

export function canPerformNotebookAction(role: NotebookRole, action: NotebookAction): boolean {
  return ROLE_ACTION_MATRIX[role][action];
}

export type SessionAuthResult =
  | Readonly<{ ok: true; auth: ActiveSessionLookup }>
  | Readonly<{ ok: false; response: NextResponse }>;

/**
 * Verifies the active server-managed session cookie against the database.
 * Never trusts client-supplied user IDs or permission flags.
 */
export async function requireAuthenticatedSession(
  request: Request,
  runtime: CloudAuthRuntime,
): Promise<SessionAuthResult> {
  const { config, repository, now } = runtime;

  if (!config.isAuthOperational || !repository) {
    return {
      ok: false,
      response: jsonApiResponse(
        {
          ok: false,
          error: 'AUTH_NOT_CONFIGURED',
          message: 'Cloud account authentication is not configured on this server.',
        },
        { status: 503, request, config },
      ),
    };
  }

  const cookies = parseCookies(request.headers.get('cookie'));
  const rawToken = cookies.get(SESSION_COOKIE_NAME);
  if (!rawToken) {
    return {
      ok: false,
      response: jsonApiResponse(
        {
          ok: false,
          error: 'UNAUTHENTICATED',
          message: 'Sign in with Google to access cloud account resources.',
        },
        { status: 401, request, config },
      ),
    };
  }

  try {
    const tokenHash = hashSessionToken(rawToken);
    const active = await repository.findActiveSessionByTokenHash(tokenHash, now());
    if (!active) {
      return {
        ok: false,
        response: jsonApiResponse(
          {
            ok: false,
            error: 'SESSION_EXPIRED_OR_REVOKED',
            message: 'Your cloud session has expired or been signed out. Sign in again.',
          },
          {
            status: 401,
            request,
            config,
            cookies: [serializeClearedCookie(SESSION_COOKIE_NAME, { secure: config.secureCookies })],
          },
        ),
      };
    }
    return { ok: true, auth: active };
  } catch {
    return {
      ok: false,
      response: jsonApiResponse(
        {
          ok: false,
          error: 'STORAGE_UNAVAILABLE',
          message: 'Account storage is temporarily unavailable. Please try again later.',
        },
        { status: 503, request, config },
      ),
    };
  }
}

export function requireCsrfOrigin(
  request: Request,
  config: CloudServerConfig,
): NextResponse | null {
  if (!isCsrfOriginAllowed(request, config)) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'CSRF_ORIGIN_DENIED',
        message: 'Request origin is not permitted for this operation.',
      },
      { status: 403, request, config },
    );
  }
  return null;
}

export type NotebookAuthorizationResult =
  | Readonly<{ ok: true; notebook: CloudNotebookRecord }>
  | Readonly<{ ok: false; status: 403 | 404; error: string; message: string }>;

/**
 * Enforces database-backed membership authorization on a specific cloud notebook.
 * Returns `404 NOTEBOOK_NOT_FOUND` for missing, soft-deleted, or non-member notebooks
 * to prevent cross-user ID enumeration, and `403 FORBIDDEN` when an active non-owner
 * member attempts an owner-only action.
 */
export async function authorizeNotebookAccess(
  notebookRepository: CloudNotebookRepository,
  userId: string,
  notebookId: string,
  action: NotebookAction,
): Promise<NotebookAuthorizationResult> {
  const notebook = await notebookRepository.getAccessibleNotebook(userId, notebookId);
  if (!notebook) {
    return {
      ok: false,
      status: 404,
      error: 'NOTEBOOK_NOT_FOUND',
      message: 'Cloud notebook not found.',
    };
  }
  if (!canPerformNotebookAction(notebook.accessRole, action)) {
    const message =
      action === 'leave_notebook' && notebook.accessRole === 'owner'
        ? 'Notebook owners cannot leave their own cloud notebook.'
        : 'Only the cloud notebook owner can perform this action.';
    return {
      ok: false,
      status: 403,
      error: 'FORBIDDEN',
      message,
    };
  }
  return { ok: true, notebook };
}
