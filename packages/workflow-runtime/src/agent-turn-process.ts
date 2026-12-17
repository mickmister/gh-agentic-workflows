import { spawn } from 'node:child_process';
import { NativeFailure, privateCause, type NativeFailureKind } from './native-failure.ts';

/** Bounded POSIX owned process group, extracted from the qualified proof seam.
 * Not containment of escaped descendants or supervisor SIGKILL. Failure leaves session busy. */
export async function agentTurnProcess(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; deadline: number; bytes: number; signal: AbortSignal; prompt: string }) {
  if (options.signal.aborted) throw new NativeFailure('canceled', undefined, privateCause(options.signal.reason));
  const ms = options.deadline - Date.now();
  if (ms <= 0 || ms > 2147483647) throw new NativeFailure('deadline');
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[][] = [[], []]; let bytes = 0, retained = 0, failure: unknown, done = false;
    let code: number | null = null, exitSignal: NodeJS.Signals | null = null;
    const fail = (kind: NativeFailureKind, cause?: unknown) => new NativeFailure(kind, undefined, cause === undefined ? undefined : privateCause(cause));
    let cleanup: ReturnType<typeof setTimeout> | undefined;
    const kill = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const finish = () => {
      if (done) return; done = true;
      kill(); clearTimeout(timer); clearTimeout(cleanup); options.signal.removeEventListener('abort', abort);
      const output = { stdout: Buffer.concat(chunks[0]).toString('utf8'), stderr: Buffer.concat(chunks[1]).toString('utf8') };
      if (failure) reject(new NativeFailure(failure instanceof NativeFailure ? failure.kind : 'process-spawn', undefined,
        { code, signal: exitSignal, observedBytes: bytes, retainedBytes: Math.min(retained, 48000), stdout: Buffer.from(output.stdout).subarray(0, 24000).toString('utf8'), stderr: Buffer.from(output.stderr).subarray(0, 24000).toString('utf8'), cause: privateCause(failure) })); else resolve(output);
    };
    const stop = (reason: unknown) => {
      failure ??= reason; kill();
      cleanup ??= setTimeout(() => { failure = fail('containment', failure); child.stdout.destroy(); child.stderr.destroy(); child.unref(); finish(); }, 1000);
    };
    const abort = () => stop(fail(Date.now() >= options.deadline ? 'deadline' : 'canceled', options.signal.reason));
    const timer = setTimeout(() => stop(fail('deadline')), ms);
    options.signal.addEventListener('abort', abort, { once: true });
    for (const [i, stream] of [child.stdout, child.stderr].entries()) stream.on('data', (part: Buffer) => {
      bytes += part.length;
      const prefix = part.subarray(0, Math.max(0, options.bytes - retained));
      chunks[i].push(prefix); retained += prefix.length;
      if (bytes > options.bytes) stop(fail('output-bound'));
    });
    child.stdin.on('error', () => {}); child.stdin.end(options.prompt);
    child.once('error', error => { failure ??= fail('process-spawn', error); finish(); });
    child.once('close', (status, signal) => { code = status; exitSignal = signal;
      if (status !== 0) failure ??= fail(signal ? 'process-signal' : 'process-exit'); finish(); });
    if (options.signal.aborted) abort();
  });
}
