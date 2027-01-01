import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, statSync, cpSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { AdmissionAuthority, digest } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority, checkpointRoots, type Checkpoint } from '../../../packages/workflow-tools/src/recovery.ts';
import { store, receipt } from './store.ts';
import { bounded } from './bounded.ts';
import { qualifyEnvironment, captureInventory, verifyRestored, repository, cli, nativeRoot, observedSourceIdentity } from './inventory.ts';
import { consume, restoreBudget } from './retry.ts';
import { exerciseDrain } from './drain.ts';
import { verifiedClaim } from './restore-check.ts';

const source = dirname(fileURLToPath(import.meta.url));
const provenance = qualifyEnvironment();
const target = process.argv[2];

assert(target && target.startsWith('/'), 'Explicit private output parent required');
const root = mkdtempSync(join(target, 'proof-')); const project = join(root, 'workspace');

for (const dir of [project + '/.specify/workflows', join(root, 'home-old'), join(root, 'home-fresh'), join(root, 'native'), join(root, 'definition')]) mkdirSync(dir, { recursive: true, mode: 0o700 });
cpSync(join(source, 'packages'), join(root, 'definition/packages'), { recursive: true });
const runtime = join(root, 'runtime');

for (const name of ['packages/workflow-runtime', 'packages/workflow-tools', 'agent-workflows', '.github/integrations', 'tests/conformance/workflow-v2', 'package.json']) cpSync(join(repository, name), join(runtime, name), { recursive: true, filter: path => !path.includes('/node_modules') && !path.includes('/.test-state') });
writeFileSync(join(runtime, 'source-identity.json'), JSON.stringify(observedSourceIdentity()), { mode: 0o600 });

function linkDependencies() {
  for (const name of ['', 'packages/workflow-tools']) symlinkSync(join(repository, name, 'node_modules'), join(runtime, name, 'node_modules'));
}

linkDependencies();
const scriptDir = join(root, 'definition/packages/turn/scripts');

mkdirSync(scriptDir, { recursive: true });
writeFileSync(join(scriptDir, 'invoke.ts'), `import ${JSON.stringify(join(runtime, 'tests/conformance/workflow-v2/invoke.ts'))};\n`);
let env = { ...process.env, PROOF_NATIVE_ROOT: nativeRoot, HOME: join(root, 'home-old'), PROOF_ROOT: root, PROOF_SOURCE: join(runtime, 'tests/conformance/workflow-v2'), WORKFLOW_MODEL: 'gpt-6-astra' };

writeFileSync(join(root, 'runtime-provenance.json'), JSON.stringify(provenance), { mode: 0o600 });

async function command(name: string, args: string[]) {
  console.error('Goal: ' + name);
  const r = await bounded(cli, args, { cwd: project, env, ms: 110000, bytes: 4_000_000 });

  writeFileSync(join(root, name + '.json'), JSON.stringify(r), { mode: 0o600 });

  return r;
}

for (const id of ['turn', 'flow']) assert.equal((await command('install-' + id, ['workflow', 'add', join(root, 'definition/packages', id), '--dev'])).code, 0);
const inventory = captureInventory(root);

writeFileSync(join(root, 'admitted-inventory.json'), JSON.stringify(inventory), { mode: 0o600 });
const services = store(join(root, 'services')), authority = new AdmissionAuthority(services), recovery = new RecoveryAuthority(authority, services);
let row = (await authority.admit('local-runner', receipt('flow', { logicalGeneration: 'proof-1', resources: digest(inventory), sourceVector: inventory.sourceVector }))).current;

row = await authority.update(row, { phase: 'acknowledged' });
const owner = randomUUID();

row = await recovery.begin(row, { owner, occurrence: 'proof-1', contextDigest: digest(captureInventory(root)), environmentDigest: digest({ node: process.version, source }), deadline: Date.now() + 1200000 });
writeFileSync(join(root, 'owner.json'), JSON.stringify({ execution: row.value.receipt.id, owner, fence: 1 }), { mode: 0o600 });
let first = await command('initial', ['workflow', 'run', 'proof-flow', '--json']);
let outcome = JSON.parse(first.stdout);

assert.equal(outcome.status, 'paused', first.stderr);
const run = outcome.run_id;

await command('paused-status', ['workflow', 'status', run, '--json']);
await command('paused-definition', ['workflow', 'definition', run, '--json']);
const engine = join(project, '.specify/workflows/runs', run, 'state.json');
const dispatchBefore = readFileSync(join(root, 'dispatch.jsonl'), 'utf8');
const planPath = JSON.parse(dispatchBefore.trim()).sessionPath;
const nativeBefore = readFileSync(planPath, 'utf8'), session = JSON.parse(nativeBefore.split('\n')[0]).id;
// Old native process and launcher have exited; bounded() also killed the owned
// group and joined its stdio. There is no tool server in this no-tools slice.
const host: any[] = [];
const hostEvent = (event: string) => host.push({ event, sequence: host.length, execution: row.value.receipt.id, owner, fence: 1 });

