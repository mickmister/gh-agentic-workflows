import { execFile } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createExecBackedGit, type ProcessOptions, type SandboxProcess } from '@tanstack/ai-sandbox';
import { z } from 'zod';
import { repositoriesSchema, resolveWorkspace, type RangeCommand, type WorkspaceSource } from '../development-pilot/workspace-ranges.js';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const relative = z.string().min(1).refine(value => value.split('/').every(part =>
  /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part) && part !== '..' && part !== '.git' && !part.endsWith('.')), 'Unsafe relative path');
const absolute = z.string().refine(value => path.isAbsolute(value) && path.normalize(value) === value &&
  value !== '/' && !value.endsWith('/') && /^[A-Za-z0-9_./ -]+$/.test(value) && !value.split('/').includes('.git'), 'Expected credential-free absolute local path');
const pinSchema = z.strictObject({
  version: z.literal(1), runId: id,
  repositories: z.array(z.strictObject({ repo: z.string(), branch: z.string(), origin: absolute, directory: relative,
    sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/) })).length(2),
  agents: z.array(z.strictObject({ id, cwd: relative })).min(1),
});

export type WorkspacePin = z.infer<typeof pinSchema>;
export type LocalRepository = { repo: string; origin: string; directory: string };
export type AgentDirectory = { id: string; cwd: string };

function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function validatePin(value: WorkspacePin): WorkspacePin {
  const pin = pinSchema.parse(value);

  repositoriesSchema.parse(pin.repositories.map(({ repo, branch }) => ({ repo, branch })));

  const [a, b] = pin.repositories;

  if (overlaps(a.directory.toLowerCase(), b.directory.toLowerCase()) || overlaps(a.origin, b.origin)) throw Error('Overlapping repositories');

  if (new Set(pin.agents.map(agent => agent.id.toLowerCase())).size !== pin.agents.length) throw Error('Duplicate agent');

  for (const agent of pin.agents) {
    if (!pin.repositories.some(repo => agent.cwd === repo.directory || agent.cwd.startsWith(`${repo.directory}/`))) throw Error('Agent cwd outside repositories');
  }

  if (pin.repositories.some(repo => repo.directory.split('/')[0] === 'workspace-state.json')) throw Error('Reserved workspace path');

  return pin;
}

/** Reject symlinks in every existing path component, including ancestors. */
async function safePath(target: string): Promise<void> {
  const parsed = path.parse(target);
  let current = parsed.root;

  for (const part of target.slice(parsed.root.length).split('/').filter(Boolean)) {
    current = path.join(current, part);

    try {
      if ((await lstat(current)).isSymbolicLink()) throw Error('Symlink path rejected');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

async function noSymlinks(root: string): Promise<void> {
  await safePath(root);

  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw Error('Symlink tree rejected');

    if (entry.isDirectory()) await noSymlinks(path.join(root, entry.name));
  }
}

// No inherited HOME, Git configuration, credential helpers, tokens, proxy or SSH environment.
function environment(home: string): NodeJS.ProcessEnv {
  return { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: home, XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null',
    GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '',
    GIT_CONFIG_KEY_2: 'protocol.file.allow', GIT_CONFIG_VALUE_2: 'always' };
}

async function execute(program: string, args: string[], cwd: string, home: string, signal?: AbortSignal) {
  return new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve, reject) => {
    execFile(program, args, { cwd, env: environment(home), signal, timeout: 30_000, maxBuffer: 4_194_304, encoding: 'utf8' }, (error, stdout, stderr) => {
      // Do not forward command strings, stderr, paths or potentially sensitive Git diagnostics.
      if (error) return reject(Error('Workspace command failed; details withheld'));

      resolve({ stdout, stderr, exitCode: 0 });
    });
  });
}

async function git(cwd: string, home: string, ...args: string[]): Promise<string> {
  return (await execute('/usr/bin/git', args, cwd, home)).stdout.trim();
}

/** Trusted runner input only. Discovery establishes membership, never task commits.
 * Resolve each branch ONCE; persist this returned pin in the runner's durable store.
 * No remote URL is accepted: this increment deliberately supports local Git origins only.
 */
export async function pinWorkspace(input: {
  runId: string; source: WorkspaceSource; repositories: LocalRepository[]; agents: AgentDirectory[];
}, discover?: RangeCommand): Promise<WorkspacePin> {
  id.parse(input.runId);

  const membership = await resolveWorkspace(input.source, discover);

  if (membership.length !== 2 || input.repositories.length !== 2 || input.repositories.some(repo => !membership.some(member => member.repo === repo.repo))) throw Error('Exactly two authorized repositories required');

  // Validate everything before executing Git, including duplicate membership and target paths.
  const plan = validatePin({ version: 1, runId: input.runId, agents: input.agents,
    repositories: input.repositories.map(repo => ({ ...repo, branch: membership.find(member => member.repo === repo.repo)!.branch, sha: '0'.repeat(40) })) });

  for (const repo of plan.repositories) {
    await noSymlinks(repo.origin);
    // Git reads config from the trusted local origin, never from the invoking user's HOME.
    repo.sha = await git(repo.origin, '/nonexistent-task-workspace-home', 'rev-parse', '--verify', `refs/heads/${repo.branch}^{commit}`);
  }

  return validatePin(plan);
}

