// Second native path: human retry decisions on A, independently scheduled B.
// All projected facts come from native runs/events, never a model-state reducer.
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';
import { createWorkflow } from '@tanstack/workflow-core';
import { defineWorkflowRuntime } from '@tanstack/workflow-runtime';

export interface PauseState {
  paused: boolean; a: boolean; b: boolean; resumed: boolean;
  progressed_while_paused: boolean; attempts: number;
}
export const pauseInitial = (s: PauseState) => !s.paused && !s.a && !s.b && !s.resumed && !s.progressed_while_paused && s.attempts === 0;
export const pauseComplete = (s: PauseState) => s.resumed && s.a && s.b;
export const pauseActions = ['PauseA', 'ProgressB', 'RetryA', 'ResumeA'];

export async function createPauseSubject(mutation: 'none' | 'global-pause' = 'none') {
  const db = new PGlite();
  const store = createDrizzlePostgresWorkflowStore({ db: drizzle(db) });

  await store.ensureSchema();
  const a = createWorkflow({ id: 'pause-a', version: 'v1' }).handler(async ctx => {
    for (let i = 0; i < 2; i++) {
      await ctx.waitForEvent(`retry-${i}`);
      await ctx.step(`retry-attempt-${i}`, () => ({ failed: true }));
    }

    await ctx.waitForEvent('human-resume');

    return { resumed: true };
  });
  const b = createWorkflow({ id: 'pause-b', version: 'v1' }).handler(async ctx => {
    const input = ctx.input as { whilePaused: boolean; blocked: boolean };

    // Implementation negative control: an actual unwanted native wait blocks B.
    if (input.blocked) await ctx.waitForEvent('incorrect-global-resume');

    return ctx.step('independent-progress', () => ({ whilePaused: input.whilePaused }));
  });
  const runtime = defineWorkflowRuntime({ store, telemetry: false, workflows: {
    'pause-a': { version: 'v1', load: async () => a },
    'pause-b': { version: 'v1', load: async () => b },
  } });

  async function snapshot(): Promise<PauseState> {
    const ar = await store.loadExecution('A');
    const br = await store.loadExecution('B');
    const events = ar?.events ?? [];
    const output = br?.run.output as { whilePaused?: boolean } | undefined;

    return { paused: ar?.run.status === 'paused', a: ar?.run.status === 'finished', b: br?.run.status === 'finished',
      resumed: ar?.run.status === 'finished', progressed_while_paused: br?.run.status === 'finished' && output?.whilePaused === true,
      attempts: events.filter(e => e.event.type === 'STEP_FINISHED' && e.event.stepId.startsWith('retry-attempt-')).length };
  }

  return {
    snapshot,
    async perform(action: string) {
      assert(pauseActions.includes(action), `UnknownPauseAction:${action}`);
      const before = await snapshot();

      if (action === 'PauseA') {
        assert(!before.a && !before.resumed, 'PauseAGuard');

        if (!await store.loadRun('A')) await runtime.startRun({ workflowId: 'pause-a', runId: 'A', input: {} });
      } else if (action === 'ProgressB') {
        assert(!before.b, 'ProgressBGuard');
        await runtime.startRun({ workflowId: 'pause-b', runId: 'B', input: { whilePaused: before.paused, blocked: mutation === 'global-pause' && before.paused } });
      } else {
        assert(before.paused && (action === 'RetryA' ? before.attempts < 2 : before.attempts === 2), 'HumanDecisionGuard');
        const name = action === 'RetryA' ? `retry-${before.attempts}` : 'human-resume';

        await runtime.deliverSignal({ runId: 'A', signalId: name, name, payload: {} });
      }

      return snapshot();
    },
    async facts() { return { A: await store.loadExecution('A'), B: await store.loadExecution('B') }; },
    close: () => db.close(),
  };
}
