import {useEffect, useMemo, useRef, useState} from 'react';
import {create, list, save, saveNewNotebook, type Notebook} from '../storage';
import {nextUntitledTitle} from '../notebookTitles';
import {THEME_KEY, readTheme, resolveTheme, writeTheme, type Theme} from '../theme';
import {SafeMarkdown} from './SafeMarkdown';
import {reading, editing} from './editing';
import type {NotebookWorkspaceProps} from '../contracts/notebook-view';
import {
  applySelectSessionCell,
  applySessionCellEdited,
  applySessionCellInserted,
  applySessionCellRemoved,
  applySessionLinkData,
  applySessionLinkReference,
  applySessionUnlinkData,
  applySessionUnlinkReference,
  buildInspectorSnapshot,
  clearSessionFeedback,
  createInitialSessionSyncState,
  hydrateSessionForNotebook,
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
  readonly clearFeedback: () => void;
}

export function useNotebookController(): NotebookWorkspaceProps & {
  refreshLibrary: () => Promise<void>;
  inspector: DependencyInspectorController;
} {
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const [themeNotice, setThemeNotice] = useState('');
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => {
      let next: Theme;
      try { next = readTheme(localStorage,media.matches); } catch { next = resolveTheme(null,media.matches); }
      document.documentElement.dataset.theme = next; setTheme(next);
    };
    const changed = (event: StorageEvent) => { if (event.key === THEME_KEY || event.key === null) sync(); };
    media.addEventListener('change',sync); window.addEventListener('storage',changed);
    return () => { media.removeEventListener('change',sync); window.removeEventListener('storage',changed); };
  },[]);
  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next; setTheme(next);
    let stored = false;
    try { stored = writeTheme(localStorage,next); } catch { /* unavailable browser storage */ }
    setThemeNotice(stored ? '' : 'Theme changed for this tab; browser preference storage is unavailable.');
  }
  const [items, setItems] = useState<Notebook[]>([]);
  const [note, setNote] = useState<Notebook|null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  const notebookEpoch = useRef(0);
  const [sessionSync, setSessionSync] = useState<NotebookSessionSyncState>(createInitialSessionSyncState);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState(0);
  const [previews, setPreviews] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string|null>(null);
  const [sidebar, setSidebar] = useState(true);
  async function refresh() { const data = await list(); setItems(data.notebooks); setInvalid(data.invalid); }
  useEffect(() => { refresh().catch(e => setError(String(e))).finally(() => setLoading(false)); }, []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  function resetView(cells: Notebook['cells'] = []) { setPreviews(reading(cells)); setActive(null); }
  function select(n: Notebook) {
    if (dirty && !confirm('Discard unsaved changes and open this notebook?')) return;
    const next = structuredClone(n);
    notebookEpoch.current += 1;
    setBusy(false); setNote(next); setDirty(false); setError(''); resetView(next.cells);
    setSessionSync(prev => hydrateSessionForNotebook(prev, next, {forceReset: true}));
  }
  function edit(n: Notebook) { setNote(n); setDirty(true); }
  async function persist() {
    if (!note) return;
    const requestEpoch = notebookEpoch.current;
    setBusy(true); setError('');
    try {
      const n = await save(note);
      if (notebookEpoch.current === requestEpoch) { setNote(n); setDirty(false); }
      await refresh();
    }
    catch (e) { if (notebookEpoch.current === requestEpoch) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (notebookEpoch.current === requestEpoch) setBusy(false); }
  }
  async function newNote() {
    if (creating.current || busy || loading) return;
    if (dirty && !confirm('Discard unsaved changes and create a notebook?')) return;
    creating.current = true;
    const requestEpoch = ++notebookEpoch.current;
    setBusy(true); setError(''); const n = {...create(),title:nextUntitledTitle(items.map(item=>item.title))}; setNote(n); setDirty(true); resetView();
    setSessionSync(prev => hydrateSessionForNotebook(prev, n, {forceReset: true}));
    try {
      const saved = await saveNewNotebook(n);
      if (notebookEpoch.current === requestEpoch) { setNote(saved); setDirty(false); }
      await refresh();
    }
    catch (e) { if (notebookEpoch.current === requestEpoch) setError(String(e)); }
    finally { creating.current = false; if (notebookEpoch.current === requestEpoch) setBusy(false); }
  }
  function insert(at: number) {
    if (!note) return;
    const id = crypto.randomUUID();
    const cells = [...note.cells]; cells.splice(at, 0, {id, type:'markdown', source:'', order:at});
    edit({...note, cells:cells.map((c,order) => ({...c,order}))}); setActive(id);
    setPreviews(editing(cells,id));
    setSessionSync(prev => applySessionCellInserted(prev, note.id, id, at, ''));
    // Focus only on explicit insertion, never on opening or loading a document.
    requestAnimationFrame(() => document.getElementById(`source-${id}`)?.focus());
  }
  function mode(id: string, preview: boolean) {
    if (!note?.cells.some(c=>c.id===id)) return;
    setPreviews(old => { if(!preview)return editing(note.cells,id); const next=new Set(old);next.add(id);return next; });
    setActive(id);
  }
  const state = busy ? 'Saving…' : error ? 'Save needs attention' : dirty ? 'Unsaved changes' : note ? 'Saved locally' : 'Local workspace';
  function remove(id: string) {
    if (!note || !confirm('Delete this cell? Save to make the change permanent.')) return;
    edit({...note,cells:note.cells.filter(x=>x.id!==id).map((x,order)=>({...x,order}))});
    setPreviews(old=>{const next=new Set(old);next.delete(id);return next;}); setActive(null);
    setSessionSync(prev => applySessionCellRemoved(prev, note.id, id));
  }
  const inspectorSnapshot = useMemo(() => buildInspectorSnapshot(sessionSync), [sessionSync]);
  const inspector: DependencyInspectorController = useMemo(() => ({
    snapshot: inspectorSnapshot,
    selectCell: cellId => setSessionSync(prev => applySelectSessionCell(prev, cellId)),
    linkData: (sourceCellId, targetCellId) => setSessionSync(prev => applySessionLinkData(prev, sourceCellId, targetCellId)),
    unlinkData: edgeId => setSessionSync(prev => applySessionUnlinkData(prev, edgeId)),
    linkRef: (sourceCellId, targetCellId) => setSessionSync(prev => applySessionLinkReference(prev, sourceCellId, targetCellId)),
    unlinkRef: edgeId => setSessionSync(prev => applySessionUnlinkReference(prev, edgeId)),
    clearFeedback: () => setSessionSync(prev => clearSessionFeedback(prev)),
  }), [inspectorSnapshot]);
  return {
    theme, themeNotice, note, dirty, busy, loading, error, invalid, previews, active, sidebar, state, refreshLibrary:refresh, inspector,
    items: items.map(n=>({id:n.id,title:n.title,cellCount:n.cells.length,updatedLabel:new Date(n.updated).toLocaleDateString()})),
    toggleTheme, toggleSidebar:()=>setSidebar(!sidebar), newNote, persist, insert, remove, mode,
    select:id=>{const n=items.find(item=>item.id===id);if(n)select(n);},
    refresh:()=>{void refresh().catch(e=>setError(String(e)));},
    rename:title=>{if(note)edit({...note,title});},
    updateSource:(id,source)=>{
      if(!note)return;
      edit({...note,cells:note.cells.map(c=>c.id===id?{...c,source}:c)});
      setSessionSync(prev => applySessionCellEdited(prev, note.id, id, source));
    },
    activate:setActive,
    previewAll:()=>{if(!note?.cells.length)return; if(previews.size!==note.cells.length){setPreviews(reading(note.cells));return;} const id=note.cells.find(c=>c.id===active)?.id??note.cells[0].id;setPreviews(editing(note.cells,id));setActive(id);requestAnimationFrame(()=>document.getElementById(`source-${id}`)?.focus());},
    renderMarkdown:source=><SafeMarkdown source={source}/>,
  };
}
