import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { policies, resolvePolicies, reviewInput, sourceVectorDigest } from '../src/contracts.ts';
import { CapabilityError, definitions, invoke, type Invocation } from '../src/definitions.ts';
import { createPiTools } from '../src/pi.ts';
import { createMcpServer } from '../src/mcp.ts';
import { call } from '../src/cli.ts';

const sha = 'a'.repeat(40), other = 'b'.repeat(40);
const definition = { repository: 'owner/deployment', commit: sha, path: 'agent-workflows/review.yml' };
const descriptor = { id: 'review', title: 'Cross-repository review', definition,
  inputSchema: z.toJSONSchema(reviewInput), outputSchema: { type: 'object' },
  capabilities: ['execute-tests'], effects: 'read', qualification: ['fixture-only'] };

test('official SDK stdio initialization, discovery and calls work without stdout contamination', { timeout: 5000 }, async () => {
  const child = spawn(process.execPath, ['--experimental-strip-types', new URL('./stdio-fixture.ts', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  let buffer = '', stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      try { const result = JSON.parse(line); pending.get(result.id)?.resolve(result); pending.delete(result.id); }
      catch { for (const item of pending.values()) item.reject(new Error('Non-protocol stdout: ' + line)); }
    }
  });
  child.on('error', error => { for (const item of pending.values()) item.reject(error); });
  child.on('exit', code => { for (const item of pending.values()) item.reject(new Error(`Server exited ${code}: ${stderr}`)); });
  const request = (id: number, method: string, params: object) => new Promise<any>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const initialized = await request(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
    assert.equal(initialized.result.serverInfo.name, 'alohak-workflows');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    assert.equal((await request(2, 'tools/list', {})).result.tools[0].name, 'workflow_list');
    assert.deepEqual((await request(3, 'tools/call', { name: 'workflow_list', arguments: { workspace: 'fixture' } })).result.structuredContent, { workflows: [] });
  } finally {
    child.kill('SIGTERM');
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
  }
});
function context(overrides: Partial<Invocation> = {}): Invocation {
  return { actor: 'actor-a', callId: 'call-a', signal: new AbortController().signal,
    async authorize(_tool, input) { if (input.workspace !== 'workspace-a') throw new CapabilityError('Workspace denied'); },
    services: { async workflow_list() { return { workflows: [descriptor] }; } }, ...overrides };
}
async function rpc(method: string, params: object, bound = context()) {
  const handler = createMcpHandler(() => createMcpServer(async (id, signal) => ({ ...bound, callId: id, signal }), ['workflow_list']),
    { legacy: 'stateless', responseMode: 'auto', keepAliveMs: 0 });
  try {
    const response = await handler.fetch(new Request('https://fixture.test/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
    assert.equal(response.status, 200, await response.clone().text());
    const text = await response.text();
    const payload = response.headers.get('content-type')?.startsWith('text/event-stream')
      ? text.split('\n').find(line => line.startsWith('data: '))!.slice(6) : text;
    return JSON.parse(payload);
  } finally { await handler.close(); }
}

test('official MCP, direct Pi and CLI share flat schemas and exact results', { timeout: 3000 }, async () => {
  const pi = createPiTools(async (callId, signal) => context({ callId, signal }), ['workflow_list']);
  try {
    const input = { workspace: 'workspace-a' };
    const expected = await call(context(), 'workflow_list', input);
    assert.deepEqual((await pi.tools[0].execute('pi-a', input)).structuredContent, expected);
    assert.deepEqual((await rpc('tools/call', { name: 'workflow_list', arguments: input })).result.structuredContent, expected);
    const tool = (await rpc('tools/list', {})).result.tools[0];
    assert.deepEqual(tool.inputSchema, pi.tools[0].parameters);
    assert.deepEqual(tool.outputSchema, pi.tools[0].outputSchema);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(tool.inputSchema.properties.workspace);
    assert.equal(tool.inputSchema.properties.arg0, undefined);
  } finally { pi.dispose(); }
});

test('discovery exposure distinguishes legacy JSON Schema and loaded native required inputs', async () => {
  const { loadDeployment } = await import('../src/deployment.ts');
  const nativeText = `schema_version: '1.0'
workflow: {id: native-required, name: Native required, version: '1'}
inputs: {message: {type: string, required: true}}
outputs: {reply: {value: '{{ inputs.message }}'}}
requires: [shell]
steps: []
`;
  const nativePath = 'native/workflow.yml';
  const loaded = await loadDeployment({ deployment: { ...definition, path: 'catalog.json' }, runtime: definition,
    sources: [], supportedCapabilities: [] }, {
    async read({ maxBytes, ...request }) { void maxBytes; return { ...request, type: 'file', text: request.path === 'catalog.json' ? JSON.stringify([{ path: nativePath }]) : nativeText }; },
    async list({ maxEntries, ...request }) { void maxEntries; return { ...request, entries: [{ path: nativePath, type: 'blob', mode: '100644' }] }; },
  });
  const native = loaded.workflows[0].descriptor;
  const bound = context({ services: {
    async workflow_list() { return { workflows: [descriptor, native] }; },
    async workflow_describe() { return native; },
    async workflow_read() { return { definition: native, files: [] }; },
  } });
  const listed = await call(bound, 'workflow_list', { workspace: 'workspace-a' });
  const workflows = listed.workflows as Record<string, any>[];
  assert.equal(workflows[0].interfaceEncoding, 'json-schema', 'missing encoding normalizes legacy metadata');
  assert.deepEqual(workflows[0].inputSchema, descriptor.inputSchema);
  assert.equal(workflows[1].interfaceEncoding, 'spec-kit-native');
  assert.deepEqual(workflows[1].inputSchema, { message: { type: 'string', required: true } });
  assert.equal(workflows[1].effects, 'workflow-owned');
  assert.deepEqual(workflows[1].capabilities, []);
  assert.equal((await call(bound, 'workflow_describe', { workspace: 'workspace-a', workflow: 'native-required' })).interfaceEncoding, 'spec-kit-native');
  assert.equal(((await call(bound, 'workflow_read', { workspace: 'workspace-a', workflow: 'native-required' })).definition as Record<string, unknown>).interfaceEncoding, 'spec-kit-native');
  const exposed = (await rpc('tools/call', { name: 'workflow_list', arguments: { workspace: 'workspace-a' } }, bound)).result.structuredContent.workflows;
  assert.deepEqual(exposed, workflows);
  const tool = (await rpc('tools/list', {}, bound)).result.tools[0];
  assert.deepEqual(tool.outputSchema.properties.workflows.items.properties.interfaceEncoding.enum, ['json-schema', 'spec-kit-native']);
  for (const value of [undefined, 'json-schema']) {
    const legacy = context({ services: { async workflow_describe() { return { ...descriptor, ...(value ? { interfaceEncoding: value } : {}) }; } } });
    assert.equal((await call(legacy, 'workflow_describe', { workspace: 'workspace-a', workflow: 'review' })).interfaceEncoding, 'json-schema');
  }
  await assert.rejects(call(context({ services: { async workflow_describe() { return { ...native, interfaceEncoding: 'unknown' }; } } }),
    'workflow_describe', { workspace: 'workspace-a', workflow: 'native-required' }));
});

test('host authorization and strict inputs reject scope escalation before services', async () => {
  let calls = 0;
  const bound = context({ services: { async workflow_list() { calls++; return { workflows: [] }; } } });
  for (const raw of [{ workspace: 'workspace-b' }, { workspace: 'workspace-a', actor: 'admin' },
    { workspace: 'workspace-a', capabilities: ['write'] }, { arg0: { workspace: 'workspace-a' } }]) {
    await assert.rejects(invoke(bound, 'workflow_list', raw));
  }
  assert.equal(calls, 0);
});

test('separate invocation collectors cannot leak actor or workspace during overlapping calls', async () => {
  const make = (actor: string, workspace: string) => context({ actor,
    async authorize(_tool, input) { assert.equal(input.workspace, workspace); },
    services: { async workflow_list(_input, invocation) { await Promise.resolve(); return { workflows: [{ ...descriptor, title: invocation.actor }] }; } } });
  const [a, b] = await Promise.all([
    invoke(make('a', 'workspace-a'), 'workflow_list', { workspace: 'workspace-a' }),
    invoke(make('b', 'workspace-b'), 'workflow_list', { workspace: 'workspace-b' }),
  ]) as { workflows: { title: string }[] }[];
  assert.equal(a.workflows[0].title, 'a'); assert.equal(b.workflows[0].title, 'b');
});

test('cross-repo source vectors have stable order-independent identity including dependency context', async () => {
  const vector = [
    { repo: 'api', repository: 'owner/api', base: sha, commit: other },
    { repo: 'consumer', repository: 'owner/consumer', base: sha, commit: other },
  ];
  const digest = await sourceVectorDigest('workspace-a', vector);
  assert.equal(digest, await sourceVectorDigest('workspace-a', [...vector].reverse()));
  assert.notEqual(digest, await sourceVectorDigest('workspace-b', vector));
  assert.notEqual(digest, await sourceVectorDigest('workspace-a', [...vector, { repo: 'dependency', repository: 'owner/dependency', commit: sha }]));
  await assert.rejects(sourceVectorDigest('workspace-a', [vector[0], vector[0]]));
  assert.equal(reviewInput.safeParse({ task: 'Review both', changes: vector.map(item => ({ repo: item.repo, base: item.base, head: item.commit })) }).success, true);
  assert.equal(reviewInput.safeParse({ task: 'Review both', changes: [{ repo: 'api', base: sha, head: other }, { repo: 'api', base: sha, head: other }] }).success, false);
});

test('submitted defaults are explicit normalization and publication remains configurable', () => {
  assert.deepEqual(policies.parse({}), { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' });
  assert.deepEqual(resolvePolicies({ standaloneResult: 'authored', workflowPublication: 'pull-request' }, { workflowPublication: 'automatic' }),
    { standaloneResult: 'authored', onboardingStorage: 'configured-store', workflowPublication: 'automatic' });
  assert.throws(() => resolvePolicies({ workflowPublication: 'implicit' } as never));
});

test('workflow file-bundle edits require versions, unique paths and bounded relative resources', async () => {
  let writes = 0;
  const bound = context({ services: { async workflow_write() { writes++; return {}; } } });
  const file = { path: 'workflows/review.yml', expected: null, text: 'schema_version: 1.0' };
  for (const files of [[file, file], [{ ...file, path: '../outside.yml' }], [{ ...file, path: '.GIT/config' }],
    [{ path: file.path, text: file.text }]]) {
    await assert.rejects(invoke(bound, 'workflow_write', { workspace: 'workspace-a', repo: 'deployment', files }));
  }
  assert.equal(writes, 0);
});

test('Pi revocation propagates abort and never-replay effects preserve completed receipts', async () => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const value = { workspace: 'workspace-a', workspaceRef: 'ws-fixture', storage: 'private-store', created: true };
  const pi = createPiTools(async (callId, signal) => context({ callId, signal, services: {
    async workspace_onboard(_input, invocation) {
      started();
      await new Promise<void>(resolve => invocation.signal.addEventListener('abort', () => resolve(), { once: true }));
      return value; // completed effect retains its receipt after client cancellation
    },
  } }), ['workspace_onboard']);
  assert.equal(pi.tools[0].replay, 'never');
  const pending = pi.tools[0].execute('onboard', { workspace: 'workspace-a', key: 'onboard', profile: 'default', repositories: [{ member: 'api', repository: 'owner/api', ref: 'refs/heads/main' }] });
  await ready; pi.dispose();
  assert.deepEqual((await pending).structuredContent, value);
});

test('internal service failures are redacted and invalid results fail validation', async () => {
  const pi = createPiTools(async () => context({ services: { async workflow_list() { throw new Error('secret fixture token'); } } }), ['workflow_list']);
  try {
    const result = await pi.tools[0].execute('error', { workspace: 'workspace-a' });
    assert.equal(result.isError, true); assert.ok(!JSON.stringify(result).includes('secret fixture token'));
    await assert.rejects(invoke(context({ services: { async workflow_list() { return { workflows: [], extra: 'hidden' }; } } }), 'workflow_list', { workspace: 'workspace-a' }));
  } finally { pi.dispose(); }
  assert.equal(new Set(definitions.map(definition => definition.name)).size, definitions.length);
});
