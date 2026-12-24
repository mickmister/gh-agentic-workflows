import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('benchmark Docker COPY materializes the complete relative TypeScript import closure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'benchmark-image-'));
  const docker = await readFile('benchmarks/environment/docker/Dockerfile', 'utf8');

  assert(docker.includes('ubuntu@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a'));
  assert(docker.includes('node-v22.23.4-linux-x64.tar.xz'));
  assert((await readFile('.dockerignore', 'utf8')).includes('**/.state'));

  for (const line of docker.split('\n').filter(line => line.startsWith('COPY '))) {
    const words = line.split(/\s+/).slice(1), destination = words.pop()!;

    for (const source of words) {
      const target = join(root, destination, ...(destination.endsWith('/') ? [source.split('/').at(-1)!] : []));

      await mkdir(dirname(target), { recursive: true }); await cp(source, target, { recursive: true });
    }
  }

  const visited = new Set<string>();

  async function visit(path: string) {
    if (visited.has(path)) return;

    visited.add(path);
    const text = await readFile(path, 'utf8');

    for (const match of text.matchAll(/^import\s+.*?from\s*['"]([^'"]+)['"]/gm)) {
      if (match[1].startsWith('node:')) continue;

      assert(match[1].startsWith('.'), 'Container may not resolve ambient packages: ' + match[1]);
      await visit(resolve(dirname(path), match[1]));
    }
  }

  for (const file of ['in-container.ts', 'bootstrap.ts']) await visit(join(root, 'opt/benchmarks/environment/src', file));
  const processModule = join(root, 'opt/packages/workflow-runtime/src/process.ts');

  assert(visited.has(processModule));
  const module = await import(pathToFileURL(processModule).href);

  assert.equal(typeof module.command, 'function');
  await writeFile(join(root, 'closure.json'), JSON.stringify([...visited].sort()));
});
