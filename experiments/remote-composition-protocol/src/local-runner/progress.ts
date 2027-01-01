import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';
import type { SourceManifest } from './manifest.js';
import { formSchema } from './forms.js';

export { renderProgress, safeTerminal } from './progress-view.js';
export { watchProgress } from './watch.js';

type Store = ReturnType<typeof createDrizzlePostgresWorkflowStore>;
const locationSchema = { file: z.string(), line: z.number(), column: z.number() };
const manifestSchema = z.object({ id: z.string().optional(), version: z.string().optional(), location: z.object(locationSchema),
  files: z.record(z.string(), z.string()), warnings: z.array(z.string()),
  operations: z.array(z.object({ ...locationSchema, kind: z.string(), id: z.string().optional(), scope: z.array(z.string()) })) });
const snapshotSchema = z.object({ schema: z.literal(1), runId: z.string(), workflowId: z.string(), workflowVersion: z.string().optional(),
  updatedAt: z.string(), status: z.string(), manifest: manifestSchema.nullable(),
  stepPlan: z.array(z.string()).optional(),
  done: z.array(z.string()), current: z.array(z.string()), waiting: z.array(z.string()), failed: z.array(z.string()),
  evidence: z.array(z.object({ id: z.string(), startedAt: z.number().finite().nonnegative().optional(),
    endedAt: z.number().finite().nonnegative().optional(), attempts: z.number().int().nonnegative().optional(),
    humanGate: z.boolean().optional(), questionCount: z.number().int().nonnegative().optional() })).optional() });

export type ProgressSnapshot = z.infer<typeof snapshotSchema>;
const filename = (runId: string) => `${createHash('sha256').update(runId).digest('hex')}.json`;

async function checkedDirectory(path: string) {
  const stat = await lstat(path);

  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path ||
      (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o077)) throw Error('Unsafe progress directory (requires owned real 0700 directory)');
}

async function directory(home: string, create = false) {
  await checkedDirectory(home);
  const path = join(home, 'progress');

  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });

  await checkedDirectory(path);

  return path;
}

async function readSnapshot(path: string): Promise<ProgressSnapshot> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);

  try {
    const stat = await file.stat();

    if (!stat.isFile() || stat.size > 2_000_000 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw Error('Unsafe progress file');

    return snapshotSchema.parse(JSON.parse(await file.readFile('utf8')));
  } finally { await file.close(); }
}

