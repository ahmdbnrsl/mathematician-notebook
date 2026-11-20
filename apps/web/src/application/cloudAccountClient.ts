/**
 * Pure client for optional Cloud Account authentication (`apps/server`).
 *
 * Security & offline-first guarantees:
 * - Never sends notebook content or triggers automatic notebook upload.
 * - Never stores tokens or secrets in `localStorage` or query strings.
 * - Uses `credentials: 'include'` for HttpOnly server-managed sessions only.
 * - Never treats a healthy `/api/v1/health` response as an authenticated account:
 *   authenticated state requires a verified HTTP 200 payload from `GET /api/v1/me`.
 */

export const DEFAULT_CLOUD_API_URL = 'http://127.0.0.1:8080';
export const DEFAULT_CLOUD_TIMEOUT_MS = 10_000;

export interface CloudUserProfile {
  readonly id: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly avatarUrl: string | null;
  readonly provider: 'google';
}

export interface CloudHealthSummary {
  readonly apiVersion: string;
  readonly protocolVersion: number;
  readonly cloudAccountsConfigured: boolean;
  readonly cloudNotebooksConfigured: boolean;
  readonly cloudSyncAvailable: boolean;
}

export type CloudAccountState =
  | { readonly kind: 'guest' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'unavailable'; readonly message: string }
  | { readonly kind: 'unconfigured'; readonly health: CloudHealthSummary; readonly message: string }
  | {
      readonly kind: 'signed_out';
      readonly health: CloudHealthSummary;
      readonly sessionExpired: boolean;
      readonly message: string;
    }
  | { readonly kind: 'authenticating'; readonly health: CloudHealthSummary }
  | {
      readonly kind: 'authenticated';
      readonly health: CloudHealthSummary;
      readonly user: CloudUserProfile;
      readonly expiresAt: string;
    }
  | { readonly kind: 'storage_error'; readonly health: CloudHealthSummary; readonly message: string }
  | { readonly kind: 'signing_out'; readonly health: CloudHealthSummary; readonly user: CloudUserProfile };

export type FetchLike = typeof fetch;

export function resolveCloudApiBaseUrl(rawOverride?: string): string {
  const candidate = (rawOverride ?? DEFAULT_CLOUD_API_URL).trim();
  try {
    const parsed = new URL(candidate);
    const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback)) {
      return parsed.origin;
    }
  } catch {
    // Fall back to safe loopback default.
  }
  return DEFAULT_CLOUD_API_URL;
}

export function buildGoogleSignInUrl(apiBaseUrl: string, webOrigin: string): string {
  const base = resolveCloudApiBaseUrl(apiBaseUrl);
  const url = new URL('/api/v1/auth/google/start', base);
  url.searchParams.set('returnTo', webOrigin);
  return url.toString();
}

