// Compile-only, one development job. No host, container or model starts on import.
import { toolDefinition, type ChatMiddleware } from '@tanstack/ai';
import { defineHarness, definePlugin, type ChatTurnResult, type HarnessHost, type HarnessRunContext, type Operation } from '@tanstack/ai-harness';
import { opencodeText } from '@tanstack/ai-opencode';
import { defineSandbox, withSandbox } from '@tanstack/ai-sandbox';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { createWorkflow } from '@tanstack/workflow-core';
import { z } from 'zod';

const commitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const candidate = z.strictObject({ commit: commitId });
const report = candidate.extend({ passed: z.boolean(), summary: z.string().min(1) });
const verdict = candidate.extend({ approved: z.boolean(), findings: z.array(z.string().min(1)) });
const feedback = z.strictObject({ suggestions: z.array(z.string()) });

// The worker supplies an image with the CLI and project tools. Credentials stay out of the image.
const sandbox = defineSandbox({
  id: 'development',
  provider: dockerSandbox({ image: 'alohak/opencode:local', publishPorts: [4096] }),
  lifecycle: { reuse: 'thread', destroyOnComplete: false },
});

const implementerHarness = defineHarness({
  name: 'implementer',
  adapter: opencodeText('openai/gpt-6.1-sol', { permissionMode: 'acceptEdits' }),
  middleware: [withSandbox(sandbox)],
  plugins: () => [continuity],
  systemPrompts: ['Implement the goal. Repair reported defects. Commit only the requested changes.'],
  tools: [
    toolDefinition({ name: 'submit_implementation', description: 'Identify the candidate commit.', inputSchema: candidate })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_implementation', candidate.parse(args))),
    toolDefinition({ name: 'submit_environment_feedback', description: 'Suggest environment improvements.', inputSchema: feedback })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_environment_feedback', feedback.parse(args))),
  ],
});

const testerHarness = defineHarness({
  name: 'tester',
  adapter: opencodeText('openai/gpt-6.1-sol'),
  middleware: [withSandbox(sandbox)],
  plugins: () => [continuity],
  systemPrompts: ['Test the exact commit against the goal without changing it. Report coverage and reproducible failures.'],
  tools: [
    toolDefinition({ name: 'submit_tests', description: 'Report independent test results.', inputSchema: report })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_tests', report.parse(args))),
    toolDefinition({ name: 'submit_environment_feedback', description: 'Suggest environment improvements.', inputSchema: feedback })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_environment_feedback', feedback.parse(args))),
  ],
});

const reviewerHarness = defineHarness({
  name: 'reviewer',
  adapter: opencodeText('openai/gpt-6.3-astra'),
  middleware: [withSandbox(sandbox)],
  plugins: () => [continuity],
  systemPrompts: ['Inspect the exact commit and test evidence without editing. Approve only when no findings remain.'],
  tools: [
    toolDefinition({ name: 'submit_review', description: 'Return a verdict and actionable findings.', inputSchema: verdict })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_review', verdict.parse(args))),
    toolDefinition({ name: 'submit_environment_feedback', description: 'Suggest environment improvements.', inputSchema: feedback })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_environment_feedback', feedback.parse(args))),
  ],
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
        const turn = implementer.send(`${message}\nUse submit_implementation.`, { inputId: step.id });

        return candidate.parse(await submitted(turn, 'submit_implementation', step.signal));
      });
      const checks = await ctx.step(`checks-${round}`, step => checkCommit(commit, step.signal));

      if (checks.commit !== commit) throw Error('Checks target another commit');

      if (!checks.passed) {
        message = `Fix the checks for ${commit}: ${checks.summary}`;
        continue;
      }

      const tests = await ctx.step(`test-${round}`, async step => {
        await prepareCandidate(tester.threadId, commit, step.signal);
        participants.add('tester');
        const turn = tester.send(`Test ${commit} against: ${goal}\nUse submit_tests.`, { inputId: step.id });

        return report.parse(await submitted(turn, 'submit_tests', step.signal));
      });

      if (tests.commit !== commit) throw Error('Test report targets another commit');

      if (!tests.passed) {
        message = `Repair ${commit}: ${tests.summary}`;
        continue;
      }

      const decision = await ctx.step(`review-${round}`, async step => {
        await prepareCandidate(reviewer.threadId, commit, step.signal);
        participants.add('reviewer');
        const turn = reviewer.send(`Review ${commit} against: ${goal}\nTests: ${tests.summary}\nUse submit_review.`, { inputId: step.id });

        return verdict.parse(await submitted(turn, 'submit_review', step.signal));
      });

      if (decision.commit !== commit) throw Error('Review targets another commit');

      if (decision.approved && !decision.findings.length) {
        await ctx.step(`verify-${round}`, step => verifyCleanCandidates(commit, step.signal));
        outcome = { status: 'approved', commit };
        break;
      }

      message = `Repair ${commit}: ${decision.findings.join('\n') || 'Review declined'}`;
    }
  } catch (error) {
    outcome = { status: 'blocked', reason: error instanceof Error ? error.message : 'Development failed' };
  }

  const main = await ctx.step('record-outcome', () => outcome);
  const interviews = [];

  for (const role of participants) {
    const response = await ctx.step(`interview-${role}`, async step => {
      try {
        const turn = team[role].send('Work is complete. Suggest improvements using submit_environment_feedback.', {
          inputId: step.id, overrides: { modelOptions: { permissionMode: 'default' } },
        });

        return feedback.parse(await submitted(turn, 'submit_environment_feedback', step.signal));
      } catch {
        return { unavailable: true };
      }
    });

    interviews.push({ role, response });
  }

  return { main, interviews };
});

