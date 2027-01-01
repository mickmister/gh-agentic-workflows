import { randomUUID } from 'node:crypto';
import { createS3WorkflowStore, claimSingleRun } from '@candidate/workflow-store-s3';
import { workflows, parseInput, type WorkflowId } from '../.build/shared/workflows.js';
import { formSchema, normalizeAnswers, type ReviewForm } from '../.build/shared/forms.js';

export interface PendingReview {
  runId: string; workflowId: string; workflowVersion: string; stepId: string;
  name: string; revision: number; form: ReviewForm;
}
type StoreOptions = Parameters<typeof createS3WorkflowStore>[0];

/** Explicit known-ID operations only. No scheduler, SQL store or runtime store injection. */
export function createR2Runner(options: StoreOptions) {
  const store = createS3WorkflowStore(options);

  async function inspect(runId: string): Promise<PendingReview | undefined> {
    const execution = await store.loadExecution(runId);

    if (!execution || execution.run.status !== 'paused') return undefined;

    const { run, events } = execution;
    const wait = run.waitingFor;

    if (!wait?.stepId || !wait.meta?.form) return undefined;

    return { runId, workflowId: run.workflowId, workflowVersion: run.workflowVersion ?? '',
      stepId: wait.stepId, name: wait.signalName, revision: events.at(-1)?.eventIndex ?? -1,
      form: formSchema.parse(wait.meta.form) };
  }

  async function recover(runId: string) {
    const run = await store.loadRun(runId);

    if (!run) throw Error('Unknown run');

    if (!Object.hasOwn(workflows, run.workflowId)) throw Error('Unknown workflow');

    const definition = workflows[run.workflowId as WorkflowId];

    if (run.workflowVersion !== definition.version) throw Error('Unsupported workflow version');

    // Terminal readback does not acquire a lease or replay the handler.
    if (['finished', 'errored', 'aborted'].includes(run.status)) return run;

    // Load before claiming: once drive starts, the adapter owns release on every exit.
    const workflow = await definition.load();
    const worker = await claimSingleRun(store, {
      runId, owner: `alohak:${randomUUID()}`, leaseMs: 60_000,
      autoRenew: { intervalMs: 10_000 },
    });

    // These existing handlers are pure computations and a native wait: no external effects.
    // Any future effectful workflow needs worker.protect + receiver idempotency review.
    // Do not retry drive/release after an uncertain write or release outcome.
    return worker.drive(workflow);
  }

  return {
    close: () => store.close(),
    inspect,
    status: (runId: string) => store.loadRun(runId),
    recover,
    run: async (workflowId: WorkflowId, input: unknown, runId: string = randomUUID()) => {
      if (!Object.hasOwn(workflows, workflowId)) throw Error('Unknown workflow');

      const parsed = parseInput(workflowId, input);

      const created = await store.createRun({ runId, workflowId, workflowVersion: workflows[workflowId].version, input: parsed, now: Date.now() });

      if (created.kind === 'existing') throw Error('Run ID already exists; use recover explicitly');

      return recover(runId);
    },
    /** Admission only. Acknowledgment is durable; recovery is a separate explicit call. */
    answer: async (review: PendingReview, raw: unknown) => {
      const current = await inspect(review.runId);

      if (!current || current.workflowId !== review.workflowId || current.workflowVersion !== review.workflowVersion ||
          current.stepId !== review.stepId || current.name !== review.name || current.revision !== review.revision) throw Error('Stale or already answered review');

      const payload = normalizeAnswers(current.form, raw);
      const result = await store.deliverSignal({ runId: current.runId, now: Date.now(), delivery: {
        stepId: current.stepId, name: current.name,
        signalId: `alohak-review:${current.workflowVersion}:${current.stepId}:${current.revision}`, payload,
      } });

      if (result.kind !== 'delivered') throw Error(`Review not admitted: ${result.kind}`);

      return { kind: result.kind };
    },
  };
}
