import { spawn } from 'node:child_process';

/** Bounded POSIX owned process group, extracted from the qualified proof seam.
 * Not containment of escaped descendants or supervisor SIGKILL. Failure leaves session busy. */
export async function agentTurnProcess(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; deadline: number; bytes: number; signal: AbortSignal; prompt: string }) {
  options.signal.throwIfAborted();
  const ms = options.deadline - Date.now();
  if (ms <= 0 || ms > 2147483647) throw new Error('Invalid parent deadline');
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[][] = [[], []]; let bytes = 0, failure: unknown, done = false;
    let cleanup: ReturnType<typeof setTimeout> | undefined;
    const kill = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const finish = () => {
      if (done) return; done = true;
      kill(); clearTimeout(timer); clearTimeout(cleanup); options.signal.removeEventListener('abort', abort);
      if (failure) reject(failure); else resolve({ stdout: Buffer.concat(chunks[0]).toString('utf8'), stderr: Buffer.concat(chunks[1]).toString('utf8') });
    };
    const stop = (reason: unknown) => {
      failure ??= reason; kill();
      cleanup ??= setTimeout(() => { failure = new Error('UnsupportedContainment: descendant retained pipes'); child.stdout.destroy(); child.stderr.destroy(); child.unref(); finish(); }, 1000);
    };
    const abort = () => stop(options.signal.reason);
    const timer = setTimeout(() => stop(new Error('Parent deadline')), ms);
    options.signal.addEventListener('abort', abort, { once: true });
    for (const [i, stream] of [child.stdout, child.stderr].entries()) stream.on('data', (part: Buffer) => {
      bytes += part.length; if (bytes > options.bytes) stop(new Error('Agent output bound')); else chunks[i].push(part);
    });
    child.stdin.on('error', () => {}); child.stdin.end(options.prompt);
    child.once('error', error => { failure ??= error; finish(); });
    child.once('close', code => { if (code !== 0) failure ??= new Error('Agent process failed'); finish(); });
    if (options.signal.aborted) abort();
  });
}
