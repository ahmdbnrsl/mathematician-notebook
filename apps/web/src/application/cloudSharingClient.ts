/**
 * Pure client for Private Cloud Notebook Sharing & Membership Management (`CLOUD-00D`).
 *
 * Security & privacy guarantees:
 * - Uses `credentials: 'include'` for HttpOnly server sessions only.
 * - Never writes raw invitation tokens to localStorage, sessionStorage, query parameters,
 *   or Google OAuth redirect URLs.
 * - Constructs copyable invite links exclusively with URL fragments (`#invite=<token>`)
 *   so tokens are never sent in HTTP requests or Referer headers.
 */

import {
  DEFAULT_CLOUD_TIMEOUT_MS,
  fetchWithTimeout,
  resolveCloudApiBaseUrl,
  type FetchLike,
} from './cloudAccountClient';
import type { CloudNotebookItem, CloudNotebookRole } from './cloudNotebooksClient';

export type CloudShareRole = 'editor' | 'viewer';
export type CloudInvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked';

export interface CloudNotebookMember {
  readonly membershipId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly role: CloudNotebookRole;
  readonly isOwner: boolean;
  readonly isCurrentUser: boolean;
  readonly createdAt: string;
}

export interface CloudNotebookInvitation {
  readonly id: string;
  readonly notebookId: string;
  readonly targetRole: CloudShareRole;
  readonly status: CloudInvitationStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly acceptedByDisplayName: string | null;
}

export type CloudSharingError =
  | { readonly kind: 'unauthenticated'; readonly message: string }
  | { readonly kind: 'forbidden'; readonly message: string }
  | { readonly kind: 'owner_protected'; readonly message: string }
  | { readonly kind: 'not_found'; readonly message: string }
  | { readonly kind: 'invalid_invitation'; readonly message: string }
  | {
      readonly kind: 'already_member';
      readonly message: string;
      readonly existingRole: CloudNotebookRole | null;
    }
  | { readonly kind: 'limit_reached'; readonly message: string }
  | { readonly kind: 'already_accepted'; readonly message: string }
  | { readonly kind: 'rate_limited'; readonly message: string; readonly retryAfterSeconds: number | null }
  | { readonly kind: 'validation'; readonly message: string }
  | { readonly kind: 'timeout'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string };

export type CloudSharingResult<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly error: CloudSharingError };

const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Builds a copyable private sharing link putting the raw token ONLY in the URL fragment
 * (`#invite=<token>`), never in the query string.
 */
export function buildShareInviteLink(webOrigin: string, rawToken: string): string {
  const cleanOrigin = webOrigin.replace(/\/+$/, '');
  return `${cleanOrigin}/#invite=${encodeURIComponent(rawToken)}`;
}

/**
 * Returns true if the URL hash carries an `invite` parameter (even malformed),
 * allowing callers to strip sensitive or broken invite fragments from browser history promptly.
 */
export function hasInviteHashParam(hash: string): boolean {
  const trimmed = hash.trim();
  if (!trimmed.startsWith('#')) return false;
  return new URLSearchParams(trimmed.slice(1)).has('invite');
}

/**
 * Extracts a raw invite token from a browser `location.hash` value (`#invite=<token>`).
 * Returns `null` if absent or malformed.
 */
export function extractInviteTokenFromLocationHash(hash: string): string | null {
  const trimmed = hash.trim();
  if (!trimmed.startsWith('#')) return null;
  const fragment = trimmed.slice(1);
  const params = new URLSearchParams(fragment);
  const raw = params.get('invite')?.trim() ?? '';
  if (!INVITE_TOKEN_PATTERN.test(raw)) return null;
  return raw;
}

/**
 * Accepts either a raw invite code or a pasted `#invite=<token>` URL from manual user input.
 * Rejects query-string tokens or malformed strings cleanly without reflecting secrets.
 */
export function parseInviteTokenInput(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (INVITE_TOKEN_PATTERN.test(trimmed)) return trimmed;

  const hashIdx = trimmed.indexOf('#');
  if (hashIdx >= 0) {
    return extractInviteTokenFromLocationHash(trimmed.slice(hashIdx));
  }
  return null;
}

