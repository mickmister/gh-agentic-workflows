import { readFile,writeFile } from 'node:fs/promises';
import { ApplicationAuthority } from '../../src/grouped-goal/application-authority/authority.js';
import { GoalStore } from '../../src/grouped-goal/store.js';
import { openNativeHost } from '../../src/grouped-goal/native-host/host.js';
import { postgresNativePersistence } from '../../src/grouped-goal/native-persistence/index.js';
import { pool,schema,closure,closureDigest,cost,proof,scripted,deploymentAdapters,closeSupport } from './support.js';

const [file,mode]=process.argv.slice(2), data=JSON.parse(await readFile(file,'utf8'));

data.config.roles.implementer.schema=schema;
// Store catalog is needed only for current authority checks; support fixture owns it.
const {catalog}=await import('./support.js');
const adapters=deploymentAdapters(data.descriptor);

adapters.usage=async reference=>(await pool.query('select fact from native_test_usage where reference=$1',[reference])).rows[0]?.fact;
const authority=new ApplicationAuthority(new GoalStore(pool,catalog),data.config,adapters);
const p=proof();
const completion=mode==='C'?await authority.completionOnly(data.key):undefined;
const permit=mode==='C'?undefined:await (async()=>{await authority.reserve(data.key,p,data.descriptor);

  return authority.confirm(data.key,p,crypto.randomUUID());})();
const persistence=postgresNativePersistence({schema:data.pgSchema,pool:{connectionString:process.env.NATIVE_PG_URL},authorizeLogId:id=>id===data.intent.native.log,tenants:['']});

await persistence.migrate();let h:Awaited<ReturnType<typeof openNativeHost>>|undefined;

if(mode==='B-commit'){
  const seal=authority.seal.bind(authority);

  authority.seal=async(...args)=>{const result=await seal(...args);

    await writeFile(file+'.fault.json',JSON.stringify({mode,pid:process.pid,permit,result}));process.exit(0);};
}

if(mode.startsWith('B-')){
  const append=persistence.stores.log.append.bind(persistence.stores.log);

  persistence.stores.log.append=async x=>{
  const result=x.records.some(r=>r.type==='harness.tool.result'&&(r as any).toolCallId==='tool-1');
  const settled=x.records.some(r=>r.type==='harness.input.settled');

  if((mode==='B-seal'&&result)||(mode==='B-result'&&settled)){
   await writeFile(file+'.fault.json',JSON.stringify({mode,pid:process.pid,permit,records:x.records}));
   process.exit(0); // Deliberate lost-ack OS boundary; no invented native record.
  }

  return append(x);
  };
}

try {
  h=await openNativeHost({authority,permit,completion,native:data.intent.native,persistence,closure,closureDigest,adapter:scripted(mode==='A'?0:1),maxRequestBytes:100000,maxOutputTokens:100,callBudget:cost,
    completedCall:async(call,input)=>{
  const reference=crypto.randomUUID();const fact={invocation:data.key,call,input,provider:'fixture',state:'settled',dimensions:{tokens:{state:'unknown'},cost:{state:'unknown'},wall:{state:'unknown'}}};

  await pool.query('insert into native_test_usage values($1,$2)',[reference,fact]);

      return reference;
    }});

  if(mode==='A'){
  await h.send().receipt;
  for(let i=0;i<200&&!h.session.snapshot().pendingWaits?.length;i++)await new Promise(r=>setTimeout(r,10));
  const waits=h.session.snapshot().pendingWaits;

    if(waits?.length!==1)throw Error('question not persisted');

  await writeFile(file+'.A.json',JSON.stringify({pid:process.pid,permit,wait:waits[0]}));
  }else if(mode==='C'){
  const settlement=await h.session.settled({inputId:data.intent.native.input});

  if(settlement.outcome!=='completed'||!settlement.loopStopped)throw Error('recovered native completion required');

  const result=await h.readResult();

    if(!result)throw Error('missing reconstructed result');

  let denied=false;

    try{await h.send().receipt;}catch{denied=true;}

    if(!denied)throw Error('completion-only accepted new prompt');

  await writeFile(file+'.C.bindings.json',JSON.stringify({
   owners:(await pool.query('select * from aa_native_attempt_owners_v4 where invocation=$1',[data.key])).rows,
   starts:(await pool.query('select * from aa_native_starts where invocation=$1',[data.key])).rows,
   calls:(await pool.query('select * from aa_calls where invocation=$1',[data.key])).rows,
   obligations:(await pool.query('select * from aa_obligations where invocation=$1',[data.key])).rows,
   history:(await pool.query('select * from aa_history where invocation=$1 order by seq',[data.key])).rows,
  },null,2));
  const duplicate=await authority.nativeResult(data.key,{done:true});
  let changed=false;

    try{await authority.nativeResult(data.key,{done:false});}catch{changed=true;}

  if(!changed)throw Error('changed result accepted');

  await writeFile(file+'.C.json',JSON.stringify({pid:process.pid,settlement,result,duplicate,reconciliation:await h.reconcile()}));
  }else{
  const a=JSON.parse(await readFile(file+'.A.json','utf8'));

  for(let i=0;i<200&&!h.session.snapshot().pendingWaits?.length;i++)await new Promise(r=>setTimeout(r,10));
  const receipt=await h.answer(a.wait.waitId,'approved','answer-process-1');
  let seal;

  for(let i=0;i<300;i++){seal=(await pool.query('select seal from aa_invocations where id=$1',[data.key])).rows[0].seal;

      if(seal)break;

      await new Promise(r=>setTimeout(r,10));}

  if(!seal)throw Error('missing independent seal');

  for(let i=0;i<300;i++){
   const entries=await persistence.stores.log.read({logId:data.intent.native.log});

   if(entries.some(e=>e.record.type==='harness.input.settled'))break;

   await new Promise(r=>setTimeout(r,10));
  }

  const settlement=await h.session.settled({inputId:data.intent.native.input});

  if(settlement.outcome!=='completed'||!settlement.loopStopped)throw Error('native completion required');

  const reconciliation=await h.reconcile();

  await h.observations.sync();
  await writeFile(file+'.B.settlement.json',JSON.stringify({settlement,reconciliation}));
  // Seal denies fresh new execution but exact retrieval remains observational.
  const duplicate=await h.observations.retainedReceipt('answer-process-1');

  await writeFile(file+'.B.json',JSON.stringify({pid:process.pid,permit,receipt,duplicate,seal}));
  }
} finally {await h?.close();await persistence.close();const pools=await closeSupport();

  await writeFile(file+'.'+mode+'.cleanup.json',JSON.stringify({pid:process.pid,nativePool:persistence.database.pool.totalCount,appPool:pool.totalCount,...pools}));}
