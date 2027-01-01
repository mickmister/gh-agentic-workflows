import { createWorkflow } from '@tanstack/workflow-core';
import { defineWorkflowRuntime } from '@tanstack/workflow-runtime';
import { admit,join,feature,clarify,store } from './protocol.js';
import { acceptedGraph,readyTasks } from './graph.js';

// Deterministic scripted agent boundary, NOT model inference or semantic ZFC intelligence.
export const catalog=Object.freeze([
  {ref:'feature@v1',notes:'Implement a feature; B needs human clarification; qualified output unlocks downstream tasks.'},
  {ref:'clarify@v1',notes:'Ask a human; return an answer to the exact caller; siblings remain runnable.'},
  {ref:'goal@v1',notes:'A+B in parallel; C after qualified A; D after qualified B+C.'},
]);

export function scriptedAgent(context:{goal:string;notes:typeof catalog}) {
  if(context.notes.length!==3)throw Error('incomplete catalog');

  return {tasks:['A','B','C','D'],depends:{C:['A'],D:['B','C']},workflow:`${feature.id}@${feature.version}`};
}

const featureWorkflow=createWorkflow({id:'feature',version:'v1'}).handler(async ctx=>{
  const input=feature.input.parse(ctx.input);const self=(ctx.input as any).self as string;

  if(input.name==='B') {
  const call=await admit(ctx,self,'clarify-B',clarify,{question:'Which B behavior is intended?'});
  const answer=await join(ctx,call);

    if(answer.kind==='failed')return {qualified:false,note:answer.error.message};

  return feature.output.parse({qualified:true,note:answer.value.answer});
  }

  await ctx.step('implement',()=>{if(input.name==='FAIL')throw Error('scripted child failure');

    return input.name});

  return feature.output.parse({qualified:true,note:`implemented ${input.name}`});
});
const clarifyWorkflow=createWorkflow({id:'clarify',version:'v1'}).handler(async ctx=>{
  clarify.input.parse(ctx.input);
  const response=await ctx.waitForEvent('human-answer');

  return clarify.output.parse(response);
});
const goalWorkflow=createWorkflow({id:'goal',version:'v1'}).handler(async ctx=>{
  const self=(ctx.input as any).self as string;
  const plan=await ctx.step('agent-plan',()=>scriptedAgent({goal:'deliver goal',notes:catalog}));
  // Serializable plan carries choices, not executable closures.
  const a=await admit(ctx,self,'A',feature,{name:'A'});
  const b=await admit(ctx,self,'B',feature,{name:'B'});
  const ar=await join(ctx,a);

  if(ar.kind!=='ok'||!ar.value.qualified)throw Error('A unqualified');

  const c=await admit(ctx,self,'C',feature,{name:'C'});
  const cr=await join(ctx,c);

  if(cr.kind!=='ok'||!cr.value.qualified)throw Error('C unqualified');

  const br=await join(ctx,b);

  if(br.kind!=='ok'||!br.value.qualified)throw Error('B unqualified');

  const d=await admit(ctx,self,'D',feature,{name:'D'});const dr=await join(ctx,d);

  return {plan,done:dr.kind==='ok'&&dr.value.qualified};
});
const graphGoalWorkflow=createWorkflow({id:'graph-goal',version:'v1'}).handler(async ctx=>{
  const input=ctx.input as any;
  const graph=await ctx.step('accept-graph',()=>acceptedGraph.parse(input.graph));
  const qualified=new Set<string>();
  const calls=new Map<string,Awaited<ReturnType<typeof admit<any,any>>>>();

  while(qualified.size<graph.tasks.length){
  for(const task of readyTasks(graph,qualified))if(!calls.has(task.uuid))
   calls.set(task.uuid,await admit(ctx,input.self,task.uuid,feature,{name:task.name}));
  // Order is fixture-selected in the accepted graph. A then C can progress while
  // B is paused; host merely evaluates accepted dependencies and typed outcomes.
  const task=graph.tasks.find(t=>calls.has(t.uuid)&&!qualified.has(t.uuid));

  if(!task)throw Error('accepted graph has no progress');

  const outcome=await join(ctx,calls.get(task.uuid)!);

  if(outcome.kind!=='ok'||!outcome.value.qualified)throw Error('fixture outcome unqualified');

  qualified.add(task.uuid);
  }

  return {done:true,qualified:[...qualified],graph};
});

export const runtime=defineWorkflowRuntime({store,defaultLeaseMs:3000,workflows:{
    'graph-goal':{version:'v1',load:async()=>graphGoalWorkflow},
    feature:{version:'v1',load:async()=>featureWorkflow},clarify:{version:'v1',load:async()=>clarifyWorkflow},goal:{version:'v1',load:async()=>goalWorkflow},
  }});
