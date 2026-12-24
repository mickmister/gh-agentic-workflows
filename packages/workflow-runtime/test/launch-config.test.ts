import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeLaunchConfig, readLaunchConfig } from '../src/launch-config.ts';

test('trusted extension is explicit, private and byte bound; launch rejects capability widening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'launch-policy-')), extension = join(root, 'extension.ts');

  await writeFile(extension, 'export default function() {}');
  const config = await writeLaunchConfig(root, extension);

  assert.equal((await readLaunchConfig(config)).extension, extension);
  await chmod(config, 0o644); await assert.rejects(readLaunchConfig(config), /Untrusted/);
  await chmod(config, 0o600); await writeFile(extension, 'export default function() { throw Error("changed"); }');
  await assert.rejects(readLaunchConfig(config), /provenance/);
  await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { hosted: { models: [] } } }));
  const env = { PATH: process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: root, WORKFLOW_MODEL: 'fixture' };
  const launch = (args: string[], extra = {}) => spawnSync(process.execPath, ['--experimental-strip-types', fileURLToPath(new URL('../src/pi-launch.ts', import.meta.url)), ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 5000 });

  for (const args of [['--extension', extension], ['--tools=bash'], ['-e', extension], ['--provider', 'external']]) {
    const result = launch(args);

    assert.notEqual(result.status, 0); assert.match(result.stderr, /cannot widen/);
  }

  const refreshed = await writeLaunchConfig(root, extension);
  const unauthenticated = launch([], { WORKFLOW_LAUNCH_CONFIG: refreshed });

  assert.notEqual(unauthenticated.status, 0); assert.match(unauthenticated.stderr, /authenticated tool channel/);
  const policy = join(root, 'native.json');

  await writeFile(policy, '{}');
  const conflict = launch([], { WORKFLOW_LAUNCH_CONFIG: refreshed, WORKFLOW_NATIVE_POLICY: policy, WORKFLOW_TOOL_SOCKET: 'socket', WORKFLOW_TOOL_TOKEN: 'token' });

  assert.notEqual(conflict.status, 0); assert.match(conflict.stderr, /cannot be combined/);
});
