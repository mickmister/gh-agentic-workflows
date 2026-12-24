import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AdmissionAuthority, decodeRecord, encodeRecord, type Versioned, type ConditionalRecords } from '../src/admission.ts';
import { RecoveryAuthority } from '../src/recovery.ts';
import { AgentInvocationService, bytesDigest, type AgentTurnHost } from '../src/agent-invocation.ts';
import { invoke } from '../src/definitions.ts';

export async function invocationFixture(hostOverride?: Partial<AgentTurnHost>) {
  const records = new Map<string, Versioned>(); let version = 0, calls = 0;
  const store: ConditionalRecords = {
    async read(id) { return structuredClone(records.get(id) ?? null); },
    async replace(id, expected, value) {
      if ((records.get(id)?.version ?? null) !== expected) return null;

      const row = { value: decodeRecord(encodeRecord(value)), version: String(++version) };

      records.set(id, row);

      return structuredClone(row);
    },
  };
  const authority = new AdmissionAuthority(store);
  const recovery = new RecoveryAuthority(authority, { async readCheckpoint() { return null; }, async writeCheckpoint() {} });
  const pin = { repository: 'test/deployment', commit: 'a'.repeat(40), path: 'package/workflow.yml' };
  let parent = (await authority.admit('actor', { id: 'pending', workspace: 'workspace', state: 'running', resolved: {
    intent: { workspace: 'workspace', key: 'parent', workflow: 'authored', input: {} }, runtime: pin, definition: pin, sources: [],
    policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' },
  } })).current;

  parent = await authority.update(parent, { phase: 'acknowledged' });
  const owner = randomUUID();

  parent = await recovery.begin(parent, { owner, occurrence: 'authored', contextDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64), deadline: Date.now() + 120000 });
  const binding = { actor: 'actor', execution: parent.value.receipt.id, owner, fence: 1, signal: new AbortController().signal };
  const input = { execution_ref: binding.execution, invocation_key: 'first', logical_generation: 'candidate-1', harness: 'pi', model: 'fixture', prompt_ref: 'package/prompt.md' };
  const prefixes = new Map<string, string>();
  const host: AgentTurnHost = {
    harness: 'pi',
    async resource(_parent, ref) { return { pin: { ...pin, path: ref }, text: ref }; },
    async prior(origin, head) { const text = prefixes.get(origin);

      if (!text || bytesDigest(text) !== head.prefixDigest) throw new Error('Corrupt prefix');

      return text; },
    async run(turn) { calls++; await turn.authorize(); const prefix = (turn.prior ?? '') + 'turn\n';

      prefixes.set(turn.origin, prefix);

      return { nativeId: turn.nativeId ?? randomUUID(), prefix, text: 'ordinary prose', result: null }; },
    ...hostOverride,
  };

  return { authority, recovery, host, binding, input, records, parent, prefixes, calls: () => calls,
    service: new AgentInvocationService(authority, recovery, host) };
}

test('stable parent/business identity retains completion, conflicts on change, serializes session turns', async () => {
  const f = await invocationFixture();
  const first = await f.service.invoke(f.input, f.binding);

  assert.deepEqual(await f.service.invoke(f.input, f.binding), first); assert.equal(f.calls(), 1);
  await assert.rejects(f.service.invoke({ ...f.input, model: 'changed' }, f.binding), /conflict/);
  const other = new AgentInvocationService(new AdmissionAuthority(f.authority.records), f.recovery, f.host);
  const races = await Promise.allSettled(['second', 'third'].map(invocation_key => other.invoke({ ...f.input, invocation_key, session_ref: first.session_ref }, f.binding)));

  assert.equal(races.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.calls(), 2);
  const origin = f.records.get(first.session_ref.slice(8))!;

  assert.deepEqual(origin.value.receipt.result, first, 'origin primary result immutable');
  assert.equal(origin.value.session?.active, undefined);
  assert.equal(f.prefixes.get(first.session_ref.slice(8)), 'turn\nturn\n');
});

