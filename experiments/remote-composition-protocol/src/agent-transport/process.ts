import { spawn } from 'node:child_process';
import type { SpawnHandle } from '@tanstack/ai-sandbox';
import { bounded } from './probe.ts';

export function agentEnvironment(agent: 'claude' | 'pi', source: NodeJS.ProcessEnv): Record<string, string> {
  const required = agent === 'claude'
    ? ['PATH', 'HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN']
    : ['PATH', 'HOME', 'PI_CODING_AGENT_DIR', 'PI_ACP_PI_COMMAND', 'INFERENCE_BASE_URL', 'INFERENCE_API_KEY', 'GPT_MODEL'];
  const env: Record<string, string> = {};

  for (const key of required) {
    if (!source[key]?.trim()) throw new Error(`Required configuration missing: ${key}`);

    env[key] = source[key]!;
  }

  for (const key of agent === 'claude' ? ['HOME', 'CLAUDE_CONFIG_DIR'] : ['HOME', 'PI_CODING_AGENT_DIR', 'PI_ACP_PI_COMMAND']) {
    if (!env[key]!.startsWith('/')) throw new Error(`Configuration must be absolute: ${key}`);
  }

  if (agent === 'pi') {
    let url: URL;

    try {
      url = new URL(env.INFERENCE_BASE_URL!);
    } catch {
      throw new Error('Inference URL must be a valid HTTP(S) URL');
    }

    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Inference URL must be HTTP(S) without embedded credentials');
    }

    env.PI_SKIP_VERSION_CHECK = '1';
  }

  return env;
}

/** Owned Linux process group. No shell and no inherited environment. */
export function spawnStdio(entry: string, args: string[], cwd: string, env: Record<string, string>, detached = true): SpawnHandle {
  const child = spawn(process.execPath, ['--experimental-strip-types', entry, ...args], {
    cwd, env, detached, stdio: ['pipe', 'pipe', 'pipe'],
  });

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let stdinError: Error | undefined;
  let cleanup: Promise<void> | undefined;
  const exit = new Promise<number>((resolveExit) => {
    child.once('error', () => resolveExit(-1));
    child.once('close', (code) => resolveExit(code ?? -1));
  });

  const kill = () => {
    cleanup ??= (async () => {
      if (child.pid) {
        try {
          process.kill(detached ? -child.pid : child.pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }

      await bounded(exit.then(() => undefined), 2_000);
    })();

    return cleanup;
  };

  // Writable emits 'error' as well as invoking write callbacks (notably EPIPE).
  // Keep the listener installed through close; cleanup is shared with the caller.
  child.stdin.on('error', (error) => {
    stdinError = error;
    void kill().catch(() => undefined);
  });

  return {
    pid: child.pid ?? -1,
    stdout: child.stdout as AsyncIterable<string>,
    stderr: child.stderr as AsyncIterable<string>,
    stdin: {
      write: (data) => new Promise<void>((resolveWrite, reject) => {
        if (stdinError) {
          reject(new Error('Child stdin unavailable'));

          return;
        }

        child.stdin.write(data, (error) => {
          if (error) {
            void kill().catch(() => undefined);
            reject(Object.assign(new Error('Child stdin unavailable'), { code: (error as NodeJS.ErrnoException).code }));
          } else resolveWrite();
        });
      }),
      end: () => new Promise<void>((resolveEnd) => { child.stdin.end(resolveEnd); }),
    },
    wait: () => exit,
    kill,
  };
}
