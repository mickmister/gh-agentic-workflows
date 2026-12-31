import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeAbortBoundary } from './opencode-native-boundary.js';

// SDK is a transitive ESM-only dependency. Resolve its PUBLIC ./client export
// using package export metadata, never an implementation/private subpath.
async function installedSdk() {
  const search = createRequire(import.meta.resolve('@tanstack/ai-opencode')).resolve.paths('@opencode-ai/sdk')!;

  for (const root of search) {
    let text: string;

    try { text = await readFile(resolve(root, '@opencode-ai/sdk/package.json'), 'utf8'); } catch { continue; }

    const metadata = JSON.parse(text);

    assert.equal(metadata.version, '1.19.6');
    const entry = metadata.exports['./client'].import;

    return import(pathToFileURL(resolve(root, '@opencode-ai/sdk', entry)).href);
  }

  throw Error('Installed public SDK export unavailable');
}

const { createOpencodeClient } = await installedSdk();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

// global fetch is blocked/intercepted in this test file only; no real transport.
test('actual SDK abort fetch handles true/false, HTTP failure, lost response and malformed body once', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected network'); });

  for (const mode of ['true', 'false', 'http', 'lost', 'malformed']) {
    let requests = 0;
    const labels: string[] = [];
    const client = createOpencodeClient({ baseUrl: 'http://synthetic.invalid', fetch: async (request: Request) => {
      requests++;
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.equal(new URL(request.url).pathname, '/session/original/abort');

      if (mode === 'lost') throw Error('synthetic loss');

      if (mode === 'malformed') return new Response('invalid-json', { headers: { 'content-type': 'application/json' } });

      return json(mode === 'true' ? true : false, mode === 'http' ? 503 : 200);
    } });
    const gate = nativeAbortBoundary(client, 'original', label => labels.push(label));

    await gate.abort();
    gate.event({ type: 'session.idle', properties: { sessionID: 'original' } });
    assert.equal(requests, 1, mode);
    assert.equal(gate.observed(), mode === 'true', mode);
    assert.ok(labels.includes(mode === 'true' ? 'native-abort-true' : mode === 'false' ? 'native-abort-false'
      : mode === 'http' ? 'native-abort-http-error' : 'native-abort-uncertain'));
    await assert.rejects(gate.abort());
    assert.equal(requests, 1, 'no retry after uncertain effect');
    gate.close();
    gate.close();
    assert.equal(labels.filter(label => label === 'native-observer-closed').length, 1);
    assert.equal(gate.observed(), false);
  }
});

test('actual SDK redirect policy blocks synthetic 307/308 replay and leaves observation invalid', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected network'); });

  for (const status of [307, 308]) {
    let requests = 0;
    let replayed = 0;
    const labels: string[] = [];
    // A fetch double models redirect handling, rather than assuming that counting
    // SDK calls alone detects internal fetch replay. No real redirect is followed.
    const client = createOpencodeClient({ baseUrl: 'http://synthetic.invalid', fetch: async (request: Request) => {
      requests++;

      if (request.redirect === 'follow') {
        replayed++;

        return json(true);
      }

      assert.equal(request.redirect, 'error', String(status));

      throw new TypeError(`synthetic ${status} redirect rejected`);
    } });
    const gate = nativeAbortBoundary(client, 'original', label => labels.push(label));

    await gate.abort();
    gate.event({ type: 'session.idle', properties: { sessionID: 'original' } });
    assert.equal(gate.observed(), false);
    assert.deepEqual(labels, ['native-abort-request', 'native-abort-uncertain']);
    await assert.rejects(gate.abort());
    assert.equal(requests, 1);
    assert.equal(replayed, 0);
    gate.close();
  }
});