test('unknown, foreign, corrupt sessions and stale parent refuse before dispatch', async () => {
  const f = await invocationFixture(); const first = await f.service.invoke(f.input, f.binding);

  for (const session_ref of ['../../session.jsonl', 'session:' + 'f'.repeat(64)]) await assert.rejects(f.service.invoke({ ...f.input, invocation_key: randomUUID(), session_ref }, f.binding));
  f.prefixes.set(first.session_ref.slice(8), 'corrupt\n');
  await assert.rejects(f.service.invoke({ ...f.input, invocation_key: 'corrupt', session_ref: first.session_ref }, f.binding), /Corrupt/);
  await assert.rejects(f.service.invoke({ ...f.input, invocation_key: 'stale' }, { ...f.binding, fence: 2 }), /Stale/);
  await assert.rejects(f.service.invoke({ ...f.input, invocation_key: 'foreign' }, { ...f.binding, actor: 'other' }), /Foreign/);
  assert.equal(f.calls(), 1);
});

test('completion gap reconciles retained head and immutable result without replaying inference', async () => {
  const f = await invocationFixture(); const first = await f.service.invoke(f.input, f.binding);
  const replace = f.authority.records.replace.bind(f.authority.records);

  f.authority.records.replace = async (id, expected, value) => {
    if (id === first.session_ref.slice(8) && value.session && !value.session.active && value.session.head !== id) throw new Error('injected release gap');

    return replace(id, expected, value);
  };

  const second = { ...f.input, invocation_key: 'second', session_ref: first.session_ref };

  await assert.rejects(f.service.invoke(second, f.binding), /release gap/);
  f.authority.records.replace = replace;
  const retained = await f.service.invoke(second, f.binding);

  assert.equal(retained.session_ref, first.session_ref); assert.equal(f.calls(), 2);
  assert.equal(f.records.get(first.session_ref.slice(8))!.value.session!.active, undefined);
  await f.service.invoke({ ...second, invocation_key: 'third' }, f.binding);
  assert.equal(f.calls(), 3);
  const origin = (await f.authority.records.read(first.session_ref.slice(8)))!;

  await assert.rejects(f.authority.update(origin, { receipt: { ...origin.value.receipt, result: { changed: true } } }), /immutable/);
});

test('completed reuse survives owner fence changes while stale tools and foreign resources refuse', async () => {
  const f = await invocationFixture();
  const first = await f.service.invoke(f.input, f.binding);
  // Store fixture models an already-verified recovery claim; recovery claim itself is tested separately.
  const parent = f.records.get(f.binding.execution)!;

  parent.value.recovery = { ...parent.value.recovery!, owner: randomUUID(), fence: 2, continuations: 1 };
  const fresh = { ...f.binding, owner: parent.value.recovery.owner, fence: 2 };

  assert.deepEqual(await f.service.invoke(f.input, fresh), first);
  assert.equal(f.calls(), 1);
  await assert.rejects(f.service.invoke(f.input, f.binding), /Stale/);
  const foreign = new AgentInvocationService(f.authority, f.recovery, { ...f.host,
    async resource(_parent, ref) { return { pin: { repository: 'other/repo', commit: 'f'.repeat(40), path: ref }, text: 'wrong' }; },
  });

  await assert.rejects(foreign.invoke({ ...f.input, invocation_key: 'foreign-resource' }, fresh), /Foreign resource/);
  assert.equal(f.calls(), 1);
});

test('lost release response and concurrent reconcilers are idempotent; conflicting active child never cleared', async () => {
  const f = await invocationFixture(); const first = await f.service.invoke(f.input, f.binding);
  const update = f.authority.update.bind(f.authority); let lose = true;

  f.authority.update = async (row, patch) => {
    const next = await update(row, patch);

    if (lose && row.value.session?.active && patch.session && !patch.session.active) { lose = false;

      throw new Error('lost response after landing'); }

    return next;
  };

  const second = { ...f.input, invocation_key: 'lost', session_ref: first.session_ref };

  await assert.rejects(f.service.invoke(second, f.binding), /lost response/);
  const results = await Promise.all([f.service.invoke(second, f.binding), new AgentInvocationService(f.authority, f.recovery, f.host).invoke(second, f.binding)]);

  assert.deepEqual(results[0], results[1]); assert.equal(f.calls(), 2);
  const origin = (await f.authority.records.read(first.session_ref.slice(8)))!;

  await f.authority.update(origin, { session: { ...origin.value.session!, active: 'f'.repeat(64) } });
  await assert.rejects(f.service.invoke(second, f.binding), /Conflicting active/);
  assert.equal(f.records.get(first.session_ref.slice(8))!.value.session!.active, 'f'.repeat(64));
});

