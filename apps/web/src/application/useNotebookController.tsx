import { useEffect, useMemo, useRef, useState } from 'react';
import {
  StorageConflictError,
  create,
  list,
  save,
  saveNewNotebook,
  saveNotebookEdges,
  type Notebook,
} from '../storage';
import { nextUntitledTitle } from '../notebookTitles';
import { THEME_KEY, readTheme, resolveTheme, writeTheme, type Theme } from '../theme';
import { SafeMarkdown } from './SafeMarkdown';
import { reading, editing } from './editing';
import type { NotebookWorkspaceProps } from '../contracts/notebook-view';
import {
  applySelectSessionCell,
  applySessionCellEdited,
  applySessionCellInserted,
  applySessionCellRemoved,
  applySessionLinkData,
  applySessionLinkReference,
  applySessionUnlinkData,
  applySessionUnlinkReference,
  arePersistedEdgesEqual,
  buildInspectorSnapshot,
  clearSessionFeedback,
  createInitialSessionSyncState,
  extractPersistedEdges,
  hasUnpersistedCellStructure,
  hasUnsavedEdges,
  hydrateSessionForNotebook,
  markEdgesSaveFailed,
  markEdgesSaved,
  markEdgesSaving,
  markNotebookPersisted,
  type DependencyInspectorSnapshot,
  type NotebookSessionSyncState,
} from './notebookSessionSync';

export interface DependencyInspectorController {
  readonly snapshot: DependencyInspectorSnapshot;
  readonly selectCell: (cellId: string | null) => void;
  readonly linkData: (sourceCellId: string, targetCellId: string) => void;
  readonly unlinkData: (edgeId: string) => void;
  readonly linkRef: (sourceCellId: string, targetCellId: string) => void;
  readonly unlinkRef: (edgeId: string) => void;
  readonly retrySaveEdges: () => void;
  readonly clearFeedback: () => void;
}

export type SelectNotebookResult =
  | { readonly ok: true; readonly resumed: boolean }
  | { readonly ok: false; readonly reason: 'cancelled' | 'not_found' };

export type RenameNotebookResult =
  | { readonly ok: true; readonly saved: Notebook }
  | { readonly ok: false; readonly error: string; readonly conflict?: boolean };

export const MAX_LOCAL_NOTEBOOK_TITLE_LENGTH = 200;

