import { lstat, realpath, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { retainedCommand, evidenceWindow } from './retained-command.ts';
import type { AdmissionAuthority } from '../../workflow-tools/src/admission.ts';
import { bounded } from './local-lifecycle.ts';

/** One fresh engine launch, never resume/adoption. A lost journal ACK consumes
 * this launch opportunity: a later caller must not choose another identity. */
export async function launchNativeEngine(options: {
  authority: AdmissionAuthority; execution: string; owner: string; fence: number; project: string; cli: string; graph: string;
  env: NodeJS.ProcessEnv; inputs: Record<string, string>; signal: AbortSignal;
  active(): Promise<void>; cancel(reason: unknown): void;
}) {
  const { authority, execution, project, signal } = options;

  signal.throwIfAborted();

  if (await realpath(project) !== resolve(project) || !(await lstat(project)).isDirectory()) throw Error('Private engine project required');

  for (const path of ['.specify', '.specify/workflows']) {
    const stat = await lstat(join(project, path));

    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Private engine directory required');
  }

  const runs = join(project, '.specify/workflows/runs');

  try {
    const stat = await lstat(runs);

    if (!stat.isDirectory() || stat.isSymbolicLink() || (await readdir(runs)).length) throw Error('Preexisting native run path denied');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }

  await bounded(options.active(), signal);
  const current = await bounded(authority.records.read(execution), signal);

  if (!current || current.value.nativeAttempts?.runs.length) throw Error('Native engine identity already consumed');

  const recovery = current.value.recovery;

  if (!recovery || recovery.owner !== options.owner || recovery.fence !== options.fence || recovery.state !== 'active'
    || current.value.cancellationRequested || recovery.deadline <= Date.now()) throw Error('Stale native launch owner/fence');

  const runId = randomBytes(4).toString('hex');

  // Exact known path must be absent before the durable factual intention.
  try { await lstat(join(runs, runId));

    throw Error('Preexisting native run path denied'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }

  await bounded(authority.update(current, { nativeAttempts: {
    origins: current.value.nativeAttempts?.origins ?? [], runs: [runId],
  } }), signal);
  // Recheck owner/cancellation after CAS, immediately before checkpoint effects.
  await bounded(options.active(), signal); signal.throwIfAborted();
  let result;

  try {
    result = await retainedCommand(options.cli, ['workflow', 'run', options.graph, '--json',
      ...Object.entries(options.inputs).flatMap(([key, value]) => ['--input', `${key}=${value}`])], {
      cwd: project, env: { ...options.env, SPECKIT_WORKFLOW_RUN_ID: runId }, signal, logs: join(project, '..', 'engine-logs'),
    });
  } catch (error) {
    if (signal.aborted) { options.cancel(signal.reason);

      throw error; }

    if (!(error && typeof error === 'object' && 'stdout' in error && 'stderr' in error && 'code' in error)) throw error;

    result = error as unknown as Awaited<ReturnType<typeof retainedCommand>>;
  }

  const { code, stdout, stderr } = result;

  await writeFile(join(project, '..', 'engine-output.json'), JSON.stringify({ ...result,
    stdout: evidenceWindow(stdout), stderr: evidenceWindow(stderr) }), { mode: 0o600 });

  return { runId, code, stdout, stderr };
}
