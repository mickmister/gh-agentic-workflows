// Install output is private even on failure; no storage or inference credentials.
import { mkdirSync, openSync, closeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = join(process.env.RUNNER_TEMP!, 'recovery-private');
mkdirSync(root, { recursive: true, mode: 0o700 });
for (const [name, cwd] of [['root', process.cwd()], ['experiment', resolve('experiments/remote-composition-protocol')]]) {
  const fd = openSync(join(root, `install-${name}.log`), 'wx', 0o600);
  try {
    const result = spawnSync('pnpm', ['install', '--frozen-lockfile'], { cwd, stdio: ['ignore', fd, fd], timeout: 15 * 60_000 });
    if (result.status !== 0) { console.error('Frozen install failed; inspect private evidence.'); process.exitCode = 1; break; }
    console.log(`Frozen ${name} install completed.`);
  } finally { closeSync(fd); }
}
