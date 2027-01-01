import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { previewLocalProvider } from './preview-local.js';
import { previewLocalStartup } from './preview-local-startup.js';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(yes => { release = yes; });

  return { promise, release };
}

test('actual acquisition cannot publish after overlapping terminal provider cleanup', async () => {
  const base = await mkdtemp(join(tmpdir(), 'preview-reserve-'));

  try {
    for (const barrier of [false, true]) {
      const entered = gate(); const workspace = gate();
      const root = join(base, String(barrier));
      let starts = 0;
      const provider = previewLocalProvider({ root, home: join(base, 'home'), binary: '/usr/local/bin/opencode',
        signal: new AbortController().signal, evidence() {}, startAdmission() { starts++;

 throw Error('No native launch'); },
        beforeWorkspace: barrier ? async () => { entered.release(); await workspace.promise; } : undefined });
      const creating = provider.create({ id: 'pending' });
      const refused = assert.rejects(creating, /closed|revoked/);

      if (barrier) await entered.promise;

      const first = provider.cleanup();
      const second = provider.cleanup();

      assert.equal(first, second);
      await assert.rejects(provider.create({ id: 'late' }), /closed/);
      await assert.rejects(provider.resume({ id: 'pending' }), /closed/);
      let cleaned = false;

 void first.then(() => { cleaned = true; });
      await Promise.resolve();

      if (barrier) assert.equal(cleaned, false);

      workspace.release();
      await refused; await first;
      assert.equal(starts, 0);
      await assert.rejects(stat(root), { code: 'ENOENT' });
    }
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('actual handle destruction during pending launch prevents admission continuation without deadlock', async () => {
  const base = await mkdtemp(join(tmpdir(), 'preview-pending-launch-'));

  try {
    let destroy!: () => Promise<void>; let stopping: Promise<void> | undefined; let starts = 0;
    const provider = previewLocalProvider({ root: join(base, 'workspace'), home: join(base, 'home'),
      binary: '/usr/local/bin/opencode', signal: new AbortController().signal, evidence() {},
      startAdmission() { starts++; stopping = destroy(); } });
    const handle = await provider.create({ id: 'launch' });

    destroy = () => handle.destroy();
    const launching = handle.process.spawn('opencode serve --hostname=127.0.0.1 --port=4096',
      { cwd: handle.workspaceRoot, signal: new AbortController().signal });

    await assert.rejects(launching, /revoked/);
    await stopping;
    await provider.cleanup();
    assert.equal(starts, 1);
    await assert.rejects(handle.ports.connect(4096), /revoked/);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('pending startup teardown cancels health, forbids late readiness and retains one termination result', async () => {
  for (const fail of [false, true]) {
    const announced = gate(); const health = gate(); const stopping = gate();
    let stops = 0; let live = true; let probes = 0;
    const controller = new AbortController();
    const lifecycle = previewLocalStartup({ signal: controller.signal, evidence() {},
      state: { healthy: () => live, stop: async () => { stops++; await stopping.promise; live = false;

 if (fail) throw Error('Uncertain exit'); } },
      announcement: () => announced.promise,
      probe: async () => { probes++; await health.promise;

 return Response.json({ healthy: true, version: '1.19.6' }); } });
    const startup = lifecycle.start();
    const rejected = assert.rejects(startup);

    assert.equal(lifecycle.available(), false);
    assert.throws(() => lifecycle.connect(4096, undefined, () => assert.fail('premature port callback')), /port refused/);
    announced.release();
    while (!probes) await Promise.resolve();
    const kill = lifecycle.stop();

    assert.equal(lifecycle.available(), false);
    controller.abort();
    assert.equal(lifecycle.stop(), kill);
    health.release(); stopping.release();

    if (fail) { await assert.rejects(kill, /termination failed/); await assert.rejects(lifecycle.stop(), /termination failed/); }
    else await kill;

    await rejected;
    assert.equal(stops, 1); assert.equal(lifecycle.available(), false);
    assert.throws(() => lifecycle.connect(4096, undefined, () => assert.fail('late port callback')), /port refused/);
  }
});

test('verified port is synchronously revoked on observed process exit', async () => {
  let live = true; let stops = 0;
  const lifecycle = previewLocalStartup({ signal: new AbortController().signal, evidence() {}, announcement: async () => {},
    state: { healthy: () => live, stop: async () => { stops++;

 throw Error('Unexpected exit'); } },
    probe: async () => Response.json({ healthy: true, version: '1.19.6' }) });

  await lifecycle.start();
  assert.equal(lifecycle.connect(4096, undefined).url, 'http://127.0.0.1:4096');
  live = false; lifecycle.revoke();
  assert.throws(() => lifecycle.connect(4096, undefined, () => assert.fail('exited port callback')), /port refused/);
  await assert.rejects(lifecycle.stop(), /termination failed/);
  await assert.rejects(lifecycle.stop(), /termination failed/);
  assert.equal(stops, 1);
});

test('strict health alone permits live port boundary; intentional cancellation revokes synchronously', async () => {
  for (const status of [200, 202]) {
    const controller = new AbortController(); let stops = 0; let live = true; let callbacks = 0;
    const lifecycle = previewLocalStartup({ signal: controller.signal, evidence() {}, announcement: async () => {},
      state: { healthy: () => live, stop: async () => { stops++; live = false; } },
      probe: async () => Response.json({ healthy: true, version: '1.19.6' }, { status }) });

    assert.equal(lifecycle.available(), false);

    if (status === 200) {
      await lifecycle.start(); assert.equal(lifecycle.available(), true);
      assert.throws(() => lifecycle.connect(4096, undefined, () => { callbacks++; controller.abort(); }), /port refused/);
      assert.equal(lifecycle.available(), false);
    } else await assert.rejects(lifecycle.start());

    await lifecycle.stop();
    assert.throws(() => lifecycle.connect(4096, undefined, () => { callbacks++; }), /port refused/);
    assert.equal(callbacks, status === 200 ? 1 : 0);
    assert.equal(stops, 1); assert.equal(lifecycle.available(), false);
  }
});
