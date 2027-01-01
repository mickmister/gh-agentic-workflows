import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import { observeCanaryProcess } from './preview-canary-process.js';

test('cleanup requires confirmed expected exit, not error or successful signal delivery alone', async () => {
  for (const scenario of ['term', 'zero', 'error', 'false', 'throw', 'bad-exit', 'timeout', 'unexpected'] as const) {
    const events = new EventEmitter();
    const signals: string[] = [];
    const child = Object.assign(events, { kill(signal: string) {
      signals.push(signal);

      if (signal === 'SIGKILL') { events.emit('exit', null, 'SIGKILL');

 return true; }

      if (scenario === 'throw') throw Error('Cannot signal');

      if (scenario === 'false') { queueMicrotask(() => events.emit('exit', 0, null));

 return false; }

      if (scenario === 'error') { events.emit('error', Error('Signal error'));

 return true; }

      if (scenario === 'timeout') return true;

      queueMicrotask(() => events.emit('exit', scenario === 'zero' ? 0 : scenario === 'bad-exit' ? 1 : null,
        scenario === 'term' ? 'SIGTERM' : null));

      return true;
    } });
    const state = observeCanaryProcess(child as unknown as ChildProcess, 5);

    assert.equal(state.healthy(), true);

    if (scenario === 'unexpected') events.emit('exit', 0, null);

    if (scenario === 'term' || scenario === 'zero') await state.stop();
    else await assert.rejects(state.stop(), /cleanup/);

    if (scenario === 'error' || scenario === 'timeout' || scenario === 'throw') {
      assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'], 'error alone must not settle confirmed-exit wait');
    }

    if (scenario === 'unexpected') assert.deepEqual(signals, []);

    assert.equal(state.healthy(), false);
    await assert.rejects(state.stop(), /Repeated/);
  }
});

test('failed escalation without an exit is bounded and cannot qualify', async () => {
  const events = new EventEmitter();
  const signals: string[] = [];
  const child = Object.assign(events, { kill(signal: string) { signals.push(signal);

 return false; } });
  const state = observeCanaryProcess(child as unknown as ChildProcess, 5);

  await assert.rejects(state.stop(), /no timely confirmed exit/);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});
