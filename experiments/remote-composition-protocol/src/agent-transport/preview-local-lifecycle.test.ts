import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewTermination } from './preview-local-lifecycle.js';

test('abort, kill and destroy share pending cleanup and retain failure', async () => {
  for (const fail of [false, true]) {
    const controller = new AbortController();
    let calls = 0;
    let complete!: () => void;
    const gate = new Promise<void>(yes => { complete = yes; });
    const terminate = previewTermination(async () => { calls++; await gate;

 if (fail) throw Error('Controlled termination failed'); }, controller.signal);

    controller.abort();
    const kill = terminate();
    const destroy = terminate();

    assert.equal(kill, destroy);
    await Promise.resolve();
    assert.equal(calls, 1);
    complete();

    if (fail) { await assert.rejects(kill, /Controlled termination/); await assert.rejects(terminate(), /Controlled termination/); }
    else { await kill; await terminate(); }

    assert.equal(calls, 1);
  }
});
