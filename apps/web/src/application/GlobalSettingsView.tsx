import {
  Archive,
  ArrowRight,
  Cloud,
  Cpu,
  HardDrive,
  HelpCircle,
  LogOut,
  Moon,
  Sun,
  User,
} from 'lucide-react';
import { AlertBanner, Badge, Button, StatusDot } from '../components/ui';
import type { EditableNotebook } from '../storage';
import type { Theme } from '../theme';
import type { ConnectionState } from './agentClient';
import type { CloudAccountState } from './cloudAccountClient';
import type { CloudDialogTab } from './CloudAccountControls';
import type { RuntimeOnboardingModel } from './runtimeOnboarding';

export interface GlobalSettingsViewProps {
  readonly theme: Theme;
  readonly themeNotice: string;
  readonly localNotebookCount: number;
  readonly activeNotebook: EditableNotebook | null;
  readonly hasUnsavedWork: boolean;
  readonly agentState: ConnectionState;
  readonly runtimeOnboarding?: RuntimeOnboardingModel;
  readonly cloudState: CloudAccountState;
  readonly onSetTheme: (next: Theme) => void;
  readonly onOpenAgent: () => void;
  readonly onOpenBackup: () => void;
  readonly onOpenCloud: (tab: CloudDialogTab) => void;
  readonly onOpenHelp?: () => void;
  readonly onSignOutCloud: () => void;
  readonly onResumeActiveNotebook: () => void;
}

function agentBadge(state: ConnectionState): {
  readonly label: string;
  readonly tone: 'neutral' | 'success' | 'warning' | 'danger';
} {
  switch (state.kind) {
    case 'connected':
      return { label: 'Connected', tone: 'success' };
    case 'pairing':
      return { label: 'Waiting for approval', tone: 'warning' };
    case 'checking':
      return { label: 'Checking', tone: 'warning' };
    case 'incompatible':
      return { label: 'Incompatible', tone: 'danger' };
    case 'error':
      return { label: 'Unavailable', tone: 'danger' };
    case 'disconnected':
      return { label: 'Disconnected', tone: 'neutral' };
    case 'unpaired':
      return { label: 'Not connected', tone: 'neutral' };
  }
}

