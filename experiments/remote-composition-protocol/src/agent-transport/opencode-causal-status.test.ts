import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installedOpencodeClient } from './opencode-sdk-client.js';
import { CausalObservation } from './opencode-causal.js';

const assistant = { type: 'message.updated', properties: { info: { id: 'assistant', sessionID: 'session',
  parentID: 'user', role: 'assistant', time: { created: 1 } } } };
const part = { id: 'part', messageID: 'assistant', sessionID: 'session', callID: 'call', type: 'tool',
  tool: 'tanstack_hold_active', state: { status: 'running', input: { marker: 'fresh' } } };
const update = (changes: object) => ({ type: 'message.part.updated', properties: { part: { ...part, ...changes } } });
const terminal = { type: 'message.updated', properties: { info: { ...assistant.properties.info,
  time: { created: 1, completed: 2 }, error: { name: 'MessageAbortedError' } } } };
const idle = { type: 'session.idle', properties: { sessionID: 'session' } };
const status = (type: string) => ({ type: 'session.status', properties: { sessionID: 'session',
  status: type === 'retry' ? { type, attempt: 1, message: 'synthetic retry', next: 3 } : { type } } });

test('actual SDK transport rejects status contradictions and bound part replacement, retaining both observation orders', async t => {
  const createClient = await installedOpencodeClient();
  const cases: { name: string; event?: unknown; phase?: 'before-host' | 'before-abort' | 'after-terminal' | 'after-success' }[] = [
    { name: 'positive-native-first' }, { name: 'positive-host-first' },
    ...['idle', 'retry'].flatMap(type => (['before-host', 'before-abort', 'after-terminal', 'after-success'] as const)
      .filter(phase => type !== 'idle' || !phase.startsWith('after'))
      .map(phase => ({ name: `${type}-${phase}`, event: status(type), phase }))),
    { name: 'busy-after-terminal', event: status('busy'), phase: 'after-terminal' },
    { name: 'busy-after-success', event: status('busy'), phase: 'after-success' },
    ...[
      ['text', { type: 'text', text: 'replacement' }], ['owner', { messageID: 'other' }],
      ['call', { callID: 'other' }], ['tool-name', { tool: 'other' }], ['session', { sessionID: 'other' }],
    ].flatMap(([name, changes]) => (['before-host', 'before-abort', 'after-success'] as const).map(phase => ({
      name: `part-${name}-${phase}`, event: update(changes as object), phase,
    }))),
    { name: 'malformed-status', event: { type: 'session.status', properties: { sessionID: 'session', status: {} } }, phase: 'before-abort' },
    { name: 'malformed-retry', event: { type: 'session.status', properties: { sessionID: 'session', status: { type: 'retry' } } }, phase: 'before-host' },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async sub => {
      let posts = 0;
      let subscriptions = 0;
      let cancelled = 0;
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel() { cancelled++; } });

      sub.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
        subscriptions++;
        assert.equal(options.redirect, 'error');

        return new Response(body);
      });
      const client = createClient({ baseUrl: 'http://synthetic.invalid', fetch: async input => {
        posts++;
        const request = input as Request;

        assert.equal(request.method, 'POST');
        assert.equal(request.redirect, 'error');
        assert.equal(new URL(request.url).pathname, '/session/session/abort');

        return new Response('true', { headers: { 'content-type': 'application/json' } });
      } });
      const labels: string[] = [];
      const observer = new CausalObservation(client, 'session', 'user', 'fresh', label => labels.push(label));
      const lifetime = new AbortController();
      const { stream } = await client.event.subscribe({ signal: lifetime.signal, redirect: 'error', sseMaxRetryAttempts: 1,
        onSseError: () => observer.lost() });

      const deliver = async (event: unknown) => {
        const next = stream.next();

        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        const decoded = await next;

        assert.equal(decoded.done, false);
        observer.event(decoded.value);
      };

      try {
        // All real native variants are accepted before active work; none prove
        // active or idle. Retry payload includes the installed SDK's fields.
        await deliver(status('idle'));
        await deliver(status('retry'));
        await deliver(status('busy'));
        assert.equal(labels.includes('causal-active'), false);

        if (scenario.name === 'positive-host-first') observer.hostBarrier({ marker: 'fresh' });

        await deliver(assistant);
        await deliver(update({}));
        await deliver(status('busy'));
        // Ordinary distinct text part must not destroy the bound tool chain.
        await deliver(update({ id: 'text-part', type: 'text', text: 'unrelated' }));

        if (scenario.phase === 'before-host') await deliver(scenario.event);

        if (scenario.name !== 'positive-host-first') observer.hostBarrier({ marker: 'fresh' });

        if (scenario.phase === 'before-abort') await deliver(scenario.event);

        if (scenario.phase === 'before-host' || scenario.phase === 'before-abort') {
          await assert.rejects(observer.abort(), /Active barrier required/);
          await deliver(terminal);
          await deliver(idle);
          assert.equal(posts, 0);
          assert.equal(observer.measured(), false);
        } else {
          await observer.active;
          await observer.abort();
          await deliver(terminal);
          await deliver(status('idle'));
          assert.equal(observer.measured(), false, 'status idle is not actual session.idle');
          assert.equal(labels.includes('causal-measured'), false);

          if (scenario.phase === 'after-terminal') await deliver(scenario.event);

          await deliver(idle);
          assert.equal(observer.measured(), scenario.phase !== 'after-terminal');

          if (scenario.phase === 'after-success') await deliver(scenario.event);

          assert.equal(posts, 1);
        }

        if (scenario.event) {
          // Positive-looking later history cannot heal any contradiction.
          await deliver(terminal);
          await deliver(idle);
          assert.equal(observer.measured(), false);
          assert.ok(labels.includes('causal-rejected'));
        } else {
          assert.equal(observer.measured(), true);
          assert.equal(labels.includes('causal-rejected'), false);
        }

        await assert.rejects(observer.abort());
        assert.equal(subscriptions, 1);
      } finally {
        lifetime.abort();
        await stream.return(undefined);
        observer.close();
        assert.equal(cancelled, 1);
      }
    });
  }
});
