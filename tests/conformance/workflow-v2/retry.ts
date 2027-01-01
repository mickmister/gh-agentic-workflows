import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { InferenceRetryGate, retryPolicy } from '../../../packages/workflow-runtime/src/inference-retry.ts';
import { readRetryState, writeRetryState } from '../../../packages/workflow-runtime/src/inference-retry-state.ts';

export const scope = () => createHash('sha256').update(JSON.stringify([process.env.INFERENCE_BASE_URL, 'gpt-6-astra', process.env.INFERENCE_API_KEY, process.env.CF_ACCESS_CLIENT_ID, process.env.CF_ACCESS_CLIENT_SECRET])).digest('hex');

export async function consume(home: string) {
  const dir = join(home, 'pi');

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Deterministic service observation only. No failed HTTP request or inference.
  const gate = new InferenceRetryGate(retryPolicy(), async () => {}, () => Date.now() - 20000, () => 0);

  await gate.failed('503: deterministic offline budget witness');
  await writeRetryState(dir, scope(), gate.snapshot());

  return (await readRetryState(dir, scope()))!;
}

export async function restoreBudget(oldHome: string, freshHome: string) {
  const before = await readRetryState(join(oldHome, 'pi'), scope());

  assert(before && before.failures > 0, 'RetainedRetryRequired: missing consumed checkpoint episode');
  const dir = join(freshHome, 'pi');

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gate = new InferenceRetryGate(retryPolicy(), async () => {});

  gate.restore(before);
  await writeRetryState(dir, scope(), gate.snapshot());
  const after = await readRetryState(dir, scope());

  for (const key of ['failures', 'started', 'deadline', 'notBefore', 'retryLimit'] as const) assert.equal(after![key], before[key]);

  return { scope: scope(), before, restored: after };
}
