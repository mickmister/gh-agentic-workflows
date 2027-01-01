import { assert } from "./validation.ts";
import { object, text, pin, validateRequest, engine, type Request } from './execution-contract.ts';
import { Runs, type Provider, type Record as RunRecord } from './run-observations.ts';

export const operations = ['list','describe','validate','run','task','status','inspect','evidence','cancel','wait'] as const;
export type Name = typeof operations[number];
type Base = { schemaVersion: 1; operationId: string };
export type Operation = Base & (
  { operation: 'list' } |
   { operation: 'describe'; name: Name } | { operation: 'describe'; workflow: Request['workflow'] } |
  { operation: 'validate'; request: Request } |
  { operation: 'run'; runtime: string; request: Request } |
  { operation: 'task'; task: string } |
   { operation: 'status'|'inspect'|'cancel'|'evidence'; runId: string } |
  { operation: 'wait'; runId: string; timeoutSeconds: number }
);
export type Result = { schemaVersion: 1; operationId: string | null; operation: Name | null; methodologyAcceptance: null } & (
  { ok: true; value: unknown } | { ok: false; error: { code: 'INVALID'|'UNSUPPORTED'|'NOT_FOUND'|'CONFLICT'|'FAILED'; message: string } }
);

export function parseOperation(v: any): Operation {
  assert(v && operations.includes(v.operation), 'Unknown operation');
  const extra = ({list:[],describe:Object.hasOwn(v,'workflow')?['workflow']:['name'],validate:['request'],run:['runtime','request'],task:['task'],status:['runId'],inspect:['runId'],evidence:['runId'],cancel:['runId'],wait:['runId','timeoutSeconds']} as const)[v.operation as Name];

  object(v,['schemaVersion','operationId','operation',...extra]);
  assert(v.schemaVersion === 1,'Unsupported operation schemaVersion'); text(v.operationId);

  if(v.operation === 'describe') { if(Object.hasOwn(v,'workflow')) pin(v.workflow,true); else assert(operations.includes(v.name),'Unknown operation name'); }

  if(v.operation === 'validate' || v.operation === 'run') validateRequest(v.request);

  if(v.operation === 'run') text(v.runtime);

  if(v.operation === 'task') text(v.task);

  if(['status','inspect','evidence','cancel','wait'].includes(v.operation)) assert(typeof v.runId === 'string' && /^[a-f0-9]{64}$/.test(v.runId),'Invalid run ID');

  if(v.operation === 'wait') assert(Number.isFinite(v.timeoutSeconds) && v.timeoutSeconds >= 0 && v.timeoutSeconds <= 86400,'Invalid observation timeout');

  return v;
}

// Supplied ONLY by the trusted host, never by operation arguments. No registry,
// scheduler or lifecycle lives here: all mutations go through the existing Runs.
export type Host = {
  runs: Runs;
  catalog?: () => Promise<unknown[]>;
  describe?: (workflow: Request['workflow']) => Promise<unknown>;
  publishReview?: (input: unknown) => Promise<unknown>;
  execution?: { provider: Provider; cancel: boolean; capabilities: string[]; validate(request: Request): Promise<unknown> };
};

export function discovery(host: Host) {
  const execution = host.execution;

  return { engine, runtime: execution?.provider.runtime ?? null,
    capabilities: execution ? [...execution.capabilities] : [],
    operations: operations.map(name => ({name, supported: name === 'task' ? false : ['inspect','evidence','list','describe'].includes(name) ? true : name === 'cancel' ? Boolean(execution?.cancel) : Boolean(execution)})),
    executionMode:'explicit-pinned-workflow', taskChooser:false, docker:false, githubActions:execution?.provider.runtime==='github-actions', browser:false,
    wait:'observation-only', cancellation:'request-not-confirmation', discoveryScope:host.catalog?'configured-workflow-catalog':'configured-host-operations-not-workflow-catalog' };
}

class Unsupported extends Error {}

export async function dispatch(input: unknown, host: Host): Promise<Result> {
  let op: Operation;

  try { op = parseOperation(input); }
  catch { return {schemaVersion:1,operationId:null,operation:null,methodologyAcceptance:null,ok:false,error:{code:'INVALID',message:'Invalid operation envelope'}}; }

  const base = {schemaVersion:1 as const,operationId:op.operationId,operation:op.operation,methodologyAcceptance:null};

  try {
    let value: unknown;

    if(op.operation === 'list') value = {...discovery(host),...(host.catalog?{workflows:await host.catalog()}: {})};
    else if(op.operation === 'describe') {
      if('workflow' in op) { if(!host.describe) throw new Unsupported('Workflow descriptions unavailable');

        value=await host.describe(op.workflow); }
      else value = {...discovery(host).operations.find(o=>o.name===op.name),schemaVersion:1,engine,details: op.name === 'task' ? 'Authorized task chooser is not implemented; use an exact pinned workflow request' : 'Use the strict version 1 operation envelope; native YAML and workflow-local acceptance retain authority'};
    }
    else if(op.operation === 'task') throw new Unsupported('Authorized task chooser is not implemented');
    else if(op.operation === 'inspect') value = await host.runs.read(op.runId);
    else if(op.operation === 'evidence') { const record=await host.runs.read(op.runId);

      value={runId:record.runId,requestDigest:record.requestDigest,evidence:record.evidence ?? null,scope:'retained-observation',rawAccess:'authorized-host-only'}; }
    else {
      const execution = host.execution;

      if(!execution) throw new Unsupported('No execution provider configured');

      const provider = execution.provider;

      if(op.operation === 'validate') value = await execution.validate(op.request);
      else if(op.operation === 'run') {
        if(op.runtime !== provider.runtime) throw new Unsupported('Requested runtime is not configured; no fallback');

        await execution.validate(op.request); // Read-only authorization before durable intent.
        value = await host.runs.launch(op.request,provider);
      } else {
        const record: RunRecord = await host.runs.read(op.runId);

        assert(record.runtime === provider.runtime,'Transport mismatch');

        if(op.operation === 'cancel' && !execution.cancel) throw new Unsupported('Provider cancellation is not implemented');

        value = op.operation === 'wait' ? await host.runs.wait(op.runId,provider,op.timeoutSeconds) : await host.runs.refresh(op.runId,provider,op.operation === 'cancel');
      }
    }

    return {...base,ok:true,value};
  } catch(error: any) {
    // Do not expose subprocess commands, raw evidence, credentials or arbitrary
    // provider errors on an error path. Inspect is an explicitly private API.
    const code = error instanceof Unsupported ? 'UNSUPPORTED' : error?.code === 'ENOENT' ? 'NOT_FOUND' : error?.message === 'Request ID conflict' ? 'CONFLICT' : 'FAILED';

    return {...base,ok:false,error:{code,message:error instanceof Unsupported ? error.message : code === 'CONFLICT' ? 'Request ID conflict; not replayed' : code === 'NOT_FOUND' ? 'Run or pinned resource not found' : 'Operation failed; inspect private host evidence before retrying'}};
  }
}
