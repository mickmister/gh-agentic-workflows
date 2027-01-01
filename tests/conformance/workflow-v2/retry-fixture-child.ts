// Offline native-executable boundary fixture. Runs the REAL extension and its
// request event handler; no substitute retry predicate and no network/provider.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import extension from '../../../packages/workflow-runtime/src/inference-retry-extension.ts';
import { readRetryState } from '../../../packages/workflow-runtime/src/inference-retry-state.ts';

const dir = process.env.PI_CODING_AGENT_DIR!, scope = process.env.WORKFLOW_INFERENCE_RETRY_SCOPE!;
const before = await readRetryState(dir, scope);

assert(before && before.failures > 0, 'RetainedRetryRequired');
const handlers: Record<string, any> = {}; let aborted = false;

await extension({ on(name: string, fn: any) { handlers[name] = fn; } } as any);
const ctx = { signal: new AbortController().signal, abort() { aborted = true; } };

try {
  await handlers.before_provider_request({}, ctx);
  const admitted = await readRetryState(dir, scope);

  for (const key of ['failures', 'started', 'deadline', 'notBefore', 'retryLimit'] as const) assert.equal(admitted![key], before[key], key);
  assert(!aborted);
  writeFileSync(join(dir, 'request-gate-evidence.json'), JSON.stringify({ before, admitted, gatePassed: true, syntheticSuccess: true }), { mode: 0o600 });
  await handlers.message_end({ message: { role: 'assistant', stopReason: 'stop' } }, ctx);
  assert.equal((await readRetryState(dir, scope))!.failures, 0);
} finally { handlers.session_shutdown(); }
