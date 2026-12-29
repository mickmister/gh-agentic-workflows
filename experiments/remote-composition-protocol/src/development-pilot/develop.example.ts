// Compile-only, single-job example. The worker bindings are at the bottom.
import { defineAgent, toolDefinition } from '@tanstack/ai';
import { defineHarness, type HarnessHost } from '@tanstack/ai-harness';
import { createWorkflow } from '@tanstack/workflow-core';
import { z } from 'zod';

const commitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const candidate = z.strictObject({ commit: commitId });
const report = candidate.extend({ passed: z.boolean(), summary: z.string().min(1) });
const verdict = candidate.extend({ approved: z.boolean(), findings: z.array(z.string().min(1)) });
const feedback = z.strictObject({ suggestions: z.array(z.string()) });

// Keep the tool list stable. Only the requested submission counts for this step.
const implementerHarness = defineHarness({
  name: 'implementer',
  systemPrompts: ['Implement the goal. Repair reported defects. Commit only the requested changes.'],
  tools: [
    toolDefinition({ name: 'submit_implementation', description: 'Identify the candidate commit.', inputSchema: candidate }),
    toolDefinition({ name: 'submit_environment_feedback', description: 'Suggest environment improvements.', inputSchema: feedback }),
  ],
  agents: [defineAgent({
    name: 'opencode', description: 'Edit the working tree',
    inputSchema: z.object({ stepId: z.string(), message: z.string(), submit: z.enum(['submit_implementation', 'submit_environment_feedback']) }),
    run: async (ctx): Promise<unknown> => runOpenCode(implementerHarness, ctx.input, ctx.abortSignal),
  })],
});

const testerHarness = defineHarness({
  name: 'tester',
  systemPrompts: ['Test the exact commit against the goal without changing it. Report coverage and reproducible failures.'],
  tools: [
    toolDefinition({ name: 'submit_tests', description: 'Report independent test results.', inputSchema: report }),
    toolDefinition({ name: 'submit_environment_feedback', description: 'Suggest environment improvements.', inputSchema: feedback }),
  ],
  agents: [defineAgent({
    name: 'opencode', description: 'Test the candidate',
    inputSchema: z.object({ stepId: z.string(), message: z.string(), submit: z.enum(['submit_tests', 'submit_environment_feedback']) }),
    run: async (ctx): Promise<unknown> => runOpenCode(testerHarness, ctx.input, ctx.abortSignal),
  })],
});

const reviewerHarness = defineHarness({
  name: 'reviewer',
  systemPrompts: ['Inspect the exact commit and test evidence without editing. Approve only when no findings remain.'],
  tools: [
    toolDefinition({ name: 'submit_review', description: 'Return a verdict and actionable findings.', inputSchema: verdict }),
    toolDefinition({ name: 'submit_environment_feedback', description: 'Suggest environment improvements.', inputSchema: feedback }),
  ],
  agents: [defineAgent({
    name: 'opencode', description: 'Review the candidate',
    inputSchema: z.object({ stepId: z.string(), message: z.string(), submit: z.enum(['submit_review', 'submit_environment_feedback']) }),
    run: async (ctx): Promise<unknown> => runOpenCode(reviewerHarness, ctx.input, ctx.abortSignal),
  })],
});

export const development = createWorkflow({
  id: 'develop', version: 'v1', input: z.strictObject({ goal: z.string().min(1) }),
}).handler(async ctx => {
  const { goal } = ctx.input;
  const implementer = await host.open(implementerHarness, { threadId: `${ctx.runId}:implementer` });
  const tester = await host.open(testerHarness, { threadId: `${ctx.runId}:tester` });
  const reviewer = await host.open(reviewerHarness, { threadId: `${ctx.runId}:reviewer` });
  const team = { implementer, tester, reviewer };
  const participants = new Set<keyof typeof team>();
  let message = goal;
  let outcome: Outcome = { status: 'blocked', reason: 'Repair limit reached' };

  try {
    for (const round of [1, 2]) {
      participants.add('implementer');
      const { commit } = await ctx.step(`implement-${round}`, async step => {
        const submission = await implementer.agents.opencode.run({ stepId: step.id, message, submit: 'submit_implementation' });

        return candidate.parse(submission);
      });
      const checks = await ctx.step(`checks-${round}`, step => checkCommit(commit, step.signal));

      if (checks.commit !== commit) throw Error('Checks target another commit');

      if (!checks.passed) {
        message = `Fix the checks for ${commit}: ${checks.summary}`;
        continue;
      }

      participants.add('tester');
      const tests = await ctx.step(`test-${round}`, async step => {
        const submission = await tester.agents.opencode.run({
          stepId: step.id, submit: 'submit_tests', message: `Test ${commit} against: ${goal}`,
        });

        return report.parse(submission);
      });

      if (tests.commit !== commit) throw Error('Test report targets another commit');

      if (!tests.passed) {
        message = `Repair ${commit}: ${tests.summary}`;
        continue;
      }

      participants.add('reviewer');
      const decision = await ctx.step(`review-${round}`, async step => {
        const submission = await reviewer.agents.opencode.run({
          stepId: step.id, submit: 'submit_review',
          message: `Review ${commit} against: ${goal}\nIndependent tests: ${tests.summary}`,
        });

        return verdict.parse(submission);
      });

      if (decision.commit !== commit) throw Error('Review targets another commit');

      if (decision.approved && !decision.findings.length) {
        const current = await ctx.step(`verify-${round}`, step => currentCleanCommit(step.signal));

        if (current !== commit) throw Error('Candidate changed after review');

        outcome = { status: 'approved', commit };
        break;
      }

      message = `Repair ${commit}: ${decision.findings.join('\n') || 'Review declined'}`;
    }
  } catch (error) {
    outcome = { status: 'blocked', reason: error instanceof Error ? error.message : 'Development failed' };
  }

  // Record the result before sending a separate follow-up to each original conversation.
  const main = await ctx.step('record-outcome', () => outcome);
  const interviews = [];

  for (const role of participants) {
    const response = await ctx.step(`interview-${role}`, async step => {
      try {
        const submission = await team[role].agents.opencode.run({
          stepId: step.id, submit: 'submit_environment_feedback',
          message: 'Work is complete. What tools or instructions would improve your environment?',
        });

        return feedback.parse(submission);
      } catch {
        return { unavailable: true };
      }
    });

    interviews.push({ role, response });
  }

  return { main, interviews };
});

// The single-job worker owns host cleanup and one CLI conversation per run and role.
// Its bridge forwards prompts/tools, names the expected tool in each message, enforces
// read-only interviews and returns only tool arguments accepted for this run, role and step.
type Outcome = { status: 'approved'; commit: string } | { status: 'blocked'; reason: string };
declare const host: HarnessHost;
declare function runOpenCode(
  harness: typeof implementerHarness | typeof testerHarness | typeof reviewerHarness,
  input: { stepId: string; message: string; submit: string },
  signal?: AbortSignal,
): Promise<unknown>;
declare function checkCommit(commit: string, signal: AbortSignal): Promise<z.infer<typeof report>>;
declare function currentCleanCommit(signal: AbortSignal): Promise<string>;
