import {
  Archive,
  ArrowLeft,
  BookOpen,
  Cloud,
  Cpu,
  FileCode2,
  GitBranch,
  HelpCircle,
  Home,
  Library,
  LogOut,
  Menu,
  Moon,
  Settings,
  SlidersHorizontal,
  Sun,
  User,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Avatar, Badge, SigmathBrandMark, StatusDot } from '../components/ui';
import type { EditableNotebook } from '../storage';
import type { Theme } from '../theme';
import type { ConnectionState } from './agentClient';
import type { CloudAccountState } from './cloudAccountClient';
import type { CloudDialogTab } from './CloudAccountControls';
import { NotebookPicker } from './NotebookPicker';
import { getSidebarContext, type AppRoute } from './navigation';
import type { RenameNotebookResult } from './useNotebookController';
import './sigmathShell.css';

export interface SigmathShellProps {
  readonly route: AppRoute;
  readonly theme: Theme;
  readonly themeNotice: string;
  readonly activeNotebook: EditableNotebook | null;
  readonly notebooks: readonly EditableNotebook[];
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly inspectorOpen: boolean;
  readonly inspectorPanelId: string;
  readonly missingParentCount: number;
  readonly agentState: ConnectionState;
  readonly cloudState: CloudAccountState;
  readonly onNavigate: (route: AppRoute) => void;
  readonly onSelectNotebook: (id: string) => boolean;
  readonly onCreateNotebook: () => Promise<void>;
  readonly onRenameNotebook: (nextTitle: string) => Promise<RenameNotebookResult>;
  readonly onToggleTheme: () => void;
  readonly onToggleInspector: () => void;
  readonly onOpenAgent: () => void;
  readonly onOpenBackup: () => void;
  readonly onOpenCloud: (tab: CloudDialogTab) => void;
  readonly onOpenHelp?: () => void;
  readonly onSignOutCloud: () => void;
  readonly children: ReactNode;
}

const MOBILE_MEDIA_QUERY = '(max-width: 960px)';

function cloudAccountAriaLabel(state: CloudAccountState): string {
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

function agentDotTone(state: ConnectionState): 'neutral' | 'success' | 'warning' | 'danger' {
  switch (state.kind) {
    case 'connected':
      return 'success';
    case 'pairing':
    case 'checking':
      return 'warning';
    case 'incompatible':
    case 'error':
      return 'danger';
    default:
      return 'neutral';
  }
}

function routeContextLabel(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return 'Research Home';
    case 'library':
      return 'Notebook Library';
    case 'global-settings':
      return 'Settings';
    case 'notebook':
      return 'Notebook';
    case 'notebook-settings':
      return 'Notebook Settings';
  }
}

