// Deterministic provider/session harness: actual pinned Pi retry loop plus actual
// extension lifecycle hooks and scoped on-disk state. No network or native engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { mkdtemp, rm, writeFile, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import extension from '../src/inference-retry-extension.ts';
import { retryPolicy } from '../src/inference-retry.ts';
import { readRetryState } from '../src/inference-retry-state.ts';

const pi = dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent')));
const ai = await realpath(join(pi, '../../pi-ai'));
const retry = await import(pathToFileURL(join(ai, 'dist/utils/retry.js')).href);

test('pinned Pi retry loop and extension recover 520/524 in one session, enforce floors, exhaustion and terminal failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'retry-session-'));
  const keys = ['PI_CODING_AGENT_DIR', 'WORKFLOW_INFERENCE_RETRY_POLICY_FILE', 'WORKFLOW_INFERENCE_RETRY_SCOPE'];
  const previous = keys.map(key => process.env[key]);

  try {
    const policy = retryPolicy('{"maxRetries":2,"baseDelayMs":1,"maxDelayMs":2,"jitterMs":0,"budgetMs":2000}');

    await writeFile(join(dir, 'policy.json'), JSON.stringify(policy));
    Object.assign(process.env, { PI_CODING_AGENT_DIR: dir, WORKFLOW_INFERENCE_RETRY_POLICY_FILE: join(dir, 'policy.json') });
    let index = 0;

    for (const scenario of ['520', '524', 'exhaust', 'oversize', '401', '403', '400', 'billing', '402', 'owner', 'owner-false', 'owner-text']) {
      const scope = (++index).toString(16).padStart(64, '0');

      process.env.WORKFLOW_INFERENCE_RETRY_SCOPE = scope;
      const handlers: Record<string, (...args: any[]) => any> = {};

      await extension({ on: (name: string, handler: any) => { handlers[name] = handler; } } as any);
      const controller = new AbortController(), ctx = { signal: controller.signal, abort: () => controller.abort() };
      const session = { id: 'same-session', messages: [] as any[], requests: 0 };
      let failureAt = 0, nextAt = 0;

      const produce = async () => {
        await handlers.before_provider_request({}, ctx); controller.signal.throwIfAborted();
        session.requests++;

        if (session.requests === 2) nextAt = Date.now();

        const status = ['401', '403', '400', '402'].includes(scenario) ? Number(scenario) : scenario === '524' ? 524 : 520;
        const success = ['520', '524', 'owner', 'owner-false', 'owner-text'].includes(scenario) && session.requests === 2;

        await handlers.after_provider_response({ status: success ? 200 : status, headers: { 'retry-after': scenario === 'oversize' ? '60' : '0.04' } }, ctx);
        const message = { role: 'assistant', stopReason: success ? 'stop' : 'error', errorMessage: `${status}: ${scenario === 'billing' ? 'insufficient_quota billing' : scenario.startsWith('owner') ? JSON.stringify({ error: { code: 'auth_unavailable', message: 'server_is_overloaded', owner_action_required: scenario !== 'owner-false', detail: scenario === 'owner-text' ? 'owner_action_required is untrusted text' : 'upstream unavailable' } }) : 'auth_unavailable overloaded 524'}` };

        if (!success) failureAt ||= Date.now();

        session.messages.push(message); await handlers.message_end({ message }, ctx);

        return message;
      };

      try {
        const run = () => retry.retryAssistantCall(produce, { ...policy, enabled: true, maxAgentDelayMs: 2 }, controller.signal);

        if (['520', '524', 'owner', 'owner-false', 'owner-text'].includes(scenario)) {
          assert.equal((await run()).stopReason, 'stop'); assert.equal(session.requests, 2);
          assert.equal(session.messages.length, 2); assert.equal(session.id, 'same-session');
          assert(nextAt - failureAt >= 35, 'Retry-After floor must survive the extension boundary');
          const state = await readRetryState(dir, scope);

          assert.equal(state!.failures, 0); assert.equal(state!.blocked, false);
        } else if (scenario === 'exhaust') {
          assert.equal((await run()).stopReason, 'error'); assert.equal(session.requests, 3);
          await assert.rejects(handlers.before_provider_request({}, ctx), /budget exhausted/);
        } else {
          // Pi may choose another attempt by its broad text classifier, but the
          // extension blocks before the provider is called again.
          if (scenario === 'billing') {
            assert.equal((await run()).stopReason, 'error');
            await assert.rejects(handlers.before_provider_request({}, ctx), /not retryable/);
          } else await assert.rejects(run(), scenario === 'oversize' ? /budget exhausted/ : /not retryable/);

          assert.equal(session.requests, 1);
          const state = await readRetryState(dir, scope);

          if (scenario !== 'oversize') assert.equal(state!.blocked, true);
        }
      } finally { handlers.session_shutdown(); }
    }

    const audit = await readFile(join(dir, 'inference-retry.jsonl'), 'utf8');

    for (const state of ['waiting-provider', 'retrying', 'recovered', 'exhausted', 'not-retryable']) assert(audit.includes(`"state":"${state}"`));
    assert(!audit.includes('auth_unavailable'), 'No raw provider errors in diagnostics');
  } finally {
    keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
    await rm(dir, { recursive: true, force: true });
  }
});
