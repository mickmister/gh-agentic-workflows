import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AdmissionAuthority, digest, decodeRecord, encodeRecord, type ConditionalRecords, type Versioned } from '../src/admission.ts';
import { RecoveryAuthority, checkpointRoots, decodeCheckpoint, type Checkpoint, type CheckpointObjects } from '../src/recovery.ts';

function fixture() {
  const records = new Map<string, Versioned>(), objects = new Map<string, Checkpoint>();
  let version = 0, now = 1000;
  const store: ConditionalRecords & CheckpointObjects = {
    async read(id) { return structuredClone(records.get(id) ?? null); },
    async replace(id, expected, value) {
      if ((records.get(id)?.version ?? null) !== expected) return null;

      const row = { value: decodeRecord(encodeRecord(value)), version: String(++version) };

      records.set(id, row);

      return structuredClone(row);
    },
    async readCheckpoint(execution, sha256) {
      const value = objects.get(sha256);

      return value?.execution === execution ? structuredClone(value) : null;
    },
    async writeCheckpoint(value) { objects.set(digest(value), structuredClone(value)); },
  };
  const authority = new AdmissionAuthority(store), recovery = new RecoveryAuthority(authority, store, () => now);
  const pin = { repository: 'test/source', commit: 'a'.repeat(40), path: 'workflow.yml' };
  const receipt = { id: 'pending', workspace: 'test', state: 'running' as const, resolved: {
    intent: { workspace: 'test', key: 'key', workflow: 'custom', input: {} }, runtime: pin, definition: pin,
    sources: [], policies: { standaloneResult: 'receipt' as const, onboardingStorage: 'configured-store' as const, workflowPublication: 'explicit' as const },
  } };
  const owner = randomUUID();

  async function active() {
    const admitted = (await authority.admit('trusted-actor', receipt)).current;
    const acknowledged = await authority.update(admitted, { phase: 'acknowledged' });

    return recovery.begin(acknowledged, { owner, occurrence: 'loop[2]/arbitrary-role[7]', contextDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64), deadline: 10000 });
  }

  function bundle(current: Versioned): Checkpoint {
    return { version: 1, execution: current.value.receipt.id, intentDigest: current.value.digest,
      owner: current.value.recovery!.owner, fence: current.value.recovery!.fence,
      occurrence: current.value.recovery!.occurrence, contextDigest: current.value.recovery!.contextDigest,
      session: 'exact-session', sessionPath: 'native/session.jsonl', enginePath: 'engine/state.json', environmentDigest: 'c'.repeat(64),
      roots: [...checkpointRoots], entries: [
        ...checkpointRoots.map(path => ({ kind: 'directory' as const, path, mode: 0o700 })),
        { kind: 'file', path: 'native/session.jsonl', mode: 0o600, data: Buffer.from('{"type":"session","id":"exact-session"}\n').toString('base64') },
        { kind: 'file', path: 'engine/state.json', mode: 0o600, data: Buffer.from('{"status":"failed"}').toString('base64') },
      ], unresolvedEffects: [], nonRestorable: [] };
  }

  async function published() {
    const current = await recovery.quiesce(await active(), owner, 1, digest({ joined: owner }));

    return recovery.publish(current, owner, 1, bundle(current));
  }

  return { authority, recovery, store, receipt, records, objects, owner, active, bundle, published, time(value: number) { now = value; } };
}

test('distinct clients atomically admit identical intent once and reject changed intent', async () => {
  const f = fixture(), other = new AdmissionAuthority(f.store);
  const results = await Promise.all([f.authority.admit('trusted-actor', f.receipt), other.admit('trusted-actor', f.receipt)]);

  assert.equal(results.filter(r => r.created).length, 1);
  assert.equal(results[0].current.value.receipt.id, results[1].current.value.receipt.id);
  const changed = structuredClone(f.receipt);

  changed.resolved.intent.input = { changed: true } as {};
  await assert.rejects(other.admit('trusted-actor', changed), /Intent key conflict/);
});

