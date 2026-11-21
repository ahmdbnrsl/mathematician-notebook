/**
 * Reusable runtime request & contract validation for Cloud API routes.
 * Enforces size caps, strict JSON parsing, UUID format, title normalization,
 * idempotency keys, optimistic concurrency revisions, pagination bounds,
 * and rejection of unexpected or privilege-injection client fields.
 */

export const MAX_JSON_BODY_BYTES = 16 * 1024; // 16 KiB cap for metadata payloads
export const MAX_NOTEBOOK_TITLE_LENGTH = 200;
export const DEFAULT_LIST_LIMIT = 25;
export const MAX_LIST_LIMIT = 100;
export const DEFAULT_INVITE_EXPIRES_IN_HOURS = 72;
export const MIN_INVITE_EXPIRES_IN_HOURS = 1;
export const MAX_INVITE_EXPIRES_IN_HOURS = 168; // 7 days
export const MAX_ACTIVE_PENDING_INVITATIONS = 20;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const INVITATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const CONTROL_CHARS_PATTERN = /[\u0000-\u001F\u007F]/g;

const FORBIDDEN_PRIVILEGE_FIELDS = new Set([
  'id',
  'owner',
  'ownerId',
  'owner_id',
  'ownerUserId',
  'owner_user_id',
  'userId',
  'user_id',
  'actorId',
  'actor_id',
  'role',
  'accessRole',
  'access_role',
  'permissions',
  'memberships',
  'isOwner',
  'is_owner',
  'deletedAt',
  'deleted_at',
  'createdAt',
  'created_at',
  'updatedAt',
  'updated_at',
  'schemaVersion',
  'schema_version',
  'metadataRevision',
  'metadata_revision',
  'documentHeadRevision',
  'document_head_revision',
]);

export type ValidationFailure = Readonly<{
  ok: false;
  status: number;
  error: string;
  message: string;
}>;

export type ValidationResult<T> = Readonly<{ ok: true; value: T }> | ValidationFailure;

export interface ListPaginationParams {
  readonly limit: number;
  readonly cursor: { readonly updatedAt: string; readonly id: string } | null;
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

export function parseUuidParam(raw: string | undefined, label = 'notebook ID'): ValidationResult<string> {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (!UUID_PATTERN.test(normalized)) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_UUID',
      message: `Invalid ${label} format.`,
    };
  }
  return { ok: true, value: normalized };
}

/**
 * Normalizes and validates a cloud notebook title:
 * strips disallowed control characters, trims surrounding whitespace,
 * rejects empty titles, and enforces max length.
 */
