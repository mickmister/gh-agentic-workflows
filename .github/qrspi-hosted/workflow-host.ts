import {readFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse} from 'yaml';
import {Ajv} from 'ajv';
import {assert} from './core.ts';
import {path, object, validateRequest, digest, type Request} from './workflow-contract.ts';
import {localGit} from './workspace.ts';
import {assertSourceAgreement} from './workflow-provenance.ts';
import {executionTimeoutMs} from './execution-policy.ts';

export type HostedWorkflow = {request: Request; definition: string; graph: any; root: string; resources?: {path:string; text:string}[]; descriptor: {module: string; inputSchema: any; capabilities: string[];tool?:string; moduleSource?:string; outputSchema?:unknown; effects?:string; qualification?:string[]}};
/** Load workflow-owned binding resources; no graph/role scheduler in this host. */
export async function prepareHosted(input: unknown, root: string, repository: string, capabilities: string[], read?: (pin: Request['workflow'])=>Promise<string>) : Promise<HostedWorkflow> {
  const request=validateRequest(input);
  const runtime=request.runtime ?? request.workflow;
  assert(runtime.repository===repository && localGit(root,['rev-parse','HEAD'])===runtime.commit,'Pinned workflow/engine checkout mismatch');
  assertSourceAgreement(request);
  assert(!localGit(root,['status','--porcelain','--untracked-files=no']),'Engine checkout has tracked edits');
  path(request.workflow.path);
  const split=!!request.runtime;
  assert(!split || read,'Split workflow requires a pinned resource reader');
  const get=async(file:string)=>{
    path(file);
    const text=split ? await read!({...request.workflow,path:file}) : localGit(root,['show',`${request.workflow.commit}:${file}`]);
    assert(Buffer.byteLength(text)<=128000 && !text.includes('\0'),'Invalid workflow resource');
    return text;
  };
  if(split) {
    const catalog=JSON.parse(await get('.github/agent-workflows/catalog.json'));
    assert(Array.isArray(catalog) && catalog.length<=32 && catalog.some(entry=>entry.path===request.workflow.path),'Workflow not configured');
  }
  const definition=await get(request.workflow.path);
  const graph=parse(definition,{maxAliasCount:0});
  assert(graph?.schema_version==='1.0' && Array.isArray(graph.steps) && graph.workflow?.id,'Invalid native Spec Kit workflow');
  const descriptor=graph['x-host']; object(descriptor,['module','moduleSource','inputSchema','outputSchema','capabilities','tool','effects','qualification'],['module','inputSchema','capabilities']); path(descriptor.module);
  assert(descriptor.module.startsWith('.github/agent-workflows/') && descriptor.module.endsWith('.ts'),'Binding must be a Git-owned workflow resource');
  assert(!split || descriptor.moduleSource==='runtime','Split execution requires an installed runtime binding');
  const resources:{path:string;text:string}[]=[];
  if(split) {
    object(graph['x-portable'],['files','inputs'],['files']);
    const files=graph['x-portable'].files;
    assert(Array.isArray(files) && files.length<=32 && new Set(files).size===files.length,'Invalid resource closure');
    let total=Buffer.byteLength(definition);
    const owner=request.workflow.path.slice(0,request.workflow.path.lastIndexOf('/')+1);
    for(const file of files) {
      path(file); assert(file.startsWith(owner) && file!==request.workflow.path && !/\.ya?ml$/.test(file),'Escaping resource closure');
      const text=await get(file); total+=Buffer.byteLength(text);
      assert(total<=2048000,'Resource closure too large'); resources.push({path:file,text});
    }
  }
  const mode=localGit(root,['ls-tree',runtime.commit,'--',descriptor.module]);
  assert(/^100644 blob /.test(mode),'Missing or nonregular workflow binding');
  assert(Array.isArray(descriptor.capabilities) && descriptor.capabilities.every((c: string)=>capabilities.includes(c) && request.policy.capabilities.includes(c)),'Workflow capability not authorized');
  assert(request.policy.capabilities.every(c=>capabilities.includes(c)),'Request capability not authorized');
  const ajv=new Ajv({strict:true,allErrors:false});
  assert(ajv.compile(descriptor.inputSchema)(request.inputs),'Workflow inputs do not match the pinned input schema');
  return {request,definition,graph,root,descriptor,resources};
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
    executionTimeoutMs();
    const result=await module.run({request:prepared.request,definition:prepared.definition,resources:prepared.resources});
    executionTimeoutMs();
    return result;
  } finally {
    if(prior===undefined)delete process.env.WORKFLOW_EXECUTION_DEADLINE;
    else process.env.WORKFLOW_EXECUTION_DEADLINE=prior;
  }
}
export async function readCatalog(root: string, repository: string, commit: string) {
  const catalog=JSON.parse(await readFile(join(root,'.github/agent-workflows/catalog.json'),'utf8'));
  assert(Array.isArray(catalog) && catalog.length<=32,'Invalid workflow catalog');
  return Promise.all(catalog.map(async (entry:any)=>{
    object(entry,['path']); path(entry.path);
    const graph=parse(localGit(root,['show',`${commit}:${entry.path}`]),{maxAliasCount:0});
    return {id:graph.workflow.id,name:graph.workflow.name,workflow:{repository,commit,path:entry.path},
      inputSchema:graph['x-host']?.inputSchema,capabilities:graph['x-host']?.capabilities,tool:graph['x-host']?.tool,runtimes:['github-actions']};
  }));
}
