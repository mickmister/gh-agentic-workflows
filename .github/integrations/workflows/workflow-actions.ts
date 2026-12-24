import {execFileSync} from 'node:child_process';
import {parse} from 'yaml';
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import {object,path,validateRequest,digest} from '../../../packages/workflow-runtime/src/execution-contract.ts';
import {Runs,type Provider} from '../../../packages/workflow-runtime/src/run-observations.ts';
import type {Host} from '../../../packages/workflow-runtime/src/workflow-operation.ts';

export type ActionsConfig={repository:string;ref:string;workspace:{handle:string;ref:string};context:unknown;allowSourceEffects:boolean;actorId?:number};
export type ActionsAPI=(path:string,method?:string,body?:unknown,signal?:AbortSignal)=>Promise<any>;

export function githubAPI(token=process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? execFileSync('gh',['auth','token'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()):ActionsAPI {
  return async(path,method='GET',body,signal)=>{
    signal?.throwIfAborted(); const response=await fetch(`https://api.github.com${path}`,{method,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000),headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});

    assert(response.ok,`GitHub workflow transport rejected (${response.status})`);

    return response.status===204?undefined:response.json();
  };
}

export const actionsWorkflow='workflow-process.yml';

export function workflowRunName(requestId:string){return `Workflow ${requestId} · run`;}

export async function workflowCatalog(api:ActionsAPI,config:ActionsConfig,commit?:string) {
  const sha=commit ?? (await api(`/repos/${config.repository}/commits/${encodeURIComponent(config.ref)}`)).sha;

  assert(/^[a-f0-9]{40}$/.test(sha),'Invalid workflow engine pin');

  const read=async(file:string)=>{
    path(file); const value=await api(`/repos/${config.repository}/contents/${file}?ref=${sha}`);

    assert(value.encoding==='base64' && value.type==='file' && value.size<=128000,'Invalid pinned workflow resource');

    return Buffer.from(value.content,'base64').toString('utf8');
  };

  const catalog=JSON.parse(await read('agent-workflows/catalog.json'));

  assert(Array.isArray(catalog) && catalog.length<=32,'Invalid workflow catalog');

  return Promise.all(catalog.map(async(entry:any)=>{
    object(entry,['path']); const graph=parse(await read(entry.path),{maxAliasCount:0});

    assert(graph['x-host']?.inputSchema,'Workflow has no supported hosted binding');

    return {id:graph.workflow.id,name:graph.workflow.name,workflow:{repository:config.repository,commit:sha,path:entry.path},inputSchema:graph['x-host'].inputSchema,capabilities:graph['x-host'].capabilities,tool:graph['x-host'].tool,runtimes:['github-actions']};
  }));
}

export function actionsHost(runs:Runs,config:ActionsConfig,api:ActionsAPI=githubAPI()):Host {
  const provider:Provider={runtime:'github-actions',async launch(record) {
    // No retry on an ambiguous POST. Runs saved the intent before reaching here.
    await api(`/repos/${config.repository}/actions/workflows/${actionsWorkflow}/dispatches`,'POST',{ref:config.ref,inputs:{workspace:record.request.workspace.handle,'workspace-context':JSON.stringify(config.context),request:JSON.stringify(record.request),'allow-source-effects':config.allowSourceEffects}});

    return {id:record.runId,status:'dispatch-acknowledged'};
  },async status(record,signal) {
    const matches:any[]=[];

    if(record.provider?.url && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/[1-9]\d*$/.test(record.provider.url)) {
      matches.push(await api(`/repos/${config.repository}/actions/runs/${record.provider.id}`,'GET',undefined,signal));
    } else for(let page=1;page<=5;page++) {
      const result=await api(`/repos/${config.repository}/actions/workflows/${actionsWorkflow}/runs?branch=${encodeURIComponent(config.ref)}&event=workflow_dispatch&per_page=100&page=${page}`,'GET',undefined,signal);

      matches.push(...result.workflow_runs);

        if(result.workflow_runs.length<100)break;
    }

    const matched=matches.filter(run=>run.display_title===workflowRunName(record.requestId) && run.head_sha===record.request.workflow.commit && run.head_branch===config.ref && (!config.actorId || run.actor?.id===config.actorId) && run.event==='workflow_dispatch' && Date.parse(run.created_at)>=Date.parse(record.createdAt)-60000);

    if(matched.length!==1)return {state:'uncertain',provider:record.provider,evidence:{correlation:matched.length?'ambiguous':'not-yet-visible',noReplay:true}};

    const run=matched[0],state=run.status!=='completed'?(run.status==='queued'?'queued':'running'):run.conclusion==='cancelled'?'canceled':run.conclusion==='success'?'completed':'failed';
    const observations:any[]=[];

    for(let page=1;page<=10;page++) {
      const checks=await api(`/repos/${config.repository}/commits/${run.head_sha}/check-runs?filter=all&per_page=100&page=${page}`,'GET',undefined,signal);

      observations.push(...checks.check_runs.filter((check:any)=>check.external_id===`workflow:${record.runId}:${run.id}` && check.name==='Workflow observation' && check.app?.slug==='github-actions'));

      if(checks.check_runs.length<100)break;
    }

    let evidence:any={correlation:'verified',runId:run.id,attempt:run.run_attempt};

    if(observations.length===1 && observations[0].output?.summary) {
      const value=JSON.parse(observations[0].output.summary);

      assert(value.runId===record.runId && value.requestDigest===digest(record.request) && value.executionId===`${run.id}-${run.run_attempt}`,'Workflow observation binding mismatch');
      evidence={...evidence,...value};
    }

    const settled=run.status!=='completed' || observations.length===1 && observations[0].status==='completed' && ['completed','uncertain'].includes(evidence.status);

    return {state:settled?state:'uncertain',provider:{id:String(run.id),url:`https://github.com/${config.repository}/actions/runs/${run.id}`,status:run.status,conclusion:run.conclusion},evidence:{...evidence,...(!settled?{observation:'pending',noReplay:true}:{})}};
  },async cancel(record) {
    const current=await provider.status(record);

    assert(current.provider?.url,'Cannot cancel an uncorrelated run');

    if(current.provider?.status==='completed')return;

    await api(`/repos/${config.repository}/actions/runs/${current.provider!.id}/cancel`,'POST');
  }};

  return {runs,catalog:()=>workflowCatalog(api,config),describe:async(workflow)=>{
    assert(workflow.repository===config.repository,'Foreign workflow repository');const catalog=await workflowCatalog(api,config,workflow.commit); const selected=catalog.find(entry=>entry.workflow.path===workflow.path);

      assert(selected,'Workflow not configured');

      return selected;
  },execution:{provider,cancel:true,capabilities:['pi-native','pi-text','execute-tests'],async validate(input) {
    const request=validateRequest(input);

    assert(request.workflow.repository===config.repository && request.workspace.handle===config.workspace.handle && request.workspace.ref===config.workspace.ref,'Host workspace/repository authority mismatch');
    assert(request.sources.length===0,'Source references belong to the selected workflow inputs');
    const current=(await api(`/repos/${config.repository}/commits/${encodeURIComponent(config.ref)}`)).sha;

    assert(current===request.workflow.commit,'Dispatch ref moved; validate a fresh pinned request before admission');
    const catalog=await workflowCatalog(api,config,current); const selected=catalog.find(entry=>entry.workflow.path===request.workflow.path);

        assert(selected,'Workflow not configured');
    assert(selected.capabilities.every((capability:string)=>request.policy.capabilities.includes(capability as any)),'Missing workflow capability');
    const {Ajv}=await import('ajv');

        assert(new Ajv({strict:true}).compile(selected.inputSchema)(request.inputs),'Invalid workflow inputs');

    return {valid:true,...selected};
  }}};
}
