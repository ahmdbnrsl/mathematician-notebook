import 'fake-indexeddb/auto';
import {describe,it,expect} from 'vitest';
import {create,list,save,valid} from './storage';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import Markdown from 'react-markdown';
describe('local notebooks',()=>{
 it('creates, renames, saves ordered cells and reopens',async()=>{let n=await save(create()); n.title='Prime observations';n.cells=[{id:crypto.randomUUID(),type:'markdown',source:'# First',order:0},{id:crypto.randomUUID(),type:'markdown',source:'Second',order:1}];n=await save(n);expect((await list()).notebooks.find(x=>x.id===n.id)).toEqual(n); n.cells=n.cells.slice(1).map((c,order)=>({...c,order}));n=await save(n);expect((await list()).notebooks.find(x=>x.id===n.id)?.cells).toEqual(n.cells);});
 it('rejects stale and simultaneous writes without overwriting',async()=>{const n=await save(create());const results=await Promise.allSettled([save({...n,title:'One'}),save({...n,title:'Two'})]);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);await expect(save(n)).rejects.toThrow('Another tab');});
 it('rejects malformed and future records',async()=>{expect(valid(null)).toBe(false);expect(valid({...create(),schema:2})).toBe(false);const n=create();n.cells=[{id:'x',type:'markdown',source:'',order:1}];expect(valid(n)).toBe(false);await expect(save(n)).rejects.toThrow('invalid');});
 it('leaves unsupported stored records untouched',async()=>{const db=await new Promise<IDBDatabase>((resolve)=>{const r=indexedDB.open('research-notebooks',1);r.onsuccess=()=>resolve(r.result);});await new Promise<void>((resolve)=>{const tx=db.transaction('notebooks','readwrite');tx.objectStore('notebooks').put({id:'bad-record',schema:99});tx.oncomplete=()=>resolve();});db.close();expect((await list()).invalid).toBeGreaterThan(0);});
});
describe('Markdown safety',()=>{
 it('renders headings lists code links and emphasis without raw HTML or unsafe URLs',()=>{const html=renderToStaticMarkup(createElement(Markdown,{skipHtml:true},'# Title\n\n- **bold**\n\n```js\nalert(1)\n```\n\n[safe](https://example.com) [bad](javascript:alert%281%29)\n\n<script>alert(1)</script><img src=x onerror=alert(1)>'));expect(html).toContain('<h1>Title</h1>');expect(html).toContain('<strong>bold</strong>');expect(html).toContain('<code');expect(html).toContain('https://example.com');expect(html).not.toMatch(/<script|<img|javascript:|onerror=/);});
});