test('late disconnect and stale fence retain facts; current owner reconciles without inference', async () => {
  const f = await invocationFixture(); const first = await f.service.invoke(f.input, f.binding);
  const controller = new AbortController();
  const run = f.host.run.bind(f.host);

  f.host.run = async turn => {
    const result = await run(turn);
    const parent = f.records.get(f.binding.execution)!;

    parent.value.recovery = { ...parent.value.recovery!, owner: randomUUID(), fence: 2, continuations: 1 };
    controller.abort(new Error('late disconnect'));

    return result;
  };

  const second = { ...f.input, invocation_key: 'late', session_ref: first.session_ref };
  const completed = await f.service.invoke(second, { ...f.binding, signal: controller.signal });

  assert.equal(completed.text, 'ordinary prose'); assert.equal(f.calls(), 2);
  assert(f.records.get(first.session_ref.slice(8))!.value.session!.active);
  const parent = f.records.get(f.binding.execution)!;
  const binding = { ...f.binding, owner: parent.value.recovery!.owner, fence: 2 };

  assert.deepEqual(await f.service.invoke(second, binding), completed);
  assert.equal(f.records.get(first.session_ref.slice(8))!.value.session!.active, undefined);
  assert.equal(f.calls(), 2);
});

test('losing known-unsent identity retries after contention and partial acquisition uses child CAS', async () => {
  const f = await invocationFixture(); const first = await f.service.invoke(f.input, f.binding);
  const run = f.host.run.bind(f.host); let entered!: () => void, release!: () => void;
  const started = new Promise<void>(ok => entered = ok), held = new Promise<void>(ok => release = ok);

  f.host.run = async turn => { entered(); await held;

    return run(turn); };

  const winner = f.service.invoke({ ...f.input, invocation_key: 'winner', session_ref: first.session_ref }, f.binding);

  await started;
  const loser = { ...f.input, invocation_key: 'loser', session_ref: first.session_ref };

  await assert.rejects(f.service.invoke(loser, f.binding), /busy/);
  release(); await winner;
  await f.service.invoke(loser, f.binding); assert.equal(f.calls(), 3);
  const partial = { ...loser, invocation_key: 'partial' };
  const update = f.authority.update.bind(f.authority); let fail = true;

  f.authority.update = async (row, patch) => { if (fail && patch.phase === 'attempted') { fail = false;

      throw new Error('crash after acquisition'); }

    return update(row, patch); };

  await assert.rejects(f.service.invoke(partial, f.binding), /crash/);
  const races = await Promise.allSettled([f.service.invoke(partial, f.binding), new AgentInvocationService(f.authority, f.recovery, f.host).invoke(partial, f.binding)]);

  assert(races.some(r => r.status === 'fulfilled')); assert.equal(f.calls(), 4);
});

test('historical factual replay proves advancement and leaves later active owners untouched', async () => {
  const f = await invocationFixture(); const seed = await f.service.invoke(f.input, f.binding);
  const request = { ...f.input, invocation_key: 'second', session_ref: seed.session_ref };
  const second = await f.service.invoke(request, f.binding);
  const run = f.host.run.bind(f.host);

  for (const key of ['third', 'fourth', 'fifth']) {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(ok => entered = ok), gate = new Promise<void>(ok => release = ok);

    f.host.run = async turn => { entered(); await gate;

      return run(turn); };

    const pending = f.service.invoke({ ...request, invocation_key: key }, f.binding);

    await started;
    const origin = seed.session_ref.slice(8), before = structuredClone(f.records.get(origin));
    const calls = f.calls();

    assert.deepEqual(await f.service.invoke(request, f.binding), second);
    assert.deepEqual(f.records.get(origin), before, 'historical read must not mutate later owner');
    assert.equal(f.calls(), calls);
    release(); await pending;
    assert.deepEqual(await f.service.invoke(request, f.binding), second);
  }

  assert.equal(f.calls(), 5);
  const origin = f.records.get(seed.session_ref.slice(8))!;

  origin.value.session!.prefixDigest = 'f'.repeat(64);
  await assert.rejects(f.service.invoke(request, f.binding), /Inconsistent retained/);
});

