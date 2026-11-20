import { afterEach, describe, expect, it } from 'vitest';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { loadServerConfig } from '@/lib/config';
import {
  sealOAuthTransaction,
  unsealOAuthTransaction,
  verifyGoogleIdToken,
  type GoogleOidcAdapter,
} from '@/lib/googleOidc';
import { MemoryIdentityRepository, type IdentityRepository } from '@/lib/identityRepository';
import { setCloudAuthRuntimeForTesting } from '@/lib/runtime';
import { OAUTH_TX_COOKIE_NAME, SESSION_COOKIE_NAME } from '@/lib/sessionCookie';
import { GET as startGoogleAuth } from './google/start/route';
import { GET as handleGoogleCallback } from './google/callback/route';
import { POST as handleLogout, OPTIONS as logoutPreflight } from './logout/route';
import { GET as getMe } from '../me/route';

const TEST_CLIENT_ID = 'test-client-123.apps.googleusercontent.com';
const TEST_SECRET = 'test-cloud-session-secret-0123456789abcdef';

function createConfiguredTestConfig() {
  return loadServerConfig({
    NODE_ENV: 'development',
    CLOUD_API_PUBLIC_URL: 'http://127.0.0.1:8080',
    CLOUD_ALLOWED_WEB_ORIGINS: 'http://127.0.0.1:5173',
    DATABASE_URL: 'postgresql://dev:dev@localhost:5432/test_dev?sslmode=require',
    GOOGLE_CLIENT_ID: TEST_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: 'test-google-secret-value-1234',
    CLOUD_SESSION_SECRET: TEST_SECRET,
  });
}

function extractCookieValue(response: Response, name: string): string | null {
  const rawSetCookies = response.headers.getSetCookie?.() ?? [];
  for (const header of rawSetCookies) {
    if (header.startsWith(`${name}=`)) {
      return header.slice(name.length + 1).split(';')[0] ?? null;
    }
  }
  return null;
}

afterEach(() => {
  setCloudAuthRuntimeForTesting(null);
});

describe('Google OIDC cryptographic ID token verification', () => {
  it('verifies valid RS256 Google ID tokens and rejects bad issuer, audience, nonce, or expiration', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'test-key-1';
    const jwks = createLocalJWKSet({ keys: [jwk] });
    const now = new Date('2026-11-20T15:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);

    const sign = (claims: Record<string, unknown>, expOffset = 300) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
        .setIssuedAt(nowSec)
        .setExpirationTime(nowSec + expOffset)
        .sign(privateKey);

    const validJwt = await sign({
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'google-sub-001',
      nonce: 'nonce-abc',
      email: 'researcher@example.edu',
      email_verified: true,
      name: 'Ada Researcher',
      picture: 'https://lh3.googleusercontent.com/avatar',
    });

    const verified = await verifyGoogleIdToken(validJwt, {
      expectedAudience: TEST_CLIENT_ID,
      expectedNonce: 'nonce-abc',
      jwks,
      currentDate: now,
    });
    expect(verified).toEqual({
      issuer: 'https://accounts.google.com',
      subject: 'google-sub-001',
      email: 'researcher@example.edu',
      emailVerified: true,
      displayName: 'Ada Researcher',
      avatarUrl: 'https://lh3.googleusercontent.com/avatar',
    });

    const wrongNonce = await sign({
      iss: 'https://accounts.google.com',
      aud: TEST_CLIENT_ID,
      sub: 'google-sub-001',
      nonce: 'wrong-nonce',
    });
    await expect(
      verifyGoogleIdToken(wrongNonce, {
        expectedAudience: TEST_CLIENT_ID,
        expectedNonce: 'nonce-abc',
        jwks,
        currentDate: now,
      }),
    ).rejects.toThrow('nonce');

    const wrongIssuer = await sign({
      iss: 'https://evil.example',
      aud: TEST_CLIENT_ID,
      sub: 'google-sub-001',
      nonce: 'nonce-abc',
    });
    await expect(
      verifyGoogleIdToken(wrongIssuer, {
        expectedAudience: TEST_CLIENT_ID,
        expectedNonce: 'nonce-abc',
        jwks,
        currentDate: now,
      }),
    ).rejects.toThrow();

    const wrongAudience = await sign({
      iss: 'https://accounts.google.com',
      aud: 'other-client.apps.googleusercontent.com',
      sub: 'google-sub-001',
      nonce: 'nonce-abc',
    });
    await expect(
      verifyGoogleIdToken(wrongAudience, {
        expectedAudience: TEST_CLIENT_ID,
        expectedNonce: 'nonce-abc',
        jwks,
        currentDate: now,
      }),
    ).rejects.toThrow();

    const expired = await sign(
      {
        iss: 'https://accounts.google.com',
        aud: TEST_CLIENT_ID,
        sub: 'google-sub-001',
        nonce: 'nonce-abc',
      },
      -60,
    );
    await expect(
      verifyGoogleIdToken(expired, {
        expectedAudience: TEST_CLIENT_ID,
        expectedNonce: 'nonce-abc',
        jwks,
        currentDate: now,
      }),
    ).rejects.toThrow();
  });

  it('seals and unseals OAuth transactions with tamper and expiration rejection', () => {
    const now = new Date('2026-11-20T15:00:00.000Z');
    const tx = {
      state: 'state-1',
      nonce: 'nonce-1',
      codeVerifier: 'verifier-secret-value',
      returnTo: 'http://127.0.0.1:5173/?cloud_auth=completed',
      issuedAtMs: now.getTime(),
      expiresAtMs: now.getTime() + 60_000,
    };
    const sealed = sealOAuthTransaction(tx, TEST_SECRET);
    expect(sealed).not.toContain('verifier-secret-value');
    expect(unsealOAuthTransaction(sealed, TEST_SECRET, now)).toEqual(tx);
    expect(unsealOAuthTransaction(`${sealed}x`, TEST_SECRET, now)).toBeNull();
    expect(unsealOAuthTransaction(sealed, TEST_SECRET, new Date(now.getTime() + 61_000))).toBeNull();
  });
});

