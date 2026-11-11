import {ROOT,BASELINE,STATE,manifest,baseline,bundle,read,hash} from './lib.mjs';
import fs from 'node:fs';
import path from 'node:path';
const m=manifest(), b=baseline(), files=bundle();
if(JSON.stringify([...files.keys()].sort())!==JSON.stringify(Object.keys(b.files).sort()))throw Error('Unexpected bootstrap file list; reviewed baseline refresh required');
const mapped=new Set(m.mappings.map(e=>e.source));
for(const [name,bytes] of files)if(!mapped.has(name)&&hash(bytes)!==b.files[name])throw Error(`Protected contract/template changed without baseline refresh: ${name}`);
if(fs.existsSync(path.join(ROOT,STATE))) {
  const state=JSON.parse(read(ROOT,STATE));
  if(state.version!==1||state.baselineId!==b.id||!/^[a-f0-9]{40}$/.test(state.sourceCommit))throw Error('Invalid sync provenance');
  for(const e of m.mappings)if(hash(read(ROOT,e.destination))!==state.files[e.source])throw Error(`Imported file differs from provenance: ${e.destination}`);
}
console.log(`Validated ${m.mappings.length} exact mappings, ${Object.keys(b.files).length} baseline files; ${BASELINE}`);
