import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { probeRuntime } from './native-fixture.js';
import { nativeProcess } from './runtime.js';

test('fixture probes reject each missing tool and wrong/unset HOME or cwd', async () => {
  const root = await mkdtemp(path.join(process.cwd(), '.task-workspace-probe-'));
  const home = path.join(root, 'isolated-home');

  try {
    for (const missing of ['node', 'pnpm', 'rg', 'none']) {
      const bin = path.join(root, missing);

      await mkdir(bin);

      for (const tool of ['node', 'pnpm', 'rg']) {
        if (tool !== missing) await symlink('/bin/true', path.join(bin, tool));
      }

      const proc = nativeProcess({ cwd: root, env: { PATH: bin, HOME: home } }, async () => {});
      const actor = { cwd: root, exec: proc.exec };

      // Other probes really succeed, isolating each missing executable failure.
      if (missing === 'none') await probeRuntime(actor, home);
      else await assert.rejects(probeRuntime(actor, home));
    }

    const invalidEnvironments: Record<string, string>[] = [{ PATH: path.join(root, 'none'), HOME: '/some-inherited-user-home' }, { PATH: path.join(root, 'none') }];

    for (const env of invalidEnvironments) {
      const proc = nativeProcess({ cwd: root, env }, async () => {});

      await assert.rejects(probeRuntime({ cwd: root, exec: proc.exec }, home));
    }

    const proc = nativeProcess({ cwd: root, env: { PATH: path.join(root, 'none'), HOME: home } }, async () => {});

    await assert.rejects(probeRuntime({ cwd: path.join(root, 'wrong-cwd'), exec: proc.exec }, home));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
