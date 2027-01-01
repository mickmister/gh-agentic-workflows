import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes,createHash } from 'node:crypto';
import { mkdir,readFile,writeFile,mkdtemp,rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createConnection,createServer } from 'node:net';
import assert from 'node:assert/strict';
import { S3Client,CreateBucketCommand,ListObjectsV2Command } from '@aws-sdk/client-s3';
import { rpc,store,callId } from './protocol.js';
import { acceptedGraph } from './graph.js';

const root=resolve('.'),e=resolve(process.env.MODEL_EVIDENCE!);

await mkdir(e,{recursive:true});
const native=resolve(e,'../native'),pgbin='/home/vkuser/.local/share/postgresql/15.20/usr/lib/postgresql/15/bin';
let minioData:string|undefined;
const records:any[]=[];let count=0;let pgReady=false;let minio:ChildProcess|undefined,server:ChildProcess|undefined;let s3:S3Client|undefined;
const base:NodeJS.ProcessEnv={PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C.UTF-8',TZ:'UTC'};
const services:any[]=[];

async function freePort(){const s=createServer();

  s.listen(0,'127.0.0.1');await once(s,'listening');const port=(s.address() as any).port;

  await new Promise<void>(r=>s.close(()=>r()));

  return port;}

const pgPort=await freePort(),s3Port=await freePort(),consolePort=await freePort(),storePort=await freePort();
const accessKey=`local${randomBytes(10).toString('hex')}`,secretKey=randomBytes(32).toString('hex');
const shared={MODEL_S3_URL:`http://127.0.0.1:${s3Port}`,MODEL_S3_USER:accessKey,MODEL_S3_PASSWORD:secretKey,MODEL_BUCKET:`owned-${randomBytes(8).toString('hex')}`,MODEL_URL:`http://127.0.0.1:${storePort}`,MODEL_PORT:String(storePort),MODEL_PG_URL:`postgresql://model@127.0.0.1:${pgPort}/postgres`};

Object.assign(process.env,{MODEL_URL:shared.MODEL_URL});

async function execute(command:string,args:string[],extra:NodeJS.ProcessEnv={},name='job',persistent=false){
  const dir=resolve(e,`process-${++count}-${name}`);

  await mkdir(dir,{recursive:true});await mkdir(resolve(dir,'home'),{recursive:true});
  const env={...base,...extra,HOME:resolve(dir,'home'),TMPDIR:dir};
  const p=spawn(command,args,{cwd:dir,env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';

  p.stdout!.on('data',x=>stdout+=x);p.stderr!.on('data',x=>stderr+=x);
  const info={pid:p.pid,name,args,cwd:dir,home:env.HOME};

  services.push(info);

  const done=async()=>{const [code,signal]=await once(p,'exit');
    // Native MinIO may print generated root credentials. Redact before evidence.
    const clean=(s:string)=>s.split(accessKey).join('[LOCAL-ACCESS-REDACTED]').split(secretKey).join('[LOCAL-SECRET-REDACTED]');
    const record={...info,code,signal,stdout:clean(stdout),stderr:clean(stderr)};

    records.push(record);await writeFile(resolve(dir,'result.json'),JSON.stringify(record,null,2));

    return record;};

  const completion=done();

  if(persistent){return {p,completion};}

  const timer=setTimeout(()=>p.kill('SIGKILL'),30000);const record=await completion;

  clearTimeout(timer);

  if(record.code!==0)throw Error(`${name} failed; see ${dir}/result.json`);

  return {p,record};
}

const tsx=resolve(root,'node_modules/tsx/dist/loader.mjs');

async function job(...args:string[]){return execute(process.execPath,['--import',tsx,resolve(root,'src/job.ts'),...args],{MODEL_URL:shared.MODEL_URL},'runtime-job');}

async function backlog(op:string,id=''){
  const out=resolve(e,`backlog-${count+1}-${op}.json`);

  await execute(process.execPath,['--import',tsx,resolve(root,'src/backlog-job.ts'),op,id],{MODEL_S3_URL:shared.MODEL_S3_URL,MODEL_S3_USER:accessKey,MODEL_S3_PASSWORD:secretKey,MODEL_BUCKET:shared.MODEL_BUCKET,MODEL_BACKLOG_OUTPUT:out},`backlog-${op}`);

  return JSON.parse(await readFile(out,'utf8'));
}

const calls=()=>rpc('/calls',{}),run=async(id:string)=>(await store.loadExecution(id))!.run;

try {
  const binary=await readFile(resolve(native,'minio'));const expected=(await readFile(resolve(native,'minio.sha256sum'),'utf8')).trim().split(/\s/)[0];

  assert.equal(createHash('sha256').update(binary).digest('hex'),expected);
  await execute(resolve(native,'minio'),['--version'],{},'minio-version');await execute(resolve(pgbin,'postgres'),['--version'],{},'postgres-version');
  await mkdir(resolve(e,'pgsocket'),{recursive:true});
  await execute(resolve(pgbin,'initdb'),['-D',resolve(e,'pgdata'),'-U','model','-A','trust','--no-locale'],{},'initdb');
  await mkdir(resolve(e,'pgdata/socket'),{recursive:true});
  await execute(resolve(pgbin,'pg_ctl'),['-D',resolve(e,'pgdata'),'-l',resolve(e,'postgres.private.log'),'-o',`-h 127.0.0.1 -p ${pgPort} -k ./socket`,'-w','start'],{},'pg-start');pgReady=true;
  // Authorized owned native test namespace: small tmpfs avoids unrelated host
  // disk usage triggering MinIO's unmodified 1% free-space guard. Archive before cleanup.
  minioData=await mkdtemp('/dev/shm/protocol-minio-');
  const m=await execute(resolve(native,'minio'),['server',minioData,'--address',`127.0.0.1:${s3Port}`,'--console-address',`127.0.0.1:${consolePort}`],{MINIO_ROOT_USER:accessKey,MINIO_ROOT_PASSWORD:secretKey,MINIO_BROWSER:'off'},'minio',true);

  minio=m.p;

  for(let i=0;i<100;i++){try{if((await fetch(`${shared.MODEL_S3_URL}/minio/health/live`)).ok)break}catch{}

    if(i===99)throw Error('MinIO not live');

    await new Promise(r=>setTimeout(r,100));}

  s3=new S3Client({endpoint:shared.MODEL_S3_URL,region:'us-east-1',forcePathStyle:true,credentials:{accessKeyId:accessKey,secretAccessKey:secretKey}});await s3.send(new CreateBucketCommand({Bucket:shared.MODEL_BUCKET}));
  const s=await execute(process.execPath,['--import',tsx,resolve(root,'src/store-server.ts')],{MODEL_PG_URL:shared.MODEL_PG_URL,MODEL_PORT:String(storePort)},'store-server',true);

  server=s.p;

  for(let i=0;i<100;i++){try{await calls();break}catch{if(i===99)throw Error('store not ready');

      await new Promise(r=>setTimeout(r,100));}}

  const plan=await backlog('plan');const cold=await backlog('read');

  assert.equal(cold.tasks.length,4);assert.notEqual(cold.cwd,plan.cwd);assert.notEqual(cold.home,plan.home);
  const byName=Object.fromEntries(cold.tasks.map((t:any)=>[t.description,t]));const ids=Object.fromEntries(Object.entries(byName).map(([n,t]:any)=>[n,t.uuid]));

  assert.deepEqual(byName.C.depends,[ids.A]);assert.deepEqual(byName.D.depends,[ids.B,ids.C]);assert.ok(Object.values(ids).every(x=>typeof x==='string'));
  // Accepted fixture ordering drives join choice, choices/notes/source come from
  // actual cold-read upstream task annotations rather than a dead recorded plan.
  const graph=acceptedGraph.parse({tasks:['A','C','B','D'].map(name=>{const t=byName[name],notes=JSON.parse(t.annotations[0].description);

      return {uuid:t.uuid,name,depends:t.depends??[],workflow:notes.workflow,notes:notes.notes,source:notes.source};})});
  const graphFile=resolve(e,'accepted-graph.json');

  await writeFile(graphFile,JSON.stringify(graph,null,2));const goal='native-goal',a=callId(goal,ids.A),b=callId(goal,ids.B),c=callId(goal,ids.C),d=callId(goal,ids.D),q=callId(b,'clarify-B');

  await job('start-graph',goal,graphFile);assert.equal((await calls()).length,2);
  await Promise.all([job('dispatch',a),job('dispatch',b)]);const ah=await store.readEvents({runId:a});

  await job('dispatch',a);assert.deepEqual(await store.readEvents({runId:a}),ah);
  await backlog('done',ids.A);let complete=await backlog('read');

  assert.equal(complete.tasks.find((t:any)=>t.uuid===ids.A).status,'completed');
  await job('dispatch',q);await job('wake');await job('dispatch',c);assert.equal((await run(b)).status,'paused');assert.equal((await run(c)).status,'finished');await backlog('done',ids.C);
  await job('wake');assert.equal((await calls()).some((t:any)=>t.id===d),false);
  await job('human',q,'Native fixture clarification answer');
  // Completion extraction is recovered through fresh receiver attach, not a promise.
  await job('dispatch',q);await job('wake');await job('dispatch',b);await backlog('done',ids.B);await job('wake');await job('dispatch',d);await backlog('done',ids.D);await job('wake');
  assert.equal((await run(goal)).status,'finished');assert.equal(((await run(goal)).output as any).done,true);
  complete=await backlog('read');assert.ok(complete.tasks.every((t:any)=>t.status==='completed'));
  await backlog('reopen',ids.A);const reopened=await backlog('read');

  assert.equal(reopened.tasks.find((t:any)=>t.uuid===ids.A).status,'pending');assert.deepEqual(reopened.tasks.find((t:any)=>t.uuid===ids.C).depends,[ids.A]);
  // R1: independent admitted producer ACTUALLY exits before dispatch; await exit.
  const orphan=callId('producer-parent','admitted-exit');const produced=await job('produce',orphan,JSON.stringify({id:orphan,parent:'producer-parent',key:'admitted-exit',ref:'feature@v1',input:{name:'A'}}));

  assert.equal(produced.record!.code,0);assert.throws(()=>process.kill(produced.p.pid!,0));assert.equal((await calls()).find((t:any)=>t.id===orphan).outcome,null);await job('dispatch',orphan);assert.equal((await calls()).find((t:any)=>t.id===orphan).outcome.kind,'ok');
  const listing=await s3.send(new ListObjectsV2Command({Bucket:shared.MODEL_BUCKET,Prefix:'goal/'}));

  assert.ok((listing.KeyCount??0)>0);
  const runs=await store.listRuns({limit:100});const histories:any={};

  for(const r of runs)histories[r.runId]=await store.readEvents({runId:r.runId});await writeFile(resolve(e,'histories.json'),JSON.stringify(histories,null,2));await writeFile(resolve(e,'calls.json'),JSON.stringify(await calls(),null,2));await writeFile(resolve(e,'s3-objects.json'),JSON.stringify(listing,null,2));
  console.log(JSON.stringify({ok:true,graphTaskUUIDs:ids,runCount:runs.length,minioPid:minio.pid,storePid:server.pid,pgPort,s3Port,claims:['actual upstream BacklogHQ over native MinIO','independent cold metadata and HOME','accepted remote graph drives runtime admissions','A+C progress while B clarifies','D after B+C','done/reopen/fresh-process persistence','duplicate terminal attach','independent producer admission then observed exit before dispatch']}));
} finally {
  if(server){server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(r=>setTimeout(r,4000))]);

    if(server.exitCode===null)server.kill('SIGKILL');}

  s3?.destroy();

  if(minio){minio.kill('SIGTERM');await Promise.race([once(minio,'exit'),new Promise(r=>setTimeout(r,4000))]);

    if(minio.exitCode===null)minio.kill('SIGKILL');}

  if(minioData){execFileSync('tar',['-czf',resolve(e,'minio-data.tgz'),'-C',minioData,'.']);await rm(minioData,{recursive:true,force:true});}

  if(pgReady)await execute(resolve(pgbin,'pg_ctl'),['-D',resolve(e,'pgdata'),'-m','fast','-w','stop'],{},'pg-stop');

  await writeFile(resolve(e,'processes.json'),JSON.stringify(services,null,2));await writeFile(resolve(e,'commands.json'),JSON.stringify(records,null,2));
}
