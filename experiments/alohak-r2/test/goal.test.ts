import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localS3 } from '../.build/fixture/transport.js';
import { SingleGoal, type Observation, type QualifiedReference } from '../src/goal.js';

const prefix = 'offline/goal-test/';
const key = `${prefix}application-goals/release.json`;
const result = (child: string, generation = 1): QualifiedReference => ({ goal: 'release', child, source: 'source-immutable-1',
  generation, revision: generation, scope: `execution-${child}`, goalScope: 'host-owned-scope',
  reference: { key: `immutable/${child}/${generation}`, version: 'opaque-result-version', digest: 'a'.repeat(64) } });

async function read(client: SingleGoal): Promise<Observation> {
  const value = await client.read();

  assert.ok(value);

  return value;
}

async function fixture(run: (s3: Awaited<ReturnType<typeof localS3>>, a: SingleGoal, b: SingleGoal) => Promise<void>) {
  const s3 = await localS3();
  const a = new SingleGoal(s3.endpoint, 'bucket', prefix, 'release');
  const b = new SingleGoal(s3.endpoint, 'bucket', prefix, 'release');

  try {
    assert.equal((await a.create('source-immutable-1', 'host-owned-scope', [
      { id: 'a', scope: 'execution-a' }, { id: 'b', scope: 'execution-b' },
    ])).kind, 'written');
    await run(s3, a, b);
    assert.deepEqual([...s3.objects.keys()], [key]);
    assert.ok(s3.attempts.every(r => (r.method === 'GET' || r.method === 'PUT') && r.key === key));
  } finally { a.close(); b.close(); await s3.close(); }
}

const puts = (s3: Awaited<ReturnType<typeof localS3>>) => s3.attempts.filter(r => r.method === 'PUT').length;
const stored = (s3: Awaited<ReturnType<typeof localS3>>) => JSON.parse(s3.objects.get(key)!.body);

test('independent clients race the same opaque version; loser rereads, retaining both results and newer wake', async () => fixture(async (s3, a, b) => {
  await a.attempt(await read(a), 'a');
  await b.attempt(await read(b), 'b');
  s3.objects.get(key)!.etag = '"opaque:version/not-a-counter"';
  s3.raceGets();
  const [ra, rb] = await Promise.all([read(a), read(b)]);

  assert.equal(ra.version, '"opaque:version/not-a-counter"');
  assert.equal(ra.version, rb.version);
  const gate = s3.holdPut();
  const pendingA = a.publish(ra, result('a'));

  await gate.reached;
  assert.equal((await b.publish(rb, result('b'))).kind, 'written');
  gate.release();
  assert.equal((await pendingA).kind, 'conflict');
  assert.equal(stored(s3).wake, 2);
  assert.equal(stored(s3).children[0].result, null);
  assert.deepEqual(stored(s3).children[1].result, result('b'));
  const stalePass = await read(b);

  assert.equal((await a.publish(await read(a), result('a'))).kind, 'written');
  assert.equal((await b.accept(stalePass)).kind, 'conflict');
  assert.equal(stored(s3).wake, 3);
  assert.equal(stored(s3).handled, 0);
  assert.equal((await b.accept(await read(b))).kind, 'written');
  assert.equal(stored(s3).revision, 2);
  assert.equal(stored(s3).handled, 3);
  assert.equal(stored(s3).covered, 2);
  const before = puts(s3);
  const etag = s3.objects.get(key)!.etag;

  assert.equal((await a.publish(await read(a), result('a'))).kind, 'duplicate');
  assert.throws(() => a.publish(ra, result('a')), /consumed/);
  assert.equal(puts(s3), before);
  assert.equal(s3.objects.get(key)!.etag, etag);
}));

test('binding rejects foreign/conflicting results; advancing unfinished execution fences stale executor', async () => fixture(async (s3, a, b) => {
  await a.attempt(await read(a), 'a');
  const old = await read(a);

  await b.accept(await read(b));
  await b.attempt(await read(b), 'a');
  assert.equal((await a.publish(old, result('a'))).kind, 'conflict');
  assert.equal(stored(s3).children[0].result, null);
  const before = puts(s3);

  for (const patch of [{ goal: 'other' }, { child: 'b' }, { source: 'foreign-source' }, { scope: 'other' },
    { goalScope: 'foreign' }, { generation: 1 }, { revision: 1 }]) {
    const observation = await read(a);

    assert.throws(() => a.publish(observation, { ...result('a', 2), ...patch }));
  }

  assert.equal(puts(s3), before);
  assert.equal((await a.publish(await read(a), result('a', 2))).kind, 'written');
  const after = puts(s3);

  const conflictObservation = await read(a);

  assert.throws(() => a.publish(conflictObservation, { ...result('a', 2), reference: { ...result('a', 2).reference, digest: 'b'.repeat(64) } }), /Conflicting/);
  assert.equal(puts(s3), after);
  assert.equal(stored(s3).wake, 2);
  assert.equal(stored(s3).handled, 1);
  assert.deepEqual(stored(s3).children[0].result, result('a', 2));
}));