test('actual SDK SSE malformed envelopes cannot be repaired by later idle; valid unrelated events pass', async t => {
  const malformed = [null, [], {}, { type: null }, { type: 42 }, { type: '' }, { type: ' ' },
    { type: ' session.idle', properties: {} }, { type: 'session.status' },
    { type: 'session.status', properties: null }, { type: 'session.status', properties: [] }];
  const valid = [{ type: 'server.connected', properties: {} },
    { type: 'session.status', properties: { sessionID: 'original', status: { type: 'busy' } } }];

  for (const event of [...malformed, ...valid]) {
    let aborts = 0;
    let subscriptions = 0;
    const intercept = t.mock.method(globalThis, 'fetch', async () => {
      subscriptions++;
      const events = [event, { type: 'session.idle', properties: { sessionID: 'original' } }];

      return new Response(events.map(value => `data: ${JSON.stringify(value)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } });
    });
    const client = createOpencodeClient({ baseUrl: 'http://synthetic.invalid', fetch: async (request: Request) => {
      aborts++;
      assert.equal(request.redirect, 'error');

      return json(true);
    } });
    const labels: string[] = [];
    const gate = nativeAbortBoundary(client, 'original', label => labels.push(label));

    await gate.abort();
    const subscription = await client.event.subscribe({ sseMaxRetryAttempts: 1, onSseError: () => gate.lost() });
    const iterator = subscription.stream[Symbol.asyncIterator]();

    for (let index = 0; index < 2; index++) {
      const decoded = await iterator.next();

      assert.equal(decoded.done, false);
      gate.event(decoded.value);
    }

    const permitted = valid.includes(event as typeof valid[number]);

    assert.equal(gate.observed(), permitted, JSON.stringify(event));
    assert.equal(labels.includes('native-events-lost'), !permitted);
    assert.equal(labels.includes('native-idle'), permitted);
    assert.equal(aborts, 1);
    assert.equal(subscriptions, 1);
    await iterator.return();
    gate.close();
    intercept.mock.restore();
  }
});

test('actual SDK SSE bypasses injected fetch; ordered idle, wrong session and loss fail closed', async t => {
  for (const mode of ['success', 'early', 'wrong', 'loss', 'end']) {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = 0;
    let eventRequests = 0;
    let abortRequests = 0;
    const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel() { cancelled++; } });
    const intercept = t.mock.method(globalThis, 'fetch', async (url: string) => {
      eventRequests++;
      assert.equal(new URL(url).pathname, '/event');

      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    });
    let respond!: () => void;
    const pending = new Promise<void>(resolve => { respond = resolve; });
    const client = createOpencodeClient({ baseUrl: 'http://synthetic.invalid', fetch: async (request: Request) => {
      abortRequests++;
      assert.equal(lifetime.signal.aborted, false, 'transaction cancellation must not kill observation lifetime');
      assert.equal(new URL(request.url).pathname, '/session/original/abort');
      await pending;

      return json(true);
    } });
    const labels: string[] = [];
    const gate = nativeAbortBoundary(client, 'original', label => labels.push(label));
    const lifetime = new AbortController();
    const subscription = await client.event.subscribe({ signal: lifetime.signal, sseMaxRetryAttempts: 1,
      onSseError: () => gate.lost() });
    const iterator = subscription.stream[Symbol.asyncIterator]();
    const next = iterator.next();
    const aborting = gate.abort();

    await assert.rejects(gate.abort(), /Single abort/);
    const sendIdle = (sessionID: string) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'session.idle', properties: { sessionID } })}\n\n`));

    if (mode === 'early') {
      sendIdle('original');
      const event = await next;

      gate.event(event.value);
    }

    respond();
    await aborting;

    if (mode === 'loss') controller.error(Error('synthetic event loss'));
    else if (mode === 'end') controller.close();
    else if (mode !== 'early') sendIdle(mode === 'wrong' ? 'replacement' : 'original');

    if (mode !== 'early') {
      const event = await next;

      if (event.done) gate.lost(); else gate.event(event.value);
    }

    assert.equal(gate.observed(), mode === 'success', mode);

    if (mode === 'success') {
      assert.deepEqual(labels, ['native-abort-request', 'native-abort-true', 'native-idle']);
      gate.lost();
      assert.equal(gate.observed(), false, 'later event loss invalidates the observation');
    }

    assert.equal(abortRequests, 1);
    assert.equal(eventRequests, 1, 'SSE fetch did not use configured fetch');

    if (mode === 'early') assert.ok(labels.includes('native-idle-before-response'));

    if (mode === 'wrong') assert.ok(labels.includes('native-session-conflict'));

    if (mode === 'loss' || mode === 'end') assert.ok(labels.includes('native-events-lost'));

    lifetime.abort();
    await iterator.return();
    gate.close();

    if (!['loss', 'end'].includes(mode)) assert.equal(cancelled, 1);

    intercept.mock.restore();
  }
});

test('SDK SSE default reconnect is real; a loss latch survives later idle and abort is not replayed', async t => {
  let attempts = 0;
  let sleeps = 0;
  let aborts = 0;
  const labels: string[] = [];
  const client = createOpencodeClient({ baseUrl: 'http://synthetic.invalid', fetch: async () => {
    aborts++;

    return json(true);
  } });
  const gate = nativeAbortBoundary(client, 'original', label => labels.push(label));

  t.mock.method(globalThis, 'fetch', async () => {
    attempts++;

    if (attempts === 1) throw Error('synthetic disconnect');

    return new Response(`data: ${JSON.stringify({ type: 'session.idle', properties: { sessionID: 'original' } })}\n\n`);
  });
  await gate.abort();
  const subscription = await client.event.subscribe({ onSseError: () => gate.lost(),
    sseSleepFn: async () => { sleeps++; } });

  for await (const event of subscription.stream) gate.event(event);
  assert.equal(attempts, 2);
  assert.equal(sleeps, 1);
  assert.equal(aborts, 1);
  assert.equal(gate.observed(), false);
  assert.ok(labels.includes('native-events-lost'));
  gate.close();
});
