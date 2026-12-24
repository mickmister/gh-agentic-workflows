import { HOST_VERSION } from '../../src/grouped-goal/native-host/host.js';
import { logIdOf } from '@tanstack/ai-harness';
import { EventType, type AnyTextAdapter } from '@tanstack/ai';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { GoalStore } from '../../src/grouped-goal/store.js';
import { digest, type Catalog } from '../../src/grouped-goal/contracts.js';
import { ApplicationAuthority, type ProcessProof, type AuthorityAdapters } from '../../src/grouped-goal/application-authority/authority.js';
import { PostgresTarget } from '../../src/grouped-goal/application-authority/target.js';

export const pool = new pg.Pool({ connectionString:process.env.NATIVE_PG_URL });
const receiving = new pg.Pool({ connectionString:process.env.NATIVE_PG_URL });

export const schema = z.strictObject({ done:z.literal(true) });
const input = z.strictObject({ outcome:z.string(),source:z.strictObject({repository:z.string(),commit:z.string(),tree:z.string()}),contextRefs:z.array(z.string()) });
const workflow = { id:'feature',version:'1',definition:digest('def'),resources:digest('resources'),policy:digest('policy'),inputSchema:digest(z.toJSONSchema(input)),outputSchema:digest(z.toJSONSchema(schema)) };
const entry = { pin:workflow,notes:'test',context:[],requiredOutcomes:[],input,output:schema };

export const catalog: Catalog = { revision:digest([{...entry,input:z.toJSONSchema(input),output:z.toJSONSchema(schema)}]),workflows:[entry] };
const store = new GoalStore(pool,catalog);
const ceiling = { calls:40,tokens:10000,cost:10000,wall:10000 };

export const cost = { calls:1,tokens:25,cost:25,wall:25 };
export const proof = (): ProcessProof => ({reservation:randomUUID(),boot:randomUUID(),nonce:randomUUID()+randomUUID()});
export const closure={version:HOST_VERSION as typeof HOST_VERSION,packages:{'@tanstack/ai-harness':'0.10.0','@tanstack/ai':'1.16.0','@tanstack/ai-persistence':'1.2.0'},instructions:'Use durable_question then submit_result with value {done:true}.',resources:{},resultSchema:workflow.outputSchema,model:'scripted',tools:'question-result-v1'};
export const closureDigest=digest(closure);

export async function fixture(aggregate=true) {
  await store.migrate();
  const source = { repository:'isolated',commit:'a'.repeat(40),tree:'b'.repeat(40) };
  const start = { key:randomUUID(),workspace:'local',taskRefs:[{id:randomUUID(),revision:'1'}],outcome:'deliver',contextRefs:[] };
  const graph = { revision:'1',source,tasks:[{ref:start.taskRefs[0],requires:[],outcome:'deliver'}] };
  const {id:goal} = await store.start('caller',start,graph);
  const pass = await store.openPass(goal,'caller');
  const unit = { id:'u',tasks:start.taskRefs,workflow,requires:[],rationale:'one',input:{outcome:'deliver',source,contextRefs:[]},resultContract:'exact-source-check-independent-review/v1' as const };

  await store.accept('caller',pass,{ graphRevision:'1',source,catalogRevision:catalog.revision,rationale:'one',units:[unit],blocked:[] });
  await store.markAttempted((await store.dispatches(goal,'caller'))[0]);
  const closure = digest({workflow,source,role:'implementer',schema:workflow.outputSchema});
  const config = {workspace:'local',actor:'caller',principal:'worker',provider:'fixture',roles:{implementer:{principal:'worker',closure,schema,schemaDigest:workflow.outputSchema}},invocationBudget:ceiling,...(aggregate?{goalBudget:ceiling}:{})};
  const descriptor={protocol:2 as const,deployment:digest('deployment'),source:digest(source),resources:workflow.resources,model:digest('model'),tools:digest('tools'),result:workflow.outputSchema};
  const adapters:AuthorityAdapters=deploymentAdapters(descriptor);
  const authority = new ApplicationAuthority(store,config,adapters);

  await authority.migrate();
  const thread=randomUUID();
  const intent = {protocol:2 as const,goal,unit:'u',phase:'implement:0',role:'implementer',turn:'0',closure,context:closureDigest,native:{log:logIdOf({logId:thread}),thread,input:randomUUID(),incarnation:randomUUID()}};
  const key = await authority.admit(intent), p = proof();
  const targetName = randomUUID();
  const target = new PostgresTarget(authority,receiving,[targetName],cost);

  await target.migrate();

  async function permit() { await authority.reserve(key,p,descriptor);

    return authority.confirm(key,p,randomUUID()); }

  return {authority,key,p,target,targetName,permit,intent,config,goal,descriptor,adapters,unit,source,graph};
}

export function deploymentAdapters(descriptor:any):AuthorityAdapters {
  // Only occurrence/resource/legacy policy is fixture deployment policy. Native
  // inputs/waits/consumption are always actual PG observations.
  return {legacyClear:async()=>true,occurrence:async(_unit,generation,phase,turn,role)=> [1,2].includes(generation) && phase===`implement:${generation-1}` && ['0','next','second'].includes(turn) && role==='implementer' ? {phase,turn,role,context:closureDigest,repair:generation-1,resources:workflow.resources,descriptor}:undefined};
}

export async function closeSupport(){
  await receiving.end();await pool.end();

  if(receiving.totalCount||receiving.waitingCount||pool.totalCount||pool.waitingCount)throw Error('owned support pools not drained');

  return {receiving:receiving.totalCount,application:pool.totalCount};
}

export function scripted(start=0):AnyTextAdapter {
  let call=start;

  return {kind:'text',name:'provider-fixture',model:'scripted','~types':undefined as never,
    structuredOutput:async()=>{throw Error('not supported');},
    chatStream:async function*(){
      const n=call++, tool=n===0?'durable_question':'submit_result';

      if(n<2){
        yield {type:'TOOL_CALL_START',toolCallId:'tool-'+n,toolCallName:tool};
        yield {type:'TOOL_CALL_END',toolCallId:'tool-'+n,input:n===0?{}:{value:{done:true}}};
      }

      yield {type:EventType.RUN_FINISHED,threadId:'fixture',runId:'fixture-'+n,finishReason:n<2?'tool_calls':'stop'};
    }};
}
