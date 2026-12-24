// Install output is private even on failure; no storage or inference credentials.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runOwned, passed } from './processes.ts';

const root = join(process.env.RUNNER_TEMP!, 'recovery-private');

mkdirSync(root, { recursive: true, mode: 0o700 });

for (const [name, cwd] of [['root', process.cwd()], ['experiment', resolve('experiments/remote-composition-protocol')]]) {
  const result = await runOwned(root, `install-${name}`, 'pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd, timeoutMs: 15 * 60_000 });

  if (!passed(result)) { console.error('Frozen install failed; inspect private evidence.'); process.exitCode = 1; break; }

  console.log(`Frozen ${name} install completed.`);
}