/** Reader has no runtime/store dependency at execution time, and never creates directories. */
export async function readProgress(home: string, runId?: string): Promise<ProgressSnapshot[]> {
  let path: string;

  try { path = await directory(home); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];

    throw error;
  }

  const names = runId === undefined ? (await readdir(path)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)) : [filename(runId)];
  const snapshots: ProgressSnapshot[] = [];

  for (const name of names) {
    try {
      const snapshot = await readSnapshot(join(path, name));

      if (filename(snapshot.runId) === name && (runId === undefined || snapshot.runId === runId)) snapshots.push(snapshot);
    } catch { /* Missing, corrupt or unsafe snapshots are not authoritative runs. */ }
  }

  return snapshots.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function save(home: string, snapshot: ProgressSnapshot) {
  const path = await directory(home, true);
  const temp = join(path, `.${randomUUID()}.tmp`);
  const file = await open(temp, 'wx', 0o600);

  try {
    await file.writeFile(JSON.stringify(snapshot));
    await file.sync();
    await file.close();
    await rename(temp, join(path, filename(snapshot.runId)));
  } finally {
    await file.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}

// Serialize read/merge/write in this process so a heartbeat cannot replace newer durable evidence.
const writers = new Map<string, Promise<void>>();
const live = new Map<string, Map<string, number>>();
const keyOf = (home: string, runId: string) => JSON.stringify([home, runId]);

async function serialized(home: string, runId: string, action: () => Promise<void>) {
  const key = keyOf(home, runId);
  const next = (writers.get(key) ?? Promise.resolve()).then(action).catch(() => {});

  writers.set(key, next);
  await next;

  if (writers.get(key) === next) writers.delete(key);
}

/** All failures are deliberately non-fatal to native execution. No payload fields are copied. */
export async function beginProgress(home: string, runId: string, workflowId: string, options?: { manifest: SourceManifest; stepPlan?: readonly string[] }) {
  await serialized(home, runId, async () => {
  try {
    let manifest: SourceManifest | null = options?.manifest ?? null;

    if (!options?.manifest) {
      const { sourceManifests } = await import('./manifest.js');
      const matches = sourceManifests().filter(item => item.id === workflowId);

      manifest = matches.length === 1 ? matches[0] : null;
    }

    if ((await readProgress(home, runId)).length) return;

    await save(home, { schema: 1, runId, workflowId, workflowVersion: manifest?.version, status: 'launching',
      updatedAt: new Date().toISOString(), manifest, stepPlan: options?.stepPlan ? [...options.stepPlan] : undefined,
      done: [], current: [], waiting: [], failed: [] });
  } catch { /* Best effort. */ }
  });
}

const settled = (status: string) => ['finished', 'errored', 'aborted'].includes(status);

export async function captureProgress(home: string, store: Store, runId: string) {
  await serialized(home, runId, async () => {
  try {
    const execution = await store.loadExecution(runId);

    if (!execution) return;

    const previous = (await readProgress(home, runId))[0];
    const done = new Set<string>();
    const current = new Set<string>();
    const waiting = new Set<string>();
    const failed = new Set<string>();
    const evidence = new Map<string, NonNullable<ProgressSnapshot['evidence']>[number]>();

    for (const { event } of execution.events) {
      if (!('stepId' in event)) continue;

      const id = event.stepId;
      const item = evidence.get(id) ?? { id };
      const timestamp = Number.isFinite(event.ts) && event.ts >= 0 ? event.ts : undefined;

      if (['STEP_STARTED', 'SIGNAL_AWAITED', 'APPROVAL_REQUESTED'].includes(event.type)) {
        item.startedAt = timestamp;
        delete item.endedAt;
      }

      if (['STEP_FINISHED', 'STEP_FAILED', 'SIGNAL_RESOLVED', 'APPROVAL_RESOLVED'].includes(event.type)) item.endedAt = timestamp;

      if ('attempts' in event && event.attempts) item.attempts = event.attempts.length;

      if (event.type === 'SIGNAL_AWAITED') {
        const form = formSchema.safeParse(event.meta?.form);

        if (form.success) { item.humanGate = true; item.questionCount = form.data.questions.length; }
      }

      if (event.type === 'APPROVAL_REQUESTED') item.humanGate = true;

      evidence.set(id, item);

      if (event.type === 'STEP_STARTED') { current.add(id); failed.delete(id); done.delete(id); }

      if (event.type === 'SIGNAL_AWAITED' || event.type === 'APPROVAL_REQUESTED') waiting.add(id);

      if (['STEP_FINISHED', 'SIGNAL_RESOLVED', 'APPROVAL_RESOLVED'].includes(event.type)) {
        done.add(id); current.delete(id); waiting.delete(id); failed.delete(id);
      }

      if (event.type === 'STEP_FAILED') { failed.add(id); current.delete(id); waiting.delete(id); done.delete(id); }
    }

    const run = execution.run;

    for (const wait of run.awaiting ?? []) {
      if (wait.stepId) waiting.add(wait.stepId);
    }

    if (run.waitingFor?.stepId) waiting.add(run.waitingFor.stepId);

    if (settled(run.status)) {
      current.clear();
      waiting.clear();
    }

    // Callback observation supplies only IDs and timing. Durable states always win.
    for (const [id, startedAt] of live.get(keyOf(home, runId)) ?? []) {
      if (!settled(run.status) && !done.has(id) && !failed.has(id) && !waiting.has(id)) current.add(id);

      if (!evidence.has(id)) evidence.set(id, { id, startedAt });
    }

    // Native may write state between callback return and STEP_FINISHED append.
    // Retain timing through that gap without claiming the operation is still active.
    for (const old of previous?.evidence ?? []) {
      if (!evidence.has(old.id) && old.startedAt !== undefined) evidence.set(old.id, old);
    }

    for (const item of evidence.values()) {
      const old = previous?.evidence?.find(entry => entry.id === item.id);

      if (item.startedAt === undefined && old?.startedAt !== undefined) item.startedAt = old.startedAt;
    }

    const manifest = previous?.manifest;

    // An old run without a snapshot stays explicitly unknown; never infer its start source.
    await save(home, { schema: 1, runId, workflowId: run.workflowId, workflowVersion: run.workflowVersion,
      status: run.status, updatedAt: new Date().toISOString(),
      manifest: manifest && manifest.id === run.workflowId && manifest.version === run.workflowVersion ? manifest : null,
      stepPlan: previous?.workflowId === run.workflowId && previous.workflowVersion === run.workflowVersion ? previous.stepPlan : undefined,
      done: [...done], current: [...current], waiting: [...waiting], failed: [...failed], evidence: [...evidence.values()] });
  } catch { /* Best effort, including source/snapshot unavailability. */ }
  });
}

/** Observe an actual callback, not a synthesized STEP_STARTED event. One writer process per run.
 * Heartbeats carry no callback arguments/results; durable completion/failure takes precedence.
 */
export async function observeStep<T>(home: string, store: Store, runId: string, id: string, action: () => Promise<T>): Promise<T> {
  const key = keyOf(home, runId);
  const active = live.get(key) ?? new Map<string, number>();

  live.set(key, active);
  active.set(id, Date.now());
  await captureProgress(home, store, runId);
  const heartbeat = setInterval(() => { void captureProgress(home, store, runId); }, 4000);

  heartbeat.unref();

  try { return await action(); }
  finally {
    clearInterval(heartbeat);
    active.delete(id);

    if (!active.size) live.delete(key);
  }
}

/** Installed store persists events in appendEvents and native run transitions in these methods.
 * Capture only after the durable method succeeds; never intercept or serialize its payloads.
 */
export function progressStore(home: string, store: Store): Store {
  const mutations = new Set(['createRun', 'appendEvents', 'saveRunState', 'claimRun', 'markRunPaused', 'markRunFinished',
    'markRunErrored', 'deliverSignal', 'deliverApproval', 'scheduleTimer']);

  return new Proxy(store, {
    get(target, key, receiver) {
      const original = Reflect.get(target, key, receiver);

      if (typeof key !== 'string' || !mutations.has(key) || typeof original !== 'function') return original;

      return async (...args: unknown[]) => {
        const result = await original.apply(target, args);
        const arg = args[0] as { runId?: string; state?: { runId?: string } };
        const runId = arg?.runId ?? arg?.state?.runId;

        if (runId) await captureProgress(home, target, runId);

        return result;
      };
    },
  });
}
