import { lstat, realpath, open, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { z } from 'zod';
import { commit, name, path, repository, sourceVector, sourceVectorDigest, changes } from './contracts.ts';
import { runSourceGit, SourceGitError } from './source-git-process.ts';
export { SourceGitError } from './source-git-process.ts';

const binding = z.strictObject({ repo: name, repository, path, branch: z.string(), context: commit });
const configuration = z.strictObject({ workspace: name, root: z.string(), bindings: z.array(binding).min(1).max(16) });
const request = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('development'), repos: z.array(name).min(1).max(16) }),
  z.strictObject({ kind: z.literal('review'), changes }),
]);
export type SourceGitConfiguration = z.infer<typeof configuration>;
export type SourceGitRequest = z.infer<typeof request>;
export type SourceGitSnapshot = Readonly<{ workspace: string; sources: ReadonlyArray<Readonly<z.infer<typeof sourceVector>[number]>>;
  digest: string; initialHeads: Readonly<Record<string, string>> }>;

function requireValue(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function noSymlinks(target: string) {
  requireValue(isAbsolute(target) && resolve(target) === target, 'Expected canonical absolute path');
  let current = parse(target).root;
  for (const component of target.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, component);
    requireValue(!(await lstat(current)).isSymbolicLink(), 'Symlink paths are unsupported');
  }
  requireValue(await realpath(target) === target, 'Noncanonical path');
}
function branchValid(ref: string) {
  return /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) &&
    ref.split('/').every(p => p && !p.startsWith('.') && !p.endsWith('.') && !p.endsWith('.lock')) && !ref.includes('..');
}

/** Instantiate only from trusted host configuration. Requests contain aliases and full object IDs, never authority. */
export class SourceGitResolver {
  private readonly config: SourceGitConfiguration;
  constructor(config: SourceGitConfiguration) {
    this.config = configuration.parse(config);
    const bindings = this.config.bindings;
    requireValue(new Set(bindings.map(b => b.repo)).size === bindings.length, 'Duplicate configured alias');
    requireValue(new Set(bindings.map(b => b.repository.toLowerCase())).size === bindings.length, 'Duplicate configured repository');
    for (const b of bindings) {
      requireValue(branchValid(b.branch), 'Expected safe fully qualified branch ref');
      for (const other of bindings) if (other !== b)
        requireValue(b.path !== other.path && !b.path.startsWith(other.path + '/'), 'Overlapping repository paths');
    }
  }

