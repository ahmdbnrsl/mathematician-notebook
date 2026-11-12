import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {ROOT,BASELINE,STATE,json,hash,read,relative,manifest,bundle,generated,bootstrap,destination,snapshot,plan,apply} from './lib.mjs';

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(ROOT,'.ui-lab-tests-'));
  t.after(()=>{assert.ok(temp.startsWith(path.join(ROOT,'.ui-lab-tests-')));fs.rmSync(temp,{recursive:true,force:true});});
  const root=path.join(temp,'product');fs.mkdirSync(root);
  function put(name,bytes) {const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);}
  put('tools/ui-lab/sync-manifest.json',read(ROOT,'tools/ui-lab/sync-manifest.json'));
  for(const e of manifest().mappings)put(e.destination,read(ROOT,e.destination));
  fs.cpSync(path.join(ROOT,'tools/ui-lab/template'),path.join(root,'tools/ui-lab/template'),{recursive:true});
  for(const name of ['src/contracts/notebook-view.ts',...['README.md','newsreader-LICENSE.txt','inter-LICENSE.txt','ibm-plex-mono-LICENSE.txt'].map(n=>'public/fonts/'+n)])put('apps/web/'+name,read(ROOT,'apps/web/'+name));
  // Isolated test baseline uses current presentation, including a prospective import.
  // It never modifies or grants authority to the real product's trusted baseline.
  put(BASELINE,json({version:1,contractVersion:1,productCommit:'b'.repeat(40),files:Object.fromEntries([...bundle(root)].map(([n,b])=>[n,hash(b)]))}));
  put('apps/web/src/storage.ts','owner storage unchanged');
  return {temp,root,put,source:{commit:'a'.repeat(40),files:generated(root)}};
}
test('allowlisted changes, source trace, idempotence and unrelated preservation',t=>{
  const {root,source}=fixture(t); const key='src/ui/styles/notebook.css';
  source.files.set(key,Buffer.concat([source.files.get(key),Buffer.from('\n/* reviewed visual change */\n')]));
  const p=plan(source,root);assert.equal(p.changes.length,1);assert.equal(p.changes[0].operation,'modify');
  apply(p,root); assert.equal(hash(read(root,'apps/web/src/ui/styles/notebook.css')),hash(source.files.get(key)));
  assert.equal(read(root,'apps/web/src/storage.ts').toString(),'owner storage unchanged');
  assert.equal(JSON.parse(read(root,STATE)).sourceCommit,source.commit);
  const again=plan(source,root);assert.equal(again.changes.length,0);apply(again,root);
});
test('protected changes and unexpected additions reject before any write',t=>{
  const {root,source}=fixture(t);
  source.files.set('package.json',Buffer.from('{}'));assert.throws(()=>plan(source,root),/Protected/);
  source.files=generated(root);source.files.set('src/storage.ts',Buffer.from('bad'));assert.throws(()=>plan(source,root),/Unexpected addition/);
  assert.ok(!fs.existsSync(path.join(root,STATE)));
});
test('unauthorized deletion and missing font reject',t=>{
  const {root,source}=fixture(t);source.files.delete('src/ui/NotebookWorkspace.tsx');assert.throws(()=>plan(source,root),/deletion/);
  source.files=generated(root);source.files.delete('public/fonts/newsreader-latin-400-normal.woff2');assert.throws(()=>plan(source,root),/missing asset/);
  source.files=generated(root);source.files.set('public/fonts/newsreader-latin-400-normal.woff2',Buffer.from('not a font'));assert.throws(()=>plan(source,root),/Invalid WOFF2/);
});
test('traversal, Windows aliases and protected/type-invalid manifest reject',t=>{
  for(const name of ['../x','/x','C:/x','src\\x','src/../x','src/CON.txt','src/a.','src//x'])assert.throws(()=>relative(name));
  const {root,put}=fixture(t);const m=manifest();m.mappings[0].destination='apps/web/src/storage.ts';put('tools/ui-lab/sync-manifest.json',json(m));assert.throws(()=>manifest(root),/Protected/);
});
test('product conflict and changed-again conflict preserve unrelated data',t=>{
  const {root,put,source}=fixture(t);const key='src/ui/styles/notebook.css';
  source.files.set(key,Buffer.from('candidate'));const p=plan(source,root);
  put('apps/web/src/ui/styles/notebook.css','owner modification');
  assert.throws(()=>plan(source,root),/Product conflict/);assert.throws(()=>apply(p,root),/conflict before apply/);
  assert.equal(read(root,'apps/web/src/ui/styles/notebook.css').toString(),'owner modification');
});
test('incompatible origin, unexpected contract and interrupted apply fail closed',t=>{
  const {root,put,source}=fixture(t);source.files.set('.ui-lab-origin.json',json({version:9}));assert.throws(()=>plan(source,root),/Incompatible/);
  source.files=generated(root);put('tools/ui-lab/sync-pending.json','{}');assert.throws(()=>apply(plan(source,root),root),/Incomplete prior/);
});
test('UI journal changes are explicitly reported, never copied into product',t=>{
  const {root,source}=fixture(t);source.files.set('AI-STUDIO-PROGRESS.md',Buffer.from('UI-001 actual fixture review'));
  const p=plan(source,root);assert.deepEqual(p.labOnly,['AI-STUDIO-PROGRESS.md']);assert.equal(p.changes.length,0);
});
test('bootstrap is reproducible, dry-run has no effects and refuses existing or unsafe output',t=>{
  const {temp,root}=fixture(t);
  // Output safety uses the actual product root; generated temporary sibling is outside it.
  assert.throws(()=>destination(ROOT),/outside/);assert.throws(()=>destination(path.dirname(ROOT)),/ancestor/);
  assert.throws(()=>destination(path.join(ROOT,'apps','ui-lab')),/outside/);
  assert.throws(()=>destination(temp),/outside/);
  const files=generated(root);assert.deepEqual([...files], [...generated(root)]);
  // Reconstruct a minimal complete product snapshot for isolated bootstrap exercise.
  fs.cpSync(path.join(ROOT,'tools/ui-lab/template'),path.join(root,'tools/ui-lab/template'),{recursive:true});
  for(const name of ['src/contracts/notebook-view.ts',...['README.md','newsreader-LICENSE.txt','inter-LICENSE.txt','ibm-plex-mono-LICENSE.txt'].map(n=>'public/fonts/'+n)]) {
    const file=path.join(root,'apps/web',name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,read(ROOT,'apps/web/'+name));
  }
  const output=path.join(temp,'lab');const dry=bootstrap(output,{root,dryRun:true});assert.ok(!fs.existsSync(output));
  assert.deepEqual(bootstrap(output,{root}),dry);assert.throws(()=>bootstrap(output,{root}),/already exists/);
  assert.ok(!fs.existsSync(path.join(output,'.git')));assert.ok(!fs.existsSync(path.join(output,'src/storage.ts')));
  for(const name of ['src/ui/NotebookWorkspace.tsx','public/fonts/newsreader-LICENSE.txt'])assert.ok(fs.existsSync(path.join(output,name)));
});
test('symlink/junction destination and product ancestor are rejected',t=>{
  const {temp,root,source}=fixture(t);const target=path.join(temp,'linked');
  fs.symlinkSync(path.join(root,'apps/web/src/ui'),target,'junction');
  assert.throws(()=>read(temp,'linked/NotebookWorkspace.tsx'),/link/i);
  assert.throws(()=>destination(path.join(target,'new'),root),/link/i);
  const old=path.join(root,'apps/web/src/ui/styles');fs.renameSync(old,old+'-real');fs.symlinkSync(old+'-real',old,'junction');assert.throws(()=>plan(source,root),/link/i);
});
test('Git snapshot reads exact committed blob and rejects symlink modes / dirty source',t=>{
  const {temp}=fixture(t);const lab=path.join(temp,'git-fixture');fs.mkdirSync(lab);
  const run=(...args)=>execFileSync('git',['-C',lab,...args],{encoding:'utf8',stdio:['pipe','pipe','pipe']});
  run('init','--initial-branch=main');run('config','user.name','Local test');run('config','user.email','test@example.invalid');run('config','core.autocrlf','false');
  fs.writeFileSync(path.join(lab,'safe.css'),'/* fixture */');run('add','safe.css');run('-c','core.hooksPath=/dev/null','commit','-m','test fixture');
  const s=snapshot(lab);assert.equal(s.files.get('safe.css').toString(),'/* fixture */');assert.match(s.commit,/^[a-f0-9]{40}$/);
  fs.writeFileSync(path.join(lab,'unexpected.txt'),'untracked');assert.throws(()=>snapshot(lab),/clean/);fs.unlinkSync(path.join(lab,'unexpected.txt'));
  const oid=run('hash-object','-w','safe.css').trim();run('update-index','--add','--cacheinfo',`120000,${oid},link.css`);run('-c','core.hooksPath=/dev/null','commit','-m','unsafe mode');
  // Windows checkouts may represent a Git symlink as a regular file. Reject the
  // committed mode even with a clean worktree and no filesystem symlink.
  run('config','core.symlinks','false');fs.writeFileSync(path.join(lab,'link.css'),'/* fixture */');
  assert.equal(run('status','--porcelain'),'');assert.throws(()=>snapshot(lab),/symlink/);
});

test('bootstrap preserves accepted imported presentation and rejects stale provenance',t=>{
  const {root,source,put}=fixture(t);const key='src/ui/styles/notebook.css';
  source.files.set(key,Buffer.concat([source.files.get(key),Buffer.from('\n/* accepted */\n')]));
  apply(plan(source,root),root);
  assert.equal(hash(generated(root).get(key)),hash(source.files.get(key)));
  const state=JSON.parse(read(root,STATE));state.baselineId='stale';put(STATE,json(state));
  assert.throws(()=>generated(root),/provenance/);
});
