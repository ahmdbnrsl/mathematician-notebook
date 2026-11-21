import type { CloudServerConfig } from './config';

export interface AuthErrorNotice {
  readonly code: string;
  readonly title: string;
  readonly message: string;
}

const KNOWN_AUTH_ERRORS: Readonly<Record<string, AuthErrorNotice>> = Object.freeze({
  cancelled: Object.freeze({
    code: 'cancelled',
    title: 'Sign-in cancelled',
    message: 'Google sign-in was cancelled. No cloud session was created, and local guest mode remains available.',
  }),
  expired: Object.freeze({
    code: 'expired',
    title: 'Sign-in session expired',
    message: 'Your Google sign-in attempt timed out before completing. Start again below.',
  }),
  invalid_state: Object.freeze({
    code: 'invalid_state',
    title: 'Could not verify sign-in state',
    message: 'The sign-in callback could not be validated. Please start Google sign-in again.',
  }),
  verification_failed: Object.freeze({
    code: 'verification_failed',
    title: 'Identity verification failed',
    message: 'Google identity verification could not be completed. Please try signing in again.',
  }),
  storage_unavailable: Object.freeze({
    code: 'storage_unavailable',
    title: 'Account storage unavailable',
    message: 'Cloud account storage is temporarily unavailable. Your local notebooks remain unaffected.',
  }),
  unconfigured: Object.freeze({
    code: 'unconfigured',
    title: 'Google sign-in not configured',
    message: 'This cloud server does not have Google OAuth and Neon database credentials configured yet.',
  }),
  invalid_return_origin: Object.freeze({
    code: 'invalid_return_origin',
    title: 'Unrecognized notebook origin',
    message: 'The requested return address is not in the server allowlist. Open your configured local notebook URL directly.',
  }),
});

/**
 * Returns the primary trusted web application origin derived strictly from server
 * configuration (`CLOUD_ALLOWED_WEB_ORIGINS`). Never returns a hard-coded port in
 * production and never trusts user-supplied query parameters.
 */
export function resolvePrimaryWebOrigin(config: CloudServerConfig): string | null {
  return config.allowedWebOrigins.length > 0 ? config.allowedWebOrigins[0] : null;
}

/** Resolves a closed-allowlist user-facing OAuth error notice (ignores arbitrary untrusted input). */
export function resolveAuthErrorNotice(rawCode: string | null | undefined): AuthErrorNotice | null {
  if (!rawCode) return null;
  const normalized = rawCode.trim().toLowerCase();
  return KNOWN_AUTH_ERRORS[normalized] ?? null;
}

/** Builds a safe server-local `/account` error redirect URL without leaking tokens or open redirects. */
export function buildAccountErrorRedirectUrl(config: CloudServerConfig, errorCode: string): string {
  const safeCode = KNOWN_AUTH_ERRORS[errorCode] ? errorCode : 'verification_failed';
  return `${config.publicUrl}/account?error=${encodeURIComponent(safeCode)}`;
}
