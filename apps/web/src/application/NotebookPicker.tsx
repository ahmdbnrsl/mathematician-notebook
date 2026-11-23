import {
  BookOpen,
  Check,
  ChevronDown,
  Cloud,
  FolderOpen,
  Pencil,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AlertBanner, Badge, Button } from '../components/ui';
import type { EditableNotebook } from '../storage';
import {
  validateLocalNotebookTitle,
  type RenameNotebookResult,
} from './useNotebookController';

export interface NotebookPickerProps {
  readonly activeNotebook: EditableNotebook | null;
  readonly notebooks: readonly EditableNotebook[];
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onSelectNotebook: (id: string) => boolean;
  readonly onCreateNotebook: () => Promise<void>;
  readonly onRenameNotebook: (nextTitle: string) => Promise<RenameNotebookResult>;
  readonly onOpenLibrary: () => void;
  readonly onOpenCloudNotebooks: () => void;
}

function formatShortDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return '';
  return new Date(parsed).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function NotebookPicker({
  activeNotebook,
  notebooks,
  dirty,
  busy,
  onSelectNotebook,
  onCreateNotebook,
  onRenameNotebook,
  onOpenLibrary,
  onOpenCloudNotebooks,
}: NotebookPickerProps) {
  const popoverId = useId();
  const listboxId = useId();
  const renameInputId = useId();

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);

  // Merge active unsaved notebook title/cellCount into the picker list so it stays truthful.
  const displayNotebooks = useMemo(() => {
    const list = notebooks.map((item) =>
      activeNotebook && item.id === activeNotebook.id ? activeNotebook : item,
    );
    if (activeNotebook && !list.some((item) => item.id === activeNotebook.id)) {
      list.unshift(activeNotebook);
    }
    return list;
  }, [notebooks, activeNotebook]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return displayNotebooks;
    return displayNotebooks.filter((item) => item.title.toLowerCase().includes(needle));
  }, [displayNotebooks, query]);

  useEffect(() => {
    if (!open) return;
    if (highlightedIndex >= filtered.length) {
      setHighlightedIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, highlightedIndex, open]);

  useEffect(() => {
    if (!open) return;
    if (renaming) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    } else {
      searchInputRef.current?.focus();
    }
  }, [open, renaming]);

  useEffect(() => {
    if (!open) return;
    function handleOutsideMouseDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setRenaming(false);
        setRenameError('');
      }
    }
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (renaming && !renameSaving) {
          setRenaming(false);
          setRenameError('');
          return;
        }
        if (!renameSaving) {
          setOpen(false);
          setRenaming(false);
          setRenameError('');
          requestAnimationFrame(() => triggerRef.current?.focus());
        }
      }
    }
    document.addEventListener('mousedown', handleOutsideMouseDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, renaming, renameSaving]);

  function openPicker() {
    setQuery('');
    setRenaming(false);
    setRenameError('');
    const currentIdx = activeNotebook
      ? displayNotebooks.findIndex((item) => item.id === activeNotebook.id)
      : 0;
    setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
    setOpen(true);
  }

  function closePicker(restoreFocus: boolean) {
    if (renameSaving) return;
    setOpen(false);
    setRenaming(false);
    setRenameError('');
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }

  function startRename() {
    if (!activeNotebook || busy) return;
    setRenameDraft(activeNotebook.title);
    setRenameError('');
    setRenaming(true);
  }

  async function submitRename() {
    if (!activeNotebook || renameSaving || busy) return;
    const validated = validateLocalNotebookTitle(renameDraft);
    if (!validated.ok) {
      setRenameError(validated.error);
      renameInputRef.current?.focus();
      return;
    }
    setRenameSaving(true);
    setRenameError('');
    const outcome = await onRenameNotebook(validated.title);
    setRenameSaving(false);
    if (!outcome.ok) {
      setRenameError(outcome.error);
      renameInputRef.current?.focus();
      return;
    }
    setRenaming(false);
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function handleSelect(id: string) {
    if (busy || renameSaving) return;
    const ok = onSelectNotebook(id);
    if (ok) {
      closePicker(true);
    }
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filtered.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % filtered.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (event.key === 'Home') {
      event.preventDefault();
      if (filtered.length > 0) setHighlightedIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      if (filtered.length > 0) setHighlightedIndex(filtered.length - 1);
    } else if (event.key === 'Enter') {
      if (filtered.length > 0) {
        event.preventDefault();
        const item = filtered[highlightedIndex] ?? filtered[0];
        if (item) handleSelect(item.id);
      }
    }
  }

  const activeTitle = activeNotebook?.title || 'Select notebook';
  const activeOptionId =
    open && !renaming && filtered[highlightedIndex]
      ? `${listboxId}-opt-${filtered[highlightedIndex].id}`
      : undefined;

  return (
    <div className="sig-picker" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`sig-picker-trigger ${open ? 'is-open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={`Switch or rename notebook: ${activeTitle}`}
        title={activeTitle}
        onClick={() => (open ? closePicker(true) : openPicker())}
      >
        {dirty && (
          <span
            className="sig-picker-dirty-dot"
            aria-label="Unsaved local changes"
            title="Unsaved local changes"
          />
        )}
        <span className="sig-picker-trigger-title">{activeTitle}</span>
        <ChevronDown size={14} className="sig-picker-chevron" aria-hidden="true" />
      </button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Switch or rename notebook"
          className="sig-picker-popover"
        >
          <div className="sig-picker-header">
            <span className="sig-picker-heading">
              {renaming ? 'Rename current notebook' : 'Switch notebook'}
            </span>
            <button
              type="button"
              className="sig-icon-btn"
              aria-label="Close notebook picker"
              disabled={renameSaving}
              onClick={() => closePicker(true)}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>

          {renaming && activeNotebook ? (
            <form
              className="sig-picker-rename-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submitRename();
              }}
            >
              <label htmlFor={renameInputId} className="sig-field-label">
                Local notebook title
              </label>
              <input
                ref={renameInputRef}
                id={renameInputId}
                type="text"
                className="ds-input sig-picker-rename-input"
                value={renameDraft}
                maxLength={220}
                disabled={renameSaving || busy}
                placeholder="Enter notebook title"
                onChange={(event) => {
                  setRenameDraft(event.target.value);
                  if (renameError) setRenameError('');
                }}
              />
              {renameError && (
                <AlertBanner tone="error" role="alert">
                  {renameError}
                </AlertBanner>
              )}
              <p className="sig-picker-rename-note">
                Saves to this browser only. Cloud notebook metadata is not changed.
              </p>
              <div className="sig-picker-rename-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={renameSaving}
                  onClick={() => {
                    setRenaming(false);
                    setRenameError('');
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  disabled={renameSaving || busy}
                >
                  {renameSaving ? 'Saving…' : 'Save title'}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <div className="sig-picker-search-wrap">
                <Search size={14} className="sig-picker-search-icon" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  role="combobox"
                  aria-label="Search local notebooks"
                  aria-autocomplete="list"
                  aria-expanded="true"
                  aria-controls={listboxId}
                  aria-activedescendant={activeOptionId}
                  className="sig-picker-search"
                  placeholder="Find a local notebook…"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setHighlightedIndex(0);
                  }}
                  onKeyDown={handleSearchKeyDown}
                />
              </div>

              <div className="sig-picker-list-wrap">
                {filtered.length === 0 ? (
                  <p className="sig-picker-empty" role="status">
                    {displayNotebooks.length === 0
                      ? 'No local notebooks saved yet.'
                      : `No local notebooks match "${query.trim()}".`}
                  </p>
                ) : (
                  <ul
                    id={listboxId}
                    role="listbox"
                    aria-label="Local notebooks"
                    className="sig-picker-list"
                  >
                    {filtered.map((item, idx) => {
                      const isCurrent = activeNotebook?.id === item.id;
                      const isHighlighted = idx === highlightedIndex;
                      const updatedText = formatShortDate(item.updated);
                      return (
                        <li
                          key={item.id}
                          id={`${listboxId}-opt-${item.id}`}
                          role="option"
                          aria-selected={isCurrent}
                          className={`sig-picker-item ${isCurrent ? 'is-current' : ''} ${
                            isHighlighted ? 'is-highlighted' : ''
                          }`}
                          onMouseEnter={() => setHighlightedIndex(idx)}
                          onClick={() => handleSelect(item.id)}
                        >
                          <span className="sig-picker-item-check" aria-hidden="true">
                            {isCurrent ? <Check size={14} /> : <BookOpen size={13} />}
                          </span>
                          <span className="sig-picker-item-body">
                            <span className="sig-picker-item-title">{item.title}</span>
                            <span className="sig-picker-item-meta">
                              {item.cells.length} {item.cells.length === 1 ? 'cell' : 'cells'}
                              {updatedText ? ` · ${updatedText}` : ''}
                            </span>
                          </span>
                          <Badge tone="neutral" className="sig-picker-local-badge">
                            Local
                          </Badge>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="sig-picker-footer">
                {activeNotebook && (
                  <button
                    type="button"
                    className="sig-picker-action"
                    disabled={busy}
                    onClick={startRename}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    <span>Rename current notebook</span>
                  </button>
                )}
                <button
                  type="button"
                  className="sig-picker-action sig-picker-action-primary"
                  disabled={busy}
                  onClick={() => {
                    closePicker(false);
                    void onCreateNotebook();
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>New notebook</span>
                </button>
                <div className="sig-picker-footer-row">
                  <button
                    type="button"
                    className="sig-picker-subtle-link"
                    onClick={() => {
                      closePicker(false);
                      onOpenLibrary();
                    }}
                  >
                    <FolderOpen size={13} aria-hidden="true" />
                    <span>All local notebooks</span>
                  </button>
                  <button
                    type="button"
                    className="sig-picker-subtle-link"
                    onClick={() => {
                      closePicker(false);
                      onOpenCloudNotebooks();
                    }}
                  >
                    <Cloud size={13} aria-hidden="true" />
                    <span>Cloud notebooks</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
