import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  SESSION_COOKIE_NAME,
  hashSessionToken,
  isCsrfOriginAllowed,
  parseCookies,
  serializeClearedCookie,
} from '@/lib/sessionCookie';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { config, repository, now } = getCloudAuthRuntime();

  if (!isCsrfOriginAllowed(request, config)) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'CSRF_ORIGIN_REJECTED',
        message: 'Cross-site logout request rejected.',
      },
      { status: 403, request, config },
    );
  }

  const clearCookie = serializeClearedCookie(SESSION_COOKIE_NAME, {
    secure: config.secureCookies,
    path: '/',
  });

  const cookies = parseCookies(request.headers.get('cookie'));
  const rawToken = cookies.get(SESSION_COOKIE_NAME);

  if (!rawToken) {
    return jsonApiResponse(
      { ok: true, signedOut: true, revoked: false },
      { status: 200, request, config, cookies: [clearCookie] },
    );
  }

  if (!repository) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Account storage is unavailable; local session cookie was cleared.',
      },
      { status: 503, request, config, cookies: [clearCookie] },
    );
  }

  try {
    const revoked = await repository.revokeSessionByTokenHash(hashSessionToken(rawToken), now());
    return jsonApiResponse(
      { ok: true, signedOut: true, revoked },
      { status: 200, request, config, cookies: [clearCookie] },
    );
  } catch {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Could not confirm session revocation in storage; session cookie was cleared.',
      },
      { status: 503, request, config, cookies: [clearCookie] },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'POST, OPTIONS');
}