function parseMember(raw: unknown): CloudNotebookMember | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const role = obj.role;
  if (
    typeof obj.membershipId !== 'string' ||
    !obj.membershipId ||
    typeof obj.userId !== 'string' ||
    !obj.userId ||
    typeof obj.displayName !== 'string' ||
    (role !== 'owner' && role !== 'editor' && role !== 'viewer') ||
    typeof obj.createdAt !== 'string'
  ) {
    return null;
  }
  return Object.freeze({
    membershipId: obj.membershipId,
    userId: obj.userId,
    displayName: obj.displayName,
    role,
    isOwner: obj.isOwner === true && role === 'owner',
    isCurrentUser: obj.isCurrentUser === true,
    createdAt: obj.createdAt,
  });
}

function parseInvitation(raw: unknown): CloudNotebookInvitation | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const role = obj.targetRole;
  const status = obj.status;
  if (
    typeof obj.id !== 'string' ||
    !obj.id ||
    typeof obj.notebookId !== 'string' ||
    !obj.notebookId ||
    (role !== 'editor' && role !== 'viewer') ||
    (status !== 'pending' && status !== 'accepted' && status !== 'expired' && status !== 'revoked') ||
    typeof obj.createdAt !== 'string' ||
    typeof obj.expiresAt !== 'string'
  ) {
    return null;
  }
  return Object.freeze({
    id: obj.id,
    notebookId: obj.notebookId,
    targetRole: role,
    status,
    createdAt: obj.createdAt,
    expiresAt: obj.expiresAt,
    acceptedAt: typeof obj.acceptedAt === 'string' ? obj.acceptedAt : null,
    revokedAt: typeof obj.revokedAt === 'string' ? obj.revokedAt : null,
    acceptedByDisplayName:
      typeof obj.acceptedByDisplayName === 'string' ? obj.acceptedByDisplayName : null,
  });
}

function parseAcceptedNotebook(raw: unknown): CloudNotebookItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const role = obj.accessRole;
  if (
    typeof obj.id !== 'string' ||
    !obj.id ||
    typeof obj.ownerUserId !== 'string' ||
    typeof obj.title !== 'string' ||
    typeof obj.schemaVersion !== 'number' ||
    typeof obj.metadataRevision !== 'number' ||
    typeof obj.documentHeadRevision !== 'number' ||
    typeof obj.createdAt !== 'string' ||
    typeof obj.updatedAt !== 'string' ||
    (role !== 'owner' && role !== 'editor' && role !== 'viewer')
  ) {
    return null;
  }
  return Object.freeze({
    id: obj.id,
    ownerUserId: obj.ownerUserId,
    title: obj.title,
    schemaVersion: obj.schemaVersion,
    metadataRevision: obj.metadataRevision,
    documentHeadRevision: obj.documentHeadRevision,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
    accessRole: role,
    isOwner: role === 'owner' && obj.isOwner === true,
    contentSynced: false as const,
  });
}

async function parseSharingError(res: Response): Promise<CloudSharingError> {
  let code = '';
  let serverMessage = '';
  let existingRole: CloudNotebookRole | null = null;
  try {
    const body = (await res.json()) as {
      error?: unknown;
      message?: unknown;
      existingRole?: unknown;
    };
    if (typeof body.error === 'string') code = body.error;
    if (typeof body.message === 'string') serverMessage = body.message;
    if (
      body.existingRole === 'owner' ||
      body.existingRole === 'editor' ||
      body.existingRole === 'viewer'
    ) {
      existingRole = body.existingRole;
    }
  } catch {
    /* ignore non-JSON body */
  }

  if (res.status === 401) {
    return Object.freeze({
      kind: 'unauthenticated',
      message: 'Your cloud session expired. Sign in with Google again to continue.',
    });
  }
  if (res.status === 403) {
    if (code === 'OWNER_PROTECTED') {
      return Object.freeze({
        kind: 'owner_protected',
        message: serverMessage || 'The notebook owner cannot be removed or demoted.',
      });
    }
    return Object.freeze({
      kind: 'forbidden',
      message: serverMessage || 'Only the cloud notebook owner can manage sharing.',
    });
  }
  if (res.status === 404) {
    return Object.freeze({
      kind: 'not_found',
      message:
        serverMessage ||
        'This cloud notebook or sharing entry is no longer available.',
    });
  }
  if (res.status === 409) {
    if (code === 'ALREADY_MEMBER') {
      return Object.freeze({
        kind: 'already_member',
        message: serverMessage || 'You already have access to this cloud notebook.',
        existingRole,
      });
    }
    if (code === 'INVITATION_LIMIT_REACHED') {
      return Object.freeze({
        kind: 'limit_reached',
        message:
          serverMessage ||
          'Too many active pending invitations exist for this notebook. Revoke an unused invitation first.',
      });
    }
    if (code === 'INVITATION_ALREADY_ACCEPTED') {
      return Object.freeze({
        kind: 'already_accepted',
        message: serverMessage || 'This invitation has already been accepted.',
      });
    }
  }
  if (res.status === 429) {
    const rawRetry = res.headers.get('retry-after');
    const parsedRetry = rawRetry ? Number.parseInt(rawRetry, 10) : Number.NaN;
    return Object.freeze({
      kind: 'rate_limited',
      message:
        serverMessage || 'Too many requests right now. Please wait a moment before trying again.',
      retryAfterSeconds: Number.isFinite(parsedRetry) ? parsedRetry : null,
    });
  }
  if (res.status === 400) {
    if (code === 'INVITATION_INVALID_OR_EXPIRED') {
      return Object.freeze({
        kind: 'invalid_invitation',
        message:
          serverMessage || 'This invitation link or code is invalid or has expired.',
      });
    }
    return Object.freeze({
      kind: 'validation',
      message: serverMessage || 'Please check the sharing settings and try again.',
    });
  }
  return Object.freeze({
    kind: 'unavailable',
    message:
      "Can't reach cloud sharing right now. Your local notebooks remain available offline.",
  });
}

