import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeProcess, runtimeEnvironment } from './runtime.js';

test('native duplex subprocess streams before exit and exposes failure and cancellation', async () => {
  const proc = nativeProcess({ cwd: process.cwd(), env: runtimeEnvironment('/nonexistent-fixture-home', { toolchainPath: ['/usr/local/bin', '/usr/bin', '/bin'] }) }, async () => {});
  const child = await proc.spawn('exec node -e \'process.stdout.write("ready\\n"); process.stdin.on("data", d => { process.stderr.write(d); process.exitCode = 9; });\'');
  const output = child.stdout[Symbol.asyncIterator]();

  assert.equal((await output.next()).value, 'ready\n');
  await child.stdin.write('ordinary native input');
  await child.stdin.end();

  let stderr = '';

  for await (const chunk of child.stderr) stderr += chunk;

  assert.equal(stderr, 'ordinary native input');
  assert.equal(await child.wait(), 9);

  const controller = new AbortController();
  const running = await proc.spawn('exec node -e \'process.stdout.write("started"); setInterval(() => {}, 1000)\'', { signal: controller.signal });

  await running.stdout[Symbol.asyncIterator]().next();
  controller.abort();
  assert.equal(await running.wait(), 143);
  await assert.rejects(proc.exec('true', { signal: controller.signal }), /abort/i);
});

test('early exit and cancellation racing closed stdin are catchable; closed handles never signal PIDs', async t => {
  const proc = nativeProcess({ cwd: process.cwd(), env: runtimeEnvironment('/nonexistent-fixture-home', { toolchainPath: ['/usr/local/bin', '/usr/bin', '/bin'] }) }, async () => {});
  const early = await proc.spawn('exit 7');
  const writing = early.stdin.write('x'.repeat(1024 * 1024));

  await assert.rejects(writing);
  await assert.rejects(early.stdin.end());
  assert.equal(await early.wait(), 7);
  assert.equal((await proc.exec('printf failed >&2; exit 7')).exitCode, 7);

  const controller = new AbortController();
  const closing = await proc.spawn('exec 0<&-; printf ready; exec sleep 60', { signal: controller.signal });

  await closing.stdout[Symbol.asyncIterator]().next();

  const racedWrite = closing.stdin.write('x'.repeat(1024 * 1024));

  controller.abort();
  await assert.rejects(racedWrite);
  await assert.rejects(closing.stdin.end());
  assert.equal(await closing.wait(), 143);

  // Observe the host syscall boundary only after both real children have closed.
  // A stale handle must not signal a reused PID, even with an explicit kill.
  const kill = t.mock.method(process, 'kill', () => { throw Error('Signalled after child close'); });

  await early.kill('SIGKILL');
  await closing.kill();
  controller.abort();
  assert.equal(kill.mock.callCount(), 0);
  kill.mock.restore();
});

test('runtime credentials are explicit, environment controls reserved, PATH works with isolated HOME', async () => {
  process.env.TASK_WORKSPACE_TEST_CREDENTIAL = 'fixture-only';

  try {
    const env = runtimeEnvironment('/nonexistent-fixture-home', { toolchainPath: ['/usr/local/bin', '/usr/bin', '/bin'], credentialEnvNames: ['TASK_WORKSPACE_TEST_CREDENTIAL'] });
    const proc = nativeProcess({ cwd: process.cwd(), env }, async () => {});
    const result = await proc.exec('node --version && pnpm --version && rg --version && test "$HOME" = /nonexistent-fixture-home && test "$TASK_WORKSPACE_TEST_CREDENTIAL" = fixture-only');

    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /ripgrep/);
    assert.equal(runtimeEnvironment('/tmp/home', { toolchainPath: ['/bin'] }).TASK_WORKSPACE_TEST_CREDENTIAL, undefined);

    for (const name of ['PATH', 'HOME', 'NODE_OPTIONS', 'GIT_CONFIG_COUNT', 'BASH_ENV', 'LD_PRELOAD']) {
      assert.throws(() => runtimeEnvironment('/tmp/home', { toolchainPath: ['/bin'], credentialEnvNames: [name] }), /Reserved/);
    }
  } finally {
    delete process.env.TASK_WORKSPACE_TEST_CREDENTIAL;
  }
});
