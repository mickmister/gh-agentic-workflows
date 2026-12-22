import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProofError } from './proof.ts';

export const fly = {
  version: '0.5.39',
  url: 'https://github.com/superfly/flyctl/releases/download/v0.5.39/flyctl_0.5.39_Linux_x86_64.tar.gz',
  sha256: '0c279dccc5404d74b7e23f917c63f7bd428fe66af7530bfb9bf47a84c5be5761',
};
export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export function processEnvironment(home: string, token?: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    FLY_CONFIG_DIR: join(home, 'fly'),
    TMPDIR: home,
    ...(token ? { FLY_API_TOKEN: token } : {}),
    NO_COLOR: '1',
  };
}
// Bounded output capture only for public version metadata; proxy output is discarded.
export function startProcess(command: string, args: string[], env: NodeJS.ProcessEnv, capture = false) {
  const child = spawn(command, args, { env, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'] });
  let alive = true;
  let output = '';
  child.stdout?.on('data', chunk => { if (output.length < 4096) output += chunk.toString().slice(0, 4096 - output.length); });
  const done = new Promise<number | null>(resolve => {
    child.once('error', () => { alive = false; resolve(null); });
    child.once('close', code => { alive = false; resolve(code); });
  });
  return {
    alive: () => alive,
    async wait(timeout: number) {
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([done.then(code => ({ code, output })),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ProofError('PROCESS_TIMEOUT')), timeout); })]);
      } finally { clearTimeout(timer); }
    },
    async stop() {
      if (!alive) { await done; return; }
      child.kill('SIGTERM');
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([done, new Promise<void>(resolve => {
          timer = setTimeout(() => { if (alive) child.kill('SIGKILL'); resolve(); }, 2000);
        })]);
        await done;
      } finally { clearTimeout(timer); }
    },
  };
}
export async function runProcess(command: string, args: string[], env: NodeJS.ProcessEnv, capture = false) {
  const proc = startProcess(command, args, env, capture);
  try {
    const result = await proc.wait(15000);
    if (result.code !== 0) throw new ProofError('PROCESS_FAILED');
    return result.output;
  } finally { await proc.stop(); }
}
export async function assertPortFree() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 16380, exclusive: true }, resolve);
  });
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
export function verifyArchive(bytes: Uint8Array) {
  if (createHash('sha256').update(bytes).digest('hex') !== fly.sha256) throw new ProofError('ARCHIVE_CHECKSUM');
}
export async function installFly(root: string) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new ProofError('PLATFORM_UNSUPPORTED');
  const response = await fetch(fly.url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.body) throw new ProofError('DOWNLOAD_FAILED');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 100 * 1024 * 1024) {
      // Throwing from the iterator cancels the stream without accessing a locked body.
      throw new ProofError('DOWNLOAD_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  verifyArchive(bytes);
  const archive = join(root, 'fly.tar.gz');
  const bin = join(root, 'bin');
  const home = join(root, 'installer-home');
  await mkdir(bin, { mode: 0o700 });
  await mkdir(home, { mode: 0o700 });
  await writeFile(archive, bytes, { mode: 0o600 });
  const env = processEnvironment(home);
  await runProcess('tar', ['-xzf', archive, '-C', bin, 'flyctl'], env);
  const executable = join(bin, 'flyctl');
  const version = await runProcess(executable, ['version'], env, true);
  if (!/^flyctl v0\.5\.39(?:\s|$)/.test(version.trim())) throw new ProofError('BINARY_VERSION');
  return executable;
}
