// Real fixed-origin Chromium requests. Only the reviewed, fixed QA sources are eligible for native UI automation.
const assert=require('node:assert/strict');
const path=require('node:path');
const {spawn}=require('node:child_process');
const samples=require('./lean-transport-samples.json');
module.exports=async function verifyLean({post,prep,key,pair,host,until,epoch}){
 const lean='/host/execution/lean/',python='/host/execution/python/';
 const [http,caps]=await post(lean+'capabilities',{version:1});assert.equal(http,200);
 assert.deepEqual(caps,{version:1,host_epoch:epoch,lean_available:true});
 const capture=(row,kind,record)=>console.log(JSON.stringify({row,kind,record}));
 capture('all','capabilities',caps);
 const bad=prep(samples.valid);
 assert.equal((await post(lean+'prepare',{...bad,source_sha256:'0'.repeat(64)}))[1].code,'digest_mismatch');
 assert.equal((await post(lean+'prepare',{...bad,host_epoch:'old'}))[1].code,'stale_epoch');
 const pendingPython=prep();
 assert.equal((await post(python+'prepare',pendingPython))[0],202);
 assert.equal((await post(lean+'prepare',prep(samples.valid)))[1].code,'busy');
 for(const op of ['status','cancel']) assert.equal((await post(lean+op,key(pendingPython)))[0],404);
 await post(python+'cancel',key(pendingPython));
 await until(async()=>(await post(python+'status',key(pendingPython)))[1].state==='cancelled');
 const rows=[
 ['decline','valid','deny','denied'],['modus','valid','run','completed'],
 ['invalid','invalid','run','lean_error'],['syntax','syntax','run','lean_error'],
 ['sorry','sorry','run','completed'],['admit','admit','run','completed'],
 ['axiom','axiom','run','completed'],['import','missing','run','lean_error'],
 ['timeout','sleep','run','timed_out'],['cancel','sleep','watchLean','cancelled'],
 ['shutdown','sleep','watchLean',null]
 ];
 for(const [row,fixture,action,state] of rows){
    const input=prep(samples[fixture]);const [status,active]=await post(lean+'prepare',input);
    assert.equal(status,202,row);assert.equal(active.state,'awaiting_review');assert.equal(Object.keys(active).length,8);
    capture(row,'prepare',input);capture(row,'active',active);
    const k=key(input);
    const duplicate=await post(lean+'prepare',input);assert.equal(duplicate[0],409);capture(row,'duplicate',duplicate[1]);
    assert.equal((await post(python+'prepare',prep()))[1].code,'busy');
    for(const op of ['status','cancel'])assert.equal((await post(python+op,k))[0],404);
    const driver=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'test-transport-window.ps1'),host.pid,input.request_id,input.source_sha256,action,'Lean'],{windowsHide:true});
    let output='';driver.stdout.on('data',b=>output+=b);driver.stderr.pipe(process.stderr);
    const exit=new Promise(resolve=>driver.once('exit',resolve));
    if(action==='watchLean'){
       await until(()=>output.includes('lean-ready'));
       const running=await post(lean+'status',k);assert.equal(running[1].state,'running');capture(row,'running',running[1]);
       if(row==='shutdown')host.stdin.write('stop\n');
       else {const cancelled=await post(lean+'cancel',k);assert.equal(cancelled[1].state,'cancel_requested');capture(row,'cancel_requested',cancelled[1]);}
    }
    assert.equal(await exit,0,row);
    if(!state){await until(()=>host.exitCode!==null);assert.equal(host.exitCode,0);break;}
    const r=await until(async()=>{const [s,v]=await post(lean+'status',k);assert.equal(s,200);return !['awaiting_review','running','cancel_requested'].includes(v.state)&&v},18000);
    capture(row,'terminal',r);assert.equal(r.state,state,row);assert.equal(Object.keys(r).length,16);
    assert.equal(r.request_id,k.request_id);assert.equal(r.source_sha256,input.source_sha256);
    assert.deepEqual((await post(lean+'cancel',k))[1],r);
    if(state==='denied')assert.equal(r.exit_code,null);
    else {assert.equal(r.cleanup_confirmed,true);assert.equal(r.pipes_closed,true);}
    if(state==='completed')assert.equal(r.exit_code,0);
    if(['invalid','syntax','import','sorry','admit'].includes(row)){
       const severity=state==='lean_error'?'error':'warning';
       assert.ok(r.stdout.data.split('\n').filter(Boolean).map(s=>JSON.parse(s)).some(d=>d.severity===severity && typeof d.data==='string'));
    }
    if(row==='decline'){await pair();assert.equal((await post(lean+'status',k))[0],404);assert.equal((await post(lean+'cancel',k))[0],404);}
 }
};
