import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';
import { checkPreviewRestart } from './preview-canary.js';
import { observeCanaryProcess } from './preview-canary-process.js';
import { probeCanaryHealth, readyCanaryServer, type CanaryEvidence, type CanaryStage } from './preview-canary-startup.js';

/** Explicit parent entry only. Never invoked on import; no ambient credentials. */
export async function runPreviewCanary(args: string[], evidence: CanaryEvidence = (stage, status) => {
  console.error(JSON.stringify({ stage, status }));
}) {
  let stage: CanaryStage = 'admission';

  const begin = (next: CanaryStage) => { stage = next; evidence(stage, 'begin'); };

  try {
    begin('admission');
    const [admission, binary, budgetText] = args;
    const budget = Number(budgetText);

    if (admission !== '--parent-network-none-disposable' || !binary?.startsWith('/')
      || !Number.isSafeInteger(budget) || budget <= 0 || process.platform !== 'linux'
      || Object.entries(networkInterfaces()).some(([name, addresses]) => name !== 'lo' && addresses?.length)) {
      throw Error('Explicit disposable network-none Linux admission, absolute binary and parent deadline required');
    }

    // Kernel interface check is necessary but does not attest container/mount policy.
    evidence('admission', 'ok');
    begin('workspace');
    const root = await mkdtemp('/canary/preview-');
    const directory = `${root}/workspace`;

    await mkdir(directory);
    const homes = new Map<string, string>();

    for (const role of ['reviewer', 'interview']) {
      const home = `${root}/${role}`;

      for (const part of ['', '/config', '/data', '/cache', '/state']) await mkdir(`${home}${part}`);
      homes.set(role, home);
    }

    const environment = (home: string): NodeJS.ProcessEnv => ({ PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home,
      XDG_CONFIG_HOME: `${home}/config`, XDG_DATA_HOME: `${home}/data`, XDG_CACHE_HOME: `${home}/cache`, XDG_STATE_HOME: `${home}/state`,
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ enabled_providers: [], permission: { '*': 'deny' } }) });

    evidence('workspace', 'ok');
    begin('version');
    const version = await promisify(execFile)(binary, ['--version'], { env: environment(homes.get('reviewer')!), timeout: budget });

    if (version.stdout.trim() !== '1.19.6') throw Error('Pinned OpenCode 1.19.6 required');

    evidence('version', 'ok');
    begin('protocol');
    const signal = AbortSignal.timeout(budget);
    const results = await checkPreviewRestart(directory, {
      async start(role) {
        signal.throwIfAborted();
        // Fixed loopback port is safe only in the dedicated network namespace.
        // Refuse an occupied port rather than inspecting an unrelated server.
        begin('port');
        const reservation = createServer();

        await new Promise<void>((resolve, reject) => { reservation.once('error', reject); reservation.listen(4096, '127.0.0.1', resolve); });
        await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
        evidence('port', 'ok');
        begin('spawn');
        const child = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '4096'], {
          cwd: directory, env: environment(homes.get(role)!), stdio: 'ignore',
        });
        const processState = observeCanaryProcess(child);

        stage = 'readiness';
        const stop = await readyCanaryServer({ state: processState, signal, evidence,
          probe: () => probeCanaryHealth('http://127.0.0.1:4096', signal),
        });

        stage = 'protocol';

        return { baseUrl: 'http://127.0.0.1:4096', stop };

      },
    }, signal);

    signal.throwIfAborted();

    // Only synthetic identities/counts; no histories, native logs or environment.
    begin('report');
    console.log(JSON.stringify({ qualification: 'empty-history-server-restart-only', results }));
    evidence('report', 'ok');
  } catch {
    evidence(stage, 'failed');

    throw Error('Canary failed; no qualification');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPreviewCanary(process.argv.slice(2)).catch(() => { process.exitCode = 1; });
}
