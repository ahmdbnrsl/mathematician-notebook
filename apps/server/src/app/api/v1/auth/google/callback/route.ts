import { NextResponse } from 'next/server';
import { buildAccountErrorRedirectUrl } from '@/lib/accountView';
import { jsonApiResponse } from '@/lib/apiResponse';
import type { CloudServerConfig } from '@/lib/config';
import { timingSafeEqualString, unsealOAuthTransaction } from '@/lib/googleOidc';
import { getCloudAuthRuntime } from '@/lib/runtime';
import {
  OAUTH_TX_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  generateOpaqueSessionToken,
  hashSessionToken,
  parseCookies,
  serializeClearedCookie,
  serializeHttpOnlyCookie,
} from '@/lib/sessionCookie';

export const dynamic = 'force-dynamic';

function wantsHtmlRedirect(request: Request): boolean {
  const accept = (request.headers.get('accept') ?? '').toLowerCase();
  return accept.includes('text/html') && !accept.startsWith('application/json');
}

function callbackErrorResponse(
  request: Request,
  config: CloudServerConfig,
  options: {
    readonly status: number;
    readonly error: string;
    readonly message: string;
    readonly browserErrorCode: string;
    readonly clearTxCookie: string;
  },
) {
  if (wantsHtmlRedirect(request)) {
    const headers = new Headers({
      Location: buildAccountErrorRedirectUrl(config, options.browserErrorCode),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    headers.append('Set-Cookie', options.clearTxCookie);
    return new NextResponse(null, { status: 302, headers });
  }
  return jsonApiResponse(
    { ok: false, error: options.error, message: options.message },
    { status: options.status, cookies: [options.clearTxCookie] },
  );
}

export async function GET(request: Request) {
  const { config, repository, googleOidc, now } = getCloudAuthRuntime();
  const clearTxCookie = serializeClearedCookie(OAUTH_TX_COOKIE_NAME, {
    secure: config.secureCookies,
    path: '/api/v1/auth/google',
  });

  if (!config.isAuthOperational || !config.sessionSecret || !repository) {
    return callbackErrorResponse(request, config, {
      status: 503,
      error: 'AUTH_NOT_CONFIGURED',
      message: 'Google sign-in is not configured on this server.',
      browserErrorCode: 'unconfigured',
      clearTxCookie,
    });
  }

  const callbackUrl = new URL(request.url);
  const providerError = callbackUrl.searchParams.get('error');
  if (providerError) {
    return callbackErrorResponse(request, config, {
      status: 400,
      error: 'OAUTH_PROVIDER_DENIED',
      message:
        providerError === 'access_denied'
          ? 'Google sign-in was cancelled. No cloud session was created.'
          : 'Google sign-in could not be completed.',
      browserErrorCode: providerError === 'access_denied' ? 'cancelled' : 'verification_failed',
      clearTxCookie,
    });
  }

  const code = callbackUrl.searchParams.get('code');
  const returnedState = callbackUrl.searchParams.get('state');
  const cookies = parseCookies(request.headers.get('cookie'));
  const sealedTx = cookies.get(OAUTH_TX_COOKIE_NAME);

  if (!code || !returnedState || !sealedTx) {
    return callbackErrorResponse(request, config, {
      status: 400,
      error: 'INVALID_OAUTH_CALLBACK',
      message: 'Missing or expired sign-in state. Start Google sign-in again.',
      browserErrorCode: 'expired',
      clearTxCookie,
    });
  }

  const transaction = unsealOAuthTransaction(sealedTx, config.sessionSecret, now());
  if (!transaction || !timingSafeEqualString(returnedState, transaction.state)) {
    return callbackErrorResponse(request, config, {
      status: 400,
      error: 'INVALID_OAUTH_STATE',
      message: 'Sign-in state validation failed or expired. Start Google sign-in again.',
      browserErrorCode: 'invalid_state',
      clearTxCookie,
    });
  }

  let verifiedIdentity;
  try {
    verifiedIdentity = await googleOidc.exchangeAndVerifyCallback({
      config,
      callbackUrl,
      transaction,
    });
  } catch {
    return callbackErrorResponse(request, config, {
      status: 401,
      error: 'OAUTH_VERIFICATION_FAILED',
      message: 'Could not verify your Google identity token. Please try signing in again.',
      browserErrorCode: 'verification_failed',
      clearTxCookie,
    });
  }

  try {
    const user = await repository.upsertGoogleIdentity(verifiedIdentity);
    const rawSessionToken = generateOpaqueSessionToken();
    const tokenHash = hashSessionToken(rawSessionToken);
    const expiresAt = new Date(now().getTime() + SESSION_TTL_SECONDS * 1000);
    await repository.createSession(user.id, tokenHash, expiresAt);

    const sessionCookie = serializeHttpOnlyCookie(SESSION_COOKIE_NAME, rawSessionToken, {
      maxAgeSeconds: SESSION_TTL_SECONDS,
      secure: config.secureCookies,
      path: '/',
    });

    const destination = transaction.returnTo ?? `${config.publicUrl}/account`;
    const headers = new Headers({
      Location: destination,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    headers.append('Set-Cookie', clearTxCookie);
    headers.append('Set-Cookie', sessionCookie);
    return new NextResponse(null, { status: 302, headers });
  } catch {
    return callbackErrorResponse(request, config, {
      status: 503,
      error: 'STORAGE_UNAVAILABLE',
      message: 'Account storage is temporarily unavailable. No session was created.',
      browserErrorCode: 'storage_unavailable',
      clearTxCookie,
    });
  }
}