export async function listNotebookMembers(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<
  CloudSharingResult<{
    readonly members: readonly CloudNotebookMember[];
    readonly currentUserRole: CloudNotebookRole;
  }>
> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}/members`,
      { method: 'GET', credentials: 'include', cache: 'no-store' },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Loading notebook members timed out.' }
          : { kind: 'unavailable', message: "Can't reach cloud sharing right now." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as {
      ok?: unknown;
      members?: unknown;
      currentUserRole?: unknown;
    };
    const role = body.currentUserRole;
    if (
      body.ok !== true ||
      !Array.isArray(body.members) ||
      (role !== 'owner' && role !== 'editor' && role !== 'viewer')
    ) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud sharing returned an unexpected member list.',
        }),
      };
    }
    const members: CloudNotebookMember[] = [];
    for (const item of body.members) {
      const parsed = parseMember(item);
      if (parsed) members.push(parsed);
    }
    return { ok: true, members: Object.freeze(members), currentUserRole: role };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the notebook members response.',
      }),
    };
  }
}

export async function listNotebookInvitations(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudSharingResult<{ readonly invitations: readonly CloudNotebookInvitation[] }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}/invitations`,
      { method: 'GET', credentials: 'include', cache: 'no-store' },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Loading invitations timed out.' }
          : { kind: 'unavailable', message: "Can't reach cloud sharing right now." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as { ok?: unknown; invitations?: unknown };
    if (body.ok !== true || !Array.isArray(body.invitations)) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud sharing returned an unexpected invitation list.',
        }),
      };
    }
    const invitations: CloudNotebookInvitation[] = [];
    for (const item of body.invitations) {
      const parsed = parseInvitation(item);
      if (parsed) invitations.push(parsed);
    }
    return { ok: true, invitations: Object.freeze(invitations) };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the invitations response.',
      }),
    };
  }
}

export async function createNotebookInvitation(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly targetRole: CloudShareRole;
  readonly expiresInHours?: number;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<
  CloudSharingResult<{
    readonly invitation: CloudNotebookInvitation;
    readonly inviteToken: string;
  }>
> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}/invitations`,
      {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetRole: options.targetRole,
          ...(options.expiresInHours !== undefined
            ? { expiresInHours: options.expiresInHours }
            : {}),
        }),
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Creating the invitation timed out.' }
          : { kind: 'unavailable', message: "Can't create an invitation while offline." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as {
      ok?: unknown;
      invitation?: unknown;
      inviteToken?: unknown;
    };
    const invitation = parseInvitation(body.invitation);
    if (
      body.ok !== true ||
      !invitation ||
      typeof body.inviteToken !== 'string' ||
      !INVITE_TOKEN_PATTERN.test(body.inviteToken)
    ) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an invalid invitation response.',
        }),
      };
    }
    return { ok: true, invitation, inviteToken: body.inviteToken };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the created invitation response.',
      }),
    };
  }
}

export async function revokeNotebookInvitation(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly invitationId: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudSharingResult<{ readonly invitation: CloudNotebookInvitation }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}/invitations/${encodeURIComponent(options.invitationId)}`,
      { method: 'DELETE', credentials: 'include', cache: 'no-store' },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Revoking the invitation timed out.' }
          : { kind: 'unavailable', message: "Can't revoke this invitation right now." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as { ok?: unknown; invitation?: unknown };
    const invitation = parseInvitation(body.invitation);
    if (body.ok !== true || !invitation) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected revocation response.',
        }),
      };
    }
    return { ok: true, invitation };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the revocation response.',
      }),
    };
  }
}

