import { useEffect, useMemo, useRef, useState } from 'react';
import {
  StorageConflictError,
  create,
  listAllStoredNotebooks,
  normalizeEditableNotebook,
  save,
  saveMultiCellNotebook,
  saveNewNotebook,
  saveNotebookEdges,
  type EditableNotebook,
  type Notebook,
  type NotebookCell,
  type NotebookV3,
} from '../storage';
import {
  CELL_CONFIG_VERSIONS,
  createLeanCell,
  createMarkdownCell,
  createPlotCell,
  createPythonCell,
  hasNonMarkdownCells,
  validatePlotCellConfig,
} from '../domain/notebookCells';
import { migrateNotebookToV3 } from '../domain/notebookSchema';
import { nextUntitledTitle } from '../notebookTitles';
import { buildDemoNotebookDraft } from './demoNotebook';
import { THEME_KEY, readTheme, resolveTheme, writeTheme, type Theme } from '../theme';
import { SafeMarkdown } from './SafeMarkdown';
import { InteractivePlotCanvas } from './InteractivePlotCanvas';
import { reading, editing } from './editing';
import type {
  CellView,
  CellViewKind,
  NotebookView,
  NotebookWorkspaceProps,
  PlotConfigPatch,
  PlotConfigUpdateResult,
} from '../contracts/notebook-view';
import {
  applySelectSessionCell,
  applySessionCellEdited,
  applySessionCellInserted,
  applySessionCellRemoved,
  applySessionCellReordered,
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

function toCellView(cell: NotebookCell): CellView {
  if (cell.type === 'plot') {
    const { configVersion: _unused, ...plotConfig } = cell.config;
    return {
      id: cell.id,
      type: 'plot',
      source: cell.source,
      plotConfig,
    };
  }
  return {
    id: cell.id,
    type: cell.type,
    source: cell.source,
  };
}

function toNotebookView(notebook: EditableNotebook | null): NotebookView | null {
  if (!notebook) return null;
  return {
    id: notebook.id,
    title: notebook.title,
    cells: notebook.cells.map(toCellView),
  };
}

function cellsContentMatch(
  a: readonly NotebookCell[],
  b: readonly NotebookCell[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ca = a[i];
    const cb = b[i];
    if (ca.id !== cb.id || ca.type !== cb.type || ca.source !== cb.source) {
      return false;
    }
    if (ca.type !== 'markdown' && cb.type !== 'markdown') {
      if (JSON.stringify(ca.config) !== JSON.stringify(cb.config)) {
        return false;
      }
    }
  }
  return true;
}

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
  | { readonly ok: true; readonly saved: EditableNotebook }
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
  activeNotebook: EditableNotebook | null;
  rawNotebooks: readonly EditableNotebook[];
  selectNotebook: (id: string) => SelectNotebookResult;
  createNewNotebook: (onDraftCreated?: (notebookId: string) => void) => Promise<Notebook | null>;
  createDemoNotebook: (onCreated?: (notebookId: string) => void) => Promise<NotebookV3 | null>;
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
  const [items, setItems] = useState<EditableNotebook[]>([]);
  const itemsRef = useRef<EditableNotebook[]>([]);
  const [note, setNote] = useState<EditableNotebook | null>(null);
  const noteRef = useRef<EditableNotebook | null>(null);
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

  function commitItems(updater: (prev: EditableNotebook[]) => EditableNotebook[]) {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
    return next;
  }

  function commitDirty(next: boolean) {
    dirtyRef.current = next;
    setDirty(next);
  }

  function commitNote(updater: (prev: EditableNotebook | null) => EditableNotebook | null) {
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
    const data = await listAllStoredNotebooks();
    commitItems(() => data.notebooks.map(normalizeEditableNotebook));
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

  function resetView(cells: readonly NotebookCell[] = []) {
    setPreviews(reading(cells));
    setActive(null);
  }

  function withUpdatedCells(
    current: EditableNotebook,
    nextCells: readonly NotebookCell[],
  ): EditableNotebook {
    const ordered = nextCells.map((cell, order) => ({ ...cell, order })) as NotebookCell[];
    if (current.schema === 3 || hasNonMarkdownCells(ordered)) {
      const base = migrateNotebookToV3(current);
      return { ...base, cells: ordered };
    }
    return {
      ...current,
      schema: 2,
      cells: ordered as Notebook['cells'],
    };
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
          // Preserve live unsaved cell/title drafts and dirty state; only advance persisted metadata.
          commitNote((prev) =>
            prev && prev.id === notebookId
              ? prev.schema === 3
                ? {
                    ...prev,
                    schema: 3,
                    revision: result.revision,
                    updated: result.updated,
                    edges: result.edges,
                  }
                : {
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
                ? item.schema === 3
                  ? {
                      ...item,
                      schema: 3,
                      revision: result.revision,
                      updated: result.updated,
                      edges: result.edges,
                    }
                  : {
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

  function selectInternal(n: EditableNotebook): boolean {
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

  function edit(n: EditableNotebook) {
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
        const nextEdges = extractPersistedEdges(currentSync.session);
        const saveAsV3 = currentNote.schema === 3 || hasNonMarkdownCells(currentNote.cells);
        const payload: EditableNotebook = saveAsV3
          ? {
              ...migrateNotebookToV3(currentNote),
              edges: nextEdges,
            }
          : {
              ...(currentNote as Notebook),
              schema: 2,
              edges: nextEdges,
            };
        try {
          const saved: EditableNotebook =
            payload.schema === 3
              ? await saveMultiCellNotebook(payload as NotebookV3)
              : await save(payload);
          if (notebookEpoch.current === requestEpoch) {
            const latestNote = noteRef.current;
            const textStillMatches =
              latestNote !== null &&
              latestNote.id === saved.id &&
              latestNote.title === payload.title &&
              cellsContentMatch(latestNote.cells, payload.cells);
            if (textStillMatches) {
              commitNote(() => saved);
              commitDirty(false);
            } else if (latestNote && latestNote.id === saved.id) {
              commitNote((prev) =>
                prev
                  ? prev.schema === 3 || saved.schema === 3
                    ? {
                        ...migrateNotebookToV3(prev),
                        revision: saved.revision,
                        updated: saved.updated,
                        edges: saved.edges,
                      }
                    : {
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

  async function createDemoNotebook(
    onCreated?: (notebookId: string) => void,
  ): Promise<NotebookV3 | null> {
    if (creating.current || busy || loading) return null;
    if (
      checkHasUnsavedWork() &&
      !confirm('Discard unsaved changes and create the mathematical demo notebook?')
    ) {
      return null;
    }
    creating.current = true;
    const requestEpoch = ++notebookEpoch.current;
    setBusy(true);
    setError('');
    let draft: NotebookV3;
    try {
      const latest = await listAllStoredNotebooks();
      const existingTitles = latest.notebooks.map((item) => item.title);
      draft = buildDemoNotebookDraft(existingTitles);
    } catch {
      draft = buildDemoNotebookDraft(itemsRef.current.map((item) => item.title));
    }

    commitNote(() => draft);
    commitDirty(true);
    resetView(draft.cells);
    commitSessionSync((prev) => hydrateSessionForNotebook(prev, draft, { forceReset: true }));
    onCreated?.(draft.id);

    let resultNote: NotebookV3 = draft;
    try {
      const saved = await saveMultiCellNotebook(draft);
      if (notebookEpoch.current === requestEpoch) {
        commitNote(() => saved);
        commitDirty(false);
        resetView(saved.cells);
        commitSessionSync((prev) => markNotebookPersisted(prev, saved));
        resultNote = saved;
      }
      await refresh();
    } catch (e) {
      if (notebookEpoch.current === requestEpoch) {
        setError(e instanceof Error ? e.message : String(e));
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

  function insert(at: number, kind: CellViewKind = 'markdown') {
    const currentNote = noteRef.current;
    if (!currentNote) return;
    pendingTitleFocusRef.current = null;
    const id = crypto.randomUUID();
    const clampedAt = Math.max(0, Math.min(at, currentNote.cells.length));
    const created =
      kind === 'plot'
        ? createPlotCell({ id, source: '', order: clampedAt })
        : kind === 'python'
          ? createPythonCell({ id, source: '', order: clampedAt })
          : kind === 'lean'
            ? createLeanCell({ id, source: '', order: clampedAt })
            : createMarkdownCell({ id, source: '', order: clampedAt });
    if (!created.ok) {
      setError(created.message);
      return;
    }
    const cells: NotebookCell[] = [...currentNote.cells];
    cells.splice(clampedAt, 0, created.value);
    const updated = withUpdatedCells(currentNote, cells);
    edit(updated);
    setActive(id);
    setPreviews(editing(updated.cells, id));
    commitSessionSync((prev) => applySessionCellInserted(prev, currentNote.id, id, clampedAt, ''));
    // Focus only on explicit insertion, never on opening or loading a document.
    requestAnimationFrame(() => document.getElementById(`source-${id}`)?.focus());
  }

  function reorder(fromIndex: number, toIndex: number) {
    const currentNote = noteRef.current;
    if (!currentNote) return;
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= currentNote.cells.length ||
      toIndex >= currentNote.cells.length
    ) {
      return;
    }
    const cells: NotebookCell[] = [...currentNote.cells];
    const [moved] = cells.splice(fromIndex, 1);
    cells.splice(toIndex, 0, moved);
    edit(withUpdatedCells(currentNote, cells));
    commitSessionSync((prev) =>
      applySessionCellReordered(prev, currentNote.id, fromIndex, toIndex),
    );
  }

  function updatePlotConfig(id: string, patch: PlotConfigPatch): PlotConfigUpdateResult {
    const currentNote = noteRef.current;
    if (!currentNote) {
      return { ok: false, error: 'No active notebook is open.' };
    }
    const target = currentNote.cells.find((c) => c.id === id);
    if (!target || target.type !== 'plot') {
      return { ok: false, error: 'Target cell is not an Interactive Plot cell.' };
    }
    const validated = validatePlotCellConfig({
      ...target.config,
      ...patch,
      configVersion: CELL_CONFIG_VERSIONS.plot,
    });
    if (!validated.ok) {
      return { ok: false, error: validated.message };
    }
    const nextCells: NotebookCell[] = currentNote.cells.map((c) =>
      c.id === id && c.type === 'plot' ? { ...c, config: validated.value } : c,
    );
    edit(withUpdatedCells(currentNote, nextCells));
    return { ok: true };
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
    const remaining = currentNote.cells.filter((x) => x.id !== id);
    edit(withUpdatedCells(currentNote, remaining));
    setPreviews((old) => {
      const next = new Set(old);
      next.delete(id);
      return next;
    });
    setActive(null);
    commitSessionSync((prev) => applySessionCellRemoved(prev, currentNote.id, id));
  }

  const noteView = useMemo(() => toNotebookView(note), [note]);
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
    note: noteView,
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
    createDemoNotebook,
    selectNotebook,
    renameAndPersist,
    persist,
    insert,
    reorder,
    updatePlotConfig,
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
      const nextCells: NotebookCell[] = currentNote.cells.map((c) =>
        c.id === id ? { ...c, source } : c,
      );
      edit(withUpdatedCells(currentNote, nextCells));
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
    renderPlot: (source, config, context) => (
      <InteractivePlotCanvas
        cellId={context.cellId}
        index={context.index}
        source={source}
        config={config}
        theme={context.theme}
      />
    ),
  };
}
