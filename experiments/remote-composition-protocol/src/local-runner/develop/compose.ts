import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } from '@tanstack/workflow-runtime';
import { provisionPreviewWorkspace } from '../../task-workspace/preview-provision.js';
import { createDevelopWorkflow } from './workflow.js';
import type { DevelopPorts, Changes } from './contracts.js';

const exec = promisify(execFile);

type Turns = Pick<DevelopPorts['agents'], 'review'> & {
  implement(input: Parameters<DevelopPorts['agents']['implement']>[0], changes: Changes): Promise<Changes>;
};

/** Disposable trusted-authored change. No model authorship or product readiness claim. */
export async function composeDevelop(turns: Turns, report: (stage: string, count: number) => void = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'compose-develop-'));
  const source = join(root, 'source');
  const runsRoot = join(root, 'runs');
  const runId = randomUUID();
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Trusted fixture', GIT_AUTHOR_EMAIL: 'fixture@localhost', GIT_COMMITTER_NAME: 'Trusted fixture', GIT_COMMITTER_EMAIL: 'fixture@localhost' };
  const git = async (cwd: string, ...args: string[]) => (await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], { cwd, env })).stdout.trim();

  try {
    await mkdir(source);
    await mkdir(runsRoot, { mode: 0o700 });
    await git(source, 'init');
    await writeFile(join(source, 'value.cjs'), 'module.exports = 0;\n');
    await git(source, 'add', '.');
    await git(source, 'commit', '-m', 'trusted disposable base');
    const base = await git(source, 'rev-parse', 'HEAD');
    const workspace = await provisionPreviewWorkspace({ runId, source, runsRoot, base, repo: 'disposable/compose', tools: { PATH: env.PATH }, localCredentialFree: true,
      checks: [{ program: process.execPath, args: ['-e', "require('node:assert/strict').equal(require('./value.cjs'), 1)"] }], verifyReview: async () => { throw Error('Integration authority forbidden'); } });
    let integrations = 0;
    const ports: DevelopPorts = { workspace: { ...workspace.workspace, integrate: async () => { integrations++;

 throw Error('Integration forbidden'); } }, agents: {
      async implement(input) {
        await writeFile(join(input.work.cwd, 'value.cjs'), 'module.exports = 1;\n');
        await git(input.work.cwd, 'add', '.');
        await git(input.work.cwd, 'commit', '-m', 'trusted fixture authors change, Claude submits only');
        const commit = await git(input.work.cwd, 'rev-parse', 'HEAD');

        report('trusted-change', 1);

        return turns.implement(input, { taskId: runId, changes: [{ repo: input.work.repo, base, commits: [commit] }] });
      },
      async review(input, signal) { report('checked-candidate', input.check.ok ? 1 : 0);

 return turns.review(input, signal); },
      async interview() { throw Error('Offline composition interviews unqualified'); },
    } };
    const definition = createDevelopWorkflow(ports, { maxRounds: 1 });
    const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false, workflows: { develop: { version: 'v1', load: async () => definition } } });
    const result = await runtime.startRun({ workflowId: 'develop', runId, input: { runId, workspace: workspace.cwd, task: 'Submit the trusted fixture-authored change only; do not edit or run commands.' } });
    const output = result.run?.output as { main?: { status: string; reason?: string }; interviews?: { status: string }[] };

    if (result.kind !== 'completed' || result.run?.runId !== runId || result.run.workflowId !== 'develop' || result.run.status !== 'finished' ||
      output?.main?.status !== 'blocked' || output.main.reason !== 'Repair rounds exhausted' || integrations !== 0 ||
      output.interviews?.length !== 2 || output.interviews.some(item => item.status !== 'failed') ||
      await git(workspace.cwd, 'rev-parse', workspace.destination) !== base || await git(source, 'rev-parse', 'HEAD') !== base) throw Error('Composition not qualified');

    report('main-blocked', 1);
    report('interviews-unqualified', 2);

    return { status: 'blocked' as const, integrations: 0, interviews: 'unqualified' as const, authorship: 'trusted fixture' as const };
  } finally { await rm(root, { recursive: true, force: true }); }
}

export async function runComposeParent(args: string[]) {
  const { requireNativeContainer } = await import('../../task-workspace/preview-varlock-messages.js');
  const { admitPreviewLocal } = await import('../../agent-transport/preview-local.js');

  await requireNativeContainer();
  admitPreviewLocal(args[0] ?? '');
  const budget = Number(args[1]);

  if (!Number.isSafeInteger(budget) || budget <= 0) throw Error('Parent deadline required');

  const deadline = Date.now() + budget;

  const remaining = () => {
    const value = deadline - Date.now();

    if (value <= 0) throw Error('Parent deadline exceeded');

    return String(value);
  };

  const report = (stage: string, count: number) => { process.stderr.write(JSON.stringify({ stage, count }) + '\n'); };

  const { probePreviewVarlock } = await import('../../task-workspace/preview-varlock.js');
  const { runPreviewTurn } = await import('../../agent-transport/preview-turn-parent.js');
  const result = await composeDevelop({
    async implement(input, changes) {
      const proof = await probePreviewVarlock('/opt/varlock/bin/cli.js', 'messages-native-implement', { work: input.work, task: input.task, round: 1, changes });

      if (proof.substitution !== 'observed' || !proof.implementationChanges) throw Error('Native implementation unqualified');

      report('native-changes', 1);

      return proof.implementationChanges;
    },
    review: input => runPreviewTurn([args[0], remaining()], input),
  }, report);

  remaining();
  process.stdout.write('compose-develop:revise-blocked-cleanup-ok\n');

  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runComposeParent(process.argv.slice(2)).catch(() => { process.stderr.write('compose-develop:failed\n'); process.exitCode = 1; });
}
