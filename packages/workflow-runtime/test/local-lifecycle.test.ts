import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdmissionAuthority, encodeRecord, decodeRecord, digest, type Versioned } from '../../workflow-tools/src/admission.ts';
import { retainHostFact, evidenceObservation, requireAdmissionBudget, bounded } from '../src/local-lifecycle.ts';

test('bootstrap failure and independent retention uncertainty survive authority restart; no replay or delivery rollback', async () => {
  const rows = new Map<string, Versioned>(); let writes = 0, fail = false;
  const records = { async read(id: string) { return structuredClone(rows.get(id) ?? null); },
    async replace(id: string, expected: string | null, value: Versioned['value']) {
      if (fail) throw Error('authority unavailable');

      if ((rows.get(id)?.version ?? null) !== expected) return null;

      const row = { version: String(++writes), value: decodeRecord(encodeRecord(value)) };

      rows.set(id, row);

      return structuredClone(row);
    } };
  const authority = new AdmissionAuthority(records), pin = { repository: 'test/runtime', commit: 'a'.repeat(40), path: 'workflow.yml' };
  const intent = { workspace: 'test', workflow: 'development', key: 'stable', input: {} }, actor = 'local:11111111-1111-4111-8111-111111111111';
  const id = digest(['test', actor, intent.key]);
  const admitted = await authority.admit(actor, { id, workspace: 'test', state: 'dispatching', resolved: { intent, runtime: pin, definition: pin, sources: [],
    policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } } });

  await authority.update(admitted.current, { phase: 'attempted' });
  const fact = { stage: 'unresolved' as const, execution: 'not-started' as const, retention: 'unknown' as const, observedAt: 1, objects: 0, bytes: 0, reason: 'Bootstrap failed' };

  await retainHostFact(authority, id, fact, new AbortController().signal);
  const restarted = new AdmissionAuthority(records);

  assert.deepEqual(evidenceObservation((await restarted.records.read(id))!.value), fact);
  assert.equal((await restarted.records.read(id))!.value.phase, 'attempted');
  const current = (await restarted.records.read(id))!;
  const completed = await restarted.update(current, { receipt: { ...current.value.receipt, state: 'completed', result: { delivery: { state: 'delivered', key: 'stable', repository: 'test/source', branch: 'main', candidate: 'b'.repeat(40), base: 'c'.repeat(40) } } } });
  const partial = { ...fact, observedAt: 2, execution: 'settled' as const, retention: 'partial' as const, objects: 1, bytes: 30000000 };

  await retainHostFact(restarted, id, partial, new AbortController().signal);
  assert.deepEqual((await restarted.records.read(id))!.value.receipt, completed.value.receipt);

  for (const bytes of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(retainHostFact(restarted, id, { ...partial, observedAt: 3, bytes }, new AbortController().signal));
  }

  fail = true;
  await assert.rejects(retainHostFact(restarted, id, { ...partial, observedAt: 3 }, new AbortController().signal), /unavailable/);
  assert.equal(evidenceObservation((await records.read(id))!.value).retention, 'partial');
  assert.equal(evidenceObservation({ ...completed.value, hostLifecycle: undefined }).retention, 'unknown');
});
test('late admission fails before reservation and hung operation is uncertainty, not drainage', async () => {
  let reservations = 0;

  const admit = (now: number) => { requireAdmissionBudget([new Date(10000), new Date(9000)], now, 4000); reservations++; };

  admit(1000); assert.throws(() => admit(5000), /insufficient/); assert.equal(reservations, 1);
  let finished = false; const controller = new AbortController();
  const work = new Promise<void>(() => {}).then(() => { finished = true; });
  const wait = bounded(work, controller.signal);

  controller.abort(Error('drain deadline'));
  await assert.rejects(wait, /deadline/); assert.equal(finished, false);
});
