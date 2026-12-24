import { test, expect, afterAll } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { GoalStore } from '../../src/grouped-goal/store.js';
import { digest, type Catalog } from '../../src/grouped-goal/contracts.js';
import { ApplicationAuthority, type ProcessProof, type AuthorityAdapters, type UsageObservation, type InputOperationObservation, type WaitObservation } from '../../src/grouped-goal/application-authority/authority.js';
import { PostgresTarget } from '../../src/grouped-goal/application-authority/target.js';

const pool = new pg.Pool({ connectionString:process.env.NATIVE_PG_URL });
const receiving = new pg.Pool({ connectionString:process.env.NATIVE_PG_URL });
const schema = z.strictObject({ done:z.literal(true) });
const input = z.strictObject({ outcome:z.string(),source:z.strictObject({repository:z.string(),commit:z.string(),tree:z.string()}),contextRefs:z.array(z.string()) });
const workflow = { id:'feature',version:'1',definition:digest('def'),resources:digest('resources'),policy:digest('policy'),inputSchema:digest(z.toJSONSchema(input)),outputSchema:digest(z.toJSONSchema(schema)) };
const entry = { pin:workflow,notes:'test',context:[],requiredOutcomes:[],input,output:schema };
const catalog: Catalog = { revision:digest([{...entry,input:z.toJSONSchema(input),output:z.toJSONSchema(schema)}]),workflows:[entry] };
const store = new GoalStore(pool,catalog);
const ceiling = { calls:4,tokens:100,cost:100,wall:100 };
const cost = { calls:1,tokens:25,cost:25,wall:25 };
const proof = (): ProcessProof => ({reservation:randomUUID(),boot:randomUUID(),nonce:randomUUID()+randomUUID()});

async function fixture() {
  await store.migrate();
  const source = { repository:'isolated',commit:'a'.repeat(40),tree:'b'.repeat(40) };
  const start = { key:randomUUID(),workspace:'local',taskRefs:[{id:randomUUID(),revision:'1'}],outcome:'deliver',contextRefs:[] };
  const graph = { revision:'1',source,tasks:[{ref:start.taskRefs[0],requires:[],outcome:'deliver'}] };
  const {id:goal} = await store.start('caller',start,graph);
  const pass = await store.openPass(goal,'caller');
  const unit = { id:'u',tasks:start.taskRefs,workflow,requires:[],rationale:'one',input:{outcome:'deliver',source,contextRefs:[]},resultContract:'exact-source-check-independent-review/v1' as const };

  await store.accept('caller',pass,{ graphRevision:'1',source,catalogRevision:catalog.revision,rationale:'one',units:[unit],blocked:[] });
  await store.markAttempted((await store.dispatches(goal,'caller'))[0]);
  const closure = digest({workflow,source,role:'implementer',schema:workflow.outputSchema});
  const config = {workspace:'local',actor:'caller',principal:'worker',provider:'fixture',roles:{implementer:{principal:'worker',closure,schema,schemaDigest:workflow.outputSchema}},invocationBudget:ceiling,goalBudget:ceiling};
  const descriptor={protocol:2 as const,deployment:digest('deployment'),source:digest(source),resources:workflow.resources,model:digest('model'),tools:digest('tools'),result:workflow.outputSchema};
  const observations=new Map<string,UsageObservation>();
  const inputObservations=new Map<string,InputOperationObservation>();
  const waitObservations=new Map<string,WaitObservation>();
  const nativeObservations=new Map<string,NonNullable<Awaited<ReturnType<NonNullable<AuthorityAdapters['native']>>>>>();
  const consumption=new Map<string,NonNullable<Awaited<ReturnType<NonNullable<AuthorityAdapters['consumption']>>>>>();
  const adapters:AuthorityAdapters={waits:async ref=>waitObservations.get(ref),inputOperation:async ref=>inputObservations.get(ref),legacyClear:async()=>true,occurrence:async(_unit,generation,phase,turn,role)=> [1,2].includes(generation) && phase===`implement:${generation-1}` && ['0','next','second'].includes(turn) && role==='implementer' ? {phase,turn,role,context:digest('context'),repair:generation-1,resources:workflow.resources,descriptor}:undefined,usage:async ref=>observations.get(ref),native:async ref=>nativeObservations.get(ref),consumption:async item=>consumption.get(item.id)};
  const authority = new ApplicationAuthority(store,config,adapters);

  await authority.migrate();
  const intent = {protocol:2 as const,goal,unit:'u',phase:'implement:0',role:'implementer',turn:'0',closure,context:digest('context'),native:{log:randomUUID(),thread:randomUUID(),input:randomUUID(),incarnation:randomUUID()}};
  const key = await authority.admit(intent), p = proof();
  const targetName = randomUUID();
  const target = new PostgresTarget(authority,receiving,[targetName],cost);

  await target.migrate();

  async function permit() { await authority.reserve(key,p,descriptor);

    return authority.confirm(key,p,randomUUID()); }

  // Explicit native-observer FIXTURE, not a Harness or ordinary caller payload.
  async function observeWaits(delivery:{originInput:string;originOperation:string;originRun:string;parent:string|null;observation:string;waits:string[];kind:string}) {
    const reference=randomUUID();

    inputObservations.set(reference,{invocation:key,native:intent.native,input:delivery.originInput,operation:delivery.originOperation,run:delivery.originRun,status:'interrupted',delivery:delivery.parent,parentOperation:null});

    if(delivery.parent===null) await authority.linkInputOperation(key,reference);

    waitObservations.set(delivery.observation,{invocation:key,native:intent.native,input:delivery.originInput,operation:delivery.originOperation,run:delivery.originRun,version:'fixture-v1',open:true,waits:delivery.waits.map(id=>({id,kind:delivery.kind==='answer'?'question':'interrupt'}))});
  }

  return {authority,key,p,target,targetName,permit,intent,config,goal,descriptor,adapters,observations,inputObservations,nativeObservations,consumption,unit,source,graph,waitObservations,observeWaits};
}

