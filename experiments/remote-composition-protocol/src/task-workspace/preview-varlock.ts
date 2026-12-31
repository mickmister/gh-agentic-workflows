import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export type VarlockObservation = {
  command: string[];
  exit: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
};
export type VarlockCompatibility = {
  version: '1.26.0';
  placeholder: 'observed' | 'blocked';
  substitution: 'not-attempted';
  childExecuted: boolean;
  childProof?: { executed: boolean; hasValue: boolean; rawValueReceived: boolean; publicLabelMatches: boolean; ambientAbsent: boolean };
  observations: VarlockObservation[];
};

/** Offline compatibility probe, NOT a production proxy, credential adapter or sandbox.
 * Uses installed public CLI only, an explicit synthetic schema, a fresh HOME and
 * a child with no networking. Raw observations belong only in private evidence.
 */
export async function probePreviewVarlock(cli: string): Promise<VarlockCompatibility> {
  if (!isAbsolute(cli)) throw Error('Absolute installed CLI path required');

  const packageRoot = resolve(dirname(cli), '..');
  const metadata = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as { name: string; version: string };

  if (metadata.name !== 'varlock' || metadata.version !== '1.26.0') throw Error('This probe qualifies only installed Varlock 1.26.0');

  const root = await mkdtemp(join(tmpdir(), 'preview-varlock-'));
  const home = join(root, 'home');
  const fixture = join(root, 'fixture');
  const certs = join(root, 'certs');
  const proof = join(root, 'child-proof.json');
  const schema = join(fixture, '.env.schema');
  const child = join(fixture, 'child.cjs');
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data'), TMPDIR: root, LANG: 'C.UTF-8' };
  const observations: VarlockObservation[] = [];

  async function run(args: string[]): Promise<VarlockObservation> {
    const command = [process.execPath, cli, ...args];
    const observation = await new Promise<VarlockObservation>((resolveResult, reject) => {
      const processChild = spawn(command[0], command.slice(1), { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      // Supervision only: this is not a product timeout or a retry policy.
      const timer = setTimeout(() => {
        if (processChild.pid) {
          try { process.kill(-processChild.pid, 'SIGTERM'); } catch { /* Process already exited. */ }
        }
      }, 20_000);

      processChild.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      processChild.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      processChild.on('error', () => { clearTimeout(timer); reject(Error('Installed CLI launch failed')); });
      processChild.on('close', (exit, signal) => {
        clearTimeout(timer);
        resolveResult({ command, exit, signal, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
      });
    });

    observations.push(observation);

    return observation;
  }

  try {
    for (const directory of [home, fixture, certs]) await mkdir(directory, { mode: 0o700 });

    // Only public README schema syntax. No provider endpoints, imports, plugins,
    // exec resolvers, vaults, real auth, or guessed @proxy policy declarations.
    await writeFile(schema, '# @sensitive @type=string\nPREVIEW_SYNTHETIC_SECRET=synthetic-fixture-value-not-auth\n\n# @public\nPREVIEW_PUBLIC_LABEL=offline-fixture\n');
    await writeFile(child, `const fs = require('node:fs');
const value = process.env.PREVIEW_SYNTHETIC_SECRET;
fs.writeFileSync(${JSON.stringify(proof)}, JSON.stringify({
  executed: true,
  hasValue: typeof value === 'string' && value.length > 0,
  rawValueReceived: value === 'synthetic-fixture-value-not-auth',
  publicLabelMatches: process.env.PREVIEW_PUBLIC_LABEL === 'offline-fixture',
  ambientAbsent: process.env.PREVIEW_VARLOCK_TEST_AMBIENT === undefined
}));
`);
    const rules = await run(['proxy', 'rules', '--path', schema]);

    if (rules.exit !== 0 || rules.signal) return { version: '1.26.0', placeholder: 'blocked', substitution: 'not-attempted', childExecuted: false, observations };

    // Public CLI defaults loopback. No --expose, remote broker, persistent CA,
    // sandbox, trust-store install, or child request. Explicit path avoids repo discovery.
    const execution = await run(['proxy', 'run', '--new', '--no-allow-reload', '--path', schema,
      '--cert-dir', certs, '--inject', 'vars', '--', process.execPath, child]);
    let delivered: { executed: boolean; hasValue: boolean; rawValueReceived: boolean; publicLabelMatches: boolean; ambientAbsent: boolean } | undefined;

    try {
      delivered = JSON.parse(await readFile(proof, 'utf8')) as typeof delivered;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    const observed = execution.exit === 0 && !execution.signal && delivered?.executed && delivered.hasValue && !delivered.rawValueReceived && delivered.publicLabelMatches && delivered.ambientAbsent;

    return { version: '1.26.0', placeholder: observed ? 'observed' : 'blocked', substitution: 'not-attempted', childExecuted: delivered?.executed === true, childProof: delivered, observations };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
