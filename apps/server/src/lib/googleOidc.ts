import crypto from 'node:crypto';
import * as client from 'openid-client';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { CloudServerConfig } from './config';
import type { VerifiedGoogleIdentity } from './identityRepository';
import { OAUTH_TX_TTL_SECONDS } from './sessionCookie';

export const GOOGLE_DISCOVERY_URL = new URL('https://accounts.google.com');
export const GOOGLE_VALID_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'] as const;
export const GOOGLE_JWKS_URL = new URL('https://www.googleapis.com/oauth2/v3/certs');

export interface OAuthTransactionPayload {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly returnTo: string | null;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export interface GoogleAuthorizationStart {
  readonly authorizationUrl: string;
  readonly transaction: OAuthTransactionPayload;
}

export interface GoogleOidcAdapter {
  createAuthorizationStart(options: {
    readonly config: CloudServerConfig;
    readonly returnTo: string | null;
    readonly now?: Date;
  }): Promise<GoogleAuthorizationStart>;

  exchangeAndVerifyCallback(options: {
    readonly config: CloudServerConfig;
    readonly callbackUrl: URL;
    readonly transaction: OAuthTransactionPayload;
  }): Promise<VerifiedGoogleIdentity>;
}

function deriveEncryptionKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(`mrn-oauth-tx-v1:${secret}`, 'utf8').digest();
}

/**
 * Seals the OAuth PKCE/state/nonce transaction inside an authenticated AES-256-GCM
 * cookie payload so PKCE `code_verifier` and `nonce` are never exposed in plaintext.
 */
export function sealOAuthTransaction(payload: OAuthTransactionPayload, secret: string): string {
  const key = deriveEncryptionKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function unsealOAuthTransaction(
  sealed: string,
  secret: string,
  now: Date = new Date(),
): OAuthTransactionPayload | null {
  const parts = sealed.split('.');
  if (parts.length !== 3) return null;
  try {
    const key = deriveEncryptionKey(secret);
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext) as Partial<OAuthTransactionPayload>;
    if (
      typeof parsed.state !== 'string' ||
      !parsed.state ||
      typeof parsed.nonce !== 'string' ||
      !parsed.nonce ||
      typeof parsed.codeVerifier !== 'string' ||
      !parsed.codeVerifier ||
      typeof parsed.expiresAtMs !== 'number' ||
      parsed.expiresAtMs <= now.getTime()
    ) {
      return null;
    }
    return Object.freeze({
      state: parsed.state,
      nonce: parsed.nonce,
      codeVerifier: parsed.codeVerifier,
      returnTo: typeof parsed.returnTo === 'string' ? parsed.returnTo : null,
      issuedAtMs: typeof parsed.issuedAtMs === 'number' ? parsed.issuedAtMs : 0,
      expiresAtMs: parsed.expiresAtMs,
    });
  } catch {
    return null;
  }
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Cryptographically verifies a Google OIDC ID token using `jose`:
 * checks RS256/asymmetric signature against Google JWKS, `iss`, `aud`, `exp`,
 * exact `nonce` match, and non-empty `sub`.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  options: {
    readonly expectedAudience: string;
    readonly expectedNonce: string;
    readonly jwks?: JWTVerifyGetKey;
    readonly currentDate?: Date;
  },
): Promise<VerifiedGoogleIdentity> {
  const keySet = options.jwks ?? createRemoteJWKSet(GOOGLE_JWKS_URL);
  const { payload } = await jwtVerify(idToken, keySet, {
    issuer: [...GOOGLE_VALID_ISSUERS],
    audience: options.expectedAudience,
    currentDate: options.currentDate,
  });

  if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    throw new Error('Verified Google ID token is missing subject (sub).');
  }
  if (
    typeof payload.nonce !== 'string' ||
    !timingSafeEqualString(payload.nonce, options.expectedNonce)
  ) {
    throw new Error('Google ID token nonce mismatch.');
  }
  if (typeof payload.iss !== 'string' || !payload.iss) {
    throw new Error('Google ID token is missing issuer (iss).');
  }

  const normalizedIssuer =
    payload.iss === 'accounts.google.com' ? 'https://accounts.google.com' : payload.iss;
  const email = typeof payload.email === 'string' && payload.email.trim() ? payload.email.trim() : null;
  const emailVerified = payload.email_verified === true;
  const displayName =
    typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : null;
  const avatarUrl =
    typeof payload.picture === 'string' && payload.picture.startsWith('https://')
      ? payload.picture
      : null;

  return Object.freeze({
    issuer: normalizedIssuer,
    subject: payload.sub.trim(),
    email,
    emailVerified,
    displayName,
    avatarUrl,
  });
}

let cachedDiscovery: { readonly clientId: string; readonly configPromise: Promise<client.Configuration> } | null =
  null;

function getGoogleOidcConfiguration(config: CloudServerConfig): Promise<client.Configuration> {
  if (!config.googleClientId || !config.googleClientSecret) {
    throw new Error('Google OAuth client credentials are not configured.');
  }
  if (cachedDiscovery && cachedDiscovery.clientId === config.googleClientId) {
    return cachedDiscovery.configPromise;
  }
  const configPromise = client.discovery(
    GOOGLE_DISCOVERY_URL,
    config.googleClientId,
    config.googleClientSecret,
  );
  cachedDiscovery = { clientId: config.googleClientId, configPromise };
  return configPromise;
}

/** Real Google OAuth 2.0 / OIDC adapter backed by `openid-client` v6 and `jose` JWKS. */
export class LiveGoogleOidcAdapter implements GoogleOidcAdapter {
  async createAuthorizationStart(options: {
    readonly config: CloudServerConfig;
    readonly returnTo: string | null;
    readonly now?: Date;
  }): Promise<GoogleAuthorizationStart> {
    const oidcConfig = await getGoogleOidcConfiguration(options.config);
    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const state = client.randomState();
    const nonce = client.randomNonce();

    const authorizationUrl = client.buildAuthorizationUrl(oidcConfig, {
      redirect_uri: options.config.googleCallbackUrl,
      scope: 'openid email profile',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
      prompt: 'select_account',
    });

    const nowMs = (options.now ?? new Date()).getTime();
    return Object.freeze({
      authorizationUrl: authorizationUrl.toString(),
      transaction: Object.freeze({
        state,
        nonce,
        codeVerifier,
        returnTo: options.returnTo,
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + OAUTH_TX_TTL_SECONDS * 1000,
      }),
    });
  }

  async exchangeAndVerifyCallback(options: {
    readonly config: CloudServerConfig;
    readonly callbackUrl: URL;
    readonly transaction: OAuthTransactionPayload;
  }): Promise<VerifiedGoogleIdentity> {
    if (!options.config.googleClientId) {
      throw new Error('Google OAuth client ID is not configured.');
    }
    const oidcConfig = await getGoogleOidcConfiguration(options.config);

    // Strictly bind callback URL to server-derived public callback origin & path.
    const verifiedCallbackUrl = new URL(options.config.googleCallbackUrl);
    verifiedCallbackUrl.search = options.callbackUrl.search;

    const tokens = await client.authorizationCodeGrant(oidcConfig, verifiedCallbackUrl, {
      pkceCodeVerifier: options.transaction.codeVerifier,
      expectedState: options.transaction.state,
      expectedNonce: options.transaction.nonce,
      idTokenExpected: true,
    });

    if (!tokens.id_token) {
      throw new Error('Google token response did not include an ID token.');
    }

    return verifyGoogleIdToken(tokens.id_token, {
      expectedAudience: options.config.googleClientId,
      expectedNonce: options.transaction.nonce,
    });
  }
}
