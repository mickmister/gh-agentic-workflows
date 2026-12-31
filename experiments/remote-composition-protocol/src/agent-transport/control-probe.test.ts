import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { ControlProbe, controlTools } from './control-probe.js';
import { safeDiagnostic } from './containment.js';

const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');
const init = { type: 'system', subtype: 'init', session_id: 'original' };
const result = { type: 'result', subtype: 'success', is_error: false, session_id: 'original', uuid: 'first', result: '' };
const call = { type: 'assistant', session_id: 'original', parent_tool_use_id: null, uuid: 'assistant-new',
  message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ack-new', name: 'mcp__control__acknowledge_control', input: { marker: 'fresh' } }] } };
const receipt = { type: 'user', session_id: 'original', parent_tool_use_id: null, uuid: 'receipt-new',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ack-new', content: 'accepted:fresh' }] } };
const final = { ...result, uuid: 'second', result: 'CONTROL_OK' };

async function continued(emit: (stage: string) => void = () => {}) {
  const probe = new ControlProbe('fresh', emit);

  probe.observe(init);
  const holding = probe.hold('initial', {});

  await probe.active;
  probe.interruptSent();
  probe.interruptAck();
  await holding;
  probe.observe(result);
  assert.equal(probe.continue().session_id, 'original');

  return probe;
}

test('real MCP barrier blocks; host receipt AND correlated native call/result qualify, in either observation order', async () => {
  for (const hostFirst of [true, false]) {
    const stages: string[] = [];
    const probe = new ControlProbe('fresh', stage => stages.push(stage));
    const server = controlTools(probe);
    const client = new Client({ name: 'offline', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();

    await server.instance.connect(a);
    await client.connect(b);

    try {
      probe.observe(init);
      const early = await client.callTool({ name: 'acknowledge_control', arguments: { marker: 'fresh' } });

      assert.equal(early.isError, true);
      let returned = false;
      const holding = client.callTool({ name: 'hold_active', arguments: {} }).then(() => { returned = true; });

      await probe.active;
      assert.equal(returned, false);
      assert.throws(() => probe.continue());
      probe.interruptSent();
      probe.interruptAck();
      await holding;
      assert.equal(returned, true);
      assert.equal(probe.observe(result), 'terminal');
      probe.continue();
      const extra = await client.callTool({ name: 'acknowledge_control', arguments: { marker: 'fresh', operation: 'injected' } });
      const wrong = await client.callTool({ name: 'acknowledge_control', arguments: { marker: 'old' } });

      assert.equal(extra.isError, true);
      assert.equal(wrong.isError, true);
      assert.throws(() => probe.acknowledge('initial', { marker: 'fresh' }));

      if (!hostFirst) probe.observe(call);

      const ack = await client.callTool({ name: 'acknowledge_control', arguments: { marker: 'fresh' } });

      assert.notEqual(ack.isError, true);
      assert.throws(() => probe.acknowledge('continuation', { marker: 'fresh' }));

      if (hostFirst) probe.observe(call);

      // Native result forwards the actual MCP response, not a duplicated fixture.
      probe.observe({ ...receipt, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ack-new', content: ack.content }] } });
      assert.equal(probe.observe(final), 'qualified');
      assert.deepEqual(stages.filter(stage => !stage.startsWith('control-')), ['active', 'interrupt-sent', 'interrupt-ack', 'terminal', 'continued', 'fresh-ack', 'qualified']);
    } finally {
      await Promise.allSettled([client.close(), server.instance.close()]);
    }
  }
});

test('mixed-session assistant acknowledgement permanently invalidates even with host receipt and original terminal', async () => {
  const stages: string[] = [];
  const probe = await continued(stage => stages.push(stage));

  assert.throws(() => probe.observe({ ...call, session_id: 'replacement' }));
  assert.throws(() => probe.acknowledge('continuation', { marker: 'fresh' }));
  assert.throws(() => probe.observe(call));
  assert.throws(() => probe.observe(final));
  assert.ok(!stages.includes('qualified'));
});

test('each intermediate native identity is checked; absent, subagent and stale evidence fail closed', async () => {
  const cases = [
    { ...call, session_id: undefined }, { ...call, parent_tool_use_id: 'subagent' },
    { ...call, parent_tool_use_id: undefined }, { ...call, uuid: undefined },
    { ...call, uuid: 'first' },
    { ...call, message: { role: 'assistant', content: [{ ...call.message.content[0], input: { marker: 'old' } }] } },
    { ...call, message: { role: 'assistant', content: [{ ...call.message.content[0], input: { marker: 'fresh', session: 'original' } }] } },
    { type: 'tool_progress', session_id: 'replacement' },
    { type: 'stream_event', parent_tool_use_id: null },
    { ...receipt, session_id: 'replacement' }, { ...receipt, uuid: undefined },
    { ...receipt, parent_tool_use_id: 'subagent' },
  ];

  for (const message of cases) {
    const probe = await continued();

    probe.acknowledge('continuation', { marker: 'fresh' });
    assert.throws(() => probe.observe(message));
    assert.throws(() => probe.observe(final));
  }
});

test('completed stream, host-only, native-only, wrong result and duplicate evidence cannot qualify', async () => {
  for (const mode of ['text-only', 'host-only', 'native-only', 'wrong-result', 'error-result', 'duplicate-call', 'duplicate-result', 'old-terminal']) {
    const probe = await continued();

    if (mode !== 'native-only' && mode !== 'text-only') probe.acknowledge('continuation', { marker: 'fresh' });

    if (mode !== 'host-only' && mode !== 'text-only') probe.observe(call);

    if (mode === 'wrong-result' || mode === 'error-result') {
      assert.throws(() => probe.observe({ ...receipt, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: mode === 'wrong-result' ? 'old-call' : 'ack-new', is_error: mode === 'error-result' }] } }));
    } else if (mode === 'native-only') {
      assert.throws(() => probe.observe(receipt));
    } else if (mode === 'duplicate-call') {
      assert.throws(() => probe.observe(call));
    } else if (mode !== 'host-only' && mode !== 'text-only') {
      probe.observe(receipt);

      if (mode === 'duplicate-result') assert.throws(() => probe.observe(receipt));
    }

    assert.throws(() => probe.observe(mode === 'old-terminal' ? { ...final, uuid: 'first' } : final));
  }
});

test('terminal gate rejects premature results, duplicate init and failed or malformed terminal evidence', async () => {
  for (const invalid of [init, { ...result, uuid: undefined }, { ...result, session_id: 'replacement' },
    { ...result, is_error: undefined }, { ...result, subtype: 'error_max_turns' }]) {
    const probe = new ControlProbe('fresh', () => {});

    probe.observe(init);
    const holding = probe.hold('initial', {});

    await probe.active;
    probe.interruptSent();
    probe.interruptAck();
    await holding;
    assert.throws(() => probe.observe(invalid));
    assert.throws(() => probe.continue());
  }

  const premature = new ControlProbe('fresh', () => {});

  premature.observe(init);
  assert.throws(() => premature.observe(result));
  assert.throws(() => premature.continue());
  const failed = await continued();

  failed.observe(call);
  failed.acknowledge('continuation', { marker: 'fresh' });
  failed.observe(receipt);
  assert.throws(() => failed.observe({ ...final, is_error: true }));
  assert.throws(() => failed.observe(final));
});

test('reusing a tool call from the initial operation fails even with fresh continuation marker', async () => {
  const probe = new ControlProbe('fresh', () => {});

  probe.observe(init);
  probe.observe({ ...call, uuid: 'old-assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ack-new', name: 'mcp__control__hold_active', input: {} }] } });
  const holding = probe.hold('initial', {});

  await probe.active;
  probe.interruptSent();
  probe.interruptAck();
  await holding;
  probe.observe(result);
  probe.continue();
  probe.acknowledge('continuation', { marker: 'fresh' });
  assert.throws(() => probe.observe(call));
  assert.throws(() => probe.observe(final));
});

