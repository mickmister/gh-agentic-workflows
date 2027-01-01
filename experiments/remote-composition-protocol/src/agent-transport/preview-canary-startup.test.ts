import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { observeCanaryProcess } from './preview-canary-process.js';
import { probeCanaryHealth, readyCanaryServer } from './preview-canary-startup.js';

test('startup probes documented global health and emits only fixed diagnostics through cleanup failures', async () => {
  for (const fault of ['none', 'http', 'body', 'version', 'connection', 'exit', 'signal', 'cancel'] as const) {
    const evidence: string[] = [];
    const signals: string[] = [];
    const controller = new AbortController();
    const events = new EventEmitter();
    const child = Object.assign(events, { kill(signal: string) {
      signals.push(signal);
      queueMicrotask(() => events.emit('exit', null, signal));

      if (fault === 'signal') { events.emit('error', Error('SECRET path URL identity'));

 return false; }

      return true;
    } });
    const state = observeCanaryProcess(child as unknown as ChildProcess, 5);
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      assert.equal(request.url, '/global/health');
      assert.equal(request.headers.authorization, undefined);
      response.writeHead(fault === 'http' ? 503 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(fault === 'body' ? { secret: 'SECRET path URL identity' }
        : { healthy: true, version: fault === 'version' ? 'other' : '1.19.6' }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    try {
      const operation = readyCanaryServer({ state, signal: controller.signal,
        evidence: (stage, status) => evidence.push(`${stage}:${status}`),
        probe: async () => {
          if (fault === 'connection') throw Error('SECRET path URL identity');

          if (fault === 'exit') events.emit('exit', 1, null);

          if (fault === 'cancel') controller.abort();

          return probeCanaryHealth(`http://127.0.0.1:${address.port}`, controller.signal);
        }, pause: async () => { controller.abort(); },
      });

      if (fault === 'none' || fault === 'signal') {
        const stop = await operation;

        assert.ok(evidence.includes('readiness:ok'));

        if (fault === 'signal') await assert.rejects(stop(), /^Error: Canary cleanup failed$/);
        else await stop();
      } else await assert.rejects(operation, fault === 'exit' ? /^Error: Canary cleanup failed$/ : /^Error: Canary startup failed$/);

      assert.ok(evidence.includes(fault === 'signal' || fault === 'exit' ? 'cleanup:failed' : 'cleanup:ok'));
      assert.ok(!JSON.stringify(evidence).includes('SECRET'));
      assert.ok(evidence.every(value => /^(readiness|cleanup):(begin|ok|failed|connection|http|invalid-health|cancelled|process)$/.test(value)));

      if (fault === 'http') assert.ok(evidence.includes('readiness:http'));

      if (fault === 'body' || fault === 'version') assert.ok(evidence.includes('readiness:invalid-health'));

      if (fault === 'connection') { assert.equal(requests, 0); assert.ok(evidence.includes('readiness:connection')); }

      if (fault !== 'exit') assert.deepEqual(signals, ['SIGTERM']);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }
});
