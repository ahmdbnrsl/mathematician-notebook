import {pathToFileURL} from 'node:url';
import {ROOT,STATE,args,git,snapshot,plan,report,json} from './lib.mjs';

export function configuration(env) {
  for(const key of ['UI_SYNC_TOKEN','UI_READ_TOKEN','GITHUB_REPOSITORY','UI_LAB_REPOSITORY'])if(!env[key])throw Error(`Missing ${key}; no remote operation performed`);
  for(const key of ['GITHUB_REPOSITORY','UI_LAB_REPOSITORY'])if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env[key]))throw Error(`Invalid ${key}`);
  if(env.GITHUB_REPOSITORY.toLowerCase()===env.UI_LAB_REPOSITORY.toLowerCase())throw Error('Source and product must be different repositories');
  if(env.UI_SYNC_ENABLED!=='true' || env.UI_LAB_BRANCH!=='main' || env.GITHUB_REF!=='refs/heads/main')throw Error('Remote sync disabled or not running from trusted product main');
  return {product:env.GITHUB_REPOSITORY,source:env.UI_LAB_REPOSITORY,branch:'codex/ui-lab-sync'};
}
export function client(env) {
  return async (repo,resource,method='GET',body,optional=false) => {
    const token=repo===env.GITHUB_REPOSITORY?env.UI_SYNC_TOKEN:env.UI_READ_TOKEN;
    const response=await fetch(`https://api.github.com/repos/${repo}/${resource}`,{method,redirect:'error',signal:AbortSignal.timeout(15_000),headers:{Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    if(optional&&response.status===404)return null;
    if(!response.ok)throw Error(`GitHub ${method} ${resource}: HTTP ${response.status}`);
    return response.json();
  };
}
// Called only by trusted product code. UI Lab scripts/build files are never executed here.
export async function publish(p,{env=process.env,api,head}={}) {
  const cfg=configuration(env);api??=client(env);
  const main=await api(cfg.product,'git/ref/heads/main');
  if(main.object.sha!==head)throw Error('Product main moved; re-run dry-run against current main');
  const source=await api(cfg.source,'git/ref/heads/main');
  if(source.object.sha!==p.sourceCommit)throw Error('UI Lab main moved; review the new source SHA');
  if(!p.changes.length)return {status:'no-change',sourceCommit:p.sourceCommit};
  const base=await api(cfg.product,`git/commits/${head}`);
  const state={...p.nextState,sourceRepository:cfg.source,sourceBranch:'main'};
  const tree=[];
  for(const [name,bytes] of [...p.changes.map(c=>[c.destination,c.bytes]),[STATE,json(state)]]) {
    const blob=await api(cfg.product,'git/blobs','POST',{content:bytes.toString('base64'),encoding:'base64'});
    tree.push({path:name,mode:'100644',type:'blob',sha:blob.sha});
  }
  const built=await api(cfg.product,'git/trees','POST',{base_tree:base.tree.sha,tree});
  const ref=await api(cfg.product,`git/ref/heads/${cfg.branch}`,'GET',undefined,true);
  let commit;
  if(ref) {
    const old=await api(cfg.product,`git/commits/${ref.object.sha}`);
    if(old.tree.sha===built.sha && old.parents.length===1 && old.parents[0].sha===head) commit=ref.object.sha;
    else {
      const comparison=await api(cfg.product,`compare/${ref.object.sha}...${head}`);
      if(!['ahead','identical'].includes(comparison.status))throw Error('Integration branch has pending/different work. Review/merge or close and explicitly retire it before another sync; no force push.');
    }
  }
  if(!commit) {
    const created=await api(cfg.product,'git/commits','POST',{message:`chore(ui): integrate UI Lab ${p.sourceCommit}`,tree:built.sha,parents:[head]});commit=created.sha;
    // Recheck main before publishing a reference. Branch update is fast-forward only.
    if((await api(cfg.product,'git/ref/heads/main')).object.sha!==head)throw Error('Product main moved before publish; no branch updated');
    if(ref) await api(cfg.product,`git/refs/heads/${cfg.branch}`,'PATCH',{sha:commit,force:false});
    else await api(cfg.product,'git/refs','POST',{ref:`refs/heads/${cfg.branch}`,sha:commit});
  }
  const owner=cfg.product.split('/')[0];
  const prs=await api(cfg.product,`pulls?state=open&base=main&head=${encodeURIComponent(owner+':'+cfg.branch)}`);
  if(prs.length>1)throw Error('Multiple integration PRs found; manual reconciliation required');
  const body=`Imports only approved presentation paths from ${cfg.source}@${p.sourceCommit}.\n\nBaseline: ${p.baselineId}.\n\nRequired: secret-free frontend CI, AI Studio visual QA evidence and owner review. No automatic merge. Lab-only changes: ${p.labOnly.join(', ')||'none'}.`;
  const pr=prs.length?await api(cfg.product,`pulls/${prs[0].number}`,'PATCH',{body}):await api(cfg.product,'pulls','POST',{title:'chore(ui): integrate reviewed UI Lab presentation',head:cfg.branch,base:'main',body});
  return {status:'pr-prepared',sourceCommit:p.sourceCommit,commit,url:pr.html_url};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    configuration(process.env); // fail before local processing/network if credentials/config absent
    const options=args(process.argv.slice(2),{'--source':true});
    if(!options['--source'])throw Error('--source is required');
    const p=plan(snapshot(options['--source']),ROOT);
    console.log(JSON.stringify(report(p),null,2));
    console.log(await publish(p,{head:git(ROOT,['rev-parse','HEAD'])}));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
