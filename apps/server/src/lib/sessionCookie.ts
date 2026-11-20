import crypto from 'node:crypto';
import type { CloudServerConfig } from './config';

export const SESSION_COOKIE_NAME = 'mrn_cloud_session';
export const OAUTH_TX_COOKIE_NAME = 'mrn_oauth_tx';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const OAUTH_TX_TTL_SECONDS = 10 * 60; // 10 minutes

export function generateOpaqueSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function parseCookies(cookieHeader: string | null): Map<string, string> {
  const result = new Map<string, string>();
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name && value) {
      result.set(name, value);
    }
  }
  return result;
}

export function serializeHttpOnlyCookie(
  name: string,
  value: string,
  options: {
    readonly maxAgeSeconds: number;
    readonly secure: boolean;
    readonly path?: string;
  },
): string {
  const parts = [
    `${name}=${value}`,
    `Path=${options.path ?? '/'}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function serializeClearedCookie(
  name: string,
  options: { readonly secure: boolean; readonly path?: string },
): string {
  return serializeHttpOnlyCookie(name, '', {
    maxAgeSeconds: 0,
    secure: options.secure,
    path: options.path,
  });
}

/**
 * Returns the exact matched allowlisted origin for CORS, or `null` if the
 * request has no `Origin` header or its origin is not explicitly allowlisted.
 * Never returns `*`.
 */
export function resolveAllowedCorsOrigin(
  request: Request,
  config: CloudServerConfig,
): string | null {
  const origin = request.headers.get('origin');
  if (!origin) return null;
  if (origin === config.publicUrl) return origin;
  return config.allowedWebOrigins.includes(origin) ? origin : null;
}

/**
 * Enforces CSRF origin checks on state-changing routes (such as `POST /api/v1/auth/logout`).
 * Accepts requests whose `Origin` matches the server's own public origin or an
 * explicitly allowlisted web origin. Rejects missing `Origin` when `Sec-Fetch-Site`
 * indicates cross-site, or any non-allowlisted `Origin`.
 */
export function isCsrfOriginAllowed(request: Request, config: CloudServerConfig): boolean {
  const origin = request.headers.get('origin');
  const secFetchSite = request.headers.get('sec-fetch-site');

  if (origin) {
    return origin === config.publicUrl || config.allowedWebOrigins.includes(origin);
  }
  if (secFetchSite) {
    return secFetchSite === 'same-origin' || secFetchSite === 'none';
  }
  // Reject ambiguous cross-origin POST requests with neither Origin nor safe Sec-Fetch-Site.
  return false;
}

/**
 * Validates an optional `returnTo` origin/URL for OAuth completion redirect.
 * Accepts ONLY exact allowlisted web origins (returning `${origin}/?cloud_auth=completed`
 * with zero tokens in query strings). Returns `null` if omitted, or throws on invalid origin.
 */
export function resolveAllowedReturnTo(
  rawReturnTo: string | null,
  config: CloudServerConfig,
): string | null {
  if (!rawReturnTo) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawReturnTo);
  } catch {
    throw new Error('Invalid returnTo URL.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Invalid returnTo URL.');
  }
  if (!config.allowedWebOrigins.includes(parsed.origin)) {
    throw new Error('Unapproved returnTo origin.');
  }
  return `${parsed.origin}/?cloud_auth=completed`;
}