test('only a released coherent generation can be claimed; two fresh owners have one winner', async () => {
  const f = fixture(), active = await f.active();

  await assert.rejects(f.recovery.publish(active, f.owner, 1, f.bundle(active)), /stopped owner/);
  await assert.rejects(f.recovery.claim(active, randomUUID()), /released checkpoint/);
  const stopped = await f.recovery.quiesce(active, f.owner, 1, digest('joined'));

  await assert.rejects(f.recovery.assertActive(active.value.receipt.id, f.owner, 1), /tools are quiesced/);
  const published = await f.recovery.publish(stopped, f.owner, 1, f.bundle(stopped));
  const other = new RecoveryAuthority(new AdmissionAuthority(f.store), f.store, () => 1000);
  const claims = await Promise.allSettled([f.recovery.claim(published, randomUUID()), other.claim(published, randomUUID())]);

  assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1);
  const winner = (claims.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof other.claim>>>).value;

  assert.equal(winner.current.value.recovery!.fence, 2);
  assert.equal(winner.current.value.recovery!.continuations, 1);
  assert.equal(winner.checkpoint.owner, f.owner, 'restored bytes remain bound to original generation');
  await f.recovery.assertActive(active.value.receipt.id, winner.current.value.recovery!.owner, 2);
  await assert.rejects(f.recovery.assertActive(active.value.receipt.id, f.owner, 1), /Stale recovery owner/);
  await assert.rejects(f.recovery.quiesce(active, f.owner, 1, digest('late writer')), /Stale execution version/);
  await assert.rejects(f.recovery.quiesce(winner.current, f.owner, 1, digest('stale fence')), /Stale recovery owner/);
});

test('lost checkpoint publication acknowledgement reconciles by read, never grants duplicate claim', async () => {
  const f = fixture(), active = await f.active();
  const stopped = await f.recovery.quiesce(active, f.owner, 1, digest('joined'));
  const replace = f.store.replace.bind(f.store);

  f.store.replace = async (...args) => { await replace(...args);

    throw new Error('lost publication response'); };

  await assert.rejects(f.recovery.publish(stopped, f.owner, 1, f.bundle(stopped)), /lost publication/);
  f.store.replace = replace;
  const retained = (await f.store.read(stopped.value.receipt.id))!;

  assert.equal(retained.value.recovery!.state, 'checkpointed');
  await assert.rejects(f.recovery.publish(stopped, f.owner, 1, f.bundle(stopped)), /Stale execution version/);
  await f.recovery.claim(retained, randomUUID());
  await assert.rejects(f.recovery.claim(retained, randomUUID()), /Stale execution version/);
});

test('cancellation and deadline crossing during checkpoint I/O prevent publication/claim', async () => {
  for (const stage of ['publish-cancel', 'publish-deadline', 'claim-cancel', 'claim-deadline'] as const) {
    const f = fixture();
    const row = stage.startsWith('publish') ? await f.recovery.quiesce(await f.active(), f.owner, 1, digest('joined')) : await f.published();
    const original = f.store.readCheckpoint.bind(f.store);

    f.store.readCheckpoint = async (...args) => {
      const value = await original(...args);

      if (stage.endsWith('cancel')) await f.authority.update(row, { cancellationRequested: true });
      else f.time(10000);

      return value;
    };

    await assert.rejects(stage.startsWith('publish') ? f.recovery.publish(row, f.owner, 1, f.bundle(row)) : f.recovery.claim(row, randomUUID()), /Stale execution version|expired/);
  }
});

