import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runtime } from './workflows.js';
import { rpc,store,feature,clarify } from './protocol.js';

const [op,id,arg]=process.argv.slice(2);const attempt=`job:${process.pid}:${randomUUID()}`;

console.log(JSON.stringify({kind:'job',pid:process.pid,attempt,op,id}));

if(op==='produce') console.log(JSON.stringify(await rpc('/admit',JSON.parse(arg))));
else if(op==='start-graph') console.log(JSON.stringify(await runtime.startRun({workflowId:'graph-goal',runId:id,input:{self:id,graph:JSON.parse(await readFile(arg,'utf8'))},leaseOwner:attempt,maxDurationMs:10000})));
else if(op==='start') console.log(JSON.stringify(await runtime.startRun({workflowId:'goal',runId:id,input:{self:id},leaseOwner:attempt,maxDurationMs:10000})));
else if(op==='dispatch') {
  const row=(await rpc('/calls',{})).find((r:any)=>r.id===id);

  if(!row)throw Error('unadmitted call');

  const [workflowId,version]=row.ref.split('@');

  if(version!=='v1'||!['feature','clarify'].includes(workflowId))throw Error('untrusted ref');

  const ref=workflowId==='feature'?feature:clarify;

  ref.input.parse(row.input);
  const result=await runtime.startRun({workflowId,runId:id,input:{...row.input,self:id},leaseOwner:attempt,maxDurationMs:10000});
  const run=(await store.loadExecution(id))!.run;

  if(run.status==='finished'||run.status==='errored')await rpc('/result',{id,outcome:run.status==='finished'?{kind:'ok',value:ref.output.parse(run.output)}:{kind:'failed',error:{message:run.error?.message??'child failed'}}});

  console.log(JSON.stringify(result));
} else if(op==='wake') {
  // Bounded test receiver: resend all retained outcomes. No destructive ACK before caller consumption.
  for(const row of (await rpc('/calls',{})).filter((r:any)=>r.outcome)) {
  const parent=await store.loadExecution(row.parent);

  // The runtime does not buffer an unmatched signal for a future wait. Keep the
  // durable outcome pending and notify only a matching checkpointed wait.
  if(parent?.run.waitingFor?.signalName!==`returned:${row.id}`)continue;

  console.log(JSON.stringify(await runtime.deliverSignal({runId:row.parent,signalId:`result:${row.id}`,name:`returned:${row.id}`,payload:{callId:row.id},leaseOwner:attempt,maxDurationMs:10000})));
  }
} else if(op==='human') console.log(JSON.stringify(await runtime.deliverSignal({runId:id,signalId:'human:answer:1',name:'human-answer',payload:{answer:arg},leaseOwner:attempt,maxDurationMs:10000})));
else if(op==='sweep')console.log(JSON.stringify(await runtime.sweep({maxRecoveredRuns:10,maxDurationMs:10000,leaseOwner:attempt})));
else throw Error('unknown job');
