import { execFile } from 'node:child_process';
import { z } from 'zod';

// Restricted GitHub identifiers and Git branch names: no options, patterns, traversal or ref syntax.
const repoId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/)
  .refine(value => !value.endsWith('.git') && !value.includes('..') && !value.endsWith('.'), 'Use canonical owner/name');
const branch = z.string().min(1).max(240).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .refine(value => !value.startsWith('refs/') && !value.includes('..') && !value.includes('//') &&
    value.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')), 'Unsafe branch ref');
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'Expected full lowercase commit SHA');
const handle = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const repository = z.strictObject({ repo: repoId, branch, base: sha.optional(), head: sha.optional() });

function uniqueRepositories(values: readonly { repo: string }[], ctx: z.RefinementCtx) {
  const seen = new Set<string>();

  for (const value of values) {
    const key = value.repo.toLowerCase();

    if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `Duplicate repository: ${value.repo}` });

    seen.add(key);
  }
}

export const workspaceSource = z.union([
  z.strictObject({ workspaceId: handle }),
  z.strictObject({ repositories: z.array(repository).min(1).superRefine(uniqueRepositories) }),
]);
export const rangesSchema = z.array(z.strictObject({ repo: repoId, branch, base: sha, head: sha })).min(1).superRefine(uniqueRepositories);
export type WorkspaceSource = z.infer<typeof workspaceSource>;
export type WorkspaceRanges = z.infer<typeof rangesSchema>;

/** Injectable command boundary. Implementations must return stdout or reject on nonzero exit. */
export type RangeCommand = (program: 'nugs' | 'git', args: readonly string[]) => Promise<string>;
const command: RangeCommand = (program, args) => new Promise((resolve, reject) => {
  // Nugs uses the worker's configured workspace and published binary (often under ~/.npm-global).
  // Git tip queries are anonymous by default. Never forward the full process environment.
  const env = program === 'nugs'
    ? { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
    : { PATH: '/usr/local/bin:/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };

  execFile(program, [...args], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
    env: { ...env, LANG: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0' },
  }, (error, stdout) => error ? reject(Error(`${program} failed (${error.code ?? 'unknown'}); no credential/output details retained`)) : resolve(stdout));
});

function githubRepository(url: string): string {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/?#]+\/[^/?#]+?)(?:\.git)?\/?$/.exec(url);

  if (!match) throw Error('Origin must be a credential-free GitHub repository URL');

  return repoId.parse(match[1]);
}

const inspection = z.object({
  workspace: handle, workspace_ref: z.string().optional(), error: z.unknown().optional(),
  manifest: z.object({ schema_version: z.literal(1), workspace: handle,
    repositories: z.array(z.object({ branch: z.string(), remotes: z.array(z.object({ name: z.string(), url: z.string() })) })).min(1),
  }),
});

/** Resolve published workspace membership and pin exact origin tips. Never checks out or mutates.
 * Host obligations: fetch/materialize exactly these ranges, verify base/head objects and ancestry,
 * enforce clean workspaces and candidate isolation. A full SHA supplied here is an identity claim,
 * not proof of existence, reachability, ancestry, authorization or checkout state.
 * Default commands support public GitHub tips without credentials. Private access requires a
 * separately authorized injected command boundary; this module never loads tokens or SSH keys.
 */
export async function resolveWorkspace(source: WorkspaceSource, run: RangeCommand = command): Promise<WorkspaceRanges> {
  const input = workspaceSource.parse(source);
  let repositories: z.infer<typeof repository>[];

  if ('repositories' in input) repositories = input.repositories;
  else {
    let workspace = input.workspaceId;
    let reference: string | undefined;

    if (workspace.startsWith('ws-')) {
      const listed = z.object({ error: z.unknown().optional(), workspaces: z.array(z.object({ workspace_ref: z.string(), workspace: handle })) }).parse(JSON.parse(await run('nugs', ['workspace', 'list'])));

      if (listed.error != null) throw Error('Workspace list failed');

      const matches = listed.workspaces.filter(item => item.workspace_ref === input.workspaceId);

      if (matches.length !== 1) throw Error('Unknown or ambiguous workspace reference');

      workspace = matches[0].workspace;
      reference = input.workspaceId;

      if (listed.workspaces.filter(item => item.workspace === workspace).length !== 1) throw Error('Ambiguous workspace handle');
    }

    const inspected = inspection.parse(JSON.parse(await run('nugs', ['workspace', 'inspect', '--workspace', workspace])));

    if (inspected.error != null) throw Error('Workspace inspection failed');

    if (inspected.workspace !== workspace || inspected.manifest.workspace !== workspace || (reference && inspected.workspace_ref !== reference)) throw Error('Returned workspace identity does not match requested workspace');

    repositories = inspected.manifest.repositories.map(item => {
      const origins = item.remotes.filter(remote => remote.name === 'origin');

      if (origins.length !== 1) throw Error('Exactly one origin required for every repository');

      if (!item.branch.startsWith('refs/heads/')) throw Error('Manifest branch must be refs/heads/BRANCH');

      return repository.parse({ repo: githubRepository(origins[0].url), branch: item.branch.slice('refs/heads/'.length) });
    });
  }

  // Reject duplicate membership before any remote lookups.
  repositories = z.array(repository).min(1).superRefine(uniqueRepositories).parse(repositories);
  const ranges: WorkspaceRanges = [];

  for (const item of repositories) {
    let head = item.head;

    if (!head) {
      const ref = `refs/heads/${item.branch}`;
      const output = await run('git', ['-c', 'credential.helper=', 'ls-remote', '--exit-code', '--refs', '--', `https://github.com/${item.repo}.git`, ref]);
      const lines = output.trim().split('\n');
      const parts = lines[0]?.split('\t');

      if (lines.length !== 1 || parts?.length !== 2 || parts[1] !== ref) throw Error('Origin did not return exactly the requested branch tip');

      head = sha.parse(parts[0]);
    }

    ranges.push({ repo: item.repo, branch: item.branch, base: item.base ?? head, head });
  }

  return rangesSchema.parse(ranges);
}

/** Order-independent comparison, but spelling/branch/range identity must match exactly. */
export function assertSameRanges(expected: WorkspaceRanges, actual: WorkspaceRanges): void {
  const left = rangesSchema.parse(expected);
  const right = rangesSchema.parse(actual);

  if (left.length !== right.length || left.some(item => !right.some(other =>
    item.repo === other.repo && item.branch === other.branch && item.base === other.base && item.head === other.head))) throw Error('Repository ranges do not match');
}

/** Candidate retains every repository, branch and base, changing at least one head.
 * Does not prove ancestry or that changed heads contain a valid implementation: host must check.
 */
export function assertCandidate(start: WorkspaceRanges, actual: WorkspaceRanges): void {
  const initial = rangesSchema.parse(start);
  const candidate = rangesSchema.parse(actual);

  if (initial.length !== candidate.length || initial.some(item => !candidate.some(other =>
    item.repo === other.repo && item.branch === other.branch && item.base === other.base))) throw Error('Candidate changed repository/branch/base membership');

  if (!initial.some(item => candidate.find(other => other.repo === item.repo)?.head !== item.head)) throw Error('Candidate must change at least one head');
}
