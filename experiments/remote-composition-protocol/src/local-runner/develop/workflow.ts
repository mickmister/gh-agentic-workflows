import { createWorkflow } from '@tanstack/workflow-core';
import { z } from 'zod';
import {
  assertChanges, assertWork, candidateSchema, changesSchema, checkSchema, inputSchema,
  integratedSchema, reviewSchema, workSchema,
  type Changes, type DevelopPorts, type Role,
} from './contracts.js';

type Main = { status: 'integrated'; commit: string } | { status: 'blocked'; reason: string };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
// Contracts are JSON-only. Never lend journal/workflow objects to a mutable port.
const snapshot = <T>(value: T): T => structuredClone(value);

/** Native definition only: the trusted caller supplies its own store, drive and run claim.
 * No agent constructors, database imports, backend selection or implicit host.
 */
export function createDevelopWorkflow(ports: DevelopPorts, options: { maxRounds?: number } = {}) {
  const maxRounds = options.maxRounds ?? 6;

  if (!Number.isSafeInteger(maxRounds) || maxRounds < 1) throw Error('maxRounds must be a positive safe integer');

  if (!ports?.workspace?.prepare || !ports.workspace.candidate || !ports.workspace.check || !ports.workspace.integrate ||
      !ports.agents?.implement || !ports.agents.review || !ports.agents.interview) throw Error('Develop unavailable: trusted workspace and agent host required');

  return createWorkflow({ id: 'develop', version: 'v1', input: inputSchema, defaultStepRetry: { maxAttempts: 1 } }).handler(async ctx => {
    // Journal failures as data as well as successes: replay must not retry uncertain effects.
    const operation = async <T>(id: string, schema: z.ZodType<T>, run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      const result = await ctx.step(id, async step => {
        try { return { ok: true as const, value: snapshot(schema.parse(await run(step.signal))) }; }
        catch (error) { return { ok: false as const, error: message(error) }; }
      });

      if (!result || typeof result.ok !== 'boolean') throw Error(`Missing structured result: ${id}`);

      if (!result.ok) throw Error(`${id}: ${result.error}`);

      // Validate replayed values too, rather than trusting old journal contents.
      return snapshot(schema.parse(result.value));
    };

    const input = snapshot(ctx.input);
    const participants = new Set<Role>();
    let work: z.infer<typeof workSchema> | undefined;
    let main: Main = { status: 'blocked', reason: 'Repair rounds exhausted' };

    try {
      if (input.runId !== ctx.runId) throw Error('Input runId must match native runId');

      work = await operation('prepare', workSchema, () => ports.workspace.prepare(snapshot(input)));

      if (work.runId !== input.runId) throw Error('Prepared work runId mismatch');

      const prepared = work;
      let previous: Changes | undefined;
      let feedback = '';

      for (let round = 1; round <= maxRounds; round++) {
        participants.add('implementer');
        const changes = await operation(`implement-${round}`, changesSchema, signal => ports.agents.implement(snapshot({ work: prepared, task: input.task, round, feedback }), signal));

        assertChanges(prepared, changes, previous);
        previous = changes;
        const candidate = await operation(`candidate-${round}`, candidateSchema, () => ports.workspace.candidate(snapshot(prepared), snapshot(changes)));

        assertWork(prepared, candidate.work);

        const expected = changes.changes[0];
        const actual = candidate.changes.changes[0];

        if (candidate.changes.taskId !== changes.taskId || actual.repo !== expected.repo || actual.base !== expected.base ||
            actual.commits.length !== expected.commits.length || actual.commits.some((commit, index) => commit !== expected.commits[index])) throw Error('Candidate changes mismatch');

        const candidateCommit = candidate.commit;

        if (candidateCommit === prepared.base) throw Error('Candidate commit must differ from original base');

        const check = await operation(`check-${round}`, checkSchema, () => ports.workspace.check(snapshot(candidate)));

        if (check.commit !== candidateCommit) throw Error('Stale check commit');

        if (!check.ok) {
          feedback = check.summary;
          continue;
        }

        participants.add('reviewer');
        const review = await operation(`review-${round}`, reviewSchema, signal => ports.agents.review(snapshot({ candidate, check, task: input.task, round }), signal));

        if (review.commit !== candidateCommit) throw Error('Stale review commit');

        if (review.decision === 'revise') {
          feedback = review.feedback;
          continue;
        }

        const integrated = await operation('integrate', integratedSchema, () => {
          // Recheck against the original identity at the last boundary before the effect.
          if (candidate.commit !== candidateCommit || candidateCommit === prepared.base ||
              check.commit !== candidateCommit || !check.ok || review.commit !== candidateCommit ||
              review.decision !== 'approve') throw Error('Integration evidence mismatch');

          return ports.workspace.integrate(snapshot(candidate), snapshot(check), snapshot(review));
        });

        if (integrated.commit !== candidateCommit) throw Error('Integrated commit mismatch; integration state uncertain');

        main = { status: 'integrated', commit: integrated.commit };
        break;
      }
    } catch (error) {
      main = { status: 'blocked', reason: message(error) };
    }

    const recorded = await ctx.step('record-main', () => main);
    const interviews: Array<{ role: Role; status: 'completed'; response: string } | { role: Role; status: 'failed'; error: string }> = [];

    // Main is durable before any exit interview; interview failure cannot revise it.
    for (const role of participants) {
      try {
        const response = await operation(`interview-${role}`, z.string(), signal => ports.agents.interview({ runId: input.runId, role, cwd: work!.cwd }, signal));

        interviews.push({ role, status: 'completed', response });
      } catch (error) {
        interviews.push({ role, status: 'failed', error: message(error) });
      }
    }

    return { main: recorded, interviews };
  });
}
