import {
  Archive,
  ArrowRight,
  BookOpen,
  Clock,
  Cloud,
  Cpu,
  FileText,
  FolderOpen,
  HardDrive,
  HelpCircle,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { AlertBanner, Badge, Button, EmptyState } from '../components/ui';
import type { EditableNotebook } from '../storage';
import type { CloudAccountState } from './cloudAccountClient';
import type { CloudDialogTab } from './CloudAccountControls';

export interface ResearchHomeViewProps {
  readonly mode: 'home' | 'library';
  readonly notebooks: readonly EditableNotebook[];
  readonly activeNotebook: EditableNotebook | null;
  readonly hasUnsavedWork: boolean;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string;
  readonly invalidCount: number;
  readonly cloudState: CloudAccountState;
  readonly onCreateNotebook: () => Promise<void>;
  readonly onCreateDemoNotebook?: () => Promise<void>;
  readonly onOpenNotebook: (id: string) => void;
  readonly onResumeActiveNotebook: () => void;
  readonly onOpenLibrary: () => void;
  readonly onOpenAgent?: () => void;
  readonly onOpenBackup: () => void;
  readonly onOpenCloud: (tab: CloudDialogTab) => void;
  readonly onOpenHelp?: () => void;
  readonly onRefresh: () => void;
}

type SortMode = 'updated' | 'title';

function formatUpdatedMetadata(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return 'Unknown date';
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function cloudStatusSummary(cloudState: CloudAccountState): {
  readonly badge: string;
  readonly tone: 'neutral' | 'success' | 'warning' | 'danger';
  readonly description: string;
  readonly actionLabel: string;
  readonly actionTab: CloudDialogTab;
} {
  switch (cloudState.kind) {
    case 'authenticated':
      return {
        badge: 'Signed in',
        tone: 'success',
        description: `Signed in as ${cloudState.user.displayName ?? cloudState.user.email ?? 'Google account'}. Cloud notebook records are managed separately; local notebooks stay on this device.`,
        actionLabel: 'Open Cloud Notebooks',
        actionTab: 'notebooks',
      };
    case 'checking':
    case 'authenticating':
    case 'signing_out':
      return {
        badge: 'Checking',
        tone: 'warning',
        description:
          'Checking optional cloud account status. Your local notebooks remain available offline.',
        actionLabel: 'Open Cloud Account',
        actionTab: 'account',
      };
    case 'unavailable':
    case 'storage_error':
      return {
        badge: 'Offline / unavailable',
        tone: 'warning',
        description:
          'Cloud services are currently unavailable. Local editing, search, and backups continue normally on this device.',
        actionLabel: 'Open Cloud Account',
        actionTab: 'account',
      };
    case 'unconfigured':
    case 'signed_out':
    case 'guest':
      return {
        badge: 'Local guest',
        tone: 'neutral',
        description:
          'Your notebooks are stored privately in this browser and work offline. Sign in with Google only if you want optional cloud notebook records.',
        actionLabel: 'Open Cloud Account',
        actionTab: 'account',
      };
  }
}

export function ResearchHomeView({
  mode,
  notebooks,
  activeNotebook,
  hasUnsavedWork,
  loading,
  busy,
  error,
  invalidCount,
  cloudState,
  onCreateNotebook,
  onCreateDemoNotebook,
  onOpenNotebook,
  onResumeActiveNotebook,
  onOpenLibrary,
  onOpenAgent,
  onOpenBackup,
  onOpenCloud,
  onOpenHelp,
  onRefresh,
}: ResearchHomeViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('updated');

  // Reflect live unsaved active notebook metadata cleanly in the list without mutating storage.
  const mergedNotebooks = useMemo(() => {
    const list = notebooks.map((item) =>
      activeNotebook && item.id === activeNotebook.id ? activeNotebook : item,
    );
    if (activeNotebook && !list.some((item) => item.id === activeNotebook.id)) {
      list.unshift(activeNotebook);
    }
    return list;
  }, [notebooks, activeNotebook]);

  const filteredNotebooks = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    const matched = needle
      ? mergedNotebooks.filter((item) => item.title.toLowerCase().includes(needle))
      : mergedNotebooks;
    if (sortMode === 'title') {
      return [...matched].sort((a, b) => a.title.localeCompare(b.title));
    }
    return [...matched].sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
  }, [mergedNotebooks, searchQuery, sortMode]);

  const isSearching = searchQuery.trim().length > 0;
  const visibleNotebooks =
    mode === 'home' && !isSearching ? filteredNotebooks.slice(0, 6) : filteredNotebooks;
  const cloudOverview = cloudStatusSummary(cloudState);

  return (
    <div className="sig-page sig-home" data-view={mode}>
      {activeNotebook && hasUnsavedWork && (
        <section className="sig-resume-banner" aria-label="Unsaved notebook in progress">
          <div className="sig-resume-copy">
            <Badge tone="warning">Unsaved local draft</Badge>
            <span>
              <strong>{activeNotebook.title || 'Untitled notebook'}</strong> still has unsaved local
              changes ready to resume.
            </span>
          </div>
          <Button size="sm" variant="primary" onClick={onResumeActiveNotebook}>
            <span>Resume notebook</span>
            <ArrowRight size={13} aria-hidden="true" />
          </Button>
        </section>
      )}

      <header className="sig-home-header">
        <div className="sig-home-header-copy">
          <p className="sig-eyebrow">
            <HardDrive size={13} aria-hidden="true" />
            <span>Local-first research workspace</span>
          </p>
          <h1 className="sig-page-title">
            {mode === 'home' ? 'Research Home' : 'Notebook Library'}
          </h1>
          <p className="sig-page-subtitle">
            {mode === 'home'
              ? 'Markdown + LaTeX, interactive Cartesian 2D plots, Python 3, and Lean 4 stored privately on this device.'
              : `${mergedNotebooks.length} local ${mergedNotebooks.length === 1 ? 'notebook' : 'notebooks'} stored in this browser.`}
          </p>
        </div>

        <div className="sig-home-primary-actions">
          <Button
            variant="primary"
            disabled={busy || loading}
            onClick={() => void onCreateNotebook()}
          >
            <Plus size={15} aria-hidden="true" />
            <span>New notebook</span>
          </Button>
          {onCreateDemoNotebook && (
            <Button
              variant="secondary"
              disabled={busy || loading}
              data-testid="create-demo-notebook-btn"
              onClick={() => void onCreateDemoNotebook()}
            >
              <Sparkles size={15} aria-hidden="true" />
              <span>Create demo notebook</span>
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onOpenBackup}>
            <Archive size={15} aria-hidden="true" />
            <span>Import backup</span>
          </Button>
          {mode === 'home' && mergedNotebooks.length > 0 && (
            <Button variant="ghost" onClick={onOpenLibrary}>
              <FolderOpen size={15} aria-hidden="true" />
              <span>View all ({mergedNotebooks.length})</span>
            </Button>
          )}
        </div>
      </header>

      {(error || invalidCount > 0) && (
        <div className="sig-alerts">
          {error && (
            <AlertBanner tone="error" role="alert">
              <div className="sig-alert-row">
                <span>{error}</span>
                <Button size="sm" variant="secondary" disabled={busy} onClick={onRefresh}>
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>Refresh saved list</span>
                </Button>
              </div>
            </AlertBanner>
          )}
          {invalidCount > 0 && (
            <AlertBanner tone="warning" role="alert">
              {invalidCount} unsupported or malformed local{' '}
              {invalidCount === 1 ? 'record was' : 'records were'} left untouched and hidden.
            </AlertBanner>
          )}
        </div>
      )}

      {mode === 'home' && (
        <section
          className="sig-getting-started-card"
          aria-labelledby="sig-getting-started-heading"
          data-testid="home-getting-started-card"
        >
          <div className="sig-getting-started-head">
            <div>
              <h2 id="sig-getting-started-heading" className="sig-getting-started-title">
                Getting started with Sigmath
              </h2>
              <p className="sig-getting-started-body">
                Markdown + LaTeX and Cartesian 2D plots work offline right away. For optional local
                Python 3 and core Lean 4 checking on Windows x64, use{' '}
                <strong>Sigmath Host Manager</strong> and <strong>Setup Runtimes...</strong>
              </p>
            </div>
            <Badge tone="neutral">Manual execution</Badge>
          </div>
          <div className="sig-getting-started-actions">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || loading}
              onClick={() => void onCreateNotebook()}
            >
              <Plus size={13} aria-hidden="true" />
              <span>Start blank notebook</span>
            </Button>
            {onCreateDemoNotebook && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || loading}
                onClick={() => void onCreateDemoNotebook()}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>Try four-cell demo</span>
              </Button>
            )}
            {onOpenAgent && (
              <Button size="sm" variant="secondary" onClick={onOpenAgent}>
                <Cpu size={13} aria-hidden="true" />
                <span>Local runtime setup</span>
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={busy} onClick={onOpenBackup}>
              <Archive size={13} aria-hidden="true" />
              <span>Open Backup &amp; Import</span>
            </Button>
            {onOpenHelp && (
              <Button size="sm" variant="ghost" onClick={onOpenHelp}>
                <HelpCircle size={13} aria-hidden="true" />
                <span>Help &amp; Documentation</span>
              </Button>
            )}
          </div>
        </section>
      )}

      <section className="sig-library-section" aria-labelledby="sig-library-heading">
        <div className="sig-section-toolbar">
          <div className="sig-section-heading-group">
            <h2 id="sig-library-heading" className="sig-section-title">
              {isSearching
                ? `Search results (${filteredNotebooks.length})`
                : mode === 'home'
                  ? 'Recent notebooks'
                  : 'All local notebooks'}
            </h2>
            <span className="sig-section-count">
              {mergedNotebooks.length} total
            </span>
          </div>

          <div className="sig-section-controls">
            <div className="sig-search-box">
              <Search size={14} className="sig-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="ds-input sig-search-input"
                aria-label="Search local notebooks"
                placeholder="Search local notebooks…"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>

            {mode === 'library' && (
              <div className="sig-sort-group" role="group" aria-label="Sort notebooks">
                <button
                  type="button"
                  className={`sig-sort-btn ${sortMode === 'updated' ? 'is-active' : ''}`}
                  aria-pressed={sortMode === 'updated'}
                  onClick={() => setSortMode('updated')}
                >
                  Recent
                </button>
                <button
                  type="button"
                  className={`sig-sort-btn ${sortMode === 'title' ? 'is-active' : ''}`}
                  aria-pressed={sortMode === 'title'}
                  onClick={() => setSortMode('title')}
                >
                  A–Z
                </button>
              </div>
            )}
          </div>
        </div>

        {loading ? (
          <div className="sig-state-card" role="status">
            Opening local notebook library…
          </div>
        ) : mergedNotebooks.length === 0 ? (
          <EmptyState
            icon={<BookOpen size={20} aria-hidden="true" />}
            title="No local notebooks yet"
            description="Create a blank notebook, start with the four-cell Sum of Squares mathematical demo, or import a Backup v2/v3 JSON file."
            action={
              <div className="sig-empty-actions">
                <Button variant="primary" disabled={busy} onClick={() => void onCreateNotebook()}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Create notebook</span>
                </Button>
                {onCreateDemoNotebook && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    data-testid="empty-create-demo-notebook-btn"
                    onClick={() => void onCreateDemoNotebook()}
                  >
                    <Sparkles size={14} aria-hidden="true" />
                    <span>Create demo notebook</span>
                  </Button>
                )}
                <Button variant="secondary" disabled={busy} onClick={onOpenBackup}>
                  <Archive size={14} aria-hidden="true" />
                  <span>Import backup</span>
                </Button>
              </div>
            }
          />
        ) : visibleNotebooks.length === 0 ? (
          <EmptyState
            icon={<Search size={20} aria-hidden="true" />}
            title="No matching notebooks"
            description={`No local notebook title matches "${searchQuery.trim()}".`}
            action={
              <Button size="sm" variant="secondary" onClick={() => setSearchQuery('')}>
                Clear search
              </Button>
            }
          />
        ) : (
          <div className="sig-notebook-table-wrap">
            <ul className="sig-notebook-list" aria-label="Local notebooks">
              {visibleNotebooks.map((item) => {
                const isActive = activeNotebook?.id === item.id;
                const isActiveDirty = isActive && hasUnsavedWork;
                return (
                  <li key={item.id} className="sig-notebook-row">
                    <button
                      type="button"
                      className={`sig-notebook-row-btn ${isActive ? 'is-active' : ''}`}
                      disabled={busy}
                      onClick={() => onOpenNotebook(item.id)}
                    >
                      <span className="sig-notebook-row-icon" aria-hidden="true">
                        <FileText size={16} />
                      </span>
                      <span className="sig-notebook-row-main">
                        <span className="sig-notebook-row-title-line">
                          <strong className="sig-notebook-row-title">{item.title}</strong>
                          <Badge tone="neutral">Local</Badge>
                          {isActiveDirty && <Badge tone="warning">Unsaved draft</Badge>}
                        </span>
                        <span className="sig-notebook-row-meta">
                          <span>
                            {item.cells.length} {item.cells.length === 1 ? 'cell' : 'cells'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="sig-notebook-row-time">
                            <Clock size={12} aria-hidden="true" />
                            <span>Updated {formatUpdatedMetadata(item.updated)}</span>
                          </span>
                        </span>
                      </span>
                      <span className="sig-notebook-row-open" aria-hidden="true">
                        <span>{isActiveDirty ? 'Resume' : 'Open'}</span>
                        <ArrowRight size={14} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {mode === 'home' && !isSearching && filteredNotebooks.length > 6 && (
              <div className="sig-library-footer">
                <Button size="sm" variant="secondary" onClick={onOpenLibrary}>
                  <span>View all {filteredNotebooks.length} notebooks in Library</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
        )}
      </section>

      {mode === 'home' && (
        <section
          className="sig-overview-grid"
          aria-label="Storage and optional cloud account overview"
        >
          <div className="sig-overview-card">
            <div className="sig-overview-head">
              <div className="sig-overview-title-row">
                <HardDrive size={15} aria-hidden="true" />
                <h3>Stored locally on this device</h3>
              </div>
              <Badge tone="neutral">Offline-ready</Badge>
            </div>
            <p className="sig-overview-body">
              Notebooks, LaTeX math, and cell dependencies are saved privately in IndexedDB on this
              browser. Use Backup &amp; Import to export portable JSON copies anytime.
            </p>
            <div className="sig-overview-actions">
              <Button size="sm" variant="secondary" onClick={onOpenBackup}>
                Backup &amp; Import
              </Button>
            </div>
          </div>

          <div className="sig-overview-card">
            <div className="sig-overview-head">
              <div className="sig-overview-title-row">
                <Cloud size={15} aria-hidden="true" />
                <h3>Optional Google cloud account</h3>
              </div>
              <Badge tone={cloudOverview.tone}>{cloudOverview.badge}</Badge>
            </div>
            <p className="sig-overview-body">{cloudOverview.description}</p>
            <div className="sig-overview-actions">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onOpenCloud(cloudOverview.actionTab)}
              >
                {cloudOverview.actionLabel}
              </Button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
