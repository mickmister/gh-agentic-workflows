import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import { observeCanaryAnnouncement } from './preview-canary-announcement.js';
import { observeCanaryProcess } from './preview-canary-process.js';
import { readyCanaryServer } from './preview-canary-startup.js';

test('announcement gates HTTP, drains both pipes and rejects startup faults through confirmed cleanup', async () => {
  for (const fault of ['none', 'wrong-port', 'suffix', 'stderr-only', 'abort', 'error', 'exit', 'end'] as const) {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const events = new EventEmitter();
    const signals: string[] = [];
    let exited = false;
    const child = Object.assign(events, { stdout, stderr, kill(signal: string) {
      signals.push(signal);
      queueMicrotask(() => { exited = true; events.emit('exit', null, signal); });

      return true;
    } }) as unknown as ChildProcess;
    const controller = new AbortController();
    const evidence: string[] = [];
    let probes = 0;
    const state = observeCanaryProcess(child, 20);
    const announcement = observeCanaryAnnouncement(child, controller.signal);
    const operation = readyCanaryServer({ state, signal: controller.signal, announcement,
      evidence: (stage, status) => evidence.push(`${stage}:${status}`),
      probe: async () => { probes++;

 return Response.json({ healthy: true, version: '1.19.6' }); },
    });

    // Do not permit an eager health request before any announcement.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(probes, 0);
    // Noise exceeds normal pipe capacity, without retaining native text.
    stdout.write(Buffer.alloc(131072, 120)); stdout.write('\n');
    stderr.write(Buffer.alloc(131072, 121));
    stderr.write('opencode server listening on http://127.0.0.1:4096\n');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(probes, 0, 'stderr cannot announce readiness');

    if (fault === 'none') {
      for (const byte of Buffer.from('opencode server listening on http://127.0.0.1:4096\r\n')) stdout.write(Buffer.from([byte]));
      const stop = await operation;

      assert.equal(probes, 1);
      stdout.write(Buffer.alloc(131072)); stderr.write(Buffer.alloc(131072));
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(stdout.readableLength, 0);
      assert.equal(stderr.readableLength, 0);
      await stop();
      assert.equal(exited, true);
      assert.ok(evidence.includes('announcement:ok'));
    } else {
      if (fault === 'wrong-port') stdout.write('opencode server listening on http://127.0.0.1:4097\n');

      if (fault === 'suffix') stdout.write('opencode server listening on http://127.0.0.1:4096/evil\n');

      if (fault === 'abort' || fault === 'stderr-only') controller.abort();

      if (fault === 'error') events.emit('error', Error('SENSITIVE native text'));

      if (fault === 'exit') events.emit('exit', 1, null);

      if (fault === 'end') stdout.end();

      await assert.rejects(operation, /^Error: Canary (startup|cleanup) failed$/);
      assert.equal(probes, 0);
      assert.ok(!evidence.includes('announcement:ok'));
      assert.ok(evidence.includes(fault === 'error' || fault === 'exit' ? 'cleanup:failed' : 'cleanup:ok'));
    }

    assert.ok(!JSON.stringify(evidence).includes('SENSITIVE'));

    if (fault !== 'exit') assert.deepEqual(signals, ['SIGTERM']);

    stdout.destroy(); stderr.destroy();
  }
});
