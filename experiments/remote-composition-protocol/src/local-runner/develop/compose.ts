import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } from '@tanstack/workflow-runtime';
import { provisionPreviewWorkspace } from '../../task-workspace/preview-provision.js';
import { createDevelopWorkflow } from './workflow.js';
import type { DevelopPorts, Changes } from './contracts.js';

const exec = promisify(execFile);

type Turns = { edit?: (input: Parameters<DevelopPorts['agents']['implement']>[0]) => Promise<void> } & Pick<DevelopPorts['agents'], 'review'> & {
  implement(input: Parameters<DevelopPorts['agents']['implement']>[0], changes: Changes): Promise<Changes>;
};

/** Disposable change with explicit fixture/native-edit authorship. No live reasoning claim. */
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
        if (turns.edit) await turns.edit(input);
        else await writeFile(join(input.work.cwd, 'value.cjs'), 'module.exports = 1;\n');

        const path = join(input.work.cwd, 'value.cjs');
        const stat = await lstat(path);
        const expectedDiff = 'diff --git a/value.cjs b/value.cjs\n--- a/value.cjs\n+++ b/value.cjs\n@@ -1 +1 @@\n-module.exports = 0;\n+module.exports = 1;';
        const diff = await git(input.work.cwd, 'diff', '--no-ext-diff', '--no-color', '--no-renames', '--', 'value.cjs');

        if (!stat.isFile() || stat.isSymbolicLink() || await readFile(path, 'utf8') !== 'module.exports = 1;\n' ||
          await git(input.work.cwd, 'status', '--porcelain', '--untracked-files=all') !== 'M value.cjs' ||
          diff.replace(/^index [0-9a-f]+\.\.[0-9a-f]+ 100644\n/m, '') !== expectedDiff) throw Error('Unexpected edit or diff');

        report('exact-file-diff', 1);
        await git(input.work.cwd, 'add', '--', 'value.cjs');
        await git(input.work.cwd, 'commit', '-m', turns.edit ? 'Claude edits fixed fixture; host verifies and commits' : 'trusted fixture authors change, Claude submits only');
        const commit = await git(input.work.cwd, 'rev-parse', 'HEAD');

        report(turns.edit ? 'native-authored-change' : 'trusted-change', 1);

        return turns.implement(input, { taskId: runId, changes: [{ repo: input.work.repo, base, commits: [commit] }] });
      },
      async review(input, signal) { report('checked-candidate', input.check.ok ? 1 : 0);

 return turns.review(input, signal); },
      async interview() { throw Error('Offline composition interviews unqualified'); },
    } };
    const definition = createDevelopWorkflow(ports, { maxRounds: 1 });
    const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false, workflows: { develop: { version: 'v1', load: async () => definition } } });
    const result = await runtime.startRun({ workflowId: 'develop', runId, input: { runId, workspace: workspace.cwd, task: turns.edit ? 'Read and Edit the fixed disposable file; host verifies and commits, then submit actual Changes.' : 'Submit the trusted fixture-authored change only; do not edit or run commands.' } });
    const output = result.run?.output as { main?: { status: string; reason?: string }; interviews?: { status: string }[] };

    if (result.kind !== 'completed' || result.run?.runId !== runId || result.run.workflowId !== 'develop' || result.run.status !== 'finished' ||
      output?.main?.status !== 'blocked' || output.main.reason !== 'Repair rounds exhausted' || integrations !== 0 ||
      output.interviews?.length !== 2 || output.interviews.some(item => item.status !== 'failed') ||
      await git(workspace.cwd, 'rev-parse', workspace.destination) !== base || await git(source, 'rev-parse', 'HEAD') !== base) throw Error('Composition not qualified');

    report('main-blocked', 1);
    report('interviews-unqualified', 2);

    return { status: 'blocked' as const, integrations: 0, interviews: 'unqualified' as const, authorship: turns.edit ? 'native Claude edit' : 'trusted fixture' };
  } finally { await rm(root, { recursive: true, force: true }); }
}

export function admitComposeArgs(args: string[]) {
  if ((args.length !== 2 && args.length !== 3) || args[0] !== '--parent-network-none-disposable' ||
    !/^[1-9][0-9]*$/.test(args[1] ?? '') || !Number.isSafeInteger(Number(args[1])) ||
    (args.length === 3 && !['--claude-edit', '--claude-resume'].includes(args[2]))) throw Error('Invalid compose arguments');

  return { budget: Number(args[1]), editing: args.length === 3 };
}

export function composeSuccessToken(editing: boolean) {
  return editing ? 'compose-develop:claude-edit-revise-blocked-cleanup-ok' : 'compose-develop:revise-blocked-cleanup-ok';
}

