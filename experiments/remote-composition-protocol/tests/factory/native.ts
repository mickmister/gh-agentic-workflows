import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const evidence = resolve(process.env.FACTORY_EVIDENCE ?? '.factory-native-evidence');
const pgbin = process.env.FACTORY_PG_BIN ?? '/home/vkuser/.local/share/postgresql/15.20/usr/lib/postgresql/15/bin';
const minio = process.env.FACTORY_MINIO_BINARY;
const minioSha = '7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f';

if (!minio) throw Error('Set FACTORY_MINIO_BINARY to the verified native MinIO binary (never copied)');

assert.equal(createHash('sha256').update(await readFile(minio)).digest('hex'), minioSha);
await mkdir(evidence, { recursive: true });
let serial = 0, started = false;
const records: Record<string, unknown>[] = [];
const cluster = resolve(evidence, 'factory-pgdata');

async function execute(command: string, args: string[], extra: NodeJS.ProcessEnv = {}, timeoutMs = 180000) {
  const cwd = resolve(evidence, `launcher-${++serial}`), home = resolve(cwd, 'home');

  await mkdir(home, { recursive: true });
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC', HOME: home, TMPDIR: cwd, ...extra };
  const launchCwd = args.includes(resolve(root, 'src/native-integration.ts')) ? root : cwd;
  const p = spawn(command, args, { cwd: launchCwd, env, stdio: ['ignore','pipe','pipe'] });
  let stdout = '', stderr = '';

  p.stdout.on('data', chunk => stdout += chunk); p.stderr.on('data', chunk => stderr += chunk);
  const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
  const [code, signal] = await once(p, 'exit');

  clearTimeout(timer);
  const record = { command, args, pid: p.pid, cwd: launchCwd, home, envKeys: Object.keys(env), code, signal, stdout, stderr };

  records.push(record); await writeFile(resolve(cwd, 'result.json'), JSON.stringify(record, null, 2));
  assert.equal(code, 0, `Native command failed: ${resolve(cwd, 'result.json')}`);

  return record;
}

const socket = createServer();

socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
const address = socket.address();

if (!address || typeof address === 'string') throw Error('Invalid port');

const port = address.port;

await new Promise<void>(done => socket.close(() => done()));
const loader = resolve(root, 'node_modules/tsx/dist/loader.mjs');

try {
  await execute(resolve(pgbin, 'postgres'), ['--version']);
  await execute(resolve(pgbin, 'initdb'), ['-D', cluster, '-U', 'model', '-A', 'trust', '--no-locale']);
  await mkdir(resolve(cluster, 'socket'));
  await execute(resolve(pgbin, 'pg_ctl'), ['-D', cluster, '-l', resolve(evidence, 'factory-postgres.private.log'), '-o', `-h 127.0.0.1 -p ${port} -k ./socket`, '-w', 'start']); started = true;
  await execute(process.execPath, ['--import', loader, resolve(root, 'tests/factory/integration.ts')], {
    FACTORY_EVIDENCE: resolve(evidence, 'factories'), FACTORY_PG_URL: `postgresql://model@127.0.0.1:${port}/postgres`,
  });
  await execute(resolve(pgbin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']); started = false;
  // Retain SQL-backed histories/process evidence; disposable cluster is not an authority artifact.
  await rm(cluster, { recursive: true, force: true });
  // The existing native graph lane remains separate, and is actually executed here.
  // It exercises real BacklogHQ+MinIO accepted graph -> the legacy TanStack factories.
  // It is NOT mislabeled as new-factory Backlog coverage.
  const native = resolve(evidence, 'native');

  await mkdir(native, { recursive: true });
  await symlink(resolve(minio), resolve(native, 'minio'));
  await writeFile(resolve(native, 'minio.sha256sum'), `${minioSha}  minio\n`);
  const legacyEvidence = resolve(evidence, 'legacy-graph');

  await execute(process.execPath, ['--import', loader, resolve(root, 'src/native-integration.ts')], { MODEL_EVIDENCE: legacyEvidence }, 240000);
  const factorySummary = JSON.parse(await readFile(resolve(evidence, 'factories/summary.json'), 'utf8')) as { ok: boolean; count: number };

  assert.equal(factorySummary.ok, true);
  assert.ok(Number.isInteger(factorySummary.count) && factorySummary.count > 0);
  await writeFile(resolve(evidence, 'summary.json'), JSON.stringify({ ok: true,
    factorySummary,
    integration: 'Sequential native PostgreSQL new-factory suite AND preserved native BacklogHQ/MinIO legacy graph suite. Both use same actual protocol helper/store implementation; different workflow definitions.',
    gap: 'New user-defined two-phase factory does not yet consume a cold Backlog graph or update Backlog completion; those operations remain qualified only in the separately executed legacy graph suite.',
    minioSha, postgresPort: port, records: records.map(({ pid, command, code }) => ({ pid, command, code })),
  }, null, 2));
  console.log(JSON.stringify({ ok: true, evidence, factoryChecks: factorySummary.count, legacyGraphSuite: 'executed' }));
} finally {
  if (started) await execute(resolve(pgbin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);

  await writeFile(resolve(evidence, 'commands.json'), JSON.stringify(records, null, 2));
}
