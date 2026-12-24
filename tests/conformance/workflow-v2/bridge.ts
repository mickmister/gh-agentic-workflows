// Narrow independent-property bridge; NOT full native trace refinement.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha } from './inventory.ts';
import { observations, properties } from './observe.ts';

const [proof, models, offlinePublicationPath, outputPath] = process.argv.slice(2);

assert(proof && models && offlinePublicationPath && outputPath, 'Explicit final publication evidence and private output path required');
const modelDir = join(dirname(fileURLToPath(import.meta.url)), '../qrspi-fizzbee');
const checked = JSON.parse(readFileSync(join(models, 'selected-summary.json'), 'utf8'));

assert.deepEqual(checked.checker, JSON.parse(readFileSync(join(modelDir, 'checker.lock.json'), 'utf8')));
for (const row of checked.results) assert.equal(row.modelSha256, sha(readFileSync(join(modelDir, 'LocalRecovery.fizz'))));
const positive = checked.results.find((row: any) => row.name === 'local-recovery');

assert.equal(positive.actual, 'pass');
const graph = readFileSync(join(models, 'local-recovery/graph/graph.dot'), 'utf8');

assert.equal(sha(graph), positive.graphSha256, 'QualifiedGraphBytes');
const states = [...graph.matchAll(/State: (\{[^\n]*\})/g)].map(m => JSON.parse(m[1].replaceAll('\\"', '"')));
// Read actual pre/post conditional records, both claim outcomes, raw captures,
// retained invocation receipt, duplicate-after-fence evidence and tool events.
const raw = observations(proof, offlinePublicationPath), actual = properties(raw);
const witnesses = states.filter(s => s.fence === actual.fence && s.readback && s.joined && s.drained && s.denied_attempt && s.logical_generation === actual.generation && Number(s.winners[0]) + Number(s.winners[1]) === actual.winners);

assert(witnesses.length > 0, 'IndependentReachability');
const mutations: [string, (value: typeof raw) => void][] = [
  ['OneClaimWinner', value => { value.claim.claims[1] = { status: 'fulfilled' }; }],
  ['StaleAuthorityDenied', value => { value.claim.staleRefusal = ''; }],
  ['CheckpointAfterJoinAndDrain', value => { value.drain.events = value.drain.events.filter((e: any) => e.event !== 'waiting-observed'); }],
  ['StableLogicalGeneration', value => { value.duplicate.after.value.receipt.result = { fabricated: true }; }],
];

for (const [property, mutate] of mutations) {
  const faulty = structuredClone(raw);

  mutate(faulty);
  assert.throws(() => properties(faulty), (error: any) => error instanceof assert.AssertionError && error.message.includes(property), 'Mutation must fail intended named property');
}

const expected = { 'local-recovery-early-publish': 'CheckpointAfterJoinAndDrain', 'local-recovery-ordinary-put': 'OneClaimWinner', 'local-recovery-generation': 'StableLogicalGeneration', 'local-recovery-stale-writer': 'StaleAuthorityDenied' };

for (const [name, property] of Object.entries(expected)) { const row = checked.results.find((r: any) => r.name === name);

  assert.equal(row.actual, 'expected-counterexample'); assert.equal(row.expected, property); }

const result = { scopedProperties: Object.values(expected), independentReachableWitnesses: witnesses.length, observerInputMutations: mutations.map(([property]) => property), graphSha256: sha(graph), scope: 'raw bounded implementation observations satisfy independent model properties; controlled evidence faults rejected; NOT causal trace refinement or distributed exactly-once' };

writeFileSync(outputPath, JSON.stringify(result, null, 2), { mode: 0o600 }); console.log(JSON.stringify(result));
