import assert from 'node:assert/strict';
import { test as nodeTest } from 'node:test';
import { Agent, runToolCall, type AgentTool, type AgentToolCall } from '@earendil-works/pi-agent-core';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { definitions, CapabilityError, invoke, type Invocation, type ToolName } from '../src/definitions.ts';
import { createPiTools } from '../src/pi.ts';
import { createMcpServer } from '../src/mcp.ts';
import { resolvePolicies } from '../src/contracts.ts';

// Registration is fire-and-forget; node:test owns failures and completion.
const test = (title: string, fn: () => void | Promise<void>) => { void nodeTest(title, { timeout: 5000 }, fn); };

const sha = 'a'.repeat(40), head = 'b'.repeat(40);
const intent = { workspace: 'workspace-a', key: 'review-a', workflow: 'review', input: { task: 'Review both repositories', changes: [{ repo: 'api', base: sha, head }] } };
const pin = { repository: 'owner/deployment', commit: sha, path: 'workflows/review.yml' };
const resolved = { intent, runtime: { ...pin, repository: 'owner/runtime' }, definition: pin,
  sources: [{ repo: 'api', repository: 'owner/api', base: sha, commit: head }], policies: resolvePolicies({}) };
const receipt = { id: 'execution-a', workspace: 'workspace-a', state: 'queued', resolved };
function binding(services: Invocation['services'], signal = new AbortController().signal): Invocation {
  return { actor: 'fixture-actor', callId: 'fixture-call', signal, services,
    async authorize(_tool, input) {
      if (input.workspace !== undefined && input.workspace !== 'workspace-a') throw new CapabilityError('Workspace denied');
      if (input.id !== undefined && input.id !== 'execution-a') throw new CapabilityError('Execution denied');
    } };
}
async function rpc(bound: Invocation, method: string, params: object, allowed: readonly ToolName[]) {
  const handler = createMcpHandler(() => createMcpServer(async (callId, signal) => ({ ...bound, callId, signal: AbortSignal.any([bound.signal, signal]) }), allowed),
    { legacy: 'stateless', responseMode: 'auto', keepAliveMs: 0 });
  try {
    const response = await handler.fetch(new Request('https://fixture.test/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
    assert.equal(response.status, 200);
    const text = await response.text();
    return JSON.parse(response.headers.get('content-type')?.startsWith('text/event-stream')
      ? text.split('\n').find(line => line.startsWith('data: '))!.slice(6) : text);
  } finally { await handler.close(); }
}

test('all advertised tool schemas match across official MCP and direct Pi', async () => {
  const allowed = definitions.map(definition => definition.name);
  const context = binding({});
  const pi = createPiTools(async () => context, allowed);
  try {
    const discovered = (await rpc(context, 'tools/list', {}, allowed)).result.tools;
    assert.equal(discovered.length, definitions.length);
    for (const native of discovered) {
      const direct = pi.tools.find(tool => tool.name === native.name)!;
      assert.deepEqual(native.inputSchema, direct.parameters, native.name);
      assert.deepEqual(native.outputSchema, direct.outputSchema, native.name);
      assert.equal(native.inputSchema.additionalProperties, false, native.name);
      assert.equal(native.annotations.readOnlyHint, direct.replay === 'safe', native.name);
    }
  } finally { pi.dispose(); }
});

test('the actual pinned Pi registration and tool-call path preserves success and error semantics without inference', async () => {
  let calls = 0;
  const context = binding({ async workflow_list() { calls++; return { workflows: [] }; } });
  const pi = createPiTools(async (callId, signal) => ({ ...context, callId, signal }), ['workflow_list']);
  const tools: AgentTool[] = pi.tools; // Compile-time witness against Pi 1.5.2.
  const agent = new Agent({ initialState: { tools }, streamFn() { throw new Error('Inference must not run'); } });
  try {
    for (const [args, error] of [[{ workspace: 'workspace-a' }, false], [{ workspace: 'workspace-b' }, true], [{ workspace: 'workspace-a', actor: 'admin' }, true]] as const) {
      const toolCall: AgentToolCall = { type: 'toolCall', id: 'pi-contract', name: 'workflow_list', arguments: args };
      const assistantMessage = { role: 'assistant' as const, api: 'openai-completions' as const, provider: 'fixture', model: 'fixture',
        content: [toolCall], stopReason: 'toolUse' as const, timestamp: 0,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      const outcome = await runToolCall(toolCall, { tools: agent.state.tools, assistantMessage,
        context: { messages: [], tools: agent.state.tools } });
      assert.equal(outcome.isError, error);
      if (!error) assert.deepEqual(outcome.result.structuredContent, { workflows: [] });
    }
    assert.equal(calls, 1);
  } finally { pi.dispose(); }
});

test('validate and receipt-returning invocation paths reject ambiguous source vectors across adapters', async () => {
  const ambiguous = { ...resolved, sources: [resolved.sources[0], { ...resolved.sources[0], commit: sha }] };
  for (const tool of ['workflow_validate', 'workflow_run'] as const) {
    const context = binding({ async [tool]() { return tool === 'workflow_validate' ? { valid: true, resolved: ambiguous } : { ...receipt, resolved: ambiguous }; } });
    await assert.rejects(invoke(context, tool, intent));
    const pi = createPiTools(async () => context, [tool]);
    try { assert.equal((await pi.tools[0].execute('ambiguous', intent)).isError, true); }
    finally { pi.dispose(); }
    const result = await rpc(context, 'tools/call', { name: tool, arguments: intent }, [tool]);
    assert.equal(result.result.isError, true);
  }
});

test('valid lifecycle receipts preserve exact runtime, definition and source pins across adapters', async () => {
  const context = binding({ async workflow_run() { return receipt; } });
  assert.deepEqual(await invoke(context, 'workflow_run', intent), receipt);
  const pi = createPiTools(async () => context, ['workflow_run']);
  try { assert.deepEqual((await pi.tools[0].execute('run', intent)).structuredContent, receipt); }
  finally { pi.dispose(); }
  assert.deepEqual((await rpc(context, 'tools/call', { name: 'workflow_run', arguments: intent }, ['workflow_run'])).result.structuredContent, receipt);
});

test('MCP rejects unauthorized scopes and malformed receipt outputs with error status', async () => {
  let calls = 0;
  const context = binding({ async workflow_run() { calls++; return { ...receipt, state: 'invented-success' }; } });
  const denied = await rpc(context, 'tools/call', { name: 'workflow_run', arguments: { ...intent, workspace: 'workspace-b' } }, ['workflow_run']);
  assert.equal(denied.result.isError, true); assert.equal(calls, 0);
  const malformed = await rpc(context, 'tools/call', { name: 'workflow_run', arguments: intent }, ['workflow_run']);
  assert.equal(malformed.result.isError, true); assert.equal(calls, 1);
});

test('MCP host-lifetime abort reaches an in-flight service and preserves a completed effect receipt', async () => {
  const controller = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const context = binding({ async workflow_run(_input, invocation) {
    started();
    await new Promise<void>(resolve => invocation.signal.addEventListener('abort', () => resolve(), { once: true }));
    return receipt;
  } }, controller.signal);
  const pending = rpc(context, 'tools/call', { name: 'workflow_run', arguments: intent }, ['workflow_run']);
  await ready; controller.abort();
  assert.deepEqual((await pending).result.structuredContent, receipt);
});

test('an already aborted MCP host does not authorize or execute a service', async () => {
  const controller = new AbortController(); controller.abort();
  let calls = 0;
  const context = binding({ async workflow_run() { calls++; return receipt; } }, controller.signal);
  const result = await rpc(context, 'tools/call', { name: 'workflow_run', arguments: intent }, ['workflow_run']);
  assert.equal(result.result.isError, true); assert.equal(calls, 0);
});
