import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { InferenceRetryGate, retryPolicy } from '../../../packages/workflow-runtime/src/inference-retry.ts';
import { readRetryState, writeRetryState, retryStateFile } from '../../../packages/workflow-runtime/src/inference-retry-state.ts';
import { bounded } from './bounded.ts';
import { store } from './store.ts';
import { digest } from '../../../packages/workflow-tools/src/admission.ts';

const [proof, parent] = process.argv.slice(2);

assert(proof && parent);
const root = mkdtempSync(join(parent, 'retry-')), results = [];
const env: NodeJS.ProcessEnv = { ...process.env, INFERENCE_BASE_URL: 'http://127.0.0.1:1', INFERENCE_API_KEY: 'offline-no-request', WORKFLOW_MODEL: 'gpt-6-astra' };
const scope = createHash('sha256').update(JSON.stringify([env.INFERENCE_BASE_URL, env.WORKFLOW_MODEL, env.INFERENCE_API_KEY, env.CF_ACCESS_CLIENT_ID, env.CF_ACCESS_CLIENT_SECRET])).digest('hex');

for (const fault of ['positive', 'missing', 'corrupt', 'exhausted']) {
  const dir = join(root, fault), old = join(dir, 'home-old'), oldPi = join(old, 'pi');

  mkdirSync(oldPi, { recursive: true, mode: 0o700 });
  const gate = new InferenceRetryGate(retryPolicy(), async () => {}, () => Date.now() - (fault === 'exhausted' ? 700000 : 20000), () => 0);

  await gate.failed('503: deterministic service consumption'); await writeRetryState(oldPi, scope, gate.snapshot());
  const before = (await readRetryState(oldPi, scope))!;
  // Immutable retained environment entries use service-authored bytes only.
  const file = retryStateFile(oldPi, scope);
  // Deliberately synthetic private checkpoint: reuse qualified native entries,
  // replace only this fixture's environment with service-written retry bytes.
  const checkpoint = JSON.parse(readFileSync(join(proof, 'bundle/checkpoint.json'), 'utf8'));

  checkpoint.entries = checkpoint.entries.filter((e: any) => !e.path.startsWith('environment/'));
  checkpoint.entries.push({ kind: 'directory', path: 'environment/pi', mode: 0o700 }, { kind: 'file', path: 'environment/pi/' + file.split('/').at(-1), mode: 0o600, data: readFileSync(file).toString('base64') });
  const objects = store(join(dir, 'objects'));

  await objects.writeCheckpoint(checkpoint);
  const selected = digest(checkpoint);

  rmSync(old, { recursive: true }); assert(!existsSync(old));
  const fresh = join(dir, 'home-fresh'), pi = join(fresh, 'pi');

  mkdirSync(pi, { recursive: true, mode: 0o700 });
  const retainedCheckpoint = await objects.readCheckpoint(checkpoint.execution, selected);

  assert(retainedCheckpoint && digest(retainedCheckpoint) === selected);
  const retained = retainedCheckpoint.entries.filter(e => e.kind === 'file' && e.path.startsWith('environment/'));

  for (const entry of retained) { assert(entry.kind === 'file'); writeFileSync(join(fresh, entry.path.slice('environment/'.length)), Buffer.from(entry.data, 'base64'), { mode: 0o600 }); }

  if (fault === 'missing') rmSync(retryStateFile(pi, scope));

  if (fault === 'corrupt') writeFileSync(retryStateFile(pi, scope), '{broken');

  writeFileSync(join(pi, 'models.json'), JSON.stringify({ providers: { hosted: { models: [{ id: 'gpt-6-astra' }] } } }));
  let result: any, error = '';

  try {
    // Owning host requires the retained episode; shared launcher legitimately
    // permits absent state for NEW sessions, so absence must fail here.
    const restored = await readRetryState(pi, scope);

    assert(restored && restored.failures > 0, 'RetainedRetryRequired: missing nonzero state');
    for (const key of ['failures', 'started', 'deadline', 'notBefore', 'retryLimit'] as const) assert.equal(restored[key], before[key]);
    result = await bounded(process.execPath, ['--experimental-strip-types', '--import', resolve(import.meta.dirname, 'retry-fixture-hook.ts'), resolve(import.meta.dirname, '../../../packages/workflow-runtime/src/pi-launch.ts'), '-p', 'offline fixture'], { env: { ...env, HOME: fresh, PI_CODING_AGENT_DIR: pi }, ms: 5000, bytes: 100000 });
    assert.equal(result.code, 0, result.stderr);
  } catch (e) { error = String(e); }

  if (fault === 'positive') {
    assert(!error, error); const request = JSON.parse(readFileSync(join(pi, 'request-gate-evidence.json'), 'utf8'));

    assert(request.gatePassed); assert.equal(request.admitted.failures, 1);
  } else {
    assert(error, fault);

    if (fault === 'exhausted') assert.match(result?.stderr ?? error, /Inference recovery budget exhausted/);

    if (fault === 'missing') assert.match(error, /RetainedRetryRequired/);

    if (fault === 'corrupt') assert.match(error, /SyntaxError/);

    assert(!existsSync(join(pi, 'request-gate-evidence.json')), 'No admitted request on failure');
  }

  results.push({ fault, oldHomeAbsent: !existsSync(old), before, result, error, selectedCheckpoint: selected, retainedEntries: retained, restored: await readRetryState(pi, scope).catch(() => null) });
}

writeFileSync(join(root, 'summary.json'), JSON.stringify({ root, results }, null, 2), { mode: 0o600 }); console.log(JSON.stringify({ root, results: results.map(({ fault, oldHomeAbsent, error }) => ({ fault, oldHomeAbsent, error: error.slice(0, 300) })) }));
