import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { store } from './store.ts';
import { verifiedClaim } from './restore-check.ts';
import { captureInventory } from './inventory.ts';

const [proof, parent] = process.argv.slice(2);

assert(proof && parent);
const output = mkdtempSync(join(parent, 'claim-'));
const checkpoint = JSON.parse(readFileSync(join(proof, 'bundle/checkpoint.json'), 'utf8'));
const admitted = JSON.parse(readFileSync(join(proof, 'admitted-inventory.json'), 'utf8'));
const results = [];

for (const fault of ['inventory-substitution', 'source-vector', 'missing', 'changed', 'extra', 'nested-capture', 'settled-session', 'resumable-engine', 'workspace-engine', 'no-termination', 'positive']) {
  const root = join(output, fault);

  mkdirSync(root);

  for (const entry of checkpoint.entries.filter((e: any) => ['workspace', 'native', 'engine', 'definition', 'runtime'].includes(e.path.split('/')[0]))) {
    const path = join(root, entry.path);

    if (entry.kind === 'directory') mkdirSync(path, { recursive: true }); else writeFileSync(path, Buffer.from(entry.data, 'base64'));
  }

  for (const name of ['', 'packages/workflow-tools']) symlinkSync(join(proof, 'runtime', name, 'node_modules'), join(root, 'runtime', name, 'node_modules'));
  cpSync(join(proof, 'bundle/services'), join(root, 'services'), { recursive: true });
  let inventory = structuredClone(admitted);
  const resource = join(root, 'definition/packages/turn/prompts/planner.md');

  if (fault === 'missing') rmSync(resource);

  if (fault === 'changed') writeFileSync(resource, 'changed');

  if (fault === 'extra' || fault === 'inventory-substitution') writeFileSync(join(root, 'definition/unadmitted'), 'extra');

  if (fault === 'nested-capture') {
    mkdirSync(join(root, 'definition/.test-state'));
    writeFileSync(join(root, 'definition/.test-state/unadmitted'), 'extra resource bytes');
  }

  if (fault === 'inventory-substitution') inventory = captureInventory(root);

  if (fault === 'source-vector') inventory.sourceVector[0].commit = '0'.repeat(40);

  if (fault === 'settled-session') {
    // Real independently settled session, not an incomplete/syntactically bad fixture.
    const summary = JSON.parse(readFileSync(join(proof, 'summary.json'), 'utf8'));

    writeFileSync(join(root, checkpoint.sessionPath), readFileSync(summary.dispatch[2].sessionPath));
  }

  if (fault === 'resumable-engine' || fault === 'workspace-engine') {
    const engineEntry = fault === 'resumable-engine' ? checkpoint.enginePath : checkpoint.entries.find((e: any) => e.path.startsWith('workspace/.specify/workflows/runs/') && e.path.endsWith('/state.json')).path;
    const path = join(root, engineEntry), engine = JSON.parse(readFileSync(path, 'utf8'));

    engine.status = 'failed'; writeFileSync(path, JSON.stringify(engine));
  }

  const services = store(join(root, 'services')), before = (await services.read(checkpoint.execution))!;
  const recordPath = join(root, 'services', checkpoint.execution + '.json'), bytes = readFileSync(recordPath);
  let error = '', success = false;

  try { await verifiedClaim(root, inventory, join(root, 'services'), before, randomUUID(), fault === 'no-termination' ? undefined as any : { processClosed: true, liveDescendants: 0, cleanupDeadlineExceeded: false }, () => before.value.recovery!.observedAt + 1); success = true; }
  catch (e) { error = String(e); }

  if (fault === 'positive') assert(success, error);
  else { assert(!success, fault); assert(readFileSync(recordPath).equals(bytes), 'Refusal must leave exact record bytes unchanged'); assert.match(error, /AdmissionBinding|SelectedCheckpoint|AdmittedClosure|UnsupportedContainment/);

    if (fault === 'nested-capture') assert.match(error, /AdmittedClosure/); }

  results.push({ fault, success, error: error.slice(0, 300), before, after: await services.read(checkpoint.execution), recordBytesUnchanged: readFileSync(recordPath).equals(bytes), offlineClock: before.value.recovery!.observedAt + 1 });
}

writeFileSync(join(output, 'summary.json'), JSON.stringify({ output, results }, null, 2), { mode: 0o600 }); console.log(JSON.stringify({ output, results: results.map(({ fault, success, error }) => ({ fault, success, error })) }));