export function validateLocalNotebookTitle(
  rawTitle: string,
): { readonly ok: true; readonly title: string } | { readonly ok: false; readonly error: string } {
  const trimmed = rawTitle.trim();
  if (!trimmed) {
    return { ok: false, error: 'Notebook title cannot be empty.' };
  }
  if (trimmed.length > MAX_LOCAL_NOTEBOOK_TITLE_LENGTH) {
    return {
      ok: false,
      error: `Notebook title must be ${MAX_LOCAL_NOTEBOOK_TITLE_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, title: trimmed };
}

export function useNotebookController(): NotebookWorkspaceProps & {
  setTheme: (next: Theme) => void;
  hasUnsavedWork: boolean;
  activeNotebook: Notebook | null;
  rawNotebooks: readonly Notebook[];
  selectNotebook: (id: string) => SelectNotebookResult;
  createNewNotebook: (onDraftCreated?: (notebookId: string) => void) => Promise<Notebook | null>;
  renameAndPersist: (rawTitle: string) => Promise<RenameNotebookResult>;
  refreshLibrary: () => Promise<void>;
  inspector: DependencyInspectorController;
} {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  );
  const [themeNotice, setThemeNotice] = useState('');
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => {
      let next: Theme;
      try {
        next = readTheme(localStorage, media.matches);
      } catch {
        next = resolveTheme(null, media.matches);
      }
      document.documentElement.dataset.theme = next;
      setTheme(next);
    };
    const changed = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === null) sync();
    };
    media.addEventListener('change', sync);
    window.addEventListener('storage', changed);
    return () => {
      media.removeEventListener('change', sync);
      window.removeEventListener('storage', changed);
    };
  }, []);
  function applyTheme(next: Theme) {
    document.documentElement.dataset.theme = next;
    setTheme(next);
    let stored = false;
    try {
      stored = writeTheme(localStorage, next);
    } catch {
      /* unavailable browser storage */
    }
    setThemeNotice(
      stored ? '' : 'Theme changed for this tab; browser preference storage is unavailable.',
    );
  }
  function toggleTheme() {
    applyTheme(theme === 'light' ? 'dark' : 'light');
  }
  const [items, setItems] = useState<Notebook[]>([]);
  const itemsRef = useRef<Notebook[]>([]);
  const [note, setNote] = useState<Notebook | null>(null);
  const noteRef = useRef<Notebook | null>(null);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  const notebookEpoch = useRef(0);
  const pendingTitleFocusRef = useRef<{ readonly epoch: number; readonly notebookId: string } | null>(
    null,
  );
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [sessionSync, setSessionSync] = useState<NotebookSessionSyncState>(
    createInitialSessionSyncState,
  );
  const sessionSyncRef = useRef<NotebookSessionSyncState>(sessionSync);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState(0);
  const [previews, setPreviews] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState(true);

  function commitItems(updater: (prev: Notebook[]) => Notebook[]) {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
    return next;
  }

  function commitDirty(next: boolean) {
    dirtyRef.current = next;
    setDirty(next);
  }

  function commitNote(updater: (prev: Notebook | null) => Notebook | null) {
    const next = updater(noteRef.current);
    noteRef.current = next;
    setNote(next);
    return next;
  }

  function commitSessionSync(
    updater: (prev: NotebookSessionSyncState) => NotebookSessionSyncState,
  ) {
    const next = updater(sessionSyncRef.current);
    sessionSyncRef.current = next;
    setSessionSync(next);
    return next;
  }

  async function refresh() {
    const data = await list();
    commitItems(() => data.notebooks);
    setInvalid(data.invalid);
  }
  useEffect(() => {
    refresh()
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  function checkHasUnsavedWork(): boolean {
    const currentSync = sessionSyncRef.current;
    return (
      dirtyRef.current ||
      hasUnsavedEdges(currentSync) ||
      currentSync.edgePersistence.kind === 'saving' ||
      currentSync.edgePersistence.kind === 'failed'
    );
  }

  const hasUnsavedWork =
    dirty ||
    hasUnsavedEdges(sessionSync) ||
    sessionSync.edgePersistence.kind === 'saving' ||
    sessionSync.edgePersistence.kind === 'failed';

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (hasUnsavedWork) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedWork]);

  useEffect(() => {
    const pending = pendingTitleFocusRef.current;
    if (!pending) return;
    if (notebookEpoch.current !== pending.epoch || note?.id !== pending.notebookId) {
      pendingTitleFocusRef.current = null;
      return;
    }
    if (busy || loading) return;
    const input = document.querySelector<HTMLInputElement>('.title');
    if (input && !input.disabled) {
      pendingTitleFocusRef.current = null;
      input.focus();
    }
  }, [busy, loading, note?.id]);

  function resetView(cells: Notebook['cells'] = []) {
    setPreviews(reading(cells));
    setActive(null);
  }

  function enqueueEdgeSave(requestEpoch: number, notebookId: string) {
    writeQueueRef.current = writeQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (notebookEpoch.current !== requestEpoch) return;
        const currentNote = noteRef.current;
        const currentSync = sessionSyncRef.current;
        if (
          !currentNote ||
          currentNote.id !== notebookId ||
          currentSync.notebookId !== notebookId
        ) {
          return;
        }
        if (hasUnpersistedCellStructure(currentSync)) return;
        const nextEdges = extractPersistedEdges(currentSync.session);
        if (arePersistedEdgesEqual(nextEdges, currentSync.persistedEdges)) {
          commitSessionSync((prev) => markEdgesSaved(prev, notebookId, currentSync.persistedEdges));
          return;
        }
        commitSessionSync((prev) => markEdgesSaving(prev, notebookId));
        try {
          const result = await saveNotebookEdges(notebookId, currentNote.revision, nextEdges);
          if (notebookEpoch.current !== requestEpoch) {
            void refresh().catch(() => undefined);
            return;
          }
          // Preserve live unsaved Markdown/title drafts and dirty state; only advance persisted metadata.
          commitNote((prev) =>
            prev && prev.id === notebookId
              ? {
                  ...prev,
                  schema: 2,
                  revision: result.revision,
                  updated: result.updated,
                  edges: result.edges,
                }
              : prev,
          );
          commitItems((prev) =>
            prev.map((item) =>
              item.id === notebookId
                ? {
                    ...item,
                    schema: 2,
                    revision: result.revision,
                    updated: result.updated,
                    edges: result.edges,
                  }
                : item,
            ),
          );
          commitSessionSync((prev) => markEdgesSaved(prev, notebookId, result.edges));
          const latestAfter = sessionSyncRef.current;
          if (
            notebookEpoch.current === requestEpoch &&
            latestAfter.notebookId === notebookId &&
            !hasUnpersistedCellStructure(latestAfter) &&
            hasUnsavedEdges(latestAfter)
          ) {
            enqueueEdgeSave(requestEpoch, notebookId);
          }
          await refresh();
        } catch (e) {
          if (notebookEpoch.current !== requestEpoch) return;
          const conflict = e instanceof StorageConflictError;
          const message = e instanceof Error ? e.message : String(e);
          commitSessionSync((prev) => markEdgesSaveFailed(prev, notebookId, message, conflict));
        }
      });
  }

  function mutateSessionEdges(
    updater: (prev: NotebookSessionSyncState) => NotebookSessionSyncState,
  ) {
    const before = sessionSyncRef.current;
    const after = commitSessionSync(updater);
    if (after.session === before.session || after.notebookId === null) {
      return;
    }
    if (!hasUnpersistedCellStructure(after)) {
      enqueueEdgeSave(notebookEpoch.current, after.notebookId);
    }
  }

  function selectInternal(n: Notebook): boolean {
    if (checkHasUnsavedWork() && !confirm('Discard unsaved changes and open this notebook?')) {
      return false;
    }
    const next = structuredClone(n);
    notebookEpoch.current += 1;
    pendingTitleFocusRef.current = null;
    setBusy(false);
    commitNote(() => next);
    commitDirty(false);
    setError('');
    resetView(next.cells);
    commitSessionSync((prev) => hydrateSessionForNotebook(prev, next, { forceReset: true }));
    return true;
  }

  function selectNotebook(id: string): SelectNotebookResult {
    // Returning to the currently loaded notebook preserves unsaved drafts in place.
    if (noteRef.current?.id === id) {
      return { ok: true, resumed: true };
    }
    const found = itemsRef.current.find((item) => item.id === id);
    if (!found) {
      return { ok: false, reason: 'not_found' };
    }
    const switched = selectInternal(found);
    if (!switched) {
      return { ok: false, reason: 'cancelled' };
    }
    return { ok: true, resumed: false };
  }

  function edit(n: Notebook) {
    commitNote(() => n);
    commitDirty(true);
  }

  async function persistWithOutcome(): Promise<RenameNotebookResult> {
    if (!noteRef.current) {
      return { ok: false, error: 'No active notebook is open.' };
    }
    const requestEpoch = notebookEpoch.current;
    setBusy(true);
    setError('');
    let outcome: RenameNotebookResult = {
      ok: false,
      error: 'Save did not complete because the active notebook changed.',
    };
    const task = writeQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (notebookEpoch.current !== requestEpoch) return;
        const currentNote = noteRef.current;
        const currentSync = sessionSyncRef.current;
        if (!currentNote || currentSync.notebookId !== currentNote.id) return;
        const payload: Notebook = {
          ...currentNote,
          schema: 2,
          edges: extractPersistedEdges(currentSync.session),
        };
        try {
          const saved = await save(payload);
          if (notebookEpoch.current === requestEpoch) {
            const latestNote = noteRef.current;
            const textStillMatches =
              latestNote !== null &&
              latestNote.id === saved.id &&
              latestNote.title === payload.title &&
              latestNote.cells.length === payload.cells.length &&
              latestNote.cells.every(
                (c, i) => c.id === payload.cells[i].id && c.source === payload.cells[i].source,
              );
            if (textStillMatches) {
              commitNote(() => saved);
              commitDirty(false);
            } else if (latestNote && latestNote.id === saved.id) {
              commitNote((prev) =>
                prev
                  ? {
                      ...prev,
                      schema: 2,
                      revision: saved.revision,
                      updated: saved.updated,
                      edges: saved.edges,
                    }
                  : prev,
              );
            }
            commitSessionSync((prev) => markNotebookPersisted(prev, saved));
            outcome = { ok: true, saved };
          }
          await refresh();
        } catch (e) {
          if (notebookEpoch.current === requestEpoch) {
            const msg = e instanceof Error ? e.message : String(e);
            const conflict = e instanceof StorageConflictError;
            setError(msg);
            if (conflict && hasUnsavedEdges(sessionSyncRef.current)) {
              commitSessionSync((prev) => markEdgesSaveFailed(prev, currentNote.id, msg, true));
            }
            outcome = { ok: false, error: msg, conflict };
          }
        } finally {
          if (notebookEpoch.current === requestEpoch) setBusy(false);
        }
      });
    writeQueueRef.current = task;
    await task;
    return outcome;
  }

  async function persist() {
    await persistWithOutcome();
  }

  async function renameAndPersist(rawTitle: string): Promise<RenameNotebookResult> {
    const validated = validateLocalNotebookTitle(rawTitle);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    const currentNote = noteRef.current;
    if (!currentNote) {
      return { ok: false, error: 'No active notebook is open.' };
    }
    edit({ ...currentNote, title: validated.title });
    return persistWithOutcome();
  }

  async function createNewNotebook(
    onDraftCreated?: (notebookId: string) => void,
  ): Promise<Notebook | null> {
    if (creating.current || busy || loading) return null;
    if (checkHasUnsavedWork() && !confirm('Discard unsaved changes and create a notebook?')) {
      return null;
    }
    creating.current = true;
    const requestEpoch = ++notebookEpoch.current;
    setBusy(true);
    setError('');
    const n: Notebook = {
      ...create(),
      title: nextUntitledTitle(itemsRef.current.map((item) => item.title)),
    };
    commitNote(() => n);
    commitDirty(true);
    resetView();
    commitSessionSync((prev) => hydrateSessionForNotebook(prev, n, { forceReset: true }));
    onDraftCreated?.(n.id);
    let resultNote: Notebook = n;
    try {
      const saved = await saveNewNotebook(n);
      if (notebookEpoch.current === requestEpoch) {
        commitNote(() => saved);
        commitDirty(false);
        commitSessionSync((prev) => markNotebookPersisted(prev, saved));
        pendingTitleFocusRef.current = { epoch: requestEpoch, notebookId: saved.id };
        resultNote = saved;
      }
      await refresh();
    } catch (e) {
      if (notebookEpoch.current === requestEpoch) {
        pendingTitleFocusRef.current = null;
        setError(String(e));
      }
    } finally {
      creating.current = false;
      if (notebookEpoch.current === requestEpoch) setBusy(false);
    }
    return resultNote;
  }

  async function newNote() {
    await createNewNotebook();
  }

  function insert(at: number) {
    const currentNote = noteRef.current;
    if (!currentNote) return;
    pendingTitleFocusRef.current = null;
    const id = crypto.randomUUID();
    const cells = [...currentNote.cells];
    cells.splice(at, 0, { id, type: 'markdown', source: '', order: at });
    edit({ ...currentNote, cells: cells.map((c, order) => ({ ...c, order })) });
    setActive(id);
    setPreviews(editing(cells, id));
    commitSessionSync((prev) => applySessionCellInserted(prev, currentNote.id, id, at, ''));
    // Focus only on explicit insertion, never on opening or loading a document.
    requestAnimationFrame(() => document.getElementById(`source-${id}`)?.focus());
  }

  function mode(id: string, preview: boolean) {
    const currentNote = noteRef.current;
    if (!currentNote?.cells.some((c) => c.id === id)) return;
    setPreviews((old) => {
      if (!preview) return editing(currentNote.cells, id);
      const next = new Set(old);
      next.add(id);
      return next;
    });
    setActive(id);
  }

  const state = busy
    ? 'Saving locally…'
    : error
      ? 'Local save needs attention'
      : dirty
        ? 'Unsaved changes (local)'
        : note
          ? 'Saved locally (this device)'
          : 'Local workspace (this device)';

  function remove(id: string) {
    const currentNote = noteRef.current;
    if (!currentNote || !confirm('Delete this cell? Save to make the change permanent.')) return;
    edit({
      ...currentNote,
      cells: currentNote.cells
        .filter((x) => x.id !== id)
        .map((x, order) => ({ ...x, order })),
    });
    setPreviews((old) => {
      const next = new Set(old);
      next.delete(id);
      return next;
    });
    setActive(null);
    commitSessionSync((prev) => applySessionCellRemoved(prev, currentNote.id, id));
  }

  const inspectorSnapshot = useMemo(() => buildInspectorSnapshot(sessionSync), [sessionSync]);
  const inspector: DependencyInspectorController = useMemo(
    () => ({
      snapshot: inspectorSnapshot,
      selectCell: (cellId) => commitSessionSync((prev) => applySelectSessionCell(prev, cellId)),
      linkData: (sourceCellId, targetCellId) =>
        mutateSessionEdges((prev) => applySessionLinkData(prev, sourceCellId, targetCellId)),
      unlinkData: (edgeId) =>
        mutateSessionEdges((prev) => applySessionUnlinkData(prev, edgeId)),
      linkRef: (sourceCellId, targetCellId) =>
        mutateSessionEdges((prev) => applySessionLinkReference(prev, sourceCellId, targetCellId)),
      unlinkRef: (edgeId) =>
        mutateSessionEdges((prev) => applySessionUnlinkReference(prev, edgeId)),
      retrySaveEdges: () => {
        const current = sessionSyncRef.current;
        if (
          current.notebookId &&
          current.edgePersistence.kind === 'failed' &&
          !current.edgePersistence.conflict &&
          !hasUnpersistedCellStructure(current)
        ) {
          enqueueEdgeSave(notebookEpoch.current, current.notebookId);
        }
      },
      clearFeedback: () => commitSessionSync((prev) => clearSessionFeedback(prev)),
    }),
    [inspectorSnapshot],
  );

  return {
    theme,
    setTheme: applyTheme,
    themeNotice,
    note,
    activeNotebook: note,
    rawNotebooks: items,
    dirty,
    hasUnsavedWork,
    busy,
    loading,
    error,
    invalid,
    previews,
    active,
    sidebar,
    state,
    refreshLibrary: refresh,
    inspector,
    items: items.map((n) => ({
      id: n.id,
      title: n.title,
      cellCount: n.cells.length,
      updatedLabel: new Date(n.updated).toLocaleDateString(),
    })),
    toggleTheme,
    toggleSidebar: () => setSidebar(!sidebar),
    newNote,
    createNewNotebook,
    selectNotebook,
    renameAndPersist,
    persist,
    insert,
    remove,
    mode,
    select: (id) => {
      const outcome = selectNotebook(id);
      if (!outcome.ok && outcome.reason === 'not_found') {
        setError(
          'That local notebook is no longer available in this browser. Refresh the saved list to check your library.',
        );
      }
    },
    refresh: () => {
      void refresh().catch((e) => setError(String(e)));
    },
    rename: (title) => {
      const currentNote = noteRef.current;
      if (currentNote) edit({ ...currentNote, title });
    },
    updateSource: (id, source) => {
      const currentNote = noteRef.current;
      if (!currentNote) return;
      edit({
        ...currentNote,
        cells: currentNote.cells.map((c) => (c.id === id ? { ...c, source } : c)),
      });
      commitSessionSync((prev) => applySessionCellEdited(prev, currentNote.id, id, source));
    },
    activate: setActive,
    previewAll: () => {
      const currentNote = noteRef.current;
      if (!currentNote?.cells.length) return;
      if (previews.size !== currentNote.cells.length) {
        setPreviews(reading(currentNote.cells));
        return;
      }
      const id = currentNote.cells.find((c) => c.id === active)?.id ?? currentNote.cells[0].id;
      setPreviews(editing(currentNote.cells, id));
      setActive(id);
      requestAnimationFrame(() => document.getElementById(`source-${id}`)?.focus());
    },
    renderMarkdown: (source) => <SafeMarkdown source={source} />,
  };
}
