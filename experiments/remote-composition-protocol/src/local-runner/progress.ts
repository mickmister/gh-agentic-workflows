import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { createDrizzlePostgresWorkflowStore } from '@tanstack/workflow-store-drizzle-postgres';
import type { SourceManifest } from './manifest.js';

type Store = ReturnType<typeof createDrizzlePostgresWorkflowStore>;
const locationSchema = { file: z.string(), line: z.number(), column: z.number() };
const manifestSchema = z.object({ id: z.string().optional(), version: z.string().optional(), location: z.object(locationSchema),
  files: z.record(z.string(), z.string()), warnings: z.array(z.string()),
  operations: z.array(z.object({ ...locationSchema, kind: z.string(), id: z.string().optional(), scope: z.array(z.string()) })) });
const snapshotSchema = z.object({ schema: z.literal(1), runId: z.string(), workflowId: z.string(), workflowVersion: z.string().optional(),
  updatedAt: z.string(), status: z.string(), manifest: manifestSchema.nullable(),
  done: z.array(z.string()), current: z.array(z.string()), waiting: z.array(z.string()), failed: z.array(z.string()) });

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

/** All failures are deliberately non-fatal to native execution. No payload fields are copied. */
export async function beginProgress(home: string, runId: string, workflowId: string) {
  try {
    const { sourceManifests } = await import('./manifest.js');
    const matches = sourceManifests().filter(item => item.id === workflowId);
    const manifest: SourceManifest | null = matches.length === 1 ? matches[0] : null;

    await save(home, { schema: 1, runId, workflowId, workflowVersion: manifest?.version, status: 'launching',
      updatedAt: new Date().toISOString(), manifest, done: [], current: [], waiting: [], failed: [] });
  } catch { /* Best effort. */ }
}

const settled = (status: string) => ['finished', 'errored', 'aborted'].includes(status);

export async function captureProgress(home: string, store: Store, runId: string) {
  try {
    const execution = await store.loadExecution(runId);

    if (!execution) return;

    const previous = (await readProgress(home, runId))[0];
    const done = new Set<string>();
    const current = new Set<string>();
    const waiting = new Set<string>();
    const failed = new Set<string>();

    for (const { event } of execution.events) {
      if (!('stepId' in event)) continue;

      const id = event.stepId;

      if (event.type === 'STEP_STARTED') { current.add(id); failed.delete(id); }

      if (event.type === 'SIGNAL_AWAITED' || event.type === 'APPROVAL_REQUESTED') waiting.add(id);

      if (['STEP_FINISHED', 'SIGNAL_RESOLVED', 'APPROVAL_RESOLVED'].includes(event.type)) {
        done.add(id); current.delete(id); waiting.delete(id); failed.delete(id);
      }

      if (event.type === 'STEP_FAILED') { failed.add(id); current.delete(id); }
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

    const manifest = previous?.manifest;

    // An old run without a snapshot stays explicitly unknown; never infer its start source.
    await save(home, { schema: 1, runId, workflowId: run.workflowId, workflowVersion: run.workflowVersion,
      status: run.status, updatedAt: new Date().toISOString(),
      manifest: manifest && manifest.id === run.workflowId && manifest.version === run.workflowVersion ? manifest : null,
      done: [...done], current: [...current], waiting: [...waiting], failed: [...failed] });
  } catch { /* Best effort, including source/snapshot unavailability. */ }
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

export function safeTerminal(value: string): string {
  return value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '?').slice(0, 500);
}

export function renderProgress(snapshots: ProgressSnapshot[]): string {
  const active = snapshots.filter(s => !settled(s.status));
  const lines = [`Alohak  /  Local workflows     ${active.length} open  ·  ${snapshots.length - active.length} closed`,
    'Last observed state. Snapshots can be stale after an interruption.'];

  if (!snapshots.length) lines.push('No readable snapshots. Older runs may have none.');

  for (const snapshot of [...active, ...snapshots.filter(s => settled(s.status))]) {
    lines.push('', `${snapshot.status.padEnd(10)} ${snapshot.workflowId}@${snapshot.workflowVersion ?? '?'}   ${snapshot.runId}`,
      `  Updated: ${snapshot.updatedAt}`);

    if (snapshot.done.length) lines.push(`  Done: ${snapshot.done.join(', ')}`);

    if (snapshot.failed.length) lines.push(`  Failed: ${snapshot.failed.join(', ')}`);

    if (settled(snapshot.status)) continue;

    if (snapshot.current.length) lines.push(`  Current: ${snapshot.current.join(', ')}`);

    if (snapshot.waiting.length) lines.push(`  Waiting: ${snapshot.waiting.join(', ')}`);

    if (!snapshot.manifest) { lines.push('Possible remaining: unknown — no preserved start manifest'); continue; }

    const observed = new Set([...snapshot.done, ...snapshot.current, ...snapshot.waiting]);

    for (const operation of snapshot.manifest.operations) {
      const location = `${operation.file}:${operation.line}:${operation.column}`;

      if (operation.id && observed.has(operation.id) && !operation.scope.some(flag => flag.includes('loop'))) {
        if (snapshot.waiting.includes(operation.id) || snapshot.current.includes(operation.id)) lines.push(`    ${operation.kind} at ${location}`);

        continue;
      }

      lines.push(`  Possible: ${operation.kind} ${operation.id ?? '<dynamic/implicit>'} at ${location}${operation.scope.length ? ` [${operation.scope.join('; ')}]` : ''}`);
    }

    for (const warning of snapshot.manifest.warnings) lines.push(`  Unknown scope: ${warning}`);
  }

  return lines.map(safeTerminal).join('\n');
}

export async function watchProgress(home: string, runId?: string, once = false) {
  let stopped = false;
  let previous = '';
  let wake: (() => void) | undefined;

  const stop = () => { stopped = true; wake?.(); };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  try {
    do {
      const view = renderProgress(await readProgress(home, runId));
      const live = process.stdout.isTTY && !once;
      const rows = live ? Math.max(1, process.stdout.rows - 2) : Infinity;
      const text = live ? [...view.split('\n').slice(0, rows).map(line => line.slice(0, process.stdout.columns - 1)),
        'Refresh: 1s   Ctrl-C: exit   watch --once: full list'].join('\n') : view;

      if (!live || text !== previous) process.stdout.write(`${live ? '\x1b[2J\x1b[H' : ''}${text}\n`);

      previous = text;

      if (once || stopped) break;

      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { wake = undefined; resolve(); }, 1000);

        wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
      });
    } while (!stopped);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
