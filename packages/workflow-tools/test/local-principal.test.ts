import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdmissionAuthority, decodeRecord, encodeRecord, digest, type Versioned } from '../src/admission.ts';
import { workflowServices, runnerAdmission } from '../src/workflow-services.ts';
import { invoke } from '../src/definitions.ts';
import { receipt } from '../src/contracts.ts';

test('distinct local principal reuses canonical intent/CAS runner without fabricated GitHub identity', async () => {
  const rows = new Map<string, Versioned>(); let dispatches = 0, generation = 0;
  const authority = new AdmissionAuthority({ async read(id) { return structuredClone(rows.get(id) ?? null); },
    async replace(id, expected, value) { if ((rows.get(id)?.version ?? null) !== expected) return null;

      const row = { version: String(++generation), value: decodeRecord(encodeRecord(value)) };

      rows.set(id, row);

      return structuredClone(row); } });
  const hostId = '11111111-1111-4111-8111-111111111111', actor = `local:${hostId}`;
  const pin = { repository: 'test/runtime', commit: 'a'.repeat(40), path: 'workflow.yml' };
  const services = workflowServices(authority, {
    async principal() { return { kind: 'local-host', hostId, workspace: 'test', repository: pin.repository, sourceEffects: [], policyDigest: digest('fixture') }; },
    async catalog() { return []; }, async evidence() { return {}; }, async dispatch() { dispatches++; },
    async resolve(intent) { return { intent, runtime: pin, definition: pin, sources: [], policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } }; },
  });
  const context = { actor, callId: 'fixture', signal: new AbortController().signal, services, async authorize() {} };
  const input = { workspace: 'test', workflow: 'development', key: 'same', input: {} };
  const results = await Promise.all(Array.from({ length: 8 }, async () => receipt.parse(await invoke(context, 'workflow_run', input))));

  assert.equal(new Set(results.map(row => row.id)).size, 1); assert.equal(dispatches, 1);
  await assert.rejects(invoke({ ...context, actor: 'github:123' }, 'workflow_status', { id: results[0].id }), /local host/);
  await assert.rejects(invoke(context, 'workflow_run', { ...input, workspace: 'foreign' }), /local host/);
  const binding = { actor, hostId, execution: results[0].id, workspace: 'test', runtime: pin,
    provider: { repository: pin.repository, runId: 'fixture', attempt: 1 }, occurrence: 'development',
    contextDigest: digest('context'), environmentDigest: digest('env'), deadline: 10000 };
  const claims = await Promise.all([runnerAdmission(authority, binding, () => 1000).claim(), runnerAdmission(authority, binding, () => 1000).claim()]);

  assert.equal(claims.filter(row => row.admitted).length, 1);
  assert.equal(rows.get(results[0].id)!.value.launch!.kind, 'local-host');
  assert.equal(rows.get(results[0].id)!.value.launch!.installationId, undefined);
  await assert.rejects(runnerAdmission(authority, { ...binding, installationId: 1 }, () => 1000).claim(), /binding/);
});
