import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeText } from '@tanstack/ai/testing';
import { EventType } from '@tanstack/ai';
import { createHarnessHost, type HarnessRunContext } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { createToolBridgeCore, getToolBridgeProvisioner } from '@tanstack/ai-sandbox';
import { boundBridge, endpointConfig, QualificationBoundary, qualificationRole } from './qualification.js';
import { toolIdentity } from './diagnostics.js';

// Real Harness admission/config/middleware + simulated native adapter/MCP, no model.
test('real Harness turn binds operation.id to middleware and MCP context, resumes native session', async () => {
  const host = createHarnessHost({ persistence: memoryPersistence() });
  const boundary = new QualificationBoundary('author', 'fixture-file-only-marker');
  const adapter = fakeText();
  const base = adapter.chatStream.bind(adapter);
  const ids: string[] = [];
  const resumes: unknown[] = [];
  let phase: 'main' | 'resume' = 'main';
  let tools: Parameters<typeof createToolBridgeCore>[0] = [];

  adapter.chatStream = async function* (options) {
    // Installed AI intentionally reproduced: adapter sees no runtime context.
    assert.equal(options.context, undefined);
    ids.push(options.runId!);
    resumes.push(options.modelOptions?.sessionId);
    yield { type: 'CUSTOM', name: 'opencode.session-id', value: { sessionId: 'simulated-native-session' }, timestamp: Date.now() };
    // Exact installed OpenCode translate.ts representation: no tool name on
    // RESULT, error state only on failures; content and IDs must stay private.
    const privateId = 'SYNTHETIC_TOOL_PRIVATE_ID';
    const content = 'SYNTHETIC_TOOL_PRIVATE_PAYLOAD';

    if (phase === 'main') {
      yield { type: 'TOOL_CALL_START', toolCallId: privateId, toolCallName: 'read', timestamp: Date.now() };
      yield { type: EventType.TOOL_CALL_RESULT, toolCallId: privateId, messageId: privateId, content, timestamp: Date.now() };
      yield { type: 'TOOL_CALL_START', toolCallId: privateId + '-bridge', toolCallName: 'tanstack_submit_author', timestamp: Date.now() };
      yield { type: EventType.TOOL_CALL_RESULT, toolCallId: privateId + '-bridge', messageId: privateId, content,
        state: 'output-error', timestamp: Date.now() };
      yield { type: 'TOOL_CALL_START', toolCallId: privateId + '-unknown', toolCallName: content, timestamp: Date.now() };
      yield { type: EventType.TOOL_CALL_RESULT, toolCallId: privateId + '-unknown', messageId: privateId, content,
        state: 'output-error', timestamp: Date.now() };

      // translate.ts synthesizeUnresolvedResults(): emitted on normal finish
      // and exception paths, with no state. Neither can count as success.
      for (const [suffix, name] of [['-interrupted-read', 'read'], ['-interrupted-submit', 'tanstack_submit_author'], ['-interrupted-unknown', content]] as const) {
        yield { type: 'TOOL_CALL_START', toolCallId: privateId + suffix, toolCallName: name, timestamp: Date.now() };
        yield { type: EventType.TOOL_CALL_RESULT, toolCallId: privateId + suffix, messageId: privateId,
          model: 'fixture-model', timestamp: Date.now(), content: JSON.stringify({ status: 'interrupted' }) };
      }

      yield { type: EventType.TOOL_CALL_RESULT, toolCallId: privateId + '-indeterminate', messageId: privateId,
        content, state: { synthetic: true }, timestamp: Date.now() };
      // Unresolved main call must not supply identity to the resume operation.
      yield { type: 'TOOL_CALL_START', toolCallId: privateId + '-stale', toolCallName: 'read', timestamp: Date.now() };
    } else {
      yield { type: EventType.TOOL_CALL_RESULT, toolCallId: privateId + '-stale', messageId: privateId, content,
        state: 'output-error', timestamp: Date.now() };
      yield { type: EventType.TOOL_CALL_RESULT, toolCallId: privateId + '-unmatched', messageId: privateId, content, timestamp: Date.now() };
    }

    const provisioner = getToolBridgeProvisioner(options.capabilities!);
    const bridge = await provisioner.provision(tools, { provider: 'fixture', threadId: options.threadId! });
    const core = cores.at(-1)!;
    const invalid = await core.callTool('submit_author', { phase, marker: 'wrong' });

    assert.equal(invalid.isError, true);
    const result = await core.callTool('submit_author', { phase, marker: 'fixture-file-only-marker' });

    assert.notEqual(result.isError, true);
    await bridge.close();
    yield* base(options);
  };

  adapter.setResponses([{ text: 'done' }, { text: 'done' }]);
  const cores: ReturnType<typeof createToolBridgeCore>[] = [];
  const binding = boundBridge({ provision: async (registered, options) => {
    const context = options.context as HarnessRunContext;

    assert.equal(context.run.runId, ids.at(-1));
    cores.push(createToolBridgeCore(registered, options));

    return { name: 'tanstack', url: 'http://unused.invalid', token: 'fabricated', close: async () => {} };
  } });
  const native = qualificationRole(boundary, [], adapter);
  const harness = { ...native, middleware: [binding] };

  tools = [...harness.tools!];

  try {
    const session = await host.open(harness, { threadId: 'simulated-thread' });
    const first = session.send('main');

    boundary.begin(first.id, 'main');
    await first;
    boundary.finish(first.id, first.status() === 'completed');
    phase = 'resume';
    const second = session.send('resume');

    boundary.begin(second.id, 'resume');
    await second;
    boundary.finish(second.id, second.status() === 'completed');
    assert.deepEqual(ids, [first.id, second.id]);
    assert.deepEqual(resumes, [undefined, 'simulated-native-session']);
    assert.deepEqual(boundary.receipts.map(receipt => receipt.operationId), ids);
    assert.equal(boundary.events.filter(event => event.kind === 'reject-marker').length, 2);
    assert.equal(boundary.events.filter(event => event.kind === 'bridge-execute').length, 4);
    assert.deepEqual(boundary.events.filter(event => event.kind.startsWith('tool-result')).map(event => [event.operationId, event.kind, event.tool]), [
      [first.id, 'tool-result-success', 'read'],
      [first.id, 'tool-result-error', 'submit_author'],
      [first.id, 'tool-result-error', 'unknown'],
      [first.id, 'tool-result-interrupted', 'read'],
      [first.id, 'tool-result-interrupted', 'submit_author'],
      [first.id, 'tool-result-interrupted', 'unknown'],
      [first.id, 'tool-result-indeterminate', 'unknown'],
      [second.id, 'tool-result-error', 'unknown'],
      [second.id, 'tool-result-success', 'unknown'],
    ]);
    assert.equal(boundary.events.filter(event => event.kind === 'tool-result-success').length, 2);
    assert.ok(!/SYNTHETIC_TOOL_PRIVATE|\{"status"/.test(JSON.stringify(boundary.events)));
  } finally {
    await host.close();
  }
});

test('diagnostics reject unknown identities and never retain hostile strings or IDs', () => {
  const hostile = 'private-model-text-and-token';
  const boundary = new QualificationBoundary('author', 'expected');

  assert.equal(toolIdentity(hostile), 'unknown');
  assert.equal(toolIdentity('tanstack_submit_author'), 'submit_author');
  assert.equal(toolIdentity('tanstack_submit_author ' + hostile), 'unknown');
  boundary.begin('host-operation', 'main');
  boundary.observe('host-operation', 'known-native');
  assert.throws(() => boundary.accept(hostile, 'author', hostile, { marker: hostile, phase: 'main' }));
  assert.throws(() => boundary.accept('host-operation', 'author', 'submit_author', { unexpected: hostile }));
  boundary.record(hostile, 'failed');
  const evidence = JSON.stringify(boundary.events);

  assert.ok(!evidence.includes(hostile));
  assert.ok(evidence.includes('reject-operation'));
  assert.ok(evidence.includes('reject-schema'));
});

test('endpoint normalizes full chat-completions URL and permissions permit only skill read and exact bridged tools', () => {
  const config = endpointConfig({ INFERENCE_BASE_URL: 'https://example.invalid/v1/chat/completions/', INFERENCE_API_KEY: 'fabricated' });

  assert.equal(config.provider.qualification.options.baseURL, 'https://example.invalid/v1');
  assert.equal(config.permission['*'], 'deny');
  assert.equal(config.permission.read['*'], 'deny');
  assert.equal(config.permission.read['/workspace/AGENTS.md'], 'allow');
  assert.equal(config.permission.tanstack_submit_author, 'allow');
  assert.ok(!('tanstack_*' in config.permission));
});
