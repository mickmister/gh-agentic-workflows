import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { LogConflictError, LogTruncatedError, OwnershipLostError } from '@tanstack/ai-persistence';
import { postgresNativePersistence, identifier } from '../../src/grouped-goal/native-persistence/index.ts';

const url = process.env.NATIVE_PG_URL!;
const schema = 'fault_' + randomUUID().replaceAll('-','');
const make = () => postgresNativePersistence({ schema, pool: { connectionString: url }, authorizeLogId: id => id.startsWith('admitted:'), tenants: ['','a'] });
const a = make(), b = make();
const log = a.stores.log, twin = b.stores.log;
const id = () => 'admitted:' + randomUUID();

beforeAll(async () => { await a.migrate(); });
afterAll(async () => { await Promise.all([a.close(), b.close()]); });

test('concurrent first-schema migrations lock before catalog mutation across independent pools', async () => {
  const fresh = 'setup_' + randomUUID().replaceAll('-', '');
  const label = randomUUID();
  const setup = (suffix: string) => postgresNativePersistence({ schema: fresh,
    pool: { connectionString: url, application_name: label + suffix }, authorizeLogId: () => true, tenants: [''] });
  const first = setup('a'), second = setup('b');
  const admin = new Pool({ connectionString: url });
  const blocker = await admin.connect();
  let results: Promise<PromiseSettledResult<void>[]> | undefined;

  try {
    await blocker.query('SELECT pg_advisory_lock(hashtext($1))', [identifier(fresh)]);
    results = Promise.allSettled([first.migrate(), second.migrate()]);
    // Both must wait on the same pre-catalog lock, not on an uncommitted schema.
    await expect.poll(async () => (await admin.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=ANY($1) AND wait_event='advisory'",
      [[label + 'a', label + 'b']])).rows[0].n).toBe(2);
    expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [fresh])).rowCount).toBe(0);
    await blocker.query('SELECT pg_advisory_unlock_all()');
    expect(await results).toEqual([{ status: 'fulfilled', value: undefined }, { status: 'fulfilled', value: undefined }]);
    await first.stores.log.append({ logId: 'first', epoch: 0, seq: 1, records: [{ type: 'initialized' }] });
    expect(await second.stores.log.read({ logId: 'first' })).toEqual([{ seq: 1, record: { type: 'initialized' } }]);
    const entry = { threadId: 'first', members: [], createdAt: 1, updatedAt: 1 };

    await second.stores.sessions.upsert(entry);
    expect(await first.stores.sessions.get(entry)).toEqual(entry);
  } finally {
    await blocker.query('SELECT pg_advisory_unlock_all()');
    blocker.release();
    await results;
    await Promise.all([first.close(), second.close(), admin.end()]);
  }
});

