import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import type { WorkflowExecutionStore, WorkflowRuntimeDefinition } from '@tanstack/workflow-runtime';
import { digest, equal, type ExecutionScope, type Unit } from './contracts.js';
import { GoalStore } from './store.js';

const submission = z.strictObject({ request: z.string().min(1), key: z.string().min(1), answer: z.json() });
const approvalAnswer = z.strictObject({ approved: z.boolean(), feedback: z.string().optional() });

type Target = { kind: 'signal'; stepId: string; name: string } | { kind: 'approval'; stepId: string; approvalId: string };
type Request = { id: string; scope: ExecutionScope; unit: Unit; target: Target; question: unknown; floor: number; occurrence: number | null };
/** Trusted constructor-bound host, not caller-authorable actor/task/lineage authority.
 * Definitions must use unique explicit wait step IDs. Native approvals are admitted
 * after publication because the engine generates their exact approvalId.
 */
export class HumanBoundary {
  constructor(readonly goals: GoalStore, readonly native: WorkflowExecutionStore,
    readonly runtime: WorkflowRuntimeDefinition, readonly actor: string, readonly maxDurationMs: number) {
    if (runtime.store !== native || !Number.isFinite(maxDurationMs) || maxDurationMs <= 0) throw Error('invalid human runtime boundary');
  }
  async migrate() {
    await this.goals.pool.query(`create table if not exists gg_human_requests(
      id text primary key, binding text not null, step text not null, request jsonb not null,
      reply jsonb, consumed boolean not null default false, unique(binding,step));
      alter table gg_human_requests add column if not exists checked_at timestamptz`);
  }
  private async authority(r: Request, db: pg.Pool | pg.PoolClient = this.goals.pool) {
    if (!equal(await this.goals.execution(r.scope.goal, this.actor, r.unit, db), r.scope)) throw Error('stale human request lineage');

    if ((await this.goals.inspect(r.scope.goal, this.actor, db)).units.find(u => u.binding === r.scope.binding)?.result) throw Error('stale human request');

    const native = await this.native.loadRun(r.scope.binding);

    if (!native || native.workflowId !== r.unit.workflow.id || native.workflowVersion !== r.unit.workflow.version
      || !equal(native.input, { goal: r.scope.goal, unit: r.unit })) throw Error('foreign native execution');

    if (native.status === 'finished' || native.status === 'errored') throw Error('stale native request');
  }
  /** Trusted service call before a signal wait, or after native approval publication. */
  async admit(goal: string, unit: Unit, target: Target, question: unknown): Promise<string> {
    if (!target.stepId || target.kind === 'signal' && !target.name) throw Error('exact wait identity required');

    const scope = await this.goals.execution(goal, this.actor, unit);
    const execution = await this.native.loadExecution(scope.binding);

    if (!execution || execution.run.status === 'finished' || execution.run.status === 'errored') throw Error('unknown/stale native target');

    const old = (await this.goals.pool.query('select request from gg_human_requests where binding=$1 and step=$2', [scope.binding, target.stepId])).rows[0]?.request as Request | undefined;

    if (old) {
      if (!equal(old.scope, scope) || !equal(old.unit, unit) || !equal(old.target, target) || !equal(old.question, question)) throw Error('human request conflict');

      await this.authority(old);

      return old.id;
    }

    const waits = execution.events.filter(({ event: e }) => 'stepId' in e && e.stepId === target.stepId && (e.type === 'SIGNAL_AWAITED' || e.type === 'APPROVAL_REQUESTED'));
    const wait = waits[0];

    if (waits.length > 1 || execution.events.some(({ event: e }) => 'stepId' in e && e.stepId === target.stepId && (e.type === 'SIGNAL_RESOLVED' || e.type === 'APPROVAL_RESOLVED'))) throw Error('stale/reused wait occurrence');

    if (target.kind === 'approval' && (!wait || wait.event.type !== 'APPROVAL_REQUESTED' || wait.event.approvalId !== target.approvalId)) throw Error('exact native approval required');

    if (wait && target.kind === 'signal' && (wait.event.type !== 'SIGNAL_AWAITED' || wait.event.name !== target.name)) throw Error('foreign native wait');

    const r: Request = { id: randomUUID(), scope, unit, target, question, floor: execution.events.length, occurrence: wait?.eventIndex ?? null };

    await this.authority(r);
    await this.goals.pool.query('insert into gg_human_requests(id,binding,step,request) values($1,$2,$3,$4) on conflict do nothing', [r.id, scope.binding, target.stepId, r]);

    return this.admit(goal, unit, target, question); // reconcile concurrent admission winner
  }
  /** Caller JSON supplies only a retained reference, idempotency key and authored answer. */
  async respond(raw: unknown) {
    const input = submission.parse(raw);

    return this.goals.transaction(async db => {
      const row = (await db.query('select * from gg_human_requests where id=$1 for update', [input.request])).rows[0];

      if (!row) throw Error('unknown human request');

      const r = row.request as Request;

      if (r.scope.actor !== this.actor) throw Error('foreign human principal');

      const reply = { key: input.key, answer: input.answer };

      if (row.reply) {
        if (!equal(row.reply, reply)) throw Error('human response conflict');

        // Historical duplicate creates no new authority. Delivery independently reconciles
        // native facts (including completion before a lost application acknowledgement).
        return { request: r.id, consumed: row.consumed as boolean };
      }

      await this.authority(r, db);
      const events = await this.native.readEvents({ runId: r.scope.binding });

      if (events.some(({ event: e }) => 'stepId' in e && e.stepId === r.target.stepId
        && (e.type === 'SIGNAL_RESOLVED' || e.type === 'APPROVAL_RESOLVED'))) throw Error('stale resolved human request');

      if (r.target.kind === 'approval') approvalAnswer.parse(input.answer);

      await db.query('update gg_human_requests set reply=$2 where id=$1', [r.id, reply]);

      return { request: r.id, consumed: false };
    });
  }
  /** Worker-side: native delivery executes workflow code. Consumption requires native history,
   * never a successful best-effort callback. Retention commits before entering this method.
   */
  async deliver(id: string) {
    // Reply and target are immutable. No application connection/lock spans native
    // execution. Concurrent deliveries use the same native idempotency identity;
    // every acknowledgement is independently derived from read-only native history.
    const db = this.goals.pool;
      const row = (await db.query('select * from gg_human_requests where id=$1', [id])).rows[0];

      if (!row) throw Error('unknown human request');

      const r = row.request as Request, t = r.target;

      if (r.scope.actor !== this.actor) throw Error('foreign human principal');

      if (row.consumed) return 'consumed' as const;

      if (!row.reply) { await this.authority(r);

      return 'pending' as const; }

      const signalId = digest(['human-response', r.id, row.reply.key]);

      const inspect = async () => {
        const execution = await this.native.loadExecution(r.scope.binding);

        if (!execution) throw Error('unknown native target');

        const waits = execution.events.filter(({ event: e }) => 'stepId' in e && e.stepId === t.stepId && (e.type === 'SIGNAL_AWAITED' || e.type === 'APPROVAL_REQUESTED'));

        if (waits.length > 1) throw Error('reused native wait identity');

        const wait = waits[0];

        if (wait && (r.occurrence !== null ? wait.eventIndex !== r.occurrence : wait.eventIndex < r.floor)) throw Error('stale native wait occurrence');

        if (wait && (t.kind === 'signal' ? wait.event.type !== 'SIGNAL_AWAITED' || wait.event.name !== t.name : wait.event.type !== 'APPROVAL_REQUESTED' || wait.event.approvalId !== t.approvalId)) throw Error('foreign native wait');

        const resolved = execution.events.find(({ event: e }) => 'stepId' in e && e.stepId === t.stepId && (e.type === 'SIGNAL_RESOLVED' || e.type === 'APPROVAL_RESOLVED'));

        if (resolved) {
          const e = resolved.event;
          const matches = t.kind === 'signal' ? e.type === 'SIGNAL_RESOLVED' && e.signalId === signalId && equal(e.payload, row.reply.answer)
            : e.type === 'APPROVAL_RESOLVED' && e.approvalId === t.approvalId && equal({ approved: e.approved, ...(e.feedback === undefined ? {} : { feedback: e.feedback }) }, row.reply.answer);

          if (!wait || !matches) throw Error('conflicting native resolution');

          await db.query('update gg_human_requests set consumed=true where id=$1', [id]);

        return 'consumed' as const;
        }

        await this.authority(r);

        if (wait) {
          r.occurrence = wait.eventIndex;
          await db.query('update gg_human_requests set request=$2 where id=$1', [id, r]);
        }

        return execution.run;
      };

      const before = await inspect();

      if (before === 'consumed') return before;

      if (r.occurrence === null) {
        if (before.status === 'finished' || before.status === 'errored') throw Error('stale native request');

        return 'pending' as const;
      }

      if (t.kind === 'signal') {
        if (before.waitingFor?.stepId !== t.stepId) return 'pending' as const;

        await this.runtime.deliverSignal({ runId: r.scope.binding, stepId: t.stepId, name: t.name, signalId, payload: row.reply.answer, maxDurationMs: this.maxDurationMs });
      } else {
        if (before.pendingApproval?.approvalId !== t.approvalId || before.pendingApproval.stepId !== t.stepId) return 'pending' as const;

        await this.runtime.deliverApproval({ runId: r.scope.binding, approval: { approvalId: t.approvalId, ...approvalAnswer.parse(row.reply.answer) }, maxDurationMs: this.maxDurationMs });
      }

      return await inspect() === 'consumed' ? 'consumed' as const : 'pending' as const;
  }
  async pending(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('invalid human recovery bound');

    // Round-robin bookkeeping only, not execution ownership or a retry lease.
    // Rotate the bounded page before attempting any effects, including on failure/crash.
    return (await this.goals.pool.query(`with page as (
      select id from gg_human_requests where not consumed and reply is not null
      and request->'scope'->>'actor'=$1 order by checked_at nulls first,id
      limit $2 for update skip locked
    ), touched as (
      update gg_human_requests r set checked_at=clock_timestamp() from page
      where r.id=page.id returning r.id
    ) select id from touched order by id`, [this.actor, limit])).rows.map(r => r.id as string);
  }
}
