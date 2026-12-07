import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdmissionAuthority, decodeRecord, encodeRecord, type ConditionalRecords, type Versioned } from '../src/admission.ts';
import { createRuntimeServices, type LifecycleBinding } from '../src/runtime-services.ts';
import { invoke, type Invocation } from '../src/definitions.ts';
import { policies } from '../src/contracts.ts';
import { callWithContext } from '../src/cli.ts';
import { createPiTools } from '../src/pi.ts';

function fixture() {
  const rows = new Map<string, Versioned>(); let version = 0;
  const records: ConditionalRecords = {
    async read(id) { return structuredClone(rows.get(id) ?? null); },
    async replace(id, expected, value) {
      if ((rows.get(id)?.version ?? null) !== expected) return null;
      const row = { value: decodeRecord(encodeRecord(value)), version: String(++version) };
      rows.set(id, row); return structuredClone(row);
    },
  };
  let launches = 0, cancels = 0, lost = false, confirmed = false, retrySafe = false;
  const pin = { repository: 'owner/runtime', commit: 'a'.repeat(40), path: 'release.json' };
  const description = { id: 'demo', title: 'Demo', definition: { ...pin, commit: 'b'.repeat(40), path: 'demo/workflow.yml' },
    inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, capabilities: [], effects: 'read' as const, qualification: [] };
  const binding: LifecycleBinding = {
    authority: new AdmissionAuthority(records),
    async authorize(actor, workspace) { if (actor !== 'alice' || workspace !== 'demo') throw new Error('Denied'); },
    async catalog() { return [description]; },
    async resolve(input) { return { intent: input, runtime: pin, definition: description.definition,
      sources: [{ repo: 'source', repository: 'owner/source', commit: 'c'.repeat(40), base: 'd'.repeat(40) }], policies: policies.parse({}) }; },
    provider: {
      async launch() { launches++; if (lost) throw new Error('Lost ack'); },
      async observe() { return { state: confirmed ? 'canceled' : 'running', provider: { repository: 'owner/execution', runId: '42', attempt: 1 } }; },
      async cancel() { cancels++; throw new Error('Interrupted delivery'); },
      async cancellation() { return confirmed ? 'confirmed' : retrySafe ? 'retry-safe' : 'uncertain'; },
    },
  };
  const context = (actor = 'alice'): Invocation => ({ actor, callId: 'fixture', signal: new AbortController().signal,
    authorize: async () => {}, services: createRuntimeServices(binding) });
  const input = { workspace: 'demo', key: 'stable', workflow: 'demo', input: {} };
  return { binding, records, context, input, rows, launches: () => launches, cancels: () => cancels,
    lose: () => { lost = true; }, confirm: () => { confirmed = true; }, retry: () => { retrySafe = true; } };
}
test('independent clients race through shared CAS, same intent stable and changed intent conflicts', async () => {
  const f = fixture();
  const values = await Promise.all(Array.from({ length: 12 }, () => invoke(f.context(), 'workflow_run', f.input)));
  assert.equal(new Set(values.map(value => value.id)).size, 1); assert.equal(f.launches(), 1);
  await assert.rejects(invoke(f.context(), 'workflow_run', { ...f.input, input: { changed: true } }), /conflict/);
  const value: any = await invoke(f.context(), 'workflow_status', { id: values[0].id });
  assert.equal(value.resolved.runtime.commit, 'a'.repeat(40)); assert.equal(value.resolved.definition.commit, 'b'.repeat(40));
  assert.equal(value.resolved.sources[0].commit, 'c'.repeat(40)); assert.equal(value.provider.runId, '42');
  await assert.rejects(invoke(f.context('mallory'), 'workflow_status', { id: value.id }), /authorized/);
});
test('lost launch acknowledgement is read-only reconciliation; cancellation intent and delivery are separate', async () => {
  const f = fixture(); f.lose();
  const first: any = await invoke(f.context(), 'workflow_run', f.input); assert.equal(first.state, 'uncertain');
  await invoke(f.context(), 'workflow_run', f.input); assert.equal(f.launches(), 1);
  await invoke(f.context(), 'workflow_cancel', { id: first.id });
  await invoke(f.context(), 'workflow_cancel', { id: first.id }); assert.equal(f.cancels(), 1);
  assert.equal(f.rows.get(first.id)?.value.cancellationRequested, true);
  f.retry(); await invoke(f.context(), 'workflow_cancel', { id: first.id }); assert.equal(f.cancels(), 2);
  f.confirm(); await invoke(f.context(), 'workflow_cancel', { id: first.id });
  assert.equal(f.rows.get(first.id)?.value.cancellationDelivery, 'confirmed');
});
test('wait bounds an uncooperative observation without canceling or persisting late state', async () => {
  const f = fixture(); const run: any = await invoke(f.context(), 'workflow_run', f.input);
  f.binding.provider.observe = async () => new Promise(() => {});
  const value: any = await invoke(f.context(), 'workflow_wait', { id: run.id, timeoutSeconds: 0.01 });
  assert.equal(value.outcome, 'timeout'); assert.equal(f.cancels(), 0);
});
test('CLI and Pi use the same bound definitions; unsupported continuation is explicit', async () => {
  const f = fixture(), factory = async () => f.context();
  const cli = await callWithContext(factory, 'call', new AbortController().signal, 'workflow_list', { workspace: 'demo' });
  const pi = createPiTools(factory, ['workflow_list']);
  const output = await pi.tools[0].execute('call', { workspace: 'demo' });
  assert.deepEqual(output.structuredContent, cli); pi.dispose();
  const run: any = await invoke(f.context(), 'workflow_run', f.input);
  await assert.rejects(invoke(f.context(), 'workflow_continue', { id: run.id, response: 'immutable:1' }), /unavailable/);
  const calls: string[] = [];
  f.binding.continuation = {
    async validateResponse(_, locator) { calls.push('validate'); return { locator, revision: 'immutable-revision', digest: 'e'.repeat(64) }; },
    async prepareRepair() { calls.push('authorize'); return { invocation: 'fresh', resultIdentity: 'new-result', retainedState: 'retained', provenance: 'previous-verdict' }; },
    async continueAuthorized(row) { calls.push('continue'); return row.receipt; },
  };
  await invoke(f.context(), 'workflow_continue', { id: run.id, response: 'immutable:1' });
  assert.deepEqual(calls, ['validate', 'authorize', 'continue']);
});
test('corrupt records fail closed before provider effects', async () => {
  const f = fixture(); const run: any = await invoke(f.context(), 'workflow_run', f.input);
  f.rows.get(run.id)!.value.digest = 'f'.repeat(64);
  await assert.rejects(invoke(f.context(), 'workflow_cancel', { id: run.id }), /identity/);
  assert.equal(f.cancels(), 0);
});