export function GlobalSettingsView({
  theme,
  themeNotice,
  localNotebookCount,
  activeNotebook,
  hasUnsavedWork,
  agentState,
  runtimeOnboarding,
  cloudState,
  onSetTheme,
  onOpenAgent,
  onOpenBackup,
  onOpenCloud,
  onOpenHelp,
  onSignOutCloud,
  onResumeActiveNotebook,
}: GlobalSettingsViewProps) {
  const agentInfo = runtimeOnboarding
    ? { label: runtimeOnboarding.hostBadge, tone: runtimeOnboarding.hostTone }
    : agentBadge(agentState);
  const isSignedIn = cloudState.kind === 'authenticated';
  const isSigningOut = cloudState.kind === 'signing_out';

  return (
    <div className="sig-page sig-settings" data-view="global-settings">
      {activeNotebook && hasUnsavedWork && (
        <section className="sig-resume-banner" aria-label="Unsaved notebook in progress">
          <div className="sig-resume-copy">
            <Badge tone="warning">Unsaved local draft</Badge>
            <span>
              <strong>{activeNotebook.title || 'Untitled notebook'}</strong> still has unsaved local
              changes.
            </span>
          </div>
          <Button size="sm" variant="primary" onClick={onResumeActiveNotebook}>
            <span>Resume notebook</span>
            <ArrowRight size={13} aria-hidden="true" />
          </Button>
        </section>
      )}

      <header className="sig-settings-header">
        <p className="sig-eyebrow">Application preferences</p>
        <h1 className="sig-page-title">Settings</h1>
        <p className="sig-page-subtitle">
          Preferences and tools that apply across Sigmath Notebook on this device.
        </p>
      </header>

      <div className="sig-settings-stack">
        <section className="sig-settings-card" aria-labelledby="settings-appearance-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="settings-appearance-heading">Appearance</h2>
              <p>
                Choose how Sigmath Notebook renders in this browser. Stored locally under{' '}
                <code>research-notebook-theme</code>.
              </p>
            </div>
            <Badge tone="neutral">{theme === 'dark' ? 'Dark theme' : 'Light theme'}</Badge>
          </div>

          <div className="sig-theme-selector" role="group" aria-label="Color theme">
            <button
              type="button"
              className={`sig-theme-option ${theme === 'light' ? 'is-selected' : ''}`}
              aria-pressed={theme === 'light'}
              onClick={() => onSetTheme('light')}
            >
              <Sun size={16} aria-hidden="true" />
              <span className="sig-theme-option-copy">
                <strong>Light</strong>
                <small>Warm stone paper and ink</small>
              </span>
            </button>
            <button
              type="button"
              className={`sig-theme-option ${theme === 'dark' ? 'is-selected' : ''}`}
              aria-pressed={theme === 'dark'}
              onClick={() => onSetTheme('dark')}
            >
              <Moon size={16} aria-hidden="true" />
              <span className="sig-theme-option-copy">
                <strong>Dark</strong>
                <small>Low-glare charcoal surface</small>
              </span>
            </button>
          </div>

          {themeNotice && (
            <AlertBanner tone="warning" role="status">
              {themeNotice}
            </AlertBanner>
          )}
        </section>

        <section
          className="sig-settings-card"
          aria-labelledby="settings-environment-heading"
          data-testid="settings-runtime-dashboard"
        >
          <div className="sig-settings-card-head">
            <div>
              <h2 id="settings-environment-heading">Local Environment</h2>
              <p>
                {runtimeOnboarding
                  ? runtimeOnboarding.hostSummary
                  : 'Pair with the optional local Rust host on this machine. Mathematical runtimes execute locally and are never run through cloud services.'}
              </p>
            </div>
            <span data-testid="settings-runtime-host-badge">
              <Badge tone={agentInfo.tone}>
                <StatusDot tone={agentInfo.tone} />
                <span>{agentInfo.label}</span>
              </Badge>
            </span>
          </div>
          {runtimeOnboarding && (
            <div className="runtime-cards-grid is-settings">
              {[runtimeOnboarding.python, runtimeOnboarding.lean].map((rt) => (
                <div
                  key={rt.language}
                  className="runtime-card"
                  data-testid={`settings-runtime-${rt.language}`}
                >
                  <div className="runtime-card-head">
                    <strong className="runtime-card-title">{rt.title}</strong>
                    <Badge tone={rt.tone}>{rt.badge}</Badge>
                  </div>
                  <p className="runtime-card-summary">{rt.summary}</p>
                  {rt.observedConciseIdentity && (
                    <p className="runtime-card-observed">
                      Observed: <code>{rt.observedConciseIdentity}</code>
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="sig-settings-actions">
            <Button variant="secondary" onClick={onOpenAgent}>
              <Cpu size={14} aria-hidden="true" />
              <span>Open Local Agent connection</span>
            </Button>
          </div>
        </section>

        <section className="sig-settings-card" aria-labelledby="settings-data-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="settings-data-heading">Data Management</h2>
              <p>
                Local notebooks are stored in browser IndexedDB (<code>research-notebooks</code>)
                and remain offline-accessible. Local notebooks are never uploaded automatically.
              </p>
            </div>
            <Badge tone="neutral">
              <HardDrive size={12} aria-hidden="true" />
              <span>
                {localNotebookCount} local {localNotebookCount === 1 ? 'notebook' : 'notebooks'}
              </span>
            </Badge>
          </div>
          <div className="sig-settings-actions">
            <Button variant="secondary" onClick={onOpenBackup}>
              <Archive size={14} aria-hidden="true" />
              <span>Open Backup &amp; Import</span>
            </Button>
          </div>
        </section>

        <section className="sig-settings-card" aria-labelledby="settings-account-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="settings-account-heading">Account</h2>
              <p>
                {isSignedIn
                  ? `Signed in with Google as ${cloudState.user.displayName ?? cloudState.user.email ?? 'Google account'}. Manage your session or cloud notebook records.`
                  : 'Using Sigmath Notebook in local guest mode. Sign in with Google only if you want optional cloud notebook records and private sharing.'}
              </p>
            </div>
            <Badge tone={isSignedIn ? 'success' : 'neutral'}>
              {isSignedIn ? 'Signed in' : 'Local guest'}
            </Badge>
          </div>
          <div className="sig-settings-actions">
            <Button variant="secondary" onClick={() => onOpenCloud('account')}>
              <User size={14} aria-hidden="true" />
              <span>{isSignedIn ? 'Manage Google account' : 'Sign in with Google'}</span>
            </Button>
            {isSignedIn && (
              <>
                <Button variant="secondary" onClick={() => onOpenCloud('notebooks')}>
                  <Cloud size={14} aria-hidden="true" />
                  <span>Cloud Notebooks</span>
                </Button>
                <Button
                  variant="ghost"
                  disabled={isSigningOut}
                  onClick={onSignOutCloud}
                >
                  <LogOut size={14} aria-hidden="true" />
                  <span>{isSigningOut ? 'Signing out…' : 'Sign out'}</span>
                </Button>
              </>
            )}
          </div>
        </section>
        <section className="sig-settings-card" aria-labelledby="settings-help-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="settings-help-heading">Help &amp; About</h2>
              <p>
                View built-in offline setup steps for Sigmath Host Manager, Runtime Provisioner,
                trust boundaries, and product documentation links.
              </p>
            </div>
            <Badge tone="neutral">Windows x64 Preview</Badge>
          </div>
          {onOpenHelp && (
            <div className="sig-settings-actions">
              <Button variant="secondary" onClick={onOpenHelp}>
                <HelpCircle size={14} aria-hidden="true" />
                <span>Open Help &amp; About</span>
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
