// Pinned, review-only migration. Never writes either repository or sync-state.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {args,generated,normalize,plan,report,destination,json,hash} from './lib.mjs';
const options=args(process.argv.slice(2),{'--source':true,'--output':true});
const commit='fd3ece02c22a04cd45430d8a09c0235597f095c7';
if(!options['--source'])throw Error('--source required');
const git=(...a)=>execFileSync('git',['-C',options['--source'],...a],{maxBuffer:4*1024*1024});
if(git('rev-parse','origin/main').toString().trim()!==commit)throw Error('UI Lab origin/main moved; review the newer source before refreshing');
const files=new Map();
for(const row of git('ls-tree','-rz',commit).toString().split('\0').filter(Boolean)) {
  const match=/^100644 blob ([a-f0-9]{40})\t(.+)$/.exec(row);
  if(!match)throw Error('Unexpected source mode');
  files.set(match[2],normalize(match[2],git('cat-file','blob',match[1])));
}
const original=new Map(files);
try {plan({commit,files});throw Error('Expected the documented stale origin');}
catch(e){if(!e.message.includes('Incompatible origin'))throw e;console.log('Original source rejected:',e.message);}
const trusted=generated();
files.set('src/main.tsx',trusted.get('src/main.tsx'));
files.set('.ui-lab-origin.json',trusted.get('.ui-lab-origin.json'));
// Owner-approved semantic label plus nonvisual toolbar event-order repair.
const ui='src/ui/NotebookWorkspace.tsx';
const view=files.get(ui).toString();
if(view.split("'Edit all'").length!==2)throw Error('Unexpected UI-005 global action');
const corrected=view.replace("'Edit all'","'Edit selected'")
  .replace('onFocusCapture={() => handleSelectCell(c.id)}',"onFocusCapture={(e) => { if (!(e.target as HTMLElement).closest('button')) handleSelectCell(c.id); }}")
  .replace("closest('.delete')","closest('button')");
files.set(ui,Buffer.from(corrected));
const result=plan({commit,files});
console.log(JSON.stringify({simulationOnly:true,originalSource:commit,...report(result)},null,2));
if(options['--output']) {
  const output=destination(options['--output']);fs.mkdirSync(output);
  for(const name of ['src/main.tsx','.ui-lab-origin.json',ui]){fs.mkdirSync(path.dirname(path.join(output,name)),{recursive:true});fs.writeFileSync(path.join(output,name),files.get(name),{flag:'wx'});}
  fs.writeFileSync(path.join(output,'REVIEW.json'),json({simulationOnly:true,sourceCommit:commit,files:[...original].map(([name,bytes])=>({name,before:hash(bytes),after:hash(files.get(name))}))}));
}
