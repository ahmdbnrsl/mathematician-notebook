// Trusted local build packaging only. No downloads or user-selected paths.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const agent=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=path.resolve(agent,'../web/dist');
const parent=path.join(agent,'target/release');
const destination=path.join(parent,'notebook-web');
const hash=b=>createHash('sha256').update(b).digest('hex');
function regular(p,dir=false){const s=fs.lstatSync(p);if(s.isSymbolicLink()||(dir?!s.isDirectory():!s.isFile()))throw Error('Invalid bundle input');return s;}
regular(source,true);
const files=[];let total=0;
const brandFiles=new Set(['favicon.ico','sigmath-mark.webp',...[32,48,180,192,512].map(size=>'sigmath-icon-'+size+'.png')].map(name=>'brand/'+name));
for(const name of fs.readdirSync(source)) {
  if(name==='assets'||name==='fonts'||name==='brand'){regular(path.join(source,name),true);for(const a of fs.readdirSync(path.join(source,name)))files.push(name+'/'+a);}
  else files.push(name);
}
if(files.length>255)throw Error('Too many assets');
if([...brandFiles].some(name=>!files.includes(name)))throw Error('Incomplete Sigmath brand assets');
const entries=files.sort().map(name=>{
 if(!(name==='index.html'||brandFiles.has(name)||/^(assets|fonts)\/[A-Za-z0-9_.-]+\.(js|css|woff|woff2|ttf)$/.test(name)||/^fonts\/(README\.md|[a-z-]+-LICENSE\.txt)$/.test(name))||name.includes('..'))throw Error('Unexpected asset');
 const file=path.join(source,name);if(regular(file).size>2*1024*1024)throw Error('Asset too large');const bytes=fs.readFileSync(file);total+=bytes.length;
 if(total>16*1024*1024)throw Error('Bundle too large');return {path:name,bytes:bytes.length,sha256:hash(bytes)};
});
const template=fs.readFileSync(path.resolve(agent,'../web/index.html'),'utf8');
const theme=template.match(/<script>([^]*?)<\/script>/)?.[1];
const html=fs.readFileSync(path.join(source,'index.html'),'utf8');
if(!theme||[...html.matchAll(/<script>([^]*?)<\/script>/g)].length!==1||!html.includes(`<script>${theme}</script>`))throw Error('Unexpected inline script');
fs.mkdirSync(parent,{recursive:true});
// Refuse a linked target/ancestor before writing or replacing managed output.
for(let p=parent;p!==agent;p=path.dirname(p))regular(p,true);
if(fs.existsSync(destination))regular(destination,true);
const stage=fs.mkdtempSync(path.join(parent,'notebook-web-stage-'));
try {
 for(const e of entries){const dest=path.join(stage,e.path);fs.mkdirSync(path.dirname(dest),{recursive:true});const bytes=fs.readFileSync(path.join(source,e.path));if(bytes.length!==e.bytes||hash(bytes)!==e.sha256)throw Error('Input changed');fs.writeFileSync(dest,bytes);}
 fs.writeFileSync(path.join(stage,'manifest.json'),JSON.stringify({version:1,theme_script:hash(theme),files:entries}));
 // Preserve previous output until the new complete bundle is ready. Refuse unknown remnants.
 const old=path.join(parent,'notebook-web-previous');if(fs.existsSync(old))throw Error('Previous bundle requires inspection');
 if(fs.existsSync(destination))fs.renameSync(destination,old);
 try {fs.renameSync(stage,destination);}catch(e){if(fs.existsSync(old))fs.renameSync(old,destination);throw e;}
 if(fs.existsSync(old)) {if(path.dirname(fs.realpathSync(old))!==fs.realpathSync(parent))throw Error('Unsafe cleanup');fs.rmSync(old,{recursive:true});}
 console.log(`Packaged ${entries.length} assets, ${total} bytes; no runtime started.`);
} finally {if(fs.existsSync(stage)){if(path.dirname(fs.realpathSync(stage))!==fs.realpathSync(parent))throw Error('Unsafe staging cleanup');fs.rmSync(stage,{recursive:true});}}
