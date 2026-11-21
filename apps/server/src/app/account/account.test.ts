import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAccountErrorRedirectUrl,
  resolveAuthErrorNotice,
  resolvePrimaryWebOrigin,
} from '@/lib/accountView';
import { loadServerConfig } from '@/lib/config';
import { LiveGoogleOidcAdapter } from '@/lib/googleOidc';
import { MemoryIdentityRepository } from '@/lib/identityRepository';
import { setCloudAuthRuntimeForTesting } from '@/lib/runtime';
import { GET as googleCallback } from '@/app/api/v1/auth/google/callback/route';

const TEST_ENV = {
  NODE_ENV: 'development',
  CLOUD_API_PUBLIC_URL: 'http://127.0.0.1:8080',
  CLOUD_ALLOWED_WEB_ORIGINS: 'http://127.0.0.1:3007,http://127.0.0.1:5173',
  DATABASE_URL: 'postgresql://dev:dev@127.0.0.1:5432/mrn_dev?sslmode=require',
  GOOGLE_CLIENT_ID: '12345-test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-google-client-secret-value',
  CLOUD_SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
};

describe('Next.js Account UX & OAuth Error Recovery (Part D)', () => {
  afterEach(() => {
    setCloudAuthRuntimeForTesting(null);
  });

  it('derives primary notebook origin from server config allowlist without hard-coding port 5173', () => {
    const devConfig = loadServerConfig(TEST_ENV);
    expect(resolvePrimaryWebOrigin(devConfig)).toBe('http://127.0.0.1:3007');

    const prodNoOrigin = loadServerConfig({
      NODE_ENV: 'production',
      CLOUD_API_PUBLIC_URL: 'https://api.example.org',
    });
    expect(resolvePrimaryWebOrigin(prodNoOrigin)).toBeNull();
  });

  it('maps only closed-allowlist auth error codes and never reflects untrusted strings', () => {
    expect(resolveAuthErrorNotice('cancelled')?.title).toBe('Sign-in cancelled');
    expect(resolveAuthErrorNotice('expired')?.code).toBe('expired');
    expect(resolveAuthErrorNotice('<script>alert(1)</script>')).toBeNull();

    const config = loadServerConfig(TEST_ENV);
    expect(buildAccountErrorRedirectUrl(config, 'cancelled')).toBe(
      'http://127.0.0.1:8080/account?error=cancelled',
    );
    expect(buildAccountErrorRedirectUrl(config, 'https://evil.example')).toBe(
      'http://127.0.0.1:8080/account?error=verification_failed',
    );
  });

  it('redirects browser OAuth cancellation safely to /account?error=cancelled while keeping JSON errors for API clients', async () => {
    const config = loadServerConfig(TEST_ENV);
    setCloudAuthRuntimeForTesting({
      config,
      repository: new MemoryIdentityRepository(),
      googleOidc: new LiveGoogleOidcAdapter(),
      now: () => new Date('2026-11-21T10:00:00.000Z'),
    });

    const browserReq = new Request(
      'http://127.0.0.1:8080/api/v1/auth/google/callback?error=access_denied',
      {
        headers: { Accept: 'text/html,application/xhtml+xml' },
      },
    );
    const browserRes = await googleCallback(browserReq);
    expect(browserRes.status).toBe(302);
    expect(browserRes.headers.get('location')).toBe('http://127.0.0.1:8080/account?error=cancelled');
    expect(browserRes.headers.get('set-cookie')).toContain('mrn_oauth_tx=;');

    const apiReq = new Request(
      'http://127.0.0.1:8080/api/v1/auth/google/callback?error=access_denied',
      {
        headers: { Accept: 'application/json' },
      },
    );
    const apiRes = await googleCallback(apiReq);
    expect(apiRes.status).toBe(400);
    expect(((await apiRes.json()) as { error: string }).error).toBe('OAUTH_PROVIDER_DENIED');
  });
});