test.each(['initial', 'interval'] as const)('close drains queued direct-read families, read transaction and %s subscription poll', async phase => {
  const local = postgresNativePersistence({ schema, pool: { connectionString: url, max: 1 },
    authorizeLogId: key => key.startsWith('admitted:'), tenants: ['', 'a'], pollMs: 10 });
  const logId = id(), harness = randomUUID();
  const entry = { tenantId: 'a', threadId: randomUUID(), members: [], createdAt: 1, updatedAt: 1 };

  await local.stores.log.append({ logId, epoch: 0, seq: 1, records: [{ type: 'retained' }] });
  const epoch = (await local.stores.log.acquireOwnership({ logId, harness, ownerId: 'owner', ttlMs: 10000 }))!.epoch;

  await local.stores.log.putSnapshot({ logId, epoch, seq: 1, version: 'v', state: { retained: true } });
  await local.stores.log.offerInput({ logId, harness, inputId: 'pending', record: { type: 'input' } });
  await local.stores.log.releaseOwnership({ logId, epoch, ownerId: 'owner' });
  await local.stores.sessions.upsert(entry);
  let calls = 0;
  const subscribe = () => local.stores.log.subscribe({ logId, listener: () => { calls++; } });

  if (phase === 'interval') {
    subscribe();
    await expect.poll(() => calls).toBe(1);
  }

  const blocker = await local.database.pool.connect();
  let released = false;
  const pending: Promise<unknown>[] = [];

  try {
    if (phase === 'initial') subscribe();

    await expect.poll(() => local.database.pool.waitingCount).toBe(1);
    let completed = 0;

    const track = <T>(promise: Promise<T>) => {
      const observed = promise.then(value => { completed++;

        return value; });

      pending.push(observed);

      return observed;
    };

    const snapshot = track(local.stores.log.getSnapshot({ logId }));
    const offers = track(local.stores.log.listOfferedInputs({ logId }));
    const due = track(local.stores.log.listLogsWithoutOwner({ limit: 10, harnesses: [harness] }));
    const get = track(local.stores.sessions.get(entry));
    const versioned = track(local.stores.sessions.getVersioned(entry));
    const list = track(local.stores.sessions.list({ tenantId: 'a' }));
    const read = track(local.stores.log.read({ logId }));

    expect(local.database.pool.waitingCount).toBe(8);
    let closed = false;
    const closing = local.close().then(() => { closed = true; expect(completed).toBe(7); });
    const sameClose = local.close();

    expect(sameClose).toBe(local.close());
    const callsAtClose = calls;

    await expect(local.stores.log.getSnapshot({ logId })).rejects.toThrow('closed');
    await expect(local.stores.log.listOfferedInputs({ logId })).rejects.toThrow('closed');
    await expect(local.stores.log.listLogsWithoutOwner({ limit: 1 })).rejects.toThrow('closed');
    await expect(local.stores.sessions.get(entry)).rejects.toThrow('closed');
    await expect(local.stores.sessions.getVersioned(entry)).rejects.toThrow('closed');
    await expect(local.stores.sessions.list()).rejects.toThrow('closed');
    await expect(local.stores.log.read({ logId })).rejects.toThrow('closed');
    await expect(local.stores.log.append({ logId, epoch, seq: 2, records: [{ type: 'late' }] })).rejects.toThrow('closed');
    expect(() => subscribe()).toThrow('closed');
    await local.stores.log.append({ logId: 'foreign', epoch: -1, seq: -1, records: [] });
    expect(closed).toBe(false);
    expect(completed).toBe(0);
    blocker.release(); released = true;
    await Promise.all([...pending, closing, sameClose]);
    expect(await snapshot).toEqual({ seq: 1, version: 'v', state: { retained: true } });
    expect((await offers).map(o => o.inputId)).toEqual(['pending']);
    expect(await due).toEqual([{ logId, harness, reason: 'offered' }]);
    expect(await get).toEqual(entry);
    expect((await versioned)?.entry).toEqual(entry);
    expect((await list).entries).toContainEqual(entry);
    expect(await read).toEqual([{ seq: 1, record: { type: 'retained' } }]);
    expect(calls).toBe(callsAtClose);
    expect(local.database.pool.waitingCount).toBe(0);
    expect(local.database.pool.totalCount).toBe(0);
    await new Promise(ok => setTimeout(ok, 40));
    expect(calls).toBe(callsAtClose);
    expect(local.database.pool.waitingCount).toBe(0);
  } finally {
    if (!released) blocker.release();

    await Promise.allSettled(pending);
    await local.close();
  }
});

test('competing acquisitions have one winner, expiry does not itself fence, takeover does', async () => {
  const logId = id(), claim = { logId, harness:'h', ttlMs:10000 };
  const owners = await Promise.all([log.acquireOwnership({...claim,ownerId:'a'}),twin.acquireOwnership({...claim,ownerId:'b'})]);

  expect(owners.filter(Boolean)).toHaveLength(1);
  const epoch = owners.find(Boolean)!.epoch;

  await a.database.pool.query(`UPDATE ${a.database.table('hlog_owner')} SET expires_at=clock_timestamp()-interval '1 second' WHERE log_id=$1`,[logId]);
  await log.append({logId,epoch,seq:1,records:[{type:'expiry-not-fence'}]});
  const next = await twin.acquireOwnership({...claim,ownerId:'new'});

  expect(next).toEqual({epoch:epoch+1,expired:true});
  await expect(log.append({logId,epoch,seq:1,consumes:['missing'],records:[{type:'bad',value:1n}]})).rejects.toBeInstanceOf(OwnershipLostError);
  await expect(log.putSnapshot({logId,epoch,seq:1,version:'v',state:{}})).rejects.toBeInstanceOf(OwnershipLostError);
  await expect(log.truncate({logId,epoch,beforeSeq:2})).rejects.toBeInstanceOf(OwnershipLostError);
  await expect(log.pinToWorkers({logId,epoch,affinity:'old'})).rejects.toBeInstanceOf(OwnershipLostError);
});

