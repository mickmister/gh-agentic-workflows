import { spawn } from 'node:child_process';

export type ProcessResult = { code: number; stdout: string; stderr: string };

/** No shell, bounded output, deadline and cancellation; kill only the owned child. */
export function runProcess(command: string, args: string[], options: {
  cwd: string; timeoutMs: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv;
  onStdout?: (text: string) => void;
}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(Error('cancelled'));

      return;
    }

    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? {}, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', failure: Error | undefined;

    const stop = (message: string) => {
      failure ??= Error(message);
      child.kill('SIGKILL');
    };

    const abort = () => stop('cancelled');
    const timer = setTimeout(() => stop('process timeout'), options.timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    };

    options.signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString();

      try { options.onStdout?.(data.toString()); } catch { stop('stdout protocol error'); }

      if (stdout.length + stderr.length > 1_000_000) stop('output limit');
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();

      if (stdout.length + stderr.length > 1_000_000) stop('output limit');
    });
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', code => {
      cleanup();

      if (failure) reject(failure);
      else resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