/** Success is published only after cleanup and the original deadline check.
 * The injected remover exists for controlled failure tests, not CLI configuration.
 */
export async function completeComposeSession<T>(root: string | undefined, work: () => Promise<T>,
  remaining: () => unknown, success: () => void,
  remove: (root: string) => Promise<unknown> = root => rm(root, { recursive: true, force: true })) {
  let result: T;

  try { result = await work(); }
  finally { if (root) await remove(root); }

  remaining();
  success();

  return result;
}

export function reportResumeQualification(proof: { substitution: string; implementationChanges?: unknown;
  implementProof?: { firstAccepted: boolean; acknowledgement: boolean; invalidated: boolean; replySent: boolean } },
  report: (stage: string, count: number) => void) {
  report('resume-first-request-exact', proof.implementProof?.firstAccepted === true ? 1 : 0);
  report('resume-acknowledgement-exact', proof.implementProof?.acknowledgement === true ? 1 : 0);
  report('original-session-retained-history', proof.substitution === 'observed' && !!proof.implementationChanges &&
    proof.implementProof?.firstAccepted === true && proof.implementProof.acknowledgement === true &&
    proof.implementProof.replySent === true && proof.implementProof.invalidated === false ? 1 : 0);
}

export async function runComposeParent(args: string[]) {
  const { budget, editing } = admitComposeArgs(args);
  const { requireNativeContainer } = await import('../../task-workspace/preview-varlock-messages.js');
  const { admitPreviewLocal } = await import('../../agent-transport/preview-local.js');

  await requireNativeContainer();
  admitPreviewLocal(args[0] ?? '');
  const deadline = Date.now() + budget;

  const remaining = () => {
    const value = deadline - Date.now();

    if (value <= 0) throw Error('Parent deadline exceeded');

    return String(value);
  };

  const report = (stage: string, count: number) => { process.stderr.write(JSON.stringify({ stage, count }) + '\n'); };

  const { probePreviewVarlock } = await import('../../task-workspace/preview-varlock.js');
  const { runPreviewTurn } = await import('../../agent-transport/preview-turn-parent.js');
  const sameSession = args[2] === '--claude-resume';
  const sessionRoot = sameSession ? await mkdtemp(join(tmpdir(), 'compose-session-')) : undefined;
  const continuation = sessionRoot ? { home: sessionRoot, edited: false } : undefined;

  return completeComposeSession(sessionRoot, () => composeDevelop({
    ...(editing ? { async edit(input: Parameters<DevelopPorts['agents']['implement']>[0]) {
      const changes = { taskId: input.work.runId, changes: [{ repo: input.work.repo, base: input.work.base, commits: [input.work.base] }] };
      const proof = await probePreviewVarlock('/opt/varlock/bin/cli.js', 'messages-native-implement', { work: input.work, task: input.task, round: 1, changes }, true, continuation);

      report('edit-qualified', proof.substitution === 'observed' ? 1 : 0);
      report('edit-receiver-completed', proof.editProof?.completed === true ? 1 : 0);
      report('edit-receiver-invalidated', proof.editProof?.invalidated === true ? 1 : 0);
      report('edit-proxy-summary-exact', proof.editProof?.summaryMatches === true ? 1 : 0);
      for (let index = 0; index < 3; index++) report(`edit-request-${index + 1}-exact`, proof.editProof?.requestShapes?.[index] === true ? 1 : 0);
      report('edit-three-requests', proof.editProof?.requests === 3 ? 1 : 0);
      report('edit-read-result-exact', proof.editProof?.shapes[0] === true ? 1 : 0);
      report('edit-write-result-exact', proof.editProof?.shapes[1] === true ? 1 : 0);

      if (proof.substitution !== 'observed') throw Error('Native edit unqualified');
    } } : {}),
    async implement(input, changes) {
      const proof = await probePreviewVarlock('/opt/varlock/bin/cli.js', 'messages-native-implement', { work: input.work, task: input.task, round: 1, changes }, false, continuation);

      if (sameSession) reportResumeQualification(proof, report);

      if (proof.substitution !== 'observed' || !proof.implementationChanges) throw Error('Native implementation unqualified');

      report('native-changes', 1);

      return proof.implementationChanges;
    },
    review: input => runPreviewTurn([args[0], remaining()], input),
  }, report), remaining, () => {
    process.stdout.write((sameSession ? 'compose-develop:claude-resumed-revise-blocked-cleanup-ok' : composeSuccessToken(editing)) + '\n');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runComposeParent(process.argv.slice(2)).catch(() => { process.stderr.write('compose-develop:failed\n'); process.exitCode = 1; });
}
