import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeText } from '@tanstack/ai/testing';
import { createHarnessHost } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { createToolBridgeCore, getToolBridgeProvisioner } from '@tanstack/ai-sandbox';
import { boundBridge } from './qualification.js';
import { OpencodeControlBoundary, opencodeControlRole, runOpencodeControl } from './opencode-control.js';
import { opencodeControlStages } from './opencode-control-diagnostic.js';
import { safeDiagnostic } from './containment.js';
import { opencodeControlLive } from './opencode-control-live.js';

test('real Harness cancellation reaches host MCP barrier but never admits continuation from local terminal', async () => {
  const stages: string[] = [];
  const boundary = new OpencodeControlBoundary(stage => stages.push(stage));
  const host = createHarnessHost({ persistence: memoryPersistence() });
  const adapter = fakeText();
  let calls = 0;
  let aborted = false;
  let tools: Parameters<typeof createToolBridgeCore>[0] = [];
  let core: ReturnType<typeof createToolBridgeCore>;

  adapter.chatStream = async function* (options) {
    calls++;
    yield { type: 'CUSTOM', name: 'opencode.session-id', value: { sessionId: 'PRIVATE_NATIVE_SESSION' }, timestamp: Date.now() };
    const bridge = await getToolBridgeProvisioner(options.capabilities!).provision(tools, { threadId: options.threadId!, provider: 'synthetic' });

    (options.abortController?.signal ?? options.request?.signal)!.addEventListener('abort', () => { aborted = true; }, { once: true });
    const pending = core.callTool('hold_active', {});

    await pending;
    await bridge.close();
  };

  const native = opencodeControlRole(boundary, [], adapter);
  const binding = boundBridge({ provision: async (registered, options) => {
    core = createToolBridgeCore(registered, options);

    return { name: 'tanstack', url: 'http://unused.invalid', token: 'synthetic', close: async () => {} };
  } });
  const harness = { ...native, middleware: [binding, ...native.middleware!.slice(-1)] };

  tools = [...harness.tools!];

  try {
    const session = await host.open(harness, { threadId: 'offline-control' });
    const turn = session.send('barrier');
    const qualified = await runOpencodeControl(turn, boundary);

    assert.equal(qualified, false);
    assert.equal(aborted, true);
    assert.equal(turn.status(), 'cancelled');
    assert.equal(calls, 1, 'no queued continuation or retry');
    assert.deepEqual(stages, ['oc-session', 'oc-active', 'oc-interrupt-sent', 'oc-cancel-accepted', 'oc-local-terminal', 'oc-native-idle-unobservable']);
    assert.ok(!JSON.stringify(stages).includes('PRIVATE_NATIVE_SESSION'));
  } finally { await host.close(); }
});

test('installed translator suppresses native session.idle; local RUN_FINISHED is identical without it', async () => {
  const entry = import.meta.resolve('@tanstack/ai-opencode');
  // Read-only installed source import: no SDK session, process or network starts.
  const { translateOpencodeStream } = await import(new URL('../../src/stream/translate.ts', entry).href);

  const translated = async (idle: boolean) => {
    async function* messages() {
      yield { kind: 'session', sessionId: 'PRIVATE' };

      if (idle) yield { kind: 'event', event: { type: 'session.idle', properties: { sessionID: 'PRIVATE' } } };

      yield { kind: 'done', message: { id: 'assistant', role: 'assistant', finish: 'stop', tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 } };
    }

    const chunks = [];

    for await (const chunk of translateOpencodeStream(messages(), { model: 'fixture', runId: 'run', threadId: 'thread', genId: () => 'id' })) chunks.push(chunk);

    return chunks.map((chunk: { type: string; name?: string }) => [chunk.type, chunk.name]);
  };

  const withoutIdle = await translated(false);

  assert.deepEqual(await translated(true), withoutIdle);
  assert.ok(withoutIdle.some(([type]) => type === 'RUN_FINISHED'));
  assert.ok(!withoutIdle.some(([, name]) => name === 'session.idle'));
});

test('early completion and rejected cancel never become native-idle or continuation evidence', async () => {
  const early: string[] = [];
  const earlyBoundary = new OpencodeControlBoundary(stage => early.push(stage));
  const finished = Object.assign(Promise.resolve(), { id: 'early', status: () => 'completed', cancel: async () => { throw Error('must not cancel'); } });

  assert.equal(await runOpencodeControl(finished, earlyBoundary), false);
  assert.deepEqual(early, ['oc-before-active-failed']);
  const stages: string[] = [];
  const boundary = new OpencodeControlBoundary(stage => stages.push(stage));
  let cancels = 0;
  const pending = Object.assign(new Promise<void>(() => {}), { id: 'rejected', status: () => 'running', cancel: async () => {
    cancels++;

    return { status: 'rejected' };
  } });
  const running = runOpencodeControl(pending, boundary);

  boundary.observe('rejected', { sessionId: 'native' });
  const holding = boundary.hold('rejected', {});

  assert.equal(await running, false);
  await holding;
  assert.equal(cancels, 1);
  assert.ok(stages.includes('oc-cancel-rejected'));
  assert.ok(!stages.includes('oc-native-idle-unobservable'));
});

test('barrier rejects missing/mixed session, stale operation and repeat; labels discard private fields', async () => {
  const boundary = new OpencodeControlBoundary(() => {});

  boundary.begin('operation');
  await assert.rejects(boundary.hold('operation', {}));
  assert.throws(() => boundary.observe('operation', { sessionId: 'original' }));
  const mixed = new OpencodeControlBoundary(() => {});

  mixed.begin('operation');
  mixed.observe('operation', { sessionId: 'original' });
  assert.throws(() => mixed.observe('operation', { sessionId: 'replacement' }));
  await assert.rejects(mixed.hold('operation', {}));
  const stale = new OpencodeControlBoundary(() => {});

  stale.begin('current');
  stale.observe('current', { sessionId: 'original' });
  await assert.rejects(stale.hold('previous', {}));
  const held = new OpencodeControlBoundary(() => {});

  held.begin('operation');
  held.observe('operation', { sessionId: 'original' });
  const holding = held.hold('operation', {});

  await held.active;
  await assert.rejects(held.hold('operation', {}));
  held.releaseBarrier();
  await holding;
  for (const stage of opencodeControlStages) assert.deepEqual(safeDiagnostic({ stage, session: 'PRIVATE', payload: 'PRIVATE' }), { stage });
  await assert.rejects(opencodeControlLive({}, false), /Parent admission/);
});
