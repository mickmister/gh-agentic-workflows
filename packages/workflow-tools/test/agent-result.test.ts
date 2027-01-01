import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentResult } from '../src/agent-result.ts';
import { invoke, type Invocation } from '../src/definitions.ts';
import { createPiTools } from '../src/pi.ts';

const binding = { invocation: 'invocation', session: 'exact-session', occurrence: 'loop/2/custom-role', contextDigest: 'context', schemaDigest: 'schema' };

const validate = (payload: any) => { assert(['accept', 'reject'].includes(payload.verdict) && typeof payload.finding === 'string', 'Expected verdict and string finding'); };

test('result service preserves rejection, binds context, serializes conflicts and survives lost acknowledgement', async () => {
  let saved: any, writes = 0;
  const store = { read: async () => saved, write: async (record: any) => { writes++; saved = structuredClone(record);

      throw Error('ack lost'); } };
  const service = new AgentResult(binding, store, validate, new AbortController().signal);

  await assert.rejects(service.submit({ key: 'primary', payload: { verdict: 'reject', finding: {} } }), /Expected verdict/);
  assert.equal(writes, 0);
  const input = { key: 'primary', payload: { verdict: 'reject', finding: 'Actual defect' } };

  await assert.rejects(service.submit(input), /ack lost/);
  assert(service.effectsDenied);
  const restored = new AgentResult(binding, store, validate, new AbortController().signal);
  const [a, b] = await Promise.all([restored.submit(input), restored.submit({ key: 'primary', payload: { finding: 'Actual defect', verdict: 'reject' } })]);

  assert.deepEqual(a, b); assert.equal(writes, 1);
  assert.equal((await restored.read())?.payload && saved.payload.verdict, 'reject');
  await assert.rejects(restored.submit({ key: 'primary', payload: { verdict: 'accept', finding: '' } }), /different intent/);
  await assert.rejects(new AgentResult({ ...binding, contextDigest: 'changed' }, store, validate, new AbortController().signal).read(), /binding conflict/);
  saved.receipt.id = 'corrupt';
  await assert.rejects(restored.read(), /Corrupt/);
});

test('failed persistence cannot grant a receipt; cancellation and non-JSON payloads cannot submit', async () => {
  const controller = new AbortController(); let writes = 0;
  const service = new AgentResult(binding, { read: async () => undefined, write: async () => { writes++; } }, validate, controller.signal);

  await assert.rejects(service.submit({ key: 'primary', payload: { verdict: 'reject', finding: 'defect' } }), /not verified/);
  assert(service.effectsDenied);
  await assert.rejects(service.submit({ key: 'primary', payload: { verdict: 'reject', finding: 'defect', bad: undefined } }), /JSON/);
  controller.abort(Error('deadline'));
  await assert.rejects(service.submit({ key: 'primary', payload: { verdict: 'reject', finding: 'defect' } }), /deadline/);
  assert.equal(writes, 1);
});

test('Devframe and direct Pi invoke the same registered result service without caller-selected authority', async () => {
  let saved: any;
  const signal = new AbortController().signal;
  const result = new AgentResult(binding, { read: async () => saved, write: async record => { saved = structuredClone(record); } }, validate, signal);
  const context: Invocation = { actor: 'registered-worker', callId: 'call', signal,
    authorize: async tool => { assert.equal(tool, 'agent_result_submit'); },
    services: { agent_result_submit: input => result.submit(input) } };
  const input = { key: 'primary', payload: { verdict: 'reject', finding: 'Defect' } };
  const expected = await invoke(context, 'agent_result_submit', input);
  const pi = createPiTools(async () => context, ['agent_result_submit']);

  try {
    assert.deepEqual((await pi.tools[0].execute('repeat', input)).structuredContent, expected);
    assert.equal((await pi.tools[0].execute('forged', { ...input, session: 'other' })).isError, true);
    assert.equal(saved.binding.session, binding.session);
  } finally { pi.dispose(); }
});

test('asynchronous workflow validation must finish before any receipt can be persisted', async () => {
  let writes = 0;
  const service = new AgentResult(binding, { read: async () => undefined, write: async () => { writes++; } },
    async () => { await Promise.resolve();

      throw Error('findings must be string[]'); }, new AbortController().signal);

  await assert.rejects(service.submit({ key: 'primary', payload: { findings: [{}] } }), /findings must be string/);
  assert.equal(writes, 0); assert.equal(service.effectsDenied, false);
});
