import pg from 'pg';
import { mkdtemp, mkdir, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration, ProofError, safeCode, waitForDatabase, writeProof, readAndDeleteProof } from './proof.ts';
import { assertPortFree, cleanupOwnedState, delay, installFly, processEnvironment, startProcess, stopOwnedAgent } from './runtime.ts';

let phase = 'configuration';
let root: string | undefined;
let proxy: ReturnType<typeof startProcess> | undefined;
let client: pg.Client | undefined;
let agentScope: { executable: string; env: NodeJS.ProcessEnv } | undefined;
let interrupted = false;

const interrupt = () => { interrupted = true; void proxy?.stop(); };

process.once('SIGTERM', interrupt);
process.once('SIGINT', interrupt);
const deadline = setTimeout(interrupt, 180000);

try {
  const mode = process.argv[2];

  if (mode !== 'write' && mode !== 'read') throw new ProofError('MODE_REQUIRED');

  const config = configuration(process.env);

  phase = 'temporary-state';
  root = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'fly-postgres-proof-'));
  phase = 'fly-install';
  const executable = await installFly(root);

  if (interrupted) throw new ProofError('INTERRUPTED');

  phase = 'proxy-start';
  await assertPortFree();
  const home = join(root, 'proxy-home');

  await mkdir(home, { mode: 0o700 });

  if (interrupted) throw new ProofError('INTERRUPTED');

  agentScope = { executable, env: processEnvironment(home, config.token) };
  proxy = startProcess(executable, ['mpg', 'proxy', config.cluster, '--bind-addr', '127.0.0.1', '--local-port', '16380'],
    agentScope.env);
  phase = 'database-readiness';
  client = await waitForDatabase(() => {
    const connection = new pg.Client(config.database as pg.ClientConfig);

    // Attach before connect: idle/protocol errors must never become raw uncaught errors.
    connection.on('error', () => {});

    return connection;
  }, () => !interrupted && Boolean(proxy?.alive()), () => delay(1000)) as pg.Client;
  phase = mode === 'write' ? 'write-proof' : 'read-verify-delete';

  if (mode === 'write') await writeProof(client, config.identity);
  else await readAndDeleteProof(client, config.identity);

  // Do not turn an already committed read/delete into a failure over optional summary I/O.
  phase = 'summary';

  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `### Fly Postgres persistence proof\n- Phase: ${mode}\n- Result: exact run-bound payload ${mode === 'write' ? 'inserted' : 'verified and deleted'}\n- Source: pinned checkout SHA\n`).catch(() => {});
  }

  console.log(`fly-postgres-proof phase=${mode} result=ok`);
} catch (error) {
  console.error(`fly-postgres-proof phase=${phase} result=failed code=${safeCode(error)}`);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  phase = 'cleanup';
  const cleanupError = await cleanupOwnedState({
    closeClient: async () => { await client?.end(); },
    stopProxy: async () => { await proxy?.stop(); },
    stopAgent: async () => {
      if (agentScope) await stopOwnedAgent(agentScope.executable, agentScope.env);
    },
    removeState: async () => { if (root) await rm(root, { recursive: true, force: true }); },
  });

  if (cleanupError) {
    console.error(`fly-postgres-proof phase=cleanup result=failed code=${safeCode(cleanupError)}`);
    process.exitCode = 1;
  }

  process.removeListener('SIGTERM', interrupt);
  process.removeListener('SIGINT', interrupt);
}