afterAll(async () => {
  const rows: Record<string,unknown> = {};

  for (const table of ['aa_invocations','aa_receivers','aa_receiver_requests','aa_calls','aa_effects','aa_target_values','aa_target_observations','aa_history','aa_obligations','aa_observations','aa_occurrences','aa_native_identity','aa_logs','aa_native_starts','aa_ancestry','aa_input_ownership','aa_children','gg_executions']) rows[table] = (await pool.query('select * from '+table)).rows;

  if(process.env.NATIVE_PG_URL) await writeFile(process.env.APP_ROWS_PATH ?? '/tmp/authority-rows.private.json',JSON.stringify(rows,null,2));

  await receiving.end(); await pool.end();
  expect(pool.totalCount).toBe(0);expect(pool.waitingCount).toBe(0);
  expect(receiving.totalCount).toBe(0);expect(receiving.waitingCount).toBe(0);

  if(process.env.NATIVE_PG_URL) await writeFile((process.env.APP_ROWS_PATH ?? '/tmp/authority-rows.private.json')+'.pools.json',JSON.stringify({application:{total:pool.totalCount,waiting:pool.waitingCount},receiving:{total:receiving.totalCount,waiting:receiving.waitingCount}}));
});
test('concurrent first migration and identical admission are unique; changed native intent conflicts',async () => {
  const f = await fixture();

  await Promise.all([f.authority.migrate(),f.authority.migrate()]);
  expect(await Promise.all(Array.from({length:8},() => f.authority.admit(f.intent)))).toEqual(Array(8).fill(f.key));
  await expect(f.authority.admit({...f.intent,native:{...f.intent.native,input:'changed'}})).rejects.toThrow(/conflict/);
});
test('role registry metadata cannot replace actual retained execution/source lineage',async () => {
  const f = await fixture();

  await pool.query('update gg_executions set scope=jsonb_set(scope,\'{authority}\',\'"forged"\') where binding=(select binding from aa_invocations where id=$1)',[f.key]);
  await expect(f.authority.reserve(f.key,f.p,f.descriptor)).rejects.toThrow(/lineage/);
});
test('forged role, workspace, source closure and unknown fields denied',async () => {
  const f = await fixture();

  await expect(f.authority.admit({...f.intent,role:'reviewer'})).rejects.toThrow();
  await expect(f.authority.admit({...f.intent,closure:digest('forged')})).rejects.toThrow();
  await expect(f.authority.admit({...f.intent,actor:'forged'} as any)).rejects.toThrow();
  const other = new ApplicationAuthority(store,{...f.config,workspace:'foreign'},f.adapters);

  await expect(other.admit(f.intent)).rejects.toThrow(/workspace/);
});
test('reservation readback never permits target acceptance; explicit confirm required',async () => {
  const f = await fixture();

  await f.authority.reserve(f.key,f.p,f.descriptor);
  const fake = {invocation:f.key,permit:randomUUID(),fence:1,proof:f.p};

  await expect(f.target.attempt(fake,{target:f.targetName,expected:0,value:'x'})).rejects.toThrow(/stale/);
  expect((await f.authority.reserve(f.key,f.p,f.descriptor)).state).toBe('reserved');
});
test('lost reservation ACK recovers same identity and explicitly confirms',async () => {
  const f = await fixture();

  await f.authority.reserve(f.key,f.p,f.descriptor); // discard committed ACK
  expect((await f.authority.reserve(f.key,f.p,f.descriptor)).state).toBe('reserved');
  const request = randomUUID(), permit = await f.authority.confirm(f.key,f.p,request);

  expect(await f.authority.confirm(f.key,f.p,request)).toEqual(permit);
  await expect(f.authority.confirm(f.key,{...f.p,boot:randomUUID()},request)).rejects.toThrow(/proof/);
});
test('expired unconfirmed reservation makes positive progress; delayed old confirm denied',async () => {
  const f = await fixture();

  await f.authority.reserve(f.key,f.p,f.descriptor,1);
  await new Promise(r => setTimeout(r,15)); const next = proof();

  await f.authority.reserve(f.key,next,f.descriptor); const permit = await f.authority.confirm(f.key,next,randomUUID());

  expect(permit.fence).toBe(1);
  await expect(f.authority.confirm(f.key,f.p,randomUUID())).rejects.toThrow(/proof/);
});
test('confirmed permits cannot be stolen by expiry or readback',async () => {
  const f = await fixture();

  await f.authority.reserve(f.key,f.p,f.descriptor,1); // confirm before DB expiry is not assumed
  await new Promise(r => setTimeout(r,5)); await f.authority.reserve(f.key,proof(),f.descriptor);
  // use a separate fixture to avoid expired confirmation race
  const g = await fixture();

  await g.permit();
  await pool.query("update aa_receivers set deadline=clock_timestamp()-interval '1 day' where invocation=$1",[g.key]);
  await expect(g.authority.reserve(g.key,proof(),g.descriptor)).rejects.toThrow();
  await expect(g.authority.revoke(g.key)).rejects.toThrow(/outstanding/);
});
test('concurrent reservation chooses one process, not multiple permits',async () => {
  const f = await fixture(); const settled = await Promise.allSettled(Array.from({length:6},() => f.authority.reserve(f.key,proof(),f.descriptor)));

  expect(settled.filter(s=>s.status==='fulfilled')).lengthOf(1);
});
test('pre-call budget reservations are shared, concurrent, immutable and restart durable',async () => {
  const f = await fixture(), permit = await f.permit();
  const all = await Promise.allSettled(Array.from({length:8},(_,i)=>f.authority.reserveCall(permit,'call'+i,{i},cost)));

  expect(all.filter(s=>s.status==='fulfilled')).lengthOf(4);
  const restart = new ApplicationAuthority(store,f.config,f.adapters);

  await expect(restart.reserveCall(permit,'new-id',{},cost)).rejects.toThrow(/budget/);
  // Concurrent winners are nondeterministic; exercise immutable conflict on an
  // actually committed winner rather than assuming call0 acquired the lock first.
  const winner=(await pool.query('select id from aa_calls where invocation=$1 order by id limit 1',[f.key])).rows[0].id;

  await expect(restart.reserveCall(permit,winner,{changed:true},cost)).rejects.toThrow(/conflict/);
});
test('negative/overreported usage rejected and unknown calls do not refund',async () => {
  const f = await fixture(), permit = await f.permit();

  await f.authority.reserveCall(permit,'a',{},ceiling);

  for(const value of [-1,101]) {
    f.observations.set('bad'+value,{invocation:f.key,call:'a',input:{},provider:'fixture',state:'settled',dimensions:{tokens:{state:'unknown'},cost:{state:'reported',value},wall:{state:'unknown'}}});
    await expect(f.authority.reconcileCall(f.key,'a','bad'+value)).rejects.toThrow();
  }

  await expect(f.authority.reserveCall(permit,'b',{},cost)).rejects.toThrow(/budget/);
});
test('receiving target commits once across concurrent acceptance and lost result ACK',async () => {
  const f = await fixture(), permit = await f.permit(), op={target:f.targetName,expected:0,value:'once'};

  await f.target.attempt(permit,op);
  const results = await Promise.all([f.target.accept(permit,op),f.target.accept(permit,op)]);

  expect(results[0]).toEqual(results[1]); expect(results[0].state).toBe('applied');
  expect(await f.target.reconcile(f.key,op)).toEqual(results[0]);
  expect((await receiving.query('select count(*)::int n from aa_target_observations where effect=$1',[digest(['local',f.key,digest(['replace',f.targetName,0])])])).rows[0].n).toBe(1);
});
test('unknown receiving outcome blocks fresh semantic slot across invocations',async () => {
  const f = await fixture(), permit = await f.permit(), op={target:f.targetName,expected:44,value:'unknown'};

  await f.target.attempt(permit,op); expect(await f.target.reconcile(f.key,op)).toEqual({state:'unknown'});
  await expect(f.target.attempt(permit,{...op,expected:45})).rejects.toThrow(/overlap/);
  const second = await f.authority.admit({...f.intent,turn:'next',native:{log:randomUUID(),thread:randomUUID(),input:randomUUID(),incarnation:randomUUID()}});
  const p = proof();

  await f.authority.reserve(second,p,f.descriptor); const next = await f.authority.confirm(second,p,randomUUID());

  await expect(f.target.attempt(next,{...op,expected:46})).rejects.toThrow(/overlap/);
  await f.target.accept(permit,op); expect((await f.target.reconcile(f.key,op)).state).toBe('rejected');
});
test('semantic slot rejects changed action regardless of fresh caller identity',async () => {
  const f = await fixture(), permit = await f.permit(), op={target:f.targetName,expected:87,value:'first'};

  await f.target.attempt(permit,op);
  await expect(f.target.attempt(permit,{...op,value:'changed'})).rejects.toThrow(/conflict/);
  await expect(f.target.accept(permit,{...op,value:'changed'})).rejects.toThrow();
  await f.target.accept(permit,op); await f.target.reconcile(f.key,op);
});
test('cancel at receiving acceptance denies mutation but retains unknown obligation',async () => {
  const f = await fixture(), permit = await f.permit(), op={target:f.targetName,expected:123,value:'denied'};

  await f.target.attempt(permit,op); await f.authority.cancel(f.key);
  await expect(f.target.accept(permit,op)).rejects.toThrow(/barrier/);
  expect(await f.target.reconcile(f.key,op)).toEqual({state:'unknown'});
});
test('durable invalid seal attempt denies effects across reconstructed service',async () => {
  const f = await fixture(), permit = await f.permit();

  await expect(f.authority.seal(f.key,{key:'result',payload:{done:false}})).rejects.toThrow();
  const restart = new ApplicationAuthority(store,f.config,f.adapters);

  await expect(restart.reserveCall(permit,'after-seal',{},cost)).rejects.toThrow(/barrier/);
});
test('schema-bound compatible AgentResult seal retrieves exact receipt and conflicts changed payload',async () => {
  const f = await fixture(); const result = await f.authority.seal(f.key,{key:'result',payload:{done:true}});

  expect(await f.authority.seal(f.key,{key:'result',payload:{done:true}})).toEqual(result);
  await expect(f.authority.seal(f.key,{key:'changed',payload:{done:true}})).rejects.toThrow(/different/);
});
test('stale permit rejected at actual receiving boundary',async () => {
  const f = await fixture(), permit = await f.permit(), op={target:f.targetName,expected:654,value:'stale'};

  await f.target.attempt(permit,op);
  await pool.query('update aa_receivers set fence=fence+1 where invocation=$1',[f.key]);
  await expect(f.target.accept(permit,op)).rejects.toThrow(/stale/);
});
test('bounded due rotation progresses past repeatedly failed items',async () => {
  const f = await fixture();
  const seen = new Set<string>();

  for(let n=0;n<100;n++) { const batch=await f.authority.due(1);

    for(const item of batch) { seen.add(item.id); await f.authority.failed(item.invocation,item.id,new Error('isolated')); } }

  const count = Number((await pool.query("select count(*) n from aa_obligations where workspace='local'")).rows[0].n);

  expect(seen.size).toBeGreaterThan(10); expect(seen.size).toBeLessThanOrEqual(count);
});
test('transaction-aware records roll back with caller transaction',async () => {
  const before = Number((await pool.query('select count(*) n from gg_authority')).rows[0].n);
  const key = randomUUID();

  await expect(store.transaction(async db => { await db.query('insert into gg_authority values($1,1,$2)',[key,{}]);
    // The supplied client sees the uncommitted row and validates it; the pool cannot see it.
    await expect(store.records(db).read(key)).rejects.toThrow();
    expect(await store.records().read(key)).toBeNull();

    throw Error('rollback'); })).rejects.toThrow('rollback');
  expect(Number((await pool.query('select count(*) n from gg_authority')).rows[0].n)).toBe(before);
});
test('real subprocess exit and fresh-process read observes durable seal denial',async () => {
  const f=await fixture();

  await expect(f.authority.seal(f.key,{key:'bad',payload:{}})).rejects.toThrow();
  const script = `import pg from 'pg';const p=new pg.Pool({connectionString:process.env.NATIVE_PG_URL});const r=await p.query('select sealed from aa_invocations where id=$1',[process.argv[1]]);if(!r.rows[0]?.sealed)process.exitCode=1;console.log(JSON.stringify(r.rows));await p.end();`;
  const child = spawn(process.execPath,['--input-type=module','-e',script,f.key],{env:{...process.env},stdio:['ignore','pipe','pipe']});
  let out='';

  child.stdout.on('data',d=>out+=d);
  const code=await new Promise(resolve=>child.once('exit',resolve));

  expect(code).toBe(0); expect(out).toContain('true');
  expect(()=>process.kill(child.pid!,0)).toThrow();
});
test('independent goal budget spans multiple invocation identities',async () => {
  const f=await fixture(), first=await f.permit();

  await f.authority.reserveCall(first,'full',{},ceiling);
  const key=await f.authority.admit({...f.intent,turn:'second',native:{log:randomUUID(),thread:randomUUID(),input:randomUUID(),incarnation:randomUUID()}});
  const p=proof();

  await f.authority.reserve(key,p,f.descriptor); const second=await f.authority.confirm(key,p,randomUUID());

  await expect(f.authority.reserveCall(second,'reset-attempt',{},cost)).rejects.toThrow(/goal budget/);
});
test('cancel and actual receiving acceptance serialize with one linearization order',async () => {
  const f=await fixture(), permit=await f.permit(),op={target:f.targetName,expected:0,value:'racing'};

  await f.target.attempt(permit,op);
  const [accepted] = await Promise.allSettled([f.target.accept(permit,op),f.authority.cancel(f.key)]);
  const result=await f.target.reconcile(f.key,op);

  if(accepted.status==='fulfilled') expect(result.state).toBe('applied'); else expect(result.state).toBe('unknown');

  await expect(f.target.attempt(permit,{...op,expected:1})).rejects.toThrow(/barrier/);
});
test('lost receiving commit ACK reconciles exact result without repeating mutation',async () => {
  const f=await fixture(),permit=await f.permit(),op={target:f.targetName,expected:0,value:'ack-lost'};

  await f.target.attempt(permit,op);
  await expect((async()=>{await f.target.accept(permit,op);

    throw Error('injected lost commit ACK');})()).rejects.toThrow(/ACK/);
  expect((await f.target.reconcile(f.key,op)).state).toBe('applied');
  await f.authority.cancel(f.key);
  // Reading saved success after cancel does not mutate or renew authority.
  expect((await f.target.accept(permit,op)).version).toBe(1);
});
test('R1 arbitrary phase/turn/context and same native alias across distinct I reject',async()=>{
  const f=await fixture();

  await expect(f.authority.admit({...f.intent,phase:'invented'})).rejects.toThrow(/occurrence/);
  await expect(f.authority.admit({...f.intent,turn:'invented'})).rejects.toThrow(/occurrence/);
  await expect(f.authority.admit({...f.intent,turn:'next',context:digest('forged')})).rejects.toThrow(/context/);
  await expect(f.authority.admit({...f.intent,turn:'next'})).rejects.toThrow(/ownership/);
  const childNative={...f.intent.native,thread:randomUUID(),input:randomUUID()};
  const child=await f.authority.admit({...f.intent,turn:'next',native:childNative});

  await f.authority.retainChild(f.key,child,'native');
  await expect(f.authority.retainChild(f.key,child,'application')).rejects.toThrow(/conflict/);
  await expect(f.authority.admit({...f.intent,turn:'second',native:{...childNative,thread:randomUUID(),input:randomUUID(),incarnation:randomUUID()}})).rejects.toThrow(/incarnation/);
  const permit=await f.permit();

  await f.authority.attemptNative(permit);
  f.nativeObservations.set('origin',{invocation:f.key,permit:permit.permit,fence:permit.fence,native:f.intent.native,state:'observed',operation:'fixture-origin'});
  await f.authority.observeNative(permit,'origin');
  const delivery={id:'d',kind:'answer',originInput:f.intent.native.input,originOperation:'fixture-origin',originRun:'run-0',observation:randomUUID(),waits:['q'],input:randomUUID(),payload:digest('answer'),parent:null};

  await f.observeWaits(delivery);
  await f.authority.retainDelivery(f.key,delivery); await f.authority.retainDelivery(f.key,delivery);
  await expect(f.authority.retainDelivery(f.key,{...delivery,payload:digest('changed')})).rejects.toThrow(/conflict/);
  await expect(f.authority.retainDelivery(f.key,{...delivery,id:'d2',parent:'missing'})).rejects.toThrow(/parent/);
  expect((await pool.query("select count(*)::int n from aa_ancestry where invocation=$1",[f.key])).rows[0].n).toBe(4);
});

