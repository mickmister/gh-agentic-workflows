import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AdmissionAuthority, digest } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../../packages/workflow-tools/src/recovery.ts';
import { store, receipt } from './store.ts';
import { exerciseDrain } from './drain.ts';
import { publicationProperties, narrowingProperties } from './publication.ts';
import { bounded } from './bounded.ts';

const [proof, parent] = process.argv.slice(2);

assert(proof && parent);
const output = mkdtempSync(join(parent, 'publication-')), results = [];

for (const early of [false, true]) {
  const root = join(output, early ? 'early-publication' : 'positive');

  mkdirSync(root);
  const services = store(join(root, 'services')), authority = new AdmissionAuthority(services), recovery = new RecoveryAuthority(authority, services);
  const inventory = JSON.parse(readFileSync(join(proof, 'admitted-inventory.json'), 'utf8'));
  let pre = (await authority.admit('local-runner', receipt('flow', { logicalGeneration: 'proof-1', resources: digest(inventory), sourceVector: inventory.sourceVector }))).current;

  pre = await authority.update(pre, { phase: 'acknowledged' }); const owner = randomUUID();

  pre = await recovery.begin(pre, { owner, occurrence: 'proof-1', contextDigest: digest(inventory), environmentDigest: digest('offline-publication'), deadline: Date.now() + 600000 });
  // Explicit fresh synthetic generation: retained native entries, rebound only for
  // this deterministic host fault fixture, never a historical native-run claim.
  const checkpoint = JSON.parse(readFileSync(join(proof, 'bundle/checkpoint.json'), 'utf8'));

  Object.assign(checkpoint, { execution: pre.value.receipt.id, intentDigest: pre.value.digest, owner, fence: 1, contextDigest: pre.value.recovery!.contextDigest, environmentDigest: pre.value.recovery!.environmentDigest });
  const host: any[] = []; const event = (name: string) => host.push({ event: name, sequence: host.length, execution: pre.value.receipt.id, owner, fence: 1 });
  const processResult = await bounded(process.execPath, ['-e', 'process.stdout.write("offline writer settled\\n")'], { ms: 2000, bytes: 10000 });

  assert.equal(processResult.code, 0); event('process-close');
  let quiesced: any, published: any, stoppedPayload: any, readback: any;

  const publish = async (drain: any[]) => {
    stoppedPayload = { processClosed: processResult.code === 0, drain, run: 'offline-retained-native-fixture', status: 'paused' };
    quiesced = await recovery.quiesce(pre, owner, 1, digest(stoppedPayload)); event('quiesced');
    published = await recovery.publish(quiesced, owner, 1, checkpoint); event('published');
    readback = await services.readCheckpoint(checkpoint.execution, digest(checkpoint)); event('readback');
  };

  const drained = await exerciseDrain(root, pre, owner, 1, 'drain-evidence.json', { names: ['proof_read', 'proof_old_only'], observe: event, whileWaiting: early ? async () => { await publish([{ event: 'deliberately-bypassed-drain' }]); } : undefined });

  if (!early) await publish(drained);

  const attempts = await Promise.allSettled([recovery.claim(published, randomUUID()), new RecoveryAuthority(new AdmissionAuthority(services), services).claim(published, randomUUID())]);
  const claims = attempts.map(c => c.status === 'fulfilled' ? { status: c.status, before: published, current: c.value.current } : { status: c.status, before: published, reason: String(c.reason) });
  const winner = (claims.find(c => c.status === 'fulfilled') as any).current;
  let stale = '';

  try { await recovery.assertActive(checkpoint.execution, owner, 1); } catch (e) { stale = String(e); }

  await exerciseDrain(root, winner, winner.value.recovery!.owner, 2, 'fresh-drain-evidence.json', { names: ['proof_read'], removed: 'proof_old_only' });
  const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'));
  const evidence = { processResult, pre, quiesced, published, checkpoint, readback, stoppedPayload, claims, winner, host, hostDigest: digest(host), drain: read('drain-evidence.json'), freshDrain: read('fresh-drain-evidence.json'), stale };

  narrowingProperties(evidence.drain, evidence.freshDrain, winner, stale);

  if (early) assert.throws(() => publicationProperties(evidence), (e: any) => e instanceof assert.AssertionError && e.message.includes('CheckpointAfterJoinAndDrain'));
  else {
    publicationProperties(evidence);
    // Observer-input regressions are explicitly separate from the ACTUAL
    // early publication implementation fault exercised above.
    const faults: [string, (e: any) => void][] = [
      ['foreign-drain', e => { e.drain.execution = '0'.repeat(64); }],
      ['stoppedEvidence', e => { e.published.value.recovery.stoppedEvidence = '0'.repeat(64); }],
      ['drain-digest', e => { e.drain.evidenceDigest = '0'.repeat(64); }],
      ['checkpoint-hash', e => { e.published.value.recovery.checkpoint = '0'.repeat(64); }],
      ['claim-version', e => { e.claims[0].before = { ...e.claims[0].before, version: 'wrong' }; }],
    ];

    for (const [name, mutate] of faults) {
      const faulty = structuredClone(evidence);

      mutate(faulty);
      assert.throws(() => publicationProperties(faulty), (e: any) => e instanceof assert.AssertionError && e.message.includes('CheckpointAfterJoinAndDrain'), name);
    }

    const unreduced = structuredClone(evidence.freshDrain);

    unreduced.capabilities = [...evidence.drain.capabilities];
    assert.throws(() => narrowingProperties(evidence.drain, unreduced, winner, stale), /StrictAuthorityReduction/);
    const leaked = structuredClone(evidence.freshDrain);

    leaked.handlerEntries.push({ name: 'proof_old_only' });
    assert.throws(() => narrowingProperties(evidence.drain, leaked, winner, stale), /StrictAuthorityReduction/);
  }

  // Even if stoppedEvidence were fabricated to match a later completed drain,
  // the independently retained host ordering must still reject actual bypass.
  if (early) {
    const orderOnly = structuredClone(evidence);

    orderOnly.stoppedPayload.drain = orderOnly.drain.events;
    for (const row of [orderOnly.quiesced, orderOnly.published]) row.value.recovery.stoppedEvidence = digest(orderOnly.stoppedPayload);
    orderOnly.winner.value.recovery.stoppedEvidence = digest(orderOnly.stoppedPayload);

    for (const claim of orderOnly.claims) {
      claim.before = orderOnly.published;

      if (claim.status === 'fulfilled') claim.current = orderOnly.winner;
    }

    assert.throws(() => publicationProperties(orderOnly), /CheckpointAfterJoinAndDrain: host order/);
  }

  writeFileSync(join(root, 'evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
  results.push({ early, detected: early, property: 'CheckpointAfterJoinAndDrain', strictReduction: true, root });
}

writeFileSync(join(output, 'summary.json'), JSON.stringify({ output, results }, null, 2), { mode: 0o600 }); console.log(JSON.stringify({ output, results }));
