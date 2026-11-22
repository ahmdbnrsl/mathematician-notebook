import { ArrowLeft, CloudOff, GitBranch, HardDrive, Pencil } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { AlertBanner, Badge, Button } from '../components/ui';
import type { Notebook } from '../storage';
import {
  validateLocalNotebookTitle,
  type RenameNotebookResult,
} from './useNotebookController';

export interface NotebookSettingsViewProps {
  readonly notebook: Notebook;
  readonly dirty: boolean;
  readonly hasUnsavedWork: boolean;
  readonly busy: boolean;
  readonly saveError: string;
  readonly missingParentCount: number;
  readonly onRenameNotebook: (nextTitle: string) => Promise<RenameNotebookResult>;
  readonly onBackToEditor: () => void;
  readonly onOpenInspector: () => void;
}

function formatFullTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function NotebookSettingsView({
  notebook,
  dirty,
  hasUnsavedWork,
  busy,
  saveError,
  missingParentCount,
  onRenameNotebook,
  onBackToEditor,
  onOpenInspector,
}: NotebookSettingsViewProps) {
  const titleInputId = useId();
  const [titleDraft, setTitleDraft] = useState(notebook.title);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: 'success' | 'error';
    readonly message: string;
  } | null>(null);

  // Sync draft strictly when switching to a different notebook ID or after an external save updates title.
  useEffect(() => {
    setTitleDraft(notebook.title);
    setFeedback(null);
  }, [notebook.id, notebook.title]);

  async function handleSubmitRename() {
    if (saving || busy) return;
    const validated = validateLocalNotebookTitle(titleDraft);
    if (!validated.ok) {
      setFeedback({ tone: 'error', message: validated.error });
      return;
    }
    setSaving(true);
    setFeedback(null);
    const outcome = await onRenameNotebook(validated.title);
    setSaving(false);
    if (!outcome.ok) {
      setFeedback({ tone: 'error', message: outcome.error });
      return;
    }
    setTitleDraft(outcome.saved.title);
    setFeedback({ tone: 'success', message: 'Notebook title saved locally.' });
  }

  return (
    <div
      className="sig-page sig-settings"
      data-view="notebook-settings"
      data-notebook-id={notebook.id}
    >
      <header className="sig-settings-header">
        <div className="sig-settings-breadcrumb-row">
          <Button size="sm" variant="ghost" onClick={onBackToEditor}>
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Back to editor</span>
          </Button>
          <Badge tone="neutral">Notebook-scoped</Badge>
        </div>
        <h1 className="sig-page-title">Notebook Settings</h1>
        <p className="sig-page-subtitle">
          Identity, local storage metadata, and dependency diagnostics for{' '}
          <strong>{notebook.title}</strong>.
        </p>
      </header>

      <div className="sig-settings-stack">
        <section className="sig-settings-card" aria-labelledby="nb-settings-identity-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="nb-settings-identity-heading">Notebook Title</h2>
              <p>
                Update this notebook&apos;s local title in browser IndexedDB without altering cell
                contents, notebook identity, or separate cloud metadata.
              </p>
            </div>
            <Badge tone={hasUnsavedWork || dirty ? 'warning' : 'success'}>
              {hasUnsavedWork || dirty ? 'Unsaved local changes' : 'Saved locally'}
            </Badge>
          </div>

          <form
            className="sig-rename-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmitRename();
            }}
          >
            <label htmlFor={titleInputId} className="sig-field-label">
              Notebook title
            </label>
            <div className="sig-rename-form-row">
              <input
                id={titleInputId}
                type="text"
                className="ds-input sig-rename-input"
                value={titleDraft}
                maxLength={220}
                disabled={saving || busy}
                onChange={(event) => {
                  setTitleDraft(event.target.value);
                  if (feedback) setFeedback(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setTitleDraft(notebook.title);
                    setFeedback(null);
                  }
                }}
              />
              <Button type="submit" variant="primary" disabled={saving || busy}>
                <Pencil size={14} aria-hidden="true" />
                <span>{saving ? 'Saving…' : 'Save title'}</span>
              </Button>
            </div>

            {feedback && (
              <AlertBanner
                tone={feedback.tone}
                role={feedback.tone === 'error' ? 'alert' : 'status'}
              >
                {feedback.message}
              </AlertBanner>
            )}
            {saveError && !feedback && (
              <AlertBanner tone="error" role="alert">
                {saveError}
              </AlertBanner>
            )}
          </form>
        </section>

        <section className="sig-settings-card" aria-labelledby="nb-settings-metadata-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="nb-settings-metadata-heading">Local Storage Details</h2>
              <p>Read-only storage metadata for this local notebook record.</p>
            </div>
            <Badge tone="neutral">
              <HardDrive size={12} aria-hidden="true" />
              <span>Local IndexedDB</span>
            </Badge>
          </div>

          <dl className="sig-meta-grid">
            <div className="sig-meta-item">
              <dt>Notebook ID</dt>
              <dd className="sig-mono" data-testid="notebook-settings-id">
                {notebook.id}
              </dd>
            </div>
            <div className="sig-meta-item">
              <dt>Cells</dt>
              <dd>{notebook.cells.length}</dd>
            </div>
            <div className="sig-meta-item">
              <dt>Dependency edges</dt>
              <dd>{notebook.edges.length}</dd>
            </div>
            <div className="sig-meta-item">
              <dt>Local revision</dt>
              <dd className="sig-mono">v{notebook.revision}</dd>
            </div>
            <div className="sig-meta-item">
              <dt>Last updated</dt>
              <dd>{formatFullTimestamp(notebook.updated)}</dd>
            </div>
            <div className="sig-meta-item">
              <dt>Save status</dt>
              <dd>{hasUnsavedWork || dirty ? 'Unsaved local changes' : 'Saved locally'}</dd>
            </div>
          </dl>
        </section>

        <section className="sig-settings-card" aria-labelledby="nb-settings-inspector-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="nb-settings-inspector-heading">Dependencies &amp; Readiness</h2>
              <p>
                Inspect directed data dependencies, conceptual references, and missing-parent
                diagnostics for this notebook.
              </p>
            </div>
            {missingParentCount > 0 ? (
              <Badge tone="warning">
                {missingParentCount} missing {missingParentCount === 1 ? 'parent' : 'parents'}
              </Badge>
            ) : (
              <Badge tone="neutral">Graph intact</Badge>
            )}
          </div>
          <div className="sig-settings-actions">
            <Button variant="secondary" onClick={onOpenInspector}>
              <GitBranch size={14} aria-hidden="true" />
              <span>Open Dependency Inspector</span>
            </Button>
          </div>
        </section>

        <section className="sig-settings-card" aria-labelledby="nb-settings-cloud-heading">
          <div className="sig-settings-card-head">
            <div>
              <h2 id="nb-settings-cloud-heading">Cloud Synchronization</h2>
              <p>
                This notebook is stored locally on this device only. Client-side cloud document
                synchronization is not enabled yet and local notebooks are never uploaded
                automatically.
              </p>
            </div>
            <Badge tone="neutral">
              <CloudOff size={12} aria-hidden="true" />
              <span>Local-only (unlinked)</span>
            </Badge>
          </div>
        </section>
      </div>
    </div>
  );
}
