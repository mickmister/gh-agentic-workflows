import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import path from 'node:path';
import type { SandboxProcess, SpawnHandle } from '@tanstack/ai-sandbox';

/** Trusted runner configuration, never model/tool input. Values are not persisted in pins. */
export type RuntimeConfiguration = {
  toolchainPath: string[];
  credentialEnvNames?: string[];
  /** External dependency stores that the runner trusts. Only node_modules links may enter them. */
  dependencyRoots?: string[];
};
export type RuntimeLaunch = { cwd: string; env: Record<string, string> };

export function runtimeEnvironment(home: string, config: RuntimeConfiguration): Record<string, string> {
  if (!config.toolchainPath.length || config.toolchainPath.some(entry => !path.isAbsolute(entry) || entry.includes(':'))) throw Error('Explicit absolute toolchain PATH entries required');

  const env: Record<string, string> = { PATH: config.toolchainPath.join(':'), HOME: home, XDG_CONFIG_HOME: home,
    LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null',
    GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '' };

  for (const name of config.credentialEnvNames ?? []) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || /^(?:GIT_|LD_|DYLD_|NODE_|BASH|ENV$|SHELLOPTS$)/.test(name) || name in env) throw Error('Reserved runtime environment name');

    const value = process.env[name];

    if (value !== undefined) env[name] = value;
  }

  return env;
}

/** Local host-user process bridge, not an OS sandbox. No timer or output truncation. */
export function nativeProcess(launch: RuntimeLaunch, validateCwd: (cwd: string) => Promise<void>): SandboxProcess {
  const start: SandboxProcess['spawn'] = async (command, options) => {
    if (options?.env && Object.keys(options.env).length) throw Error('Configure runtime environment at the trusted launch boundary');

    const cwd = options?.cwd ?? launch.cwd;

    await validateCwd(cwd);
    options?.signal?.throwIfAborted();

    const child = spawn('/bin/sh', ['-c', command], { cwd, env: launch.env, detached: true, stdio: 'pipe' });

    let exited = false;
    let stdinError: Error | undefined;

    // Keep an error listener even between writes: stream errors are asynchronous.
    child.stdin.on('error', error => { stdinError = error; });
    child.once('exit', () => { exited = true; });
    child.once('error', () => { exited = true; });

    const stop = (signal: NodeJS.Signals | number = 'SIGTERM') => {
      if (exited || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;

      try {
        process.kill(-child.pid!, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    };

    const abort = () => stop('SIGTERM');
    const done = new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        exited = true;
        options?.signal?.removeEventListener('abort', abort);
        resolve(code ?? 128 + (signal ? constants.signals[signal] : 0));
      });
    });

    // A background caller can consume streams before awaiting completion.
    void done.catch(() => {});
    options?.signal?.addEventListener('abort', abort, { once: true });

    if (options?.signal?.aborted) abort();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    const input = (data?: string): Promise<void> => new Promise((resolve, reject) => {
      if (stdinError) return reject(stdinError);

      if (child.stdin.destroyed || child.stdin.writableEnded) return reject(Error('Child stdin is closed'));

      const finish = (error?: Error | null) => {
        child.stdin.removeListener('error', onError);
        child.stdin.removeListener('close', onClose);

        if (error) reject(error);
        else resolve();
      };

      const onError = (error: Error) => finish(error);
      const onClose = () => finish(stdinError ?? Error('Child stdin closed during input'));

      child.stdin.once('error', onError);
      child.stdin.once('close', onClose);

      if (data === undefined) child.stdin.end(finish);
      else child.stdin.write(data, finish);
    });

    return {
      pid: child.pid!, stdout: child.stdout as AsyncIterable<string>, stderr: child.stderr as AsyncIterable<string>,
      stdin: {
        write: data => input(data),
        end: () => input(),
      },
      wait: () => done,
      kill: async signal => { stop(signal); },
    } satisfies SpawnHandle;
  };

  const collect = async (stream: AsyncIterable<string>) => {
    let output = '';

    for await (const chunk of stream) output += chunk;

    return output;
  };

  return { spawn: start, exec: async (command, options) => {
    const child = await start(command, options);

    // exec has no input payload. An early child exit can close stdin first;
    // preserve its actual output/status rather than replacing it with EPIPE.
    await child.stdin.end().catch(() => {});

    const [stdout, stderr, exitCode] = await Promise.all([collect(child.stdout), collect(child.stderr), child.wait()]);

    return { stdout, stderr, exitCode };
  } };
}