test('mixed generations, corruption, unknown effects and unsupported running engine cannot restore', async () => {
  for (const fault of ['session', 'engine', 'context', 'environment', 'fence', 'effect', 'process', 'corrupt', 'missing'] as const) {
    const f = fixture(), active = await f.active();
    const stopped = await f.recovery.quiesce(active, f.owner, 1, digest('joined'));
    const bundle = f.bundle(stopped);

    if (fault === 'context') bundle.contextDigest = 'd'.repeat(64);

    if (fault === 'environment') bundle.environmentDigest = 'd'.repeat(64);

    if (fault === 'fence') bundle.fence++;

    if (fault === 'effect') bundle.unresolvedEffects.push('opaque command still uncertain');

    if (fault === 'process') bundle.nonRestorable.push('service cannot be recreated');

    if (fault === 'session') bundle.session = 'foreign-session';

    if (fault === 'engine') (bundle.entries.find(e => e.path === bundle.enginePath) as { data: string }).data = Buffer.from('{"status":"running"}').toString('base64');

    if (fault === 'context' || fault === 'environment' || fault === 'fence') {
      await assert.rejects(f.recovery.publish(stopped, f.owner, 1, bundle), /generation\/context/); continue;
    }

    const published = await f.recovery.publish(stopped, f.owner, 1, bundle);

    if (fault === 'missing') f.objects.clear();

    if (fault === 'corrupt') f.objects.get(published.value.recovery!.checkpoint!)!.environmentDigest = 'e'.repeat(64);

    await assert.rejects(f.recovery.claim(published, randomUUID()), /session identity|not resumable|reconciliation|corrupt checkpoint/);
  }
});

test('continuation ceiling survives independent authority instances and cannot reset by begin', async () => {
  const f = fixture(); let current = await f.published();

  for (let attempt = 0; attempt < 2; attempt++) {
    const owner = randomUUID(), next = await f.recovery.claim(current, owner);

    current = await f.recovery.quiesce(next.current, owner, attempt + 2, digest({ stopped: attempt }));
    current = await f.recovery.publish(current, owner, attempt + 2, f.bundle(current));
  }

  await assert.rejects(f.recovery.claim(current, randomUUID()), /eligible released checkpoint/);
  await assert.rejects(f.recovery.begin(current, { owner: randomUUID(), occurrence: 'reset', contextDigest: 'a'.repeat(64), environmentDigest: 'c'.repeat(64), deadline: 999999 }), /already initialized/);
  await assert.rejects(f.authority.update(current, { recovery: undefined }), /cannot reset/);
  await assert.rejects(f.authority.update(current, { recovery: { ...current.value.recovery!, deadline: 999999 } }), /cannot reset/);
  await assert.rejects(f.authority.update(current, { recovery: { ...current.value.recovery!, continuations: 0, fence: 1 } }), /Invalid recovery transition/);
});

test('checkpoint decoder rejects traversal, duplicate/missing coverage, file parents and noncanonical bytes', () => {
  const f = fixture();
  const fake = { value: { receipt: { id: 'a'.repeat(64) }, digest: 'b'.repeat(64), recovery: { owner: f.owner, fence: 1, occurrence: 'step', contextDigest: 'c'.repeat(64) } } } as Versioned;

  for (const mutate of [
    (v: Checkpoint) => { v.entries[0].path = '../escape'; },
    (v: Checkpoint) => { v.entries.push(v.entries[0]); },
    (v: Checkpoint) => { v.roots.pop(); },
    (v: Checkpoint) => { v.entries.push({ kind: 'file', path: 'native/missing/child', mode: 0o600, data: '' }); },
    (v: Checkpoint) => { (v.entries.at(-1) as { data: string }).data = '!'; },
  ]) {
    const value = f.bundle(fake);

    mutate(value);
    assert.throws(() => decodeCheckpoint(JSON.stringify(value)));
  }
});

test('clock high-water survives fresh authority and cannot move backward across checkpoint I/O', async () => {
  const f = fixture(), active = await f.active();

  f.time(2000);
  const stopped = await f.recovery.quiesce(active, f.owner, 1, digest('joined'));

  assert.equal(stopped.value.recovery!.observedAt, 2000);
  const fresh = new RecoveryAuthority(f.authority, f.store, () => 1500);

  await assert.rejects(fresh.publish(stopped, f.owner, 1, f.bundle(stopped)), /clock moved backward/);
  f.time(3000);
  const read = f.store.readCheckpoint.bind(f.store);

  f.store.readCheckpoint = async (...args) => { const value = await read(...args);

    f.time(2500);

    return value; };

  await assert.rejects(f.recovery.publish(stopped, f.owner, 1, f.bundle(stopped)), /clock moved backward/);
  assert.equal((await f.store.read(active.value.receipt.id))!.value.recovery!.state, 'quiesced');
});
