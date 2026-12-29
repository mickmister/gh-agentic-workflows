// Compile-only authoring example. No host, model, or workflow starts on import.
import { defineAgent, toolDefinition } from '@tanstack/ai';
import { defineHarness, type HarnessHost } from '@tanstack/ai-harness';
import { createWorkflow } from '@tanstack/workflow-core';
import { z } from 'zod';
import { profile, type DevelopmentRole } from './roles.js';

const candidate = toolDefinition({
  name: 'submit_implementation', description: 'Identify the exact candidate for checks.',
  inputSchema: z.strictObject({ commit: z.string().min(1) }),
});
const review = toolDefinition({
  name: 'submit_review', description: 'Review the specified commit.',
  inputSchema: z.strictObject({ commit: z.string(), approved: z.boolean(), findings: z.array(z.string()) }),
});
const testReport = toolDefinition({
  name: 'submit_tests', description: 'Report test coverage and failures for this commit.',
  inputSchema: z.strictObject({ commit: z.string(), passed: z.boolean(), summary: z.string().min(1) }),
});
const feedback = toolDefinition({
  name: 'submit_environment_feedback', description: 'Report environment improvements.',
  inputSchema: z.strictObject({ suggestions: z.array(z.string()) }),
});
const request = z.strictObject({ goal: z.string().min(1) });
const outcome = z.discriminatedUnion('status', [
  z.object({ status: z.literal('approved'), commit: z.string() }),
  z.object({ status: z.literal('blocked'), reason: z.string() }),
]);
const turn = z.object({ stepId: z.string(), message: z.string(), submit: z.enum([candidate.name, review.name, testReport.name, feedback.name]) });

// Deployment boundary, not a TanStack API. The CLI plugin keeps a stable tool set per role.
// It must return only accepted tool arguments for this thread/run, never final chat text.
const tools = { implementer: candidate, tester: testReport, reviewer: review };

interface Services {
  host: HarnessHost;
  plugins: NonNullable<Parameters<typeof defineHarness>[0]['plugins']>;
  cli: (role: DevelopmentRole, threadId: string, agent: ReturnType<typeof profile>,
    submissions: readonly (typeof tools[DevelopmentRole] | typeof feedback)[]) => {
    run(input: z.infer<typeof turn>, signal?: AbortSignal): Promise<unknown>;
  };
  checks(commit: string, signal: AbortSignal): Promise<{ passed: boolean; summary: string }>;
}

// Bind one instance per single-job run. The caller owns host cleanup.
export async function develop(services: Services, runId: string) {
  const thread = (role: DevelopmentRole) => `${runId}:${role}`;

  function codingAgent<R extends DevelopmentRole>(role: R) {
    const primary = tools[role];
    const cli = services.cli(role, thread(role), profile(role), [primary, feedback]);
    const inputSchema = turn.extend({ submit: z.enum([primary.name, feedback.name]) });

    return defineAgent({
      name: role, description: `Continue the ${role} conversation`, inputSchema,
      run: ctx => cli.run({ ...ctx.input, message: `${ctx.input.message}\nUse ${ctx.input.submit} to submit your result.` }, ctx.abortSignal),
    });
  }

  // One definition, three independent root conversations. Only the workflow gets handles.
  const harness = defineHarness({
    name: 'development', plugins: services.plugins,
    agents: [codingAgent('implementer'), codingAgent('tester'), codingAgent('reviewer')],
  });
  const open = (role: DevelopmentRole) => services.host.open(harness, { threadId: thread(role) });
  const { implementer } = (await open('implementer')).agents;
  const { tester } = (await open('tester')).agents;
  const { reviewer } = (await open('reviewer')).agents;

  return createWorkflow({ id: 'develop', version: 'v1', input: request }).handler(async ctx => {
    if (ctx.runId !== runId) throw Error('Wrong session binding');

    const { goal } = ctx.input;
    let message = goal;
    let result: z.infer<typeof outcome> = { status: 'blocked', reason: 'Repair limit reached' };
    let tested = false;
    let reviewed = false;

    try {
      for (const round of [1, 2]) {
        const { commit } = await ctx.step(`implement-${round}`, async step => {
          const submitted = await implementer.run({ stepId: step.id, message, submit: candidate.name });

          return candidate.inputSchema.parse(submitted);
        });
        const checks = await ctx.step(`checks-${round}`, step => services.checks(commit, step.signal));

        if (!checks.passed) {
          message = `Fix the checks for ${commit}: ${checks.summary}`;
          continue;
        }

        tested = true;
        const report = await ctx.step(`test-${round}`, async step => {
          const submitted = await tester.run({ stepId: step.id, message: `Test ${commit} against: ${goal}`, submit: testReport.name });
          const value = testReport.inputSchema.parse(submitted);

          if (value.commit !== commit) throw Error('Test report targets another commit');

          return value;
        });

        if (!report.passed) {
          message = `Repair ${commit}: ${report.summary}`;
          continue;
        }

        reviewed = true;
        const verdict = await ctx.step(`review-${round}`, async step => {
          const submitted = await reviewer.run({ stepId: step.id, message: `Review ${commit} against: ${goal}`, submit: review.name });
          const value = review.inputSchema.parse(submitted);

          if (value.commit !== commit) throw Error('Review targets another commit');

          return value;
        });

        if (verdict.approved && !verdict.findings.length) {
          result = { status: 'approved', commit };
          break;
        }

        message = `Repair ${commit}: ${verdict.findings.join('\n')}`;
      }
    } catch (error) {
      result = { status: 'blocked', reason: error instanceof Error ? error.message : 'Development failed' };
    }

    const main = await ctx.step('record-outcome', () => outcome.parse(result));
    const interviews = [];

    for (const [role, agent] of Object.entries({ implementer, ...(tested ? { tester } : {}), ...(reviewed ? { reviewer } : {}) })) {
      const interview = await ctx.step(`interview-${role}`, async step => {
        try {
          const submitted = await agent.run({
            stepId: step.id,
            message: 'Work is complete. What tools or instructions would improve your environment?',
            submit: feedback.name,
          });

          return feedback.inputSchema.parse(submitted);
        } catch {
          return { unavailable: true };
        }
      });

      interviews.push({ role, interview });
    }

    return { main, interviews };
  });
}
