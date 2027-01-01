import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, writeFile, statfs, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));

if (!process.env.NATIVE_EVIDENCE) throw new Error('NATIVE_EVIDENCE must name an owned, retained evidence path');

const evidence = resolve(process.env.NATIVE_EVIDENCE);
// Trusted runner configuration only; never a workflow/model input.
const testConfig = process.env.NATIVE_TEST_CONFIG ?? 'tests/native-persistence/vitest.config.ts';

if (!['tests/native-persistence/vitest.config.ts', 'tests/application-authority/vitest.config.ts'].includes(testConfig)) throw new Error('Unapproved native test config');

const minimumFreeBytes = Number(process.env.NATIVE_MIN_FREE_BYTES ?? 6_000_000_000);

if (!Number.isSafeInteger(minimumFreeBytes) || minimumFreeBytes <= 0) throw new Error('NATIVE_MIN_FREE_BYTES must be a positive safe integer');

await mkdir(evidence, { recursive: true, mode: 0o700 });
const bin = process.env.NATIVE_PG_BIN ?? '/home/vkuser/.local/share/postgresql/15.20/usr/lib/postgresql/15/bin';
const cluster = resolve(evidence, 'pgdata');
const records: unknown[] = [];
let started = false;

async function floor() {
  const s = await statfs(evidence); const available = s.bavail * s.bsize;

  await writeFile(resolve(evidence, 'disk-latest.json'), JSON.stringify({ available, minimumFreeBytes, at: new Date().toISOString() }));

  if (available < minimumFreeBytes) throw new Error(`Disk floor reached: ${available} available, ${minimumFreeBytes} required`);
}

async function command(executable: string, args: string[], env: NodeJS.ProcessEnv = {}, timeout = 240_000, checkDisk = false): Promise<number> {
  const p = spawn(executable,args,{ cwd: root, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: evidence, LANG: 'C.UTF-8', TZ: 'UTC', ...env }, stdio: ['ignore','pipe','pipe'] });
  let stdout = '', stderr = '', floorFailure = '';

  p.stdout.on('data', d => { stdout += d; }); p.stderr.on('data', d => { stderr += d; });
  const timer = setTimeout(() => p.kill('SIGTERM'), timeout);
  const watchdog = checkDisk ? setInterval(() => { void floor().catch(error => { floorFailure = String(error); p.kill('SIGTERM'); }); }, 1000) : undefined;
  const [code,signal] = await once(p,'exit');

  clearTimeout(timer);

  if (watchdog) clearInterval(watchdog);

  records.push({ executable,args,pid:p.pid,code,signal,stdout,stderr,floorFailure });
  await writeFile(resolve(evidence,'native-commands.private.json'),JSON.stringify(records,null,2));
  console.log(executable, args.join(' '), 'exit', code, signal ?? '');

  return code === 0 && !floorFailure ? 0 : 1;
}

async function checked(executable: string, args: string[]) { if (await command(executable,args)) throw new Error(`Failed ${executable}; retained native-commands.private.json`); }

let result = 1;
const reservation = createServer();

reservation.listen(0,'127.0.0.1'); await once(reservation,'listening');
const port = (reservation.address() as {port:number}).port;

await new Promise<void>(ok => reservation.close(() => ok()));

try {
  await floor();
  for (const executable of ['postgres','initdb','pg_ctl']) await checked(resolve(bin,executable),['--version']);
  await checked(resolve(bin,'initdb'),['-D',cluster,'-U','native_owner','-A','trust','--no-locale']);
  await mkdir(resolve(cluster,'socket'));
  await floor();
  await checked(resolve(bin,'pg_ctl'),['-D',cluster,'-l',resolve(evidence,'postgres.private.log'),'-o',`-h 127.0.0.1 -p ${port} -k ./socket`,'-w','start']); started = true;
  result = await command(process.execPath,[resolve(root,'node_modules/vitest/vitest.mjs'),'run','--config',testConfig,'--maxWorkers=1','--reporter=json','--outputFile='+resolve(evidence,'vitest.json')], { NATIVE_PG_URL: `postgresql://native_owner@127.0.0.1:${port}/postgres`, APP_ROWS_PATH: resolve(evidence,'application-rows.private.json') }, 240_000, true);
  await floor();
} finally {
  if (started) await checked(resolve(bin,'pg_ctl'),['-D',cluster,'-m','fast','-w','stop']);

  let pidFile = true;

  try { await access(resolve(cluster,'postmaster.pid')); } catch { pidFile = false; }

  await writeFile(resolve(evidence,'quiescence.json'),JSON.stringify({ stopped: !pidFile, port, result, cluster, retained: true }));
}

process.exitCode = result;
