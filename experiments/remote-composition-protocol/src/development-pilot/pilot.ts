import { randomUUID } from 'node:crypto';
import { createHarnessHost, defineHarness } from '@tanstack/ai-harness';
import { memoryPersistence } from '@tanstack/ai-persistence';
import { createWorkflow } from '@tanstack/workflow-core';
import { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } from '@tanstack/workflow-runtime';
import { z } from 'zod';
import { outcomeSchema, type Evidence, type Role, type Transport } from './opencode.js';
import { runProcess } from './process.js';
import { childEnvironment } from './environment.js';
import { snapshotCandidate } from './candidate.js';
import { AGENT_NAME, openCodePlugin } from './plugin.js';

export const PIN = Object.freeze({ id: 'disposable-development-pilot', version: 'v1' });
const mainSchema = z.object({ ok: z.boolean(), rounds: z.number().int(), error: z.string().optional() });

export type MainOutcome = z.infer<typeof mainSchema>;
export const INTERVIEW = 'Read-only environment interview, separate from the completed task. Do not edit files or run commands. Based only on this original session, report environment/tool friction, missing capabilities, and uncertainty. Do not include credentials, private reasoning, or raw transcripts.';

export async function checkFixture(cwd: string, signal: AbortSignal, timeoutMs: number) {
  const candidate = await snapshotCandidate(cwd);
  // Execute only trusted fixed code and a parsed number. Never import agent-written files.
  const result = await runProcess(process.execPath, ['--input-type=module', '-e',
    'import assert from "node:assert/strict"; assert.equal(Number(process.argv[1]), 42);', String(candidate.value)],
  { cwd, signal, timeoutMs, env: childEnvironment() });

  return { ok: result.code === 0, candidate: candidate.source, ...result };
}