test('concurrent append/consume is atomic, conflict precedence and JSON rollback preserve exact facts', async () => {
  const logId=id();

  await log.offerInput({logId,harness:'first',inputId:'i',record:{type:'input'}});
  const batch={logId,epoch:0,seq:1,consumes:['i'],records:[{type:'accepted'}]};
  const results=await Promise.allSettled([log.append(batch),twin.append(batch)]);

  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  const rejected=results.find(r=>r.status==='rejected') as PromiseRejectedResult;

  expect(rejected.reason).toBeInstanceOf(LogConflictError);
  expect(await twin.read({logId})).toEqual([{seq:1,record:{type:'accepted'}}]);
  expect(await twin.listOfferedInputs({logId})).toEqual([]);
  await expect(log.append({...batch,seq:2,records:[{type:'bad',value:1n}]})).rejects.toBeInstanceOf(TypeError);
  await log.offerInput({logId,harness:'later',inputId:'j',record:{type:'j'}});
  await expect(log.append({...batch,seq:2,consumes:['j'],records:[{type:'bad',value:1n}]})).rejects.toBeInstanceOf(TypeError);
  expect((await twin.listOfferedInputs({logId})).map(i=>i.inputId)).toEqual(['j']);
  await log.append({...batch,seq:2,consumes:['j','j'],records:[]});
  expect(await twin.listOfferedInputs({logId})).toEqual([]);
  await log.append({logId,epoch:-99,seq:-99,records:[]});
  expect((await twin.read({logId}))).toHaveLength(1);
});

test('lost successful COMMIT acknowledgement is reconciled by exact sequence and consumed IDs, never conflict-as-success', async () => {
  const logId=id();

  await log.offerInput({logId,harness:'h',inputId:'lost',record:{type:'input',n:1}});
  const originalConnect=a.database.pool.connect.bind(a.database.pool);
  const connect=vi.spyOn(a.database.pool,'connect');

  connect.mockImplementationOnce((async () => {
    const client=await originalConnect(); const query=client.query.bind(client);

    // Real PG COMMIT executes; only its client acknowledgement is lost.
    client.query=(async (...args: unknown[]) => {
      const result=await (query as (...a: unknown[])=>Promise<unknown>)(...args);

      if(args[0]==='COMMIT') throw new Error('injected lost commit ACK');

      return result;
    }) as typeof client.query;
    const release=client.release.bind(client);

    client.release=() => { client.query=query as typeof client.query; client.release=release; release(); };

    return client;
  }) as typeof a.database.pool.connect);
  const batch={logId,epoch:0,seq:1,consumes:['lost'],records:[{type:'accepted',inputId:'lost',value:{n:1}}]};

  try { await expect(log.append(batch)).rejects.toThrow('lost commit ACK'); } finally { connect.mockRestore(); }

  expect(await twin.read({logId})).toEqual([{seq:1,record:batch.records[0]}]);
  expect(await twin.listOfferedInputs({logId})).toEqual([]);
  expect(await twin.offerInput({logId,harness:'h',inputId:'lost',record:{type:'input',n:1}})).toBe('duplicate');
  expect(await twin.offerInput({logId,harness:'h',inputId:'lost',record:{type:'input',n:2}})).toBe('conflict');
  await expect(twin.append(batch)).rejects.toBeInstanceOf(LogConflictError);
});

