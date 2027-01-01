import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { runProcess } from './process.js';
import { childEnvironment } from './environment.js';

export const IMAGE = 'ubuntu@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a';

export function dockerArguments(root: string, node: string) {
  return ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '1000:1000',
    '--tmpfs', '/tmp:rw,mode=1777', '--tmpfs', '/app/.pilot-private:rw,mode=1777',
    '-e', 'HOME=/tmp',
    '--mount', `type=bind,src=${root}/node_modules,dst=/app/node_modules,readonly`,
    '--mount', `type=bind,src=${root}/src/development-pilot,dst=/app/src/development-pilot,readonly`,
    '--mount', `type=bind,src=${root}/package.json,dst=/app/package.json,readonly`,
    '--mount', `type=bind,src=${node},dst=/usr/local/bin/node,readonly`,
    '-w', '/app', IMAGE, 'node', '--import', 'tsx', 'src/development-pilot/local.ts', '--fixture'];
}

async function main() {
  const root = await realpath(fileURLToPath(new URL('../..', import.meta.url)));
  const node = await realpath(process.execPath);
  const args = dockerArguments(root, node);

  if (process.argv.includes('--print')) {
    console.log(JSON.stringify({ command: 'docker', args }, null, 2));

    return;
  }

  if (process.argv.length > 2) throw Error('Only --print is supported');

  const result = await runProcess('docker', args, { cwd: root, timeoutMs: 120_000, env: childEnvironment() });

  console.log(result.stdout);

  if (result.stderr) console.error(result.stderr);

  process.exitCode = result.code === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