/** One in-process job. No runtime selection, delegation, persistence server or recovery replay. */
export async function runPilot(options: {
  cwd: string; transport: Transport; evidence: Evidence; signal?: AbortSignal; timeoutMs?: number;
}) {
  const timeoutMs = options.timeoutMs ?? 60_000;

  if (!Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 300_000) throw Error('Invalid timeout');

  await snapshotCandidate(options.cwd);
  const host = createHarnessHost({ persistence: memoryPersistence() });
  const sessions: Partial<Record<Role, string>> = {};
  const runId = randomUUID();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const totalTimer = setTimeout(cancel, timeoutMs * 8);
  const signal = controller.signal;
  const evidence = options.evidence;

  options.signal?.addEventListener('abort', cancel, { once: true });

  if (options.signal?.aborted) cancel();

  const threads: Readonly<Record<string, Role>> = Object.freeze({
    [`${runId}-implementer`]: 'implementer', [`${runId}-reviewer`]: 'reviewer',
  });
  const harness = defineHarness({ name: 'isolated-development-pilot-v1',
    plugins: () => [openCodePlugin({ threads, cwd: options.cwd, timeoutMs, signal,
      transport: options.transport, evidence, sessions })],
    durability: { maxAttempts: 1, timeoutMs } });
  const handles = {
    implementer: await host.open(harness, { threadId: `${runId}-implementer` }),
    reviewer: await host.open(harness, { threadId: `${runId}-reviewer` }),
  };

  const turn = async (role: Role, phase: 'main' | 'interview', prompt: string) => {
    const prior = new Set(handles[role].agentRuns().map(run => run.operationId));
    const receipt = await host.submit({ harness, threadId: `${runId}-${role}`,
      input: { op: 'agent', agent: AGENT_NAME, input: { role, phase, prompt } } });

    if (receipt.status === 'rejected') throw Error('Harness rejected direct agent operation');

    await host.recover(`${runId}-${role}`);
    let operationId = receipt.operationId;
    const admittedAt = Date.now();

    while (!operationId && Date.now() - admittedAt < timeoutMs) {
      operationId = handles[role].agentRuns().find(run => !prior.has(run.operationId))?.operationId;

      if (!operationId) await new Promise(resolve => setTimeout(resolve, 5));
    }

    if (!operationId) throw Error('Harness admission timeout');

    const operation = handles[role].agentRun(operationId);

    if (!operation) throw Error('Missing Harness operation');

    let timer: ReturnType<typeof setTimeout> | undefined;

    const abort = () => { void operation.cancel('pilot cancelled'); };

    if (phase === 'main') signal.addEventListener('abort', abort, { once: true });

    try {
      if (phase === 'main' && signal.aborted) throw Error('cancelled');

      return await Promise.race([Promise.resolve(operation), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { void operation.cancel('turn timeout'); reject(Error('turn timeout')); }, timeoutMs + 1000);
      })]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  };

  let main: MainOutcome = { ok: false, rounds: 0, error: 'Workflow did not complete' };
  const interviews: Partial<Record<Role, { ok: boolean; error?: string }>> = {};
  const store = inMemoryWorkflowExecutionStore();
  const workflow = createWorkflow(PIN).handler(async ctx => {
    let feedback = 'Implement answer.mjs so answer() returns 42. Only allowed source: export const answer = () => INTEGER; (0 through 999, optional final newline). Do not modify answer.test.mjs. No shell, delegation, network, deployment, commits, or secrets.';

    try {
      for (let round = 1; round <= 2; round++) {
        main.rounds = round;
        await ctx.step(`implement-round-${round}`, () => turn('implementer', 'main', `${feedback}\nReturn only JSON {"status":"implemented","summary":"..."}.`));
        const checks = await ctx.step(`checks-round-${round}`, () => checkFixture(options.cwd, signal, timeoutMs));

        await evidence(`checks-round-${round}`, checks);
        const review = outcomeSchema.parse(await ctx.step(`review-round-${round}`, async () => {
          const source = (await snapshotCandidate(options.cwd)).source;

          if (source !== checks.candidate) throw Error('Candidate changed after checks');

          return turn('reviewer', 'main', `Independently review the disposable fixture. Read-only; no edits, commands, delegation or network. Requirement: answer() returns 42. Source snapshot: ${JSON.stringify(source)}. Host check passed: ${checks.ok}. Return only JSON {"status":"approved" or "changes_requested","summary":"..."}.`);
        }));

        if ((await snapshotCandidate(options.cwd)).source !== checks.candidate) throw Error('Reviewed candidate changed');

        if (checks.ok && review.status === 'approved') { main = { ok: true, rounds: round }; break; }

        feedback = `Repair the fixture only. Host check passed: ${checks.ok}. Independent review: ${review.summary}. Keep answer.test.mjs unchanged. Only allowed source: export const answer = () => INTEGER; (0 through 999).`;
        main = { ok: false, rounds: round, error: 'Checks or independent review rejected after bounded repair' };
      }
    } catch (error) {
      main = { ok: false, rounds: main.rounds, error: error instanceof Error ? error.message : 'Pilot failed' };
    }

    return mainSchema.parse(main);
  });
  const runtime = defineWorkflowRuntime({ store, telemetry: false,
    workflows: { [PIN.id]: { version: PIN.version, load: async () => workflow } } });

  try {
    const result = await runtime.startRun({ workflowId: PIN.id, runId, input: {}, maxDurationMs: timeoutMs * 7, minYieldRemainingMs: 0 });

    if (result.kind !== 'completed') main = { ok: false, rounds: main.rounds, error: `Workflow ${result.kind}` };
  } catch (error) {
    main = { ok: false, rounds: main.rounds, error: String(error) };
  } finally {
    // Capture main outcome first, then mandatory independent follow-ups even after failure/cancellation.
    try {
      await evidence('main-outcome', { pin: PIN, main, sessions });
    } finally {
      for (const role of ['implementer', 'reviewer'] as const) {
        if (!sessions[role]) continue;

        try {
          await turn(role, 'interview', INTERVIEW);
          interviews[role] = { ok: true };
        } catch (error) {
          interviews[role] = { ok: false, error: String(error) };
        }
      }

      await evidence('interviews', interviews);
      await evidence('native-history', await store.getRunTimeline(runId));
      clearTimeout(totalTimer);
      options.signal?.removeEventListener('abort', cancel);
      await host.close();
    }
  }

  return { main, interviews, sessions, runId };
}
