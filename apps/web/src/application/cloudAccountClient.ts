/**
 * Pure client for the optional Cloud API (`apps/server`).
 *
 * Security & offline-first guarantees:
 * - Never sends notebook content or triggers automatic notebook upload.
 * - Never stores tokens or secrets in `localStorage` or query strings.
 * - Uses `credentials: 'include'` for HttpOnly server-managed sessions only.
 * - Never treats a healthy `/api/v1/health` response as an authenticated account:
 *   authenticated state requires a verified HTTP 200 payload from `GET /api/v1/me`.
 */

export const DEFAULT_CLOUD_API_URL = 'http://127.0.0.1:8080';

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

function parseHealthSummary(body: unknown): CloudHealthSummary | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  if (obj.ok !== true || obj.status !== 'healthy') return null;
  const caps = obj.capabilities as Record<string, unknown> | undefined;
  if (!caps || typeof caps !== 'object') return null;
  return Object.freeze({
    apiVersion: typeof obj.apiVersion === 'string' ? obj.apiVersion : 'v1',
    protocolVersion: typeof obj.protocolVersion === 'number' ? obj.protocolVersion : 1,
    cloudAccountsConfigured:
      caps.cloudAccounts === 'configured' &&
      caps.googleAuth === 'configured' &&
      caps.neonPostgres === 'configured',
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
}): Promise<CloudAccountState> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let healthRes: Response;
  try {
    healthRes = await fetchFn(`${baseUrl}/api/v1/health`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message:
        'Cloud API is unreachable. Your local notebooks, dependencies, and backups continue working offline.',
    });
  }

  if (!healthRes.ok) {
    return Object.freeze({
      kind: 'unavailable',
      message: `Cloud API returned HTTP ${healthRes.status}. Offline local mode remains available.`,
    });
  }

  let healthBody: unknown;
  try {
    healthBody = await healthRes.json();
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud API returned an invalid health response.',
    });
  }

  const health = parseHealthSummary(healthBody);
  if (!health) {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud API health response did not match the expected contract.',
    });
  }

  if (!health.cloudAccountsConfigured) {
    return Object.freeze({
      kind: 'unconfigured',
      health,
      message:
        'Cloud API is reachable, but Google sign-in and Neon account storage are not fully configured on the server yet.',
    });
  }

  let meRes: Response;
  try {
    meRes = await fetchFn(`${baseUrl}/api/v1/me`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud API became unreachable while verifying account status.',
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
        : 'Signed out. Using local guest mode on this device.',
    });
  }

  if (meRes.status === 503) {
    return Object.freeze({
      kind: 'storage_error',
      health,
      message:
        'Cloud account storage is temporarily unavailable. Local notebooks remain unaffected.',
    });
  }

  if (!meRes.ok) {
    return Object.freeze({
      kind: 'unavailable',
      message: `Account verification failed with HTTP ${meRes.status}.`,
    });
  }

  let meBody: unknown;
  try {
    meBody = await meRes.json();
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Cloud account verification returned an invalid response.',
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
}): Promise<CloudAccountState> {
  const baseUrl = resolveCloudApiBaseUrl(options.apiBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    return Object.freeze({
      kind: 'unavailable',
      message: 'Could not reach Cloud API to sign out. Check server availability and try again.',
    });
  }

  if (!res.ok) {
    return Object.freeze({
      kind: 'storage_error',
      health: options.health,
      message: `Sign-out could not be confirmed (HTTP ${res.status}). Retry or check the cloud server.`,
    });
  }

  return Object.freeze({
    kind: 'signed_out',
    health: options.health,
    sessionExpired: false,
    message: 'Signed out of cloud account. Local guest mode remains active.',
  });
}
