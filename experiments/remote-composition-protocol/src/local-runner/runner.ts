import { randomUUID } from 'node:crypto';
import { mkdir, lstat, open, readFile, realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';
import { defineWorkflowRuntime, type WorkflowExecution } from '@tanstack/workflow-runtime';
import { formSchema, normalizeAnswers, type ReviewForm } from './forms.js';
import type { WorkflowId } from './workflows.js';
import { beginProgress, captureProgress, progressStore } from './progress.js';
import type { ExternalWorkflow } from './external.js';

export interface PendingReview {
  runId: string; workflowId: string; workflowVersion: string; stepId: string; name: string;
  /** Last durable event index: exact native-wait revision, not a UI queue identifier. */
  revision: number; form: ReviewForm;
}

export function localHome(override = process.env.ALOHAK_HOME): string {
  if (override && !isAbsolute(override)) throw Error('ALOHAK_HOME must be absolute');

  return resolve(override || join(homedir(), '.alohak', 'local-runner'));
}

async function privateHome(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);

  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path) throw Error('Local home must be a real directory without symlink components');

  if (process.getuid && stat.uid !== process.getuid()) throw Error('Local home must belong to this user');

  if (stat.mode & 0o077) throw Error('Local home must have mode 0700 (no group/other access)');
}

/** Short-lived exclusive ownership: PGlite is not safe for concurrent processes. Never hold during UI. */
async function withStore<T>(home: string, action: (store: ReturnType<typeof createDrizzlePostgresWorkflowStore>, runtime: ReturnType<typeof defineWorkflowRuntime>) => Promise<T>, external?: ExternalWorkflow): Promise<T> {
  await privateHome(home);
  const lockPath = join(home, 'owner.lock');
  const lock = await open(lockPath, 'wx', 0o600).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw Error(`Local runner busy or interrupted; inspect ${lockPath}. Do not remove while its process is alive.`);

    throw error;
  });
  let db: PGlite | undefined;

  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));

    if (external) {
      const pinPath = join(home, 'workflow-pin.json');
      let pin: string;

      try { pin = await readFile(pinPath, 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

        const file = await open(pinPath, 'wx', 0o600);

        try { await file.writeFile(external.pin); } finally { await file.close(); }

        pin = external.pin;
      }

      if (pin !== external.pin) throw Error('Workflow source or dependency lock changed; replay refused. Use a fresh ALOHAK_HOME for new runs.');
    }

    const data = join(home, 'workflow.pglite');

    await mkdir(data, { mode: 0o700, recursive: true });
    const stat = await lstat(data);

    if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) throw Error('Unsafe PGlite data directory');

    // PGlite manages internal modes; the enclosing checked 0700 home is the privacy boundary.
    db = new PGlite(data);
    const store = progressStore(home, createDrizzlePostgresWorkflowStore({ db: drizzle(db) }));

    await store.ensureSchema();
    const { workflows } = await import('./workflows.js');
    const runtime = defineWorkflowRuntime({ store, workflows: external ? { [external.id]: external.registration } : workflows, telemetry: false });

    return await action(store, runtime);
  } finally {
    try { await db?.close(); } finally { await lock.close(); await unlink(lockPath); }
  }
}

function waitOf(run: WorkflowExecution) {
  return run.awaiting?.find(wait => wait.type === 'signal' && wait.meta?.form) ??
    (run.waitingFor?.meta?.form ? { ...run.waitingFor, type: 'signal' as const } : undefined);
}

async function pending(store: ReturnType<typeof createDrizzlePostgresWorkflowStore>, runId: string): Promise<PendingReview | undefined> {
  const execution = await store.loadExecution(runId);

  if (!execution || execution.run.status !== 'paused') return undefined;

  const wait = waitOf(execution.run);

  if (!wait || wait.type !== 'signal' || !wait.stepId) return undefined;

  return { runId, workflowId: execution.run.workflowId, workflowVersion: execution.run.workflowVersion ?? '',
    stepId: wait.stepId, name: wait.signalName, revision: execution.events.at(-1)?.eventIndex ?? -1,
    form: formSchema.parse(wait.meta?.form) };
}

/** Reusable local adapter; every call opens/closes the persistent native store. */
export function createLocalRunner(options: { home?: string; external?: ExternalWorkflow } = {}) {
  const external = options.external;
  const base = localHome(options.home);
  const home = external ? join(base, external.namespace) : base;
  const useStore: typeof withStore = (path, action) => withStore(path, action, external);

  return {
    home,
    run: (workflowId: string, input: unknown, runId: string = randomUUID()) => useStore(home, async (store, runtime) => {
      const { workflows, parseInput } = await import('./workflows.js');

      if (external ? workflowId !== external.id : !Object.hasOwn(workflows, workflowId)) throw Error('Unknown local workflow');

      if (await store.loadRun(runId)) throw Error('Run ID already exists');

      const parsed = external ? input : parseInput(workflowId as WorkflowId, input);

      await beginProgress(home, runId, workflowId, external ? { manifest: external.manifest } : undefined);

      try { return await runtime.startRun({ workflowId, runId, input: parsed }); }
      finally { await captureProgress(home, store, runId); }
    }),
    status: (runId?: string) => useStore(home, async store => runId ? store.loadRun(runId) : store.listRuns({ limit: 1000 })),
    inbox: () => useStore(home, async store => {
      const runs = await store.listRuns({ status: 'paused', limit: 1000 });
      const reviews: PendingReview[] = [];

      for (const run of runs) {
        const review = await pending(store, run.runId);

        if (review) reviews.push(review);
      }

      return reviews;
    }),
    answer: (review: PendingReview, raw: unknown) => useStore(home, async (store, runtime) => {
      if (external && (review.workflowId !== external.id || review.workflowVersion !== external.registration.version)) throw Error('Workflow source or dependency lock changed; replay refused. Restore the original module and lock to answer this ticket.');

      const current = await pending(store, review.runId);

      if (!current || current.stepId !== review.stepId || current.name !== review.name ||
          current.revision !== review.revision || current.workflowId !== review.workflowId || current.workflowVersion !== review.workflowVersion) throw Error('Stale or already answered review');

      const payload = normalizeAnswers(current.form, raw);
      const result = await runtime.deliverSignal({ runId: current.runId, stepId: current.stepId,
        name: current.name, signalId: `local-review:${current.stepId}:${current.revision}`, payload }).finally(() => captureProgress(home, store, current.runId));

      if (['duplicate', 'not-waiting', 'not-found'].includes(result.kind)) throw Error(`Review rejected: ${result.kind}`);

      return result;
    }),
    /** Explicit recovery for an interrupted admitted native run/delivery. No polling daemon. */
    recover: () => useStore(home, async (store, runtime) => {
      try { return await runtime.sweep(); }
      finally {
        try {
          for (const run of await store.listRuns({ limit: 1000 })) await captureProgress(home, store, run.runId);
        } catch { /* A reporting failure must never replace the sweep outcome. */ }
      }
    }),
  };
}

export type LocalRunner = ReturnType<typeof createLocalRunner>;
