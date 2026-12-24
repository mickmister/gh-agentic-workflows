import { spawn } from 'node:child_process';

/** POSIX owned-group witness, not a sandbox. Never retains bytes beyond limit. */
export async function bounded(bin: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; ms: number; bytes: number; signal?: AbortSignal; inheritedGroup?: boolean; cleanupMs?: number }) {
  options.signal?.throwIfAborted();

  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn(bin, args, { cwd: options.cwd, env: options.env, detached: !options.inheritedGroup, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[][] = [[], []]; let size = 0, failure: Error | undefined, finished = false;
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;

    const kill = () => { if (child.pid) try { process.kill(options.inheritedGroup ? child.pid : -child.pid, 'SIGKILL'); } catch {} };

    const stop = (reason: string) => {
      failure ??= new Error(reason); kill();
      cleanupTimer ??= setTimeout(() => {
        failure = new Error('UnsupportedContainment: cleanup deadline; descendant may retain pipes');
        child.stdout.destroy(); child.stderr.destroy(); child.unref(); finish(null);
      }, options.cleanupMs ?? 1000);
    };

    const abort = () => stop('canceled');
    const signal = () => stop('caller interrupted');
    const timer = setTimeout(() => stop('inner deadline'), options.ms);

    options.signal?.addEventListener('abort', abort, { once: true });
    process.once('SIGTERM', signal); process.once('SIGINT', signal);
    for (const [i, stream] of [child.stdout, child.stderr].entries()) stream.on('data', (chunk: Buffer) => {
      size += chunk.length;

      if (size > options.bytes) stop('output overflow'); else chunks[i].push(chunk);
    });
    child.once('error', error => { failure ??= error; kill(); });

    function finish(code: number | null) {
      if (finished) return;

      finished = true;
      kill(); clearTimeout(timer); clearTimeout(cleanupTimer); options.signal?.removeEventListener('abort', abort);
      process.removeListener('SIGTERM', signal); process.removeListener('SIGINT', signal);

      if (failure) reject(failure); else resolve({ stdout: Buffer.concat(chunks[0]).toString(), stderr: Buffer.concat(chunks[1]).toString(), code });
    }

    child.once('close', finish);

    if (options.signal?.aborted) abort();
  });
}
