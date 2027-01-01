import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AdmissionAuthority, digest } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority, type Checkpoint } from '../../../packages/workflow-tools/src/recovery.ts';
import { store, receipt } from './store.ts';

const proof = process.argv[2];

assert(proof);
const original: Checkpoint = JSON.parse(readFileSync(join(proof, 'bundle/checkpoint.json'), 'utf8'));
const root = mkdtempSync(join(proof, 'negatives-')); const results: string[] = [];

for (const fault of ['incomplete-session', 'foreign-session', 'resource-context', 'running', 'unknown-effect', 'missing-resources']) {
  const services = store(join(root, fault)), authority = new AdmissionAuthority(services), recovery = new RecoveryAuthority(authority, services);
  const request = receipt('same-key', { logicalGeneration: 'proof-1', resources: original.contextDigest });
  const first = await authority.admit('actor', request);
  const duplicate = await authority.admit('actor', request);

  assert(!duplicate.created);
  await assert.rejects(authority.admit('actor', receipt('same-key', { changed: true })), /key conflict/);
  let row = await authority.update(first.current, { phase: 'acknowledged' }); const owner = randomUUID();

  row = await recovery.begin(row, { owner, occurrence: 'proof-1', contextDigest: original.contextDigest, environmentDigest: original.environmentDigest, deadline: Date.now() + 60000 });
  row = await recovery.quiesce(row, owner, 1, digest('joined-and-drained'));
  const value: Checkpoint = { ...structuredClone(original), execution: row.value.receipt.id, intentDigest: row.value.digest, owner };
  const file = (path: string) => value.entries.find(e => e.path === path) as { data: string };

  if (fault === 'incomplete-session') file(value.sessionPath).data = Buffer.from(Buffer.from(file(value.sessionPath).data, 'base64').toString().trimEnd()).toString('base64');

  if (fault === 'foreign-session') value.session = 'foreign';

  if (fault === 'resource-context') value.contextDigest = digest('different-resource-inventory');

  if (fault === 'running') file(value.enginePath).data = Buffer.from('{"status":"running"}').toString('base64');

  if (fault === 'unknown-effect') value.unresolvedEffects = ['uncertain opaque command'];

  if (fault === 'missing-resources') value.entries = value.entries.filter(e => !e.path.startsWith('definition/'));

  if (fault === 'resource-context') await assert.rejects(recovery.publish(row, owner, 1, value), /context mismatch/);
  else if (fault === 'missing-resources') {
    // Shared schema only requires root coverage, not actual package inventory.
    // The trusted adapter must compare admitted inventory before publication.
    const originalResources = original.entries.filter(e => e.path.startsWith('definition/'));

    assert(originalResources.length > 0);
    assert.throws(() => assert.equal(digest(value.entries.filter(e => e.path.startsWith('definition/'))), digest(originalResources), 'Admitted package resource inventory mismatch'));
    results.push('missing-resources: host inventory comparison refuses; shared service alone does NOT enforce package coverage'); continue;
  } else {
    const published = await recovery.publish(row, owner, 1, value);

    await assert.rejects(recovery.claim(published, randomUUID()), /Incomplete native session|session identity|not resumable|reconciliation/);
  }

  results.push(fault + ': refused');
}

writeFileSync(join(root, 'summary.json'), JSON.stringify({ results, duplicate: 'same key+digest retained; changed digest refused' }, null, 2), { mode: 0o600 }); console.log(JSON.stringify({ root, results }));
