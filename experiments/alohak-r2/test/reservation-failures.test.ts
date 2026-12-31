import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localS3 } from '../.build/fixture/transport.js';
import { ReservationStore, type ReservationIdentity } from '../src/reservations.js';

const binding: ReservationIdentity = { format: 1, workspace: 'W', task: 'T', goal: 'G', unit: 'U', taskRevision: 'r1' };
const plan = [{ unit: 'U', tasks: [{ task: 'T', taskRevision: 'r1' }] }];

test('publication needs actual complete bindings, not returned confirmations; unavailable ownership and lost publication remain unknown', async () => {
  const s3 = await localS3();
  const store = new ReservationStore(s3.endpoint, 'bucket', 'offline/failures/');

  try {
    await store.createGoal('W', 'G', plan);
    await store.reserve(binding);
    const first = await store.readGoal('W', 'G');

    assert.ok(first);
    const bytes = structuredClone([...s3.objects]);
    const count = s3.attempts.filter(r => r.method === 'PUT').length;

    s3.failGet();
    assert.equal((await store.publishGoal(first)).kind, 'unknown');
    assert.equal(s3.attempts.filter(r => r.method === 'PUT').length, count);
    assert.deepEqual([...s3.objects], bytes);
    const second = await store.readGoal('W', 'G');

    assert.ok(second);
    s3.ambiguousPut();
    assert.equal((await store.publishGoal(second)).kind, 'unknown');
    const winner = structuredClone([...s3.objects]);
    const recovered = await store.readGoal('W', 'G');

    assert.ok(recovered?.state.published);
    assert.equal(recovered.state.published.version, second.version);
    assert.equal(s3.attempts.filter(r => r.method === 'PUT').length, count + 1);
    await assert.rejects(store.publishGoal(second), /consumed/);
    assert.throws(() => store.changePlan(recovered, plan), /immutable/);
    assert.deepEqual([...s3.objects], winner);
    assert.equal((await store.reconcile({ ...binding, taskRevision: 'r2' })).kind, 'conflict');
  } finally { store.close(); await s3.close(); }
});

test('changed unit or revision cannot publish and failed acquisition does not create ownership or retry', async () => {
  const s3 = await localS3();
  const store = new ReservationStore(s3.endpoint, 'bucket', 'offline/failures/');

  try {
    s3.throttlePut();
    assert.equal((await store.reserve(binding)).kind, 'unknown');
    assert.equal(s3.objects.size, 0);
    assert.deepEqual(s3.attempts.map(r => [r.method, r.status]), [['PUT', 503], ['GET', 404]]);
    assert.equal((await store.reconcile(binding)).kind, 'absent');
    await store.reserve(binding);
    const owner = structuredClone([...s3.objects]);

    for (const changed of [{ unit: 'other' }, { taskRevision: 'r2' }]) {
      const candidate = { ...binding, ...changed };
      const proposed = [{ unit: candidate.unit, tasks: [{ task: candidate.task, taskRevision: candidate.taskRevision }] }];

      await store.createGoal('W', 'G', proposed);
      const observation = await store.readGoal('W', 'G');

      assert.ok(observation);
      const changedObservation = await store.readGoal('W', 'G');

      assert.ok(changedObservation);
      await store.changePlan(changedObservation, proposed);
      const fresh = await store.readGoal('W', 'G');

      assert.ok(fresh);
      const count = s3.attempts.filter(r => r.method === 'PUT').length;

      assert.equal((await store.publishGoal(fresh)).kind, 'conflict');
      assert.equal(s3.attempts.filter(r => r.method === 'PUT').length, count);
      assert.deepEqual(s3.objects.get(owner[0][0]), owner[0][1]);
    }
  } finally { store.close(); await s3.close(); }
});
