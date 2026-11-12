import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const BASELINE = 'tools/ui-lab/baseline.json';
export const STATE = 'tools/ui-lab/sync-state.json';
const MAX_FILE = 4 * 1024 * 1024;
export const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function relative(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_.\/-]+$/.test(name) || name.split('/').some(s => !s || s === '.' || s === '..' || /[. ]$/.test(s) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(s))) throw Error(`Unsafe relative path: ${name}`);
  return name;
}
export function noLinks(file) {
  const absolute = path.resolve(file);
  const root = path.parse(absolute).root;
  let current = root;
  for (const part of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try { stat = fs.lstatSync(current); } catch (e) { if (e.code === 'ENOENT') break; throw e; }
    if (stat.isSymbolicLink()) throw Error(`Symbolic link/junction rejected: ${current}`);
  }
}
export function fileAt(root, name) { relative(name); const file=path.join(root,name); noLinks(file); return file; }
export function normalize(name, bytes) {
  if (name.endsWith('.woff2')) {
    if (bytes.length < 48 || bytes.toString('ascii',0,4) !== 'wOF2' || bytes.readUInt32BE(8) !== bytes.length) throw Error(`Invalid WOFF2 asset: ${name}`);
    return bytes;
  }
  return Buffer.from(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n'));
}
export function read(root, name) {
  const file=fileAt(root,name); const stat=fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE) throw Error(`Not a bounded regular file: ${name}`);
  return normalize(name,fs.readFileSync(file));
}
export function git(root, args) {
  return execFileSync('git',['-c','core.fsmonitor=false','-C',root,...args],{encoding:'utf8',maxBuffer:2*1024*1024,env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}}).trim();
}
export function manifest(root=ROOT) {
  const m=JSON.parse(read(root,'tools/ui-lab/sync-manifest.json'));
  if (m.version!==1 || m.contractVersion!==1 || m.deletions!=='reject' || !Array.isArray(m.mappings) || !Array.isArray(m.protectedPaths)) throw Error('Unsupported sync contract');
  const sources=new Set(), destinations=new Set();
  for(const entry of m.mappings) {
    relative(entry.source); relative(entry.destination);
    const ext=path.posix.extname(entry.source);
    if (!['.tsx','.css','.woff2'].includes(ext) || !m.allowedTypes.includes(ext) || path.posix.extname(entry.destination)!==ext || !entry.destination.startsWith('apps/web/') || m.protectedPaths.some(p=>entry.destination===p || entry.destination.startsWith(p.endsWith('/')?p:p+'/'))) throw Error(`Protected/type-invalid mapping: ${entry.source}`);
    for(const [set,value] of [[sources,entry.source],[destinations,entry.destination]]) {const key=value.toLowerCase();if(set.has(key))throw Error('Duplicate/case-colliding mapping');set.add(key);}
  }
  if (JSON.stringify(m.labOnlyMutable)!=='["AI-STUDIO-PROGRESS.md"]') throw Error('Unexpected lab-only allowlist');
  return m;
}
function walk(root, prefix='') {
  return fs.readdirSync(path.join(root,prefix)).sort().flatMap(name=>{
    const rel=prefix?`${prefix}/${name}`:name;
    const stat=fs.lstatSync(fileAt(root,rel));
    return stat.isDirectory()?walk(root,rel):[rel];
  });
}
export function bundle(root=ROOT) {
  const m=manifest(root), files=new Map();
  const template=fileAt(root,'tools/ui-lab/template');
  for(const name of walk(template)) {
    if (name.split('/').some(s=>['node_modules','dist','.git','.env'].includes(s)) || name.includes('.env.')) throw Error(`Unexpected template artifact: ${name}`);
    files.set(name,read(template,name));
  }
  for(const e of m.mappings) files.set(e.source,read(root,e.destination));
  files.set('src/contracts/notebook-view.ts',read(root,'apps/web/src/contracts/notebook-view.ts'));
  for(const name of ['README.md','newsreader-LICENSE.txt','inter-LICENSE.txt','ibm-plex-mono-LICENSE.txt']) files.set(`public/fonts/${name}`,read(root,`apps/web/public/fonts/${name}`));
  files.set('sync-manifest.json',read(root,'tools/ui-lab/sync-manifest.json'));
  return files;
}
export function baseline(root=ROOT) {
  const data=read(root,BASELINE), b=JSON.parse(data);
  if(b.version!==1 || b.contractVersion!==1 || !b.files) throw Error('Unsupported baseline');
  for(const [name,digest] of Object.entries(b.files)) { relative(name); if(!/^[a-f0-9]{64}$/.test(digest))throw Error('Invalid baseline hash'); }
  return { ...b, id:hash(data) };
}
export function makeBaseline(root=ROOT) {
  return {version:1,contractVersion:1,productCommit:git(root,['rev-parse','HEAD']),files:Object.fromEntries([...bundle(root)].sort(([a],[b])=>a.localeCompare(b)).map(([n,b])=>[n,hash(b)]))};
}
export function generated(root=ROOT) {
  const files=bundle(root), b=baseline(root);
  if(JSON.stringify(Object.keys(b.files).sort())!==JSON.stringify([...files.keys()].sort())) throw Error('Baseline file list changed: reviewed refresh required');
  const statePath=fileAt(root,STATE);
  const state=fs.existsSync(statePath)?JSON.parse(read(root,STATE)):null;
  if(state && state.baselineId!==b.id)throw Error('Incompatible export provenance');
  const mapped=new Set(manifest(root).mappings.map(e=>e.source));
  for(const [name,bytes] of files) if(hash(bytes)!==(mapped.has(name)?state?.files[name]??b.files[name]:b.files[name]))throw Error(`Product snapshot changed: ${name}; reviewed baseline refresh required`);
  files.set('.ui-lab-origin.json',json({version:1,contractVersion:1,baselineId:b.id,productCommit:b.productCommit}));
  return files;
}
export function destination(output, root=ROOT) {
  if(!output)throw Error('--output is required');
  const dir=path.resolve(output), product=path.resolve(root);
  noLinks(dir);
  const rel=path.relative(product,dir), reverse=path.relative(dir,product);
  if(dir===path.parse(dir).root || !rel || (!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)) || !reverse || (!reverse.startsWith('..'+path.sep)&&!path.isAbsolute(reverse))) throw Error('Output must be outside the product and not an ancestor/root');
  if(fs.existsSync(dir))throw Error('Destination already exists; refusing overwrite');
  if(!fs.statSync(path.dirname(dir)).isDirectory())throw Error('Output parent must already exist');
  return dir;
}
export function bootstrap(output,{dryRun=false,root=ROOT}={}) {
  const dir=destination(output,root), files=generated(root);
  const report={output:dir,files:[...files].map(([name,bytes])=>({path:name,bytes:bytes.length,sha256:hash(bytes)}))};
  if(dryRun)return report;
  fs.mkdirSync(dir); // exclusive creation; never merges with an existing workspace
  for(const [name,bytes] of files) {const target=fileAt(dir,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes,{flag:'wx'});}
  return report;
}
export function snapshot(source) {
  const root=path.resolve(source);noLinks(root);
  if(git(root,['status','--porcelain','--untracked-files=all']))throw Error('Source must be committed and clean (unexpected untracked files also reject)');
  const commit=git(root,['rev-parse','HEAD']);
  if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Expected full SHA-1 source commit');
  const files=new Map(); let total=0;
  const tree=execFileSync('git',['-C',root,'ls-tree','-rz',commit],{encoding:'utf8',maxBuffer:2*1024*1024,env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1'}});
  for(const row of tree.split('\0').filter(Boolean)) {
    const match=/^(100644) blob ([a-f0-9]{40})\t(.+)$/.exec(row);
    if(!match)throw Error('Source symlink, executable, submodule or invalid tree entry rejected');
    const [, ,oid,name]=match;relative(name);noLinks(path.join(root,name));
    const bytes=execFileSync('git',['-C',root,'cat-file','blob',oid],{maxBuffer:MAX_FILE,env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1'}});
    total+=bytes.length;if(total>16*1024*1024)throw Error('Source exceeds 16 MiB bound');
    files.set(name,normalize(name,bytes));
  }
  return {commit,files};
}
export function plan(snapshot,root=ROOT) {
  const m=manifest(root), b=baseline(root), {files,commit}=snapshot;
  if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Invalid source identity');
  const expected=new Set([...Object.keys(b.files),'.ui-lab-origin.json']);
  for(const name of files.keys()) {relative(name);if(!expected.has(name))throw Error(`Unexpected addition: ${name}`);}
  for(const name of expected)if(!files.has(name))throw Error(`Unauthorized deletion/missing asset: ${name}`);
  const origin=JSON.parse(files.get('.ui-lab-origin.json'));
  if(JSON.stringify(origin)!==JSON.stringify({version:1,contractVersion:1,baselineId:b.id,productCommit:b.productCommit}))throw Error('Incompatible origin/contract/baseline; controlled refresh required');
  const allowed=new Set(m.mappings.map(e=>e.source)), labOnly=[];
  for(const [name,digest] of Object.entries(b.files)) if(!allowed.has(name) && hash(files.get(name))!==digest) {
    if(m.labOnlyMutable.includes(name)) labOnly.push(name); else throw Error(`Protected file changed: ${name}`);
  }
  const stateFile=fileAt(root,STATE);
  const state=fs.existsSync(stateFile)?JSON.parse(read(root,STATE)):null;
  if(state && (state.version!==1 || state.baselineId!==b.id))throw Error('Sync state incompatible with baseline');
  const changes=[];
  for(const e of m.mappings) {
    const before=read(root,e.destination), bytes=normalize(e.source,files.get(e.source)), oldHash=hash(before), newHash=hash(bytes);
    const expectedHash=state?.files[e.source]??b.files[e.source];
    if(oldHash!==expectedHash)throw Error(`Product conflict: ${e.destination}`);
    if(oldHash!==newHash)changes.push({...e,operation:'modify',before:oldHash,after:newHash,bytes});
  }
  const nextState={version:1,baselineId:b.id,sourceCommit:commit,files:Object.fromEntries(m.mappings.map(e=>[e.source,hash(files.get(e.source))])),labOnly};
  return {sourceCommit:commit,baselineId:b.id,changes,labOnly,nextState};
}
export function report(p) {return {sourceCommit:p.sourceCommit,baselineId:p.baselineId,changes:p.changes.map(({bytes,...c})=>c),labOnly:p.labOnly};}
export function apply(p,root=ROOT) {
  const pending=fileAt(root,'tools/ui-lab/sync-pending.json');
  if(fs.existsSync(pending))throw Error('Incomplete prior sync: inspect sync-pending.json before recovery');
  for(const c of p.changes)if(hash(read(root,c.destination))!==c.before)throw Error(`Product conflict before apply: ${c.destination}`);
  if(!p.changes.length && fs.existsSync(fileAt(root,STATE)) && read(root,STATE).equals(json(p.nextState)))return;
  fs.writeFileSync(pending,json(report(p)),{flag:'wx'});
  // Per-file atomic replacement. A crash leaves the journal and blocks another apply.
  for(const [name,bytes] of [...p.changes.map(c=>[c.destination,c.bytes]),[STATE,json(p.nextState)]]) {
    const target=fileAt(root,name), temp=target+'.ui-lab-tmp';noLinks(temp);
    fs.writeFileSync(temp,bytes,{flag:'wx'});fs.renameSync(temp,target);
  }
  fs.unlinkSync(pending);
}
export function args(argv,flags) {
  const out={};for(let i=0;i<argv.length;i++){const name=argv[i];if(!Object.hasOwn(flags,name)||Object.hasOwn(out,name))throw Error(`Unknown/duplicate argument: ${name}`);out[name]=flags[name]?argv[++i]:true;if(flags[name]&&(!out[name]||out[name].startsWith('--')))throw Error(`Missing value: ${name}`);}return out;
}
