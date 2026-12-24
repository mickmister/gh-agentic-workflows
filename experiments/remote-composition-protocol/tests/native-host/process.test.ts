import {test,expect,afterAll} from 'vitest';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {writeFile,readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {fixture,pool,closeSupport,proof} from './support.js';
import {ApplicationAuthority} from '../../src/grouped-goal/application-authority/authority.js';
import {NativeObservations} from '../../src/grouped-goal/native-host/observations.js';
import {postgresNativePersistence} from '../../src/grouped-goal/native-persistence/index.js';

afterAll(closeSupport);

async function worker(file:string,mode:string){
  const p=spawn(process.execPath,['--import','tsx','tests/native-host/worker.ts',file,mode],{env:process.env,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';

  p.stdout.on('data',d=>stdout+=d);p.stderr.on('data',d=>stderr+=d);
  const timer=setTimeout(()=>p.kill('SIGTERM'),30000);const [code,signal]=await once(p,'exit');

  clearTimeout(timer);
  await writeFile(file+'.'+mode+'.exit.json',JSON.stringify({pid:p.pid,code,signal,stdout,stderr}));
  expect(code,stderr).toBe(0);expect(signal).toBeNull();expect(()=>process.kill(p.pid!,0)).toThrow();

  return p.pid;
}

test.each(['normal','commit','seal','result'])('real OS exit then same-I completion/recovery: %s',async(window)=>{
  const f=await fixture(false);

  await pool.query('create table if not exists native_test_usage(reference text primary key,fact jsonb not null)');
  const pgSchema='process_'+randomUUID().replaceAll('-','');const file=process.env.APP_ROWS_PATH!+'.workers-'+window;

  await writeFile(file,JSON.stringify({config:f.config,key:f.key,descriptor:f.descriptor,intent:f.intent,pgSchema}));
  const pidA=await worker(file,'A');const a=JSON.parse(await readFile(file+'.A.json','utf8'));
  const persistence=postgresNativePersistence({schema:pgSchema,pool:{connectionString:process.env.NATIVE_PG_URL},authorizeLogId:id=>id===f.intent.native.log,tenants:['']});

  try{
  const records=await persistence.stores.log.read({logId:f.intent.native.log});
  const runs=records.filter(e=>e.record.type==='harness.run.node').map(e=>(e.record as any).runId);

  expect(runs.length).toBe(1);
  // Native leaves the old run pending until next-owner recovery records its
  // failure. Positive close/exit and released ownership stop the execution
  // attempt; they do not claim N0 or unknown external calls have completed.
  const owner=(await persistence.database.pool.query(`select released from ${persistence.database.table('hlog_owner')} where log_id=$1`,[f.intent.native.log])).rows[0];

  expect(owner.released).toBe(true);
  const calls=(await pool.query('select * from aa_calls where invocation=$1',[f.key])).rows;

  expect(calls.length).toBe(2);expect(calls.every(c=>c.settlement)).toBe(true);
  const stop={invocation:f.key,permit:a.permit.permit,fence:a.permit.fence,boot:a.permit.proof.boot,pid:pidA!,exitCode:0 as const,nativeAttempts:runs,calls:calls.map(c=>c.id)};
  // Constructor-authorized supervisor: positive OS exit + actual failed native
  // run + completed scripted stream/fixed nonmutating question receipts only.
  const supervisor=new ApplicationAuthority(f.authority.store,f.config,{...f.adapters,stoppedWorker:async ref=>ref==='owned-stop-A-'+f.key?stop:undefined});

  await expect(supervisor.retireStoppedWorker(a.permit,'missing')).rejects.toThrow(/typed worker stop/);
  const unresolved=new ApplicationAuthority(f.authority.store,f.config,{...f.adapters,stoppedWorker:async()=>({...stop,calls:[]})});

  await expect(unresolved.retireStoppedWorker(a.permit,'wrong-calls')).rejects.toThrow(/mismatched worker calls/);
  await supervisor.retireStoppedWorker(a.permit,'owned-stop-A-'+f.key);
  await expect(supervisor.locked(f.key,db=>supervisor.checkPermit(db,a.permit))).rejects.toThrow();
  const fresh=proof();

    await expect(supervisor.reserve(f.key,fresh,f.descriptor)).resolves.toMatchObject({state:'reserved'});
  // Retire this positive no-attempt reservation so worker B uses its own nonce.
  const freshPermit=await supervisor.confirm(f.key,fresh,randomUUID());

    await supervisor.retireUnsent(freshPermit);
  const pidB=await worker(file,window==='normal'?'B':'B-'+window);

    expect(pidB).not.toBe(pidA);

  if(window!=='normal'){
   const owner=(await persistence.database.pool.query(`select extract(epoch from expires_at-clock_timestamp()) as remaining from ${persistence.database.table('hlog_owner')} where log_id=$1`,[f.intent.native.log])).rows[0];

   await new Promise(r=>setTimeout(r,Math.max(0,Number(owner.remaining)*1000)+100));
   const before=(await pool.query('select count(*) from aa_calls where invocation=$1',[f.key])).rows[0];

   await worker(file,'C');
   const recovered=JSON.parse(await readFile(file+'.C.json','utf8'));

   expect(recovered.settlement).toMatchObject({outcome:'completed',loopStopped:true});
   expect((await pool.query('select count(*) from aa_calls where invocation=$1',[f.key])).rows[0]).toEqual(before);
   const remaining=(await pool.query('select kind,done from aa_obligations where invocation=$1',[f.key])).rows;

   expect(remaining.filter(r=>['native-input','result'].includes(r.kind)).every(r=>r.done)).toBe(true);

   if(window!=='result')expect(remaining.some(r=>r.kind==='native-start'&&!r.done)).toBe(true);

   expect((await pool.query('select settlement from aa_calls where invocation=$1',[f.key])).rows.every(r=>r.settlement)).toBe(true);
   await writeFile(file+'.records.json',JSON.stringify(await persistence.stores.log.read({logId:f.intent.native.log}),null,2));

   return;
  }

  const b=JSON.parse(await readFile(file+'.B.json','utf8'));

    expect(b.permit.proof.boot).not.toBe(a.permit.proof.boot);expect(b.permit.fence).toBeGreaterThan(a.permit.fence);
  expect(b.receipt.operationId).toBeUndefined();expect(b.duplicate).toEqual(b.receipt);expect(b.seal).toBeTruthy();
  const observations=new NativeObservations(f.authority,f.key,f.intent.native,persistence.stores.log);

    await observations.sync();
  const rows=await observations.records();
  const attempts=rows.filter(e=>e.record.type==='harness.run.node'&&e.record.inputId===f.intent.native.input);

    expect(attempts.length).toBe(2);
  const wait=rows.find(e=>e.record.type==='harness.wait')!;

    expect(wait.record.wait.runId).toBe(attempts[0].record.runId);
  expect(rows.some(e=>e.record.type==='harness.input.applied'&&e.record.inputId==='answer-process-1'&&e.record.operationId==='session')).toBe(true);
  expect((await pool.query("select done from aa_obligations where invocation=$1 and kind='native-control-v3'",[f.key])).rows).toEqual([{done:true}]);
  await writeFile(file+'.records.json',JSON.stringify(rows,null,2));
  await writeFile(file+'.lineage.json',JSON.stringify(await observations.lineage(),null,2));
  await writeFile(file+'.bindings.json',JSON.stringify({
   inputs:(await pool.query('select * from aa_native_inputs_v3 where invocation=$1',[f.key])).rows,
   receipts:(await pool.query('select * from aa_native_receipts_v3 where invocation=$1',[f.key])).rows,
   obligations:(await pool.query('select * from aa_obligations where invocation=$1',[f.key])).rows,
   calls:(await pool.query('select * from aa_calls where invocation=$1',[f.key])).rows,
  },null,2));
  await writeFile(file+'.app.json',JSON.stringify((await pool.query('select * from aa_history where invocation=$1 order by seq',[f.key])).rows,null,2));
  const final=rows.filter(e=>e.record.type==='harness.input.settled').at(-1);

    expect(final).toBeTruthy();
  expect(final?.record).toMatchObject({outcome:'completed',loopStopped:true});
  expect((await pool.query('select * from aa_calls where invocation=$1 and settlement is null',[f.key])).rowCount).toBe(0);
  // Native outcome is independently supported; result retention is not delivery.
  await writeFile(file+'.outcome.json',JSON.stringify({sealRetained:true,nativeSettlement:final?.record}));
  }finally{await persistence.close();expect(persistence.database.pool.totalCount).toBe(0);}
},110000);