export function validateNotebookTitle(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_TITLE',
      message: 'Notebook title must be a text string.',
    };
  }
  const normalized = raw
    .replace(CONTROL_CHARS_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC');
  if (normalized.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_TITLE',
      message: 'Notebook title cannot be empty.',
    };
  }
  if (normalized.length > MAX_NOTEBOOK_TITLE_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_TITLE',
      message: `Notebook title must be ${MAX_NOTEBOOK_TITLE_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, value: normalized };
}

export function validateIdempotencyKey(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(raw.trim())) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_IDEMPOTENCY_KEY',
      message:
        'A valid creation idempotency key (8–128 characters: letters, digits, ., _, :, -) is required.',
    };
  }
  return { ok: true, value: raw.trim() };
}

export function validateMetadataRevision(raw: unknown): ValidationResult<number> {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > Number.MAX_SAFE_INTEGER) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_METADATA_REVISION',
      message: 'expectedMetadataRevision must be a positive integer.',
    };
  }
  return { ok: true, value: raw };
}

export type ShareableNotebookRole = 'editor' | 'viewer';

export function validateShareRole(raw: unknown): ValidationResult<ShareableNotebookRole> {
  if (raw !== 'editor' && raw !== 'viewer') {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_ROLE',
      message: 'Role must be either "editor" or "viewer".',
    };
  }
  return { ok: true, value: raw };
}

export function validateInviteExpiresInHours(raw: unknown): ValidationResult<number> {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_INVITE_EXPIRES_IN_HOURS };
  }
  if (
    typeof raw !== 'number' ||
    !Number.isInteger(raw) ||
    raw < MIN_INVITE_EXPIRES_IN_HOURS ||
    raw > MAX_INVITE_EXPIRES_IN_HOURS
  ) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_EXPIRY',
      message: `expiresInHours must be an integer between ${MIN_INVITE_EXPIRES_IN_HOURS} and ${MAX_INVITE_EXPIRES_IN_HOURS}.`,
    };
  }
  return { ok: true, value: raw };
}

export function validateInvitationToken(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      status: 400,
      error: 'INVITATION_INVALID_OR_EXPIRED',
      message: 'This invitation link or code is invalid or has expired.',
    };
  }
  const trimmed = raw.trim();
  if (!INVITATION_TOKEN_PATTERN.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      error: 'INVITATION_INVALID_OR_EXPIRED',
      message: 'This invitation link or code is invalid or has expired.',
    };
  }
  return { ok: true, value: trimmed };
}

export function encodeListCursor(updatedAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ u: updatedAt, i: id }), 'utf8').toString('base64url');
}

export function decodeListCursor(
  raw: string,
): ValidationResult<{ readonly updatedAt: string; readonly id: string }> {
  if (raw.length > 256) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_PAGINATION',
      message: 'Invalid pagination cursor.',
    };
  }
  try {
    const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      u?: unknown;
      i?: unknown;
    };
    if (
      typeof decoded.u !== 'string' ||
      Number.isNaN(Date.parse(decoded.u)) ||
      !isValidUuid(decoded.i)
    ) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_PAGINATION',
        message: 'Invalid pagination cursor.',
      };
    }
    return {
      ok: true,
      value: Object.freeze({ updatedAt: new Date(decoded.u).toISOString(), id: decoded.i.toLowerCase() }),
    };
  } catch {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_PAGINATION',
      message: 'Invalid pagination cursor.',
    };
  }
}

export function parseListPagination(url: URL): ValidationResult<ListPaginationParams> {
  const rawLimit = url.searchParams.get('limit');
  let limit = DEFAULT_LIST_LIMIT;
  if (rawLimit !== null && rawLimit !== '') {
    if (!/^\d+$/.test(rawLimit)) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_PAGINATION',
        message: `limit must be an integer between 1 and ${MAX_LIST_LIMIT}.`,
      };
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1 || parsed > MAX_LIST_LIMIT) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_PAGINATION',
        message: `limit must be an integer between 1 and ${MAX_LIST_LIMIT}.`,
      };
    }
    limit = parsed;
  }

  const rawCursor = url.searchParams.get('cursor');
  if (!rawCursor) {
    return { ok: true, value: Object.freeze({ limit, cursor: null }) };
  }
  const cursorResult = decodeListCursor(rawCursor);
  if (!cursorResult.ok) return cursorResult;
  return { ok: true, value: Object.freeze({ limit, cursor: cursorResult.value }) };
}

/**
 * Reads a bounded UTF-8 JSON object body from a Web Request, enforcing byte limits
 * regardless of whether `Content-Length` is provided or spoofed.
 */
export async function parseBoundedJsonObject(
  request: Request,
  options: { readonly maxBytes?: number; readonly allowEmpty?: boolean } = {},
): Promise<ValidationResult<Record<string, unknown>>> {
  const maxBytes = options.maxBytes ?? MAX_JSON_BODY_BYTES;
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: 'PAYLOAD_TOO_LARGE',
        message: `Request body exceeds the ${maxBytes}-byte limit.`,
      };
    }
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return {
              ok: false,
              status: 413,
              error: 'PAYLOAD_TOO_LARGE',
              message: `Request body exceeds the ${maxBytes}-byte limit.`,
            };
          }
          chunks.push(value);
        }
      }
    } catch {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_REQUEST_BODY',
        message: 'Could not read request body.',
      };
    }
  }

  if (totalBytes === 0) {
    if (options.allowEmpty) {
      return { ok: true, value: {} };
    }
    return {
      ok: false,
      status: 400,
      error: 'INVALID_JSON',
      message: 'A JSON request body is required.',
    };
  }

  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return {
      ok: false,
      status: 415,
      error: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Content-Type must be application/json.',
    };
  }

  const rawText = Buffer.concat(chunks).toString('utf8').trim();
  if (!rawText) {
    if (options.allowEmpty) {
      return { ok: true, value: {} };
    }
    return {
      ok: false,
      status: 400,
      error: 'INVALID_JSON',
      message: 'A JSON request body is required.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_JSON',
      message: 'Request body must be valid JSON.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_REQUEST_BODY',
      message: 'Request body must be a JSON object.',
    };
  }

  return { ok: true, value: parsed as Record<string, unknown> };
}

/**
 * Rejects unexpected keys and explicitly catches client-side ownership/privilege
 * injection fields (such as `ownerUserId`, `role`, `permissions`, `userId`).
 */
export function validateAllowedFields(
  obj: Readonly<Record<string, unknown>>,
  allowedFields: ReadonlySet<string>,
): ValidationResult<true> {
  const unexpected: string[] = [];
  const forbidden: string[] = [];
  for (const key of Object.keys(obj)) {
    if (!allowedFields.has(key)) {
      if (FORBIDDEN_PRIVILEGE_FIELDS.has(key)) {
        forbidden.push(key);
      } else {
        unexpected.push(key);
      }
    }
  }
  if (forbidden.length > 0) {
    return {
      ok: false,
      status: 400,
      error: 'FORBIDDEN_CLIENT_FIELD',
      message: `Server-managed fields cannot be supplied by clients: ${forbidden.join(', ')}.`,
    };
  }
  if (unexpected.length > 0) {
    return {
      ok: false,
      status: 400,
      error: 'UNEXPECTED_FIELDS',
      message: `Unexpected request fields: ${unexpected.join(', ')}.`,
    };
  }
  return { ok: true, value: true };
}
