import { z } from 'zod';
import { createDefineWrapperWithContext, RpcFunctionsCollectorBase } from 'devframe/rpc';
import { goalStart, type PlanView, type Start } from './contracts.js';
import { startGoal, recover, type GoalServices } from './workflows.js';

/** Real typed caller/status surface. Binding is trusted construction, not workflow input. */
export class GroupedGoals {
  constructor(readonly services: GoalServices) {}
  start(input: Start): Promise<{ id: string }> { return startGoal(this.services, input); }
  inspect(id: string): Promise<PlanView> { return this.services.store.inspect(id, this.services.actor); }
  recover(bounds?: { goals: number; units: number }) { return recover(this.services, bounds); }
}
const define = createDefineWrapperWithContext<{ goals: GroupedGoals; authorize(operation: string, input: unknown): Promise<void> }>();
const startDefinition = define({ name: 'grouped_goal_start', type: 'action', args: [goalStart] as const, returns: z.strictObject({ id: z.string() }),
  setup(ctx) { return { async handler(input: Start) { await ctx.authorize('grouped_goal_start', input);

        return ctx.goals.start(goalStart.parse(input)); } }; } });
const inspectInput = z.strictObject({ id: z.string() });
const inspectDefinition = define({ name: 'grouped_goal_inspect', type: 'query', args: [inspectInput] as const, returns: z.unknown(),
  setup(ctx) { return { async handler(input: { id: string }) { await ctx.authorize('grouped_goal_inspect', input);

        return ctx.goals.inspect(inspectInput.parse(input).id); } }; } });

export async function bindGoalTools(goals: GroupedGoals, authorize: (operation: string, input: unknown) => Promise<void>) {
  const collector = new RpcFunctionsCollectorBase<{
    grouped_goal_start(input: Start): Promise<{ id: string }>;
    grouped_goal_inspect(input: { id: string }): Promise<PlanView>;
  }, { goals: GroupedGoals; authorize: typeof authorize }>({ goals, authorize });

  collector.register(startDefinition); collector.register(inspectDefinition);
  const start = await collector.getHandler('grouped_goal_start'), inspect = await collector.getHandler('grouped_goal_inspect');

  return { start: (input: Start) => start(goalStart.parse(input)), inspect: (input: { id: string }) => inspect(inspectInput.parse(input)) };
}
