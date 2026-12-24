// Fixed trusted checks, never a worker-selected command or feature implementation.
import { retainedCommand } from './retained-command.ts';
import { lstat, realpath, mkdir, writeFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve, dirname, delimiter } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beginCaptures, finishCaptures, discardCaptures, validateCaptureSource, type CaptureSource } from './remote-captures.ts';

export const formCheck = 'devframe:github-ultimate-form';
export const sourcePnpmArgs = ['--store-dir', '/var/tmp/vibe-kanban/worktrees/.pnpm-store/v11', '--cache-dir', '/home/vkuser/.cache/pnpm'];
type Run = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<void | { stdout: string; stderr: string }>;

export async function runSourceCommand(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  try { await retainedCommand(command, args, { cwd, env, signal, logs: join(env.HOME!, 'command-logs') }); }
  catch (error) { const result = error as { stdout?: string; stderr?: string; code?: string | number };

    throw Error(`Source check failed (${result.code ?? 'interrupted'}): ${command} ${args.join(' ')}\n${result.stdout?.slice(-16000) ?? ''}\n${result.stderr?.slice(-16000) ?? ''}`); }
}

async function environment(home: string) {
  // No source-selected executable/configuration or inherited credentials. All
  // nested pnpm script invocations pass through the same explicit cache flags.
  const checkHome = join(dirname(home), 'source-check-home'), bin = join(checkHome, 'bin');

  await mkdir(bin, { recursive: true, mode: 0o700 });
  let pnpm: string | undefined;

  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    try { const file = join(directory, 'pnpm');

      await access(file, constants.X_OK); pnpm = await realpath(file); break; } catch { /* next trusted PATH entry */ }
  }

  if (!pnpm) throw Error('Trusted pnpm unavailable');

  await writeFile(join(bin, 'pnpm'), `#!${process.execPath}\nconst {spawnSync}=require('node:child_process');const r=spawnSync(${JSON.stringify(pnpm)},[...${JSON.stringify(sourcePnpmArgs)},...process.argv.slice(2)],{stdio:'inherit',env:process.env});if(r.error)console.error(r.error.message);process.exit(r.status??1);\n`, { mode: 0o700 });

  return { PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: checkHome, LANG: 'C.UTF-8', CI: 'true', PLAYWRIGHT_BROWSERS_PATH: join(checkHome, 'playwright'),
    npm_config_store_dir: sourcePnpmArgs[1], npm_config_cache_dir: sourcePnpmArgs[3] };
}

async function required(root: string, paths: string[]) {
  for (const path of paths) {
    const file = resolve(root, path), info = await lstat(file);

    if (!info.isFile() || info.isSymbolicLink() || !(await realpath(file)).startsWith(root + '/')) throw Error(`Required source check fixture missing/unsafe: ${path}`);
  }
}

const preparation = [['install', '--frozen-lockfile', '--ignore-scripts'], ['rebuild', '@ast-grep/cli', '@mickmister/openlint', 'esbuild']];
const existingChecks = [['run', 'lint:ui'], ['run', 'test:ui-policy'], ['run', 'webapp:check'], ['run', 'webapp:build']];
const browserPreparation = ['exec', 'playwright', 'install', '--with-deps', 'chromium'];

// Playwright --project is variadic: a following test filename becomes another
// project. Keep the positional filter before options and project value last.
export function formBrowserArgs(feature: boolean) {
  return ['exec', 'playwright', 'test', feature ? 'form-description-code-blocks.spec.ts' : 'reviews.spec.ts',
    '--config', 'playwright.webapp-storybook.config.ts', '--project', 'existing'];
}

export type CheckCommand = { id: number; command: string; args: string[]; passed: boolean; stdout: string; stderr: string; complete: boolean };

export async function checkFormSource(directory: string, home: string, signal: AbortSignal, source: CaptureSource, run?: Run, observe?: (command: CheckCommand) => void) {
  validateCaptureSource(source);
  const root = await realpath(directory);

  await required(root, ['pnpm-lock.yaml', 'tests/form-description-code-blocks.test.ts', 'tests/webapp-storybook/form-description-code-blocks.spec.ts']);
  const env = await environment(home);
  let sequence = 0;

  const invoke: Run = async (command, args, cwd, env) => {
    const id = sequence++;

    try {
      const result = run ? await run(command, args, cwd, env) : await retainedCommand(command, args, { cwd, env, signal, logs: join(home, 'source-check-logs') });

      observe?.({ id, command, args, passed: true, stdout: result?.stdout ?? '', stderr: result?.stderr ?? '', complete: !run });
    } catch (error: any) {
      observe?.({ id, command, args, passed: false, stdout: error.stdout ?? '', stderr: error.stderr ?? error.message, complete: typeof error.stdout === 'string' && typeof error.stderr === 'string' });

      throw error;
    }
  };

  for (const args of [...preparation,
    ['exec', 'vitest', 'run', 'tests/form-description-code-blocks.test.ts', 'tests/review-requests.test.ts'], ...existingChecks, browserPreparation,
  ]) await invoke('pnpm', [...sourcePnpmArgs, ...args], root, env);
  const capture = await beginCaptures(home, source);

  try {
    await invoke('pnpm', [...sourcePnpmArgs, ...formBrowserArgs(true)], root, { ...env, DEVFRAME_FORM_CAPTURE_DIR: capture.directory });

    return await finishCaptures(capture);
  } catch (error) { await discardCaptures(capture);

    throw error; }
}

/** Read-only baseline qualification: no feature files are created or waived in
 * the contribution check. Continue existing checks to report all baseline
 * failures, then fail the qualification if any command failed. */
export async function qualifyFormBaseline(directory: string, home: string, signal: AbortSignal) {
  const root = await realpath(directory);

  await required(root, ['pnpm-lock.yaml', 'tests/review-requests.test.ts', 'tests/webapp-storybook/reviews.spec.ts']);
  const env = await environment(home), report: { args: string[]; passed: boolean; diagnostic?: string }[] = [];

  for (const args of [...preparation, ['exec', 'vitest', 'run', 'tests/review-requests.test.ts'], ...existingChecks, browserPreparation,
    formBrowserArgs(false),
  ]) {
    try { await runSourceCommand('pnpm', [...sourcePnpmArgs, ...args], root, env, signal); report.push({ args, passed: true }); }
    catch (error) { report.push({ args, passed: false, diagnostic: String(error).slice(-32000) }); }

    console.log(JSON.stringify(report.at(-1)));

    // There is no meaningful qualification after failed preparation.
    if (!report.at(-1)!.passed && preparation.includes(args)) break;
  }

  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const signal = AbortSignal.timeout(3500000);

    if (process.argv[2] === '--baseline') {
      const report = await qualifyFormBaseline(process.cwd(), process.env.HOME!, signal);

      if (report.some(row => !row.passed)) process.exitCode = 1;
    } else throw Error('Feature checks require trusted vector-bound invocation');
  } catch (error) { console.error(error instanceof Error ? error.message : 'Source check failed'); process.exitCode = 1; }
}
