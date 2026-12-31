import { spawn } from 'node:child_process';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, parse } from 'node:path';
import { createPreviewWorkspace, type PreviewHost } from './preview.js';

export type PreviewProvisionInput = {
  runId: string;
  source: string;
  /** Immutable full commit ID selected by the trusted host, not a branch lookup. */
  base: string;
  /** Existing private canonical parent. A fresh child is exclusively claimed. */
  runsRoot: string;
  repo: string;
  tools: Record<string, string>;
  checks: PreviewHost['checks'];
  verifyReview: PreviewHost['verifyReview'];
  localCredentialFree: true;
};

function toolsEnvironment(values: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};

  for (const [key, value] of Object.entries(values)) {
    if (!['PATH', 'LANG', 'LC_ALL', 'TZ'].includes(key) || typeof value !== 'string' || value.includes('\0')) throw Error('Provision environment key/value not allowlisted');

    env[key] = value;
  }

  if (!env.PATH || env.PATH.split(':').some(part => !isAbsolute(part))) throw Error('Absolute trusted tool PATH required');

  return env;
}

async function canonical(directory: string): Promise<void> {
  if (!isAbsolute(directory) || await realpath(directory) !== directory) throw Error('Canonical absolute directory required');

  let current = parse(directory).root;

  for (const part of directory.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);

    if ((await lstat(current)).isSymbolicLink()) throw Error('Symlink ancestor rejected');
  }
}

/** Local-only provisioning. A failed/claimed root is never reset, reused or deleted.
 * Clone metadata is private to this run: worker commits and staging ref never touch
 * the source repository's ref store. Host must still enforce OS access isolation.
 */
export async function provisionPreviewWorkspace(input: PreviewProvisionInput) {
  if (input.localCredentialFree !== true || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(input.runId) ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.base) || typeof input.verifyReview !== 'function' || !input.checks.length) throw Error('Missing trusted provisioning wiring');

  const env = toolsEnvironment(input.tools);
  const { runId, source, runsRoot, base, repo, verifyReview } = input;
  const checks = input.checks.map(check => ({ program: check.program, args: [...check.args] }));

  await canonical(source);
  await canonical(runsRoot);

  const parent = await lstat(runsRoot);

  if (!parent.isDirectory() || (parent.mode & 0o077) !== 0 || parent.uid !== process.getuid?.()) throw Error('Run parent must be private and host-owned');

  const root = join(runsRoot, runId);

  if (source === root || source.startsWith(`${root}/`) || root.startsWith(`${source}/`)) throw Error('Source overlaps run');

  // mkdir is the only run claim; EEXIST fails closed even after partial failure.
  await mkdir(root, { mode: 0o700 });
  const state = join(root, 'host');
  const cwd = join(root, 'workspace');
  const store = join(state, 'repository.git');
  const destination = `refs/heads/preview-staging/${runId}`;

  await mkdir(state, { mode: 0o700 });

  const roleEnv = async (name: string) => {
    const home = join(state, name);
    const tmp = join(home, 'tmp');

    await mkdir(home, { mode: 0o700 });
    await mkdir(tmp, { mode: 0o700 });

    return { ...env, HOME: home, XDG_CONFIG_HOME: home, TMPDIR: tmp };
  };

  const hostEnv = await roleEnv('git');
  const implementer = await roleEnv('implementer');
  const reviewer = await roleEnv('reviewer');
  const checkEnv = await roleEnv('checks');
  const gitEnv = { ...hostEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file' };

  async function git(at: string, ...args: string[]): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
        { cwd: at, env: gitEnv, stdio: 'ignore' });

      child.on('error', () => reject(Error('Preview provisioning launch failed; reconcile claimed root')));
      child.on('close', code => code === 0 ? resolve() : reject(Error('Preview provisioning failed; reconcile claimed root')));
    });
  }

  // --no-local copies objects instead of shared hardlinks; no remote/network URLs.
  await git(root, 'clone', '--bare', '--no-local', '--no-tags', '--', source, store);
  await git(store, 'cat-file', '-e', `${base}^{commit}`);
  await git(store, 'remote', 'remove', 'origin');
  // Fixed local-only identity makes ordinary worker commits runnable with the
  // returned empty-home environment, without credentials or fixture overrides.
  await git(store, 'config', '--local', 'user.name', 'Preview Implementer');
  await git(store, 'config', '--local', 'user.email', 'preview-implementer@localhost');
  await git(store, 'config', '--local', 'user.useConfigOnly', 'true');
  // Create only if absent, including a source branch with the same staging name.
  await git(store, 'update-ref', '--no-deref', destination, base, '0'.repeat(base.length));
  await git(store, 'worktree', 'add', '--detach', cwd, base);
  const workspace = createPreviewWorkspace({ cwd, repo, destination, preparationPin: { runId, base }, env, checkEnv, checks, verifyReview, localCredentialFree: true });

  return {
    root, cwd, destination,
    // Secret-free immutable pins only; host may persist these, never launch.env.
    pin: { runId, cwd, repo, base, destination },
    workspace,
    launches: { implementer: { cwd, env: implementer }, reviewer: { cwd, env: reviewer } },
  };
}