  /** One bounded read pass. Returned frozen data is reusable without any further Git calls. */
  async resolve(input: SourceGitRequest, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<SourceGitSnapshot> {
    const timeout = options.timeoutMs ?? 30000;
    requireValue(Number.isInteger(timeout) && timeout > 0 && timeout <= 180000, 'Invalid resolution deadline');
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
    signal.throwIfAborted();
    const selected = request.parse(input);
    const aliases = selected.kind === 'development' ? selected.repos : selected.changes.map(c => c.repo);
    requireValue(new Set(aliases).size === aliases.length, 'Duplicate requested alias');
    requireValue(aliases.every(alias => this.config.bindings.some(b => b.repo === alias)), 'Unknown requested alias');
    await noSymlinks(this.config.root);
    const sources: z.infer<typeof sourceVector> = [], initialHeads: Record<string, string> = Object.create(null);
    for (const b of this.config.bindings) {
      signal.throwIfAborted();
      const directory = join(this.config.root, b.path);
      await noSymlinks(directory);
      const git = (args: string[]) => runSourceGit(directory, args, signal);
      const dotGit = await lstat(join(directory, '.git')).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
      const expectedGitDir = dotGit ? join(directory, '.git') : directory;
      requireValue(!dotGit || dotGit.isDirectory(), 'Linked worktrees and gitfiles are unsupported');
      await noSymlinks(expectedGitDir);
      await checkTree(expectedGitDir, signal);
      const bare = await git(['rev-parse', '--is-bare-repository']);
      requireValue(bare === 'true' || bare === 'false', 'Unsupported repository state');
      const gitDir = bare === 'true' ? directory : join(directory, '.git');
      requireValue((await lstat(gitDir)).isDirectory(), 'Linked worktrees and gitfiles are unsupported');
      await noSymlinks(gitDir);
      requireValue(await git(['rev-parse', '--absolute-git-dir']) === gitDir, 'Repository path mismatch');
      requireValue(await git(['rev-parse', '--path-format=absolute', '--git-common-dir']) === gitDir, 'Shared repository state unsupported');
      if (bare === 'false') requireValue(await git(['rev-parse', '--show-toplevel']) === directory, 'Repository root mismatch');
      requireValue(await git(['rev-parse', '--show-object-format']) === 'sha1', 'Only SHA-1 repositories are supported');
      requireValue(await git(['rev-parse', '--is-shallow-repository']) === 'false', 'Shallow repositories are unsupported');
      const config = await git(['config', '--local', '--list']);
      requireValue(!/(^|\n)(extensions\.(partialclone|worktreeconfig)|remote\..*\.(promisor|partialclonefilter)|core\.alternaterefscommand)=/i.test(config), 'Partial/shared repository state unsupported');
      for (const file of ['objects/info/alternates', 'objects/info/http-alternates', 'info/grafts']) {
        try { await lstat(join(gitDir, file)); throw new Error('Alternate objects and grafts unsupported'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      // Never follow a symlinked metadata tree or object/ref file.

      const origin = (await git(['config', '--local', '--get-all', 'remote.origin.url'])).split('\n');
      requireValue(origin.length === 1 && (origin[0] === `https://github.com/${b.repository}.git` || origin[0] === `https://github.com/${b.repository}`), 'Configured repository identity mismatch');
      const exactCommit = async (oid: string) => {
        commit.parse(oid);
        requireValue(await git(['cat-file', '-t', oid]) === 'commit', 'Expected commit object, not tag/tree/blob');
        requireValue(await git(['rev-parse', '--verify', '--end-of-options', oid + '^{commit}']) === oid, 'Commit identity mismatch');
      };
      await exactCommit(b.context);
      if (!aliases.includes(b.repo)) { sources.push({ repo: b.repo, repository: b.repository, ...(b.path===b.repo ? {} : {checkout:b.path}), commit: b.context }); continue; }
      await git(['check-ref-format', b.branch]);
      const head = await git(['show-ref', '--verify', '--hash', b.branch]);
      await exactCommit(head);
      const ancestor = async (base: string, tip: string) => {
        try { await git(['merge-base', '--is-ancestor', base, tip]); }
        catch (error) {
          if (error instanceof SourceGitError && error.status === 1) throw new Error('Commit is not an ancestor of authorized branch/head');
          throw error;
        }
      };
      if (selected.kind === 'development') {
        initialHeads[b.repo] = head;
        sources.push({ repo: b.repo, repository: b.repository, ...(b.path===b.repo ? {} : {checkout:b.path}), base: head, commit: head });
      } else {
        const change = selected.changes.find(c => c.repo === b.repo)!;
        await exactCommit(change.base); await exactCommit(change.head);
        await ancestor(change.head, head); await ancestor(change.base, change.head);
        sources.push({ repo: b.repo, repository: b.repository, ...(b.path===b.repo ? {} : {checkout:b.path}), base: change.base, commit: change.head });
      }
    }
    signal.throwIfAborted();
    const complete = sourceVector.parse(sources);
    const digest = await sourceVectorDigest(this.config.workspace, complete);
    signal.throwIfAborted();
    return Object.freeze({ workspace: this.config.workspace, sources: Object.freeze(complete.map(s => Object.freeze(s))),
      digest, initialHeads: Object.freeze(initialHeads) });
  }
}

async function checkTree(directory: string, signal: AbortSignal): Promise<void> {
  // Bound metadata traversal too; no symlinked object stores, refs, hooks or config includes.
  let remaining = 100000;
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal.throwIfAborted();
      requireValue(--remaining >= 0, 'Repository metadata exceeds traversal bound');
      requireValue(!entry.isSymbolicLink(), 'Symlinked Git metadata unsupported');
      requireValue(entry.isDirectory() || entry.isFile(), 'Special Git metadata files unsupported');
      if (entry.isDirectory()) await visit(join(dir, entry.name));
    }
  }
  await visit(directory);
  signal.throwIfAborted();
  const configPath = join(directory, 'config'), limit = 1_000_000;
  const metadata = await lstat(configPath);
  requireValue(metadata.isFile(), 'Git config must be a regular file');
  requireValue(metadata.size <= limit, 'Git config exceeds 1000000 byte bound');
  // NONBLOCK avoids opening a swapped FIFO; NOFOLLOW rejects a swapped symlink.
  // Recheck the opened descriptor and cap actual bytes even if the file grows.
  const handle = await open(configPath, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  let config: string;
  try {
    signal.throwIfAborted();
    const stat = await handle.stat();
    requireValue(stat.isFile(), 'Git config must be a regular file');
    requireValue(stat.size <= limit, 'Git config exceeds 1000000 byte bound');
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = handle.createReadStream({ autoClose: false, signal, start: 0, end: limit });
    for await (const chunk of stream) {
      signal.throwIfAborted();
      size += chunk.length;
      requireValue(size <= limit, 'Git config exceeds 1000000 byte bound');
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    config = Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally { await handle.close(); }
  requireValue(!/^\s*\[\s*include(?:if)?\b/im.test(config), 'Git config includes unsupported');
}
