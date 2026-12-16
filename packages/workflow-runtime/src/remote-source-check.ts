// One fixed trusted check for the bounded hosted form repair. Not a worker shell.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, realpath, mkdir } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
const exec = promisify(execFile);
export const formCheck = 'devframe:github-ultimate-form';
export async function checkFormSource(directory: string, home: string, signal: AbortSignal,
  run: (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<void> = async (command, args, cwd, env) => {
    try { await exec(command, args, { cwd, env, signal, timeout: 600000, maxBuffer: 256000 }); }
    catch (error) { const result = error as { stdout?: string; stderr?: string }; throw Error(`Source check failed: ${command} ${args.join(' ')}\n${result.stdout?.slice(-16000) ?? ''}\n${result.stderr?.slice(-16000) ?? ''}`); }
  }) {
  const root = await realpath(directory);
  for (const path of ['pnpm-lock.yaml', 'tests/form-description-code-blocks.test.ts', 'tests/webapp-storybook/form-description-code-blocks.spec.ts']) {
    const file = resolve(root, path), info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || !(await realpath(file)).startsWith(root + '/')) throw Error(`Required source check fixture missing/unsafe: ${path}`);
  }
  // Browser/package caches are not native evidence; keep them outside the
  // bounded retained invocation tree, with no inherited credentials/config.
  const checkHome = join(dirname(home), 'source-check-home'); await mkdir(checkHome, { recursive: true, mode: 0o700 });
  const env = { PATH: process.env.PATH, HOME: checkHome, LANG: 'C.UTF-8', CI: 'true', PLAYWRIGHT_BROWSERS_PATH: join(checkHome, 'playwright') };
  const install = ['install', '--frozen-lockfile', '--ignore-scripts'];
  await run('pnpm', install, root, env);
  // Explicit allowlist only: these published packages require their installed
  // native/sidecar setup even though dependency lifecycle scripts were disabled.
  await run('pnpm', ['rebuild', '@ast-grep/cli', '@mickmister/openlint', 'esbuild'], root, env);
  for (const args of [
    ['exec', 'vitest', 'run', 'tests/form-description-code-blocks.test.ts', 'tests/review-requests.test.ts'],
    ['run', 'lint:ui'], ['run', 'test:ui-policy'], ['run', 'webapp:check'], ['run', 'webapp:build'],
    ['exec', 'playwright', 'install', '--with-deps', 'chromium'],
    ['exec', 'playwright', 'test', '--config', 'playwright.webapp-storybook.config.ts', '--project', 'existing', 'form-description-code-blocks.spec.ts'],
  ]) await run('pnpm', args, root, env);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await checkFormSource(process.cwd(), process.env.HOME!, AbortSignal.timeout(1200000)); }
  catch (error) { console.error(error instanceof Error ? error.message : 'Source check failed'); process.exitCode = 1; }
}