export async function updateNotebookMemberRole(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly membershipId: string;
  readonly role: CloudShareRole;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudSharingResult<{ readonly member: CloudNotebookMember }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}/members/${encodeURIComponent(options.membershipId)}`,
      {
        method: 'PATCH',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: options.role }),
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Updating the member role timed out.' }
          : { kind: 'unavailable', message: "Can't update member role right now." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as { ok?: unknown; member?: unknown };
    const member = parseMember(body.member);
    if (body.ok !== true || !member) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected member update.',
        }),
      };
    }
    return { ok: true, member };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the member role update response.',
      }),
    };
  }
}

export async function revokeNotebookMember(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly membershipId: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudSharingResult<{ readonly revokedMembershipId: string }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}/members/${encodeURIComponent(options.membershipId)}`,
      { method: 'DELETE', credentials: 'include', cache: 'no-store' },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Removing this member timed out.' }
          : { kind: 'unavailable', message: "Can't remove this member right now." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as { ok?: unknown; revokedMembershipId?: unknown };
    if (body.ok !== true || typeof body.revokedMembershipId !== 'string') {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected member removal response.',
        }),
      };
    }
    return { ok: true, revokedMembershipId: body.revokedMembershipId };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the member removal response.',
      }),
    };
  }
}

export async function leaveSharedNotebook(options: {
  readonly apiBaseUrl?: string;
  readonly notebookId: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<CloudSharingResult<{ readonly leftNotebookId: string }>> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/notebooks/${encodeURIComponent(options.notebookId)}/leave`,
      { method: 'POST', credentials: 'include', cache: 'no-store' },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Leaving this notebook timed out.' }
          : { kind: 'unavailable', message: "Can't leave this shared notebook right now." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as { ok?: unknown; leftNotebookId?: unknown };
    if (body.ok !== true || typeof body.leftNotebookId !== 'string') {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected response while leaving.',
        }),
      };
    }
    return { ok: true, leftNotebookId: body.leftNotebookId };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the leave response.',
      }),
    };
  }
}

export async function acceptNotebookInvitation(options: {
  readonly apiBaseUrl?: string;
  readonly token: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<
  CloudSharingResult<{
    readonly notebook: CloudNotebookItem;
    readonly membershipId: string;
    readonly role: CloudShareRole;
  }>
> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/invitations/accept`,
      {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: options.token }),
      },
      options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS,
    );
  } catch (error) {
    return {
      ok: false,
      error: Object.freeze(
        isAbortError(error)
          ? { kind: 'timeout', message: 'Accepting the invitation timed out.' }
          : { kind: 'unavailable', message: "Can't reach cloud sharing right now." },
      ),
    };
  }

  if (!res.ok) return { ok: false, error: await parseSharingError(res) };

  try {
    const body = (await res.json()) as {
      ok?: unknown;
      notebook?: unknown;
      membershipId?: unknown;
      role?: unknown;
    };
    const notebook = parseAcceptedNotebook(body.notebook);
    const role = body.role;
    if (
      body.ok !== true ||
      !notebook ||
      typeof body.membershipId !== 'string' ||
      (role !== 'editor' && role !== 'viewer')
    ) {
      return {
        ok: false,
        error: Object.freeze({
          kind: 'unavailable',
          message: 'Cloud server returned an unexpected acceptance response.',
        }),
      };
    }
    return { ok: true, notebook, membershipId: body.membershipId, role };
  } catch {
    return {
      ok: false,
      error: Object.freeze({
        kind: 'unavailable',
        message: 'Could not read the invitation acceptance response.',
      }),
    };
  }
}
