import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdmissionAuthority, decodeRecord, encodeRecord, type ConditionalRecords, type Versioned } from '../src/admission.ts';
import { workflowServices, runnerAdmission, type Principal, type RunnerBinding } from '../src/workflow-services.ts';
import { invoke as invokeTool, type Invocation, type ToolName } from '../src/definitions.ts';
import { receipt } from '../src/contracts.ts';

async function invoke(context: Invocation, tool: ToolName, input: Record<string, unknown>) {
  // This fixture invokes receipt-returning run/status operations. Validate the
  // actual contract so runner bindings never coerce unknown JSON into an ID.
  return receipt.parse(await invokeTool(context, tool, input));
}

function fixture(local = false, pat = false) {
  const rows = new Map<string, Versioned>(); let generation = 0, resolutions = 0, dispatches = 0;
  let lost = false;
  const records: ConditionalRecords = {
    async read(id) { return structuredClone(rows.get(id) ?? null); },
    async replace(id, expected, value) {
      if ((rows.get(id)?.version ?? null) !== expected) return null;

      const row = { version: String(++generation), value: decodeRecord(encodeRecord(value)) };

      rows.set(id, row);

      if (lost && value.recovery) { lost = false;

        throw Error('lost acknowledgment'); }

      return structuredClone(row);
    },
  };
  const authority = new AdmissionAuthority(records);
  const github: Extract<Principal, { kind: 'github-app-user' | 'github-pat-user' }> = { kind: pat ? 'github-pat-user' : 'github-app-user', userId: '123', installationId: 1, role: 'write', actions: 'write', repository: 'test/runtime', workspace: 'test', sourceEffects: ['source'] };
  const principal: Principal = local ? { kind: 'local-host', hostId: '11111111-1111-4111-8111-111111111111',
    repository: github.repository, workspace: github.workspace, policyDigest: 'f'.repeat(64), sourceEffects: ['source'] } : github;
  const pin = { repository: 'test/runtime', commit: 'a'.repeat(40), path: 'workflow.yml' };
  const services = workflowServices(authority, {
    async principal() { return principal; }, async catalog() { return []; },
    async resolve(intent) { resolutions++;

      return { intent, runtime: pin, definition: pin, sources: [], policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } }; },
    async dispatch() { dispatches++; }, async evidence() { return {}; },
  });
  const context: Invocation = { actor: local ? 'local:11111111-1111-4111-8111-111111111111' : 'github:123', callId: 'call', signal: new AbortController().signal, async authorize() {}, services };
  const input = { workspace: 'test', key: 'key', workflow: 'development', input: { task: 'change' } };
  const binding = (execution: string): RunnerBinding => ({ execution, actor: context.actor, ...(local ? { hostId: '11111111-1111-4111-8111-111111111111' } : { installationId: 1 }), workspace: 'test', runtime: pin,
    provider: { repository: 'test/runtime', runId: '1', attempt: 1, job: 'native' }, occurrence: 'development',
    contextDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64), deadline: 10000 });

  return { rows, authority, context, principal: github, input, pin, binding, lose() { lost = true; }, counts: () => ({ resolutions, dispatches }) };
}

test('same-key retry retains pins before mutable resolution; distinct keys dispatch independently', async () => {
  const f = fixture();
  const first = await invoke(f.context, 'workflow_run', f.input);

  f.pin.commit = 'd'.repeat(40);
  const retry = await invoke(f.context, 'workflow_run', f.input);

  assert.deepEqual(retry, first); assert.deepEqual(f.counts(), { resolutions: 1, dispatches: 1 });
  await assert.rejects(invoke(f.context, 'workflow_run', { ...f.input, input: { task: 'different' } }), /Intent key conflict/);
  const parallel = await Promise.all(['two', 'three'].map(key => invoke(f.context, 'workflow_run', { ...f.input, key })));

  assert.notEqual(parallel[0].id, parallel[1].id);
  assert.equal(f.counts().dispatches, 3);
});

test('concurrent same-key calls dispatch only the create/CAS winner', async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 8 }, () => invoke(f.context, 'workflow_run', f.input)));

  assert.equal(new Set(results.map(row => row.id)).size, 1);
  assert.equal(f.counts().dispatches, 1);
});

for (const pat of [false, true]) test(`${pat ? 'PAT' : 'App'} user, configured scope, role and workspace are mandatory; foreign handles deny`, async () => {
  const f = fixture(false, pat), receipt = await invoke(f.context, 'workflow_run', f.input);

  await assert.rejects(invoke({ ...f.context, actor: 'github:456' }, 'workflow_status', { id: receipt.id }), /Verified GitHub user/);
  await assert.rejects(invoke(f.context, 'workflow_run', { ...f.input, workspace: 'foreign' }), /Verified GitHub user/);
  f.principal.installationId = 0;
  await assert.rejects(invoke(f.context, 'workflow_status', { id: receipt.id }), /Verified GitHub user/);
  f.principal.installationId = 1; f.principal.role = 'read' as Extract<Principal, { kind: 'github-app-user' }>['role'];
  await assert.rejects(invoke(f.context, 'workflow_status', { id: receipt.id }), /Verified GitHub user/);
});