describe('Cloud identity, session, OAuth callback, /api/v1/me, and logout', () => {
  it('completes Google OAuth start -> callback -> /api/v1/me -> idempotent repeat login -> logout', async () => {
    const config = createConfiguredTestConfig();
    const repo = new MemoryIdentityRepository();
    let currentTime = new Date('2026-11-20T15:00:00.000Z');
    let nextEmail = 'ada@example.edu';

    const testOidc: GoogleOidcAdapter = {
      async createAuthorizationStart({ config: cfg, returnTo, now }) {
        const ts = (now ?? currentTime).getTime();
        const state = `state-${ts}`;
        return {
          authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?client_id=${cfg.googleClientId}&redirect_uri=${encodeURIComponent(cfg.googleCallbackUrl)}&state=${state}`,
          transaction: {
            state,
            nonce: `nonce-${ts}`,
            codeVerifier: `verifier-${ts}`,
            returnTo,
            issuedAtMs: ts,
            expiresAtMs: ts + 600_000,
          },
        };
      },
      async exchangeAndVerifyCallback({ transaction }) {
        expect(transaction.codeVerifier.startsWith('verifier-')).toBe(true);
        return {
          issuer: 'https://accounts.google.com',
          subject: 'google-subject-stable-42',
          email: nextEmail,
          emailVerified: true,
          displayName: 'Ada Lovelace',
          avatarUrl: 'https://lh3.googleusercontent.com/ada',
        };
      },
    };

    setCloudAuthRuntimeForTesting({
      config,
      repository: repo,
      googleOidc: testOidc,
      now: () => currentTime,
    });

    // Unauthenticated /api/v1/me returns 401.
    const unauthRes = await getMe(
      new Request('http://127.0.0.1:8080/api/v1/me', {
        headers: { Origin: 'http://127.0.0.1:5173' },
      }),
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('cache-control')).toBe('no-store');
    expect(unauthRes.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');

    // Unapproved returnTo origin rejected with 400.
    const badReturn = await startGoogleAuth(
      new Request('http://127.0.0.1:8080/api/v1/auth/google/start?returnTo=https://evil.example'),
    );
    expect(badReturn.status).toBe(400);

    // Valid OAuth start redirects to Google and sets encrypted HttpOnly transaction cookie.
    const startRes = await startGoogleAuth(
      new Request('http://127.0.0.1:8080/api/v1/auth/google/start?returnTo=http://127.0.0.1:5173'),
    );
    expect(startRes.status).toBe(302);
    const location = startRes.headers.get('location')!;
    expect(location).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location).toContain(encodeURIComponent('http://127.0.0.1:8080/api/v1/auth/google/callback'));
    const txCookie = extractCookieValue(startRes, OAUTH_TX_COOKIE_NAME)!;
    expect(txCookie).toBeTruthy();

    // State mismatch rejected with 400 and never creates a session.
    const badState = await handleGoogleCallback(
      new Request('http://127.0.0.1:8080/api/v1/auth/google/callback?code=abc&state=tampered', {
        headers: { Cookie: `${OAUTH_TX_COOKIE_NAME}=${txCookie}` },
      }),
    );
    expect(badState.status).toBe(400);
    expect(repo.userCount).toBe(0);

    // Valid callback creates immutable app_users record + hashed session, redirects cleanly with ZERO token in URL.
    const expectedState = new URL(location).searchParams.get('state')!;
    const cbRes = await handleGoogleCallback(
      new Request(
        `http://127.0.0.1:8080/api/v1/auth/google/callback?code=valid-code&state=${expectedState}`,
        { headers: { Cookie: `${OAUTH_TX_COOKIE_NAME}=${txCookie}` } },
      ),
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('location')).toBe('http://127.0.0.1:5173/?cloud_auth=completed');
    const sessionToken = extractCookieValue(cbRes, SESSION_COOKIE_NAME)!;
    expect(sessionToken).toBeTruthy();
    expect(cbRes.headers.get('location')).not.toContain(sessionToken);
    expect(repo.userCount).toBe(1);

    // Authenticated /api/v1/me returns 200 with stable user ID and zero secret/token exposure.
    const meRes = await getMe(
      new Request('http://127.0.0.1:8080/api/v1/me', {
        headers: {
          Origin: 'http://127.0.0.1:5173',
          Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
      }),
    );
    expect(meRes.status).toBe(200);
    const meText = await meRes.text();
    expect(meText).not.toContain(sessionToken);
    const meBody = JSON.parse(meText);
    expect(meBody.ok).toBe(true);
    expect(meBody.user.email).toBe('ada@example.edu');
    expect(meBody.user.provider).toBe('google');
    const firstUserId = meBody.user.id;

    // Repeat login with same Google (issuer, subject) after email change keeps the EXACT SAME user ID!
    currentTime = new Date('2026-11-20T16:00:00.000Z');
    nextEmail = 'ada.new@example.edu';
    const start2 = await startGoogleAuth(
      new Request('http://127.0.0.1:8080/api/v1/auth/google/start'),
    );
    const tx2 = extractCookieValue(start2, OAUTH_TX_COOKIE_NAME)!;
    const state2 = new URL(start2.headers.get('location')!).searchParams.get('state')!;
    const cb2 = await handleGoogleCallback(
      new Request(
        `http://127.0.0.1:8080/api/v1/auth/google/callback?code=code-2&state=${state2}`,
        { headers: { Cookie: `${OAUTH_TX_COOKIE_NAME}=${tx2}` } },
      ),
    );
    expect(cb2.status).toBe(302);
    expect(cb2.headers.get('location')).toBe('http://127.0.0.1:8080/account');
    expect(repo.userCount).toBe(1);
    const token2 = extractCookieValue(cb2, SESSION_COOKIE_NAME)!;
    const me2 = await (
      await getMe(
        new Request('http://127.0.0.1:8080/api/v1/me', {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}` },
        }),
      )
    ).json();
    expect(me2.user.id).toBe(firstUserId);
    expect(me2.user.email).toBe('ada.new@example.edu');

    // Cross-site CSRF logout rejected with 403.
    const csrfLogout = await handleLogout(
      new Request('http://127.0.0.1:8080/api/v1/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
      }),
    );
    expect(csrfLogout.status).toBe(403);
    expect((await logoutPreflight(new Request('http://127.0.0.1:8080/api/v1/auth/logout', { headers: { Origin: 'https://evil.example' } }))).status).toBe(403);

    // Legitimate logout revokes session and clears cookie; subsequent /api/v1/me returns 401.
    const logoutRes = await handleLogout(
      new Request('http://127.0.0.1:8080/api/v1/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'http://127.0.0.1:5173',
          Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
      }),
    );
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ ok: true, signedOut: true, revoked: true });

    const afterLogoutMe = await getMe(
      new Request('http://127.0.0.1:8080/api/v1/me', {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` },
      }),
    );
    expect(afterLogoutMe.status).toBe(401);

    // Expired session returns 401.
    currentTime = new Date('2026-12-01T00:00:00.000Z');
    const expiredMe = await getMe(
      new Request('http://127.0.0.1:8080/api/v1/me', {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${token2}` },
      }),
    );
    expect(expiredMe.status).toBe(401);
  });

  it('returns explicit 503 storage error when database fails and never fabricates authenticated data', async () => {
    const config = createConfiguredTestConfig();
    const failingRepo: IdentityRepository = {
      async upsertGoogleIdentity() {
        throw new Error('ECONNREFUSED');
      },
      async createSession() {
        throw new Error('ECONNREFUSED');
      },
      async findActiveSessionByTokenHash() {
        throw new Error('ECONNREFUSED');
      },
      async revokeSessionByTokenHash() {
        throw new Error('ECONNREFUSED');
      },
    };
    setCloudAuthRuntimeForTesting({
      config,
      repository: failingRepo,
      googleOidc: {} as GoogleOidcAdapter,
      now: () => new Date('2026-11-20T15:00:00.000Z'),
    });

    const res = await getMe(
      new Request('http://127.0.0.1:8080/api/v1/me', {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=some-token` },
      }),
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({
      ok: false,
      error: 'STORAGE_UNAVAILABLE',
      message: 'Account storage is temporarily unavailable. Please try again later.',
    });
  });

  it('returns 503 AUTH_NOT_CONFIGURED when server credentials are missing', async () => {
    const emptyConfig = loadServerConfig({});
    setCloudAuthRuntimeForTesting({
      config: emptyConfig,
      repository: null,
      googleOidc: {} as GoogleOidcAdapter,
      now: () => new Date(),
    });

    expect((await getMe(new Request('http://127.0.0.1:8080/api/v1/me'))).status).toBe(503);
    expect((await startGoogleAuth(new Request('http://127.0.0.1:8080/api/v1/auth/google/start'))).status).toBe(503);
  });
});
