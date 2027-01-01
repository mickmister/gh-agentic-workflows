import { z } from 'zod';
import { digest, equal } from '../contracts.js';
import type { ApplicationAuthority, InvocationIntent } from '../application-authority/authority.js';
import type { LogStore } from '@tanstack/ai-persistence';

/** Installed Harness 0.10 log codec. This is deliberately separate from the
 * fixture v2 one-input/one-operation contract. `session` is a scope, not a run. */
export const NATIVE_CODEC = 'harness-0.10/authority-3';
const text=z.string().min(1);
const base=z.object({type:text}).passthrough();
const codecs:Record<string,z.ZodType>={
  'harness.input':z.object({type:z.literal('harness.input'),inputId:text,input:z.object({op:text}).passthrough(),at:z.number()}).passthrough(),
  'harness.run.node':z.object({type:z.literal('harness.run.node'),runId:text,kind:text,inputId:text.optional()}).passthrough(),
  'harness.input.applied':z.object({type:z.literal('harness.input.applied'),inputId:text,operationId:text,attempt:z.number().int().positive()}).passthrough(),
  'harness.wait':z.object({type:z.literal('harness.wait'),wait:z.object({waitId:text,kind:text,runId:text}).passthrough(),at:z.number()}).passthrough(),
  'harness.wait.settled':z.object({type:z.literal('harness.wait.settled'),waitId:text,outcome:z.enum(['answered','cancelled','expired']),at:z.number(),value:z.json().optional()}).passthrough(),
};

function check(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}