export type AgentWorkspace = {
  cwd: string;
  exec: SandboxProcess['exec'];
  git: Pick<ReturnType<typeof createExecBackedGit>, 'status' | 'branch'>;
};
export type ProvisionedWorkspace = { root: string; branch: string; agents: Record<string, AgentWorkspace>; resumed: boolean; elapsedMs: number };

/** Fresh checkout or warm resume. root must be private to this trusted runner.
 * mkdir is the exclusive run claim; a partial/failed checkout is NOT automatically stolen.
 * Restoring a lost checkout means provisioning the SAME pin in a fresh root.
 */
export async function provisionWorkspace(value: WorkspacePin, runsRoot: string): Promise<ProvisionedWorkspace> {
  const started = performance.now();
  const pin = validatePin(value);

  absolute.parse(runsRoot);
  await safePath(runsRoot);

  const root = path.join(runsRoot, pin.runId);
  const home = path.join(root, '.home');
  const state = path.join(root, 'workspace-state.json');
  const branch = `task-runs/${pin.runId}`;

  if (pin.repositories.some(repo => overlaps(repo.origin, root))) throw Error('Origin overlaps destination');

  await mkdir(runsRoot, { recursive: true, mode: 0o700 });

  let resumed = false;

  try {
    await mkdir(root, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;

    resumed = true;
  }

  await noSymlinks(root);

  if (resumed) {
    let stored: unknown;

    try {
      stored = JSON.parse(await readFile(state, 'utf8'));
    } catch {
      throw Error('Run is claimed, incomplete or missing its trusted state');
    }

    if (JSON.stringify(validatePin(stored as WorkspacePin)) !== JSON.stringify(pin)) throw Error('Run already claimed by a different pin');
  } else {
    await mkdir(home, { mode: 0o700 });

    for (const repo of pin.repositories) {
      await noSymlinks(repo.origin);

      const target = path.join(root, repo.directory);

      await mkdir(path.dirname(target), { recursive: true });
      await git(root, home, 'clone', '--no-local', '--no-checkout', '--', repo.origin, target);
      // A force-moved branch need not retain the pin in its reachable history.
      // Fetch the exact object, never re-resolve the branch during restore.
      await git(target, home, 'fetch', '--no-tags', 'origin', repo.sha);
      await git(target, home, 'cat-file', '-e', `${repo.sha}^{commit}`);

      const tree = await git(target, home, 'ls-tree', '-r', repo.sha);

      if (/^(120000|160000) /m.test(tree)) throw Error('Symlinks and submodules are not supported');

      await git(target, home, 'checkout', '-b', branch, repo.sha);
      // No publication/pull destination or embedded origin credentials in a worker checkout.
      await git(target, home, 'remote', 'remove', 'origin');
    }
  }

  for (const repo of pin.repositories) {
    const target = path.join(root, repo.directory);

    if (await git(target, home, 'rev-parse', '--show-toplevel') !== target || await git(target, home, 'branch', '--show-current') !== branch) throw Error('Checkout identity changed');

    // HEAD may include explicit worker edits/commits on warm resume; do not reset or infer them.
    await git(target, home, 'merge-base', '--is-ancestor', repo.sha, 'HEAD');
  }

  const agents: Record<string, AgentWorkspace> = Object.create(null);

  for (const agent of pin.agents) {
    const cwd = path.join(root, agent.cwd);

    await safePath(cwd);

    if (!(await lstat(cwd)).isDirectory()) throw Error('Agent cwd must exist');

    const exec: SandboxProcess['exec'] = async (command, options?: ProcessOptions) => {
      if (options?.env && Object.keys(options.env).length) throw Error('Environment injection is not supported');

      const at = options?.cwd ?? cwd;

      if (!path.isAbsolute(at) || !overlaps(root, at) || at === root || !at.startsWith(`${root}/`) || path.normalize(at) !== at) throw Error('Command cwd outside run');

      await noSymlinks(root);

      return execute('/bin/sh', ['-c', command], at, home, options?.signal);
    };

    const sandboxGit = createExecBackedGit({ exec, spawn: async () => { throw Error('Background processes not supported in this slice'); } }, cwd);

    // TanStack's optional dir becomes `git -C`, not ProcessOptions.cwd.
    // Bind helpers to this agent's validated cwd so it cannot bypass cwd checks.
    const boundDirectory = async (directory?: string): Promise<void> => {
      if (directory !== undefined && directory !== cwd) throw Error('Git directory must equal agent cwd');

      await safePath(cwd);
      await noSymlinks(root);
    };

    agents[agent.id] = { cwd, exec, git: {
      status: async directory => {
        await boundDirectory(directory);

        return sandboxGit.status();
      },
      branch: async directory => {
        await boundDirectory(directory);

        return sandboxGit.branch();
      },
    } };
  }

  if (!resumed) await writeFile(state, JSON.stringify(pin), { flag: 'wx', mode: 0o600 });

  return { root, branch, agents, resumed, elapsedMs: performance.now() - started };
}