export function SigmathShell({
  route,
  theme,
  themeNotice,
  activeNotebook,
  notebooks,
  dirty,
  busy,
  inspectorOpen,
  inspectorPanelId,
  missingParentCount,
  agentState,
  cloudState,
  onNavigate,
  onSelectNotebook,
  onCreateNotebook,
  onRenameNotebook,
  onToggleTheme,
  onToggleInspector,
  onOpenAgent,
  onOpenBackup,
  onOpenCloud,
  onOpenHelp,
  onSignOutCloud,
  children,
}: SigmathShellProps) {
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(MOBILE_MEDIA_QUERY).matches : false,
  );
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches);
      if (!event.matches) {
        setMobileDrawerOpen(false);
      }
    };
    setIsMobile(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  // Manage mobile drawer keyboard Escape and focus entry/restoration cleanly.
  useEffect(() => {
    if (!isMobile || !mobileDrawerOpen) return;
    mobileCloseRef.current?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        // Don't hijack Escape when a top-layer native <dialog> is currently open.
        if (document.querySelector('dialog[open]')) return;
        event.preventDefault();
        setMobileDrawerOpen(false);
        requestAnimationFrame(() => sidebarToggleRef.current?.focus());
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isMobile, mobileDrawerOpen]);

  const sidebarContext = getSidebarContext(route);
  const inNotebookContext =
    sidebarContext === 'notebook' &&
    activeNotebook !== null &&
    (route.kind === 'notebook' || route.kind === 'notebook-settings') &&
    activeNotebook.id === route.notebookId;

  const sidebarVisible = isMobile ? mobileDrawerOpen : desktopSidebarOpen;
  const isSignedIn = cloudState.kind === 'authenticated';
  const isSigningOut = cloudState.kind === 'signing_out';

  function closeMobileDrawer(restoreFocus = false) {
    if (!isMobile) return;
    setMobileDrawerOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => sidebarToggleRef.current?.focus());
    }
  }

  function handleNavAction(action: () => void) {
    closeMobileDrawer(false);
    action();
  }

  function toggleSidebar() {
    if (isMobile) {
      setMobileDrawerOpen((prev) => !prev);
    } else {
      setDesktopSidebarOpen((prev) => !prev);
    }
  }

  const sidebarContent = (
    <div className="sig-sidebar-inner">
      {isMobile && (
        <div className="sig-drawer-header">
          <div className="sig-drawer-brand">
            <SigmathBrandMark size={20} decorative />
            <span>Sigmath Notebook</span>
          </div>
          <button
            ref={mobileCloseRef}
            type="button"
            className="sig-icon-btn"
            aria-label="Close navigation menu"
            onClick={() => closeMobileDrawer(true)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <nav
        className="sig-sidebar-nav"
        aria-label="Application navigation"
        data-sidebar-context={sidebarContext}
      >
        {sidebarContext === 'global' ? (
          <>
            <div className="sig-nav-group">
              <div className="sig-nav-group-label">Primary</div>
              <button
                type="button"
                className="sig-nav-item"
                aria-current={route.kind === 'home' ? 'page' : undefined}
                onClick={() => handleNavAction(() => onNavigate({ kind: 'home' }))}
              >
                <Home size={15} className="sig-nav-icon" aria-hidden="true" />
                <span className="sig-nav-label">Home</span>
              </button>
              <button
                type="button"
                className="sig-nav-item"
                aria-current={route.kind === 'library' ? 'page' : undefined}
                onClick={() => handleNavAction(() => onNavigate({ kind: 'library' }))}
              >
                <Library size={15} className="sig-nav-icon" aria-hidden="true" />
                <span className="sig-nav-label">Notebook Library</span>
                <span className="sig-nav-count" aria-label={`${notebooks.length} local notebooks`}>
                  {notebooks.length}
                </span>
              </button>
              <button
                type="button"
                className="sig-nav-item"
                aria-haspopup="dialog"
                onClick={() => handleNavAction(() => onOpenCloud('notebooks'))}
              >
                <Cloud size={15} className="sig-nav-icon" aria-hidden="true" />
                <span className="sig-nav-label">Cloud Notebooks</span>
              </button>
            </div>

            <div className="sig-nav-group">
              <div className="sig-nav-group-label">Tools</div>
              <button
                type="button"
                className="sig-nav-item"
                aria-haspopup="dialog"
                aria-label={`Local agent · ${agentState.kind}`}
                onClick={() => handleNavAction(onOpenAgent)}
              >
                <Cpu size={15} className="sig-nav-icon" aria-hidden="true" />
                <span className="sig-nav-label">Local Agent</span>
                <StatusDot tone={agentDotTone(agentState)} />
              </button>
              <button
                type="button"
                className="sig-nav-item"
                aria-haspopup="dialog"
                aria-label="Backup and import"
                onClick={() => handleNavAction(onOpenBackup)}
              >
                <Archive size={15} className="sig-nav-icon" aria-hidden="true" />
                <span className="sig-nav-label">Backup &amp; Import</span>
              </button>
            </div>

            <div className="sig-nav-group">
              <div className="sig-nav-group-label">Application</div>
              <button
                type="button"
                className="sig-nav-item"
                aria-current={route.kind === 'global-settings' ? 'page' : undefined}
                onClick={() => handleNavAction(() => onNavigate({ kind: 'global-settings' }))}
              >
                <Settings size={15} className="sig-nav-icon" aria-hidden="true" />
                <span className="sig-nav-label">Settings</span>
              </button>
              {onOpenHelp && (
                <button
                  type="button"
                  className="sig-nav-item"
                  aria-haspopup="dialog"
                  onClick={() => handleNavAction(onOpenHelp)}
                >
                  <HelpCircle size={15} className="sig-nav-icon" aria-hidden="true" />
                  <span className="sig-nav-label">Help &amp; About</span>
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="sig-nav-group">
              <div className="sig-nav-group-label">Navigation</div>
              <button
                type="button"
                className="sig-nav-item sig-nav-back-home"
                onClick={() => handleNavAction(() => onNavigate({ kind: 'home' }))}
              >
                <ArrowLeft size={15} className="sig-nav-icon" aria-hidden="true" />
                <span className="sig-nav-label">Back to Home</span>
              </button>
            </div>

            {inNotebookContext && activeNotebook && (
              <div className="sig-nav-group" role="group" aria-label="Notebook context">
                <div className="sig-nav-group-label">Notebook</div>
                <button
                  type="button"
                  className="sig-nav-item"
                  aria-current={route.kind === 'notebook' ? 'page' : undefined}
                  onClick={() =>
                    handleNavAction(() =>
                      onNavigate({ kind: 'notebook', notebookId: activeNotebook.id }),
                    )
                  }
                >
                  <FileCode2 size={15} className="sig-nav-icon" aria-hidden="true" />
                  <span className="sig-nav-label">Document Editor</span>
                </button>
                <button
                  type="button"
                  className={`sig-nav-item ${inspectorOpen ? 'is-toggled' : ''}`}
                  aria-expanded={inspectorOpen}
                  aria-controls={inspectorPanelId}
                  onClick={() => handleNavAction(onToggleInspector)}
                >
                  <GitBranch size={15} className="sig-nav-icon" aria-hidden="true" />
                  <span className="sig-nav-label">Inspector</span>
                  {missingParentCount > 0 && (
                    <Badge tone="warning" className="sig-nav-badge">
                      {missingParentCount}
                    </Badge>
                  )}
                </button>
                <button
                  type="button"
                  className="sig-nav-item"
                  aria-current={route.kind === 'notebook-settings' ? 'page' : undefined}
                  onClick={() =>
                    handleNavAction(() =>
                      onNavigate({ kind: 'notebook-settings', notebookId: activeNotebook.id }),
                    )
                  }
                >
                  <SlidersHorizontal size={15} className="sig-nav-icon" aria-hidden="true" />
                  <span className="sig-nav-label">Notebook Settings</span>
                </button>
              </div>
            )}
          </>
        )}
      </nav>

      <div className="sig-sidebar-footer" aria-label="Account controls">
        <button
          type="button"
          className="sig-account-card"
          aria-haspopup="dialog"
          aria-label={cloudAccountAriaLabel(cloudState)}
          onClick={() => handleNavAction(() => onOpenCloud('account'))}
        >
          {isSignedIn ? (
            <Avatar
              name={cloudState.user.displayName}
              email={cloudState.user.email}
              src={cloudState.user.avatarUrl}
            />
          ) : (
            <span className="sig-account-guest-avatar" aria-hidden="true">
              <User size={14} />
            </span>
          )}
          <span className="sig-account-copy">
            <strong className="sig-account-name">
              {isSignedIn
                ? (cloudState.user.displayName ?? cloudState.user.email ?? 'Google account')
                : 'Local guest'}
            </strong>
            <small className="sig-account-sub">
              {isSignedIn
                ? 'Signed in with Google'
                : cloudState.kind === 'checking' || cloudState.kind === 'authenticating'
                  ? 'Checking cloud…'
                  : cloudState.kind === 'unavailable' || cloudState.kind === 'storage_error'
                    ? 'Cloud unavailable'
                    : 'Sign in with Google'}
            </small>
          </span>
        </button>

        {isSignedIn && (
          <button
            type="button"
            className="sig-sidebar-signout"
            disabled={isSigningOut}
            onClick={() => handleNavAction(onSignOutCloud)}
          >
            <LogOut size={14} aria-hidden="true" />
            <span>{isSigningOut ? 'Signing out…' : 'Sign out'}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div
      className={`sig-shell ${!isMobile && !desktopSidebarOpen ? 'is-sidebar-collapsed' : ''}`}
    >
      <header className="sig-navbar">
        <div className="sig-navbar-left">
          <button
            ref={sidebarToggleRef}
            type="button"
            className="sig-icon-btn sig-sidebar-toggle"
            aria-label={sidebarVisible ? 'Hide navigation sidebar' : 'Show navigation sidebar'}
            aria-expanded={sidebarVisible}
            aria-controls="sigmath-sidebar"
            onClick={toggleSidebar}
          >
            <Menu size={16} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="sig-brand-link"
            aria-label="Sigmath Notebook — Research Home"
            onClick={() => onNavigate({ kind: 'home' })}
          >
            <SigmathBrandMark size={22} decorative />
            <span className="sig-brand-name">Sigmath Notebook</span>
          </button>

          <span className="sig-breadcrumb-sep" aria-hidden="true">
            /
          </span>

          {inNotebookContext && activeNotebook ? (
            <NotebookPicker
              activeNotebook={activeNotebook}
              notebooks={notebooks}
              dirty={dirty}
              busy={busy}
              onSelectNotebook={onSelectNotebook}
              onCreateNotebook={onCreateNotebook}
              onRenameNotebook={onRenameNotebook}
              onOpenLibrary={() => onNavigate({ kind: 'library' })}
              onOpenCloudNotebooks={() => onOpenCloud('notebooks')}
            />
          ) : (
            <span className="sig-context-crumb">
              {route.kind === 'home' ? (
                <BookOpen size={13} className="sig-context-crumb-icon" aria-hidden="true" />
              ) : null}
              <span>{routeContextLabel(route)}</span>
            </span>
          )}
        </div>

        <div className="sig-navbar-right">
          {themeNotice && (
            <span role="status" className="sig-navbar-notice" title={themeNotice}>
              {themeNotice}
            </span>
          )}

          {inNotebookContext && (
            <button
              type="button"
              className={`sig-navbar-btn ${inspectorOpen ? 'is-active' : ''}`}
              aria-label="Toggle dependency inspector"
              aria-expanded={inspectorOpen}
              aria-controls={inspectorPanelId}
              onClick={onToggleInspector}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span className="sig-navbar-btn-label">Inspector</span>
              {missingParentCount > 0 && (
                <span className="sig-navbar-pill-warn" aria-hidden="true">
                  {missingParentCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            className="sig-navbar-btn sig-theme-btn"
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
            onClick={onToggleTheme}
          >
            {theme === 'light' ? (
              <Moon size={14} aria-hidden="true" />
            ) : (
              <Sun size={14} aria-hidden="true" />
            )}
            <span className="sig-navbar-btn-label">
              {theme === 'light' ? 'Dark' : 'Light'}
            </span>
          </button>
        </div>
      </header>

      <div className="sig-body">
        {!isMobile && desktopSidebarOpen && (
          <aside id="sigmath-sidebar" className="sig-sidebar" aria-label="Primary sidebar">
            {sidebarContent}
          </aside>
        )}

        {isMobile && mobileDrawerOpen && (
          <div className="sig-drawer-layer">
            <div
              className="sig-drawer-backdrop"
              aria-hidden="true"
              onClick={() => closeMobileDrawer(true)}
            />
            <aside
              id="sigmath-sidebar"
              role="dialog"
              aria-modal="true"
              aria-label="Application navigation"
              className="sig-sidebar sig-sidebar-drawer"
            >
              {sidebarContent}
            </aside>
          </div>
        )}

        <main className="sig-main">{children}</main>
      </div>
    </div>
  );
}
