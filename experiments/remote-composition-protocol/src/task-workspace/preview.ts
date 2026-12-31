import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { realpath } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { assertCandidate, assertSameChanges, repositoriesSchema, taskChangesSchema } from '../development-pilot/workspace-ranges.js';

// Local structural handoff; the develop lane owns the canonical declarations.
export type PreviewInput = { runId: string; workspace: string; task: string };
export type Work = { runId: string; cwd: string; repo: string; base: string };
export type Changes = { taskId: string; changes: Array<{ repo: string; base: string; commits: string[] }> };
export type Candidate = { work: Work; changes: Changes; commit: string };
export type Check = { ok: boolean; commit: string; summary: string };
export type Review = { decision: 'approve' | 'revise'; commit: string; feedback: string };
export type PreviewCommand = { program: string; args: string[] };
export type PreviewHost = {
  /** Exclusive, host-owned worktree and an unchecked-out local destination branch. */
  cwd: string; repo: string; destination: string;
  /** Trusted provisioning pin; preparation must not adopt another run or base. */
  preparationPin?: { runId: string; base: string };
  /** Explicit credential-free environment. No ambient environment is inherited. */
  env: Record<string, string>;
  /** Optional separate check process environment, never inherited from roles. */
  checkEnv?: Record<string, string>;
  checks: PreviewCommand[];
  /** Independent reviewer authority, not an agent-supplied boolean. Must fail closed. */
  verifyReview: (candidate: Candidate, review: Review) => Promise<boolean>;
  /** Host attests OS/process isolation; this module is NOT a sandbox. */
  localCredentialFree: true;
};

