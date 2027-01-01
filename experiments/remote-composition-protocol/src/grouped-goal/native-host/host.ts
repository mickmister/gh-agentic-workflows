import { randomUUID } from 'node:crypto';
import { NativeObservations } from './observations.js';
import { createHarnessHost, defineHarness, durableTool, logIdOf } from '@tanstack/ai-harness';
import { toolDefinition, type AnyTextAdapter } from '@tanstack/ai';
import type { LogStore } from '@tanstack/ai-persistence';
import { z } from 'zod';
import { digest, equal } from '../contracts.js';
import type { ApplicationAuthority, Permit, CompletionOnly, Budget, InvocationIntent } from '../application-authority/authority.js';
import type { postgresNativePersistence } from '../native-persistence/index.js';

export const HOST_VERSION = 'harness-authority/1';
export type Closure = { version:typeof HOST_VERSION; packages:Record<string,string>; instructions:string; resources:Record<string,string>; resultSchema:string; model:string; tools:string };
export type NativeHostOptions = {
  authority:ApplicationAuthority; permit?:Permit; completion?:CompletionOnly; native:InvocationIntent['native'];
  persistence:ReturnType<typeof postgresNativePersistence>;
  closure:Closure; closureDigest:string; adapter:AnyTextAdapter;
  maxRequestBytes:number; maxOutputTokens:number; callBudget:Budget;
  /** Trusted provider receipt sink. A resolved iterator alone is not a usage report. */
  completedCall?: (call:string,input:unknown,kind:string)=>Promise<string>;
};

/** One admitted invocation per host. No registry, raw adapter or arbitrary tool callback
 * is exposed to the model. Deployment code owns and disposes both databases. */