test('snapshot/truncate/delete serializes races, preserves horizon and monotonic tombstone',async()=>{
  const logId=id(); const epoch=(await log.acquireOwnership({logId,harness:'h',ownerId:'a',ttlMs:10000}))!.epoch;

  await log.append({logId,epoch,seq:1,records:[{type:'1'},{type:'2'},{type:'3'}]});
  await log.putSnapshot({logId,epoch,seq:2,version:'v',state:{retained:['input','wait','effect']}});
  await Promise.all([log.truncate({logId,epoch,beforeSeq:3}),twin.append({logId,epoch,seq:4,records:[{type:'4'}]})]);
  await expect(twin.read({logId})).rejects.toMatchObject({name:'LogTruncatedError',firstSeq:3});
  expect(await twin.read({logId,after:2})).toEqual([{seq:3,record:{type:'3'}},{seq:4,record:{type:'4'}}]);
  await expect(log.putSnapshot({logId,epoch,seq:1,version:'v',state:{}})).rejects.toBeInstanceOf(RangeError);
  await expect(log.truncate({logId,epoch,beforeSeq:5})).rejects.toBeInstanceOf(RangeError);
  await log.pinToWorkers({logId,epoch,affinity:'pinned'});
  await log.markHostAlive({hostId:'pinned',ttlMs:10000});
  await log.offerInput({logId,harness:'h',inputId:'i',record:{type:'pending'}});
  await Promise.all([log.deleteLog({logId}),twin.putSnapshot({logId,epoch,seq:3,version:'race',state:{}}).catch(e=>{expect(e).toBeInstanceOf(OwnershipLostError);})]);
  expect(await twin.getSnapshot({logId})).toBeNull();
  expect(await twin.read({logId})).toEqual([]);
  expect(await twin.listOfferedInputs({logId})).toEqual([]);
  expect(await twin.offerInput({logId,harness:'h',inputId:'i',record:{type:'late'}})).toBe('deleted');
  await expect(log.append({logId,epoch,seq:1,records:[{type:'late'}]})).rejects.toBeInstanceOf(OwnershipLostError);
  const reopened=await twin.acquireOwnership({logId,harness:'h',ownerId:'b',ttlMs:10000});

  expect(reopened!.epoch).toBe(epoch+1);
  await twin.append({logId,epoch:reopened!.epoch,seq:1,records:[{type:'test-retired-reopened'}]});
});

test('forged foreign keys rejected before direct read/offer/acquire and schema roles deny SQL bypass',async()=>{
  const admin=new Pool({connectionString:url});
  const role='role_'+randomUUID().replaceAll('-',''); const foreign='foreign_'+randomUUID().replaceAll('-','');

  try {
    await admin.query(`CREATE ROLE ${identifier(role)} LOGIN; CREATE SCHEMA ${identifier(foreign)}; CREATE TABLE ${identifier(foreign)}.secret(value text);`);
    await admin.query(`GRANT USAGE ON SCHEMA ${a.database.schema} TO ${identifier(role)}; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${a.database.schema} TO ${identifier(role)}; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA ${a.database.schema} TO ${identifier(role)}`);
    const scopedUrl=new URL(url);

    scopedUrl.username=role;
    const scoped=postgresNativePersistence({schema,pool:{connectionString:scopedUrl.toString()},authorizeLogId:k=>k.startsWith('admitted:'),tenants:['a']});

    try {
      await expect(scoped.stores.log.read({logId:'foreign:key'})).rejects.toThrow('outside admitted');
      await expect(scoped.stores.log.offerInput({logId:'foreign:key',harness:'h',inputId:'i',record:{type:'x'}})).rejects.toThrow('outside admitted');
      await expect(scoped.stores.log.acquireOwnership({logId:'foreign:key',harness:'h',ownerId:'a',ttlMs:10})).rejects.toThrow('outside admitted');
      await expect(scoped.database.pool.query(`SELECT * FROM ${identifier(foreign)}.secret`)).rejects.toMatchObject({code:'42501'});
      const own=id();

      await scoped.stores.log.offerInput({logId:own,harness:'h',inputId:'i',record:{type:'own'}});
      expect((await scoped.stores.log.listLogsWithoutOwner({limit:1000})).every(r=>r.logId.startsWith('admitted:'))).toBe(true);
      await expect(scoped.stores.sessions.get({tenantId:'foreign',threadId:'x'})).rejects.toThrow('outside admitted');
    } finally {await scoped.close();}
  } finally {
    await admin.query(`DROP SCHEMA ${identifier(foreign)} CASCADE; DROP OWNED BY ${identifier(role)}; DROP ROLE ${identifier(role)}`);await admin.end();
  }
});

