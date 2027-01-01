import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { createServer } from 'node:net';
import type { SandboxProvider, SandboxHandle, SandboxCapabilities, SandboxFsOptions } from '@tanstack/ai-sandbox';
import { previewCanaryEnvironment } from './preview-canary-environment.js';
import { observeCanaryProcess } from './preview-canary-process.js';
import { observeCanaryAnnouncement } from './preview-canary-announcement.js';
import { probeCanaryHealth, type CanaryEvidence } from './preview-canary-startup.js';
import { previewTurnEnvironment } from './preview-turn-fixture.js';
import { previewLocalStartup } from './preview-local-startup.js';

const command = 'opencode serve --hostname=127.0.0.1 --port=4096';

const denied = async (): Promise<never> => { throw Error('Unsupported preview local operation'); };

const caps: SandboxCapabilities = Object.freeze({ fs: true, exec: false, env: true, ports: true,
  backgroundProcesses: true, writableStdin: false, killableProcesses: true,
  snapshots: false, networkPolicy: false, durableFilesystem: true, fork: false });
const admissions = new WeakSet<object>();

export function admitPreviewLocal(admission: string) {
  if (admission !== '--parent-network-none-disposable' || process.platform !== 'linux'
    || Object.entries(networkInterfaces()).some(([name, values]) => name !== 'lo' && values?.length)) {
    throw Error('Preview local admission refused');
  }

  const capability = Object.freeze({});

  admissions.add(capability);

  return capability;
}