test('stale same-key callers revalidate after acquisition; completed winners never strand ownership', async () => {
  for (const pauseAt of ['origin-read', 'acquire-write', 'acquire-return', 'attempt-write']) {
    const f = await invocationFixture(); const seed = await f.service.invoke(f.input, f.binding);
    const origin = seed.session_ref.slice(8), request = { ...f.input, invocation_key: 'same', session_ref: seed.session_ref };
    let entered!: () => void, release!: () => void, paused = false;
    const started = new Promise<void>(ok => entered = ok), gate = new Promise<void>(ok => release = ok);
    const records = f.authority.records;
    const slowStore: ConditionalRecords = {
      async read(id) { if (!paused && pauseAt === 'origin-read' && id === origin) { paused = true; entered(); await gate; }

        return records.read(id); },
      async replace(id, version, value) {
        if (!paused && pauseAt === 'acquire-return' && id === origin && value.session?.active) {
          paused = true;
          const landed = await records.replace(id, version, value);

          entered(); await gate;

          return landed;
        }

        if (!paused && (pauseAt === 'acquire-write' && id === origin && value.session?.active || pauseAt === 'attempt-write' && value.phase === 'attempted')) {
          paused = true; entered(); await gate;

          // Simulate a fresh version at the acquisition landing boundary after
          // the winner completed, defeating a pre-acquisition child reread alone.
          if (pauseAt === 'acquire-write') {
            const now = (await records.read(origin))!;

            return records.replace(id, now.version, { ...now.value, session: { ...now.value.session!, active: value.session!.active, acquisition: value.session!.acquisition } });
          }
        }

        return records.replace(id, version, value);
      },
    };
    const slow = new AgentInvocationService(new AdmissionAuthority(slowStore), f.recovery, f.host);
    const pending = slow.invoke(request, f.binding);

    await started;
    const winner = await f.service.invoke(request, f.binding);

    release(); assert.deepEqual(await pending, winner);
    assert.equal(f.records.get(origin)!.value.session!.active, undefined);
    assert.deepEqual(await f.service.invoke(request, f.binding), winner);
    await f.service.invoke({ ...request, invocation_key: 'next' }, f.binding);
    assert.equal(f.calls(), 3);
  }
});

test('post-acquisition attempted winner is never released or dispatched by stale caller', async () => {
  const f = await invocationFixture(); const seed = await f.service.invoke(f.input, f.binding);
  const origin = seed.session_ref.slice(8), request = { ...f.input, invocation_key: 'held-winner', session_ref: seed.session_ref };
  let acquired!: () => void, resume!: () => void, running!: () => void, finish!: () => void;
  const acquisition = new Promise<void>(ok => acquired = ok), gate = new Promise<void>(ok => resume = ok);
  const started = new Promise<void>(ok => running = ok), work = new Promise<void>(ok => finish = ok);
  const records = f.authority.records; let pause = true;
  const slow = new AgentInvocationService(new AdmissionAuthority({ read: records.read.bind(records),
    async replace(id, version, value) {
      const next = await records.replace(id, version, value);

      if (pause && id === origin && value.session?.active) { pause = false; acquired(); await gate; }

      return next;
    },
  }), f.recovery, f.host);
  const loser = slow.invoke(request, f.binding); const rejected = assert.rejects(loser, /uncertain/);

  await acquisition;
  const run = f.host.run.bind(f.host);

  f.host.run = async turn => { running(); await work;

    return run(turn); };

  const winner = f.service.invoke(request, f.binding);

  await started;
  const before = structuredClone(f.records.get(origin));

  resume(); await rejected;
  assert.deepEqual(f.records.get(origin), before);
  finish(); await winner; assert.equal(f.calls(), 2);
  assert.equal(f.records.get(origin)!.value.session!.active, undefined);
});

