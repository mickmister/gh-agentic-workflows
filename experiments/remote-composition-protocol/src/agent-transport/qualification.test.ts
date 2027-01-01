import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createToolBridgeCore } from '@tanstack/ai-sandbox';
import { QualificationBoundary, endpointConfig, qualificationRole } from './qualification.js';

// Use the actual native role tool through the installed MCP dispatch core, not a
// second implementation of tool parsing or a text-to-submission fake.
test('MCP dispatch delivers typed call payload with host role/operation and rejects final-text substitutes', async () => {
  const boundary = new QualificationBoundary('author', 'ALPHA');
  const role = qualificationRole(boundary, []);
  const bridge = createToolBridgeCore([...(role.tools ?? [])], {
    threadId: 'author-thread', context: { run: { runId: 'op-1' } },
  });

  assert.deepEqual(bridge.listTools().map(tool => tool.name), ['submit_author']);
  boundary.begin('op-1', 'main');
  boundary.observe('op-1', 'native-1');
  const invalid = await bridge.callTool('submit_author', { phase: 'main', marker: 'ALPHA', role: 'auditor' });

  assert.equal(invalid.isError, true);
  assert.equal(boundary.receipts.length, 0);
  const accepted = await bridge.callTool('submit_author', { phase: 'main', marker: 'ALPHA' });

  assert.notEqual(accepted.isError, true);
  assert.deepEqual(boundary.receipts, [{ phase: 'main', marker: 'ALPHA', role: 'author', operationId: 'op-1', sessionId: 'native-1', tool: 'submit_author' }]);
  const duplicate = await bridge.callTool('submit_author', { phase: 'main', marker: 'ALPHA' });

  assert.equal(duplicate.isError, true);
  boundary.finish('op-1', true);
  boundary.begin('op-2', 'resume');
  boundary.observe('op-2', 'native-1');
  // A completed assistant text response without execute() is not a receipt.
  assert.throws(() => boundary.finish('op-2', true), /Missing completed/);
});

test('original session survives failed turn; stale operations, replacement and wrong config cannot submit', async () => {
  const boundary = new QualificationBoundary('auditor', 'BETA');

  assert.throws(() => boundary.begin('early', 'resume'), /Original session/);
  boundary.begin('op-1', 'main');
  assert.throws(() => boundary.accept('op-1', 'auditor', 'submit_auditor', { phase: 'main', marker: 'BETA' }), /binding/);
  boundary.observe('op-1', 'original');
  assert.throws(() => boundary.finish('op-1', false), /Missing completed/);
  boundary.begin('op-2', 'resume');
  assert.throws(() => boundary.begin('concurrent', 'main'), /already active/);
  assert.throws(() => boundary.observe('op-2', 'replacement'), /Original session/);
  boundary.observe('op-2', 'original');

  for (const [id, role, tool, marker] of [
    ['op-1', 'auditor', 'submit_auditor', 'BETA'],
    ['op-2', 'author', 'submit_auditor', 'BETA'],
    ['op-2', 'auditor', 'submit_author', 'BETA'],
    ['op-2', 'auditor', 'submit_auditor', 'ALPHA'],
  ]) assert.throws(() => boundary.accept(id, role, tool, { phase: 'resume', marker }), /binding/);

  boundary.accept('op-2', 'auditor', 'submit_auditor', { phase: 'resume', marker: 'BETA' });
  boundary.finish('op-2', true);
  assert.deepEqual(boundary.events.filter(event => event.operationId === 'op-2').map(event => event.kind), ['admitted', 'native-session', 'bridge-execute', 'reject-operation', 'bridge-execute', 'reject-role-tool', 'bridge-execute', 'reject-role-tool', 'bridge-execute', 'reject-marker', 'bridge-execute', 'typed-tool-receipt', 'completed']);
  assert.equal(boundary.sessionId, 'original');
});

test('two native role surfaces differ and endpoint config never serializes auth bytes or admits fallback', () => {
  const author = qualificationRole(new QualificationBoundary('author', 'ALPHA'), []);
  const auditor = qualificationRole(new QualificationBoundary('auditor', 'BETA'), []);

  assert.notDeepEqual(author.tools?.map(tool => tool.name), auditor.tools?.map(tool => tool.name));
  const env = { INFERENCE_BASE_URL: 'https://inference.invalid/v1', INFERENCE_API_KEY: 'fake-private-key', CF_ACCESS_CLIENT_ID: 'fake-id', CF_ACCESS_CLIENT_SECRET: 'fake-secret', OPENAI_API_KEY: 'ambient-not-allowed' };
  const config = endpointConfig(env);
  const serialized = JSON.stringify(config);

  for (const forbidden of ['fake-private-key', 'fake-id', 'fake-secret', 'ambient-not-allowed']) assert.ok(!serialized.includes(forbidden));

  assert.deepEqual(config.enabled_providers, ['qualification']);
  assert.equal(config.provider.qualification.options.apiKey, '{env:INFERENCE_API_KEY}');
  assert.throws(() => endpointConfig({ ...env, CF_ACCESS_CLIENT_SECRET: undefined }), /paired/);
  assert.throws(() => endpointConfig({ ...env, INFERENCE_API_KEY: '' }), /required/);
  assert.throws(() => endpointConfig({ ...env, INFERENCE_BASE_URL: 'https://user:pass@inference.invalid/v1' }), /Invalid/);
});