/** Restricted single-use launch resource, not a general sandbox or host isolation. */
export function previewLocalProvider(input: {
  root: string; home: string; binary: string; signal: AbortSignal; admission?: object;
  startAdmission(): void; evidence: CanaryEvidence; onPort?: () => void;
  /** Controlled scheduling barrier only; grants no launch authority. */
  beforeWorkspace?: () => Promise<void>;
  /** Parent offline-turn probe only; validated fixed loopback provider config. */
  fixtureEndpoint?: string;
}): SandboxProvider & { cleanup(): Promise<void> } {
  const { signal: lifetime, startAdmission, evidence, onPort, admission, beforeWorkspace, fixtureEndpoint } = input;
  const root = resolve(input.root);
  const home = resolve(input.home);

  if (!isAbsolute(input.root) || !isAbsolute(input.home) || input.binary !== '/usr/local/bin/opencode'
    || home === root || home.startsWith(root + sep)) throw Error('Explicit separate preview local paths required');

  const launchEnvironment = fixtureEndpoint === undefined ? previewCanaryEnvironment(home)
    : previewTurnEnvironment(previewCanaryEnvironment(home), fixtureEndpoint);
  const handles = new Map<string, { handle: SandboxHandle; revoked(): boolean }>();
  let used = false;
  let closed = false;
  let acquisition: Promise<SandboxHandle> | undefined;
  let cleanupResult: Promise<void> | undefined;
  const closing = new AbortController();
  const provider: SandboxProvider & { cleanup(): Promise<void> } = {
    name: 'preview-local-container', capabilities: () => caps,
    cleanup() {
      closed = true;
      closing.abort();
      cleanupResult ??= (async () => {
        if (acquisition) await acquisition.catch(() => {});

        for (const { handle } of handles.values()) await handle.destroy();
      })();

      return cleanupResult;
    },
    create(options) {
      if (closed) return Promise.reject(Error('Preview provider closed'));

      if (acquisition) return Promise.reject(Error('Single-use preview resource refused'));

      // Register before any filesystem await (or caller re-entry).
      acquisition = Promise.resolve().then(async () => {
      if (closed) throw Error('Preview provider closed');

      lifetime.throwIfAborted(); options.signal?.throwIfAborted();

      if (used || !options.id || options.env && Object.keys(options.env).length) throw Error('Single-use preview resource refused');

      used = true;
      let revoked = false;
      const destruction = new AbortController();
      let launched = false;
      let stop: (() => Promise<void>) | undefined;
      let pending: Promise<unknown> | undefined;
      let destroyed: Promise<void> | undefined;

      const check = (signal?: AbortSignal) => {
        if (closed || revoked) throw Error('Preview handle revoked');

        lifetime.throwIfAborted(); signal?.throwIfAborted();
      };

      const path = async (value: string, options?: SandboxFsOptions) => {
        check(options?.signal);
        const target = resolve(value);

        if (target !== root && !target.startsWith(root + sep)) throw Error('Preview workspace escape');

        let cursor = '/';

        for (const part of target.split('/').filter(Boolean)) {
          cursor = resolve(cursor, part);

          try { if ((await fs.lstat(cursor)).isSymbolicLink()) throw Error('Preview symlink refused'); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }

        check(options?.signal);

        return target;
      };

      const workspace = await path(root, options);

      await beforeWorkspace?.();
      check(options.signal);
      await fs.mkdir(workspace, { recursive: true });
      check(options.signal);
      let startup: ReturnType<typeof previewLocalStartup> | undefined;
      const handle: SandboxHandle = { id: options.id, provider: provider.name, workspaceRoot: root, capabilities: caps,
        fs: {
          read: async (p, o) => fs.readFile(await path(p, o), { encoding: 'utf8', signal: o?.signal }),
          readBytes: async (p, o) => fs.readFile(await path(p, o), { signal: o?.signal }),
          write: async (p, data, o) => { await fs.writeFile(await path(p, o), data, { signal: o?.signal }); },
          mkdir: async (p, o) => { await fs.mkdir(await path(p, o), { recursive: true }); },
          list: async (p, o) => { const base = await path(p, o);

 return Promise.all((await fs.readdir(base, { withFileTypes: true })).map(async entry => ({
            name: entry.name, path: await path(resolve(base, entry.name), o), type: entry.isDirectory() ? 'dir' as const : 'file' as const,
          }))); },
          remove: async (p, o) => { await fs.rm(await path(p, o), { recursive: true, force: true }); },
          rename: async (a, b, o) => { const from = await path(a, o); const to = await path(b, o);

 check(o?.signal); await fs.rename(from, to); },
          exists: async (p, o) => { try { await fs.stat(await path(p, o));

 return true; } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;

 throw error;
          } },
        },
        git: { clone: denied, status: denied, add: denied, commit: denied, push: denied, pull: denied, branch: denied },
        env: { set: async values => { check();

 if (launched || Object.keys(values).length) throw Error('Preview environment mutation refused'); } },
        process: { exec: denied, spawn: (requested, options) => {
          const operation = async () => {
            check(options?.signal);

            if (launched || requested !== command || options?.cwd !== root || !options.signal) throw Error('Preview serve command refused');

            launched = true;
            let env = { ...launchEnvironment };

            if (options.env) {
              if (Object.keys(options.env).some(key => key !== 'OPENCODE_CONFIG_CONTENT')) throw Error('Preview launch environment refused');

              const config = JSON.parse(options.env.OPENCODE_CONFIG_CONTENT ?? '{}');

              if (Object.keys(config).some(key => key !== 'mcp')) throw Error('Preview configuration refused');

              for (const server of Object.values(config.mcp ?? {}) as { type: string; url: string; enabled: boolean }[]) {
                const url = new URL(server.url);

                if (server.type !== 'remote' || !server.enabled || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
                  || url.username || url.password) throw Error('Preview bridge endpoint refused');
              }

              env = { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...JSON.parse(env.OPENCODE_CONFIG_CONTENT!), ...config }) };
            }

            startAdmission();
            check(options.signal);

            if (!admission || !admissions.has(admission)) throw Error('Verified parent admission required');

            admitPreviewLocal('--parent-network-none-disposable');
            const reservation = createServer();

            await new Promise<void>((yes, no) => { reservation.once('error', no); reservation.listen(4096, '127.0.0.1', yes); });
            await new Promise<void>((yes, no) => reservation.close(error => error ? no(error) : yes()));
            check(options.signal);
            const signal = AbortSignal.any([lifetime, options.signal, destruction.signal, closing.signal]);
            const child = spawn('/usr/local/bin/opencode', ['serve', '--hostname=127.0.0.1', '--port=4096'],
              { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
            const waited = new Promise<number>(yes => child.once('exit', code => yes(code ?? -1)));
            const state = observeCanaryProcess(child);
            const announcement = observeCanaryAnnouncement(child, signal);

            startup = previewLocalStartup({ state, signal, announcement, evidence,
              probe: () => probeCanaryHealth('http://127.0.0.1:4096', signal) });
            child.once('exit', startup.revoke);
            child.once('error', startup.revoke);
            stop = startup.stop;
            const cleanup = stop;

            await startup.start();
            check(options.signal);

            return { pid: child.pid!, stdin: { write: denied, end: denied },
              stdout: (async function* () { yield 'opencode server listening on http://127.0.0.1:4096\n'; })(),
              stderr: (async function* () {})(), wait: () => waited,
              kill: async (signal?: NodeJS.Signals | number) => { if (signal && signal !== 'SIGTERM') throw Error('Preview signal refused');

 await cleanup(); },
            };
          };

          if (pending) return Promise.reject(Error('Single-use preview launch refused'));

          const result = Promise.resolve().then(operation);

 pending = result;

          return result;
        } },
        ports: { connect: async (port, options) => {
          check(options?.signal);

          if (!startup) throw Error('Preview port refused');

          return startup.connect(port, options?.signal, () => { onPort?.(); check(options?.signal); });
        } },
        destroy: () => {
          revoked = true;
          startup?.revoke();
          destruction.abort();
          destroyed ??= (async () => { if (pending) await pending.catch(() => {});

 if (stop) await stop(); })();

          return destroyed;
        },
      };

      handles.set(handle.id, { handle, revoked: () => revoked });

      return handle;
      });

      return acquisition;
    },
    async resume(options) { if (closed) throw Error('Preview provider closed');

 lifetime.throwIfAborted(); options.signal?.throwIfAborted(); const entry = handles.get(options.id);

 return entry && !entry.revoked() ? entry.handle : null; },
    async destroy(options) { options.signal?.throwIfAborted(); await handles.get(options.id)?.handle.destroy(); },
  };

  return provider;
}
