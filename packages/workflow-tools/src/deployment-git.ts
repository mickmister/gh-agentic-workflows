import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { pin } from './contracts.ts';
import type { DeploymentTransport } from './deployment.ts';

/** Node-only trusted transport for a host-bound local Git repository. Never reads worktree bytes.
 * Complete ls-tree output (or refusal) is required; no truncated inventories are returned.
 */
export function gitDeploymentTransport(directory: string, repository: string, signal: AbortSignal): DeploymentTransport {
  async function git(args: string[], maxBuffer: number): Promise<string> {
    signal.throwIfAborted();

    return new Promise((resolve, reject) => {
      execFile('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + devNull,
        '-c', 'protocol.allow=never', '-C', directory, ...args], {
        signal, maxBuffer, encoding: 'buffer', timeout: 10000,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C',
          GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' },
      }, (error, stdout) => {
        if (error) { reject(error);

          return; }

        try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(stdout)); } catch (cause) { reject(cause); }
      });
    });
  }

  async function identity(request: unknown) {
    const value = pin.parse(request);

    if (value.repository !== repository) throw new Error('Git deployment repository mismatch');

    // Check the exact object without tag peeling, BEFORE either entry point accesses paths.
    if (await git(['cat-file', '-t', value.commit], 100) !== 'commit\n') throw new Error('Git deployment pin must identify a commit object');

    return value;
  }

  function entries(text: string) {
    if (!text) return [];

    if (!text.endsWith('\0')) throw new Error('Incomplete Git tree');

    return text.slice(0, -1).split('\0').map(record => {
      const match = /^([0-9]{6}) (blob|tree|commit) [a-f0-9]{40}\t(.+)$/s.exec(record);

      if (!match) throw new Error('Invalid Git tree entry');

      return { mode: match[1], type: match[2], path: match[3] };
    });
  }

  return {
    async list({ maxEntries, ...request }) {
      const value = await identity(request);

      if ((await git(['cat-file', '-t', `${value.commit}:${value.path}`], 100)).trim() !== 'tree') throw new Error('Missing package tree');

      const items = entries(await git(['ls-tree', '-rz', `${value.commit}:${value.path}`], 1_000_000));

      if (items.length > maxEntries) throw new Error('Resource count exceeds bound');

      return { ...value, entries: items.map(item => ({ ...item, path: value.path + '/' + item.path })) };
    },
    async read({ maxBytes, ...request }) {
      const value = await identity(request);
      const items = entries(await git(['ls-tree', '-z', value.commit, '--', `:(literal)${value.path}`], 10000));

      if (items.length !== 1 || items[0].path !== value.path || items[0].type !== 'blob' || !['100644', '100755'].includes(items[0].mode)) throw new Error('Not a regular Git blob');

      const text = await git(['cat-file', 'blob', `${value.commit}:${value.path}`], maxBytes);

      return { ...value, type: 'file', text };
    },
  };
}
