// Import-safe: no database, runtime, timer or workflow execution until runDevelopNoop is called.
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import { createWorkflow } from '@tanstack/workflow-core';
import { defineWorkflowRuntime } from '@tanstack/workflow-runtime';
import type { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';
import { z } from 'zod';
import { sourceManifests } from './manifest.js';
import { beginProgress, captureProgress, observeStep, progressStore } from './progress.js';

// Explicit execution contract of this deterministic fixture, NOT inferred from source syntax.
export const developmentStepPlan = [
  'discover-workspace', 'checkout',
  'implement-1', 'checks-1', 'test-1',
  'implement-2', 'checks-2', 'test-2', 'review-2', 'verify-2',
  'record-outcome', 'interview-implementer', 'interview-tester', 'interview-reviewer',
] as const;

type Store = ReturnType<typeof createDrizzlePostgresWorkflowStore>;
type Role = 'implementer' | 'tester' | 'reviewer';

/** Fresh native Drizzle Postgres store + existing owned real absolute 0700 home required.
 * No DB/CLI wiring or external effects here: every simulated operation only waits.
 * Caller owns DB cleanup. Unique runId; default ~70 seconds (14 × 5s), delayMs=1 for tests.
 */
export async function runDevelopNoop(store: Store, home: string, runId: string, delayMs = 5000) {
  if (!isAbsolute(home)) throw Error('Home must be absolute');

  if (!Number.isFinite(delayMs) || delayMs < 0) throw Error('Delay must be finite and nonnegative');

  await store.ensureSchema();

  if (await store.loadRun(runId)) throw Error('Run ID already exists');

  // Native callback step.id is `${runId}:${stepId}`; durable events use the local stepId.
  const slow = <T>(id: string, value: () => T, signal?: AbortSignal) => observeStep(home, store, runId, id.slice(`${runId}:`.length), async () => {
    await delay(delayMs, undefined, { signal });

    return value();
  });
  const development = createWorkflow({ id: 'develop-noop', version: 'v1', input: z.strictObject({}) }).handler(async ctx => {
    await ctx.step('discover-workspace', step => slow(step.id, () => ['fixture-workspace'], step.signal));
    const participants = new Set<Role>();
    let message = 'Implement the fixture';
    let outcome: { status: 'approved' | 'blocked'; reason?: string } = { status: 'blocked', reason: 'Repair limit reached' };

    try {
      await ctx.step('checkout', step => slow(step.id, () => undefined, step.signal));

      for (const round of [1, 2]) {
        participants.add('implementer');
        const changes = await ctx.step(`implement-${round}`, step => slow(step.id, () => ({ round, message }), step.signal));
        const checks = await ctx.step(`checks-${round}`, step => slow(step.id, () => ({ passed: true, summary: 'Checks pass' }), step.signal));

        if (!checks.passed) {
          message = `Fix checks: ${checks.summary}`;
          continue;
        }

        participants.add('tester');
        const tests = await ctx.step(`test-${round}`, step => slow(step.id, () => ({
          passed: changes.round === 2, summary: changes.round === 1 ? 'Fixture needs repair' : 'Tests pass',
        }), step.signal));

        if (!tests.passed) {
          message = `Repair: ${tests.summary}`;
          continue;
        }

        participants.add('reviewer');
        const decision = await ctx.step(`review-${round}`, step => slow(step.id, () => ({ approved: true, findings: [] as string[] }), step.signal));

        if (decision.approved && !decision.findings.length) {
          await ctx.step(`verify-${round}`, step => slow(step.id, () => undefined, step.signal));
          outcome = { status: 'approved' };
          break;
        }

        message = `Repair: ${decision.findings.join('\n') || 'Review declined'}`;
      }
    } catch {
      outcome = { status: 'blocked', reason: 'Simulation interrupted' };
    }

    const main = await ctx.step('record-outcome', step => slow(step.id, () => outcome, step.signal));
    const interviews = [];

    for (const role of participants) {
      const response = await ctx.step(`interview-${role}`, step => slow(step.id, () => ({ suggestions: [] as string[] }), step.signal));

      interviews.push({ role, response });
    }

    return { main, interviews };
  });
  const [manifest] = sourceManifests(fileURLToPath(import.meta.url));

  if (!manifest || manifest.id !== development.id) throw Error('Missing no-op source manifest');

  await beginProgress(home, runId, development.id, { manifest, stepPlan: developmentStepPlan });
  const runtime = defineWorkflowRuntime({ store: progressStore(home, store), workflows: { 'develop-noop': { version: 'v1', load: async () => development } }, telemetry: false });

  try { return await runtime.startRun({ workflowId: development.id, runId, input: {} }); }
  finally { await captureProgress(home, store, runId); }
}
