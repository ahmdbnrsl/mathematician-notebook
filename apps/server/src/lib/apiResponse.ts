import { NextResponse } from 'next/server';

const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
});

/**
 * Creates a structured JSON API response with strict no-store caching and
 * baseline security headers. Never attaches broad CORS headers.
 */
export function jsonApiResponse<T extends object>(
  body: T,
  status = 200,
): NextResponse<T> {
  return NextResponse.json(body, {
    status,
    headers: { ...BASE_SECURITY_HEADERS },
  });
}