test('official MCP handler invokes the real shared lifecycle and retains the same CLI handle', async () => {
  const { createMcpHandler } = await import('@modelcontextprotocol/server');
  const { createMcpServer } = await import('../src/mcp.ts');
  const f = fixture();
  const handler = createMcpHandler(() => createMcpServer(async () => f.context(), ['workflow_run']),
    { legacy: 'stateless', responseMode: 'auto', keepAliveMs: 0 });
  try {
    const response = await handler.fetch(new Request('https://fixture.test/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'workflow_run', arguments: f.input } }) }));
    const text = await response.text();
    const result = JSON.parse(response.headers.get('content-type')?.startsWith('text/event-stream')
      ? text.split('\n').find(line => line.startsWith('data: '))!.slice(6) : text).result;
    assert.equal(result.isError, undefined);
    const cli = await callWithContext(async () => f.context(), 'call', new AbortController().signal, 'workflow_run', f.input);
    assert.equal(result.structuredContent.id, cli.id); assert.equal(f.launches(), 1);
  } finally { await handler.close(); }
});

test('successful launch acknowledgement survives caller cancellation during the effect', async () => {
  const f = fixture(), controller = new AbortController();
  f.binding.provider.launch = async () => { controller.abort(); };
  const context = { ...f.context(), signal: controller.signal };
  const result: any = await invoke(context, 'workflow_run', f.input);
  assert.equal(result.state, 'queued');
  assert.equal(f.rows.get(result.id)?.value.phase, 'acknowledged');
});
