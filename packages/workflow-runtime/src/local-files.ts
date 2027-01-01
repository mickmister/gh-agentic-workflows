import { constants } from 'node:fs';
import { lstat, realpath, open, opendir } from 'node:fs/promises';
import { relative, resolve, join, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { bounded } from './local-lifecycle.ts';

const exec = promisify(execFile);

export async function canonicalDirectory(directory: string, signal: AbortSignal) {
  if (resolve(directory) !== directory || directory === '/') throw Error('Canonical non-root absolute directory required');

  let parent = '/';

  for (const part of directory.split('/').filter(Boolean)) {
    parent = join(parent, part);
    const info = await bounded(lstat(parent), signal);

    if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Directory symlink/non-directory denied');
  }

  if (await bounded(realpath(directory), signal) !== directory) throw Error('Directory alias denied');
}

export async function validateLocalRoots(roots: { checkout: string; directory: string; home: string }, pins: { runtime: string; source: string; remote: string }, signal: AbortSignal) {
  const paths = [roots.checkout, roots.directory, roots.home];

  for (const directory of paths) await canonicalDirectory(directory, signal);
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++)
    if (paths[i] === paths[j] || paths[i].startsWith(paths[j] + sep) || paths[j].startsWith(paths[i] + sep)) throw Error('Runtime/source/home roots overlap');
  const git = async (cwd: string, ...args: string[]) => (await exec('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], {
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }, signal, timeout: 5000, maxBuffer: 100000 })).stdout.trim();

  for (const [directory, commit] of [[roots.checkout, pins.runtime], [roots.directory, pins.source]]) {
    // Prepared ordinary repositories only. Reject config indirection before Git
    // parses includes or status/checkout can consult external helpers/objects.
    await canonicalDirectory(join(directory, '.git'), signal);
    const config = await readPrivateFile(directory, '.git/config', signal, 64000);
    const text = config.toString('utf8');
    const keys = (await exec('git', ['config', '--no-includes', '--file', join(directory, '.git/config'), '--name-only', '--list'], {
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, signal, timeout: 5000, maxBuffer: 64000,
    })).stdout.trim().split('\n').filter(Boolean);

    if (keys.some(key => !/^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|hookspath|fsmonitor)|init\.templatedir|remote\.[^.]+\.(?:url|fetch)|branch\.[^.]+\.(?:remote|merge))$/i.test(key)))
      throw Error('Repository config indirection/unsupported configuration denied');

    if (/^\s*\[\s*(?:include|includeIf|filter|extensions)\b/im.test(text)
      || /^\s*(?:worktree|alternates|objectDirectory)\s*=/im.test(text)) throw Error('Repository config indirection denied');

    for (const path of ['.git/objects/info/alternates', '.git/objects/info/http-alternates', '.git/info/attributes']) {
      try { await bounded(lstat(join(directory, path)), signal); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;

        throw error; }

      throw Error('External objects/attributes denied');
    }

    // Attributes can select filters; reject them in the prepared pin before any
    // checkout. This policy deliberately supports no source filter drivers.
    if ((await git(directory, 'ls-files', '--', '.gitattributes', '**/.gitattributes')).trim()) throw Error('Source attributes unsupported');

    if (await git(directory, 'rev-parse', '--show-toplevel') !== directory || await git(directory, 'rev-parse', 'HEAD') !== commit
      || await git(directory, 'status', '--porcelain', '--untracked-files=all')) throw Error('Dirty/unpinned/aliased checkout denied');
  }

  if (await git(roots.directory, 'remote', 'get-url', 'origin') !== pins.remote) throw Error('Source remote identity mismatch');
}

/** Known private execution data only; source/checkouts/credential files are not
 * discovered recursively. Same-handle nofollow read plus ancestor checks. Host
 * home must be exclusive/trusted: Node lacks openat2 beneath-directory handles. */
export async function readPrivateFile(root: string, path: string, signal: AbortSignal, limit: number) {
  const chunks: Buffer[] = [];

  for await (const chunk of readPrivateChunks(root, path, signal, limit)) chunks.push(chunk);

  return Buffer.concat(chunks);
}

/** Finite working buffers; Infinity exempts known transcripts from a total ceiling. */
export async function* readPrivateChunks(root: string, path: string, signal: AbortSignal, limit: number) {
  if (!path || path.split('/').some(part => !part || part === '.' || part === '..') || path.includes('\\')) throw Error('Invalid private evidence path');

  const file = resolve(root, path);

  if (relative(root, file).startsWith('..') || !file.startsWith(root + sep)) throw Error('Evidence escaped root');

  await canonicalDirectory(root, signal);
  const parts = path.split('/');

  if (parts.length > 8) throw Error('Evidence depth bound');

  if (parts.length > 1) await canonicalDirectory(join(root, ...parts.slice(0, -1)), signal);

  const handle = await bounded(open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK), signal);

  try {
    const before = await bounded(handle.stat(), signal);

    if (!before.isFile() || before.nlink !== 1 || before.size > limit) throw Error('Unsafe or oversized private evidence file');

    let size = 0;

    while (true) {
      // Multiple of three allows incremental canonical base64 digesting.
      const chunk = Buffer.alloc(Math.min(63999, limit - size + 1));
      const { bytesRead } = await bounded(handle.read(chunk, 0, chunk.length, size), signal);

      if (!bytesRead) break;

      size += bytesRead;

      if (size > limit) throw Error('Private evidence byte bound');

      yield chunk.subarray(0, bytesRead);
    }

    const after = await bounded(handle.stat(), signal);

    if (before.ino !== after.ino || before.dev !== after.dev || after.nlink !== 1 || before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw Error('Evidence changed during read');

    if (size !== before.size) throw Error('Evidence changed during read');
  } finally { await bounded(handle.close(), signal); }
}

export async function* privateEvidence(root: string, signal: AbortSignal) {
  // Explicit names match native host-owned outputs; unknown files are excluded.
  const permitted = new Set(['engine-output.json', 'result.json', 'assessment.json']);
  const directory = await bounded(opendir(root), signal); let count = 0;

  try {
    for await (const entry of directory) {
      signal.throwIfAborted();

      if (++count > 1024) throw Error('Evidence enumeration bound');

      if (permitted.has(entry.name)) {
        if (!entry.isFile()) throw Error('Private evidence must be regular files');

        yield entry.name;
      }
    }
  } finally { /* async directory iterator closes its owned handle */ }
}
