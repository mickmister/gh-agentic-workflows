import {test,expect,afterAll} from 'vitest';
import {writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {openNativeHost} from '../../src/grouped-goal/native-host/host.js';
import {postgresNativePersistence} from '../../src/grouped-goal/native-persistence/index.js';
import {fixture,pool,closure,closureDigest,cost,scripted,closeSupport} from './support.js';

afterAll(closeSupport);
test('actual installed engine persists durable question and answers via top-level control input',async()=>{
  const f=await fixture(), permit=await f.permit();
  const persistence=postgresNativePersistence({schema:'host_'+randomUUID().replaceAll('-',''),pool:{connectionString:process.env.NATIVE_PG_URL},authorizeLogId:id=>id===f.intent.native.log,tenants:['']});

  await persistence.migrate();
  const options={authority:f.authority,permit,native:f.intent.native,persistence,closure,closureDigest,adapter:scripted(),maxRequestBytes:100000,maxOutputTokens:100,callBudget:cost};
  let h:Awaited<ReturnType<typeof openNativeHost>>|undefined;

  try{
    h=await openNativeHost(options);
    const turn=h.send();

    await turn.receipt;
    let waits:NonNullable<ReturnType<typeof h.session.snapshot>['pendingWaits']>=[];

    for(let i=0;i<100;i++){waits=h.session.snapshot().pendingWaits??[];

      if(waits.length)break;

      await new Promise(r=>setTimeout(r,10));}

    expect(waits.length).toBe(1);
    await expect(h.answer('missing','approved','bad-mapping')).rejects.toThrow(/mapping/);
    await h.observations.answerIntent('answer-1',waits[0].waitId,'approved');
    await expect(h.observations.answerIntent('answer-1',waits[0].waitId,'changed')).rejects.toThrow(/conflict/);
    await expect(h.observations.answerIntent('answer-other',waits[0].waitId,'approved')).rejects.toThrow(/delivery conflict/);
    expect((await pool.query("select done from aa_obligations where invocation=$1 and kind='native-control-v3'",[f.key])).rows).toEqual([{done:false}]);
    const before=await persistence.stores.log.read({logId:f.intent.native.log});

    await writeFile(process.env.APP_ROWS_PATH!+'.native-before.json',JSON.stringify(before,null,2));
    await h.close();h=undefined;
    await expect(openNativeHost({...options,closure:{...closure,instructions:'corrupt'}})).rejects.toThrow(/closure mismatch/);
    h=await openNativeHost({...options,adapter:scripted(1)});

    // New host/adapter, same Node process: explicitly not fresh-process proof.
    for(let i=0;i<100;i++){if(h.session.snapshot().pendingWaits?.length)break;

      await new Promise(r=>setTimeout(r,10));}

    const receipt=await h.answer(waits[0].waitId,'approved','answer-1');

    expect(['queued','accepted']).toContain(receipt.status);expect(receipt.inputId).toBe('answer-1');
    expect(receipt.operationId).toBeUndefined();
    await new Promise(r=>setTimeout(r,1000));
    const seal=(await pool.query('select seal from aa_invocations where id=$1',[f.key])).rows[0].seal;
    const records=await persistence.stores.log.read({logId:f.intent.native.log});

    await writeFile(process.env.APP_ROWS_PATH!+'.native-after.json',JSON.stringify(records,null,2));
    await writeFile(process.env.APP_ROWS_PATH!+'.app.json',JSON.stringify((await pool.query('select * from aa_history where invocation=$1 order by seq',[f.key])).rows,null,2));
    expect(seal).not.toBeNull();
    expect(await h.session.settled({inputId:f.intent.native.input})).toMatchObject({outcome:'completed',loopStopped:true});
    expect((h.session as any).send).toBeUndefined();
    const count=(await pool.query('select count(*) from aa_calls where invocation=$1',[f.key])).rows[0];

    expect(await f.authority.nativeResult(f.key,{done:true})).toEqual({receipt:seal.receipt});
    await expect(f.authority.nativeResult(f.key,{done:false})).rejects.toThrow(/conflict/);
    await expect(f.authority.seal(f.key,{key:'different-result-key',payload:{done:true}})).rejects.toThrow(/different intent/);
    expect((await pool.query('select count(*) from aa_calls where invocation=$1',[f.key])).rows[0]).toEqual(count);
    const pass=await h.reconcile();

    expect(pass.some(r=>r.state==='retained')).toBe(true);
    const due=(await pool.query('select kind,done from aa_obligations where invocation=$1',[f.key])).rows;

    expect(due.filter(r=>['result','native-input','native-start'].includes(r.kind)).every(r=>r.done)).toBe(true);
    // No trusted model receipts in this case: native completion refunds nothing.
    expect((await pool.query("select charged,reserved from aa_calls where invocation=$1 and settlement is null",[f.key])).rows.every(r=>JSON.stringify(r.charged)===JSON.stringify(r.reserved))).toBe(true);
    await h.observations.sync();
    expect(await h.answer(waits[0].waitId,'approved','answer-1')).toEqual(receipt);
    await expect(h.answer(waits[0].waitId,'changed','answer-1')).rejects.toThrow(/conflict/);
    expect((await pool.query("select done from aa_obligations where invocation=$1 and kind='native-control-v3'",[f.key])).rows).toEqual([{done:true}]);
  } finally {await h?.close();await persistence.close();expect(persistence.database.pool.totalCount).toBe(0);}
});

test('invalid result permanently denies effects and cannot mint completion-only authority',async()=>{
  const f=await fixture(),permit=await f.permit();

  await expect(f.authority.nativeResult(f.key,{done:false},permit,cost)).rejects.toThrow();
  await expect(f.authority.completionOnly(f.key)).rejects.toThrow(/retained result/);
  await expect(f.authority.reserveCall(permit,randomUUID(),{kind:'model'},cost)).rejects.toThrow(/seal barrier/);
  await expect(f.authority.nativeResult(f.key,{done:true},permit,cost)).rejects.toThrow(/seal barrier/);
  expect((await pool.query('select sealed,seal from aa_invocations where id=$1',[f.key])).rows[0]).toMatchObject({sealed:true,seal:null});
  expect((await pool.query('select settlement from aa_calls where invocation=$1',[f.key])).rows).toEqual([{settlement:null}]);
});