export async function openNativeHost(o:NativeHostOptions) {
  if(o.closure.version!==HOST_VERSION || digest(o.closure)!==o.closureDigest) throw Error('resource closure mismatch');

  if(o.closure.packages['@tanstack/ai-harness']!=='0.10.0' || o.closure.packages['@tanstack/ai']!=='1.16.0' || o.closure.packages['@tanstack/ai-persistence']!=='1.2.0') throw Error('package closure mismatch');

  if(!Number.isSafeInteger(o.maxRequestBytes)||o.maxRequestBytes<1||!Number.isSafeInteger(o.maxOutputTokens)||o.maxOutputTokens<1) throw Error('invalid provider ceilings');

  if(Boolean(o.permit)===Boolean(o.completion))throw Error('exactly one authority required');

  const key=(o.permit??o.completion)!.invocation, log=o.persistence.stores.log;

  if(o.completion)await o.authority.checkCompletion(o.completion);

  let validResult=Boolean(await o.authority.retainedResult(key));
  const observations=new NativeObservations(o.authority,key,o.native,log);

  await observations.migrate();

  if(logIdOf({logId:o.native.thread})!==o.native.log) throw Error('native log/thread mismatch');

  // The accepted application record, not caller-provided native identities, selects the log.
  await o.authority.locked(key,async(db,row)=>{
    if(o.permit)await o.authority.checkPermit(db,o.permit);

    if(!equal(row.intent.native,o.native)) throw Error('native admission mismatch');

    if(row.intent.context!==o.closureDigest) throw Error('admitted closure mismatch');
  },Boolean(o.completion));
  await o.persistence.database.transaction(async db=>{
    await db.query(`create table if not exists ${o.persistence.database.table('host_manifests')}(invocation text primary key,log text unique not null,closure text not null,initialized boolean not null default false)`);
    await db.query(`insert into ${o.persistence.database.table('host_manifests')} values($1,$2,$3,false) on conflict do nothing`,[key,o.native.log,o.closureDigest]);
    const m=(await db.query(`select * from ${o.persistence.database.table('host_manifests')} where invocation=$1 for update`,[key])).rows[0];

    if(!m||m.log!==o.native.log||m.closure!==o.closureDigest) throw Error('pinned manifest mismatch');

    if(await log.getSnapshot({logId:o.native.log})) throw Error('unqualified snapshot disabled');

    const entries=await log.read({logId:o.native.log});

    if(m.initialized&&!entries.length) throw Error('missing pinned native history');

    if(entries.some((e,i)=>e.seq!==i+1||!e.record||typeof e.record.type!=='string')) throw Error('corrupt native history');

    if(!m.initialized&&entries.length) throw Error('unadmitted existing native history');
  });
  // A complete wrapper preserves the qualified adapter and disables snapshots/cuts.
  // No mutation of the qualified PG store's algorithms.
  const store:LogStore={
    append:async x=>{
      await o.persistence.database.pool.query(`update ${o.persistence.database.table('host_manifests')} set initialized=true where invocation=$1`,[key]);

      // Retain ownership before native run-node append; a lost append ack leaves
      // a conservative orphan mapping, never a fabricated native attempt.
      for(const record of x.records){
        if(record.type==='harness.run.node'){
          const r=record as unknown as {runId:string};

          await o.authority.locked(key,async db=>{
            await db.query('insert into aa_native_attempt_owners_v4 values($1,$2,$3,$4) on conflict do nothing',[key,r.runId,o.permit?.permit??null,o.permit?.fence??null]);
            const old=(await db.query('select permit,fence from aa_native_attempt_owners_v4 where invocation=$1 and run=$2',[key,r.runId])).rows[0];

            if(old.permit!==(o.permit?.permit??null)||Number(old.fence??0)!==(o.permit?.fence??0))throw Error('native attempt owner conflict');
          },true);
        }
      }

      return log.append(x);
    },read:x=>log.read(x),subscribe:x=>log.subscribe(x),
    acquireOwnership:x=>log.acquireOwnership(x),renewOwnership:x=>log.renewOwnership(x),releaseOwnership:x=>log.releaseOwnership(x),
    pinToWorkers:x=>log.pinToWorkers(x),markHostAlive:x=>log.markHostAlive(x),listLogsWithoutOwner:x=>log.listLogsWithoutOwner(x),
    offerInput:x=>log.offerInput(x),listOfferedInputs:x=>log.listOfferedInputs(x),getSnapshot:async()=>null,
    putSnapshot:async()=>{},truncate:async()=>{throw Error('unqualified snapshot cut disabled');},deleteLog:async()=>{throw Error('pinned lineage deletion denied');},
  };

  async function boundary(kind:string,input:unknown) {
    // reserveCall atomically rechecks app generation/cancel/seal/permit. Unknown
    // calls remain at their full worst-case reservation, including after restart.
    if(!o.permit)throw Error('completion-only: effects denied');

    const call=randomUUID(), fact={version:HOST_VERSION,kind,input};

    await o.authority.reserveCall(o.permit,call,fact,o.callBudget);
    const owner=(await o.persistence.database.pool.query(`select epoch,released,deleted,expires_at>clock_timestamp() as alive from ${o.persistence.database.table('hlog_owner')} where log_id=$1`,[o.native.log])).rows[0];

    if(!owner||!owner.alive||owner.deleted||owner.released||Number(owner.epoch)<=0) throw Error('native fence unavailable');

    return {call,input:fact,kind};
  }

  async function completed(fact:Awaited<ReturnType<typeof boundary>>){
    if(o.completedCall)await o.authority.reconcileCall(key,fact.call,await o.completedCall(fact.call,fact.input,fact.kind));
  }

  const bounded:AnyTextAdapter={...o.adapter,
    chatStream:async function*(options){
      if(Buffer.byteLength(JSON.stringify(options))>o.maxRequestBytes) throw Error('provider request ceiling');

      const fact=await boundary('model',{requestDigest:digest(options.messages)});

      yield* o.adapter.chatStream({...options,modelOptions:{...options.modelOptions,max_tokens:o.maxOutputTokens}});
      await completed(fact);
    },
    structuredOutput:async()=>{throw Error('independent result seal required; provider structured output disabled');},
    structuredOutputStream:undefined,
  };
  const question=durableTool(toolDefinition({name:'durable_question',description:'Ask the admitted nonsecret durable question',inputSchema:z.strictObject({}),outputSchema:z.string()}),async(_,{step})=>{
    const fact=await boundary('question',{});

    // The fixed question performs no external mutation; its durable wait is
    // observed independently. Completion here is the nonmutating tool entry.
    await completed(fact);

    return step.ask({name:'admitted-question',message:'Continue the admitted work?',schema:z.string()});
  });
  const result=durableTool(toolDefinition({name:'submit_result',description:'Submit the schema-bound final result',inputSchema:z.strictObject({value:z.json()}),outputSchema:z.json()}),async({value})=>{
    const receipt=await o.authority.nativeResult(key,value,o.permit,o.callBudget);

    validResult=true;

    return JSON.parse(JSON.stringify(receipt));
  },{replay:'safe'});
  const definition=defineHarness({name:'scoped-authority-v1',adapter:bounded,systemPrompts:[o.closure.instructions],tools:[question,result],
    durability:{recover:async ctx=>{
      if(ctx.input.inputId!==o.native.input||ctx.input.abortRequested)return;

      const seal=await o.authority.retainedResult(key);

        if(!seal)return;

      const entries=await log.read({logId:o.native.log});
      const results=entries.filter(e=>e.record.type==='harness.tool.result');
      // A seal does not settle another outstanding tool or an unrelated run.
      const starts=entries.filter(e=>e.record.type==='harness.tool.started');

      if(starts.some(e=>!results.some(r=>(r.record as any).toolCallId===(e.record as any).toolCallId)))return;

      const applied=entries.filter(e=>e.record.type==='harness.input.applied'&&(e.record as any).inputId===o.native.input).at(-1);

      if(!applied||(applied.record as any).operationId!==ctx.input.operationId)return;

      for(const entry of results){
        const r=entry.record as any;

        if(entry.seq<=applied.seq)continue;

        if(!entries.some(e=>e.seq>applied.seq&&e.seq<entry.seq&&e.record.type==='harness.tool.started'&&(e.record as any).toolCallId===r.toolCallId&&(e.record as any).name==='submit_result'))continue;

        let body;

          try{body=JSON.parse(r.message.content);}catch{continue;}

        if(equal(body,{receipt:seal.receipt}))return {action:'settle',outcome:'completed',loopStopped:true};
      }

      // No native result acknowledgement: replay safe result tool first.
      return;
    }},
    agentLoopStrategy:state=>!validResult&&state.iterationCount<50,
    // Installed AI does not consult strategy immediately after resumed tools.
    // This supported async hook covers that window and revalidates durable state.
    middleware:[{name:'independent-result-stop',onShouldContinue:async()=>{
      validResult=Boolean(await o.authority.retainedResult(key));

        return !validResult;
    }}]});
  const host=createHarnessHost({persistence:{stores:{log:store,sessions:o.persistence.stores.sessions}},log:{saveSnapshotAfter:{bytes:Number.MAX_SAFE_INTEGER,ms:2_147_483_647}},acceptInput:async input=>{
    if(!o.permit)throw Error('completion-only: new inputs denied');

    await o.authority.locked(key,async db=>{await o.authority.checkPermit(db,o.permit!);});

      return input;
  }});

  try {
    if(o.permit)await o.authority.attemptNative(o.permit);

    const session=await host.open(definition,{threadId:o.native.thread});
    // Native open writes the initial session record. Pin before any submission.
    const entries=await log.read({logId:o.native.log});

    if(entries.length) await o.persistence.database.pool.query(`update ${o.persistence.database.table('host_manifests')} set initialized=true where invocation=$1`,[key]);

    await observations.sync();
    // Read-only projection: raw native mutation/session entry is not public.
    const view=Object.freeze({snapshot:()=>session.snapshot(),settled:(input:{inputId:string})=>session.settled(input)});

    return {session:view,observations,readResult:()=>o.authority.retainedResult(key),send:()=>{
      const submitted=observations.promptIntent().then(async()=>{
        const turn=session.send('Perform the admitted work.',{inputId:o.native.input});
        const receipt=await turn.receipt;

        await observations.receipt(o.native.input,JSON.parse(JSON.stringify(receipt)));

        return receipt;
      });

      return {receipt:submitted};
    },
      answer:async(questionId:string,value:unknown,inputId:string)=>{
        const admitted=await observations.answerIntent(inputId,questionId,value);

        if(admitted.duplicate){const receipt=await observations.retainedReceipt(inputId);

          if(receipt){await observations.sync();

            return receipt;}}

        const receipt=await host.submit({harness:definition,threadId:o.native.thread,input:{op:'answer',questionId,value},inputId});

        await observations.receipt(inputId,JSON.parse(JSON.stringify(receipt)));

        return receipt;
      },
      resolve:async()=>{throw Error('unsupported: interrupt-group v3 mapping not qualified');},
      continueWithoutMessage:async()=>{throw Error('unsupported: continuation v3 mapping not qualified');},
      reconcile:async()=>{await observations.reconcileAttempts();

        return o.authority.consumeDue(100);},
      close:async()=>{await host.close({recoverable:true});await observations.reconcileAttempts();}};
  } catch(error) {await host.close({recoverable:true});

    throw error;}
}
