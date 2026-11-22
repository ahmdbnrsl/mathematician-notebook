import React, { useEffect, useRef } from 'react';
import type { NotebookWorkspaceProps } from '../contracts/notebook-view';

export function NotebookWorkspace({
  applicationActions,
  embedded = false,
  theme,
  themeNotice,
  items,
  note,
  dirty,
  busy,
  loading,
  error,
  invalid,
  previews,
  active,
  sidebar,
  state,
  toggleTheme,
  toggleSidebar,
  newNote,
  select,
  persist,
  refresh,
  rename,
  updateSource,
  insert,
  remove,
  mode,
  previewAll,
  activate,
  renderMarkdown,
}: NotebookWorkspaceProps) {
  const isSimulatedNotice = Boolean(themeNotice && /simulation|fixture/i.test(themeNotice));
  const isBusy = busy || loading;
  const previousIdsBeforeInsertRef = useRef<Set<string> | null>(null);
  const pendingEditFocusIdRef = useRef<string | null>(null);
  const pendingPreviewFocusIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!note) {
      previousIdsBeforeInsertRef.current = null;
      pendingEditFocusIdRef.current = null;
      pendingPreviewFocusIdRef.current = null;
      return;
    }

    if (previousIdsBeforeInsertRef.current) {
      const prevIds = previousIdsBeforeInsertRef.current;
      previousIdsBeforeInsertRef.current = null;
      const insertedCell = note.cells.find((cell) => !prevIds.has(cell.id));
      if (insertedCell) {
        activate(insertedCell.id);
        const textarea = document.getElementById(
          `source-${insertedCell.id}`,
        ) as HTMLTextAreaElement | null;
        textarea?.focus();
        textarea?.scrollIntoView({ block: 'nearest' });
      }
    }

    if (pendingEditFocusIdRef.current) {
      const targetId = pendingEditFocusIdRef.current;
      pendingEditFocusIdRef.current = null;
      if (!previews.has(targetId)) {
        const textarea = document.getElementById(
          `source-${targetId}`,
        ) as HTMLTextAreaElement | null;
        textarea?.focus();
        textarea?.scrollIntoView({ block: 'nearest' });
      }
    }

    if (pendingPreviewFocusIdRef.current) {
      const targetId = pendingPreviewFocusIdRef.current;
      pendingPreviewFocusIdRef.current = null;
      if (previews.has(targetId)) {
        const previewEl = document.getElementById(`preview-${targetId}`);
        previewEl?.focus();
      }
    }
  }, [note, previews, activate]);

  function closePreviousEditorIfSwitching(nextId: string) {
    if (active && active !== nextId && !previews.has(active)) {
      mode(active, true);
    }
  }

  function handleSelectCell(id: string) {
    if (active !== id) {
      closePreviousEditorIfSwitching(id);
      activate(id);
    }
  }

  function handleInsert(at: number) {
    if (active && !previews.has(active)) {
      mode(active, true);
    }
    if (note) {
      previousIdsBeforeInsertRef.current = new Set(note.cells.map((cell) => cell.id));
    }
    insert(at);
  }

  function handleEnterEdit(id: string) {
    if (busy) return;
    closePreviousEditorIfSwitching(id);
    pendingEditFocusIdRef.current = id;
    activate(id);
    mode(id, false);
  }

  function handleFinishEdit(id: string, restorePreviewFocus: boolean) {
    if (busy) return;
    if (restorePreviewFocus) {
      pendingPreviewFocusIdRef.current = id;
    }
    activate(id);
    mode(id, true);
  }

  function handleWorkspaceMouseDown(e: React.MouseEvent<HTMLElement>) {
    if (busy || !active || previews.has(active)) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(
        '.cell, .insertion, .document-header, .document-alerts, .blank-notebook, .welcome',
      )
    ) {
      return;
    }
    mode(active, true);
  }

  const documentContent = (
    <>
      <div className="document-header">
        <div className={`document-header-inner ${note ? '' : 'is-empty-selection'}`}>
          <div className="title-row">
            {note ? (
              <input
                aria-label="Notebook title"
                title="Click to rename notebook"
                className="title"
                disabled={busy}
                value={note.title}
                placeholder="Untitled notebook"
                onChange={(e) => rename(e.target.value)}
              />
            ) : (
              <h1>Research workspace</h1>
            )}
            <div className="document-actions">
              <span
                role="status"
                className={`save-state ${dirty ? 'dirty' : ''} ${error ? 'failed' : ''} ${
                  busy ? 'is-busy' : ''
                }`}
              >
                <span className="save-icon" aria-hidden="true">
                  {busy ? '◌' : error ? '!' : dirty ? '●' : '✓'}
                </span>{' '}
                {state}
              </span>
              {note && note.cells.length > 0 && (
                <button
                  type="button"
                  className="toolbar-action"
                  disabled={busy}
                  onClick={() => previewAll()}
                >
                  {previews.size === note.cells.length ? 'Edit selected' : 'Preview all'}
                </button>
              )}
              <button
                type="button"
                className="primary"
                disabled={!note || busy || !dirty}
                onClick={persist}
              >
                Save notebook
              </button>
            </div>
          </div>
        </div>
      </div>

      {(error || invalid > 0) && (
        <div className={`document-alerts ${note ? '' : 'is-empty-selection'}`}>
          {error && (
            <div role="alert" className="error">
              <span>{error}</span>
              <button type="button" disabled={busy} onClick={() => refresh()}>
                Refresh saved list
              </button>
            </div>
          )}
          {invalid > 0 && (
            <p role="alert" className="error">
              {invalid} unsupported or malformed records were left untouched and hidden.
            </p>
          )}
        </div>
      )}

      {!note ? (
        <section className="welcome">
          <h2>Select or create a notebook to begin.</h2>
          <p>
            Keep conjectures, observations, and working notes together in a structured
            Markdown document.
          </p>
          <button
            type="button"
            className="primary"
            disabled={busy || loading}
            onClick={newNote}
          >
            Create notebook
          </button>
        </section>
      ) : (
        <article aria-label="Notebook document">
          {note.cells.length === 0 ? (
            <section className="blank-notebook">
              <h2>Begin with a question.</h2>
              <p>
                Add a Markdown cell to record headings, observations, and mathematical
                notation.
              </p>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => handleInsert(0)}
              >
                ＋ Add Markdown cell
              </button>
            </section>
          ) : (
            <>
              <div className="insertion">
                <button type="button" disabled={busy} onClick={() => handleInsert(0)}>
                  ＋ Insert Markdown above
                </button>
              </div>
              {note.cells.map((c, i) => {
                const isPreview = previews.has(c.id);
                const isSelected = active === c.id;

                return (
                  <React.Fragment key={c.id}>
                    <section
                      className={`cell ${isSelected ? 'selected' : ''} ${
                        isPreview ? 'is-preview' : 'is-editing'
                      }`}
                      aria-label={`Markdown cell ${i + 1}`}
                      onFocusCapture={(e) => {
                        if (!(e.target as HTMLElement).closest('button')) handleSelectCell(c.id);
                      }}
                      onMouseDownCapture={(e) => {
                        if (!(e.target as HTMLElement).closest('button')) {
                          handleSelectCell(c.id);
                        }
                      }}
                    >
                      <div className="gutter" aria-hidden="true">
                        <span className="gutter-index">{String(i + 1).padStart(2, '0')}</span>
                      </div>
                      <div className="cell-body">
                        {isPreview ? (
                          <>
                            <div className="cell-toolbar cell-toolbar-reading">
                              <span className="cell-kind">Markdown</span>
                              <div className="cell-actions">
                                <button
                                  type="button"
                                  className="cell-action-btn"
                                  aria-label={`Edit cell ${i + 1}`}
                                  disabled={busy}
                                  onClick={() => handleEnterEdit(c.id)}
                                >
                                  Edit
                                </button>
                                <span className="action-divider" aria-hidden="true" />
                                <button
                                  type="button"
                                  className="delete"
                                  aria-label={`Delete cell ${i + 1}`}
                                  disabled={busy}
                                  onClick={() => remove(c.id)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                            <div
                              id={`preview-${c.id}`}
                              className="prose"
                              tabIndex={0}
                              aria-label={`Markdown preview ${i + 1}. Double-click or press Enter to edit.`}
                              onDoubleClick={() => handleEnterEdit(c.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && e.target === e.currentTarget) {
                                  e.preventDefault();
                                  handleEnterEdit(c.id);
                                }
                              }}
                            >
                              {renderMarkdown(c.source)}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="cell-toolbar cell-toolbar-editing">
                              <span className="cell-kind">Markdown · Editing</span>
                              <div className="cell-actions">
                                <button
                                  type="button"
                                  className="cell-action-btn cell-done-btn"
                                  aria-label={`Done editing cell ${i + 1}`}
                                  disabled={busy}
                                  onClick={() => handleFinishEdit(c.id, true)}
                                >
                                  Done
                                </button>
                                <span className="action-divider" aria-hidden="true" />
                                <button
                                  type="button"
                                  className="delete"
                                  aria-label={`Delete cell ${i + 1}`}
                                  disabled={busy}
                                  onClick={() => remove(c.id)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                            <div className="cell-editor-split">
                              <div className="source-wrap">
                                <textarea
                                  id={`source-${c.id}`}
                                  aria-label={`Markdown source ${i + 1}`}
                                  spellCheck={false}
                                  disabled={busy}
                                  value={c.source}
                                  placeholder={
                                    '# A research question\n\nWrite an observation, conjecture, or next step…'
                                  }
                                  onChange={(e) => updateSource(c.id, e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing) return;
                                    if (e.key === 'Escape') {
                                      e.preventDefault();
                                      handleFinishEdit(c.id, true);
                                    } else if (e.key === 'Enter' && e.shiftKey) {
                                      e.preventDefault();
                                      handleFinishEdit(c.id, true);
                                    }
                                  }}
                                />
                              </div>
                              <div
                                className="live-preview-pane"
                                aria-label={`Live Markdown preview ${i + 1}`}
                              >
                                <div className="live-preview-header">
                                  <span className="live-preview-label">Live preview</span>
                                </div>
                                <div className="prose prose-live">
                                  {renderMarkdown(c.source)}
                                </div>
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    </section>
                    <div className="insertion">
                      <button type="button" disabled={busy} onClick={() => handleInsert(i + 1)}>
                        ＋ Add Markdown cell
                      </button>
                    </div>
                  </React.Fragment>
                );
              })}
            </>
          )}
        </article>
      )}
    </>
  );

  if (embedded) {
    return (
      <div className={`workspace is-embedded ${isBusy ? 'is-busy' : ''}`}>
        <div
          className="workspace-document-pane"
          aria-busy={isBusy || undefined}
          onMouseDown={handleWorkspaceMouseDown}
        >
          {documentContent}
        </div>
      </div>
    );
  }

  return (
    <div className={`workspace ${sidebar ? '' : 'rail-hidden'} ${isBusy ? 'is-busy' : ''}`}>
      <header className="appbar">
        <button
          type="button"
          className="icon-button"
          aria-label={sidebar ? 'Hide notebook sidebar' : 'Show notebook sidebar'}
          aria-expanded={sidebar}
          aria-controls="library"
          onClick={() => toggleSidebar()}
        >
          ☰
        </button>
        <div className="brand">
          <img
            src="/brand/sigmath-mark.webp"
            alt=""
            aria-hidden="true"
            width={25}
            height={20}
            className="brand-mark-img"
            decoding="async"
          />
          <span className="brand-name">Sigmath Notebook</span>
        </div>
        <div className="appbar-actions">
          {themeNotice && (
            <span role="status" className="preview-notice" title={themeNotice}>
              {isSimulatedNotice ? 'Preview mode — changes not saved' : themeNotice}
            </span>
          )}
          {applicationActions != null &&
            typeof applicationActions !== 'boolean' && (
              <div className="application-actions">{applicationActions}</div>
            )}
          <button
            type="button"
            className="theme-toggle"
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
            onClick={toggleTheme}
          >
            <span aria-hidden="true">{theme === 'light' ? '◐' : '☼'}</span>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
        </div>
      </header>

      <aside id="library" hidden={!sidebar} aria-busy={loading || undefined}>
        <div className="rail-top">
          <div className="rail-heading">
            <h2>Notebooks</h2>
            <span className="count" aria-label={`${items.length} notebooks`}>
              {items.length}
            </span>
          </div>
          <button
            type="button"
            className="primary new-notebook"
            disabled={busy || loading}
            onClick={newNote}
          >
            <span aria-hidden="true">＋</span> New notebook
          </button>
        </div>

        {loading ? (
          <p role="status" className="rail-message is-loading">
            Opening library…
          </p>
        ) : items.length === 0 ? (
          <p className="rail-message">No saved notebooks yet.</p>
        ) : (
          <nav aria-label="Saved notebooks">
            {items.map((n) => (
              <button
                type="button"
                disabled={busy}
                aria-current={note?.id === n.id ? 'page' : undefined}
                key={n.id}
                onClick={() => select(n.id)}
              >
                <span className="nav-copy">
                  <strong>{n.title}</strong>
                  <small>
                    {n.cellCount} {n.cellCount === 1 ? 'cell' : 'cells'}
                    {n.updatedLabel ? ` · ${n.updatedLabel}` : ''}
                  </small>
                </span>
              </button>
            ))}
          </nav>
        )}
      </aside>

      <main aria-busy={isBusy || undefined} onMouseDown={handleWorkspaceMouseDown}>
        {documentContent}
      </main>
    </div>
  );
}