export async function fetchWithTimeout(
  fetchFn: FetchLike,
  input: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_CLOUD_TIMEOUT_MS,
): Promise<Response> {
  if (typeof AbortController === 'undefined' || timeoutMs <= 0) {
    return fetchFn(input, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function parseHealthSummary(body: unknown): CloudHealthSummary | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  if (obj.ok !== true || obj.status !== 'healthy') return null;
  const caps = obj.capabilities as Record<string, unknown> | undefined;
  if (!caps || typeof caps !== 'object') return null;
  const cloudAccountsConfigured =
    caps.cloudAccounts === 'configured' &&
    caps.googleAuth === 'configured' &&
    caps.neonPostgres === 'configured';
  const cloudNotebooksConfigured =
    caps.cloudNotebooks === 'configured' ||
    (caps.cloudNotebooks === undefined && cloudAccountsConfigured);
  return Object.freeze({
    apiVersion: typeof obj.apiVersion === 'string' ? obj.apiVersion : 'v1',
    protocolVersion: typeof obj.protocolVersion === 'number' ? obj.protocolVersion : 1,
    cloudAccountsConfigured,
    cloudNotebooksConfigured,
    cloudSyncAvailable: caps.cloudSync === 'available',
  });
}

function parseVerifiedUser(body: unknown): { user: CloudUserProfile; expiresAt: string } | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  if (obj.ok !== true) return null;
  const user = obj.user as Record<string, unknown> | undefined;
  const session = obj.session as Record<string, unknown> | undefined;
  if (
    !user ||
    typeof user !== 'object' ||
    typeof user.id !== 'string' ||
    !user.id ||
    user.provider !== 'google' ||
    !session ||
    typeof session !== 'object' ||
    typeof session.expiresAt !== 'string'
  ) {
    return null;
  }
  return {
    user: Object.freeze({
      id: user.id,
      displayName: typeof user.displayName === 'string' ? user.displayName : null,
      email: typeof user.email === 'string' ? user.email : null,
      avatarUrl: typeof user.avatarUrl === 'string' ? user.avatarUrl : null,
      provider: 'google',
    }),
    expiresAt: session.expiresAt,
  };
}

/**
 * Checks Cloud API availability (`GET /api/v1/health`) and, only if cloud accounts
 * are configured, verifies the active server session via `GET /api/v1/me`.
 */
export async function checkCloudAccountStatus(options: {
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly previouslyAuthenticated?: boolean;
  readonly timeoutMs?: number;
}): Promise<CloudAccountState> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS;

  let healthRes: Response;
  try {
    healthRes = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/health`,
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      },
      timeoutMs,
    );
  } catch (error) {
    return Object.freeze({
      kind: 'unavailable',
      message: isAbortError(error)
        ? 'Connecting to your cloud account took too long. Your local notebooks are still available offline.'
        : "Can't connect to your cloud account right now. Your local notebooks are still available offline.",
    });
  }

  if (!healthRes.ok) {
    return Object.freeze({
      kind: 'unavailable',
      message: `Can't reach your cloud account right now (HTTP ${healthRes.status}). Your local notebooks are still available offline.`,
    });
  }

  let healthBody: unknown;
  try {
    healthBody = await healthRes.json();
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud account service returned an unreadable status response. Local notebooks remain available.',
    });
  }

  const health = parseHealthSummary(healthBody);
  if (!health) {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud account service returned an unexpected status format. Local notebooks remain available.',
    });
  }

  if (!health.cloudAccountsConfigured) {
    return Object.freeze({
      kind: 'unconfigured',
      health,
      message:
        "Cloud sign-in isn't set up on this server yet. Your local notebooks still work offline.",
    });
  }

  let meRes: Response;
  try {
    meRes = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/me`,
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      },
      timeoutMs,
    );
  } catch (error) {
    return Object.freeze({
      kind: 'unavailable',
      message: isAbortError(error)
        ? 'Checking your cloud session timed out. Try again when ready.'
        : "Can't verify your cloud session right now. Your local notebooks are still available offline.",
    });
  }

  if (meRes.status === 401) {
    let errorCode = '';
    try {
      const errBody = (await meRes.json()) as { error?: unknown };
      if (typeof errBody.error === 'string') errorCode = errBody.error;
    } catch {
      /* ignore parse failure */
    }
    const sessionExpired =
      Boolean(options.previouslyAuthenticated) || errorCode === 'SESSION_EXPIRED_OR_REVOKED';
    return Object.freeze({
      kind: 'signed_out',
      health,
      sessionExpired,
      message: sessionExpired
        ? 'Your cloud session expired or was signed out. Sign in with Google again if needed.'
        : "You're using local guest mode on this device. Sign in with Google to manage cloud notebook records.",
    });
  }

  if (meRes.status === 503) {
    return Object.freeze({
      kind: 'storage_error',
      health,
      message:
        'Cloud account storage is temporarily unavailable. Your local notebooks are unaffected.',
    });
  }

  if (!meRes.ok) {
    return Object.freeze({
      kind: 'unavailable',
      message: `Couldn't verify your cloud account (HTTP ${meRes.status}). Local notebooks remain available.`,
    });
  }

  let meBody: unknown;
  try {
    meBody = await meRes.json();
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud account verification returned an unreadable response.',
    });
  }

  const verified = parseVerifiedUser(meBody);
  if (!verified) {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud account verification response did not include a verified Google identity.',
    });
  }

  return Object.freeze({
    kind: 'authenticated',
    health,
    user: verified.user,
    expiresAt: verified.expiresAt,
  });
}

/** Explicitly signs out on the Cloud API (`POST /api/v1/auth/logout`). */
export async function signOutCloudAccount(options: {
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly health: CloudHealthSummary;
  readonly timeoutMs?: number;
}): Promise<CloudAccountState> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/v1/auth/logout`,
      {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
      },
      timeoutMs,
    );
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message:
        "Can't reach the cloud server to finish signing out. Your cloud data has been cleared from this view—retry when reconnected.",
    });
  }

  if (!res.ok) {
    return Object.freeze({
      kind: 'storage_error',
      health: options.health,
      message: `Sign-out could not be confirmed by the server (HTTP ${res.status}). Retry or check your connection.`,
    });
  }

  return Object.freeze({
    kind: 'signed_out',
    health: options.health,
    sessionExpired: false,
    message: 'Signed out of your Google cloud account. Local notebooks on this device remain available.',
  });
}
