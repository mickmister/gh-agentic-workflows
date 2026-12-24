import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function git(...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function paths(...args: string[]): string[] {
  return git(...args).split('\0').filter(Boolean);
}

function main(): number {
  const args = process.argv.slice(2);
  let mode = 'unstaged';
  let revision: string | undefined;
  let fix = false;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];

    if (arg === '--help') {
      console.log('Usage: pnpm run lint:padding -- [--all | --range COMMIT_OR_RANGE] [--fix]');
      console.log('Default: tracked unstaged changes plus untracked files. --all: all tracked and untracked files.');
      console.log('--range: select files changed by a commit or between revisions; lint their current worktree contents.');

      return 0;
    }

    if (arg === '--fix') {
      fix = true;
    } else if (arg === '--all' || arg === '--range') {
      if (mode !== 'unstaged') throw new Error('Choose only one selection mode.');

      mode = arg.slice(2);

      if (mode === 'range') {
        revision = args[++index];

        if (!revision || revision.startsWith('-')) throw new Error('--range needs a commit or revision range.');
      }
    } else if (arg !== '--') {
      throw new Error(`Unknown argument: ${arg}. Use --help.`);
    }
  }

  let selected: string[];

  if (mode === 'all') {
    selected = paths('ls-files', '--cached', '--others', '--exclude-standard', '-z');
  } else if (mode === 'range') {
    selected = revision!.includes('..')
      ? paths('diff', '--no-ext-diff', '--name-only', '--diff-filter=ACMRT', '-z', revision!, '--')
      : paths('show', '--format=', '--first-parent', '--diff-merges=first-parent', '--name-only', '--diff-filter=ACMRT', '-z', revision!, '--');
  } else {
    selected = [
      ...paths('diff', '--no-ext-diff', '--name-only', '--diff-filter=ACMRT', '-z', '--'),
      ...paths('ls-files', '--others', '--exclude-standard', '-z'),
    ];
  }

  const files = [...new Set(selected)].filter(file => {
    if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)) return false;

    try {
      return lstatSync(join(root, file)).isFile();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;

      throw error;
    }
  });

  if (!files.length) {
    console.log('No JavaScript/TypeScript files selected; nothing to lint.');

    return 0;
  }

  console.log(`Padding check: ${files.length} selected files (${mode}); exclusions and rules: .oxlintrc.json.`);
  const result = spawnSync(process.execPath, [
    join(root, 'node_modules/oxlint/bin/oxlint'),
    '--config', join(root, '.oxlintrc.json'), '--disable-nested-config',
    ...(fix ? ['--fix'] : []), '--', ...files.map(file => `./${file}`),
  ], { cwd: root, stdio: 'inherit' });

  if (result.error) throw result.error;

  return result.status ?? 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
