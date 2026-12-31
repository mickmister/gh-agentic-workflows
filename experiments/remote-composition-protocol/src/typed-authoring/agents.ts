import { createMiddleware } from '@tanstack/workflow-core';
import type { WorkflowCtx } from '@tanstack/workflow-core';
import type { AnyHarness, HarnessHost } from '@tanstack/ai-harness';
import { z } from 'zod';

/** Configuration stays native. The thunk delays adapter/plugin/sandbox construction. */
export type Role<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> = {
  harness: () => AnyHarness;
  input: I;
  output: O;
  prompt: (input: z.output<I>) => string;
};

type Catalog = Record<string, Role<z.ZodType<any>, z.ZodType<any>>>;
export type Agents<C extends Catalog> = {
  readonly [K in keyof C]: {
    /** id is a native step ID; choose a distinct stable ID for each segment. */
    run(id: string, input: z.input<C[K]['input']>): Promise<z.output<C[K]['output']>>;
  };
};

/** One lazy session per used role per workflow evaluation, never a global agent cache.
 * Host lifecycle, authorization, credentials and sandbox cleanup belong to the worker.
 */
export function workflowAgents<const C extends Catalog>(catalog: C, host: Pick<HarnessHost, 'open'>) {
  return createMiddleware<WorkflowCtx>().server<{ agents: Agents<C> }>(async ({ ctx, next }) => {
    const agents = Object.create(null) as Agents<C>;

    for (const name of Object.keys(catalog)) {
      const role = catalog[name];
      let session: ReturnType<HarnessHost['open']> | undefined;
      let busy = false;

      Object.defineProperty(agents, name, { enumerable: true, value: {
        async run(id: string, raw: unknown) {
          const input = role.input.parse(raw);
          const value = await ctx.step(id, async step => {
            if (busy) throw Error(`Concurrent segments for role ${name} are not supported`);

            busy = true;

            try {
              step.signal.throwIfAborted();
              session ??= host.open(role.harness(), { threadId: JSON.stringify([ctx.runId, name]) });
              const opened = await session;

              step.signal.throwIfAborted();
              const turn = opened.send(role.prompt(input), { inputId: step.id, outputSchema: role.output });

              const cancel = () => { void turn.cancel('Workflow step cancelled'); };

              step.signal.addEventListener('abort', cancel, { once: true });

              try {
                if (step.signal.aborted) cancel();

                const result = await turn;

                step.signal.throwIfAborted();

                if (turn.status() !== 'completed') throw Error('Agent turn did not complete');

                // Presence is independent of schema defaults, optional values and catch handlers.
                if (result.structured === undefined) throw Error('Missing structured agent response');

                // Never interpret final text as a decision.
                role.output.parse(result.structured);

                // Journal the schema input, not transformed output: replay must not
                // apply a schema transform to an already transformed value.
                return result.structured;
              } finally {
                step.signal.removeEventListener('abort', cancel);
              }
            } finally {
              busy = false;
            }
          });

          // Replay skips the callback: reject absent journal values before any schema fallback.
          if (value === undefined) throw Error('Missing structured agent response in journal');

          return role.output.parse(value);
        },
      } });
    }

    return next({ context: { agents } });
  });
}

// Type-only convenience for helpers that also use native step/waitForEvent.
export type AgentContext<C extends Catalog> = WorkflowCtx & { agents: Agents<C> };

export const reviewSchema = z.strictObject({
  candidate: z.string().min(1),
  approved: z.boolean(),
  findings: z.array(z.string().min(1)),
}).refine(value => !value.approved || value.findings.length === 0, 'Approval cannot contain findings');
export type Review = z.infer<typeof reviewSchema>;

/** Composite evidence, not methodology approval. Each reviewer must return a typed
 * decision for this exact candidate. Missing reviewers never imply approval.
 */
export async function reviewTogether(candidate: string, reviewers: readonly (() => Promise<Review>)[]) {
  if (!reviewers.length) throw Error('At least one reviewer is required');

  const reviews: Review[] = [];

  for (const reviewer of reviewers) {
    const review = reviewSchema.parse(await reviewer());

    if (review.candidate !== candidate) throw Error('Review candidate mismatch');

    reviews.push(review);
  }

  return { candidate, approved: reviews.every(review => review.approved), reviews };
}
