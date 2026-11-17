// Read build artifacts only; never launches a probe/worker or creates an approval.
import {readFileSync, writeFileSync, lstatSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {dirname, resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.length!==2 || process.platform!=='win32') throw Error('Fixed Windows build recording only');
if(process.env.RUSTFLAGS || process.env.CARGO_ENCODED_RUSTFLAGS) throw Error('Unexpected custom Rust flags');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const inspect=path=>{
  const absolute=join(root,path);
  if(!lstatSync(absolute).isFile() || lstatSync(absolute).isSymbolicLink()) throw Error(`Non-regular input: ${path}`);
  const bytes=readFileSync(absolute);
  if(bytes.length>16*1024*1024) throw Error('Artifact/input bound');
  return {path,bytes:bytes.length,sha256:hash(bytes)};
};
const identity=readFileSync(join(root,'src/runtime_coordinator/identity.rs'),'utf8');
const sourceBlock=identity.match(/const SOURCES: &[\s\S]*?= &(\[[\s\S]*?\]);/);
if(!sourceBlock) throw Error('Source allowlist missing');
const paths=[...sourceBlock[1].matchAll(/"([^"]+)"/g)].map(m=>m[1]);
if(paths.length!==19 || new Set(paths).size!==paths.length || paths.some(p=>p.includes('..'))) throw Error('Unexpected source list');
const build='target/host02c/build/x86_64-pc-windows-msvc/release';
const expected=['spike-ipc-probe.exe','spike-ipc-worker.exe'];
if(JSON.stringify(readdirSync(join(root,build)).filter(p=>p.toLowerCase().endsWith('.exe')).sort())!==JSON.stringify(expected)) throw Error('Unexpected build executables');
const command='cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --features runtime-ipc-spike --release --target x86_64-pc-windows-msvc --target-dir apps/local-agent/target/host02c/build --bin spike-ipc-worker --bin spike-ipc-probe';
const manifest={version:1,worker:'host-02c-rust-ipc-v1',revision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),rustc:execFileSync('rustc',['-Vv'],{encoding:'utf8'}).trim(),cargo:execFileSync('cargo',['--version'],{encoding:'utf8'}).trim(),target:'x86_64-pc-windows-msvc',profile:'release',features:'runtime-ipc-spike',command,os:os.version(),sources:paths.map(inspect),artifacts:['spike-ipc-worker.exe','spike-ipc-probe.exe'].map(p=>inspect(`${build}/${p}`))};
const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
const observerDir='target/host02c/observer/x86_64-pc-windows-msvc/release';
const observerNames=readdirSync(join(root,observerDir)).filter(p=>p.toLowerCase().endsWith('.exe'));
if(observerNames.length!==1 || observerNames[0]!=='spike-n01-observer.exe') throw Error('Unexpected observer executables');
const observer={...manifest,worker:'host-02c-n01-observer-v1',features:'n01-observer',
  command:'cargo build --manifest-path apps/local-agent/Cargo.toml --locked --offline --no-default-features --features n01-observer --release --target x86_64-pc-windows-msvc --target-dir apps/local-agent/target/host02c/observer --bin spike-n01-observer',
  sources:[...manifest.sources,inspect('src/subprocess/n01_observer.rs'),inspect('src/bin/spike-n01-observer.rs')],
  artifacts:[inspect(observerDir+'/spike-n01-observer.exe')]};
const observerBytes=Buffer.from(JSON.stringify(observer,null,2)+'\n');
writeFileSync(join(root,'target/host02c/observer-build.json'),observerBytes,{flag:'wx'});
writeFileSync(join(root,'target/host02c/proposed-manifest.json'),bytes,{flag:'wx'});
console.log(JSON.stringify({status:'PROPOSED; NOT EXECUTION APPROVAL',manifest_sha256:hash(bytes),revision:manifest.revision,rustc:manifest.rustc,cargo:manifest.cargo,artifacts:manifest.artifacts},null,2));
