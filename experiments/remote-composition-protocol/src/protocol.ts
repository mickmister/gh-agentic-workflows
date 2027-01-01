import { z } from 'zod';
import type { WorkflowExecutionStore } from '@tanstack/workflow-runtime';

export async function rpc(path:string,args:unknown) {
  const r=await fetch(`${process.env.MODEL_URL}${path}`,{method:'POST',body:JSON.stringify(args)});const data=await r.json() as any;

  if(!r.ok)throw Error(data.error);

  return data.value;
}

export const store=new Proxy({}, { get:(_,method)=> (...args:unknown[])=>rpc('/store',{method,args}) }) as WorkflowExecutionStore;
export type Ref<I,O> = Readonly<{id:string;version:string;input:z.ZodType<I>;output:z.ZodType<O>}>;
const result=z.object({qualified:z.boolean(),note:z.string()});

export const feature:Ref<{name:string},z.infer<typeof result>>=Object.freeze({id:'feature',version:'v1',input:z.object({name:z.string()}),output:result});
export const clarify:Ref<{question:string},{answer:string}>=Object.freeze({id:'clarify',version:'v1',input:z.object({question:z.string()}),output:z.object({answer:z.string()})});
export type Outcome<O>={kind:'ok';value:O}|{kind:'failed';error:{message:string}};
export interface Call<O>{readonly id:string;readonly parent:string;readonly key:string;readonly ref:Ref<any,O>}
export const callId=(parent:string,key:string)=>JSON.stringify([parent,key]);

export async function admit<I,O>(ctx:any,parent:string,key:string,ref:Ref<I,O>,input:I):Promise<Call<O>> {
  const valid=ref.input.parse(input),id=callId(parent,key);

  // This row IS the dispatch obligation. A crash before step checkpoint simply repeats its insert.
  await ctx.step(`call:${key}:admit`,()=>rpc('/admit',{id,parent,key,ref:`${ref.id}@${ref.version}`,input:valid}));

  return Object.freeze({id,parent,key,ref});
}

export async function join<O>(ctx:any,call:Call<O>):Promise<Outcome<O>> {
  // Notifications never carry authority: re-read the retained result after wake.
  await ctx.waitForEvent(`returned:${call.id}`);

  return ctx.step(`call:${call.key}:result`,async()=>{
  const row=(await rpc('/calls',{})).find((r:any)=>r.id===call.id);

    if(!row?.outcome)throw Error('wake without retained result');

  if(row.outcome.kind==='ok')return {kind:'ok',value:call.ref.output.parse(row.outcome.value)};

  return z.object({kind:z.literal('failed'),error:z.object({message:z.string()})}).parse(row.outcome);
  });
}