hostEvent('process-close');
const drain = await exerciseDrain(root, row, owner, 1, 'drain-evidence.json', { names: ['proof_read', 'proof_old_only'], observe: hostEvent });

await consume(join(root, 'home-old'));
writeFileSync(join(root, 'pre-quiesce-record.json'), JSON.stringify(row), { mode: 0o600 });
const stoppedPayload = { processClosed: first.code === 0, drain, run, status: outcome.status };

row = await recovery.quiesce(row, owner, 1, digest(stoppedPayload));
const quiesced = row;

hostEvent('quiesced');
const entries: Checkpoint['entries'] = checkpointRoots.map(path => ({ kind: 'directory', path, mode: 0o700 }));

function collect(path: string, name: string) {
  for (const child of readdirSync(path, { withFileTypes: true })) {
    const abs = join(path, child.name), rel = name + '/' + child.name;

    if (child.isSymbolicLink() && child.name === 'node_modules') continue;

    assert(!child.isSymbolicLink(), 'No symlinks in retained closure');

    if (child.isDirectory()) { entries.push({ kind: 'directory', path: rel, mode: statSync(abs).mode & 0o777 }); collect(abs, rel); }
    else if (child.isFile()) entries.push({ kind: 'file', path: rel, mode: statSync(abs).mode & 0o777, data: readFileSync(abs).toString('base64') });
  }
}

collect(project, 'workspace'); collect(join(root, 'native'), 'native'); collect(join(root, 'definition'), 'definition'); collect(join(root, 'home-old'), 'environment'); collect(join(root, 'services'), 'results');
entries.push({ kind: 'directory', path: 'runtime', mode: 0o700 }); collect(runtime, 'runtime');
entries.push({ kind: 'file', path: 'engine/state.json', mode: 0o600, data: readFileSync(engine).toString('base64') });
const checkpoint: Checkpoint = { version: 1, execution: row.value.receipt.id, intentDigest: row.value.digest, owner, fence: 1, occurrence: 'proof-1', contextDigest: row.value.recovery!.contextDigest, environmentDigest: row.value.recovery!.environmentDigest, roots: [...checkpointRoots, 'runtime'], entries, session, sessionPath: 'native/' + planPath.split('/').at(-1), enginePath: 'engine/state.json', unresolvedEffects: [], nonRestorable: [] };

row = await recovery.publish(row, owner, 1, checkpoint); hostEvent('published');
const readback = await services.readCheckpoint(checkpoint.execution, digest(checkpoint));

hostEvent('readback');
writeFileSync(join(root, 'host-evidence.json'), JSON.stringify({ processResult: first, host, hostDigest: digest(host), stoppedPayload, quiesced, published: row, checkpoint, readback }), { mode: 0o600 });
writeFileSync(join(root, 'published-record.json'), JSON.stringify(row), { mode: 0o600 });
// Copy coherent immutable checkpoint plus post-publication conditional records.
const bundle = join(root, 'bundle');

mkdirSync(bundle, { mode: 0o700 });
cpSync(join(root, 'services'), join(bundle, 'services'), { recursive: true });
writeFileSync(join(bundle, 'checkpoint.json'), JSON.stringify(checkpoint), { mode: 0o600 });
// Restore ORIGINAL stable paths, not relocated execution-tree fields. Original
// mutable workspace/native/resource bytes are removed before fresh process entry.
for (const dir of ['workspace', 'native', 'definition', 'runtime', 'home-old']) rmSync(join(root, dir), { recursive: true });

for (const item of checkpoint.entries.filter(item => ['workspace', 'native', 'engine', 'definition', 'runtime'].includes(item.path.split('/')[0]))) {
  const path = join(root, item.path);

  if (item.kind === 'directory') mkdirSync(path, { recursive: true, mode: item.mode });
  else writeFileSync(path, Buffer.from(item.data, 'base64'), { mode: item.mode });
}

linkDependencies();
const restoreVerification = verifyRestored(root, inventory, planPath, session, engine);

writeFileSync(join(root, 'restore-verification.json'), JSON.stringify(restoreVerification), { mode: 0o600 });
const restoredEnvironment = join(root, 'restored-environment');

mkdirSync(restoredEnvironment, { mode: 0o700 });

for (const item of checkpoint.entries.filter(item => item.path.startsWith('environment/'))) {
  const path = join(restoredEnvironment, item.path.slice('environment/'.length));

  if (item.kind === 'directory') mkdirSync(path, { recursive: true, mode: item.mode });
  else writeFileSync(path, Buffer.from(item.data, 'base64'), { mode: item.mode });
}

assert(!existsSync(join(root, 'home-old')), 'CheckpointOnlyRetry: old HOME must be unavailable');
const retryEvidence = await restoreBudget(restoredEnvironment, join(root, 'home-fresh'));

