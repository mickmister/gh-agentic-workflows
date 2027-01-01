import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { previewCanaryEnvironment } from './preview-canary-environment.js';

test('offline launch boundary reaches a real Node child with isolated persistent role paths and no ambient injection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-env-'));
  const cwd = join(root, 'workspace');

  await mkdir(cwd);
  // Synthetic ambient input only; never inspect the host environment or native
  // config. A Node child, not OpenCode, observes the actual OS launch boundary.
  const key = 'PREVIEW_CANARY_TEST_AMBIENT';
  const previous = process.env[key];

  process.env[key] = 'must-not-inherit';

  try {
    const observed: Record<string, string>[] = [];

    for (const role of ['reviewer', 'interview']) {
      const home = join(root, role);

      await mkdir(home);
      for (const part of ['config', 'data', 'cache', 'state']) await mkdir(join(home, part));
      const generations: Record<string, string>[] = [];

      for (const generation of [0, 1]) {
        const result = await promisify(execFile)(process.execPath, ['-e', `
          const fs = require('node:fs');
          const p = require('node:path').join(process.env.XDG_DATA_HOME, 'synthetic-marker');
          if (${generation} === 0) fs.writeFileSync(p, 'empty-session-fixture', { flag: 'wx' });
          if (fs.readFileSync(p, 'utf8') !== 'empty-session-fixture') process.exit(2);
          console.log(JSON.stringify({ env: process.env, cwd: process.cwd() }));
        `], { cwd, env: previewCanaryEnvironment(home) });
        const child = JSON.parse(result.stdout);

        assert.equal(child.cwd, cwd);
        assert.equal(child.env[key], undefined);
        assert.equal(child.env.NODE_OPTIONS, undefined);
        assert.equal(child.env.OPENCODE_DISABLE_DEFAULT_PLUGINS, 'true');
        assert.equal(child.env.OPENCODE_DISABLE_MODELS_FETCH, 'true');
        assert.equal(child.env.OPENCODE_DISABLE_AUTOUPDATE, 'true');
        assert.deepEqual(JSON.parse(child.env.OPENCODE_CONFIG_CONTENT), {
          plugin: [], enabled_providers: [], permission: { '*': 'deny' },
        });
        assert.equal(child.env.HOME, home);

        for (const [name, part] of Object.entries({ XDG_DATA_HOME: 'data', XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state' })) {
          assert.equal(child.env[name], join(home, part));
        }

        generations.push(child.env);
      }

      assert.deepEqual(generations[0], generations[1], 'restart must preserve every launch setting');
      observed.push(generations[0]!);
    }

    for (const name of ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) {
      assert.notEqual(observed[0]![name], observed[1]![name], `${name} must be role-separated`);
    }
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;

    await rm(root, { recursive: true, force: true });
  }
});
