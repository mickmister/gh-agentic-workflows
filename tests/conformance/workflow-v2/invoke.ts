import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { configurePi, verifyNative } from '../../../packages/workflow-runtime/src/pi.ts';
import { AdmissionAuthority, digest } from '../../../packages/workflow-tools/src/admission.ts';
import { RecoveryAuthority } from '../../../packages/workflow-tools/src/recovery.ts';
import { store, receipt } from './store.ts';
import { bounded } from './bounded.ts';
import { readRetryState } from '../../../packages/workflow-runtime/src/inference-retry-state.ts';
import { scope } from './retry.ts';
import { qualifyEnvironment, captureInventory } from './inventory.ts';

const root = process.env.PROOF_ROOT!, source = process.env.PROOF_SOURCE!;

qualifyEnvironment();
const services = store(join(root, 'services')), authority = new AdmissionAuthority(services);
const owner = JSON.parse(readFileSync(join(root, 'owner.json'), 'utf8'));
const active = await new RecoveryAuthority(authority, services).assertActive(owner.execution, owner.owner, owner.fence);

assert.equal(digest(captureInventory(root)), active.value.recovery!.contextDigest, 'AdmittedClosure: dispatch resource/runtime mismatch');
const key = process.env.PROOF_INVOCATION!, promptName = process.env.PROOF_PROMPT!;

assert(['planner.md', 'continuing.md', 'independent.md'].includes(promptName));
const prompt = readFileSync(join(process.env.SPECKIT_WORKFLOW_DIR!, 'prompts', promptName), 'utf8');
const sessionPath = process.env.PROOF_SESSION || join(root, 'native', randomUUID() + '.jsonl');
const input = { prompt, model: 'gpt-6-astra', session: process.env.PROOF_SESSION ?? '', logicalGeneration: 'proof-1', resources: digest(prompt) };
const admitted = await authority.admit('local-runner', receipt(key, input));

if (!admitted.created) {
  if (admitted.current.value.receipt.result) { console.log(JSON.stringify(admitted.current.value.receipt.result)); process.exit(0); }

  throw Error('Unsettled admitted turn: inspect exact session; no blind replay');
}

let current = await authority.update(admitted.current, { phase: 'attempted' });

mkdirSync(join(root, 'native'), { recursive: true, mode: 0o700 });
await configurePi(process.env.HOME!);
const retryBefore = await readRetryState(join(process.env.HOME!, 'pi'), scope());

writeFileSync(join(root, key + '-retry-before.json'), JSON.stringify({ scope: scope(), state: retryBefore ?? null }), { mode: 0o600 });
const before = process.env.PROOF_SESSION ? readFileSync(sessionPath, 'utf8') : '';

appendFileSync(join(root, 'dispatch.jsonl'), JSON.stringify({ key, sessionPath, beforeBytes: Buffer.byteLength(before) }) + '\n', { mode: 0o600 });
const child = await bounded(process.execPath, ['--experimental-strip-types', resolve(source, '../../../packages/workflow-runtime/src/pi-launch.ts'), '-p', prompt, '--model', 'gpt-6-astra', '--mode', 'json', '--session', sessionPath], { ms: 70000, bytes: 2_000_000, env: { ...process.env, WORKFLOW_MODEL: 'gpt-6-astra' }, inheritedGroup: true });

writeFileSync(join(root, key + '-capture.json'), JSON.stringify(child), { mode: 0o600 });
assert.equal(child.code, 0);
const text = readFileSync(sessionPath, 'utf8');

assert(text.endsWith('\n')); assert(text.startsWith(before));
const rows = text.trimEnd().split('\n').map(line => JSON.parse(line));

assert.equal(rows[0].type, 'session'); assert.equal(rows.filter(row => row.type === 'session').length, 1);
const delta = text.slice(before.length).trim().split('\n');
const settlement = verifyNative(delta);
const turn = delta.map(line => JSON.parse(line));

assert(turn.some(row => row.type === 'message' && row.message?.role === 'user'));
const modelRows = rows.filter(row => row.type === 'model_change');

assert.equal(modelRows.at(-1)?.modelId, 'gpt-6-astra');
const final = turn.filter(row => row.type === 'message' && row.message?.role === 'assistant').at(-1).message;
const result = { session: sessionPath, nativeId: rows[0].id, text: final.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n'), settlement };

assert(result.text.trim());
current = await authority.update(current, { phase: 'acknowledged', receipt: { ...current.value.receipt, state: 'completed', result } });
console.log(JSON.stringify(result));
