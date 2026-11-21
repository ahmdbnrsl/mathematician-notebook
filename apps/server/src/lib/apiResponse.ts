import { NextResponse } from 'next/server';
import type { CloudServerConfig } from './config';
import { resolveAllowedCorsOrigin } from './sessionCookie';

const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
});

export interface ApiResponseOptions {
  readonly status?: number;
  readonly request?: Request;
  readonly config?: CloudServerConfig;
  readonly cookies?: readonly string[];
  readonly retryAfterSeconds?: number;
}

function buildHeaders(options?: ApiResponseOptions): Headers {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  if (options?.request && options.config) {
    const allowedOrigin = resolveAllowedCorsOrigin(options.request, options.config);
    if (allowedOrigin) {
      headers.set('Access-Control-Allow-Origin', allowedOrigin);
      headers.set('Access-Control-Allow-Credentials', 'true');
      headers.set('Vary', 'Origin');
    }
  }
  if (options?.retryAfterSeconds !== undefined) {
    headers.set('Retry-After', String(Math.max(1, Math.ceil(options.retryAfterSeconds))));
    if (headers.has('Access-Control-Allow-Origin')) {
      headers.set('Access-Control-Expose-Headers', 'Retry-After');
    }
  }
  for (const cookie of options?.cookies ?? []) {
    headers.append('Set-Cookie', cookie);
  }
  return headers;
}

/**
 * Creates a structured JSON API response with strict no-store caching,
 * baseline security headers, and exact allowlisted CORS (never wildcard).
 */
export function jsonApiResponse<T extends object>(
  body: T,
  statusOrOptions: number | ApiResponseOptions = 200,
): NextResponse<T> {
  const options: ApiResponseOptions =
    typeof statusOrOptions === 'number' ? { status: statusOrOptions } : statusOrOptions;
  return NextResponse.json(body, {
    status: options.status ?? 200,
    headers: buildHeaders(options),
  });
}

/**
 * Handles CORS preflight requests strictly for explicitly allowlisted origins.
 * Rejects unapproved origins with `403 Forbidden` and never emits wildcard CORS.
 */
export function corsPreflightResponse(
  request: Request,
  config: CloudServerConfig,
  allowedMethods: string,
): NextResponse {
  const allowedOrigin = resolveAllowedCorsOrigin(request, config);
  if (!allowedOrigin) {
    return jsonApiResponse(
      { ok: false, error: 'ORIGIN_NOT_ALLOWED', message: 'Origin is not permitted.' },
      403,
    );
  }
  const headers = new Headers(BASE_SECURITY_HEADERS);
  headers.set('Access-Control-Allow-Origin', allowedOrigin);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Access-Control-Allow-Methods', allowedMethods);
  headers.set('Access-Control-Allow-Headers', 'Content-Type');
  headers.set('Access-Control-Max-Age', '600');
  headers.set('Vary', 'Origin');
  return new NextResponse(null, { status: 204, headers });
}