const sha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** No fallback executor, remote access, automatic retry, or workflow journal ownership. */
export function createPreviewWorkspace(host: PreviewHost) {
  if (!host || host.localCredentialFree !== true || typeof host.verifyReview !== 'function' || !host.checks?.length) throw Error('Missing trusted preview wiring');

  if (!isAbsolute(host.cwd) || !/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(host.destination)) throw Error('Invalid local destination');

  const env: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(host.env)) {
    if (!['PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR'].includes(key)) throw Error('Environment key not allowlisted');

    env[key] = value;
  }

  if (!env.PATH || host.checks.some(check => !isAbsolute(check.program) || !Array.isArray(check.args))) throw Error('Explicit native tool paths required');

  const checkEnv: NodeJS.ProcessEnv = { ...env };

  if (host.checkEnv) {
    for (const key of Object.keys(checkEnv)) delete checkEnv[key];

    for (const [key, value] of Object.entries(host.checkEnv)) {
      if (!['PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'HOME', 'XDG_CONFIG_HOME'].includes(key)) throw Error('Check environment key not allowlisted');

      checkEnv[key] = value;
    }

    if (!checkEnv.PATH) throw Error('Explicit check PATH required');
  }

  // Freeze caller-owned settings before any asynchronous operation.
  const config = clone({ cwd: host.cwd, repo: host.repo, destination: host.destination, checks: host.checks, preparationPin: host.preparationPin });
  const verifyReview = host.verifyReview;
  const gitEnv = { ...env, HOME: '/nonexistent-preview-home', XDG_CONFIG_HOME: '/nonexistent-preview-home',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' };
  let work: Work | undefined;
  let pinnedDestination: string;
  let pinnedHeadRef: string | undefined;
  let record: { candidate: Candidate; head: string; tree: string; check?: Check } | undefined;
  let stopped = false;
  let busy = false;

  function run(program: string, args: string[], commandEnv: NodeJS.ProcessEnv, capture: boolean): Promise<{ code: number; stdout: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(program, args, { cwd: config.cwd, env: commandEnv, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'] });
      const chunks: Buffer[] = [];

      // Only Git metadata is collected, without an arbitrary enumeration size limit.
      // Check stdout/stderr are discarded by the OS, not accumulated in memory.
      child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.on('error', () => reject(Error('Preview command launch failed; host reconciliation required')));
      child.on('close', (code, signal) => {
        if (signal || code === null) reject(Error('Preview command interrupted; host reconciliation required'));
        else resolve({ code, stdout: Buffer.concat(chunks).toString('utf8').trim() });
      });
    });
  }

  async function execute(program: string, args: string[], commandEnv: NodeJS.ProcessEnv): Promise<string> {
    const result = await run(program, args, commandEnv, true);

    if (result.code !== 0) throw Error('Preview command failed; diagnostics withheld');

    return result.stdout;
  }

  const git = (...args: string[]) => execute('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', ...args], gitEnv);

  // Concurrent calls and uncertain effects must not be replayed in this instance.
  async function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (stopped || busy) throw Error('Preview workspace stopped or busy; host reconciliation required');

    busy = true;

    try {
      return await operation();
    } catch (error) {
      stopped = true;

      throw error;
    } finally {
      busy = false;
    }
  }

  async function destination(): Promise<string> {
    const fields = (await git('for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', '--', config.destination)).split('\0');

    if (fields.length !== 3 || fields[0] !== config.destination || !sha.test(fields[1]) || fields[2] !== '') throw Error('Destination must be a direct branch ref');

    return fields[1];
  }

  async function clean(): Promise<void> {
    if (await realpath(config.cwd) !== config.cwd || await git('rev-parse', '--show-toplevel') !== config.cwd) throw Error('Workspace identity drift');

    if (pinnedHeadRef !== undefined && await git('rev-parse', '--symbolic-full-name', 'HEAD') !== pinnedHeadRef) throw Error('HEAD reference drift');

    // Skip-worktree/assume-unchanged flags can hide edits from ordinary status.
    if ((await git('ls-files', '-v')).split('\n').some(line => line && !line.startsWith('H '))) throw Error('Unsupported index flags');

    if (await git('status', '--porcelain=v1', '--untracked-files=all', '--ignored')) throw Error('Dirty worktree');

    if (/^160000 /m.test(await git('ls-tree', '-r', 'HEAD'))) throw Error('Submodules unsupported');

    if (await destination() !== pinnedDestination) throw Error('Destination moved');

    if ((await git('worktree', 'list', '--porcelain')).split('\n').includes(`branch ${config.destination}`)) throw Error('Destination is checked out');
  }

  async function publish(commit: string): Promise<void> {
    // Prepare acquires Git's ref lock before the final identity inspection. On older
    // Git, --no-deref alone can replace a same-OID symref, so it is not sufficient.
    const child = spawn('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', 'update-ref', '--no-deref', '--stdin'],
      { cwd: config.cwd, env: gitEnv, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    const replies: string[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    const closed = new Promise<boolean>(resolve => {
      child.on('error', () => { ended = true; wake?.(); resolve(false); });
      child.on('close', code => { ended = true; wake?.(); resolve(code === 0); });
    });

    child.stdin.on('error', () => { ended = true; wake?.(); });
    lines.on('line', line => { replies.push(line); wake?.(); });

    async function send(command: string, expected: string): Promise<void> {
      child.stdin.write(`${command}\n`);

      while (!replies.length && !ended) await new Promise<void>(resolve => { wake = resolve; });

      if (replies.shift() !== expected) throw Error('Destination publication failed; host reconciliation required');
    }

    try {
      await send('start', 'start: ok');
      child.stdin.write(`update ${config.destination} ${commit} ${pinnedDestination}\n`);
      await send('prepare', 'prepare: ok');

      // The configured ref is locked, and no symbolic target will be followed.
      if (await destination() !== pinnedDestination) throw Error('Destination moved');

      await send('commit', 'commit: ok');
      child.stdin.end();

      if (!await closed) throw Error('Destination publication uncertain; host reconciliation required');
    } finally {
      // EOF aborts any uncommitted prepared transaction. Never retry publication.
      child.stdin.end();
      await closed;
      lines.close();
    }
  }

  function sameWork(value: Work): void {
    if (!work || !equal(work, value)) throw Error('Work pin mismatch');
  }

  async function validate(value: Candidate): Promise<void> {
    sameWork(value.work);

    if (!record || !equal(record.candidate, value)) throw Error('Unknown candidate');

    await clean();

    if (await git('rev-parse', 'HEAD') !== record.head || await git('rev-parse', 'HEAD^{tree}') !== record.tree ||
      await git('show', '-s', '--format=%P', value.commit) !== work!.base ||
      await git('rev-parse', `${value.commit}^{tree}`) !== record.tree) throw Error('Candidate or HEAD drift');
  }

  return {
    prepare: (input: PreviewInput): Promise<Work> => exclusive(async () => {
      if (work || !input.runId || !input.task || input.workspace !== config.cwd) throw Error('Invalid or repeated prepare');

      if (config.preparationPin && input.runId !== config.preparationPin.runId) throw Error('Provisioned run pin mismatch');

      await git('check-ref-format', config.destination);
      pinnedDestination = await destination();
      const base = await git('rev-parse', 'HEAD');

      pinnedHeadRef = await git('rev-parse', '--symbolic-full-name', 'HEAD');

      if (config.preparationPin && (base !== config.preparationPin.base || pinnedDestination !== config.preparationPin.base)) throw Error('Provisioned base pin mismatch');

      if (!sha.test(base) || base !== pinnedDestination) throw Error('Workspace must start at destination base');

      await clean();
      work = { runId: input.runId, cwd: config.cwd, repo: config.repo, base };

      // Membership validation does not discover or infer task commits.
      repositoriesSchema.parse([{ repo: config.repo, branch: config.destination.slice(11) }]);

      return clone(work);
    }),
    candidate: (value: Work, submitted: Changes): Promise<Candidate> => exclusive(async () => {
      sameWork(value);
      const changes = taskChangesSchema.parse(submitted);

      assertCandidate([{ repo: config.repo, branch: config.destination.slice(11) }], value.runId, changes);

      if (changes.changes.length !== 1 || changes.changes[0].base !== value.base) throw Error('Expected single pinned repository');

      await clean();
      const head = await git('rev-parse', 'HEAD');
      const commits = changes.changes[0].commits;

      if (record && record.candidate.changes.changes[0].commits.some((commit, index) => commits[index] !== commit)) throw Error('Repair must preserve the full previous series');

      const actual = (await git('rev-list', '--reverse', `${value.base}..HEAD`)).split('\n').filter(Boolean);

      assertSameChanges(changes, { taskId: value.runId, changes: [{ repo: config.repo, base: value.base, commits: actual }] });
      let parent = value.base;

      for (const commit of commits) {
        if (await git('show', '-s', '--format=%P', commit) !== parent) throw Error('Nonlinear or incomplete commit series');

        parent = commit;
      }

      if (head !== parent) throw Error('Submitted tip is not HEAD');

      const tree = await git('rev-parse', 'HEAD^{tree}');
      const commit = await execute('/usr/bin/git', ['-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', value.base, '-m', 'Preview task candidate'],
        { ...gitEnv, GIT_AUTHOR_NAME: 'Preview', GIT_AUTHOR_EMAIL: 'preview@localhost', GIT_COMMITTER_NAME: 'Preview', GIT_COMMITTER_EMAIL: 'preview@localhost' });
      const candidate = { work: clone(value), changes: clone(changes), commit };

      record = { candidate, head, tree };
      await validate(candidate);

      return clone(candidate);
    }),
    check: (candidate: Candidate): Promise<Check> => exclusive(async () => {
      await validate(candidate);
      // Invalidate prior check before running any potentially effectful command.
      record!.check = undefined;
      let ok = true;

      for (const command of config.checks) {
        const result = await run(command.program, command.args, checkEnv, false);

        if (result.code !== 0) ok = false;

        await validate(candidate);
      }

      const check = { ok, commit: candidate.commit, summary: ok ? 'Trusted host checks passed' : 'Trusted host checks failed' };

      record!.check = check;

      return clone(check);
    }),
    integrate: (candidate: Candidate, check: Check, review: Review): Promise<{ commit: string }> => exclusive(async () => {
      await validate(candidate);

      if (!check.ok || !equal(record!.check, check) || check.commit !== candidate.commit) throw Error('Unverified check');

      if (review.decision !== 'approve' || review.commit !== candidate.commit || !await verifyReview(clone(candidate), clone(review))) throw Error('Unverified or stale review');

      await validate(candidate);
      // Candidate has exactly one parent: the unchanged destination base. Atomic local CAS,
      // never a push, force update, merge of worker history, or update of a checked-out branch.
      await publish(candidate.commit);
      stopped = true;

      return { commit: candidate.commit };
    }),
  };
}
