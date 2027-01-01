// Opt-in read-only parser witness against already installed application deps.
// No install, feature-test creation, browser launch, or application writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formBrowserArgs, sourcePnpmArgs } from '../src/remote-source-check.ts';

test('both trusted browser checks keep test filter before variadic project option', () => {
  for (const feature of [false, true]) {
    const args = formBrowserArgs(feature);

    assert.deepEqual(args.slice(-2), ['--project', 'existing']);
    assert.equal(args[3], feature ? 'form-description-code-blocks.spec.ts' : 'reviews.spec.ts');
  }
});

test('actual application-pinned Playwright parser reproduces old defect and accepts both corrected selectors', { skip: !process.env.REMOTE_PARSER_APP }, () => {
  const cwd = process.env.REMOTE_PARSER_APP!, pin = 'a70436ca1ded6ccff0f28be7bcd608b9723ce4b9';
  const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

  // Installed tree may be newer, but these exact inputs and parser version must
  // match the source-qualified baseline; do not imply whole-tree equivalence.
  for (const path of ['playwright.webapp-storybook.config.ts', 'tests/webapp-storybook/reviews.spec.ts'])
    assert.equal(git('hash-object', path), git('rev-parse', `${pin}:${path}`));
  const version = JSON.parse(readFileSync(join(cwd, 'node_modules/@playwright/test/package.json'), 'utf8')).version;

  assert.equal(version, '1.64.1');
  assert.match(git('show', `${pin}:pnpm-lock.yaml`), /'@playwright\/test':[\s\S]*?version: 1\.64\.1/);
  const env = { PATH: process.env.PATH, HOME: '/home/vkuser', LANG: 'C.UTF-8', CI: 'true' };
  const run = (args: string[]) => spawnSync('pnpm', [...sourcePnpmArgs, ...args], { cwd, env, encoding: 'utf8', timeout: 30000, maxBuffer: 256000 });
  const old = run(['exec', 'playwright', 'test', '--list', '--config', 'playwright.webapp-storybook.config.ts', '--project', 'existing', 'reviews.spec.ts']);

  assert.notEqual(old.status, 0); assert.match(old.stderr, /Project\(s\) "reviews.spec.ts" not found/);
  const baseline = run([...formBrowserArgs(false), '--list']);

  assert.equal(baseline.status, 0, baseline.stderr); assert.match(baseline.stdout, /\[existing\].*reviews\.spec\.ts/);
  const feature = run([...formBrowserArgs(true), '--list']);

  // Feature test does not yet exist: successful project selection reaches test
  // discovery and correctly reports no tests instead of an invalid project.
  assert.notEqual(feature.status, 0); assert.match(feature.stderr + feature.stdout, /No tests found/);
  assert.doesNotMatch(feature.stderr + feature.stdout, /Project\(s\).*not found/);
  console.log(JSON.stringify({ applicationHead: git('rev-parse', 'HEAD'), sourcePin: pin, playwright: version,
    baselineList: baseline.stdout.trim(), featureDiscovery: 'No tests found (expected; no feature tests authored)' }));
});
