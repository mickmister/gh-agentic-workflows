import { execFile } from 'node:child_process';
import { z } from 'zod';

const repoId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/)
  .refine(value => !value.endsWith('.git') && !value.includes('..') && !value.endsWith('.'), 'Use canonical owner/name');
const branch = z.string().min(1).max(240).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .refine(value => !value.startsWith('refs/') && !value.includes('..') && !value.includes('//') &&
    value.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')), 'Unsafe branch ref');
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'Expected full lowercase commit SHA');
const handle = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const repository = z.strictObject({ repo: repoId, branch });

function uniqueRepositories(values: readonly { repo: string }[], ctx: z.RefinementCtx) {
  const seen = new Set<string>();

  for (const value of values) {
    const key = value.repo.toLowerCase();

    if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `Duplicate repository: ${value.repo}` });

    seen.add(key);
  }
}

// Discovery supplies membership only. No branch tip, base or task commit is inferred.
export const repositoriesSchema = z.array(repository).min(1).superRefine(uniqueRepositories);
export const workspaceSource = z.union([
  z.strictObject({ workspaceId: handle }),
  z.strictObject({ repositories: repositoriesSchema }),
]);
export const changesSchema = z.array(z.strictObject({
  repo: repoId, base: sha, commits: z.array(sha).min(1),
}).superRefine((change, ctx) => {
  if (new Set(change.commits).size !== change.commits.length || change.commits.includes(change.base)) ctx.addIssue({ code: 'custom', message: 'Task commits must be distinct and exclude the base' });
})).min(1).superRefine(uniqueRepositories);
export const taskChangesSchema = z.strictObject({ taskId: z.string().trim().min(1).max(200), changes: changesSchema });
export type WorkspaceSource = z.infer<typeof workspaceSource>;
export type WorkspaceRepositories = z.infer<typeof repositoriesSchema>;
export type TaskChanges = z.infer<typeof taskChangesSchema>;

/** Injected published nugs CLI boundary; no Git commands or remote-tip resolution. */
export type RangeCommand = (program: 'nugs', args: readonly string[]) => Promise<string>;
const command: RangeCommand = (program, args) => new Promise((resolve, reject) => {
  execFile(program, [...args], { timeout: 15_000, maxBuffer: 1_048_576, encoding: 'utf8',
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ...(process.env.HOME ? { HOME: process.env.HOME } : {}) },
  }, (error, stdout) => error ? reject(Error(`nugs failed (${error.code ?? 'unknown'}); output details withheld`)) : resolve(stdout));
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

/** Discover authorized membership, NOT task changes. Explicit repositories never invoke nugs.
 * Worker must create isolated task checkouts and verify submitted bases and ordered commit
 * parent chains, completeness, no extra/missing committed changes, clean state and exact
 * materialization. Neither branch history nor workspace membership identifies task commits.
 */
export async function resolveWorkspace(source: WorkspaceSource, run: RangeCommand = command): Promise<WorkspaceRepositories> {
  const input = workspaceSource.parse(source);

  if ('repositories' in input) return input.repositories;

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

  return repositoriesSchema.parse(inspected.manifest.repositories.map(item => {
    const origins = item.remotes.filter(remote => remote.name === 'origin');

    if (origins.length !== 1) throw Error('Exactly one origin required for every repository');

    if (!item.branch.startsWith('refs/heads/')) throw Error('Manifest branch must be refs/heads/BRANCH');

    return repository.parse({ repo: githubRepository(origins[0].url), branch: item.branch.slice('refs/heads/'.length) });
  }));
}

/** Repository order is irrelevant; task, base and commit-series order must match exactly. */
export function assertSameChanges(expected: TaskChanges, actual: TaskChanges): void {
  const left = taskChangesSchema.parse(expected);
  const right = taskChangesSchema.parse(actual);

  if (left.taskId !== right.taskId || left.changes.length !== right.changes.length || left.changes.some(change => {
    const other = right.changes.find(item => item.repo === change.repo);

    return !other || other.base !== change.base || other.commits.length !== change.commits.length || change.commits.some((commit, index) => other.commits[index] !== commit);
  })) throw Error('Task changes do not match');
}

/** Only changed repos are submitted. One commit per edited repo preferred; series allowed.
 * The final listed commit is the implicit head. Structural validation is not Git proof.
 */
export function assertCandidate(workspace: WorkspaceRepositories, taskId: string, actual: TaskChanges): void {
  const membership = repositoriesSchema.parse(workspace);
  const candidate = taskChangesSchema.parse(actual);

  if (candidate.taskId !== taskId) throw Error('Candidate targets another task');

  if (candidate.changes.some(change => !membership.some(item => item.repo === change.repo))) throw Error('Candidate contains a repository outside the workspace');
}
