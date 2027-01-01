import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { PrivateEvidence, type ArchiveRef } from './evidence.js';
import type { RemoteRunnerClaim } from '../../../../../packages/workflow-runtime/src/remote-receiver.ts';

export type ServiceHandle = { identity: string; recipe: 'loopback-otlp/v1'; data: string; endpoint: string; health(): Promise<boolean> };
export type ServiceExport = { identity: string; recipe: 'loopback-otlp/v1'; archive: ArchiveRef };
/** Per-job process owner, never serialized as a PID/socket. No arbitrary worker recipes. */
export class LocalServices {
  private instances = new Map<string, { handle: ServiceHandle; process: ChildProcess; exit: Promise<number | null>; state: 'active' | 'stopped' }>();
  constructor(readonly root: string, readonly evidence: PrivateEvidence) {}
  async otlp(identity: string): Promise<ServiceHandle> {
    if (!/^[a-zA-Z0-9][\w.-]{0,159}$/.test(identity)) throw Error('Invalid service identity');

    const old = this.instances.get(identity);

    if (old) { if (old.state !== 'active' || !await old.handle.health()) throw Error('Owned service unhealthy/stopped; explicit restore required');

      return old.handle; }

    const data = join(this.root, identity);

    await mkdir(data, { recursive: true, mode: 0o700 });
    const log = await open(join(data, 'process-' + randomUUID() + '.log'), 'wx', 0o600);
    const child = spawn(process.execPath, ['--import', fileURLToPath(new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url)), fileURLToPath(new URL('./otlp-worker.ts', import.meta.url)), data], { stdio: ['ignore', 'pipe', log.fd], env: { PATH: process.env.PATH, HOME: data } });
    const exit = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    let text = '';
    const ready = new Promise<string>((resolve, reject) => { child.stdout!.on('data', part => { text += part;

        if (text.includes('\n')) { try { resolve(JSON.parse(text.split('\n')[0]).endpoint); } catch (e) { reject(e); } } }); child.once('error', reject); child.once('exit', () => reject(Error('OTLP exited before readiness'))); });
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const endpoint = await Promise.race([ready, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('OTLP readiness timeout')), 10000); })]);
      const handle: ServiceHandle = { identity, recipe: 'loopback-otlp/v1', data, endpoint, health: async () => { try { return (await fetch(endpoint + '/health', { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } } };

      if (!await handle.health()) throw Error('OTLP health failed');

      this.instances.set(identity, { handle, process: child, exit, state: 'active' });

      return handle;
    } catch (error) { child.kill('SIGTERM'); await exit;

      throw error; }
    finally { if (timer) clearTimeout(timer);

      await log.close(); }
  }
  async stop(identity: string) {
    const instance = this.instances.get(identity);

    if (!instance) throw Error('Unowned service');

    if (instance.state === 'stopped') return;

    instance.process.kill('SIGTERM');
    const code = await instance.exit;

    instance.state = 'stopped';

    if (code !== 0) throw Error('Service did not drain cleanly');
  }
  async export(identity: string, execution: string, claim: RemoteRunnerClaim): Promise<ServiceExport> {
    const instance = this.instances.get(identity);

    if (!instance) throw Error('Unowned service');

    await this.stop(identity);
    await writeFile(join(instance.handle.data, 'service.json'), JSON.stringify({ identity, recipe: 'loopback-otlp/v1' }), { mode: 0o600 });

    return { identity, recipe: 'loopback-otlp/v1', archive: await this.evidence.retain(execution, claim, instance.handle.data) };
  }
  async restore(value: ServiceExport, expected: Parameters<PrivateEvidence['restore']>[2]) {
    if (value.recipe !== 'loopback-otlp/v1' || !/^[a-zA-Z0-9][\w.-]{0,159}$/.test(value.identity) || this.instances.has(value.identity)) throw Error('Foreign/existing service');

    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.evidence.restore(value.archive, join(this.root, value.identity), expected);
    const metadata = JSON.parse(await readFile(join(this.root, value.identity, 'service.json'), 'utf8'));

    if (metadata.identity !== value.identity || metadata.recipe !== value.recipe) throw Error('Service export identity mismatch');

    return this.otlp(value.identity);
  }
  async cleanup() { for (const identity of this.instances.keys()) await this.stop(identity); }
}
