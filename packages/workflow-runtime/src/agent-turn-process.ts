import { spawn } from 'node:child_process';
import { openSync, closeSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { NativeFailure, privateCause, type NativeFailureKind } from './native-failure.ts';

/** POSIX owned process group with complete private output spooling.
 * Not containment of escaped descendants or supervisor SIGKILL. Failure leaves session busy. */
export async function agentTurnProcess(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; deadline: number; bytes: number; signal: AbortSignal; prompt: string }) {
  if (options.signal.aborted) throw new NativeFailure('canceled', undefined, privateCause(options.signal.reason));

  const ms = options.deadline - Date.now();

  if (ms <= 0 || ms > 2147483647) throw new NativeFailure('deadline');

  return new Promise<{ stdout: string; stderr: string; logs?: { stdout: string; stderr: string; complete: boolean; stdoutBytes: number; stderrBytes: number; previewBytes: number; clipped: boolean; retrieval: string } }>((resolve, reject) => {
    const log = join(options.cwd, `process-${randomUUID()}`);
    const fds = [openSync(log + '.stdout', 'wx', 0o600), openSync(log + '.stderr', 'wx', 0o600)];
    const child = spawn(process.execPath, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ['pipe', fds[0], fds[1]] });

    fds.forEach(closeSync);
    let bytes = 0, retained = 0, failure: unknown, done = false;
    let code: number | null = null, exitSignal: NodeJS.Signals | null = null;
    const fail = (kind: NativeFailureKind, cause?: unknown) => new NativeFailure(kind, undefined, cause === undefined ? undefined : privateCause(cause));
    let cleanup: ReturnType<typeof setTimeout> | undefined;

    const kill = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {} };

    const finish = () => {
      if (done) return;

      done = true;
      kill(); clearTimeout(timer); clearTimeout(cleanup); options.signal.removeEventListener('abort', abort);

      const preview = (path: string) => { const fd = openSync(path, 'r');

        try { const size = statSync(path).size;

          bytes += size; const data = Buffer.alloc(Math.min(size, 24000));

          readSync(fd, data); retained += data.length;

          return data.toString('utf8'); } finally { closeSync(fd); } };

      const output = { stdout: preview(log + '.stdout'), stderr: preview(log + '.stderr'), logs: { stdout: log + '.stdout', stderr: log + '.stderr', complete: true,
        stdoutBytes: statSync(log + '.stdout').size, stderrBytes: statSync(log + '.stderr').size,
        previewBytes: retained, clipped: bytes > retained,
        retrieval: 'Host-private spool paths; remote retention manifest maps invocation-relative paths to verified immutable chunks; not a worker file-read capability' } };

      if (failure) reject(new NativeFailure(failure instanceof NativeFailure ? failure.kind : 'process-spawn', undefined,
        { code, signal: exitSignal, observedBytes: bytes, retainedBytes: Math.min(retained, 48000), stdout: Buffer.from(output.stdout).subarray(0, 24000).toString('utf8'), stderr: Buffer.from(output.stderr).subarray(0, 24000).toString('utf8'), cause: privateCause(failure) })); else resolve(output);
    };

    const stop = (reason: unknown) => {
      failure ??= reason; kill();
      cleanup ??= setTimeout(() => { failure = fail('containment', failure);  child.unref(); finish(); }, 1000);
    };

    const abort = () => stop(fail(Date.now() >= options.deadline ? 'deadline' : 'canceled', options.signal.reason));
    const timer = setTimeout(() => stop(fail('deadline')), ms);

    options.signal.addEventListener('abort', abort, { once: true });
    // Full streams spool directly to private files; native session is the result
    // evidence, not stdout commentary. No stream-volume kill or pipe buffer.

    child.stdin!.on('error', () => {}); child.stdin!.end(options.prompt);
    child.once('error', error => { failure ??= fail('process-spawn', error); finish(); });
    child.once('close', (status, signal) => { code = status; exitSignal = signal;

      if (status !== 0) failure ??= fail(signal ? 'process-signal' : 'process-exit');

      finish(); });

    if (options.signal.aborted) abort();
  });
}
