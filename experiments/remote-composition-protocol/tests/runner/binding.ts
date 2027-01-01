import { createWorkflow } from '@tanstack/workflow-core';
import { defineWorkflowRuntime } from '@tanstack/workflow-runtime';
import { z } from 'zod';
import { binding as baseline, type Config } from '../grouped-goal/binding.js';
import { HumanBoundary } from '../../src/grouped-goal/human.js';
import { MacroWorker } from '../../src/grouped-goal/runner.js';
import { runFeature } from '../../src/grouped-goal/workflows.js';
import { unitSchema } from '../../src/grouped-goal/contracts.js';

export type RunnerConfig = Config & { mode?: 'early' | 'approval' | 'twice' | 'timer' | 'nonqualified' | 'error' | 'typed'; lostAfter?: boolean; crashDelivery?: boolean; crashAdmission?: boolean };

/** Test-owned native micro definition; no fixture switch in normal workflow schemas. */
export async function binding(config: RunnerConfig, gates: { resumed?: () => Promise<void> } = {}) {
  const b = await baseline(config);

  await b.pool.query('create table if not exists gg_runner_effects(binding text primary key, n integer not null)');
  let human: HumanBoundary;
  const feature = createWorkflow({ id: 'grouped-feature', version: 'v1', input: z.object({ goal: z.string(), unit: unitSchema }) }).handler(async ctx => {
    const { goal, unit } = ctx.input;

    await b.store.execution(goal, 'caller', unit);
    await ctx.step('pre-wait-effect', async () => {
      await b.pool.query('insert into gg_runner_effects values($1,1) on conflict(binding) do update set n=gg_runner_effects.n+1', [ctx.runId]);
    });

    if (config.mode === 'nonqualified') return { kind: 'findings', reasons: ['Controlled non-success fixture'] };

    if (config.mode === 'error') throw Error('Controlled native error fixture');

    if (config.mode === 'timer') await ctx.sleep(10, { id: 'native-timer' });
    else if (config.mode === 'approval') {
      const approval = await ctx.approve({ id: 'native-approval', title: 'Controlled fixture approval' });

      if (!approval.approved) return { kind: 'findings', reasons: ['Controlled fixture refused'] };
    }
    else if (unit.tasks.some(t => t.id === 'B')) {
      const request = await ctx.step('request-1', () => human.admit(goal, unit, { kind: 'signal', stepId: 'answer-1', name: 'answer' }, { text: 'Controlled fixture question' }));

      if (config.mode === 'early') await ctx.step('early-fixture-reply', () => human.respond({ request, key: 'early', answer: { text: 'retained before wait' } }));

      await ctx.waitForEvent('answer', { id: 'answer-1', ...(config.mode === 'typed' ? { schema: z.object({ text: z.string() }) } : {}) });
      await gates.resumed?.();

      if (config.mode === 'twice') {
        await ctx.step('request-2', () => human.admit(goal, unit, { kind: 'signal', stepId: 'answer-2', name: 'answer' }, { text: 'Second occurrence' }));
        await ctx.waitForEvent('answer', { id: 'answer-2' });
      }
    }

    return ctx.step('qualified-feature', () => runFeature({ store: b.store, invocations: b.invocations, git: b.evidence, results: b.results, actor: 'caller' }, goal, unit));
  });
  const runtime = defineWorkflowRuntime({ ...b.runtime, store: b.workflowStore, telemetry: false,
    workflows: { ...b.runtime.workflows, 'grouped-feature': { version: 'v1', load: async () => feature } } });

  human = new HumanBoundary(b.store, b.workflowStore, runtime, 'caller', 20000); await human.migrate();

  if (config.crashAdmission) {
    const original = b.workflowStore.deliverSignal.bind(b.workflowStore);

    b.workflowStore.deliverSignal = async args => { const result = await original(args);

      process.exit(75);

      return result; };
  }

  if (config.crashDelivery) {
    const original = runtime.deliverSignal.bind(runtime);

    runtime.deliverSignal = async args => { const result = await original(args);

      process.exit(73);

      return result; };
  }

  const worker = new MacroWorker(b.services, runtime, human, 20000, config.lostAfter ? { after: async () => { process.exit(74); } } : {});

  return { ...b, runtime, human, worker };
}