test('lost acquisition response resumes exactly; lost attempted response remains fenced without dispatch', async () => {
  for (const stage of ['acquisition', 'attempted']) {
    const f = await invocationFixture(); const seed = await f.service.invoke(f.input, f.binding);
    const origin = seed.session_ref.slice(8), request = { ...f.input, invocation_key: 'lost-write', session_ref: seed.session_ref };
    const replace = f.authority.records.replace.bind(f.authority.records); let lose = true;

    f.authority.records.replace = async (id, version, value) => {
      const next = await replace(id, version, value);

      if (lose && (stage === 'acquisition' ? id === origin && value.session?.active : value.phase === 'attempted')) { lose = false;

        throw new Error('lost write response'); }

      return next;
    };

    if (stage === 'acquisition') {
      await f.service.invoke(request, f.binding);
      assert.equal(f.calls(), 2); assert.equal(f.records.get(origin)!.value.session!.active, undefined);
    } else {
      await assert.rejects(f.service.invoke(request, f.binding), /lost write/);
      await assert.rejects(f.service.invoke(request, f.binding), /uncertain/);
      assert.equal(f.calls(), 1); assert(f.records.get(origin)!.value.session!.active);
    }
  }
});

test('aggregate completion budgets preserve overflow facts, exact bytes and same-session repair', async () => {
  for (const scalar of ['x'.repeat(128001), '\\"'.repeat(43000), '界'.repeat(43000)]) {
    const f = await invocationFixture(); const run = f.host.run.bind(f.host);
    let large = true;

    f.host.run = async turn => { const native = await run(turn);

      return large ? { ...native, text: JSON.stringify(scalar), result: scalar, validation: 'valid' } : native; };

    const request = { ...f.input, payload: 'p'.repeat(32000), result_schema_ref: 'schema.json' };
    const output = await f.service.invoke(request, f.binding);

    assert.equal(output.output_status, 'overflow'); assert.equal(output.text, ''); assert.equal(output.result, null);
    assert.equal(output.validation, 'invalid', 'final JSON without a receipt is pending');
    assert.equal(output.output_evidence!.text_bytes, Buffer.byteLength(JSON.stringify(scalar)));
    assert.equal(output.output_evidence!.text_sha256, bytesDigest(JSON.stringify(scalar)));
    assert.deepEqual(await f.service.invoke(request, f.binding), output); assert.equal(f.calls(), 1);
    assert(Buffer.byteLength(JSON.stringify({ value: output })) <= 256000);
    large = false;
    const repair = await f.service.invoke({ ...request, invocation_key: 'repair', session_ref: output.session_ref }, f.binding);

    assert.equal(repair.output_status, 'inline'); assert.equal(f.calls(), 2);
  }
});

test('overflow facts survive stale ownership and lost completed-write response', async () => {
  const f = await invocationFixture(); const run = f.host.run.bind(f.host);
  const replace = f.authority.records.replace.bind(f.authority.records); let lost = false;

  f.authority.records.replace = async (id, version, value) => {
    const next = await replace(id, version, value);

    if (!lost && value.completion) { lost = true;

      throw new Error('lost completion response'); }

    return next;
  };

  f.host.run = async turn => {
    const native = await run(turn);
    const parent = f.records.get(f.binding.execution)!;

    parent.value.recovery = { ...parent.value.recovery!, owner: randomUUID(), fence: 2, continuations: 1 };

    return { ...native, text: JSON.stringify('x'.repeat(128001)), result: 'x'.repeat(128001), validation: 'valid' };
  };

  const input = { ...f.input, payload: 'p'.repeat(32000) };
  const output = await f.service.invoke(input, f.binding);

  assert.equal(output.output_status, 'overflow'); assert(lost);
  const parent = f.records.get(f.binding.execution)!;

  assert.deepEqual(await f.service.invoke(input, { ...f.binding, owner: parent.value.recovery!.owner, fence: 2 }), output);
  assert.equal(f.calls(), 1);
});

