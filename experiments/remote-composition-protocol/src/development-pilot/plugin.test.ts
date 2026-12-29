import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarnessHost, defineHarness } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { AGENT_NAME, PLUGIN_NAME, openCodePlugin } from './plugin.js';
import type { Role, Transport, Turn } from './opencode.js';

const reply = (turn: Turn) => turn.phase === 'interview' ? 'read-only fixture interview' :
  JSON.stringify({ status: turn.role === 'implementer' ? 'implemented' : 'approved', summary: 'fixture' });

test('installed 0.10.0 mounts session plugin agent, isolates state, binds thread role and resumes original identity', async () => {
  const host = createHarnessHost({ persistence: memoryPersistence() });
  const sessions: Partial<Record<Role, string>> = {};
  const turns: Turn[] = [];
  const records: { name: string; value: unknown }[] = [];
  const threads = Object.freeze({ implementer: 'implementer', reviewer: 'reviewer' } as const);

  const transport: Transport = async turn => {
    turns.push(turn);
    turn.onSession(turn.sessionId ?? `original-${turn.role}`);

    return reply(turn);
  };

  const harness = defineHarness({ name: 'plugin-registration-fixture', plugins: () => [openCodePlugin({
    threads, cwd: '.', timeoutMs: 1000, signal: new AbortController().signal, transport, sessions,
    evidence: async (name, value) => { records.push({ name, value }); },
  })] });

  assert.equal(harness.agents, undefined);
  assert.throws(() => Reflect.apply(defineHarness, undefined, [{ ...harness, expose: { agents: [AGENT_NAME] } }]), /not a registered agent/);

  try {
    const implementer = await host.open(harness, { threadId: 'implementer' });
    const reviewer = await host.open(harness, { threadId: 'reviewer' });

    assert.ok(implementer.inspect().plugins.some(plugin => plugin.name === PLUGIN_NAME && plugin.lifetime === 'session'));
    assert.ok(implementer.inspect().agents.includes(AGENT_NAME));
    assert.ok(reviewer.agent(AGENT_NAME));
    await assert.rejects(Promise.resolve(implementer.agent(AGENT_NAME)!.run({ role: 'reviewer', phase: 'main', prompt: 'spoof role' })), /bound thread/);
    assert.equal(turns.length, 0);
    await implementer.agent(AGENT_NAME)!.run({ role: 'implementer', phase: 'main', prompt: 'implement' });
    await reviewer.agent(AGENT_NAME)!.run({ role: 'reviewer', phase: 'main', prompt: 'review' });
    await implementer.agent(AGENT_NAME)!.run({ role: 'implementer', phase: 'interview', prompt: 'separate interview' });

    assert.equal(turns[2].sessionId, 'original-implementer');
    assert.deepEqual(implementer.snapshot().plugins[PLUGIN_NAME], { role: 'implementer', turns: 2, sessionId: 'original-implementer' });
    assert.deepEqual(reviewer.snapshot().plugins[PLUGIN_NAME], { role: 'reviewer', turns: 1, sessionId: 'original-reviewer' });
    assert.equal((records[2].value as { turns: number }).turns, 2);
    // The plugin never schedules an interview itself or needs a model adapter.
    assert.deepEqual(turns.map(turn => turn.phase), ['main', 'main', 'interview']);
    await assert.rejects(host.open(harness, { threadId: 'unbound' }), /Unbound OpenCode thread/);
  } finally {
    await host.close();
  }
});

test('plugin persists failed-turn session identity and rejects replacement and cross-role reuse', async () => {
  const host = createHarnessHost({ persistence: memoryPersistence() });
  const sessions: Partial<Record<Role, string>> = {};
  const calls: Turn[] = [];
  let behavior: 'fail' | 'replace' | 'reuse' | 'resume' = 'fail';

  const transport: Transport = async turn => {
    calls.push(turn);
    turn.onSession(behavior === 'replace' ? 'replacement' : 'original-implementer');

    if (behavior === 'fail') throw Error('CLI failed after identity');

    return reply(turn);
  };

  const harness = defineHarness({ name: 'plugin-failure-fixture', plugins: () => [openCodePlugin({
    threads: { implementer: 'implementer', reviewer: 'reviewer' }, cwd: '.', timeoutMs: 1000,
    signal: new AbortController().signal, transport, sessions, evidence: async () => {},
  })] });

  try {
    const implementer = await host.open(harness, { threadId: 'implementer' });
    const reviewer = await host.open(harness, { threadId: 'reviewer' });
    const input = { role: 'implementer', phase: 'main', prompt: 'fixture' };

    await assert.rejects(Promise.resolve(implementer.agent(AGENT_NAME)!.run(input)), /CLI failed/);
    assert.deepEqual(implementer.snapshot().plugins[PLUGIN_NAME], { role: 'implementer', turns: 1, sessionId: 'original-implementer' });
    behavior = 'replace';
    await assert.rejects(Promise.resolve(implementer.agent(AGENT_NAME)!.run(input)), /Original session changed/);
    behavior = 'reuse';
    await assert.rejects(Promise.resolve(reviewer.agent(AGENT_NAME)!.run({ ...input, role: 'reviewer' })), /independent original sessions/);
    assert.equal(sessions.reviewer, undefined);
    behavior = 'resume';
    await implementer.agent(AGENT_NAME)!.run({ ...input, phase: 'interview' });
    assert.equal(calls.at(-1)!.sessionId, 'original-implementer');
    assert.equal((implementer.snapshot().plugins[PLUGIN_NAME] as { turns: number }).turns, 3);
  } finally {
    await host.close();
  }
});
