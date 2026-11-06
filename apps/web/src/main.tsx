import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import Markdown from 'react-markdown';
import {create, list, save, type Notebook} from './storage';
import {THEME_KEY, readTheme, resolveTheme, writeTheme, type Theme} from './theme';
import './fonts.css';
import './style.css';

function App() {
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
  function resetView() { setPreviews(new Set()); setActive(null); }
  function select(n: Notebook) {
    if (dirty && !confirm('Discard unsaved changes and open this notebook?')) return;
    setNote(structuredClone(n)); setDirty(false); setError(''); resetView();
  }
  function edit(n: Notebook) { setNote(n); setDirty(true); }
  async function persist() {
    if (!note) return;
    setBusy(true); setError('');
    try { const n = await save(note); setNote(n); setDirty(false); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function newNote() {
    if (dirty && !confirm('Discard unsaved changes and create a notebook?')) return;
    setBusy(true); setError(''); const n = create(); setNote(n); setDirty(true); resetView();
    try { const saved = await save(n); setNote(saved); setDirty(false); await refresh(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  function insert(at: number) {
    if (!note) return;
    const id = crypto.randomUUID();
    const cells = [...note.cells]; cells.splice(at, 0, {id, type:'markdown', source:'', order:at});
    edit({...note, cells:cells.map((c,order) => ({...c,order}))}); setActive(id);
    // Focus only on explicit insertion, never on opening or loading a document.
    requestAnimationFrame(() => document.getElementById(`source-${id}`)?.focus());
  }
  function mode(id: string, preview: boolean) {
    setPreviews(old => { const next = new Set(old); if (preview) next.add(id); else next.delete(id); return next; });
    setActive(id);
  }
  const state = busy ? 'Saving…' : error ? 'Save needs attention' : dirty ? 'Unsaved changes' : note ? 'Saved locally' : 'Local workspace';
  return <div className={`workspace ${sidebar ? '' : 'rail-hidden'}`}>
    <header className="appbar">
      <button className="icon-button" aria-label={sidebar?'Hide notebook sidebar':'Show notebook sidebar'} aria-expanded={sidebar} aria-controls="library" onClick={()=>setSidebar(!sidebar)}>☰</button>
      <div className="brand"><span className="brand-symbol" aria-hidden="true">∑</span><span>Research Notebook<small>Mathematical workspace</small></span></div>
      <button className="theme-toggle" aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`} onClick={toggleTheme}><span aria-hidden="true">{theme === 'light' ? '◐' : '☼'}</span> {theme === 'light' ? 'Dark' : 'Light'}</button><span className="guest">Guest <span className="local-dot"/> Local only</span>
    </header>
    <aside id="library" hidden={!sidebar}>
      <div className="rail-heading"><h2>Notebooks</h2><span className="count">{items.length}</span></div>
      <button className="new-notebook" disabled={busy||loading} onClick={newNote}><span aria-hidden="true">＋</span> New notebook</button>
      <div className="library-label">Saved in this browser</div>
      {loading ? <p role="status" className="rail-message">Opening library…</p> : items.length === 0 ? <p className="rail-message">No notebooks yet. Create one to start your research.</p> :
        <nav aria-label="Saved notebooks">{items.map(n=><button disabled={busy} aria-current={note?.id===n.id?'page':undefined} key={n.id} onClick={()=>select(n)}>
          <span className="notebook-icon" aria-hidden="true">▤</span><span className="nav-copy"><strong>{n.title}</strong><small>{n.cells.length} {n.cells.length===1?'cell':'cells'} <span aria-hidden="true">·</span> {new Date(n.updated).toLocaleDateString()}</small></span>
        </button>)}</nav>}
      <footer><strong>Your research stays here.</strong><p>Browser storage is local to this profile. It is not a backup or cloud sync.</p></footer>
    </aside>
    <main>{themeNotice && <p role="status" className="theme-notice">{themeNotice}</p>}
      <div className="document-header">
        <div className="document-path">Workspace <span aria-hidden="true">/</span> {note?'Notebook':'Library'}</div>
        <div className="title-row">{note?<input aria-label="Notebook title" className="title" disabled={busy} value={note.title} placeholder="Notebook title" onChange={e=>edit({...note,title:e.target.value})}/>:<h1>Your research, in order.</h1>}
          <button className="primary" disabled={!note||busy||!dirty} onClick={persist}>Save notebook</button></div>
        <div className="document-toolbar"><div className="toolbar-group"><span className="document-tab">Document</span><span className="cell-count">{note?.cells.length ?? 0} cells</span></div>
          <span role="status" className={`save-state ${dirty?'dirty':''} ${error?'failed':''}`}><span aria-hidden="true">{busy?'◌':error?'!':dirty?'●':'✓'}</span> {state}</span></div>
      </div>
      {error&&<div role="alert" className="error">{error}<button disabled={busy} onClick={()=>refresh().catch(e=>setError(String(e)))}>Refresh saved list</button></div>}
      {invalid>0&&<p role="alert" className="error">{invalid} unsupported or malformed records were left untouched and hidden.</p>}
      {!note?<section className="welcome"><div className="empty-gutter" aria-hidden="true">[ ]</div><div><span className="section-label">A notebook for your next question</span><h2>Think in cells.<br/>Write with clarity.</h2><p>Keep conjectures, observations, and working notes together in a focused research document.</p><button className="primary" disabled={busy||loading} onClick={newNote}>Create notebook</button><div className="welcome-details"><span>Markdown source + preview</span><span>Explicit local saves</span></div></div></section>:
      <article aria-label="Notebook document">
        <div className="sheet-heading"><span>Markdown document</span><button disabled={busy||note.cells.length===0} onClick={()=>setPreviews(previews.size===note.cells.length ? new Set() : new Set(note.cells.map(c=>c.id)))}>{note.cells.length>0&&previews.size===note.cells.length?'Edit all cells':'Preview all cells'}</button></div>
        {note.cells.length===0?<section className="blank-notebook"><div className="empty-gutter" aria-hidden="true">01</div><div><h2>Begin with a question.</h2><p>Add your first Markdown cell. Use headings to organize ideas, lists for observations, and code blocks for notation.</p><button disabled={busy} onClick={()=>insert(0)}>＋ Add Markdown cell</button><small>No code execution. Just your notes.</small></div></section>:<>
          <div className="insertion"><button disabled={busy} onClick={()=>insert(0)}>＋ Insert Markdown above</button></div>
          {note.cells.map((c,i)=><React.Fragment key={c.id}><section className={`cell ${active===c.id?'selected':''}`} aria-label={`Markdown cell ${i+1}`} onFocusCapture={()=>setActive(c.id)}>
            <div className="gutter"><span>{String(i+1).padStart(2,'0')}</span><span className="gutter-type">MD</span></div>
            <div className="cell-body"><div className="cell-toolbar"><span className="cell-kind">Markdown <span className="editing-state">/ {previews.has(c.id)?'Preview':'Editing'}</span></span><div className="cell-actions">
              <div className="mode-switch" role="group" aria-label={`Cell ${i+1} view`}><button disabled={busy} aria-pressed={!previews.has(c.id)} onClick={()=>mode(c.id,false)}>Edit</button><button disabled={busy} aria-pressed={previews.has(c.id)} onClick={()=>mode(c.id,true)}>Preview</button></div>
              <button className="delete" aria-label={`Delete cell ${i+1}`} disabled={busy} onClick={()=>{if(confirm('Delete this cell? Save to make the change permanent.')) {edit({...note,cells:note.cells.filter(x=>x.id!==c.id).map((x,order)=>({...x,order}))});setPreviews(old=>{const next=new Set(old);next.delete(c.id);return next;});setActive(null);}}}>Delete</button></div></div>
              {previews.has(c.id)?<div className="prose" tabIndex={0} aria-label={`Markdown preview ${i+1}`}><Markdown skipHtml>{c.source||'*This cell is empty. Switch to Edit to start writing.*'}</Markdown></div>:<div className="source-wrap"><textarea id={`source-${c.id}`} aria-label={`Markdown source ${i+1}`} spellCheck={false} disabled={busy} value={c.source} placeholder={'# A research question\n\nWrite an observation, conjecture, or next step…'} onChange={e=>edit({...note,cells:note.cells.map(x=>x.id===c.id?{...x,source:e.target.value}:x)})}/><span className="source-hint">Markdown source</span></div>}
            </div></section><div className="insertion"><button disabled={busy} onClick={()=>insert(i+1)}>＋ Add Markdown cell</button></div></React.Fragment>)}
        </>}
        <div className="document-end">End of notebook <span aria-hidden="true">—</span> {note.cells.length} {note.cells.length===1?'cell':'cells'}</div>
      </article>}
    </main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