writeFileSync(join(root, 'retry-restore.json'), JSON.stringify(retryEvidence), { mode: 0o600 });
cpSync(join(bundle, 'services'), join(root, 'restored-services'), { recursive: true });
// Fresh authority instance and isolated restored service records. Both claimants
// read the same retained version; CAS permits one winner, never both.
const restored = store(join(root, 'restored-services')), freshAuthority = new AdmissionAuthority(restored), freshRecovery = new RecoveryAuthority(freshAuthority, restored);
const retained = (await restored.read(row.value.receipt.id))!;
const termination = { processClosed: first.code === 0, liveDescendants: 0, cleanupDeadlineExceeded: false };
const claims = await Promise.allSettled([verifiedClaim(root, inventory, join(root, 'restored-services'), retained, randomUUID(), termination), verifiedClaim(root, inventory, join(root, 'restored-services'), retained, randomUUID(), termination)]);

assert.equal(claims.filter(c => c.status === 'fulfilled').length, 1);
const winner = (claims.find(c => c.status === 'fulfilled') as PromiseFulfilledResult<any>).value.current;
let staleRefusal = '';

try { await freshRecovery.assertActive(row.value.receipt.id, owner, 1); } catch (error) { staleRefusal = (error as Error).message; }

assert.match(staleRefusal, /Stale recovery owner/);
writeFileSync(join(root, 'claim-evidence.json'), JSON.stringify({ before: retained, claims: claims.map(c => c.status === 'fulfilled' ? { status: c.status, current: c.value.current } : { status: c.status, reason: String(c.reason) }), winner, staleRefusal }), { mode: 0o600 });
// Adapter uses services at original stable location; copy only after claim/join.
rmSync(join(root, 'services'), { recursive: true }); cpSync(join(root, 'restored-services'), join(root, 'services'), { recursive: true });
writeFileSync(join(root, 'owner.json'), JSON.stringify({ execution: row.value.receipt.id, owner: winner.value.recovery.owner, fence: 2 }), { mode: 0o600 });
const restoredAuthority = new AdmissionAuthority(store(join(root, 'services')));
const planRecord = (await restoredAuthority.records.read(digest(['local-proof', 'local-runner', 'plan'])))!;
const exact = await restoredAuthority.admit('local-runner', planRecord.value.receipt);

assert(!exact.created); assert.deepEqual(exact.current.value.receipt.result, planRecord.value.receipt.result);
const changed = structuredClone(planRecord.value.receipt);

changed.resolved.intent.input.changed = true;
let conflict = '';

try { await restoredAuthority.admit('local-runner', changed); } catch (error) { conflict = String(error); }

assert.match(conflict, /Intent key conflict/);
writeFileSync(join(root, 'duplicate-after-fence.json'), JSON.stringify({ before: planRecord, after: exact.current, created: exact.created, conflict, dispatchBefore: dispatchBefore, dispatchAfter: readFileSync(join(root, 'dispatch.jsonl'), 'utf8') }), { mode: 0o600 });
await exerciseDrain(root, winner, winner.value.recovery.owner, 2, 'fresh-drain-evidence.json', { names: ['proof_read'], removed: 'proof_old_only' });
env = { ...env, HOME: join(root, 'home-fresh') };
// The next invocation is an actual new CLI/launcher/Pi process with fresh HOME.
const resumed = await command('resumed', ['workflow', 'resume', run, '--input', 'proceed=approve', '--json']);

outcome = JSON.parse(resumed.stdout); assert.equal(outcome.status, 'completed', resumed.stderr);
await command('final-status', ['workflow', 'status', run, '--json']);
await command('final-definition', ['workflow', 'definition', run, '--json']);
const dispatch = readFileSync(join(root, 'dispatch.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

assert.deepEqual(dispatch.map(d => d.key), ['plan', 'continuation', 'independent']);
assert.equal(dispatch[1].sessionPath, planPath); assert.notEqual(dispatch[2].sessionPath, planPath);
const extended = readFileSync(planPath, 'utf8');

assert(extended.startsWith(nativeBefore)); assert(extended.length > nativeBefore.length);
assert.equal(JSON.parse(extended.split('\n')[0]).id, session);
const independent = JSON.parse(readFileSync(dispatch[2].sessionPath, 'utf8').split('\n')[0]).id;

assert.notEqual(independent, session);
const summary = { root, run, status: outcome.status, plannerSession: session, independentSession: independent, dispatch, checkpointDigest: digest(checkpoint), logicalGeneration: 'proof-1', beforeFence: 1, afterFence: 2, claimWinners: 1, boundary: 'fresh processes and fresh HOME, same physical machine, original stable resource paths restored', gaps: ['No physical second machine', 'No tools/effects in inference slice', 'Runtime source retained; exact dependency references verified against proposed machine lock, not portable artifact', 'No arbitrary nested occurrence identity', 'No SIGKILL/detached-descendant guarantee'] };

writeFileSync(join(root, 'summary.json'), JSON.stringify(summary, null, 2), { mode: 0o600 }); console.log(JSON.stringify(summary));
