import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { FactorySubject } from '../../src/factory/subject.js';
import { errorDiagnostic } from '../../src/factory/diagnostics.js';

const root = process.cwd();
const loader = resolve(root, 'node_modules/tsx/dist/loader.mjs');

test('cold fork exceeding old polling budget announces readiness only after real schema and HTTP are usable', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(resolve(process.env.MODEL_PROOF ?? tmpdir(), 'startup-'));

  await mkdir(resolve(directory, 'home'));
  const child = spawn(process.execPath, ['--import', loader, '--import', resolve(root, 'tests/factory/startup-delay.ts'), resolve(root, 'src/store-server.ts')], {
    cwd: directory, env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', TZ: 'UTC', HOME: resolve(directory, 'home'), TMPDIR: directory,
      MODEL_DB: resolve(directory, 'db'), MODEL_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let stdout = '', stderr = '';
  const started = Date.now();

  child.stdout!.on('data', chunk => stdout += chunk);
  child.stderr!.on('data', chunk => stderr += chunk);

  try {
    const [message] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw Error(`Store exited: ${code}: ${stderr}`); }),
    ]);

    assert(Date.now() - started >= 16000, 'must exceed original readiness window');
    assert.equal(message.kind, 'store-ready');
    assert(Number.isInteger(message.port) && message.port > 0);
    const response = await fetch(`http://127.0.0.1:${message.port}/calls`, { method: 'POST', body: '{}' });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { value: [] });
    const stages = stderr.trim().split('\n').map(line => JSON.parse(line).stage);

    for (const stage of ['imports:start', 'imports:pglite', 'imports:complete', 'database:construct', 'database:initializing', 'database:ready', 'schema:start', 'schema:workflow-ready', 'schema:calls-ready', 'listen:start', 'listen:ready']) assert(stages.includes(stage), stage);
  } finally {
    const exited = once(child, 'exit');

    child.kill('SIGTERM');
    await exited;
    await writeFile(resolve(directory, 'startup.json'), JSON.stringify({ stdout, stderr, elapsedMs: Date.now() - started }, null, 2));
    await rm(resolve(directory, 'db'), { recursive: true, force: true });
  }
});

test('FactorySubject reset uses actual isolated store and retains native initial projection', { timeout: 90000 }, async () => {
  const subject = new FactorySubject(process.env.MODEL_PROOF);

  try {
    assert.deepEqual(await subject.reset(), { admittedChildIds: [], terminalChildIds: [], terminalChildren: [], parentPaused: false, parentFinished: false,
      retainedResultIds: [], consumedResultIds: [], notificationEffectCount: 0, notificationAttempts: 0 });
  } finally { await subject.close(); }
});

test('connection refusal diagnostic retains nested fetch cause', async () => {
  const { createServer } = await import('node:net');
  const server = createServer();

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  assert(address && typeof address !== 'string');
  await new Promise<void>(done => server.close(() => done()));
  await assert.rejects(fetch(`http://127.0.0.1:${address.port}`), error => {
    assert.match(JSON.stringify(errorDiagnostic(error)), /ECONNREFUSED/);
    assert.match(JSON.stringify(errorDiagnostic(error)), /127\.0\.0\.1/);

    return true;
  });
});
