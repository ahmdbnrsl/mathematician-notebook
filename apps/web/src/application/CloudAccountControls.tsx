import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CLOUD_API_URL,
  buildGoogleSignInUrl,
  checkCloudAccountStatus,
  signOutCloudAccount,
  type CloudAccountState,
} from './cloudAccountClient';

function triggerAriaLabel(state: CloudAccountState): string {
  switch (state.kind) {
    case 'authenticated':
      return 'Cloud account · signed in';
    case 'checking':
    case 'authenticating':
    case 'signing_out':
      return 'Cloud account · checking';
    case 'unavailable':
    case 'storage_error':
      return 'Cloud account · unavailable';
    case 'unconfigured':
    case 'signed_out':
    case 'guest':
      return 'Cloud account · local guest';
  }
}

export interface CloudAccountControlsProps {
  readonly apiBaseUrl?: string;
}

export function CloudAccountControls({
  apiBaseUrl = DEFAULT_CLOUD_API_URL,
}: CloudAccountControlsProps = {}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const requestSeq = useRef(0);
  const [state, setState] = useState<CloudAccountState>({ kind: 'guest' });

  async function refreshStatus(previouslyAuthenticated = false) {
    const seq = ++requestSeq.current;
    setState({ kind: 'checking' });
    const next = await checkCloudAccountStatus({
      apiBaseUrl,
      previouslyAuthenticated,
    });
    if (requestSeq.current === seq) {
      setState(next);
    }
  }

  // Only auto-verify when returning explicitly from Google OAuth callback (?cloud_auth=completed).
  // Ordinary offline guest page loads fire ZERO cloud network requests.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('cloud_auth') === 'completed') {
      params.delete('cloud_auth');
      const nextSearch = params.toString();
      const cleanedUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', cleanedUrl);
      dialog.current?.showModal();
      void refreshStatus(false);
    }
  }, []);

  const busy =
    state.kind === 'checking' || state.kind === 'authenticating' || state.kind === 'signing_out';
  const canSignIn = state.kind === 'signed_out';

  return (
    <>
      <button
        type="button"
        className="cloud-account-toggle"
        aria-haspopup="dialog"
        aria-label={triggerAriaLabel(state)}
        onClick={() => {
          dialog.current?.showModal();
          void refreshStatus(state.kind === 'authenticated');
        }}
      >
        <span className="cloud-toggle-full">Account</span>
        <span className="cloud-toggle-compact" aria-hidden="true">
          Cloud
        </span>
      </button>

      <dialog className="cloud-account" ref={dialog} aria-labelledby="cloud-account-heading">
        <h2 id="cloud-account-heading">Cloud account</h2>
        <p className="cloud-lead">
          Local guest mode is always available offline. Signing in with Google is optional and
          never uploads local notebooks automatically.
        </p>

        <dl className="cloud-meta">
          <dt>Workspace mode</dt>
          <dd data-testid="cloud-workspace-mode">
            {state.kind === 'authenticated' ? 'Signed in (Google)' : 'Local guest (offline-first)'}
          </dd>
          <dt>Cloud API</dt>
          <dd data-testid="cloud-api-status">
            {state.kind === 'guest'
              ? 'Not checked'
              : state.kind === 'checking'
                ? 'Checking…'
                : state.kind === 'unavailable'
                  ? 'Unavailable'
                  : state.kind === 'unconfigured'
                    ? 'Reachable (sign-in not configured)'
                    : state.kind === 'storage_error'
                      ? 'Reachable (storage unavailable)'
                      : 'Available'}
          </dd>
          <dt>Cloud sync</dt>
          <dd data-testid="cloud-sync-status">
            Unavailable (not implemented yet; notebooks stay local on this device)
          </dd>
        </dl>

        {state.kind === 'authenticated' ? (
          <section className="cloud-profile" aria-label="Verified cloud profile">
            <div className="cloud-profile-head">
              <strong>{state.user.displayName ?? state.user.email ?? 'Google account'}</strong>
              <span className="cloud-provider-badge">Google</span>
            </div>
            {state.user.email ? <p className="cloud-profile-email">{state.user.email}</p> : null}
            <details className="cloud-details">
              <summary>Account technical details</summary>
              <dl className="cloud-meta">
                <dt>User ID</dt>
                <dd>
                  <code>{state.user.id}</code>
                </dd>
                <dt>Session expires</dt>
                <dd>{new Date(state.expiresAt).toLocaleString()}</dd>
              </dl>
            </details>
          </section>
        ) : null}

        {state.kind === 'unavailable' ||
        state.kind === 'storage_error' ||
        (state.kind === 'signed_out' && state.sessionExpired) ? (
          <p className="cloud-alert" role="alert" data-testid="cloud-account-alert">
            {state.message}
          </p>
        ) : (
          <p className="cloud-status-note" aria-live="polite" data-testid="cloud-account-status">
            {state.kind === 'checking'
              ? 'Checking cloud API and session status…'
              : state.kind === 'authenticating'
                ? 'Redirecting to Google sign-in…'
                : state.kind === 'signing_out'
                  ? 'Signing out…'
                  : state.kind === 'unconfigured' || state.kind === 'signed_out'
                    ? state.message
                    : state.kind === 'authenticated'
                      ? 'Verified server session active. Cloud notebook sync is not enabled yet.'
                      : 'Local guest mode active. Check cloud status to connect.'}
          </p>
        )}

        <div className="cloud-actions">
          {state.kind === 'authenticated' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const { health, user } = state;
                const seq = ++requestSeq.current;
                setState({ kind: 'signing_out', health, user });
                void signOutCloudAccount({ apiBaseUrl, health }).then((next) => {
                  if (requestSeq.current === seq) {
                    setState(next);
                  }
                });
              }}
            >
              Sign out
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !canSignIn}
              onClick={() => {
                if (state.kind !== 'signed_out') return;
                setState({ kind: 'authenticating', health: state.health });
                window.location.assign(buildGoogleSignInUrl(apiBaseUrl, window.location.origin));
              }}
            >
              Sign in with Google
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void refreshStatus(state.kind === 'authenticated')}
          >
            Check status
          </button>
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>
            Close account
          </button>
        </div>
      </dialog>
    </>
  );
}