test('competing runners and fresh reruns cannot start another engine', async () => {
  const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));
  const runners = [runnerAdmission(f.authority, binding, () => 1000), runnerAdmission(f.authority, binding, () => 1000)];
  const claims = await Promise.all(runners.map(runner => runner.claim()));

  assert.equal(claims.filter(result => result.admitted).length, 1);
  let engines = 0;
  const winner = runners[claims.findIndex(result => result.admitted)];

  await winner.start(async () => { engines++; });
  await assert.rejects(winner.start(async () => { engines++; }), /not admitted/);
  const fresh = runnerAdmission(f.authority, { ...binding, provider: { ...binding.provider, attempt: 2 } }, () => 1000);

  await assert.rejects(fresh.claim(), /Runner binding/);
  await assert.rejects(fresh.start(async () => { engines++; }), /not admitted/);
  assert.equal(engines, 1);
});

test('lost claim acknowledgment can be read back by same live process only', async () => {
  const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));

  f.lose(); const live = runnerAdmission(f.authority, binding, () => 1000);

  assert.equal((await live.claim()).admitted, true);
  assert.equal((await runnerAdmission(f.authority, binding, () => 1000).claim()).admitted, false);
  assert.equal(await live.start(async () => 'one'), 'one');
});

test('cancellation blocks claim and claim-before-spawn gap blocks fresh takeover', async () => {
  const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));
  const live = runnerAdmission(f.authority, binding, () => 1000);

  assert.equal((await live.claim()).admitted, true);
  const current = (await f.authority.records.read(binding.execution))!;

  await f.authority.update(current, { cancellationRequested: true });
  await assert.rejects(live.start(async () => 'never'), /cancellation/);
  await assert.rejects(runnerAdmission(f.authority, binding, () => 1000).claim(), /cancellation/);
});

for (const state of ['failed', 'canceled'] as const) {
  test(`${state} stop before engine start consumes permission, including repeated and fresh calls`, async () => {
    const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));
    const live = runnerAdmission(f.authority, binding, () => 1000);

    assert.equal((await live.claim()).admitted, true);
    const observed = await live.stopped(state, 'no-engine-start');

    assert.equal(observed.state, state);
    assert.ok(observed.result);
    assert.equal((observed.result.stopped as { nativeCompletion: boolean }).nativeCompletion, false);
    let callbacks = 0;

    for (let i = 0; i < 2; i++) {
      await assert.rejects(live.start(async () => { callbacks++; }), /not admitted/);
      await live.stopped(state, 'still-stopped');
    }

    await assert.rejects(live.claim(), /consumed/);
    const fresh = runnerAdmission(f.authority, binding, () => 1000);

    assert.equal((await fresh.claim()).admitted, false);
    await assert.rejects(fresh.start(async () => { callbacks++; }), /not admitted/);
    await assert.rejects(fresh.stopped(state, 'foreign-owner'), /fence lost/);
    assert.equal(callbacks, 0);
  });
  test(`persisted ${state} or stopped result blocks matching live owner's start`, async () => {
    for (const observationOnly of [false, true]) {
      const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));
      const live = runnerAdmission(f.authority, binding, () => 1000);

      await live.claim();
      const current = (await f.authority.records.read(binding.execution))!;

      await f.authority.update(current, { receipt: { ...current.value.receipt,
        state: observationOnly ? 'running' : state,
        result: observationOnly ? { stopped: { state, nativeCompletion: false } } : {} } });
      let callbacks = 0;

      await assert.rejects(live.start(async () => { callbacks++; }), /execution stopped/);
      await assert.rejects(live.start(async () => { callbacks++; }), /not admitted/);
      assert.equal(callbacks, 0);
    }
  });
}

test('uncertain stop publication consumes permission before any read or CAS', async () => {
  const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));
  const live = runnerAdmission(f.authority, binding, () => 1000);

  await live.claim();
  const original = f.authority.records.replace.bind(f.authority.records);

  f.authority.records.replace = async () => { throw Error('stop storage unavailable'); };

  await assert.rejects(live.stopped('failed', 'publication-uncertain'), /unavailable/);
  f.authority.records.replace = original;
  assert.equal((await f.authority.records.read(binding.execution))!.value.receipt.state, 'running');
  let callbacks = 0;

  await assert.rejects(live.start(async () => { callbacks++; }), /not admitted/);
  assert.equal(callbacks, 0);
});

test('stop during start read fences callback even if the read captured running state', async () => {
  const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));
  const live = runnerAdmission(f.authority, binding, () => 1000);

  await live.claim();
  const original = f.authority.records.read.bind(f.authority.records);
  let release!: () => void, captured!: () => void;
  const ready = new Promise<void>(resolve => { captured = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let first = true;

  f.authority.records.read = async id => {
    const value = await original(id);

    if (first) { first = false; captured(); await gate; }

    return value;
  };

  let callbacks = 0;
  const starting = live.start(async () => { callbacks++; });

  await ready;
  await live.stopped('canceled', 'stop-during-read');
  const rejected = assert.rejects(starting, /execution stopped/);

  release(); await rejected;
  f.authority.records.read = original;
  assert.equal(callbacks, 0);
});

test('deadline in claim-to-start gap still permits only stopped observation', async () => {
  const f = fixture(), receipt = await invoke(f.context, 'workflow_run', f.input), binding = f.binding(String(receipt.id));
  let clock = 1000, callbacks = 0;
  const live = runnerAdmission(f.authority, binding, () => clock);

  await live.claim(); clock = binding.deadline;
  await assert.rejects(live.start(async () => { callbacks++; }), /deadline/);
  assert.equal((await live.stopped('failed', 'deadline-before-callback')).state, 'failed');
  await assert.rejects(live.start(async () => { callbacks++; }), /not admitted/);
  assert.equal(callbacks, 0);
});