test('interruption before publication does nothing; lost acknowledgments read back without repeated PUT', async () => fixture(async (s3, a, b) => {
  await a.attempt(await read(a), 'a');
  const interrupted = await read(a);
  const before = puts(s3);

  // Drop the reader without calling publish; a different client resumes only publication.
  assert.equal(interrupted.state.children[0].result, null);
  assert.equal(puts(s3), before);
  s3.losePut();
  assert.equal((await b.publish(await read(b), result('a'))).kind, 'observed');
  assert.equal(puts(s3), before + 1);
  assert.deepEqual(stored(s3).children[0].result, result('a'));
  assert.equal(stored(s3).wake, 2);
  s3.losePut();
  assert.equal((await a.accept(await read(a))).kind, 'observed');
  assert.equal(puts(s3), before + 2);
  assert.equal(stored(s3).handled, 2);
}));

test('ambiguous readback and pre-write failure remain unresolved; no automatic or same-observation resend', async () => fixture(async (s3, a, b) => {
  await a.attempt(await read(a), 'a');
  const observation = await read(a);
  const before = puts(s3);

  s3.ambiguousPut();
  assert.equal((await a.publish(observation, result('a'))).kind, 'unknown');
  assert.equal(puts(s3), before + 1);
  assert.throws(() => a.publish(observation, result('a')), /consumed/);
  assert.deepEqual((await read(b)).state.children[0].result, result('a'));
  assert.equal((await b.publish(await read(b), result('a'))).kind, 'duplicate');
  assert.equal(puts(s3), before + 1);
  await b.attempt(await read(b), 'b');
  const next = await read(b);
  const retained = s3.objects.get(key);
  const count = puts(s3);

  s3.throttlePut();
  assert.equal((await b.publish(next, result('b'))).kind, 'unknown');
  assert.equal(puts(s3), count + 1);
  assert.deepEqual(s3.objects.get(key), retained);
  assert.throws(() => b.publish(next, result('b')), /consumed/);
  // Explicit read establishes absence before another conditional publication, never task replay.
  assert.equal((await a.publish(await read(a), result('b'))).kind, 'written');
  assert.equal(stored(s3).wake, 3);
}));

test('independent child needs no sibling attempt; injected conflict cannot split result from wake', async () => fixture(async (s3, a, b) => {
  await b.attempt(await read(b), 'b');
  const before = s3.objects.get(key);
  const observation = await read(b);
  const count = puts(s3);

  s3.conflictPut();
  assert.equal((await b.publish(observation, result('b'))).kind, 'conflict');
  assert.equal(puts(s3), count + 1);
  assert.deepEqual(s3.objects.get(key), before);
  assert.equal(stored(s3).wake, 1);
  assert.equal((await b.publish(await read(b), result('b'))).kind, 'written');
  assert.equal(stored(s3).children[0].execution, null);
  assert.equal(stored(s3).wake, 2);
  const observedA = await read(a);
  const observedB = await read(b);
  const total = puts(s3);

  assert.throws(() => b.accept(observedA), /Foreign/);
  // Mutating the public view cannot manufacture a planner's wake or version.
  observedB.state.wake = 999;
  observedB.state.handled = 999;
  assert.equal((await b.accept(observedB)).kind, 'written');
  assert.equal(puts(s3), total + 1);
  assert.equal(stored(s3).handled, 2);
}));

test('conditional create conflicts do not overwrite; lost create acknowledgment is observed', async () => {
  const s3 = await localS3();
  const a = new SingleGoal(s3.endpoint, 'bucket', prefix, 'release');
  const b = new SingleGoal(s3.endpoint, 'bucket', prefix, 'release');

  try {
    s3.losePut();
    assert.equal((await a.create('source-immutable-1', 'host-owned-scope', [{ id: 'a', scope: 'execution-a' }])).kind, 'observed');
    const retained = s3.objects.get(key);

    assert.equal((await b.create('different', 'host-owned-scope', [{ id: 'a', scope: 'execution-a' }])).kind, 'conflict');
    assert.deepEqual(s3.objects.get(key), retained);
    assert.equal(s3.attempts.filter(r => r.method === 'PUT' && r.status === 200).length, 0);
    assert.equal(puts(s3), 2);
  } finally { a.close(); b.close(); await s3.close(); }
});
