import { corsPreflightResponse, jsonApiResponse } from '@/lib/apiResponse';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  SESSION_COOKIE_NAME,
  hashSessionToken,
  parseCookies,
  serializeClearedCookie,
} from '@/lib/sessionCookie';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { config, repository, now } = getCloudAuthRuntime();

  if (!config.isAuthOperational || !repository) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'AUTH_NOT_CONFIGURED',
        message: 'Cloud account authentication is not configured on this server.',
      },
      { status: 503, request, config },
    );
  }

  const cookies = parseCookies(request.headers.get('cookie'));
  const rawToken = cookies.get(SESSION_COOKIE_NAME);
  if (!rawToken) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'UNAUTHENTICATED',
        message: 'No active cloud account session.',
      },
      { status: 401, request, config },
    );
  }

  try {
    const tokenHash = hashSessionToken(rawToken);
    const active = await repository.findActiveSessionByTokenHash(tokenHash, now());
    if (!active) {
      return jsonApiResponse(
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
      );
    }

    return jsonApiResponse(
      {
        ok: true,
        user: {
          id: active.user.id,
          displayName: active.user.displayName,
          email: active.user.email,
          avatarUrl: active.user.avatarUrl,
          provider: active.user.provider,
        },
        session: {
          expiresAt: active.session.expiresAt,
        },
      },
      { status: 200, request, config },
    );
  } catch {
    return jsonApiResponse(
      {
        ok: false,
        error: 'STORAGE_UNAVAILABLE',
        message: 'Account storage is temporarily unavailable. Please try again later.',
      },
      { status: 503, request, config },
    );
  }
}

export async function OPTIONS(request: Request) {
  const { config } = getCloudAuthRuntime();
  return corsPreflightResponse(request, config, 'GET, OPTIONS');
}
