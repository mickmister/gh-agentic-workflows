import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkflow } from '@tanstack/workflow-core';
import { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } from '@tanstack/workflow-runtime';
import type { HarnessHost } from '@tanstack/ai-harness';
import { z } from 'zod';
import { workflowAgents, reviewTogether, reviewSchema } from './agents.js';

// Explicit offline boundary: only the Harness open/send/operation surface is doubled.
// Native workflow middleware, step journal, wait, signal and replay are real.
function fixture(response: unknown, status = 'completed') {
  const calls = { build: 0, unused: 0, open: 0, send: 0 };
  const host = {
    async open() {
      calls.open++;

      return { send() {
        calls.send++;

        return Object.assign(Promise.resolve({ text: 'approved', structured: response }), {
          status: () => status, cancel: async () => {},
        });
      } };
    },
  } as unknown as Pick<HarnessHost, 'open'>;

  // No adapter construction: these sentinels must never be used by a real host.
  const harness = () => { calls.build++;

 return {} as never; };

  const middleware = workflowAgents({
    implementer: { harness, input: z.strictObject({ plan: z.string() }), output: z.strictObject({ candidate: z.string() }), prompt: ({ plan }: { plan: string }) => plan },
    unused: { harness: () => { calls.unused++;

 return {} as never; }, input: z.string(), output: z.string(), prompt: (value: string) => value },
  }, host);

  return { middleware, calls, host, harness };
}

test('native runtime replays completed segments with zero agent initialization, even across fresh middleware instances', async () => {
  const store = inMemoryWorkflowExecutionStore();
  const evaluations: ReturnType<typeof fixture>[] = [];
  const runtime = defineWorkflowRuntime({ store, telemetry: false, workflows: {
    typed: { version: 'v1', load: async () => {
      const f = fixture({ candidate: 'patch-1' });

      evaluations.push(f);

      return createWorkflow({ id: 'typed', version: 'v1' }).middleware([f.middleware]).handler(async ctx => {
        const first = await ctx.agents.implementer.run('edit', { plan: 'first' });
        const second = await ctx.agents.implementer.run('repair', { plan: first.candidate });

        await ctx.step('checks', () => assert.equal(second.candidate, 'patch-1'));
        await ctx.waitForEvent('continue', { id: 'gate' });

        return { main: second, interviews: [] };
      });
    } },
  } });
  const started = await runtime.startRun({ workflowId: 'typed', runId: 'replay', input: {} });

  assert.equal(started.kind, 'paused');
  assert.deepEqual(evaluations[0].calls, { build: 1, unused: 0, open: 1, send: 2 });
  const resumed = await runtime.deliverSignal({ runId: 'replay', signalId: 'signal-1', name: 'continue', payload: {} });

  assert.equal(resumed.kind, 'completed');
  assert.equal(evaluations.length, 2);
  assert.deepEqual(evaluations[1].calls, { build: 0, unused: 0, open: 0, send: 0 });
});

test('structured validation rejects final-text-only, malformed and noncompleted responses in real steps', async () => {
  for (const [response, status] of [[undefined, 'completed'], [{ candidate: 4 }, 'completed'], [{ candidate: 'patch-1' }, 'cancelled']] as const) {
    const f = fixture(response, status);
    const workflow = createWorkflow({ id: 'invalid', version: 'v1' }).middleware([f.middleware]).handler(async ctx => {
      return ctx.agents.implementer.run('edit', { plan: 'x' });
    });
    const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false,
      workflows: { invalid: { version: 'v1', load: async () => workflow } } });
    const result = await runtime.startRun({ workflowId: 'invalid', runId: 'invalid', input: {} });

    assert.equal(result.kind, 'errored');
  }
});

test('approving schema defaults cannot turn text-only or missing replay results into decisions', async () => {
  for (const replay of [false, true]) {
    const f = fixture(undefined); // Completed turn says “approved” but has no structured result.
    let parses = 0;
    const approvingDefault = z.preprocess(value => {
      parses++;

      return value;
    }, reviewSchema.default({ candidate: 'patch-1', approved: true, findings: [] }));

    // Establish the dangerous schema behavior independently of the middleware.
    assert.equal(approvingDefault.parse(undefined).approved, true);
    parses = 0;
    const middleware = workflowAgents({ reviewer: {
      harness: f.harness, input: z.string(), output: approvingDefault, prompt: (value: string) => value,
    } }, f.host);
    const store = inMemoryWorkflowExecutionStore();
    let seedMissingJournal = replay;
    let outcomes = 0;
    let rejected: unknown;
    const runtime = defineWorkflowRuntime({ store, telemetry: false, workflows: {
      defaults: { version: 'v1', load: async () => {
        if (seedMissingJournal) {
          // A legacy/malformed completed step, written by the native engine itself.
          // No store mutation or substitute journal: resume must reuse this missing result.
          return createWorkflow({ id: 'defaults', version: 'v1' }).handler(async ctx => {
            await ctx.step('review', () => undefined);
            await ctx.waitForEvent('continue', { id: 'gate' });
          });
        }

        return createWorkflow({ id: 'defaults', version: 'v1' }).middleware([middleware]).handler(async ctx => {
          try {
            const decision = await ctx.agents.reviewer.run('review', 'Review patch-1');

            outcomes++;

            return { main: decision, interviews: [] };
          } catch (error) {
            rejected = error;

            throw error;
          }
        });
      } },
    } });
    let result = await runtime.startRun({ workflowId: 'defaults', runId: 'defaults', input: {} });

    if (replay) {
      assert.equal(result.kind, 'paused');
      seedMissingJournal = false;
      result = await runtime.deliverSignal({ runId: 'defaults', signalId: 'resume', name: 'continue', payload: {} });
    }

    assert.equal(result.kind, 'errored');
    assert.match(String(rejected), replay ? /Missing structured agent response in journal/ : /Missing structured agent response/);
    assert.equal(parses, 0, 'presence must be checked before invoking schema defaults');
    assert.equal(outcomes, 0, 'no main decision may be manufactured');
    assert.deepEqual(f.calls, { build: replay ? 0 : 1, unused: 0, open: replay ? 0 : 1, send: replay ? 0 : 1 });
  }
});

test('composite review rejects absent, contradictory and wrong-candidate evidence; declines propagate', async () => {
  await assert.rejects(reviewTogether('a', []), /At least one/);
  await assert.rejects(reviewTogether('a', [async () => ({ candidate: 'b', approved: true, findings: [] })]), /mismatch/);
  await assert.rejects(reviewTogether('a', [async () => ({ candidate: 'a', approved: true, findings: ['bug'] })]));
  const result = await reviewTogether('a', [
    async () => ({ candidate: 'a', approved: true, findings: [] }),
    async () => ({ candidate: 'a', approved: false, findings: ['missing test'] }),
  ]);

  assert.equal(result.approved, false);
  assert.equal(result.reviews.length, 2);
});
