import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {assert} from './core.ts';
import {prepareHosted,executeHosted} from './workflow-host.ts';
import {PrivateStore} from './storage.ts';
import {githubAPI} from './workflow-actions.ts';
import {digest} from './workflow-contract.ts';
import {developmentContext} from './development-context.ts';
import {output} from './workspace-host.ts';

async function main() {
  const env=process.env;
  assert(env.DEVELOPMENT_OPERATORS?.split(',').map(v=>v.trim()).includes(`github:${env.GITHUB_ACTOR_ID}`),'Trusted workflow operator required');
  const seed=developmentContext(JSON.parse(env.NUGS_WORKSPACE_SEED!),2);
  const apiRead=githubAPI(env.GITHUB_TOKEN!);
  const prepared=await prepareHosted(JSON.parse(env.WORKFLOW_REQUEST!),process.cwd(),env.GITHUB_REPOSITORY!,['pi-native','pi-text','execute-tests'],async pin=>{
    const value=await apiRead(`/repos/${pin.repository}/contents/${pin.path}?ref=${pin.commit}`);
    assert(value.type==='file' && value.encoding==='base64' && value.size<=128000,'Invalid pinned workflow blob');
    return Buffer.from(value.content,'base64').toString('utf8');
  });
  assert(prepared.request.workspace.handle===seed.workspace && prepared.request.workspace.ref===seed.workspace_ref,'Workflow workspace binding mismatch');
  const runId=digest({requestId:prepared.request.requestId}),requestDigest=digest(prepared.request),store=new PrivateStore();
  const key=`workflows/${runId}`,executionId=`${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`;
  // The common Actions concurrency group serializes this identity. The retained
  // fence prevents another attempt from replaying an uncertain invocation.
  assert(await store.admit(`${key}/admission.json`,{runId,requestDigest,executionId}),'Workflow already admitted; inspect the existing run');
  await store.put(`${key}/identity.json`,{runId,requestDigest,executionId,request:prepared.request},{create:true});
  output('result_reference',key);
  const token=env.GITHUB_TOKEN!;
  const api=async(path:string,body:unknown)=>{
    const response=await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`,{method:'POST',signal:AbortSignal.timeout(30000),headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','content-type':'application/json'},body:JSON.stringify(body)});
    assert(response.ok,'Workflow observation publication failed');return response.json();
  };
  let check:any;
  try {
    check=await api('/check-runs',{name:'Workflow observation',head_sha:env.GITHUB_SHA,external_id:`workflow:${runId}:${env.GITHUB_RUN_ID}`,status:'in_progress',output:{title:'Workflow running',summary:JSON.stringify({runId,requestDigest,executionId,status:'running'})}});
    process.env.DEVELOPMENT_OPERATION='run';
    process.env.DEVELOPMENT_ENGINE_COMMIT=env.GITHUB_SHA;
    process.env.REVIEW_WORKSPACE=seed.workspace;
    process.env.DEVELOPMENT_DEFAULT_CONTEXT='false';
    await mkdir(join(env.QRSPI_HOME!,'workflow'),{recursive:true,mode:0o700});
    const result=await executeHosted(prepared);
    const compact={runId,requestDigest,executionId,status:'completed',result,evidence:{reference:key,scope:'private',rawAccess:'authorized-host-only'}};
    await store.put(`${key}/result.json`,compact,{create:true});
    const response=await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/check-runs/${check.id}`,{method:'PATCH',signal:AbortSignal.timeout(30000),headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','content-type':'application/json'},body:JSON.stringify({status:'completed',conclusion:'success',output:{title:'Workflow completed; acceptance is workflow-owned',summary:JSON.stringify(compact)}})});
    assert(response.ok,'Workflow result observation failed');
    output('status','completed');output('report_url',result?.reportUrl ?? '');
  } catch(error) {
    await store.put(`${key}/failure.json`,{runId,requestDigest,executionId,status:'uncertain',message:error instanceof Error?error.message:'Workflow failed'}, {create:true},AbortSignal.timeout(5000)).catch(()=>{});
    if(check?.id) await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/check-runs/${check.id}`,{method:'PATCH',signal:AbortSignal.timeout(5000),headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','content-type':'application/json'},body:JSON.stringify({status:'completed',conclusion:'failure',output:{title:'Inspect retained workflow effects',summary:JSON.stringify({runId,requestDigest,executionId,status:'uncertain',evidence:{reference:key}})}})}).catch(()=>{});
    throw error;
  }
}
await main().catch(()=>{console.error('Workflow invocation failed; inspect retained effects without replay.');process.exitCode=1;});
