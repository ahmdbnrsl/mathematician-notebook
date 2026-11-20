import { NextResponse } from 'next/server';
import { jsonApiResponse } from '@/lib/apiResponse';
import { sealOAuthTransaction } from '@/lib/googleOidc';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  OAUTH_TX_COOKIE_NAME,
  OAUTH_TX_TTL_SECONDS,
  resolveAllowedReturnTo,
  serializeHttpOnlyCookie,
} from '@/lib/sessionCookie';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { config, repository, googleOidc, now } = getCloudAuthRuntime();

  if (!config.isAuthOperational || !config.sessionSecret || !repository) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'AUTH_NOT_CONFIGURED',
        message:
          'Google sign-in is not configured on this server. Local guest mode remains available.',
      },
      503,
    );
  }

  let returnTo: string | null = null;
  try {
    const reqUrl = new URL(request.url);
    returnTo = resolveAllowedReturnTo(reqUrl.searchParams.get('returnTo'), config);
  } catch {
    return jsonApiResponse(
      {
        ok: false,
        error: 'INVALID_RETURN_ORIGIN',
        message: 'The requested returnTo origin is not permitted.',
      },
      400,
    );
  }

  try {
    const start = await googleOidc.createAuthorizationStart({
      config,
      returnTo,
      now: now(),
    });
    const sealedTx = sealOAuthTransaction(start.transaction, config.sessionSecret);
    const txCookie = serializeHttpOnlyCookie(OAUTH_TX_COOKIE_NAME, sealedTx, {
      maxAgeSeconds: OAUTH_TX_TTL_SECONDS,
      secure: config.secureCookies,
      path: '/api/v1/auth/google',
    });

    const headers = new Headers({
      Location: start.authorizationUrl,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    headers.append('Set-Cookie', txCookie);
    return new NextResponse(null, { status: 302, headers });
  } catch {
    return jsonApiResponse(
      {
        ok: false,
        error: 'OAUTH_START_FAILED',
        message: 'Could not start Google sign-in. Check Google OIDC connectivity and try again.',
      },
      502,
    );
  }
}