test('inline UTF-8 preview is exact and large admission completes without a record quota', async () => {
  const f = await invocationFixture(); const run = f.host.run.bind(f.host);

  f.host.run = async turn => ({ ...await run(turn), text: '界'.repeat(42666) + 'xx', result: null });
  const output = await f.service.invoke(f.input, f.binding);

  assert.equal(Buffer.byteLength(output.text), 128000); assert.equal(output.output_status, 'inline');
  const g = await invocationFixture();
  const hostile = { ...g.input, payload: '\u0001'.repeat(32000) };
  // Inject a valid admitted near-bound record to exercise compact reservation.
  // Admission still fits; adding completion metadata/diagnostics must refuse before dispatch.
  const admit = g.authority.admit.bind(g.authority);

  g.authority.admit = async (actor, value) => admit(actor, { ...value, resolved: { ...value.resolved,
    intent: { ...value.resolved.intent, input: { ...value.resolved.intent.input, padding: 'x'.repeat(60000) } } } });
  const large = await g.service.invoke(hostile, g.binding);

  assert.equal(g.calls(), 1);
  assert.deepEqual(await g.service.invoke(hostile, g.binding), large);
});

test('largest inline origin reserves acquisition and maximal future head growth; next output overflows', async () => {
  for (const unit of ['x', '\\"', '界']) {
    const sample = async (count: number) => {
      const f = await invocationFixture(); const run = f.host.run.bind(f.host);
      const scalar = unit.repeat(count);

      f.host.run = async turn => ({ ...await run(turn), text: JSON.stringify(scalar), result: scalar, validation: 'valid' });
      const request = { ...f.input, payload: 'p'.repeat(32000) };
      const output = await f.service.invoke(request, f.binding);

      return { f, run, request, output };
    };

    let lo = 0, hi = 150000;

    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);

      if ((await sample(mid)).output.output_status === 'inline') lo = mid; else hi = mid - 1;
    }

    for (const [count, status] of [[lo, 'inline'], [lo + 1, 'overflow']] as const) {
      const { f, run, request, output } = await sample(count);

      assert.equal(output.output_status, status);
      const origin = output.session_ref.slice(8), original = (await f.authority.records.read(origin))!;
      // Exact encodeRecord representation for future acquisition + maximal shared
      // byte-count width must fit without changing immutable receipt/completion.
      const future = { ...original.value, session: { ...original.value.session!, bytes: Number.MAX_SAFE_INTEGER,
        active: 'f'.repeat(64), acquisition: 'ffffffff-ffff-4fff-8fff-ffffffffffff' } };

      assert(encodeRecord(future));
      let entered!: () => void, release!: () => void;
      const started = new Promise<void>(ok => entered = ok), gate = new Promise<void>(ok => release = ok);

      f.host.run = async turn => { entered(); await gate;

        return run(turn); };

      const continuedRequest = { ...request, invocation_key: 'next', session_ref: output.session_ref };
      const pending = f.service.invoke(continuedRequest, f.binding);

      await started;
      assert(f.records.get(origin)!.value.session!.active);
      assert(encodeRecord(f.records.get(origin)!.value));
      release(); const next = await pending;

      assert.deepEqual(await f.service.invoke(continuedRequest, f.binding), next);
      assert.deepEqual(await f.service.invoke(request, f.binding), output);
      assert.deepEqual(f.records.get(origin)!.value.receipt, original.value.receipt);
      assert.deepEqual(f.records.get(origin)!.value.completion, original.value.completion);
      assert.equal(f.records.get(origin)!.value.session!.active, undefined);
      assert.equal(f.calls(), 2);
    }
  }
});

test('attempted uncertainty cannot replay and ordinary workers cannot invoke internal turn service', async () => {
  let entries = 0;
  const f = await invocationFixture({ async run() { entries++;

      throw new Error('uncertain provider outcome'); } });

  await assert.rejects(f.service.invoke(f.input, f.binding), /uncertain/);
  await assert.rejects(f.service.invoke(f.input, f.binding), /reconcile/); assert.equal(entries, 1);
  await assert.rejects(invoke({ actor: 'worker', callId: 'call', signal: f.binding.signal,
    async authorize() {}, services: { async agent_invoke() { entries++;

        return {}; } },
  }, 'agent_invoke', f.input), /Native workflow host context/);
  assert.equal(entries, 1);
});
