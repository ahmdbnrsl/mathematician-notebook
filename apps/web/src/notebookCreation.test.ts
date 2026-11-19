import 'fake-indexeddb/auto';
import {IDBFactory} from 'fake-indexeddb';
import {beforeEach,expect,it,vi} from 'vitest';
import {create,list,save,saveNewNotebook,insertCopies,type Notebook} from './storage';
import {prepareExport,prepareImport,commitImport} from './application/backup';

beforeEach(()=>{vi.stubGlobal('indexedDB',new IDBFactory());});
async function raw(change:(store:IDBObjectStore)=>void){
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('research-notebooks',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction('notebooks','readwrite');change(tx.objectStore('notebooks'));tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});}finally{db.close();}
}
it('numbers committed creation while retaining IDs, cells, schema and draft bytes',async()=>{
  const draft=create();draft.cells=[{id:'cell',type:'markdown',source:'Saved $x$',order:0}];const before=structuredClone(draft);
  const first=await saveNewNotebook(draft);const second=await saveNewNotebook(create());
  expect(first).toMatchObject({id:before.id,created:before.created,schema:before.schema,cells:before.cells,title:'Untitled notebook 1',revision:1});
  expect(Number.isFinite(Date.parse(first.updated))).toBe(true);expect(draft).toEqual(before);expect(second.title).toBe('Untitled notebook 2');
  expect((await list()).notebooks).toEqual(expect.arrayContaining([first,second]));
});
it('preserves legacy, custom and duplicate records and exported data exactly',async()=>{
  const old=await insertCopies(['Untitled notebook','User title  ','Untitled notebook 1','Untitled notebook 1','Untitled notebook 3'].map(title=>({...create(),title})));
  const exportedBefore=JSON.parse(await prepareExport(new Date('2026-11-15'))).notebooks as Notebook[];
  const fresh=await saveNewNotebook(create());expect(fresh.title).toBe('Untitled notebook 2');
  const exportedAfter=JSON.parse(await prepareExport(new Date('2026-11-15'))).notebooks as Notebook[];
  expect(exportedAfter.filter(n=>n.id!==fresh.id)).toEqual(exportedBefore);
  expect((await list()).notebooks.filter(n=>n.id!==fresh.id).sort((a,b)=>a.id.localeCompare(b.id))).toEqual([...old].sort((a,b)=>a.id.localeCompare(b.id)));
  // Explicit rename/save remains free to use an existing title.
  const renamed=await save({...fresh,title:'User title  '});expect(renamed.title).toBe('User title  ');
});
it('serializes concurrent creation across independent database connections',async()=>{
  const saved=await Promise.all(Array.from({length:12},()=>saveNewNotebook(create())));
  expect(new Set(saved.map(n=>n.title)).size).toBe(12);expect(new Set(saved.map(n=>n.id)).size).toBe(12);
  expect(new Set(saved.map(n=>n.title))).toEqual(new Set(Array.from({length:12},(_,i)=>`Untitled notebook ${i+1}`)));
  expect((await list()).notebooks).toHaveLength(12);
});
it('reuses a deleted slot without renumbering survivors',async()=>{
  const a=await saveNewNotebook(create());const b=await saveNewNotebook(create());const c=await saveNewNotebook(create());
  await raw(store=>{store.delete(b.id);});const fresh=await saveNewNotebook(create());expect(fresh.title).toBe('Untitled notebook 2');
  expect((await list()).notebooks).toEqual(expect.arrayContaining([a,c]));
});
it('honors committed imports without changing imported titles or copy semantics',async()=>{
  const originals=['Untitled notebook 1','Imported research','Untitled notebook'].map(title=>({...create(),title}));
  const text=JSON.stringify({format:'mathematical-research-notebook-backup',version:2,exportedAt:'2026-11-15',notebooks:originals});
  const copies=await commitImport(prepareImport(text));expect(copies.map(n=>n.title)).toEqual(originals.map(n=>n.title));expect(copies.every(n=>!originals.some(o=>o.id===n.id))).toBe(true);
  expect((await saveNewNotebook(create())).title).toBe('Untitled notebook 2');expect((await list()).notebooks).toEqual(expect.arrayContaining([...copies]));
});
it('failed insert neither overwrites an existing ID nor consumes a title',async()=>{
  const first=await saveNewNotebook(create());const duplicate={...create(),id:first.id};
  await expect(saveNewNotebook(duplicate)).rejects.toThrow('creation failed');expect((await list()).notebooks).toEqual([first]);
  expect((await saveNewNotebook(create())).title).toBe('Untitled notebook 2');
  await expect(saveNewNotebook(first)).rejects.toThrow('Invalid new notebook');
});
it('reserves string titles on unsupported records without rewriting them',async()=>{
  await list();const future={id:'future',schema:99,title:'Untitled notebook 1',opaque:'unchanged'};await raw(store=>{store.add(future);});
  expect((await saveNewNotebook(create())).title).toBe('Untitled notebook 2');expect((await list()).invalid).toBe(1);
  await raw(store=>{const r=store.get('future');r.onsuccess=()=>expect(r.result).toEqual(future);});
});
