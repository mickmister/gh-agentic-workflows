// Compile-only, one development job. No host, container or model starts on import.
import { toolDefinition, type ChatMiddleware } from '@tanstack/ai';
import { defineHarness, definePlugin, type ChatTurnResult, type HarnessHost, type HarnessRunContext, type Operation } from '@tanstack/ai-harness';
import { opencodeText } from '@tanstack/ai-opencode';
import { defineSandbox, withSandbox } from '@tanstack/ai-sandbox';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { createWorkflow } from '@tanstack/workflow-core';
import { z } from 'zod';
import { assertCandidate, assertSameChanges, taskChangesSchema, resolveWorkspace, workspaceSource } from './workspace-ranges.js';

type TaskChanges = z.infer<typeof taskChangesSchema>;
type Repositories = Awaited<ReturnType<typeof resolveWorkspace>>;
const candidate = taskChangesSchema;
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
  systemPrompts: ['Implement the goal across the supplied repositories. Submit only repositories changed for this task: each repo, explicit task base, and ordered full commit SHAs. Prefer one commit per edited repo; a readable series is allowed. Never include unrelated branch commits. On repair, resubmit the complete task-specific change set, not just the repair delta.'],
  tools: [
    toolDefinition({ name: 'submit_implementation', description: 'Identify exactly this task and its changed repositories and ordered commits.', inputSchema: candidate })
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
  systemPrompts: ['Test the exact workspace together without changing it. Report the exact taskId and changes, coverage and reproducible failures.'],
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
  systemPrompts: ['Review exactly the ordered task commit series and cross-repository interactions without editing. Return the exact taskId and changes. Approve only when no findings remain.'],
  tools: [
    toolDefinition({ name: 'submit_review', description: 'Return a verdict and actionable findings.', inputSchema: verdict })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_review', verdict.parse(args))),
    toolDefinition({ name: 'submit_environment_feedback', description: 'Suggest environment improvements.', inputSchema: feedback })
      .server<HarnessRunContext>((args, ctx) => accept(ctx.context, 'submit_environment_feedback', feedback.parse(args))),
  ],
});

export const development = createWorkflow({
  id: 'develop', version: 'v3', input: z.strictObject({ taskId: z.string().trim().min(1).max(200), goal: z.string().min(1), source: workspaceSource }),
}).handler(async ctx => {
  const { taskId, goal, source } = ctx.input;
  // Discover membership only: branch history does not define task-specific commits.
  const start = await ctx.step('discover-workspace', () => resolveWorkspace(source));
  const implementer = await host.open(implementerHarness, { threadId: `${ctx.runId}:implementer` });
  const tester = await host.open(testerHarness, { threadId: `${ctx.runId}:tester` });
  const reviewer = await host.open(reviewerHarness, { threadId: `${ctx.runId}:reviewer` });
  const team = { implementer, tester, reviewer };
  const participants = new Set<keyof typeof team>();
  let message = `${goal}\nTask: ${taskId}\nWorkspace membership: ${JSON.stringify(start)}\nSubmit only changed repos as {taskId, changes:[{repo,base,commits:[ordered full SHAs]}]}. Prefer one commit per edited repo. Head is the last listed commit.`;
  let outcome: Outcome = { status: 'blocked', reason: 'Repair limit reached' };

  try {
    await ctx.step('checkout', step => prepareTaskWorkspace(implementer.threadId, taskId, start, step.signal));

    for (const round of [1, 2]) {
      const changes = await ctx.step(`implement-${round}`, async step => {
        participants.add('implementer');
        const turn = implementer.send(`${message}\nUse submit_implementation.`, { inputId: step.id });
        const proposed = candidate.parse(await submitted(turn, 'submit_implementation', step.signal));

        assertCandidate(start, taskId, proposed);

        return proposed;
      });
      const checks = await ctx.step(`checks-${round}`, async step => report.parse(await checkTaskChanges(changes, step.signal)));

      assertSameChanges(changes, { taskId: checks.taskId, changes: checks.changes });
      const scope = JSON.stringify(changes);

      if (!checks.passed) {
        message = `Fix the checks for ${scope}: ${checks.summary}`;
        continue;
      }

      const tests = await ctx.step(`test-${round}`, async step => {
        await materializeTaskChanges(tester.threadId, changes, step.signal);
        participants.add('tester');
        const turn = tester.send(`Test ${scope} against: ${goal}\nUse submit_tests.`, { inputId: step.id });

        return report.parse(await submitted(turn, 'submit_tests', step.signal));
      });

      assertSameChanges(changes, { taskId: tests.taskId, changes: tests.changes });

      if (!tests.passed) {
        message = `Repair ${scope}: ${tests.summary}`;
        continue;
      }

      const decision = await ctx.step(`review-${round}`, async step => {
        await materializeTaskChanges(reviewer.threadId, changes, step.signal);
        participants.add('reviewer');
        const turn = reviewer.send(`Review ${scope} against: ${goal}\nTests: ${tests.summary}\nUse submit_review.`, { inputId: step.id });

        return verdict.parse(await submitted(turn, 'submit_review', step.signal));
      });

      assertSameChanges(changes, { taskId: decision.taskId, changes: decision.changes });

      if (decision.approved && !decision.findings.length) {
        await ctx.step(`verify-${round}`, step => verifyCleanCandidates(changes, step.signal));
        outcome = { status: 'approved', ...changes };
        break;
      }

      message = `Repair ${scope}: ${decision.findings.join('\n') || 'Review declined'}`;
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
type Outcome = ({ status: 'approved' } & TaskChanges) | { status: 'blocked'; reason: string };
declare const host: HarnessHost;
// Worker creates isolated TASK checkouts, not a branch-derived range. It records task bases,
// verifies each exact parent chain (base -> commits[0] -> ...), and rejects unrelated commits,
// extra/missing task commits, dirty state and unlisted changed repos. Bases must match the
// recorded task start across repairs; every submission covers the complete task, not a delta. One commit per edited repo
// is preferred; a readable ordered series is valid. Head is implicit: commits.at(-1).
// Check/transfer/verification must enforce completeness against actual isolated task state,
// not merely trust submitted strings or enumerate all branch/workspace history.
declare function prepareTaskWorkspace(threadId: string, taskId: string, repositories: Repositories, signal: AbortSignal): Promise<void>;
declare function checkTaskChanges(changes: TaskChanges, signal: AbortSignal): Promise<z.infer<typeof report>>;
declare function materializeTaskChanges(threadId: string, changes: TaskChanges, signal: AbortSignal): Promise<void>;
declare function verifyCleanCandidates(changes: TaskChanges, signal: AbortSignal): Promise<void>;
