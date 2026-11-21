'use client';

import { useState } from 'react';
import type { AuthErrorNotice } from '@/lib/accountView';

export interface AccountUserView {
  readonly id: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly avatarUrl: string | null;
  readonly provider: 'google';
}

export type AccountViewStatus = 'authenticated' | 'signed_out' | 'unconfigured' | 'storage_error';

export interface AccountClientProps {
  readonly initialStatus: AccountViewStatus;
  readonly initialUser: AccountUserView | null;
  readonly initialExpiresAt: string | null;
  readonly primaryWebOrigin: string | null;
  readonly allowedWebOrigins: readonly string[];
  readonly initialError: AuthErrorNotice | null;
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export function AccountClient({
  initialStatus,
  initialUser,
  initialExpiresAt,
  primaryWebOrigin,
  allowedWebOrigins,
  initialError,
}: AccountClientProps) {
  const [status, setStatus] = useState<AccountViewStatus>(initialStatus);
  const [user, setUser] = useState<AccountUserView | null>(initialUser);
  const [expiresAt, setExpiresAt] = useState<string | null>(initialExpiresAt);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(
    initialError ? `${initialError.title}: ${initialError.message}` : null,
  );
  const [avatarFailed, setAvatarFailed] = useState(false);

  const googleStartHref = primaryWebOrigin
    ? `/api/v1/auth/google/start?returnTo=${encodeURIComponent(primaryWebOrigin)}`
    : '/api/v1/auth/google/start';

  async function refreshSession() {
    setBusy(true);
    setFeedback(null);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/v1/me', { credentials: 'include', cache: 'no-store' });
      if (res.status === 200) {
        const body = (await res.json()) as {
          ok?: boolean;
          user?: AccountUserView;
          session?: { expiresAt?: string };
        };
        if (body.ok && body.user && body.session?.expiresAt) {
          setStatus('authenticated');
          setUser(body.user);
          setExpiresAt(body.session.expiresAt);
          setFeedback('Verified active Google cloud session.');
          return;
        }
      }
      if (res.status === 401) {
        setStatus('signed_out');
        setUser(null);
        setExpiresAt(null);
        setFeedback('No active cloud session.');
        return;
      }
      if (res.status === 503) {
        setStatus('storage_error');
        setErrorBanner('Cloud account service is temporarily unavailable.');
        return;
      }
      setErrorBanner('Could not verify account status right now.');
    } catch {
      setErrorBanner('Could not reach the cloud account server.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    setFeedback(null);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        setErrorBanner('Sign-out could not be confirmed. Please retry.');
        return;
      }
      setStatus('signed_out');
      setUser(null);
      setExpiresAt(null);
      setFeedback('Signed out of your Google cloud account.');
    } catch {
      setErrorBanner('Network error while signing out. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const initial = ((user?.displayName ?? user?.email ?? 'G').trim()[0] ?? 'G').toUpperCase();
  const safeAvatar =
    user?.avatarUrl && user.avatarUrl.startsWith('https://') && !avatarFailed
      ? user.avatarUrl
      : null;

  return (
    <section className="card" aria-labelledby="account-page-heading">
      <div>
        <span
          className={`status-pill ${
            status === 'authenticated'
              ? 'is-success'
              : status === 'storage_error'
                ? 'is-error'
                : ''
          }`}
        >
          <span className="status-dot" aria-hidden="true" />
          {status === 'authenticated'
            ? 'Signed in with Google'
            : status === 'unconfigured'
              ? 'Sign-in not configured'
              : status === 'storage_error'
                ? 'Account storage unavailable'
                : 'Signed out'}
        </span>
        <h1 id="account-page-heading" className="card-title" style={{ marginTop: 12 }}>
          Cloud Account
        </h1>
        <p className="card-lead">
          {status === 'authenticated'
            ? 'Your Google session is verified. Return to your local notebook to manage cloud notebook records and private sharing.'
            : 'Sign in with Google to manage cloud notebook records and private sharing. Local guest mode stays available offline.'}
        </p>
      </div>

      {errorBanner ? (
        <div className="banner is-error" role="alert">
          {errorBanner}
        </div>
      ) : null}

      {feedback ? (
        <div className="banner" aria-live="polite">
          {feedback}
        </div>
      ) : null}

      {status === 'authenticated' && user ? (
        <>
          <div className="profile-card" aria-label="Verified Google account">
            <span className="avatar" aria-hidden="true">
              {safeAvatar ? (
                <img
                  src={safeAvatar}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                />
              ) : (
                initial
              )}
            </span>
            <div className="profile-copy">
              <div className="profile-name-row">
                <span className="profile-name">{user.displayName ?? user.email ?? 'Google account'}</span>
                <span className="status-pill is-success">Google</span>
              </div>
              {user.email ? <p className="profile-email">{user.email}</p> : null}
            </div>
          </div>

          <div className="btn-row">
            {primaryWebOrigin ? (
              <a href={`${primaryWebOrigin}/?cloud_auth=completed`} className="btn btn-primary">
                Return to Notebook
              </a>
            ) : null}
            <button type="button" className="btn" disabled={busy} onClick={() => void refreshSession()}>
              {busy ? 'Checking…' : 'Refresh status'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void handleSignOut()}>
              Sign out
            </button>
          </div>
        </>
      ) : status === 'signed_out' ? (
        <>
          <a href={googleStartHref} className="btn-google">
            <GoogleMark />
            <span>Continue with Google</span>
          </a>
          <div className="btn-row">
            {primaryWebOrigin ? (
              <a href={primaryWebOrigin} className="btn">
                Return to Notebook (Guest mode)
              </a>
            ) : null}
            <button type="button" className="btn" disabled={busy} onClick={() => void refreshSession()}>
              {busy ? 'Checking…' : 'Check status'}
            </button>
          </div>
        </>
      ) : (
        <div className="btn-row">
          {primaryWebOrigin ? (
            <a href={primaryWebOrigin} className="btn btn-primary">
              Return to Notebook (Offline mode)
            </a>
          ) : null}
          <button type="button" className="btn" disabled={busy} onClick={() => void refreshSession()}>
            {busy ? 'Checking…' : 'Retry'}
          </button>
        </div>
      )}

      <div className="banner">
        Signing in never uploads your local notebooks automatically. Cloud notebook syncing is not
        enabled yet.
      </div>

      <details className="disclosure">
        <summary>Technical details</summary>
        <dl className="meta-grid">
          <dt>Configured notebook origin</dt>
          <dd>
            <code>{primaryWebOrigin ?? 'None configured (set CLOUD_ALLOWED_WEB_ORIGINS)'}</code>
          </dd>
          {allowedWebOrigins.length > 1 ? (
            <>
              <dt>Allowed origins</dt>
              <dd>
                <code>{allowedWebOrigins.join(', ')}</code>
              </dd>
            </>
          ) : null}
          {user ? (
            <>
              <dt>User ID</dt>
              <dd>
                <code>{user.id}</code>
              </dd>
            </>
          ) : null}
          {expiresAt ? (
            <>
              <dt>Session expires</dt>
              <dd>{new Date(expiresAt).toLocaleString()}</dd>
            </>
          ) : null}
          <dt>Session endpoint</dt>
          <dd>
            <a href="/api/v1/me">/api/v1/me</a>
          </dd>
        </dl>
      </details>
    </section>
  );
}
