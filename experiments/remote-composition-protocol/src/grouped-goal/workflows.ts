import { z } from 'zod';
import { defineFactory } from '../factory/define.js';
import { PlanValidationError, catalogContext, validatePlan, equal, goalStart, proposalSchema, unitSchema, qualifiedResultSchema, type Graph, type QualifiedResult, type Start, type Unit } from './contracts.js';
import { GoalStore, type Dispatch } from './store.js';
import { Invocations } from './invocations.js';
import { candidateSchema, reviewSchema, GitEvidence, ResultAuthority } from './evidence.js';
import type { LocalServices } from './lifecycle/services.js';

export interface TrackerReader { read(taskRefs: Start['taskRefs']): Promise<Graph> }
export interface UnitTransport {
  /** Stable binding must be the provider's durable admission key. */
  admit(dispatch: Dispatch): Promise<void>;
  /** Unknown effects are inspected, never replayed solely because their lease expired. */
  reconcile(dispatch: Dispatch): Promise<'attached' | 'uncertain'>;
}
export type GoalServices = { store: GoalStore; invocations: Invocations; tracker: TrackerReader; actor: string; transport: UnitTransport };
export type FeatureServices = { store: GoalStore; invocations: Invocations; git: GitEvidence; results: ResultAuthority; actor: string; localServices?: LocalServices };

export async function startGoal(s: GoalServices, raw: unknown) {
  const input = goalStart.parse(raw);

  return s.store.start(s.actor, input, await s.tracker.read(input.taskRefs));
}

/** Same short common handler for workflow entry, immediate nudge and independent recovery. */
export async function reconcileGoal(s: GoalServices, goal: string) {
  const pass = await s.store.openPass(goal, s.actor);
  const current = await s.tracker.read(pass.view.start.taskRefs);

  if (!equal(current, pass.view.graph)) throw Error('stale task/source graph: explicit revision repair required');

  let feedback: { kind: 'mechanical-rejection'; message: string } | null = null;

  for (let round = 0; round < 2; round++) {
    const retained = (await s.store.pool.query('select feedback from gg_planner_feedback where pass=$1 and round=$2', [pass.key, round])).rows[0];

    if (retained) { feedback = retained.feedback; continue; }

    const proposal = await s.invocations.run('planner', `${pass.key}:correction:${round}`, { view: pass.view, catalog: catalogContext(s.store.catalog), feedback }, proposalSchema);

    try { validatePlan(pass.view, proposal.value, s.store.catalog); }
    catch (e) {
      if (!(e instanceof PlanValidationError) || e.diagnostics.some(d => d.kind !== 'submission-error')) throw e;

      feedback = { kind: 'mechanical-rejection', message: e instanceof Error ? e.message : String(e) };
      await s.store.pool.query('insert into gg_planner_feedback values($1,$2,$3) on conflict do nothing', [pass.key, round, feedback]);
      continue;
    }

    const accepted = await s.store.accept(s.actor, pass, proposal.value);

    if (accepted.kind === 'revision-conflict') return accepted;

    return { kind: 'accepted' as const, revision: accepted.revision };
  }

  return { kind: 'planner-exhausted' as const, feedback: feedback! };
}

export async function dispatchReady(s: GoalServices, goal: string, limit: number) {
  const ready = (await s.store.dispatches(goal, s.actor)).slice(0, limit);

  for (const dispatch of ready) {
    if (dispatch.state === 'pending' && await s.store.markAttempted(dispatch)) {
      // Uncertain admit effects stay attempted; recovery uses reconcile, never blind replay.
      await s.transport.admit(dispatch); await s.store.attached(dispatch.binding);
    } else if (await s.transport.reconcile(dispatch) === 'attached') await s.store.attached(dispatch.binding);
  }

  return ready.length;
}