test('index CAS/ABA, replacement members, AND filters and scoped cursors',async()=>{
  const s=a.stores.sessions,t=b.stores.sessions;
  const entry={tenantId:'a',threadId:randomUUID(),members:[{userId:'u',role:'viewer' as const}],createdAt:1,updatedAt:10,title:'Match',metadata:{k:'v'}};

  await s.upsert(entry); const rev=(await s.getVersioned(entry))!.revision;
  const results=await Promise.all([s.upsertIf({entry:{...entry,title:'one'},revision:rev}),t.upsertIf({entry:{...entry,title:'two'},revision:rev})]);

  expect(results.filter(r=>r.ok)).toHaveLength(1);
  await s.delete(entry);await t.upsert(entry);
  expect((await t.getVersioned(entry))!.revision).not.toBe(rev);
  expect(await s.upsertIf({entry,revision:rev})).toEqual({ok:false,reason:'conflict'});
  await s.upsert({...entry,members:[],title:undefined,metadata:undefined});
  expect((await t.get(entry))!.members).toEqual([]);expect((await t.get(entry))!.metadata).toBeUndefined();
  const prefix=randomUUID();

  for(let i=0;i<4;i++)await s.upsert({...entry,threadId:prefix+i,updatedAt:20,title:'Match',archived:i===3});
  const opts={tenantId:'a',memberId:'u',search:'MATCH',metadata:{k:'v'},limit:1};
  const page=await t.list(opts);

  expect(page.entries).toHaveLength(1);expect(page.truncated).toBe(true);
  const next=await t.list({...opts,cursor:page.cursor});

  expect(next.entries[0]!.threadId).not.toBe(page.entries[0]!.threadId);
  await expect(t.list({...opts,memberId:'other',cursor:page.cursor})).rejects.toThrow('Cursor outside');
  await expect(t.list({...opts,tenantId:'',cursor:page.cursor})).rejects.toThrow('Cursor outside');
});

test('cross-instance polling discovers missed wakes, isolates listeners, unsubscribe and owned close stop resources',async()=>{
  const local=make(), remote=make(),logId=id();let calls=0;
  const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
  const stopBad=local.stores.log.subscribe({logId,listener:()=>{throw new Error('bad listener');}});
  const stop=local.stores.log.subscribe({logId,listener:()=>{calls++;}});

  try {
    await remote.stores.log.append({logId,epoch:0,seq:1,records:[{type:'wake'}]});
    await expect.poll(()=>calls).toBe(1);await expect.poll(()=>errors.mock.calls.length).toBeGreaterThan(0);
    await remote.stores.log.offerInput({logId,harness:'h',inputId:'i',record:{type:'offer'}});
    await expect.poll(()=>calls).toBe(2);
    stopBad();stop();await remote.stores.log.deleteLog({logId});
    await new Promise(ok=>setTimeout(ok,80));expect(calls).toBe(2);
    local.stores.log.subscribe({logId,listener:()=>calls++});
    await local.close();const closedCalls=calls;

    await remote.stores.log.deleteLog({logId});await new Promise(ok=>setTimeout(ok,80));expect(calls).toBe(closedCalls);
    await expect(local.stores.log.read({logId})).rejects.toThrow('closed');
    expect(local.database.pool.totalCount).toBe(0);
  } finally {errors.mockRestore();await Promise.all([local.close(),remote.close()]);}
});

test('identifier validation and empty no-op avoid all database side effects',async()=>{
  expect(()=>identifier('x"; DROP SCHEMA public')).toThrow(TypeError);
  expect(()=>identifier('a'.repeat(64))).toThrow(TypeError);
  const closed=make();

  await closed.close();
  await expect(closed.stores.log.append({logId:'not-admitted',epoch:999,seq:-1,records:[]})).resolves.toBeUndefined();
  expect(LogTruncatedError).toBeDefined();
});

