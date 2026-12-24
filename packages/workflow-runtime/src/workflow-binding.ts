import {readFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse} from 'yaml';
import {Ajv} from 'ajv';
import { assert } from "./validation.ts";
import {path, object, validateRequest, digest, type Request} from './execution-contract.ts';
import {localGit} from './workspace-files.ts';
import { checkExecutionDeadline } from './deadline.ts';

export type HostedWorkflow = {request: Request; definition: string; graph: any; root: string; descriptor: {module: string; inputSchema: any; capabilities: string[];tool?:string}};

/** Load workflow-owned binding resources; no graph/role scheduler in this host. */
export async function prepareHosted(input: unknown, root: string, repository: string, capabilities: string[]) : Promise<HostedWorkflow> {
  const request=validateRequest(input);

  assert(request.workflow.repository===repository && localGit(root,['rev-parse','HEAD'])===request.workflow.commit,'Pinned workflow/engine checkout mismatch');
  assert(!localGit(root,['status','--porcelain','--untracked-files=no']),'Engine checkout has tracked edits');
  path(request.workflow.path);
  const definition=localGit(root,['show',`${request.workflow.commit}:${request.workflow.path}`]);
  const graph=parse(definition,{maxAliasCount:0});

  assert(graph?.schema_version==='1.0' && Array.isArray(graph.steps) && graph.workflow?.id,'Invalid native Spec Kit workflow');
  const descriptor=graph['x-host'];

  object(descriptor,['module','inputSchema','capabilities','tool'],['module','inputSchema','capabilities']); path(descriptor.module);
  assert(descriptor.module.startsWith('agent-workflows/') && descriptor.module.endsWith('.ts'),'Binding must be a Git-owned workflow resource');
  const mode=localGit(root,['ls-tree',request.workflow.commit,'--',descriptor.module]);

  assert(mode.startsWith('100644 blob '),'Missing or nonregular workflow binding');
  assert(Array.isArray(descriptor.capabilities) && descriptor.capabilities.every((c: string)=>capabilities.includes(c) && request.policy.capabilities.includes(c)),'Workflow capability not authorized');
  assert(request.policy.capabilities.every(c=>capabilities.includes(c)),'Request capability not authorized');
  const ajv=new Ajv({strict:true,allErrors:false});

  assert(ajv.compile(descriptor.inputSchema)(request.inputs),'Workflow inputs do not match the pinned input schema');

  return {request,definition,graph,root,descriptor};
}

export function describeHosted(prepared: HostedWorkflow) {
  return {id:prepared.graph.workflow.id,name:prepared.graph.workflow.name,workflow:prepared.request.workflow,
    definitionDigest:digest(prepared.definition),inputSchema:prepared.descriptor.inputSchema,capabilities:prepared.descriptor.capabilities,
    runtime:'github-actions',engine:'spec-kit',acceptance:'workflow-owned'};
}

export async function executeHosted(prepared: HostedWorkflow) {
  // One request-wide absolute budget, inherited by execution, authorship,
  // publication and analysis. No stage receives a fresh six-hour allowance.
  const prior=process.env.WORKFLOW_EXECUTION_DEADLINE;

  process.env.WORKFLOW_EXECUTION_DEADLINE=String(Math.min(Date.now()+prepared.request.policy.timeoutSeconds*1000,prior===undefined?Infinity:Number(prior)));

  try {
    const module=await import(pathToFileURL(resolve(prepared.root,prepared.descriptor.module)).href);

    assert(typeof module.run==='function','Workflow binding must export run');
    checkExecutionDeadline();
    const result=await module.run({request:prepared.request,definition:prepared.definition});

    checkExecutionDeadline();

    return result;
  } finally {
    if(prior===undefined)delete process.env.WORKFLOW_EXECUTION_DEADLINE;
    else process.env.WORKFLOW_EXECUTION_DEADLINE=prior;
  }
}

export async function readCatalog(root: string, repository: string, commit: string) {
  const catalog=JSON.parse(await readFile(join(root,'agent-workflows/catalog.json'),'utf8'));

  assert(Array.isArray(catalog) && catalog.length<=32,'Invalid workflow catalog');

  return Promise.all(catalog.map(async (entry:any)=>{
    object(entry,['path']); path(entry.path);
    const graph=parse(localGit(root,['show',`${commit}:${entry.path}`]),{maxAliasCount:0});

    return {id:graph.workflow.id,name:graph.workflow.name,workflow:{repository,commit,path:entry.path},
      inputSchema:graph['x-host']?.inputSchema,capabilities:graph['x-host']?.capabilities,tool:graph['x-host']?.tool,runtimes:['github-actions']};
  }));
}
