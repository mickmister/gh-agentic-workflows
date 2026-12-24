import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parse } from 'yaml';
import { hash } from './transfer.ts';
import { baseURL, helperSource, manifestHash, pins } from './pins.ts';

const root = resolve('experiments/remote-composition-protocol');
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

const download = async (name: string) => {
  const response = await fetch(baseURL + name, { signal: AbortSignal.timeout(120_000) });

  assert(response.ok);

  return Buffer.from(await response.arrayBuffer());
};

export async function verify(installed = true) {
  const bytes = await download('manifest.json');

  assert.equal(hash(bytes), manifestHash);
  const manifest = JSON.parse(bytes.toString());

  assert.equal(manifest.source, helperSource); assert.equal(manifest.repository, 'mickmister-agent/workflow');
  assert.equal(manifest.tag, 'recovery-0.0.6-recovery.3');
  const pkg = json(join(root, 'package.json'));
  const workspace = parse(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  const lockText = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');

  assert(!lockText.includes('local-experimental'));
  const lock = parse(lockText);
  const resolutions: Record<string, string> = {};

  for (const [name, version, archive, sha256] of pins) {
    const url = baseURL + archive, archiveBytes = await download(archive);

    assert.equal(hash(archiveBytes), sha256);
    const release = manifest.packages.find((p: any) => p.name === name);

    assert.equal(release.version, version); assert.equal(release.archive, archive); assert.equal(release.sha256, sha256);
    assert.equal(pkg.dependencies[name], url); assert.equal(workspace.overrides[name], url); assert.equal(lock.overrides[name], url);
    assert.equal(lock.importers['.'].dependencies[name].specifier, url);
    const entries = Object.entries(lock.packages).filter(([key]) => key.startsWith(`${name}@`));

    assert.equal(entries.length, 1);
    const resolution = (entries[0][1] as any).resolution;

    assert.equal(resolution.tarball, url);
    const [algorithm, digest] = resolution.integrity.split('-');
    const { createHash } = await import('node:crypto');

    assert.equal(createHash(algorithm).update(archiveBytes).digest('base64'), digest);

    if (!installed) continue;

    const require = createRequire(join(root, 'package.json'));
    const entry = realpathSync(require.resolve(name));

    assert(entry.includes('/dist/') && !entry.includes('/vendor/'));
    // package.json exports need not expose metadata: walk up from compiled entry.
    let directory = dirname(entry);

    while (true) {
      try { if (json(join(directory, 'package.json')).name === name) break; } catch { /* keep walking */ }

      const parent = dirname(directory);

      assert.notEqual(parent, directory); directory = parent;
    }

    assert.equal(json(join(directory, 'package.json')).version, version);
    resolutions[name] = entry;
  }

  if (installed) {
    for (const [consumer, dependencies] of [[pins[1][0], [pins[0][0]]], [pins[2][0], [pins[0][0], pins[1][0]]]] as const) {
      const local = createRequire(resolutions[consumer]);

      for (const dependency of dependencies) assert.equal(realpathSync(local.resolve(dependency)), resolutions[dependency]);
    }

    // Import the actual compiled modules, not source worktree substitutes.
    for (const entry of Object.values(resolutions)) await import(entry);
    writeFileSync(join(process.env.RUNNER_TEMP!, 'recovery-private', 'package-proof.json'), JSON.stringify({ source: helperSource, manifestHash, pins, resolutions }, null, 2));
  }
}
