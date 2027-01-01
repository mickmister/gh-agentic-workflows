import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installedOpencodeClient } from './opencode-sdk-client.js';
import { CausalObservation } from './opencode-causal.js';
import { safeDiagnostic } from './containment.js';
import { opencodeCausalLive } from './opencode-causal-live.js';

const message = (completed = false, parentID = 'msg_user') => ({ type: 'message.updated', properties: {
  info: { id: 'assistant', sessionID: 'session', role: 'assistant', parentID,
    time: completed ? { created: 1, completed: 2 } : { created: 1 },
    ...(completed ? { error: { name: 'MessageAbortedError' } } : {}) },
} });
const running = { type: 'message.part.updated', properties: { part: { type: 'tool', sessionID: 'session',
  id: 'part', messageID: 'assistant', callID: 'call', tool: 'tanstack_hold_active', state: { status: 'running', input: { marker: 'fresh' } } } } };
const idle = { type: 'session.idle', properties: { sessionID: 'session' } };

test('public SDK SSE causal measurement requires held bridge, original turn, abort response, explicit aborted terminal then idle', async t => {
  const createClient = await installedOpencodeClient();

  for (const mode of ['positive', 'early', 'wrong-parent', 'missing-terminal', 'loss', 'lost-response', 'false', 'http', 'wrong-session', 'early-terminal', 'duplicate-host']) {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let cancels = 0;
    let posts = 0;
    let subscriptions = 0;
    const labels: string[] = [];
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; }, cancel() { cancels++; } });
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      subscriptions++;

      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    });
    const client = createClient({ baseUrl: 'http://synthetic.invalid', fetch: async input => {
      const request = input as Request;

      posts++;
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.equal(new URL(request.url).pathname, '/session/session/abort');

      if (mode === 'lost-response') throw Error('synthetic loss');

      return new Response(JSON.stringify(mode !== 'false'), { status: mode === 'http' ? 503 : 200, headers: { 'content-type': 'application/json' } });
    } });
    const observed = new CausalObservation(client, 'session', 'msg_user', 'fresh', label => labels.push(label));
    const lifetime = new AbortController();
    const subscription = await client.event.subscribe({ signal: lifetime.signal, redirect: 'error', sseMaxRetryAttempts: 1,
      onSseError: () => observed.lost() });
    const iterator = subscription.stream;

    const deliver = async (event: unknown) => {
      const next = iterator.next();

      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      const decoded = await next;

      assert.equal(decoded.done, false);
      observed.event(decoded.value);
    };

    await deliver(message(false, mode === 'wrong-parent' ? 'other' : 'msg_user'));
    await deliver(running);
    assert.equal(labels.includes('causal-active'), false, 'native running without host hold is insufficient');
    observed.hostBarrier({ marker: 'fresh' });

    if (mode === 'duplicate-host') assert.throws(() => observed.hostBarrier({ marker: 'fresh' }));

    if (['wrong-parent', 'duplicate-host'].includes(mode)) {
      await assert.rejects(observed.abort());
      assert.equal(posts, 0);
    } else {
      await observed.active;

      if (mode === 'early') await deliver(idle);

      if (mode === 'early-terminal') await deliver(message(true));

      if (!['early', 'early-terminal'].includes(mode)) await observed.abort();
      else await assert.rejects(observed.abort());

      if (mode === 'loss') observed.lost();

      if (mode !== 'missing-terminal') await deliver(message(true));

      await deliver(mode === 'wrong-session' ? { type: 'session.idle', properties: { sessionID: 'other' } } : idle);
      assert.equal(await observed.done, mode === 'positive');

      if (mode === 'positive') {
        assert.deepEqual(labels, ['causal-active', 'native-abort-request', 'native-abort-true', 'causal-terminal', 'native-idle', 'causal-measured']);
      }

      await assert.rejects(observed.abort());
      assert.equal(posts, ['early', 'early-terminal'].includes(mode) ? 0 : 1);

      if (mode === 'positive') {
        assert.equal(observed.measured(), true);
        observed.lost();
        assert.equal(observed.measured(), false, 'loss after provisional success must invalidate final result');
      }
    }

    lifetime.abort();
    await iterator.return(undefined);
    observed.close();
    assert.equal(subscriptions, 1);
    assert.equal(cancels, 1);
    mock.mock.restore();
  }
});

test('parent admission rejects before any launch and diagnostics reconstruct labels only', async () => {
  await assert.rejects(opencodeCausalLive({}, false), /Parent admission/);
  assert.deepEqual(safeDiagnostic({ stage: 'causal-terminal', payload: 'never forward', session: 'private' }), { stage: 'causal-terminal' });
  assert.equal(safeDiagnostic({ stage: 'invented-causal-success' }), undefined);
});
