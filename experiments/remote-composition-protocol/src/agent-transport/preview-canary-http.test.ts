import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { observeCanaryProcess } from './preview-canary-process.js';
import { probeCanaryHealth, readyCanaryServer } from './preview-canary-startup.js';

test('real parent probe rejects redirects and undocumented success statuses once, with confirmed cleanup', async () => {
  for (const status of [301, 302, 307, 308, 202, 204, 206]) {
    const requests: string[] = [];
    const evidence: string[] = [];
    const signals: string[] = [];
    let exitObserved = false;
    const events = new EventEmitter();
    const child = Object.assign(events, { kill(signal: string) {
      signals.push(signal);
      queueMicrotask(() => { exitObserved = true; events.emit('exit', null, signal); });

      return true;
    } });
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      // Any hidden retry or redirect follow would receive valid health. Thus a
      // wrongly retried implementation would qualify, rather than merely hang.
      const first = requests.length === 1;

      response.writeHead(first ? status : 200, { 'content-type': 'application/json', location: '/redirect-target' });
      response.end(JSON.stringify({ healthy: true, version: '1.19.6' }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    try {
      await assert.rejects(readyCanaryServer({ state: observeCanaryProcess(child as unknown as ChildProcess, 50),
        signal: AbortSignal.timeout(2000),
        probe: () => probeCanaryHealth(`http://127.0.0.1:${address.port}`, new AbortController().signal),
        evidence: (stage, value) => evidence.push(`${stage}:${value}`), pause: async () => {},
      }), /^Error: Canary startup failed$/);
      assert.deepEqual(requests, ['GET /global/health'], 'no retry, redirect destination or allocation request');
      assert.deepEqual(evidence, ['readiness:begin', 'readiness:http', 'cleanup:begin', 'cleanup:ok']);
      assert.deepEqual(signals, ['SIGTERM']);
      assert.equal(exitObserved, true, 'failure awaits confirmed process exit');
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }
});