export class NativeObservations {
  constructor(readonly authority:ApplicationAuthority,readonly invocation:string,readonly native:InvocationIntent['native'],readonly log:LogStore){}
  async migrate(){
    await this.authority.store.transaction(async db=>{
      await db.query("select pg_advisory_xact_lock(hashtextextended('native_observations_v3',0))");
      await db.query(`create table if not exists aa_native_records_v3(invocation text not null references aa_invocations(id),codec text not null,seq bigint not null,reference text unique not null,record jsonb not null,primary key(invocation,seq));
        create table if not exists aa_native_inputs_v3(invocation text not null references aa_invocations(id),input text not null,body jsonb not null,wait_reference text,obligation text,primary key(invocation,input));
        create table if not exists aa_native_attempt_owners_v4(invocation text not null references aa_invocations(id),run text not null,permit text,fence bigint,primary key(invocation,run));
        create table if not exists aa_native_receipts_v3(invocation text not null,input text not null,reference text not null,receipt jsonb not null,primary key(invocation,reference));`);
    });
  }
  reference(seq:number){return digest([NATIVE_CODEC,this.invocation,this.native,seq]);}
  async records(){return (await this.authority.store.pool.query('select seq,reference,record from aa_native_records_v3 where invocation=$1 order by seq',[this.invocation])).rows as {seq:string;reference:string;record:any}[];}
  async sync(){
    const entries=await this.log.read({logId:this.native.log});

    await this.authority.locked(this.invocation,async(db,row)=>{
      check(equal(row.intent.native,this.native),'native observation identity conflict');
      const old=(await db.query('select seq,record from aa_native_records_v3 where invocation=$1 order by seq',[this.invocation])).rows;

      check(entries.length>=old.length,'missing observed native history');

      for(let i=0;i<entries.length;i++){
        const e=entries[i];

        check(e.seq===i+1,'native observation sequence conflict');
        base.parse(e.record);codecs[e.record.type]?.parse(e.record);

        if(old[i]){check(equal(old[i].record,e.record),'immutable native record conflict');continue;}

        await db.query('insert into aa_native_records_v3 values($1,$2,$3,$4,$5)',[this.invocation,NATIVE_CODEC,e.seq,this.reference(e.seq),e.record]);

        if(e.record.type==='harness.input'){
          const r=e.record as any;
          const prior=(await db.query('select body from aa_native_inputs_v3 where invocation=$1 and input=$2',[this.invocation,r.inputId])).rows[0];

          if(prior)check(equal(prior.body,r.input),'native input body conflict');
          else {
            check(r.inputId===this.native.input && r.input.op==='prompt','missing admitted control mapping');
            await db.query('insert into aa_native_inputs_v3 values($1,$2,$3,null,null)',[this.invocation,r.inputId,r.input]);
          }
        }
      }

      // Consumption is a conjunction of actual application and exact question
      // outcome, never an immediate queued receipt or a reconstructed fake run.
      const controls=(await db.query('select * from aa_native_inputs_v3 where invocation=$1 and obligation is not null',[this.invocation])).rows;

      for(const c of controls){
        const input=entries.find(e=>e.record.type==='harness.input'&&(e.record as any).inputId===c.input);
        const applied=entries.find(e=>e.record.type==='harness.input.applied'&&(e.record as any).inputId===c.input);
        const outcome=entries.find(e=>e.record.type==='harness.wait.settled'&&(e.record as any).waitId===c.body.questionId&&(e.record as any).outcome==='answered'&&equal((e.record as any).value,c.body.value));

        if(!input||!applied||!outcome)continue;

        check(input.seq<outcome.seq&&input.seq<applied.seq,'control application order conflict');
        const evidence={codec:NATIVE_CODEC,input:this.reference(input.seq),applied:this.reference(applied.seq),outcome:this.reference(outcome.seq),wait:c.wait_reference};
        const updated=await db.query('update aa_obligations set done=true,error=null where id=$1 and not done returning id',[c.obligation]);

        if(updated.rowCount)await this.authority.history(db,this.invocation,'native-control-consumed-v3',evidence);
      }
    },true);
  }
  /** Finite positive-evidence pass. A run completion settles only its bound
   * receiving permit; every call/effect has a separate reconciliation protocol. */
  async reconcileAttempts(){
    await this.sync();

    return this.authority.locked(this.invocation,async(db)=>{
      const rows=await this.records();const settled:string[]=[];
      const owners=(await db.query('select * from aa_native_attempt_owners_v4 where invocation=$1',[this.invocation])).rows;

      for(const owner of owners){
        if(!owner.permit)continue;

        const node=rows.find(r=>r.record.type==='harness.run.node'&&r.record.runId===owner.run&&r.record.inputId===this.native.input);
        const applied=rows.find(r=>r.record.type==='harness.input.applied'&&r.record.operationId===owner.run&&r.record.inputId===this.native.input);
        const end=rows.find(r=>r.record.type==='harness.input.settled'&&r.record.operationId===owner.run&&r.record.inputId===this.native.input&&r.record.outcome==='completed');

        if(!node||!applied||!end)continue;

        const siblings=owners.filter(o=>o.permit===owner.permit);

        if(siblings.some(o=>!rows.some(r=>(r.record.type==='harness.input.settled'&&r.record.operationId===o.run)||
          (r.record.type==='harness.run.update'&&r.record.runId===o.run&&['failed','completed','cancelled'].includes(r.record.patch?.status)))))continue;

        const evidence={codec:NATIVE_CODEC,node:node.reference,applied:applied.reference,settled:end.reference,run:owner.run,permit:owner.permit,fence:Number(owner.fence)};
        const updated=await db.query("update aa_native_starts set state='settled',evidence=$4 where invocation=$1 and permit=$2 and fence=$3 and state in ('attempted','observed','unknown') returning permit",[this.invocation,owner.permit,owner.fence,evidence]);

        if(updated.rowCount){
          const oid=digest([this.invocation,'native-start',{permit:owner.permit,fence:Number(owner.fence)}]);

          await db.query('update aa_obligations set done=true,error=null where id=$1',[oid]);
          await this.authority.history(db,this.invocation,'native-attempt-completed-v4',evidence);settled.push(owner.run);
        }
      }

      return settled;
    },true);
  }
  async promptIntent(){
    const body={op:'prompt',message:'Perform the admitted work.',busy:'queue'};

    await this.authority.locked(this.invocation,async db=>{
      const old=(await db.query('select body from aa_native_inputs_v3 where invocation=$1 and input=$2',[this.invocation,this.native.input])).rows[0];

      if(old)check(equal(old.body,body),'original prompt intent conflict');
      else await db.query('insert into aa_native_inputs_v3 values($1,$2,$3,null,null)',[this.invocation,this.native.input,body]);
    });
  }
  /** Multiple immutable run nodes belong to one prompt. Question attribution
   * stays on its original run, even when the application resumes in another. */
  async lineage(){
    const rows=await this.records();

    return {codec:NATIVE_CODEC,native:this.native,
      attempts:rows.filter(e=>e.record.type==='harness.run.node'&&e.record.inputId===this.native.input),
      applications:rows.filter(e=>e.record.type==='harness.input.applied'),
      waits:rows.filter(e=>e.record.type==='harness.wait'),
      outcomes:rows.filter(e=>e.record.type==='harness.wait.settled')};
  }
  async answerIntent(input:string,questionId:string,value:unknown){
    text.parse(input);text.parse(questionId);z.json().parse(value);await this.sync();
    const body={op:'answer',questionId,value};

    return this.authority.locked(this.invocation,async(db,row)=>{
      const prior=(await db.query('select * from aa_native_inputs_v3 where invocation=$1 and input=$2',[this.invocation,input])).rows[0];

      if(prior){check(equal(prior.body,body),'stable native input conflict');

        return {duplicate:true};}

      await this.authority.validateBoundary(db,row);
      const records=(await db.query('select seq,reference,record from aa_native_records_v3 where invocation=$1 order by seq',[this.invocation])).rows;
      const wait=records.find(e=>e.record.type==='harness.wait'&&e.record.wait.waitId===questionId);

      check(wait&&wait.record.wait.kind==='question'&&!wait.record.live&&!wait.record.secret,'missing supported durable question mapping');
      check(records.some(e=>e.record.type==='harness.run.node'&&e.record.runId===wait.record.wait.runId&&e.record.inputId===this.native.input),'missing original question run mapping');
      check(!records.some(e=>e.record.type==='harness.wait.settled'&&e.record.waitId===questionId),'native wait already settled');
      const competing=(await db.query("select input from aa_native_inputs_v3 where invocation=$1 and body->>'questionId'=$2",[this.invocation,questionId])).rows;

      check(!competing.length,'native wait delivery conflict');
      const binding={codec:NATIVE_CODEC,body,wait:wait.reference};

      await db.query('insert into aa_input_ownership values($1,$2,$3,$4,$5) on conflict do nothing',[this.authority.config.workspace,this.native.log,input,this.invocation,binding]);
      const owner=(await db.query('select invocation,binding from aa_input_ownership where workspace=$1 and log=$2 and input=$3',[this.authority.config.workspace,this.native.log,input])).rows[0];

      check(owner.invocation===this.invocation&&equal(owner.binding,binding),'native input ownership conflict');
      const obligation=await this.authority.obligation(db,this.invocation,'native-control-v3',{input,...binding});

      await db.query('insert into aa_native_inputs_v3 values($1,$2,$3,$4,$5)',[this.invocation,input,body,wait.reference,obligation]);

      return {duplicate:false};
    },true);
  }
  async receipt(input:string,receipt:unknown){
    z.json().parse(receipt);const reference=digest([NATIVE_CODEC,this.invocation,input,receipt]);

    await this.authority.locked(this.invocation,async db=>{
      check((await db.query('select input from aa_native_inputs_v3 where invocation=$1 and input=$2',[this.invocation,input])).rowCount,'missing receipt input mapping');
      await db.query('insert into aa_native_receipts_v3 values($1,$2,$3,$4) on conflict do nothing',[this.invocation,input,reference,receipt]);
    },true);
    await this.sync();

    return receipt;
  }
  async retainedReceipt(input:string){return (await this.authority.store.pool.query('select receipt from aa_native_receipts_v3 where invocation=$1 and input=$2 order by reference limit 1',[this.invocation,input])).rows[0]?.receipt;}
}
