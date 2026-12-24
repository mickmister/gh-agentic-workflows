import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const evidence = resolve(process.env.GROUPED_EVIDENCE!);

await mkdir(evidence, { recursive: false });
const bin = '/home/vkuser/.local/share/postgresql/15.20/usr/lib/postgresql/15/bin';
const cluster = resolve(evidence, 'pgdata');
const records: unknown[] = [];

async function command(command: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const p = spawn(command, args, { env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: evidence, LANG: 'C.UTF-8', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';

  p.stdout.on('data', d => stdout += d); p.stderr.on('data', d => stderr += d);
  const [code, signal] = await once(p, 'exit');

  records.push({ command, args, pid: p.pid, code, signal, stdout, stderr });
  await writeFile(resolve(evidence, 'commands.private.json'), JSON.stringify(records, null, 2));
  assert.equal(code, 0, `command failed; private evidence: ${evidence}`);
}

const server = createServer();

server.listen(0, '127.0.0.1'); await once(server, 'listening');
const port = (server.address() as any).port;

await new Promise<void>(ok => server.close(() => ok()));
let started = false;

try {
  await command(resolve(bin, 'postgres'), ['--version']);
  await command(resolve(bin, 'initdb'), ['-D', cluster, '-U', 'runner', '-A', 'trust', '--no-locale']);
  await mkdir(resolve(cluster, 'socket'));
  await command(resolve(bin, 'pg_ctl'), ['-D', cluster, '-l', resolve(evidence, 'postgres.private.log'), '-o', `-h 127.0.0.1 -p ${port} -k ./socket`, '-w', 'start']); started = true;
  await command(process.execPath, ['--import', resolve('node_modules/tsx/dist/loader.mjs'), resolve('tests/runner/integration.ts')], {
    GROUPED_EVIDENCE: resolve(evidence, 'suite'), GROUPED_PG_URL: `postgresql://runner@127.0.0.1:${port}/postgres` });
  await command(process.execPath, ['--import', resolve('node_modules/tsx/dist/loader.mjs'), resolve('tests/factory/integration.ts')], {
    FACTORY_EVIDENCE: resolve(evidence, 'factory-regression'), FACTORY_PG_URL: `postgresql://runner@127.0.0.1:${port}/postgres` });
} finally {
  if (started) await command(resolve(bin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);
}
