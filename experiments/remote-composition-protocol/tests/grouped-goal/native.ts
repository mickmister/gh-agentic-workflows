import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const evidence = resolve(process.env.GROUPED_EVIDENCE!);

await mkdir(evidence, { recursive: true });
const bin = '/home/vkuser/.local/share/postgresql/15.20/usr/lib/postgresql/15/bin';
const cluster = resolve(evidence, 'pgdata'), records: unknown[] = []; let started = false;
const minioBinary = process.env.GROUPED_MINIO_BINARY!;

assert.equal(createHash('sha256').update(await readFile(minioBinary)).digest('hex'), '7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f');
const accessKey = 'local' + randomBytes(10).toString('hex'), secretKey = randomBytes(32).toString('hex');
let minio: ReturnType<typeof spawn> | undefined;
let minioData = '';

async function command(command: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const p = spawn(command, args, { cwd: root, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: evidence, LANG: 'C.UTF-8', TZ: 'UTC', ...extra }, stdio: ['ignore','pipe','pipe'] });
  let stdout = '', stderr = '';

  p.stdout.on('data', d => stdout += d); p.stderr.on('data', d => stderr += d);
  const [code, signal] = await once(p, 'exit');

  records.push({ command, args, pid: p.pid, code, signal, stdout, stderr });
  await writeFile(resolve(evidence, 'native-commands.json'), JSON.stringify(records, null, 2));
  assert.equal(code, 0, `failed: ${command}; see ${evidence}/native-commands.json`);
}

const server = createServer();

server.listen(0, '127.0.0.1'); await once(server, 'listening');
const port = (server.address() as any).port;

await new Promise<void>(ok => server.close(() => ok()));

try {
  await command(resolve(bin, 'postgres'), ['--version']);
  await command(resolve(bin, 'initdb'), ['-D', cluster, '-U', 'grouped', '-A', 'trust', '--no-locale']);
  await mkdir(resolve(cluster, 'socket'));
  await command(resolve(bin, 'pg_ctl'), ['-D', cluster, '-l', resolve(evidence, 'postgres.private.log'), '-o', `-h 127.0.0.1 -p ${port} -k ./socket`, '-w', 'start']); started = true;
  const reservation = createServer();

  reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const minioPort = (reservation.address() as any).port;

  await new Promise<void>(ok => reservation.close(() => ok()));
  minioData = await mkdtemp('/dev/shm/grouped-minio-');
  minio = spawn(minioBinary, ['server', minioData, '--address', `127.0.0.1:${minioPort}`, '--console-address', '127.0.0.1:0'], {
    env: { PATH: '/usr/bin:/bin', MINIO_ROOT_USER: accessKey, MINIO_ROOT_PASSWORD: secretKey, MINIO_BROWSER: 'off' }, stdio: ['ignore', 'ignore', 'ignore'] });
  const endpoint = `http://127.0.0.1:${minioPort}`;

  for (let i = 0; i < 100; i++) { try { if ((await fetch(endpoint + '/minio/health/live')).ok) break; } catch {}

    await new Promise(ok => setTimeout(ok, 100)); }

  await writeFile(resolve(evidence, 'minio-process.json'), JSON.stringify({ pid: minio.pid, port: minioPort, binary: minioBinary, data: minioData }));
  await command(process.execPath, ['--import', resolve(root, 'node_modules/tsx/dist/loader.mjs'), resolve(root, 'tests/grouped-goal/integration.ts')], {
    GROUPED_MINIO_URL: endpoint, GROUPED_MINIO_USER: accessKey, GROUPED_MINIO_PASSWORD: secretKey,
    GROUPED_EVIDENCE: resolve(evidence, 'suite'), GROUPED_PG_URL: `postgresql://grouped@127.0.0.1:${port}/postgres`,
  });
} finally {
  if (minio) { const exited = once(minio, 'exit');

    minio.kill('SIGTERM'); await exited; }

  if (minioData) await command('tar', ['-czf', resolve(evidence, 'minio-data.private.tgz'), '-C', minioData, '.']);

  if (started) await command(resolve(bin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);
}
