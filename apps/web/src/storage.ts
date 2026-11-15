import {nextUntitledTitle} from './notebookTitles';

export type Cell = { id: string; type: 'markdown'; source: string; order: number };
export type Notebook = { id: string; schema: 1; title: string; created: string; updated: string; revision: number; cells: Cell[] };
export function valid(value: unknown): value is Notebook {
 if (!value || typeof value !== 'object') return false;
 const n = value as Notebook;
 return typeof n.id === 'string' && !!n.id && n.schema === 1 && typeof n.title === 'string' && n.title.length > 0 && typeof n.created === 'string' && Number.isFinite(Date.parse(n.created)) && typeof n.updated === 'string' && Number.isFinite(Date.parse(n.updated)) && Number.isSafeInteger(n.revision) && n.revision >= 0 && Array.isArray(n.cells) && new Set(n.cells.map(c => c?.id)).size === n.cells.length && n.cells.every((c,i) => c && typeof c.id === 'string' && !!c.id && c.type === 'markdown' && typeof c.source === 'string' && c.order === i);
}
export function create(): Notebook { const now = new Date().toISOString(); return { id: crypto.randomUUID(), schema: 1, title: 'Untitled notebook', created: now, updated: now, revision: 0, cells: [] }; }
/** New-button creation only. Allocate the title and insert in one serialized transaction.
 * Ordinary saves and imported copies deliberately continue to allow duplicate titles.
 */
export async function saveNewNotebook(input: Notebook): Promise<Notebook> {
 const draft = structuredClone(input);
 if (!valid(draft) || draft.revision !== 0) throw new Error('Invalid new notebook.');
 const db = await open();
 return new Promise((resolve,reject)=>{
  let tx: IDBTransaction;
  try { tx = db.transaction('notebooks','readwrite'); }
  catch { db.close();reject(new Error('Notebook creation unavailable. Your draft remains open.'));return; }
  const store = tx.objectStore('notebooks');
  let saved: Notebook;
  const scan = store.getAll();
  scan.onsuccess = () => {
   const titles = scan.result.flatMap((value: unknown) =>
    value && typeof value === 'object' && 'title' in value && typeof value.title === 'string' ? [value.title] : []);
   saved = {...draft,title:nextUntitledTitle(titles),revision:1,updated:new Date().toISOString()};
   // Never overwrite an existing ID, even if its title differs.
   try { store.add(saved); } catch { tx.abort(); }
  };
  tx.oncomplete = () => {db.close();resolve(saved);};
  tx.onabort = () => {db.close();reject(new Error('Notebook creation failed. Your draft remains open.'));};
  tx.onerror = () => {};
 });
}
/** Atomic insert-only batch: add (never put) prevents overwriting concurrent data. */
export async function insertCopies(input: Notebook[]): Promise<Notebook[]> {
 const copies = structuredClone(input);
 if (!copies.every(n=>valid(n)&&n.revision===0)) throw new Error('Invalid import copies.');
 const saved = copies.map(n=>({...n,revision:1}));
 const db=await open();
 return new Promise((resolve,reject)=>{
  let tx: IDBTransaction;
  try { tx=db.transaction('notebooks','readwrite'); } catch { db.close(); reject(new Error('Import transaction unavailable.')); return; }
  tx.oncomplete=()=>{db.close();resolve(saved);};
  tx.onabort=()=>{db.close();reject(new Error('Import transaction aborted; no copies committed.'));};
  tx.onerror=()=>{};
  try { for(const n of saved) tx.objectStore('notebooks').add(n); }
  catch { tx.abort(); }
 });
}
function open(): Promise<IDBDatabase> { return new Promise((resolve,reject) => { const r = indexedDB.open('research-notebooks',1); r.onupgradeneeded=()=>r.result.createObjectStore('notebooks',{keyPath:'id'}); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); r.onblocked=()=>reject(new Error('Storage upgrade blocked. Close other notebook tabs.')); }); }
export async function list() { const db=await open(); return new Promise<{notebooks: Notebook[]; invalid: number}>((resolve,reject)=>{ const tx=db.transaction('notebooks'); const r=tx.objectStore('notebooks').getAll(); tx.oncomplete=()=>{db.close(); resolve({notebooks:r.result.filter(valid).sort((a,b)=>b.updated.localeCompare(a.updated)), invalid:r.result.filter(x=>!valid(x)).length});}; tx.onerror=()=>{db.close();reject(tx.error);}; }); }
export async function save(n: Notebook): Promise<Notebook> {
 if(!valid(n)) throw new Error('Notebook data is invalid; your edits have not been saved.');
 const db=await open(); return new Promise((resolve,reject)=>{ const tx=db.transaction('notebooks','readwrite'); const store=tx.objectStore('notebooks'); let reason='Storage write failed. Your edits remain open.'; let next: Notebook;
 const r=store.get(n.id); r.onsuccess=()=>{ const old: unknown=r.result; if((old !== undefined && (!valid(old)||old.revision!==n.revision)) || (old===undefined && n.revision!==0)){reason='Another tab changed this notebook. Your edits remain open. Copy them before reopening the saved version.';tx.abort();return;} next={...n,revision:n.revision+1,updated:new Date().toISOString()};store.put(next);};
 tx.oncomplete=()=>{db.close();resolve(next);};tx.onabort=()=>{db.close();reject(new Error(reason));}; tx.onerror=()=>{};
 });
}
