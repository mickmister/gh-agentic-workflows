import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AdmissionAuthority } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../../packages/workflow-tools/src/recovery.ts';
import { store } from './store.ts';

const proof = process.argv[2];

assert(proof);
const root = mkdtempSync(join(proof, 'fault-store-')), checkpoint = JSON.parse(readFileSync(join(proof, 'bundle/checkpoint.json'), 'utf8'));
const results: any[] = [];

for (const mutation of [false, true]) {
  const path = join(root, mutation ? 'ordinary-put' : 'cas');

  cpSync(join(proof, 'bundle/services'), path, { recursive: true });
  const backend = store(path), original = backend.replace.bind(backend);

  if (mutation) {
    // Deliberate broken backend: discard caller's expected version and overwrite
    // latest value. This simulates ordinary last-writer-wins PUT, NOT real CAS.
    let chain = Promise.resolve();

    backend.replace = (id, expected, value) => {
      const result = chain.then(async () => original(id, (await backend.read(id))?.version ?? null, value));

      chain = result.then(() => {});

      return result;
    };
  }

  const authority = new AdmissionAuthority(backend), recovery = new RecoveryAuthority(authority, backend);
  const before = (await backend.read(checkpoint.execution))!;
  const claims = await Promise.allSettled([recovery.claim(before, randomUUID()), new RecoveryAuthority(new AdmissionAuthority(backend), backend).claim(before, randomUUID())]);
  const observe = () => assert.equal(claims.filter(row => row.status === 'fulfilled').length, 1, 'OneClaimWinner');

  if (mutation) assert.throws(observe, (error: any) => error instanceof assert.AssertionError && error.message.includes('OneClaimWinner'));
  else observe();

  results.push({ mutation, claims: claims.map(c => c.status === 'fulfilled' ? { status: c.status, current: c.value.current } : { status: c.status, reason: String(c.reason) }), intendedProperty: 'OneClaimWinner', detected: mutation });
}

writeFileSync(join(root, 'summary.json'), JSON.stringify({ root, results }, null, 2), { mode: 0o600 }); console.log(JSON.stringify({ root, baselineWinners: 1, mutatedWinners: 2, intendedFailure: 'OneClaimWinner' }));
