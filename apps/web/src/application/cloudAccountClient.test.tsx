import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildGoogleSignInUrl,
  checkCloudAccountStatus,
  resolveCloudApiBaseUrl,
  signOutCloudAccount,
  type FetchLike,
} from './cloudAccountClient';
import { CloudAccountControls } from './CloudAccountControls';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const HEALTH_UNCONFIGURED = {
  ok: true,
  status: 'healthy',
  apiVersion: 'v1',
  protocolVersion: 1,
  capabilities: {
    googleAuth: 'not_configured',
    neonPostgres: 'not_configured',
    cloudAccounts: 'not_configured',
    cloudSync: 'not_implemented',
  },
};

const HEALTH_CONFIGURED = {
  ok: true,
  status: 'healthy',
  apiVersion: 'v1',
  protocolVersion: 1,
  capabilities: {
    googleAuth: 'configured',
    neonPostgres: 'configured',
    cloudAccounts: 'configured',
    cloudSync: 'not_implemented',
  },
};

describe('cloudAccountClient', () => {
  it('validates cloud API base URLs and builds safe Google sign-in URLs without tokens', () => {
    expect(resolveCloudApiBaseUrl('http://127.0.0.1:8080/extra')).toBe('http://127.0.0.1:8080');
    expect(resolveCloudApiBaseUrl('https://api.example.com/v1')).toBe('https://api.example.com');
    expect(resolveCloudApiBaseUrl('http://insecure.example.com')).toBe('http://127.0.0.1:8080');
    expect(buildGoogleSignInUrl('http://127.0.0.1:8080', 'http://127.0.0.1:5173')).toBe(
      'http://127.0.0.1:8080/api/v1/auth/google/start?returnTo=http%3A%2F%2F127.0.0.1%3A5173',
    );
  });

  it('reports unavailable cleanly when Cloud API is offline', async () => {
    const fetchMock: FetchLike = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const state = await checkCloudAccountStatus({ fetchImpl: fetchMock });
    expect(state.kind).toBe('unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never treats a healthy /api/v1/health response as authenticated when accounts are unconfigured', async () => {
    const fetchMock: FetchLike = vi.fn().mockResolvedValueOnce(jsonResponse(HEALTH_UNCONFIGURED));
    const state = await checkCloudAccountStatus({ fetchImpl: fetchMock });
    expect(state.kind).toBe('unconfigured');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('distinguishes normal signed-out guest from expired sessions on 401 and handles 503 storage errors', async () => {
    const signedOutFetch: FetchLike = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(HEALTH_CONFIGURED))
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: 'UNAUTHENTICATED' }, 401));
    const signedOut = await checkCloudAccountStatus({ fetchImpl: signedOutFetch });
    expect(signedOut.kind).toBe('signed_out');
    if (signedOut.kind === 'signed_out') expect(signedOut.sessionExpired).toBe(false);

    const expiredFetch: FetchLike = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(HEALTH_CONFIGURED))
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: 'SESSION_EXPIRED_OR_REVOKED' }, 401));
    const expired = await checkCloudAccountStatus({ fetchImpl: expiredFetch });
    expect(expired.kind).toBe('signed_out');
    if (expired.kind === 'signed_out') expect(expired.sessionExpired).toBe(true);

    const storageDownFetch: FetchLike = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(HEALTH_CONFIGURED))
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: 'STORAGE_UNAVAILABLE' }, 503));
    const storageDown = await checkCloudAccountStatus({ fetchImpl: storageDownFetch });
    expect(storageDown.kind).toBe('storage_error');
  });

  it('enters authenticated state only after verified 200 /api/v1/me and signs out cleanly without uploading notebooks', async () => {
    const fetchMock: FetchLike = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(HEALTH_CONFIGURED))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          user: {
            id: 'user-uuid-123',
            displayName: 'Ada Lovelace',
            email: 'ada@example.edu',
            avatarUrl: null,
            provider: 'google',
          },
          session: { expiresAt: '2026-11-27T00:00:00.000Z' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true, signedOut: true, revoked: true }));

    const verified = await checkCloudAccountStatus({ fetchImpl: fetchMock });
    expect(verified.kind).toBe('authenticated');
    if (verified.kind !== 'authenticated') throw new Error('expected authenticated');
    expect(verified.user.id).toBe('user-uuid-123');
    expect(verified.user.email).toBe('ada@example.edu');

    const signedOut = await signOutCloudAccount({
      fetchImpl: fetchMock,
      health: verified.health,
    });
    expect(signedOut.kind).toBe('signed_out');

    // Verify all calls used credentials: include and zero notebook payload bodies.
    for (const [, init] of (fetchMock as ReturnType<typeof vi.fn>).mock.calls) {
      expect(init.credentials).toBe('include');
      expect(init.body).toBeUndefined();
    }
  });
});

describe('CloudAccountControls component rendering', () => {
  it('renders offline-first local guest trigger, branded Google sign-in button, honest sync notice, tabs, and zero role=status collision', () => {
    const html = renderToStaticMarkup(<CloudAccountControls />);
    expect(html).toContain('aria-label="Cloud account · local guest"');
    expect(html).toContain('Cloud account');
    expect(html).toContain('Cloud notebooks');
    expect(html).toContain('Local guest mode (offline-first)');
    expect(html).toContain("Cloud notebook syncing isn&#x27;t available yet.");
    expect(html).toContain('Continue with Google');
    expect(html).toContain('#4285F4');
    expect(html).not.toContain('role="status"');
  });
});
