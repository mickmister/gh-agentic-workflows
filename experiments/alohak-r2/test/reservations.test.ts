import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { test } from 'node:test';
import { localS3 } from '../.build/fixture/transport.js';
import { ReservationStore, type ReservationIdentity, type ReservationPlan } from '../src/reservations.js';

const prefix = 'offline/reserve/';
const identity = (task = 'shared', goal = 'A', workspace = 'W'): ReservationIdentity => ({
  format: 1, workspace, task, goal, unit: `unit-${goal}`, taskRevision: 'r1',
});
const plan = (tasks = ['shared'], unit = 'unit-A'): ReservationPlan => [{ unit, tasks: tasks.map(task => ({ task, taskRevision: 'r1' })) }];
const reservationKey = (workspace: string, task: string) => `${prefix}application-reservations/${Buffer.from(workspace).toString('hex')}/${Buffer.from(task).toString('hex')}.json`;
const goalKey = (workspace = 'W', goal = 'A') => `${prefix}application-reservation-goals/${Buffer.from(workspace).toString('hex')}/${Buffer.from(goal).toString('hex')}.json`;
const puts = (s3: Awaited<ReturnType<typeof localS3>>) => s3.attempts.filter(r => r.method === 'PUT').length;

async function fixture(run: (s3: Awaited<ReturnType<typeof localS3>>, a: ReservationStore, b: ReservationStore) => Promise<void>) {
  const s3 = await localS3();
  const a = new ReservationStore(s3.endpoint, 'bucket', prefix);
  const b = new ReservationStore(s3.endpoint, 'bucket', prefix);

  try {
    await run(s3, a, b);
    assert.ok(s3.attempts.every(r => ['GET', 'PUT'].includes(r.method) &&
      (r.key.startsWith(`${prefix}application-reservations/`) || r.key.startsWith(`${prefix}application-reservation-goals/`))));
  } finally { a.close(); b.close(); await s3.close(); }
}

async function view(store: ReservationStore, workspace = 'W', goal = 'A') {
  const value = await store.readGoal(workspace, goal);

  assert.ok(value);

  return value;
}

test('independent conditional creates race: exactly one owner, changed goal/unit/revision never confirms', async () => fixture(async (s3, a, b) => {
  const gate = s3.holdPut();
  const pending = a.reserve(identity());

  await gate.reached;
  assert.equal((await b.reserve(identity('shared', 'B'))).kind, 'confirmed');
  const winner = structuredClone(s3.objects.get(reservationKey('W', 'shared'))!);

  gate.release();
  assert.equal((await pending).kind, 'conflict');
  assert.deepEqual(s3.attempts.map(r => [r.method, r.status]), [['PUT', 412], ['PUT', 200]]);
  assert.equal((await a.reconcile(identity())).kind, 'conflict');
  assert.equal((await b.reconcile(identity('shared', 'B'))).kind, 'confirmed');
  const count = puts(s3);

  for (const patch of [{ goal: 'A' }, { unit: 'changed' }, { taskRevision: 'r2' }]) {
    const changed = { ...identity('shared', 'B'), ...patch };

    assert.equal((await a.reconcile(changed)).kind, 'conflict');
  }

  assert.equal(puts(s3), count);

  for (const patch of [{ unit: 'changed' }, { taskRevision: 'r2' }]) {
    assert.equal((await a.reserve({ ...identity('shared', 'B'), ...patch })).kind, 'conflict');
    assert.deepEqual(s3.objects.get(reservationKey('W', 'shared')), winner);
  }

  assert.equal((await a.reserve(identity('shared', 'B'))).kind, 'conflict');
  assert.equal(puts(s3), count + 3);
  assert.deepEqual(s3.objects.get(reservationKey('W', 'shared')), winner);
  assert.deepEqual(JSON.parse(winner.body), identity('shared', 'B'));
}));

test('lost ACK exact readback confirms; unavailable readback remains unknown, explicit reconciliation never writes', async () => fixture(async (s3, a, b) => {
  s3.losePut();
  assert.equal((await a.reserve(identity())).kind, 'confirmed');
  assert.deepEqual(s3.attempts.map(r => [r.method, r.status]), [['PUT', 0], ['GET', 200]]);
  s3.ambiguousPut();
  assert.equal((await a.reserve(identity('extra'))).kind, 'unknown');
  const objects = structuredClone([...s3.objects]);
  const count = puts(s3);

  assert.equal((await b.reconcile(identity('extra'))).kind, 'confirmed');
  assert.equal((await b.reconcile({ ...identity('extra'), unit: 'other' })).kind, 'conflict');
  assert.equal((await b.reconcile({ ...identity('extra'), taskRevision: 'r2' })).kind, 'conflict');
  assert.equal(puts(s3), count);
  assert.deepEqual([...s3.objects], objects);
  s3.failGet();
  assert.equal((await a.reserve(identity())).kind, 'conflict');
  // 412 did not perform a GET or grant confirmation; the injected GET fault remains.
  assert.equal((await a.reconcile(identity())).kind, 'unknown');
  assert.equal((await a.reconcile(identity())).kind, 'confirmed');
}));