test('due reason precedence, stable ordering, harness filtering and affinity heartbeat recheck',async()=>{
  const harness=randomUUID(),expired=id(),offered=id(),wake=id();
  const claim={harness,ownerId:'owner',ttlMs:10000};
  const e=(await log.acquireOwnership({...claim,logId:expired}))!.epoch;

  await log.offerInput({logId:expired,harness:'ignored',inputId:'i',record:{type:'pending'}});
  await a.database.pool.query(`UPDATE ${a.database.table('hlog_owner')} SET expires_at=clock_timestamp()-interval '10 seconds' WHERE log_id=$1`,[expired]);
  await log.offerInput({logId:offered,harness,inputId:'i',record:{type:'input'}});
  await twin.offerInput({logId:offered,harness:'ignored',inputId:'j',record:{type:'input'}});
  const w=(await log.acquireOwnership({...claim,logId:wake}))!.epoch;

  await log.releaseOwnership({logId:wake,ownerId:'owner',epoch:w,wakeInMs:0});
  const due=await twin.listLogsWithoutOwner({limit:10,harnesses:[harness]});

  expect(due).toEqual([{logId:expired,harness,reason:'expired'},{logId:offered,harness,reason:'offered'},{logId:wake,harness,reason:'wake'}]);
  expect(await twin.listLogsWithoutOwner({limit:0,harnesses:[harness]})).toEqual([]);
  expect(await twin.listLogsWithoutOwner({limit:10,harnesses:[]})).toEqual([]);
  // Expiry still permits the current epoch to pin until a takeover fences it.
  await log.pinToWorkers({logId:expired,epoch:e,affinity:'host'});
  await log.markHostAlive({hostId:'host',ttlMs:10000});
  expect((await twin.listLogsWithoutOwner({limit:10,harnesses:[harness]})).map(r=>r.logId)).not.toContain(expired);
  expect(await twin.acquireOwnership({...claim,logId:expired,ownerId:'other'})).toBeNull();
  expect((await twin.listLogsWithoutOwner({limit:10,harnesses:[harness],affinity:'host'}))[0]!.logId).toBe(expired);
  await a.database.pool.query(`UPDATE ${a.database.table('hlog_hosts')} SET expires_at=clock_timestamp()-interval '1 second' WHERE host_id=$1`,['host']);
  expect((await twin.acquireOwnership({...claim,logId:expired,ownerId:'other'}))!.epoch).toBe(e+1);
});

test('JSON copies isolate caller/read mutations and serialization failure never creates a log',async()=>{
  const logId=id(),record={type:'nested',value:{a:[1,2]}};

  await log.append({logId,epoch:0,seq:1,records:[record]}); record.value.a.push(3);
  const read=await twin.read({logId});

  read[0]!.record.value={changed:true};
  expect((await log.read({logId}))[0]!.record).toEqual({type:'nested',value:{a:[1,2]}});
  const absent=id();const cyclic:{type:string;self?:unknown}={type:'cyclic'};

  cyclic.self=cyclic;
  await expect(log.append({logId:absent,epoch:0,seq:1,records:[cyclic]})).rejects.toBeInstanceOf(TypeError);
  expect((await a.database.pool.query(`SELECT 1 FROM ${a.database.table('hlog_owner')} WHERE log_id=$1`,[absent])).rowCount).toBe(0);
});

test('close waits for in-flight locked append, rejects new work and drains owned pool',async()=>{
  const local=make(),logId=id();

  await local.stores.log.append({logId,epoch:0,seq:1,records:[{type:'first'}]});
  const blocker=await a.database.pool.connect();

  await blocker.query('BEGIN');
  await blocker.query(`SELECT * FROM ${a.database.table('hlog_owner')} WHERE log_id=$1 FOR UPDATE`,[logId]);
  let closeDone=false;

  try {
    const append=local.stores.log.append({logId,epoch:0,seq:2,records:[{type:'in-flight'}]});

    await expect.poll(()=>local.database.pool.totalCount).toBe(1);
    const close=local.close().then(()=>{closeDone=true;});

    await new Promise(ok=>setTimeout(ok,30));expect(closeDone).toBe(false);
    await expect(local.stores.log.read({logId})).rejects.toThrow('closed');
    await blocker.query('COMMIT');await append;await close;
    expect(local.database.pool.totalCount).toBe(0);
    expect((await twin.read({logId})).map(r=>r.record.type)).toEqual(['first','in-flight']);
  } finally {await blocker.query('ROLLBACK');blocker.release();await local.close();}
});
