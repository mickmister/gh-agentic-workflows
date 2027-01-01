import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installedOpencodeClient } from './opencode-sdk-client.js';
import { CausalObservation } from './opencode-causal.js';

const assistant = (extra: object = {}) => ({ type: 'message.updated', properties: { info: {
  id: 'assistant', sessionID: 'session', parentID: 'user', role: 'assistant', time: { created: 1 }, ...extra,
} } });
const tool = (status: string) => ({ type: 'message.part.updated', properties: { part: {
  id: 'part', sessionID: 'session', messageID: 'assistant', callID: 'call', tool: 'tanstack_hold_active', type: 'tool',
  state: { status, input: { marker: 'fresh' } },
} } });
const terminal = assistant({ time: { created: 1, completed: 2 }, error: { name: 'MessageAbortedError' } });
const idle = { type: 'session.idle', properties: { sessionID: 'session' } };
const removed = (type: string) => ({ type, properties: { sessionID: 'session', messageID: 'assistant', partID: 'part' } });

test('actual SDK rejects stale active work and contradictory assistant histories permanently', async t => {
  const createClient = await installedOpencodeClient();
  const cases: [string, unknown | undefined, boolean][] = [
    ['native-first', undefined, false], ['host-first', undefined, false],
    ['completed', tool('completed'), false], ['error', tool('error'), false], ['pending-regression', tool('pending'), false],
    ['part-removed', removed('message.part.removed'), false], ['assistant-removed', removed('message.removed'), false],
    ['user-removed', { type: 'message.removed', properties: { sessionID: 'session', messageID: 'user' } }, false],
    ['preexisting-abort', assistant({ error: { name: 'MessageAbortedError' } }), false],
    ['preexisting-other-error', assistant({ error: { name: 'UnknownError' } }), false],
    ['same-user-id', assistant({ id: 'user' }), false], ['empty-assistant', assistant({ id: '' }), false],
    ['terminal-regression', assistant(), true], ['removed-after-success', removed('message.removed'), true],
    ['part-removed-after-success', removed('message.part.removed'), true],
    ['stale-after-active-signal', tool('completed'), false],
  ];

  for (const [name, conflict, afterSuccess] of cases) {
    let posts = 0;
    const labels: string[] = [];
    const queue: unknown[] = [];
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
    const mock = t.mock.method(globalThis, 'fetch', async () => new Response(body));
    const client = createClient({ baseUrl: 'http://synthetic.invalid', fetch: async input => {
      posts++;
      assert.equal((input as Request).redirect, 'error');

      return new Response('true', { headers: { 'content-type': 'application/json' } });
    } });
    const observer = new CausalObservation(client, 'session', 'user', 'fresh', label => labels.push(label));
    const lifetime = new AbortController();
    const { stream } = await client.event.subscribe({ signal: lifetime.signal, redirect: 'error', sseMaxRetryAttempts: 1,
      onSseError: () => observer.lost() });

    const deliver = async (value: unknown) => {
      queue.push(value);
      const next = stream.next();

      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(queue.shift())}\n\n`));
      const decoded = await next;

      assert.equal(decoded.done, false);
      observer.event(decoded.value);
    };

    if (name === 'host-first') observer.hostBarrier({ marker: 'fresh' });

    await deliver(assistant());
    await deliver(tool('pending'));
    await deliver(tool('running'));

    if (name === 'stale-after-active-signal') observer.hostBarrier({ marker: 'fresh' });

    if (conflict && !afterSuccess) await deliver(conflict);

    if (!['host-first', 'stale-after-active-signal'].includes(name)) observer.hostBarrier({ marker: 'fresh' });

    const positive = !conflict;

    if (positive || afterSuccess) {
      await observer.active;
      await observer.abort();
      await deliver(terminal);
      await deliver(idle);
      assert.equal(observer.measured(), true, name);

      if (afterSuccess) {
        await deliver(conflict);
        await deliver(terminal);
        await deliver(idle);
        assert.equal(observer.measured(), false, name);
      }

      assert.equal(posts, 1);
    } else {
      await assert.rejects(observer.abort(), /Active barrier required/, name);
      await deliver(terminal);
      await deliver(idle);
      assert.equal(posts, 0, name);
      assert.equal(observer.measured(), false, name);
    }

    assert.equal(labels.includes('causal-rejected'), !positive, name);
    lifetime.abort();
    await stream.return(undefined);
    observer.close();
    mock.mock.restore();
  }

  const stub = { session: { abort: async () => ({ response: new Response('true'), data: true }) } };

  assert.throws(() => new CausalObservation(stub, 'session', ' ', 'fresh', () => {}));
});
