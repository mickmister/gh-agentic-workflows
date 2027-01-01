import { bindWorkspace, executePrepared } from "../../../packages/workflow-runtime/src/hosted-execution.ts";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import {prepareHosted} from '../../../packages/workflow-runtime/src/workflow-binding.ts';
import {PrivateStore} from '../../../packages/workflow-runtime/src/storage.ts';
import {digest} from '../../../packages/workflow-runtime/src/execution-contract.ts';
import { workflowContext, selectWorkflowContext } from '../../../agent-workflows/qrspi/helpers/workflow-context.ts';
import { output } from "./workspace-host.ts";
import { authorizeOperation } from './authorize.ts';

async function main() {
  const env=process.env;

  await authorizeOperation(env);
  const seed=workflowContext(JSON.parse(env.NUGS_WORKSPACE_SEED!));
  const prepared=await prepareHosted(JSON.parse(env.WORKFLOW_REQUEST!),process.cwd(),env.GITHUB_REPOSITORY!,['pi-native','pi-text','execute-tests']);

  bindWorkspace(prepared, seed);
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

    assert(response.ok,'Workflow observation publication failed');

    return response.json();
  };

  let check:any;

  try {
    check=await api('/check-runs',{name:'Workflow observation',head_sha:env.GITHUB_SHA,external_id:`workflow:${runId}:${env.GITHUB_RUN_ID}`,status:'in_progress',output:{title:'Workflow running',summary:JSON.stringify({runId,requestDigest,executionId,status:'running'})}});
    selectWorkflowContext(seed.workspace, env.GITHUB_SHA!);
    const result=await executePrepared(prepared, env.WORKFLOW_HOME!);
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
