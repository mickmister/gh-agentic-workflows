import type { WorkflowRuntimeDefinition, WorkflowRuntimeSweepArgs } from '@tanstack/workflow-runtime';
import { equal, type Unit } from './contracts.js';
import { recover, type GoalServices } from './workflows.js';
import { HumanBoundary } from './human.js';

/** Internal reusable worker host. No caller-supplied runtime, actor, authority or workflow ID.
 * Construction must bind the same registered runtime/store and authenticated services.
 */
export class MacroWorker {
  constructor(readonly services: GoalServices, readonly runtime: WorkflowRuntimeDefinition,
    readonly human: HumanBoundary, readonly maxDurationMs: number,
    readonly hooks: { before?: () => Promise<void>; after?: () => Promise<void> } = {}) {
    if (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0) throw Error('finite worker budget required');

    if (human.maxDurationMs !== maxDurationMs) throw Error('inconsistent human/worker budget');

    if (human.goals !== services.store || human.actor !== services.actor || human.runtime !== runtime) throw Error('foreign human boundary');
  }
  async inspect(goal: string, unit: Unit) {
    const scope = await this.services.store.execution(goal, this.services.actor, unit);
    const view = await this.services.store.inspect(goal, this.services.actor);
    const row = view.units.find(u => u.binding === scope.binding)!;
    const native = await this.runtime.store.loadRun(scope.binding);

    if (native && (native.workflowId !== unit.workflow.id || native.workflowVersion !== unit.workflow.version || !equal(native.input, { goal, unit }))) throw Error('foreign native execution');

    return { scope, native, qualified: !!row.result, result: row.result };
  }
  async drive(goal: string, unit: Unit) {
    await this.inspect(goal, unit); // deny blocked/pending/foreign before even hooks
    await this.hooks.before?.();
    const current = await this.inspect(goal, unit);

    if (!current.qualified) {
      const registration = this.runtime.workflows[unit.workflow.id];

      if (!registration || registration.version !== unit.workflow.version) throw Error('unregistered workflow/version');

      await this.runtime.startRun({ workflowId: unit.workflow.id, runId: current.scope.binding,
        input: { goal, unit }, maxDurationMs: this.maxDurationMs });
    }

    const state = await this.inspect(goal, unit);

    await this.hooks.after?.(); // fast path only; qualified result+wake is already committed

    return { native: state.native?.status ?? 'queued', qualified: state.qualified, result: state.result };
  }
  /** Independent short application reconciliation preserves both wake and accepted dispatch obligations. */
  async reconcile(bounds = { goals: 10, units: 20 }) { return recover(this.services, bounds); }
  /** WORKER-SIDE ONLY. Pinned native sweep has no run-id filter and may execute ANY
   * registered feature inline. Do not invoke this in a lightweight coordinator.
   * This delegates timers/leases to native runtime; it does not solve dispatch placement.
   */
  async recoverOnWorker(args: WorkflowRuntimeSweepArgs = {}, replies = 20) {
    const sweep = await this.runtime.sweep({ ...args, maxDurationMs: this.maxDurationMs });
    const deliveries: { id: string; state: string; error?: string }[] = [];

    for (const id of await this.human.pending(replies)) {
      try { deliveries.push({ id, state: await this.human.deliver(id) }); }
      catch (error) {
        // Refusal/uncertainty belongs to this immutable obligation, not the page.
        // A later attempt first reconciles native history; it never assumes failure.
        deliveries.push({ id, state: 'unresolved', error: error instanceof Error ? error.message : String(error) });
      }
    }

    const goals = await this.reconcile();

    return { sweep, deliveries, goals };
  }
}
