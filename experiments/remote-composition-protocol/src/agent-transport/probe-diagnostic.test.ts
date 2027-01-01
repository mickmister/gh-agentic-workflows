import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyProbeFailure } from './probe-diagnostic.js';
import { safeDiagnostic } from './containment.js';

test('only structured supported failures become fixed IPC categories, never SDK text', () => {
  const sentinel = 'SECRET_SENTINEL_401_429_ENOENT_timeout_network';
  const inputs = [
    [{ code: 'ENOENT', message: sentinel }, 'local-runtime-missing'],
    [{ code: -32000, message: sentinel }, 'auth-rejected'],
    [{ status: 401, message: sentinel }, 'auth-rejected'],
    [{ status: 403, message: sentinel }, 'unknown'],
    [{ status: 429, message: sentinel }, 'rate-limited'],
    [{ code: 'ECONNREFUSED', message: sentinel }, 'network'],
    [{ code: 'ETIMEDOUT', message: sentinel }, 'unknown'],
    [{ code: -32603, message: sentinel }, 'unknown'],
    [new Error(sentinel), 'unknown'],
  ] as const;

  for (const [error, expected] of inputs) {
    const failure = classifyProbeFailure(error);
    const event = safeDiagnostic({ stage: 'prompt-failed', failure, message: sentinel, id: sentinel });

    assert.equal(event?.failure, expected);
    assert.ok(!JSON.stringify(event).includes(sentinel));
  }

  assert.deepEqual(safeDiagnostic({ stage: 'prompt-failed', failure: sentinel }), { stage: 'prompt-failed' });
});