export async function runFeature(s: FeatureServices, goal: string, unit: Unit): Promise<QualifiedResult | { kind: 'findings'; reasons: string[] }> {
  const scope = await s.store.execution(goal, s.actor, unit);
  const binding = (await s.store.inspect(goal, s.actor)).units.find(u => u.id === unit.id);

  if (!binding || !equal(binding.unit, unit)) throw Error('foreign feature binding');

  if (binding.result) return binding.result;

  // A job-scoped injected owner reuses one real receiver across feature steps.
  // Admission is checked before service effects, just as before model/source effects.
  const telemetry = await s.localServices?.otlp('workflow-otel');

  if (telemetry && !await telemetry.health()) throw Error('Workflow telemetry service unavailable');

  // Workflow-owned bounded repair policy is pinned by the definition, never caller input.
  let reasons: string[] = [];

  for (let round = 0; round < 2; round++) {
    await s.store.execution(goal, s.actor, unit);
    const occurrence = `${binding.binding}:generation:${scope.generation}:repair:${round}`;
    const implemented = await s.invocations.run('implementer', occurrence, { scope, unit, repair: reasons }, candidateSchema);

    await s.store.execution(goal, s.actor, unit);
    const candidate = await s.git.candidate(unit, implemented.value, implemented.invocation, scope, round);
    const checks = await s.git.checks(candidate.id, implemented.value.commit);

    if (checks.code !== 0) { reasons = ['checks failed', checks.id]; continue; }

    const review = await s.invocations.run('reviewer', occurrence, { scope, unit, candidate: candidate.id, checks }, reviewSchema);
    const reviewId = await s.git.review(review, candidate.id, checks);

    if (!review.value.accepted || review.value.findings.length) { reasons = review.value.findings.length ? review.value.findings : ['review rejected', reviewId]; continue; }

    const result = await s.results.qualify(unit, { candidate: candidate.id, checks: checks.id, review: reviewId }, scope, round);

    await s.store.retainQualified(s.actor, goal, result, s.results);

    return result;
  }

  return { kind: 'findings', reasons };
}

/** Finite independent opportunity. No parent joins, standing loop or goal-wide capacity limit. */
export async function recover(s: GoalServices, bounds = { goals: 10, units: 20 }) {
  if (!Number.isSafeInteger(bounds.units) || bounds.units < 1 || bounds.units > 100) throw Error('invalid recovery bound');

  const due = await s.store.due(bounds.goals), outcomes: { goal: string; error?: string }[] = [];

  for (const { goal, actor } of due) {
    if (actor !== s.actor) continue;

    try { await reconcileGoal(s, goal); outcomes.push({ goal }); } catch (e) { outcomes.push({ goal, error: String(e) }); }
  }

  // Accepted units remain dispatch obligations independently of planning-wake completion.
  const rows = await s.store.pool.query(`select distinct g.id from gg_goals g join gg_units u on u.goal=g.id where g.actor=$1 and u.state<>'qualified' order by g.id limit $2`, [s.actor, bounds.goals]);
  let remaining = bounds.units;

  for (const { id } of rows.rows) {
    if (!remaining) break;

    try { remaining -= await dispatchReady(s, id, remaining); } catch (e) { outcomes.push({ goal: id, error: String(e) }); }
  }

  return outcomes;
}

export function goalReconcileV1(s: GoalServices) {
  return defineFactory({ id: 'grouped-goal-reconcile', version: 'v1', input: z.strictObject({ goal: z.string() }),
    output: z.union([z.strictObject({ kind: z.literal('planner-exhausted'), feedback: z.strictObject({ kind: z.literal('mechanical-rejection'), message: z.string() }) }), z.strictObject({ kind: z.literal('accepted'), revision: z.number() }), z.strictObject({ kind: z.literal('revision-conflict') })]),
    async compose(ctx) { return ctx.effect('reconcile', () => reconcileGoal(s, ctx.input.goal)); } });
}

export function featureV1(s: FeatureServices) {
  return defineFactory({ id: 'grouped-feature', version: 'v1', input: z.strictObject({ goal: z.string(), unit: unitSchema }),
    output: z.union([qualifiedResultSchema, z.strictObject({ kind: z.literal('findings'), reasons: z.array(z.string()) })]),
    async compose(ctx) { return ctx.effect('feature', () => runFeature(s, ctx.input.goal, ctx.input.unit)); } });
}