// Graph fixtures are admitted through the ordinary authorized same-goal API.
async function childGraph() {
  const f=await fixture();
  const nodes=[f.key];

  for(const turn of ['next','second']) nodes.push(await f.authority.admit({...f.intent,turn,native:{...f.intent.native,thread:randomUUID(),input:randomUUID()}}));

  async function snapshot() {
    return {
      edges:(await pool.query('select c.* from aa_children c join aa_invocations i on i.id=c.parent where i.goal=$1 order by c.child',[f.goal])).rows,
      history:(await pool.query('select h.* from aa_history h join aa_invocations i on i.id=h.invocation where i.goal=$1 order by h.seq',[f.goal])).rows,
    };
  }

  return {...f,nodes,snapshot};
}

test('R1 child graph rejects sequential reverse cycle; exact retry and lawful branch retain immutable history',async()=>{
  const f=await childGraph(),[a,b,c]=f.nodes;

  await f.authority.retainChild(a,b,'native');
  const before=await f.snapshot();

  await f.authority.retainChild(a,b,'native');
  expect(await f.snapshot()).toEqual(before);
  await expect(f.authority.retainChild(b,a,'native')).rejects.toThrow(/cycle/);
  await expect(f.authority.retainChild(a,b,'application')).rejects.toThrow(/conflict/);
  await expect(f.authority.retainChild(c,b,'native')).rejects.toThrow(/conflict/);
  expect(await f.snapshot()).toEqual(before); // all rejected transactions rolled back
  await f.authority.retainChild(a,c,'application'); // branching is not a cycle
  const after=await f.snapshot();

  expect(after.edges).toHaveLength(2);
  expect(after.history.filter(h=>h.kind==='child-retained')).toHaveLength(2);
  expect(after.history).toEqual(expect.arrayContaining(before.history));
});
test('R1 child graph rejects longer cycles across native and application edges without history changes',async()=>{
  for(const kinds of [['native','native','native'],['native','application','native'],['application','native','application']] as const) {
    const f=await childGraph(),[a,b,c]=f.nodes;

    await f.authority.retainChild(a,b,kinds[0]);
    await f.authority.retainChild(b,c,kinds[1]);
    const before=await f.snapshot();

    await expect(f.authority.retainChild(c,a,kinds[2])).rejects.toThrow(/cycle/);
    expect(await f.snapshot()).toEqual(before);
    await f.authority.retainChild(b,c,kinds[1]);
    expect(await f.snapshot()).toEqual(before);
  }
});
test('R1 concurrent opposing child edges serialize: exactly one commits, including mixed edge kinds',async()=>{
  for(const kinds of [['native','native'],['native','application']] as const) {
    const f=await childGraph(),[a,b]=f.nodes;
    const before=await f.snapshot();
    const results=await Promise.allSettled([f.authority.retainChild(a,b,kinds[0]),f.authority.retainChild(b,a,kinds[1])]);

    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    const rejected=results.find(r=>r.status==='rejected') as PromiseRejectedResult;

    expect(String(rejected.reason)).toMatch(/cycle/);
    const after=await f.snapshot();

    expect(after.edges).toHaveLength(1);
    expect(after.history.length).toBe(before.history.length+1);
    const edge=after.edges[0];

    await f.authority.retainChild(edge.parent,edge.child,edge.kind);
    expect(await f.snapshot()).toEqual(after);
  }
});
test('R1 deduplicated child traversal terminates on malformed old cycles without rewriting them',async()=>{
  const f=await childGraph(),[a,b,c]=f.nodes;

  // Deliberate corrupt-old-data fixture in this new test database only, not API admission.
  await pool.query("insert into aa_children values($1,$2,'native'),($2,$1,'application')",[a,b]);
  const before=await f.snapshot();

  await f.authority.retainChild(a,c,'application'); // ancestry loops but does not reach C
  const after=await f.snapshot();

  expect(after.edges).toHaveLength(3);
  expect(after.edges).toEqual(expect.arrayContaining(before.edges));
  expect(after.history.length).toBe(before.history.length+1);
  await f.authority.retainChild(a,c,'application');
  expect(await f.snapshot()).toEqual(after);
});
test('R1 strict descriptor denies v1 conversion, unpinned model/tool/source and extra fields',async()=>{
  const f=await fixture();

  for(const descriptor of [{},{...f.descriptor,protocol:1},{...f.descriptor,model:digest('other')},{...f.descriptor,source:digest('other')},{...f.descriptor,tools:digest('other')},{...f.descriptor,legacyFence:1}]) await expect(f.authority.reserve(f.key,f.p,descriptor)).rejects.toThrow();
  expect((await pool.query('select * from aa_receivers where invocation=$1',[f.key])).rowCount).toBe(0);
  const legacy=new ApplicationAuthority(store,f.config,{...f.adapters,legacyClear:async()=>false});

  await expect(legacy.admit(f.intent)).rejects.toThrow(/legacy-v1/);
});
test('R2 confirmed never-attempted retires, late old permit denies, fresh OS process confirms SAME I',async()=>{
  const f=await fixture(),permit=await f.permit();

  await f.authority.retireUnsent(permit);
  await expect(f.authority.attemptNative(permit)).rejects.toThrow(/stale/);
  const child=spawn(process.execPath,['--import','./node_modules/tsx/dist/loader.mjs','tests/application-authority/restart.ts'],{env:{PATH:process.env.PATH,NATIVE_PG_URL:process.env.NATIVE_PG_URL,APP_INVOCATION:f.key,APP_TRUSTED_CONFIG:JSON.stringify(f.config),APP_DESCRIPTOR:JSON.stringify(f.descriptor)},stdio:['ignore','pipe','pipe']});
  let out='',err='';

  child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
  const code=await new Promise(resolve=>child.once('exit',resolve));

  expect(code,err).toBe(0);
  const result=JSON.parse(out);

  expect(result.key).toBe(f.key);expect(result.fence).toBeGreaterThan(permit.fence);expect(result.nativeStarted).toBe(false);expect(()=>process.kill(child.pid!,0)).toThrow();
});
test('R2 attempted native is unknown without bound observation; only exact settled evidence permits revoke',async()=>{
  const f=await fixture(),permit=await f.permit();

  await f.authority.attemptNative(permit);
  expect(await f.authority.observeNative(permit,'absent')).toBe('unknown');
  await expect(f.authority.retireUnsent(permit)).rejects.toThrow(/attempted/);
  await expect(f.authority.revoke(f.key)).rejects.toThrow(/outstanding/);
  f.nativeObservations.set('wrong',{invocation:f.key,permit:randomUUID(),fence:permit.fence,native:f.intent.native,state:'settled',operation:'fixture-operation'});
  await expect(f.authority.observeNative(permit,'wrong')).rejects.toThrow(/mismatch/);
  f.nativeObservations.set('bound',{invocation:f.key,permit:permit.permit,fence:permit.fence,native:f.intent.native,state:'settled',operation:'fixture-operation'});
  expect(await f.authority.observeNative(permit,'bound')).toBe('settled');await f.authority.revoke(f.key);
  expect((await pool.query("select fact from aa_ancestry where invocation=$1 and id='operation:fixture-operation'",[f.key])).rowCount).toBe(1);
});
test('R3 partial reported usage retains unknown worst case, calls never refund and evidence immutable',async()=>{
  const f=await fixture(),permit=await f.permit();

  await f.authority.reserveCall(permit,'provider-call',{input:'N0'},cost);
  const observation:UsageObservation={invocation:f.key,call:'provider-call',input:{input:'N0'},provider:'fixture',state:'settled',dimensions:{tokens:{state:'reported',value:5},cost:{state:'unknown'},wall:{state:'unknown'}}};

  f.observations.set('partial',observation);await f.authority.reconcileCall(f.key,'provider-call','partial');
  expect((await pool.query('select charged from aa_calls where invocation=$1 and id=$2',[f.key,'provider-call'])).rows[0].charged).toEqual({...cost,tokens:5});
  await f.authority.reconcileCall(f.key,'provider-call','partial');
  f.observations.set('partial',{...observation,dimensions:{...observation.dimensions,cost:{state:'reported',value:0}}});
  await expect(f.authority.reconcileCall(f.key,'provider-call','partial')).rejects.toThrow(/conflict/);
  await expect(f.authority.reconcileCall(f.key,'provider-call','numeric-fake')).rejects.toThrow(/unbound/);
});
test('R3 unreported/unknown zero, missing dimensions, forged identity and crosscall observation reject or retain worst case',async()=>{
  const f=await fixture(),permit=await f.permit();

  await f.authority.reserveCall(permit,'a',{input:'a'},cost);await f.authority.reserveCall(permit,'b',{input:'b'},cost);
  const observation:UsageObservation={invocation:f.key,call:'a',input:{input:'a'},provider:'fixture',state:'unknown',dimensions:{tokens:{state:'unknown'},cost:{state:'unknown'},wall:{state:'unknown'}}};

  f.observations.set('unknown',observation);await f.authority.reconcileCall(f.key,'a','unknown');
  expect((await pool.query("select charged from aa_calls where invocation=$1 and id='a'",[f.key])).rows[0].charged).toEqual(cost);
  await expect(f.authority.reconcileCall(f.key,'b','unknown')).rejects.toThrow(/unbound/);
  f.observations.set('forged',{...observation,invocation:'foreign'});await expect(f.authority.reconcileCall(f.key,'b','forged')).rejects.toThrow(/unbound/);
  f.observations.set('missing',{...observation,call:'b',input:{input:'b'},dimensions:{tokens:{state:'reported',value:0}}} as UsageObservation);
  await expect(f.authority.reconcileCall(f.key,'b','missing')).rejects.toThrow();
  expect((await pool.query("select settlement from aa_calls where invocation=$1 and id='a'",[f.key])).rows[0].settlement).toBeNull();
  await expect(f.authority.retireUnsent(permit)).rejects.toThrow(/outstanding calls/);
});
test('R4 same workspace unauthorized actor/principal cannot select OR rotate Bob obligations',async()=>{
  const f=await fixture();const before=(await pool.query('select id,checked,due from aa_obligations where invocation=$1',[f.key])).rows;

  for(const config of [{...f.config,actor:'Alice'},{...f.config,principal:'Alice'},{...f.config,roles:{}}]) {
    const alice=new ApplicationAuthority(store,config,f.adapters);

    expect(await alice.due(100)).toEqual([]);expect(await alice.consumeDue(100)).toEqual([]);
  }

  expect((await pool.query('select id,checked,due from aa_obligations where invocation=$1',[f.key])).rows).toEqual(before);
});
test('R4 finite typed pass retains unwired failures and consumes eligible unrelated application work',async()=>{
  const f=await fixture();

  await f.permit();await f.authority.seal(f.key,{key:'result',payload:{done:true}});
  let consumed=0;

  for(let i=0;i<8;i++) { const batch=await f.authority.consumeDue(100);

    consumed+=batch.filter(x=>x.state==='settled').length;await new Promise(r=>setTimeout(r,110)); }

  expect(consumed).toBeGreaterThan(0);
  const rows=(await pool.query('select kind,done,error from aa_obligations where invocation=$1',[f.key])).rows;

  expect(rows.find(r=>r.kind==='result')?.done).toBe(true);expect(rows.find(r=>r.kind==='native-input')?.done).toBe(true);
  expect(rows.find(r=>r.kind==='native-start')?.done).toBe(false);expect(rows.find(r=>r.kind==='native-start')?.error).toContain('observer');
});
test('R1 typed original and delivery input-operation ancestry rejects forged/missing/conflicting native evidence',async()=>{
  const f=await fixture(),permit=await f.permit();

  await f.authority.attemptNative(permit);
  f.nativeObservations.set('typed-origin-observation',{invocation:f.key,permit:permit.permit,fence:permit.fence,native:f.intent.native,state:'observed',operation:'typed-origin'});await f.authority.observeNative(permit,'typed-origin-observation');
  await expect(f.authority.linkInputOperation(f.key,'absent')).rejects.toThrow(/unavailable/);
  const original:InputOperationObservation={invocation:f.key,native:f.intent.native,input:f.intent.native.input,operation:'typed-origin',run:'run-0',status:'interrupted',delivery:null,parentOperation:null};

  f.inputObservations.set('original',original);await f.authority.linkInputOperation(f.key,'original');await f.authority.linkInputOperation(f.key,'original');
  f.inputObservations.set('changed',{...original,run:'changed'});await expect(f.authority.linkInputOperation(f.key,'changed')).rejects.toThrow(/conflict/);
  const delivery={id:'typed-d',kind:'resolve',originInput:f.intent.native.input,originOperation:'typed-origin',originRun:'run-0',observation:randomUUID(),waits:['wait-a','wait-b'],input:randomUUID(),payload:digest('complete-group'),parent:null};

  await f.observeWaits(delivery);await f.authority.retainDelivery(f.key,delivery);
  f.inputObservations.set('delivery',{...original,input:delivery.input,operation:'typed-next',run:'run-1',status:'completed',delivery:delivery.id,parentOperation:'typed-origin'});await f.authority.linkInputOperation(f.key,'delivery');
  f.inputObservations.set('forged',{...original,native:{...f.intent.native,thread:'other'}});await expect(f.authority.linkInputOperation(f.key,'forged')).rejects.toThrow(/ownership/);
});
test('R3 provider identity mismatch cannot settle usage even with matching input/call',async()=>{
  const f=await fixture(),permit=await f.permit();

  await f.authority.reserveCall(permit,'bound',{},cost);
  f.observations.set('other-provider',{invocation:f.key,call:'bound',input:{},provider:'other-provider',state:'settled',dimensions:{tokens:{state:'reported',value:0},cost:{state:'reported',value:0},wall:{state:'reported',value:0}}});
  await expect(f.authority.reconcileCall(f.key,'bound','other-provider')).rejects.toThrow(/provider/);
});
test('R1 retired native identity and log cannot be reused, including a new incarnation',async()=>{
  const f=await fixture();

  await f.authority.consumeDue(100);await f.authority.retireIdentity(f.key);
  await expect(f.authority.admit(f.intent)).rejects.toThrow(/incarnation|ownership/);
  await expect(f.authority.admit({...f.intent,turn:'next',native:{...f.intent.native,thread:randomUUID(),input:randomUUID(),incarnation:randomUUID()}})).rejects.toThrow(/incarnation/);
});
test('R4 constructor observer consumption is exact, immutable and failure-isolated',async()=>{
  const f=await fixture();const permit=await f.permit();

  await f.authority.attemptNative(permit);
  f.nativeObservations.set('operation',{invocation:f.key,permit:permit.permit,fence:permit.fence,native:f.intent.native,state:'observed',operation:'consumption-origin'});await f.authority.observeNative(permit,'operation');
  const delivery={id:'consume-d',kind:'answer',originInput:f.intent.native.input,originOperation:'consumption-origin',originRun:'run-0',observation:randomUUID(),waits:['wait'],input:randomUUID(),payload:digest('answer'),parent:null};

  await f.observeWaits(delivery);await f.authority.retainDelivery(f.key,delivery);
  const item=(await pool.query("select * from aa_obligations where invocation=$1 and kind='delivery'",[f.key])).rows[0];

  f.consumption.set(item.id,{id:item.id,invocation:f.key,kind:'delivery',intent:{forged:true},receivingIdentity:'fixture-receiver',state:'consumed'});
  await f.authority.consumeDue(100);expect((await pool.query('select done from aa_obligations where id=$1',[item.id])).rows[0].done).toBe(false);
  f.consumption.set(item.id,{id:item.id,invocation:f.key,kind:'delivery',intent:delivery,receivingIdentity:'fixture-receiver',state:'consumed'});
  await new Promise(r=>setTimeout(r,110));await f.authority.consumeDue(100);
  expect((await pool.query('select done from aa_obligations where id=$1',[item.id])).rows[0].done).toBe(true);
});
test('R5 receiving denial versus acceptance race retains exactly one terminal observation',async()=>{
  const f=await fixture(),permit=await f.permit(),op={target:f.targetName,expected:0,value:'denial-race'};

  await f.target.attempt(permit,op);
  const [accepted,denied]=await Promise.all([f.target.accept(permit,op),f.target.preventAcceptance(f.key,op)]);

  expect(accepted).toEqual(denied);expect(await f.target.reconcile(f.key,op)).toEqual(accepted);
  const values=(await receiving.query('select * from aa_target_values where target=$1',[f.targetName])).rows;

  expect(values.length).toBe(accepted.state==='applied'?1:0);
});
test('R5 positive receiving denial prevents late acceptance before overlap release and settles exact call',async()=>{
  const f=await fixture(),permit=await f.permit(),op={target:f.targetName,expected:0,value:'never-applied'};

  await f.target.attempt(permit,op);expect((await f.target.preventAcceptance(f.key,op)).state).toBe('known-unsent');
  expect((await f.target.reconcile(f.key,op)).state).toBe('known-unsent');
  expect((await f.target.accept(permit,op)).state).toBe('known-unsent');
  expect((await receiving.query('select * from aa_target_values where target=$1',[f.targetName])).rowCount).toBe(0);
  await f.target.attempt(permit,{...op,expected:1});
  await f.target.preventAcceptance(f.key,{...op,expected:1});await f.target.reconcile(f.key,{...op,expected:1});
  await f.authority.retireUnsent(permit);
});
test('R5 lawful accepted revision fences old I but unknown effect blocks cross-generation overlap',async()=>{
  const f=await fixture(),permit=await f.permit(),op={target:f.targetName,expected:0,value:'generation-one'};

  await f.target.attempt(permit,op);await f.target.reconcile(f.key,op);
  const pass=await store.openPass(f.goal,'caller');

  expect((await store.accept('caller',pass,{graphRevision:'1',source:f.source,catalogRevision:catalog.revision,rationale:'accepted same-source repair',units:[f.unit],blocked:[]})).kind).toBe('accepted');
  expect((await f.authority.advanceAcceptedRevision(f.key)).generation).toBe(2);
  await expect(f.target.accept(permit,op)).rejects.toThrow(/barrier|lineage|stale/);
  const next=await f.authority.admit({...f.intent,phase:'implement:1',native:{log:randomUUID(),thread:randomUUID(),input:randomUUID(),incarnation:randomUUID()}});
  const p=proof();

  await f.authority.reserve(next,p,f.descriptor);const nextPermit=await f.authority.confirm(next,p,randomUUID());

  await expect(f.target.attempt(nextPermit,{...op,expected:1})).rejects.toThrow(/overlap/);
  await f.target.preventAcceptance(f.key,op);await f.target.reconcile(f.key,op);
  await f.target.attempt(nextPermit,{...op,expected:1});expect((await f.target.accept(nextPermit,{...op,expected:1})).state).toBe('rejected');
});
test('R5 seal versus actual acceptance serializes; saved applied result is fact not new permission',async()=>{
  const f=await fixture(),permit=await f.permit(),op={target:f.targetName,expected:0,value:'seal-race'};

  await f.target.attempt(permit,op);
  const [accepted]=await Promise.allSettled([f.target.accept(permit,op),f.authority.seal(f.key,{key:'sealed',payload:{done:true}})]);
  const result=await f.target.reconcile(f.key,op);

  expect(result.state).toBe(accepted.status==='fulfilled'?'applied':'unknown');
  await expect(f.target.attempt(permit,{...op,expected:1})).rejects.toThrow(/barrier/);
});
test('correction2 native-observer FIXTURE: same-I multi-delivery, immutable events, full groups and rejected independent repros',async()=>{
  const f=await fixture(),p=await f.permit();

  await f.authority.attemptNative(p);
  f.nativeObservations.set('c2-origin',{invocation:f.key,permit:p.permit,fence:p.fence,native:f.intent.native,state:'observed',operation:'O0'});await f.authority.observeNative(p,'c2-origin');
  const d1={id:'D1',kind:'resolve',originInput:f.intent.native.input,originOperation:'O0',originRun:'R0',observation:randomUUID(),waits:['a','b'],input:randomUUID(),payload:digest('one'),parent:null};

  await f.observeWaits(d1);
  for(const bad of [{...d1,input:f.intent.native.input},{...d1,parent:'operation:O0'},{...d1,originInput:'unrelated'},{...d1,originRun:'wrong'},{...d1,waits:['invented']},{...d1,waits:['a']},{...d1,waits:['a','a']},{...d1,parent:'D1'}]) await expect(f.authority.retainDelivery(f.key,bad)).rejects.toThrow();
  await f.authority.retainDelivery(f.key,d1);await f.authority.retainDelivery(f.key,d1);

  for(const status of ['accepted','interrupted','completed'] as const) {
    const ref=randomUUID();

    f.inputObservations.set(ref,{invocation:f.key,native:f.intent.native,input:d1.input,operation:'O1',run:'R1',status,delivery:'D1',parentOperation:'O0'});await f.authority.linkInputOperation(f.key,ref);
  }

  const d2={...d1,id:'D2',input:randomUUID(),originInput:d1.input,originOperation:'O1',originRun:'R1',parent:'D1',observation:randomUUID()};

  await f.observeWaits(d2);
  await f.authority.retainDelivery(f.key,d2);await f.authority.retainDelivery(f.key,d2);
  const saved=f.waitObservations.get(d2.observation)!;

  f.waitObservations.set(d2.observation,{...saved,version:'changed-version'});
  await expect(f.authority.retainDelivery(f.key,d2)).rejects.toThrow(/conflict/);f.waitObservations.set(d2.observation,saved);
  await f.authority.migrate(); // restart/upgrade preserves original and all delivery reservations.
  const ref=randomUUID();

  f.inputObservations.set(ref,{invocation:f.key,native:f.intent.native,input:d2.input,operation:'O2',run:'R2',status:'completed',delivery:'D2',parentOperation:'O1'});await f.authority.linkInputOperation(f.key,ref);
  await expect(f.authority.retainDelivery(f.key,{...d2,payload:digest('changed')})).rejects.toThrow(/conflict/);
  await expect(f.authority.retainDelivery(f.key,{...d2,id:'D3',input:d1.input})).rejects.toThrow(/conflict/);
  const other=await f.authority.admit({...f.intent,turn:'next',native:{...f.intent.native,thread:randomUUID(),input:randomUUID()}});

  await expect(f.authority.admit({...f.intent,turn:'second',native:{...f.intent.native,thread:randomUUID(),input:d1.input}})).rejects.toThrow(/conflict/);
  expect(other).not.toBe(f.key);
  const changedRef=randomUUID();

  f.inputObservations.set(changedRef,{invocation:f.key,native:f.intent.native,input:d1.input,operation:'O1',run:'changed',status:'completed',delivery:'D1',parentOperation:'O0'});await expect(f.authority.linkInputOperation(f.key,changedRef)).rejects.toThrow(/conflict/);

  for(const patch of [{open:false},{run:'forged'},{native:{...f.intent.native,thread:'forged'}},{waits:[{id:'a',kind:'question' as const},{id:'b',kind:'question' as const}]}]) {
    const observation=randomUUID();

    f.waitObservations.set(observation,{...f.waitObservations.get(d2.observation)!,...patch});await expect(f.authority.retainDelivery(f.key,{...d2,id:randomUUID(),input:randomUUID(),observation})).rejects.toThrow();
  }

  expect((await pool.query('select fact from aa_ancestry where invocation=$1 and id=$2',[f.key,'operation:O2'])).rows[0].fact.run).toBe('R2');
});
test('correction2 other read-only native/input/usage/wait observations have finite abort deadlines',async()=>{
  const f=await fixture(),p=await f.permit();

  await f.authority.attemptNative(p);
  let aborts=0;

  const stalled=async(_ref:string,signal:AbortSignal):Promise<never>=>{signal.addEventListener('abort',()=>aborts++,{once:true});

    return new Promise(()=>{});};

  const a=new ApplicationAuthority(store,{...f.config,observationTimeoutMs:10},{...f.adapters,native:stalled,inputOperation:stalled,usage:stalled,waits:stalled});

  await expect(a.observeNative(p,'stall')).rejects.toThrow(/deadline/);
  await expect(a.linkInputOperation(f.key,'stall')).rejects.toThrow(/deadline/);
  await expect(a.reconcileCall(f.key,'call','stall')).rejects.toThrow(/deadline/);
  await expect(a.retainDelivery(f.key,{id:'stall',kind:'answer',originInput:f.intent.native.input,originOperation:'O0',originRun:'R0',observation:'stall',waits:['q'],input:randomUUID(),payload:digest('stall'),parent:null})).rejects.toThrow(/deadline/);
  expect(aborts).toBe(4);expect(pool.totalCount-pool.idleCount).toBe(0);
});
test('correction2 stalled first observer aborts owned resource outside locks; same pass completes unrelated item and ignores late fulfillment',async()=>{
  const f=await fixture();const g=await fixture();

  // A typed stop obligation requires receiving evidence. Diagnostic ordering only,
  // never a done flag or fabricated receipt.
  await f.authority.cancel(f.key);
  const item=(await pool.query("select * from aa_obligations where invocation=$1 and kind='stop'",[f.key])).rows[0];

  await pool.query('update aa_obligations set checked=1000000');await pool.query('update aa_obligations set checked=0 where id=$1',[item.id]);
  let released=false,aborted=false,late:((v:any)=>void)|undefined;
  let entered!:()=>void;const started=new Promise<void>(r=>entered=r);
  const isolated=new ApplicationAuthority(store,{...f.config,observationTimeoutMs:80},{...f.adapters,consumption:async(obligation,signal)=>{
    if(obligation.id!==item.id) throw Error('ordinary observer failure');

    const resource=await receiving.connect();

    signal.addEventListener('abort',()=>{aborted=true;resource.release();released=true;},{once:true});entered();

    return new Promise(resolve=>{late=resolve;});
  }});
  const pass=isolated.consumeDue(100);

  await started;
  expect(pool.totalCount-pool.idleCount).toBe(0);
  const locks=await receiving.query("select count(*)::int n from pg_stat_activity where datname=current_database() and state='idle in transaction'");

  expect(locks.rows[0].n).toBe(0);
  // No lock retained by observation: unrelated authorized writes complete now.
  await g.authority.reserve(g.key,g.p,g.descriptor);
  const result=await pass;

  expect(aborted && released).toBe(true);
  expect(result.find(r=>r.id===item.id)?.state).toBe('retained');
  expect((await pool.query("select done from aa_obligations where invocation=$1 and kind='native-input'",[g.key])).rows[0].done).toBe(true);
  expect((await pool.query('select error from aa_obligations where id=$1',[item.id])).rows[0].error).toContain('deadline');
  late!({id:item.id,invocation:f.key,kind:'stop',intent:item.intent,receivingIdentity:'fixture',state:'consumed'});await new Promise(r=>setTimeout(r,10));
  expect((await pool.query('select done from aa_obligations where id=$1',[item.id])).rows[0].done).toBe(false);
  expect(pool.totalCount-pool.idleCount).toBe(0);expect(receiving.totalCount-receiving.idleCount).toBe(0);
});
test('correction2 revocation during detached read rejects settlement, throwing observer and error retention failure do not stop later items',async()=>{
  const f=await fixture(),g=await fixture();

  await f.authority.locked(f.key,db=>f.authority.obligation(db,f.key,'tool-result',{fixture:'read-only'}));
  const item=(await pool.query("select * from aa_obligations where invocation=$1 and kind='tool-result'",[f.key])).rows[0];

  await pool.query('update aa_obligations set checked=1000000');await pool.query('update aa_obligations set checked=0 where id=$1',[item.id]);
  let entered!:()=>void,finish!:()=>void;const started=new Promise<void>(r=>entered=r),barrier=new Promise<void>(r=>finish=r);
  const a=new ApplicationAuthority(store,{...f.config,observationTimeoutMs:300},{...f.adapters,consumption:async o=>{if(o.id!==item.id)throw Error('ordinary throw');

      entered();await barrier;

      return {...o,receivingIdentity:'fixture',state:'consumed'};}});

  // Fault-inject only error retention, not authority/settlement.
  a.failed=async()=>{throw Error('retention unavailable');};

  const pass=a.consumeDue(100);

  await started;await f.authority.cancel(f.key);finish();const results=await pass;

  expect(results.find(r=>r.id===item.id)?.state).toBe('retained');
  expect((await pool.query('select done from aa_obligations where id=$1',[item.id])).rows[0].done).toBe(false);
  expect((await pool.query("select done from aa_obligations where invocation=$1 and kind='native-input'",[g.key])).rows[0].done).toBe(true);
});
test('fresh OS worker progresses expired unconfirmed lost-ACK reservation, then exits',async () => {
  const f=await fixture();

  await f.authority.reserve(f.key,f.p,f.descriptor,1);
  await new Promise(r=>setTimeout(r,10));
  const child=spawn(process.execPath,['--import','./node_modules/tsx/dist/loader.mjs','tests/application-authority/restart.ts'],{
    env:{PATH:process.env.PATH,NATIVE_PG_URL:process.env.NATIVE_PG_URL,APP_INVOCATION:f.key,APP_TRUSTED_CONFIG:JSON.stringify(f.config),APP_DESCRIPTOR:JSON.stringify(f.descriptor)},stdio:['ignore','pipe','pipe']});
  let out='',err='';

  child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
  const code=await new Promise(resolve=>child.once('exit',resolve));

  expect(code,err).toBe(0);
  const result=JSON.parse(out);

  expect(result.state).toBe('confirmed');expect(result.nativeStarted).toBe(false);expect(result.key).toBe(f.key);
  expect(()=>process.kill(child.pid!,0)).toThrow();
});
