import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localS3 } from '../.build/fixture/transport.js';
import { SingleGoal, type Observation } from '../src/goal.js';

const key = 'offline/receipt/application-goals/goal.json';

async function read(client: SingleGoal): Promise<Observation> {
  const observation = await client.read();

  assert.ok(observation);

  return observation;
}

for (const failedReadback of [false, true]) {
  test(`stale pass cannot claim another version's acceptance; failed readback=${failedReadback}`, async () => {
    const s3 = await localS3();
    const a = new SingleGoal(s3.endpoint, 'bucket', 'offline/receipt/', 'goal');
    const b = new SingleGoal(s3.endpoint, 'bucket', 'offline/receipt/', 'goal');

    try {
      await a.create('source', 'scope', [{ id: 'child', scope: 'child-scope' }]);
      s3.objects.get(key)!.etag = '"opaque:initial/pass"';
      const stale = await read(a);
      const staleVersion = stale.version;

      await b.attempt(await read(b), 'child');
      const winningPass = await read(b);
      const winningVersion = winningPass.version;

      assert.notEqual(staleVersion, winningVersion);
      assert.equal(stale.state.revision, winningPass.state.revision);
      assert.equal(stale.state.wake, winningPass.state.wake);
      assert.equal(stale.state.covered, winningPass.state.covered);
      // A hostile public-view edit must not alter the captured version used by either client.
      Object.assign(winningPass, { version: '"caller-forged"' });
      Object.assign(stale, { version: winningVersion });
      s3.losePut();
      const beforeWinner = s3.attempts.length;

      assert.equal((await b.accept(winningPass)).kind, 'observed');
      assert.deepEqual(s3.attempts.slice(beforeWinner).map(r => [r.method, r.status]), [['PUT', 0], ['GET', 200]]);
      const winner = structuredClone(s3.objects.get(key)!);
      const receipt = JSON.parse(winner.body).accepted;

      const beforeLoser = s3.attempts.length;

      if (failedReadback) s3.failGet();

      assert.equal((await a.accept(stale)).kind, 'conflict');
      assert.deepEqual(s3.attempts.slice(beforeLoser).map(r => [r.method, r.status]),
        [['PUT', 412], ['GET', failedReadback ? 503 : 200]]);
      assert.deepEqual(s3.objects.get(key), winner);
      assert.equal(receipt.version, winningVersion);
      assert.notEqual(receipt.version, staleVersion);
      assert.throws(() => a.accept(stale), /consumed/);
      assert.throws(() => b.accept(winningPass), /consumed/);
      assert.equal(s3.attempts.length, beforeLoser + 2);
      assert.ok(s3.attempts.every(r => ['GET', 'PUT'].includes(r.method) && r.key === key));
    } finally { a.close(); b.close(); await s3.close(); }
  });
}

test('lost acceptance response plus unavailable readback remains unknown, with durable winning identity and no resend', async () => {
  const s3 = await localS3();
  const a = new SingleGoal(s3.endpoint, 'bucket', 'offline/receipt/', 'goal');
  const b = new SingleGoal(s3.endpoint, 'bucket', 'offline/receipt/', 'goal');

  try {
    await a.create('source', 'scope', [{ id: 'child', scope: 'child-scope' }]);
    const pass = await read(a);
    const version = pass.version;
    const before = s3.attempts.length;

    s3.ambiguousPut();
    assert.equal((await a.accept(pass)).kind, 'unknown');
    assert.deepEqual(s3.attempts.slice(before).map(r => [r.method, r.status]), [['PUT', 0], ['GET', 503]]);
    const winner = structuredClone(s3.objects.get(key)!);
    const recovered = await read(b);

    assert.deepEqual(recovered.state.accepted, { version, revision: 1, wake: 1, covered: 0 });
    assert.equal(recovered.state.handled, 1);
    assert.equal(recovered.state.revision, 2);
    assert.deepEqual(s3.objects.get(key), winner);
    assert.throws(() => a.accept(pass), /consumed/);
    assert.equal(s3.attempts.filter(r => r.method === 'PUT').length, 2);
  } finally { a.close(); b.close(); await s3.close(); }
});
