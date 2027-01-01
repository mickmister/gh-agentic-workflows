import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const checkout = process.argv[2];
const commit = 'd95389ad1fba4a2a6cfa7e8d3709e7c80c833c9b';

if (!checkout) throw Error('Supply the read-only upstream Git checkout');

const verified = execFileSync('git', ['-C', checkout, 'rev-parse', `${commit}^{commit}`], { encoding: 'utf8' }).trim();

if (verified !== commit) throw Error('Unexpected adapter commit');

const adapter = resolve(root, '.build/adapter');

if (existsSync(adapter)) throw Error('Remove this consumer’s .build and node_modules before restaging');

mkdirSync(adapter, { recursive: true });
const archive = execFileSync('git', ['-C', checkout, 'archive', commit, 'standalone/workflow-store-s3'], { maxBuffer: 16 * 1024 * 1024 });

execFileSync('tar', ['-x', '--strip-components=2', '-C', adapter], { input: archive });
for (const folder of ['shared', 'fixture']) mkdirSync(resolve(root, '.build', folder), { recursive: true });

for (const name of ['workflows.ts', 'forms.ts', 'catalog.ts']) {
  copyFileSync(resolve(root, '../remote-composition-protocol/src/local-runner', name), resolve(root, '.build/shared', name));
}

copyFileSync(resolve(adapter, 'test/transport.ts'), resolve(root, '.build/fixture/transport.ts'));
console.log(`Building exact standalone adapter ${commit} with its own frozen lock; no lifecycle scripts`);
execFileSync('pnpm', ['install', '--ignore-workspace', '--frozen-lockfile', '--ignore-scripts'], { cwd: adapter, stdio: 'inherit' });
execFileSync(resolve(adapter, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], { cwd: adapter, stdio: 'inherit' });
console.log('Staged existing local-runner sources and upstream loopback fixture without modification');
