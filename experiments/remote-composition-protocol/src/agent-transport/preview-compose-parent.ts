import { mkdtemp, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { admitPreviewLocal } from './preview-local.js';
import { previewCanaryEnvironment } from './preview-canary-environment.js';
import { previewComposeLaunch } from './preview-compose.js';

export async function runPreviewCompose(args: string[]) {
  const admission = admitPreviewLocal(args[0] ?? '');
  const budget = Number(args[1]);

  if (!Number.isSafeInteger(budget) || budget <= 0) throw Error('Parent deadline required');

  const deadline = AbortSignal.timeout(budget);
  const base = await mkdtemp('/canary/compose-');
  const root = `${base}/workspace`;
  const home = `${base}/reviewer-home`;

  await mkdir(root);

  await mkdir(home);
  for (const part of ['config', 'data', 'cache', 'state']) await mkdir(`${home}/${part}`);
  const version = await promisify(execFile)('/usr/local/bin/opencode', ['--version'],
    { cwd: root, env: previewCanaryEnvironment(home), timeout: budget, signal: deadline });

  if (version.stdout.trim() !== '1.19.6') throw Error('Pinned version required');

  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, deadline]);
  let reached = false;

  await previewComposeLaunch({ root, home, binary: '/usr/local/bin/opencode', signal, admission, verificationSignal: deadline,
    startAdmission: () => admitPreviewLocal(args[0] ?? ''),
    evidence: (stage, status) => process.stderr.write(JSON.stringify({ stage, status }) + '\n'),
    onPort() { reached = true; controller.abort(); } });

  if (!reached || deadline.aborted) throw Error('Launch not verified');

  process.stdout.write('preview-compose:launch-cleanup-ok\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPreviewCompose(process.argv.slice(2)).catch(() => { process.stderr.write('preview-compose:failed\n'); process.exitCode = 1; });
}
