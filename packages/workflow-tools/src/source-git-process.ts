import { spawn } from 'node:child_process';
import { devNull } from 'node:os';

/** Structured failure retains Git's actual status and bounded stderr, not a guessed cause. */
export class SourceGitError extends Error {
  readonly argv: readonly string[];
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
  constructor(message: string, argv: readonly string[], status: number | null,
    signal: NodeJS.Signals | null, stderr: string) {
    super(message); this.name = 'SourceGitError';
    this.argv = argv; this.status = status; this.signal = signal; this.stderr = stderr;
  }
}

/** Host-side only. No shell, inherited Git overrides, network operations or interactive input. */
export function runSourceGit(directory: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const argv = ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + devNull,
    '-c', 'protocol.allow=never', '-C', directory, ...args];

  return new Promise((resolve, reject) => {
    const child = spawn('git', argv, { detached: process.platform !== 'win32',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let failed = false, failure: unknown, killTimer: ReturnType<typeof setTimeout> | undefined;
    const chunks: Buffer[][] = [[], []], sizes = [0, 0];

    const kill = (kind: NodeJS.Signals) => {
      try { if (child.pid) process.platform === 'win32' ? child.kill(kind) : process.kill(-child.pid, kind); } catch { /* already exited */ }
    };

    const stop = (reason: unknown) => {
      if (!failed) { failed = true; failure = reason; }

      kill('SIGTERM');

      if (!killTimer) { killTimer = setTimeout(() => kill('SIGKILL'), 250); killTimer.unref(); }
    };

    const abort = () => stop(signal.reason);

    for (const [index, stream] of [child.stdout, child.stderr].entries()) stream.on('data', (chunk: Buffer) => {
      sizes[index] += chunk.length;

      if (sizes[index] > 1_000_000) stop(new Error('Git output exceeded 1000000 byte bound'));
      else chunks[index].push(chunk);
    });
    child.once('error', error => { if (!failed) { failed = true; failure = error; } });
    child.once('close', (code, termination) => {
      // close establishes direct-child closure only. Kill any remaining group
      // members before settling; orphan reaping is asynchronous and OS-owned.
      if (failed) kill('SIGKILL');

      clearTimeout(killTimer); signal.removeEventListener('abort', abort);

      if (failed) reject(failure);
      else if (code !== 0) reject(new SourceGitError('Git command failed', argv, code, termination, Buffer.concat(chunks[1]).toString('utf8')));
      else resolve(Buffer.concat(chunks[0]).toString('utf8').trim());
    });
    signal.addEventListener('abort', abort, { once: true });

    if (signal.aborted) abort();
  });
}