test('initial orphan result cannot seed a reused continuation acknowledgement identity', async () => {
  const probe = new ControlProbe('fresh', () => {});

  probe.observe(init);
  // Review reproduction: result for unseen ack-new precedes any native call.
  assert.throws(() => probe.observe({ ...receipt, uuid: 'initial-result' }));
  await assert.rejects(probe.hold('initial', {}));
  assert.throws(() => probe.continue());
  assert.throws(() => probe.observe(call));
  assert.throws(() => probe.acknowledge('continuation', { marker: 'fresh' }));
  assert.throws(() => probe.observe(final));
});

test('initial matched result and duplicate result identities cannot be recycled into continuation', async () => {
  for (const duplicate of [false, true]) {
    const probe = new ControlProbe('fresh', () => {});

    probe.observe(init);
    probe.observe({ ...call, uuid: 'initial-call', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ack-new', name: 'mcp__control__hold_active', input: {} }] } });
    const holding = probe.hold('initial', {});

    await probe.active;
    probe.interruptSent();
    probe.interruptAck();
    await holding;
    probe.observe({ ...receipt, uuid: 'initial-result' });

    if (duplicate) {
      assert.throws(() => probe.observe({ ...receipt, uuid: 'another-result' }));
      assert.throws(() => probe.observe(result));
    } else {
      probe.observe(result);
      probe.continue();
      probe.acknowledge('continuation', { marker: 'fresh' });
      assert.throws(() => probe.observe(call));
    }

    assert.throws(() => probe.observe(final));
  }
});

test('native acknowledgement result before successful host receipt is never retroactively accepted', async () => {
  const probe = await continued();

  probe.observe(call);
  assert.throws(() => probe.observe(receipt));
  assert.throws(() => probe.acknowledge('continuation', { marker: 'fresh' }));
  assert.throws(() => probe.observe(receipt));
  assert.throws(() => probe.observe(final));
});

test('native response must match successful host acknowledgement: rejected, absent and ambiguous content fail', async () => {
  for (const content of ['rejected', 'accepted', 'accepted:old', undefined, [],
    [{ type: 'text', text: 'rejected' }], [{ type: 'text', text: 'accepted:fresh' }, { type: 'text', text: 'rejected' }],
    [{ type: 'text', text: 'accepted:fresh', unexpected: true }]]) {
    const probe = await continued();

    probe.observe(call);
    const response = probe.acknowledge('continuation', { marker: 'fresh' });

    assert.equal(response, 'accepted:fresh');
    assert.throws(() => probe.observe({ ...receipt, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ack-new', content }] } }));
    assert.throws(() => probe.observe(final));
  }
});

test('boundary re-init cannot precede input success or erase prior message/call identities', async () => {
  const unsent = await continued();

  assert.throws(() => unsent.observe({ ...init, uuid: 'boundary' }));
  assert.throws(() => unsent.continuationInputSent());

  for (const uuid of [undefined, '', ' ', 'first', 'not-a-uuid', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee\n',
    'aaaaaaaabbbb4ccc8dddeeeeeeeeeeee', '{aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee}', 42]) {
    const probe = await continued();

    probe.continuationInputSent();
    assert.throws(() => probe.observe({ ...init, uuid }));
    assert.throws(() => probe.observe(final));
  }

  const observedBeforeSend = await continued();

  observedBeforeSend.observe({ type: 'system', subtype: 'status', session_id: 'original', uuid: 'status' });
  assert.throws(() => observedBeforeSend.continuationInputSent());
  const retained = await continued();

  retained.continuationInputSent();
  retained.observe({ ...init, uuid: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' });
  assert.throws(() => retained.observe({ ...call, uuid: 'first' }));
  assert.throws(() => retained.observe(final));
  const dispatched = await continued();

  dispatched.continuationInputSent();
  dispatched.diagnostic('control-host-dispatch');
  assert.throws(() => dispatched.observe({ ...init, uuid: 'boundary' }));
});

test('re-init UUID identity is case-insensitive across every earlier native message kind', async () => {
  const priorUuid = 'abcdefab-1234-4567-89ab-abcdefabcdef';
  const freshUuid = 'fedcbafe-4321-4765-8abc-fedcbafedcba';

  for (const kind of ['init', 'status', 'assistant', 'user', 'result']) {
    for (const priorUpper of [false, true]) {
      const stages: string[] = [];
      const probe = new ControlProbe('fresh', stage => stages.push(stage));
      const uuid = priorUpper ? priorUuid.toUpperCase() : priorUuid;

      probe.observe({ ...init, uuid: kind === 'init' ? uuid : 'initial' });

      if (kind === 'status') probe.observe({ type: 'system', subtype: 'status', session_id: 'original', uuid });

      if (kind === 'assistant' || kind === 'user') probe.observe({ type: kind, session_id: 'original', parent_tool_use_id: null,
        uuid, message: { role: kind, content: [] } });

      const holding = probe.hold('initial', {});

      await probe.active;
      probe.interruptSent();
      probe.interruptAck();
      await holding;
      probe.observe({ ...result, uuid: kind === 'result' ? uuid : 'first' });
      probe.continue();
      probe.continuationInputSent();
      assert.throws(() => probe.observe({ ...init, uuid: priorUpper ? priorUuid : priorUuid.toUpperCase() }));
      assert.equal(stages.at(-1), 'control-reject-reinit-uuid', kind);
      assert.throws(() => probe.observe({ ...init, uuid: freshUuid }));
      assert.throws(() => probe.observe(final));
    }
  }

  for (const uuid of [freshUuid, freshUuid.toUpperCase()]) {
    const probe = await continued();

    probe.continuationInputSent();
    probe.observe({ ...init, uuid });
    probe.observe(call);
    probe.acknowledge('continuation', { marker: 'fresh' });
    probe.observe(receipt);
    assert.equal(probe.observe(final), 'qualified');
  }
});

test('new IPC stages reconstruct labels only, never payloads or identities', () => {
  for (const stage of ['active', 'interrupt-sent', 'interrupt-ack', 'terminal', 'continued', 'fresh-ack', 'qualified']) {
    assert.deepEqual(safeDiagnostic({ stage, marker: 'secret', session_id: 'private', result: 'private' }), { stage });
  }

  assert.equal(safeDiagnostic({ stage: 'arbitrary-model-text' }), undefined);
});