// The adapter emits its native session ID. Reuse it only on this Harness thread.
const continuity = definePlugin({
  name: 'development/opencode-continuity',
  setup(ctx) {
    const state = ctx.state({ sessionId: '' });
    const middleware: ChatMiddleware<HarnessRunContext> = {
      name: 'opencode-session',
      async onConfig(context, config) {
        const { sessionId } = await state.get();

        if (active.get(context.context.run.runId)?.tool === 'submit_environment_feedback' && !sessionId) throw Error('No original conversation');

        if (sessionId) return { modelOptions: { ...config.modelOptions, sessionId } };
      },
      async onChunk(context, chunk) {
        if (chunk.type !== 'CUSTOM' || chunk.name !== 'opencode.session-id') return;

        const pending = active.get(context.context.run.runId);

        if (!pending) throw Error('Unexpected OpenCode turn');

        pending.observed = false;
        const { sessionId } = z.object({ sessionId: z.string().min(1) }).parse(chunk.value);
        const original = (await state.get()).sessionId;

        if (original && original !== sessionId) throw Error('OpenCode replaced the original session');

        if (!original) await state.update(() => ({ sessionId }));

        pending.observed = true;
      },
    };

    return { middleware: [middleware] };
  },
});

// One process, one job. The server tools use the Harness operation ID, never a model-supplied ID.
type Submission = { tool: string; observed: boolean; value?: unknown };
const active = new Map<string, Submission>();

function accept({ run }: HarnessRunContext, tool: string, value: unknown) {
  const pending = active.get(run.runId);

  if (!pending?.observed || pending.tool !== tool || pending.value !== undefined) throw Error('Unexpected or duplicate submission');

  pending.value = value;

  return { accepted: true };
}

async function submitted(turn: Operation<ChatTurnResult>, tool: string, signal: AbortSignal) {
  const pending: Submission = { tool, observed: false };

  const cancel = () => { void turn.cancel('Workflow step cancelled'); };

  active.set(turn.id, pending);
  signal.addEventListener('abort', cancel, { once: true });

  try {
    if (signal.aborted) cancel();

    await turn;
    signal.throwIfAborted();

    if (turn.status() !== 'completed' || !pending.observed || pending.value === undefined) throw Error(`Missing completed ${tool} submission`);

    return pending.value;
  } finally {
    signal.removeEventListener('abort', cancel);
    active.delete(turn.id);
  }
}

// Compile-only worker bindings. Provision credentials at runtime, enforce workspace access
// and interview read-only policy outside the model, then close the host and destroy containers.
type Outcome = { status: 'approved'; commit: string } | { status: 'blocked'; reason: string };
declare const host: HarnessHost;
declare function checkCommit(commit: string, signal: AbortSignal): Promise<z.infer<typeof report>>;
declare function prepareCandidate(threadId: string, commit: string, signal: AbortSignal): Promise<void>;
declare function verifyCleanCandidates(commit: string, signal: AbortSignal): Promise<void>;
