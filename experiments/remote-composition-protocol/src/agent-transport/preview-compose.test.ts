import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { previewComposeLaunch } from './preview-compose.js';
import { previewLocalProvider } from './preview-local.js';

test('real managed acquisition bootstraps filesystem then refuses before native spawn and poisons retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-local-'));
  let admissions = 0;

  try {
    const cancellation = new AbortController();
    const failure = await previewComposeLaunch({ root, home: `${root}-home`, binary: '/usr/local/bin/opencode',
      signal: cancellation.signal, verificationSignal: new AbortController().signal, evidence() {}, startAdmission() { admissions++; cancellation.abort();

 throw Error('Controlled native admission refused'); } });

    assert.match(failure.message, /Cancelled/);
    assert.equal(admissions, 1);
    assert.equal(await readFile(join(root, 'bootstrap.txt'), 'utf8'), 'synthetic bootstrap only');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('parent direct execution refuses missing admission with fixed captured stdout and stderr', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./preview-compose-parent.ts', import.meta.url))],
    { env: { PATH: '/usr/local/bin:/usr/bin:/bin', TSX_DISABLE_CACHE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';

  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const status = await new Promise<{ code: number | null; signal: string | null }>((yes, no) => {
    child.once('error', no); child.once('close', (code, signal) => yes({ code, signal }));
  });

  // Never serialize unexpected raw output in an assertion failure.
  assert.ok(status.code === 1 && status.signal === null && stdout === '' && stderr === 'preview-compose:failed\n',
    'parent boundary emitted unexpected result');
});

test('local public contracts reject arbitrary commands, workspace escapes and unsupported operations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-local-'));

  try {
    const provider = previewLocalProvider({ root, home: `${root}-home`, binary: '/usr/local/bin/opencode',
      signal: new AbortController().signal, evidence() {}, startAdmission() { throw Error('Must not reach spawn'); } });
    const handle = await provider.create({ id: 'controlled' });

    assert.equal(await provider.resume({ id: 'controlled' }), handle);
    await assert.rejects(handle.process.spawn('opencode serve; echo unsafe', { cwd: root }), /command refused/);
    await assert.rejects(handle.process.exec('anything'), /Unsupported/);
    await assert.rejects(handle.fs.read('/etc/passwd'), /escape/);
    await assert.rejects(handle.env.set({ DOCKER_HOST: 'synthetic' }), /mutation refused/);
    assert.equal(provider.capabilities().exec, false);
    assert.equal(provider.capabilities().networkPolicy, false);
    const aborted = AbortSignal.abort();

    await handle.fs.write(join(root, 'keep'), 'durable');
    await assert.rejects(handle.fs.write(join(root, 'absent'), 'bad', { signal: aborted }));
    await assert.rejects(handle.fs.remove(join(root, 'keep'), { signal: aborted }));
    assert.equal(await handle.fs.exists(join(root, 'absent')), false);
    assert.equal(await handle.fs.read(join(root, 'keep')), 'durable');
    await provider.cleanup();
    await assert.rejects(handle.fs.read(join(root, 'keep')), /revoked/);
    await assert.rejects(handle.env.set({}), /revoked/);
    await assert.rejects(provider.resume({ id: 'controlled' }), /closed/);
    assert.equal(await readFile(join(root, 'keep'), 'utf8'), 'durable');
  } finally { await rm(root, { recursive: true, force: true }); }
});
