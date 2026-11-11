import {test} from 'node:test';
import assert from 'node:assert/strict';
import {configuration,publish} from './remote.mjs';
import {STATE} from './lib.mjs';

const env={UI_SYNC_TOKEN:'test-only',UI_READ_TOKEN:'test-only',GITHUB_REPOSITORY:'owner/product',UI_LAB_REPOSITORY:'owner/lab',UI_SYNC_ENABLED:'true',UI_LAB_BRANCH:'main',GITHUB_REF:'refs/heads/main'};
const head='b'.repeat(40), source='a'.repeat(40);
const proposal={sourceCommit:source,baselineId:'baseline',labOnly:[],changes:[{destination:'apps/web/src/ui/styles/notebook.css',bytes:Buffer.from('/* reviewed */')}],nextState:{version:1}};
function mock({branch=false,identical=false,diverged=false,move=false,existingPR=false}={}) {
  const calls=[];
  const api=async(repo,url,method='GET',body)=>{
    calls.push({repo,url,method,body});
    if(url==='git/ref/heads/main')return {object:{sha:repo===env.UI_LAB_REPOSITORY?source:move?'moved':head}};
    if(url===`git/commits/${head}`)return {tree:{sha:'base-tree'}};
    if(url==='git/blobs')return {sha:'blob'};
    if(url==='git/trees')return {sha:'candidate-tree'};
    if(url==='git/ref/heads/codex/ui-lab-sync')return branch?{object:{sha:'old-commit'}}:null;
    if(url==='git/commits/old-commit')return {tree:{sha:identical?'candidate-tree':'old-tree'},parents:[{sha:head}]};
    if(url.startsWith('compare/'))return {status:diverged?'diverged':'ahead'};
    if(url==='git/commits')return {sha:'candidate-commit'};
    if(url==='git/refs'||url==='git/refs/heads/codex/ui-lab-sync')return {};
    if(url.startsWith('pulls?'))return existingPR?[{number:3}]:[];
    if(url==='pulls'||url==='pulls/3')return {html_url:'https://github.com/owner/product/pull/3'};
    throw Error(`Unexpected API request: ${url}`);
  };
  return {api,calls};
}
test('missing credentials/configuration fail before any remote calls',async()=>{
  for(const key of ['UI_SYNC_TOKEN','UI_READ_TOKEN','UI_LAB_REPOSITORY']) {
    const bad={...env};delete bad[key];const m=mock();
    await assert.rejects(publish(proposal,{env:bad,head,api:m.api}),/Missing/);assert.equal(m.calls.length,0);
  }
  assert.throws(()=>configuration({...env,UI_SYNC_ENABLED:'false'}),/disabled/);
  assert.throws(()=>configuration({...env,GITHUB_REF:'refs/heads/feature'}),/trusted/);
  assert.throws(()=>configuration({...env,UI_LAB_REPOSITORY:'owner/product'}),/different/);
});
test('remote simulation publishes only approved blobs plus provenance; never main',async()=>{
  const m=mock();const result=await publish(proposal,{env,head,api:m.api});
  assert.equal(result.status,'pr-prepared');
  const tree=m.calls.find(c=>c.url==='git/trees');
  assert.deepEqual(tree.body.tree.map(f=>f.path),[proposal.changes[0].destination,STATE]);
  assert.deepEqual(m.calls.find(c=>c.url==='git/refs').body,{ref:'refs/heads/codex/ui-lab-sync',sha:'candidate-commit'});
  assert.equal(m.calls.filter(c=>c.url==='pulls'&&c.method==='POST').length,1);
  assert.ok(!m.calls.some(c=>c.url.includes('/merge')||c.body?.force===true));
});
test('identical integration updates existing PR without duplicate commit or ref',async()=>{
  const m=mock({branch:true,identical:true,existingPR:true});await publish(proposal,{env,head,api:m.api});
  assert.equal(m.calls.filter(c=>c.url==='git/commits'||c.url.startsWith('git/refs')).length,0);
  assert.equal(m.calls.filter(c=>c.url==='pulls/3'&&c.method==='PATCH').length,1);
  assert.equal(m.calls.filter(c=>c.url==='pulls'&&c.method==='POST').length,0);
});
test('pending/divergent integration and moving main fail without ref overwrite',async()=>{
  for(const options of [{branch:true,diverged:true},{move:true}]) {
    const m=mock(options);await assert.rejects(publish(proposal,{env,head,api:m.api}),/pending|moved/);
    assert.ok(!m.calls.some(c=>c.url.startsWith('git/refs')));
  }
});
test('merged integration advances fast-forward only; no-change has no writes',async()=>{
  const m=mock({branch:true});await publish(proposal,{env,head,api:m.api});
  assert.deepEqual(m.calls.find(c=>c.url==='git/refs/heads/codex/ui-lab-sync').body,{sha:'candidate-commit',force:false});
  const empty=mock();assert.equal((await publish({...proposal,changes:[]},{env,head,api:empty.api})).status,'no-change');
  assert.ok(empty.calls.every(c=>c.method==='GET'));
});
