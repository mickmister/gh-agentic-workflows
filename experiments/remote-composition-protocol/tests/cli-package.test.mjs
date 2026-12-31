import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const staged = join(root, 'dist/alohak');

test('compiled npm package works outside the checkout through a bin symlink', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'alohak-package-'));

  try {
    const target = join(temp, 'node_modules/alohak');

    await cp(staged, target, { recursive: true });
    const pkg = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));

    assert.equal(pkg.name, 'alohak');
    assert.equal(pkg.version, '0.1.0-prealpha.0');
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.scripts, undefined);
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
      '@clack/prompts', '@electric-sql/pglite', '@opentelemetry/api',
      '@tanstack/workflow-core', '@tanstack/workflow-runtime',
      '@tanstack/workflow-store-drizzle-postgres', 'drizzle-orm', 'typescript', 'zod',
    ].sort());
    // Supply only the declared production dependencies, not the experiment's full node_modules.
    for (const name of Object.keys(pkg.dependencies)) {
      const link = join(temp, 'node_modules', name);

      await mkdir(join(link, '..'), { recursive: true });
      await symlink(await realpath(join(root, 'node_modules', name)), link);
    }

    const bin = join(temp, 'node_modules/.bin/alohak');

    await mkdir(join(bin, '..'), { recursive: true });
    await symlink('../alohak/lib/cli.js', bin);
    assert.ok((await lstat(join(target, pkg.bin.alohak))).mode & 0o111);
    assert.match(await readFile(join(target, pkg.bin.alohak), 'utf8'), /^#!\/usr\/bin\/env node\n/);
    const env = { ...process.env, ALOHAK_HOME: 'deliberately-relative', NODE_OPTIONS: '' };
    const cli = (...args) => spawnSync(bin, args, { cwd: temp, env, encoding: 'utf8' });

    for (const flag of ['--version', '-v']) {
      const result = cli(flag);

      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), pkg.version);
    }

    for (const flag of ['--help', '-h']) {
      const result = cli(flag);

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /local-budget or local-release/);
      assert.match(result.stdout, /watch \[runId\] \[--once\]/);
    }

    env.ALOHAK_HOME = join(temp, 'absent-home');
    const watch = cli('watch', '--once');

    assert.equal(watch.status, 0, watch.stderr);
    await assert.rejects(lstat(env.ALOHAK_HOME), { code: 'ENOENT' });
    const invalid = cli('not-a-command');

    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Commands:/);
    const nonTTY = cli();

    assert.equal(nonTTY.status, 1);
    assert.match(nonTTY.stderr, /needs a TTY/);

    const { sourceManifests } = await import(pathToFileURL(join(target, 'lib/manifest.js')).href);
    const manifests = sourceManifests();

    assert.deepEqual(manifests.map(item => item.id).sort(), ['local-budget', 'local-release']);
    const original = await readFile(join(root, 'src/local-runner/workflows.ts'));
    const hash = createHash('sha256').update(original).digest('hex');

    for (const manifest of manifests) {
      assert.equal(manifest.files['workflows.ts'], hash);
      assert.equal(manifest.location.file, 'workflows.ts');
      assert.ok(manifest.operations.length > 0);
      assert.ok(manifest.operations.every(operation => operation.line > 0));
    }

    const { workflows } = await import(pathToFileURL(join(target, 'lib/workflows.js')).href);

    assert.deepEqual(Object.keys(workflows).sort(), ['local-budget', 'local-release']);
    assert.deepEqual((await readdir(join(target, 'lib'))).filter(name => name.endsWith('.ts')).sort(), ['catalog.ts', 'forms.ts', 'workflows.ts']);
    const pack = JSON.parse(execFileSync('npm', ['pack', staged, '--dry-run', '--json', '--ignore-scripts'], { cwd: temp, encoding: 'utf8' }))[0];
    const paths = pack.files.map(file => file.path);

    assert.ok(paths.includes('lib/cli.js'));
    assert.ok(paths.includes('lib/workflows.ts'));
    assert.ok(paths.includes('README.md'));
    assert.ok(!paths.some(path => /node_modules|\.test\.|develop|\.gif|\.png|scripts\//.test(path)));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
