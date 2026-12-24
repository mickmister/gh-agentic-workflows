import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { rpc,store,callId,feature } from './protocol.js';

const evidence=resolve(process.env.MODEL_EVIDENCE??'.local');

await mkdir(evidence,{recursive:true});
const port=19400+Math.floor(Math.random()*1000);

process.env.MODEL_PORT=String(port);process.env.MODEL_URL=`http://127.0.0.1:${port}`;process.env.MODEL_DB=resolve(evidence,`pglite-${Date.now()}`);
const records:any[]=[];const processes:any[]=[];

function launch(file:string,args:string[]=[]) {const p=spawn(process.execPath,['--import','tsx',file,...args],{env:process.env,stdio:['ignore','pipe','pipe']});

  processes.push({pid:p.pid,file,args});

  return p;}

let serverOut='',serverErr='';

function startServer(){const p=launch('src/store-server.ts');

  p.stdout.on('data',x=>serverOut+=x);p.stderr.on('data',x=>serverErr+=x);

  return p;}

let server=startServer();

async function ready(){for(let i=0;i<150;i++){try{await calls();

      return}catch{if(i===149)throw Error('server not ready');

      await new Promise(r=>setTimeout(r,100));}}}

async function job(...args:string[]) {
  const p=launch('src/job.ts',args);let stdout='',stderr='';

  p.stdout.on('data',x=>stdout+=x);p.stderr.on('data',x=>stderr+=x);
  const timer=setTimeout(()=>p.kill('SIGKILL'),20000);const [code,signal]=await once(p,'exit');

  clearTimeout(timer);records.push({args,pid:p.pid,code,signal,stdout,stderr});

  if(code!==0)throw Error(`job failed ${JSON.stringify(args)}: ${stderr} ${stdout}`);

  return stdout;
}

const root='goal:integration:1',A=callId(root,'A'),B=callId(root,'B'),C=callId(root,'C'),D=callId(root,'D'),Q=callId(B,'clarify-B');
const run=async(id:string)=>(await store.loadExecution(id))!.run;
const calls=()=>rpc('/calls',{});

try {
  await ready();
  await job('start',root);assert.equal((await run(root)).status,'paused');assert.equal((await calls()).length,2);
  // Parallel physical jobs, same registration and shared real execution store.
  await Promise.all([job('dispatch',A),job('dispatch',B)]);
  assert.equal((await run(B)).status,'paused');assert.equal((await run(A)).status,'finished');
  const aEvents=await store.readEvents({runId:A});

  await job('dispatch',A);assert.deepEqual(await store.readEvents({runId:A}),aEvents);
  await job('dispatch',Q);assert.equal((await run(Q)).status,'paused');
  await job('wake');await job('dispatch',C);assert.equal((await run(B)).status,'paused');assert.equal((await run(C)).status,'finished');
  await job('wake');assert.equal((await calls()).some((r:any)=>r.id===D),false);
  await job('human',Q,'Use the clarified B behavior');await job('dispatch',Q);await job('wake');await job('dispatch',B);await job('wake');
  await job('dispatch',D);await job('wake');assert.equal((await run(root)).status,'finished');assert.equal((await run(root)).output && ((await run(root)).output as any).done,true);
  // Result-before-wait: retain completion while parent has not reached that join.
  const early='goal:early',ea=callId(early,'A'),eb=callId(early,'B'),ec=callId(early,'C'),eq=callId(eb,'clarify-B');

  await job('start',early);await job('dispatch',eb);await job('dispatch',eq);await job('human',eq,'early');await job('dispatch',eq);await job('wake');await job('dispatch',eb);await job('wake');
  assert.equal((await run(early)).status,'paused');await job('dispatch',ea);await job('wake');await job('dispatch',ec);await job('wake');await job('wake');await job('dispatch',callId(early,'D'));await job('wake');assert.equal((await run(early)).status,'finished');
  // Failure is an explicit retained typed outcome, not a forged success.
  const fail=callId('test-parent','failure');

  await rpc('/admit',{id:fail,parent:'test-parent',key:'failure',ref:'feature@v1',input:{name:'FAIL'}});await job('dispatch',fail);assert.equal((await calls()).find((r:any)=>r.id===fail).outcome.kind,'failed');
  // An undispatched admission survives graceful store-server restart.
  // This integration process stays alive; independent producer exit is tested by test:native.
  const orphan=callId('test-parent','recovered-obligation');

  await rpc('/admit',{id:orphan,parent:'test-parent',key:'recovered-obligation',ref:'feature@v1',input:{name:'A'}});assert.equal((await calls()).find((r:any)=>r.id===orphan).outcome,null);
  server.kill('SIGTERM');await once(server,'exit');server=startServer();await ready();
  assert.equal((await run(root)).status,'finished');assert.equal((await calls()).find((r:any)=>r.id===orphan).outcome,null);
  await job('dispatch',orphan);assert.equal((await calls()).find((r:any)=>r.id===orphan).outcome.kind,'ok');
  assert.throws(()=>feature.input.parse({name:2}));await assert.rejects(()=>rpc('/admit',{id:orphan,parent:'test-parent',key:'recovered-obligation',ref:'feature@v1',input:{name:'DIFFERENT'}}));
  const runs=await store.listRuns({limit:100});const histories:any={};

  for(const r of runs)histories[r.runId]=await store.readEvents({runId:r.runId});
  await writeFile(resolve(evidence,'histories.json'),JSON.stringify(histories,null,2));await writeFile(resolve(evidence,'calls.json'),JSON.stringify(await calls(),null,2));
  console.log(JSON.stringify({ok:true,claims:['parallel independent job processes','A-qualified unlocks C while B clarifies','D after B+C','clarification return resumes B','duplicate dispatch retains exact events','result before caller join','typed failure retained','undispatched admission survives graceful store-server restart','input and immutable conflict rejection'],jobCount:records.length,serverPid:server.pid,runCount:runs.length}));
} finally {
  server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(r=>setTimeout(r,5000))]);

  if(server.exitCode===null)server.kill('SIGKILL');

  await writeFile(resolve(evidence,'jobs.json'),JSON.stringify(records,null,2));await writeFile(resolve(evidence,'processes.json'),JSON.stringify(processes,null,2));await writeFile(resolve(evidence,'store.stdout'),serverOut);await writeFile(resolve(evidence,'store.stderr'),serverErr);
}