test('complete exact bindings publish only their captured goal/plan; stale and forged observations cannot publish', async () => fixture(async (s3, a, b) => {
  await a.createGoal('W', 'A', plan(['shared', 'extra']));
  await a.createGoal('W', 'B', plan(['shared'], 'unit-B'));
  await a.reserve(identity('extra'));
  const partial = await view(a);
  const count = puts(s3);
  const before = structuredClone(s3.objects.get(goalKey()));

  // Caller edits cannot shrink required coverage or pretend publication has succeeded.
  partial.state.plan = plan(['extra']);
  Object.assign(partial, { confirmed: true });
  assert.equal((await a.publishGoal(partial)).kind, 'incomplete');
  assert.equal(puts(s3), count);
  assert.deepEqual(s3.objects.get(goalKey()), before);
  const foreign = await view(a);

  await assert.rejects(b.publishGoal(foreign), /Foreign/);
  await assert.rejects(a.publishGoal({ ...foreign }), /Foreign/);
  await a.reserve(identity());
  const stale = await view(a);

  await b.changePlan(await view(b), plan(['shared', 'extra']));
  const fresh = await view(b);
  const winningVersion = fresh.version;

  Object.assign(stale, { version: winningVersion });
  Object.assign(fresh, { version: '"forged"' });
  fresh.state.goal = 'B';
  fresh.state.workspace = 'forged-workspace';
  fresh.state.revision = 99;
  s3.losePut();
  assert.equal((await b.publishGoal(fresh)).kind, 'observed');
  const winner = structuredClone(s3.objects.get(goalKey())!);
  const published = JSON.parse(winner.body);

  assert.deepEqual(published.published, { version: winningVersion, revision: 2, bindings: [identity(), identity('extra')] });
  const beforeStale = s3.attempts.length;

  assert.equal((await a.publishGoal(stale)).kind, 'conflict');
  assert.deepEqual(s3.attempts.slice(beforeStale).map(r => [r.method, r.status]), [['GET', 200], ['GET', 200], ['PUT', 412]]);
  assert.deepEqual(s3.objects.get(goalKey()), winner);
  assert.equal((await b.publishGoal(await view(b, 'W', 'B'))).kind, 'conflict');
  assert.equal(JSON.parse(s3.objects.get(goalKey('W', 'B'))!.body).published, null);
}));

test('workspace independence: both goals publish while same-workspace changed identities stay blocked', async () => fixture(async (s3, a, b) => {
  for (const [store, workspace, goal] of [[a, 'W', 'A'], [b, 'otherW', 'B']] as const) {
    await store.createGoal(workspace, goal, plan(['shared'], `unit-${goal}`));
    await store.reserve(identity('shared', goal, workspace));
    assert.equal((await store.publishGoal(await view(store, workspace, goal))).kind, 'written');
  }

  assert.equal(s3.objects.size, 4);
  assert.ok(JSON.parse(s3.objects.get(goalKey())!.body).published);
  assert.ok(JSON.parse(s3.objects.get(goalKey('otherW', 'B'))!.body).published);
}));

test('fresh process dies after partial acquisition; restart reconciles exact stranded owner before completion', async () => fixture(async (s3, a, b) => {
  await a.createGoal('W', 'A', plan(['shared', 'extra']));
  const child = fork(new URL('./reservation-child.js', import.meta.url), [], { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exit = new Promise<number | null>((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  let response: unknown;

  child.once('message', value => { response = value; });
  child.send({ endpoint: s3.endpoint, identity: identity('extra') });

  try { assert.equal(await exit, 0); }
  finally { clearTimeout(timer); }

  assert.deepEqual(response, { kind: 'confirmed' });
  const retained = structuredClone(s3.objects.get(reservationKey('W', 'extra'))!);

  assert.equal(s3.objects.has(reservationKey('W', 'shared')), false);
  assert.equal((await b.publishGoal(await view(b))).kind, 'incomplete');
  assert.equal((await b.reserve(identity('extra', 'B'))).kind, 'conflict');
  assert.equal((await b.reconcile(identity('extra'))).kind, 'confirmed');
  assert.deepEqual(s3.objects.get(reservationKey('W', 'extra')), retained);
  const count = puts(s3);
  const restarted = fork(new URL('./reservation-child.js', import.meta.url), [], { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const restartedExit = new Promise<number | null>((resolve, reject) => { restarted.once('exit', resolve); restarted.once('error', reject); });
  const restartedTimer = setTimeout(() => restarted.kill('SIGKILL'), 30_000);
  let restartedResponse: unknown;

  restarted.once('message', value => { restartedResponse = value; });
  restarted.send({ endpoint: s3.endpoint, identity: identity('extra'), recover: true });

  try { assert.equal(await restartedExit, 0); }
  finally { clearTimeout(restartedTimer); }

  assert.deepEqual(restartedResponse, { kind: 'written' });
  assert.equal(puts(s3), count + 2);
  assert.deepEqual(s3.objects.get(reservationKey('W', 'extra')), retained);
  assert.ok(JSON.parse(s3.objects.get(goalKey())!.body).published);
}));
