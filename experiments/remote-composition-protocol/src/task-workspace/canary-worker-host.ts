import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CanaryDiagnostics } from './canary-diagnostics.js';

/** Only a validated closed receipt may cross IPC. Child stdout/stderr are discarded. */
export async function containedWorker(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const messages: unknown[] = [];

  child.on('message', message => { if (messages.length < 2) messages.push(message); });

  const status = await new Promise<number | null>(resolve => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });

  const failure = () => {
    const diagnostics = new CanaryDiagnostics();

    diagnostics.fail('worker-boundary');

    return diagnostics.outcome(false);
  };

  if (messages.length !== 1) return failure();

  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

  const exactKeys = (value: Record<string, unknown>, keys: string[]) => {
    const actual = Object.keys(value);

    return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key));
  };

  const receipt = messages[0];

  if (!record(receipt)) return failure();

  const diagnostics = receipt.diagnostics;

  if (!record(diagnostics)) return failure();

  const template = new CanaryDiagnostics().receipt();
  const stages = ['guard', 'temporary-state', 'version', 'listener', 'sdk-start', 'request-class', 'request-body',
    'protocol', 'permission-dispatch', 'tool-response', 'native-result', 'filesystem-match', 'cleanup', 'complete', 'worker-boundary'];
  const success = receipt?.nativeBashRan === true;
  const expected = success ? ['nativeBashRan', 'syntheticOAuthPresent', 'realCredentialQualified', 'diagnostics']
    : ['probeFailed', 'realCredentialQualified', 'diagnostics'];

  if (!exactKeys(receipt, expected) || !exactKeys(diagnostics, Object.keys(template))
    || typeof diagnostics.stage !== 'string' || !stages.includes(diagnostics.stage) || receipt.realCredentialQualified !== false
    || diagnostics.syntheticExposureConfirmed === diagnostics.syntheticExposureUnknown
    || ((success || diagnostics.syntheticExposureConfirmed === true) && ['filesystemMatched',
      'permissionDispatched', 'permissionAdmitted', 'toolResponseAccepted', 'nativeResultSeen', 'nativeResultSuccess']
      .some(key => diagnostics[key] !== true))
    || (success && diagnostics.syntheticExposureConfirmed !== receipt.syntheticOAuthPresent)
    || (!success && diagnostics.syntheticExposureConfirmed === true && diagnostics.stage !== 'request-class')
    || Object.entries(diagnostics).some(([key, value]) => key !== 'stage' && typeof value !== 'boolean')
    || (success ? status !== 0 || typeof receipt.syntheticOAuthPresent !== 'boolean' || diagnostics.stage !== 'complete'
      : status !== 1 || receipt.probeFailed !== true)) return failure();

  // Reconstruct rather than forwarding the IPC object, even after validation.
  const canonicalDiagnostics = Object.fromEntries(Object.keys(template).map(key => [key, diagnostics[key]]));

  if (success) {
    return {
      nativeBashRan: true,
      syntheticOAuthPresent: receipt.syntheticOAuthPresent as boolean,
      realCredentialQualified: false,
      diagnostics: canonicalDiagnostics,
    };
  }

  return { probeFailed: true, realCredentialQualified: false, diagnostics: canonicalDiagnostics };
}

export async function launchCanaryWorker() {
  if (process.env.TASK_WORKSPACE_NATIVE_CANARY !== 'disposable-network-none') {
    const diagnostics = new CanaryDiagnostics();

    diagnostics.fail('guard');

    return diagnostics.outcome(false);
  }

  const root = await mkdtemp('/tmp/canary-worker-');

  try {
    await mkdir(`${root}/home`, { mode: 0o700 });
    await mkdir(`${root}/config`, { mode: 0o700 });

    return await containedWorker(['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)),
      fileURLToPath(new URL('./native-bash-preflight.ts', import.meta.url)), '--contained-canary-worker'], {
      PATH: '/usr/bin:/bin:/usr/local/bin', HOME: `${root}/home`, CLAUDE_CONFIG_DIR: `${root}/config`,
      XDG_CONFIG_HOME: `${root}/home`, TMPDIR: '/tmp', TASK_WORKSPACE_NATIVE_CANARY: 'disposable-network-none',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
