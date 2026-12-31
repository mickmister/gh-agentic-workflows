import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fixturePrompt, fixtureReply, messagesHandler, proxyProof, qualifiesMessages, type MessagesProof } from './preview-varlock-messages.js';

async function exercise(options: { tools?: unknown; messages?: unknown; stream?: boolean; key?: string; path?: string },
  proof: MessagesProof = { received: false, authenticationMatches: false, requestAccepted: false, replySent: false }) {
  const request = Readable.from([JSON.stringify({ messages: options.messages ?? [{ role: 'user', content: fixturePrompt }], tools: options.tools, stream: options.stream })]) as IncomingMessage;

  request.method = 'POST';
  request.url = options.path ?? '/v1/messages';
  request.headers = { 'x-api-key': options.key ?? 'synthetic-key' };
  let status = 0;
  let payload = '';
  const response = { writeHead: (code: number) => { status = code; }, end: (body?: string) => { payload = body ?? ''; } } as unknown as ServerResponse;

  await messagesHandler(proof, 'synthetic-key')(request, response);

  return { proof, status, payload };
}

test('receiver and fixed reply cannot qualify without exactly one successful proxy match', async () => {
  const { proof } = await exercise({});
  const good = 'Proxy session synthetic summary: req=1 matched=1 blocked=0\n';

  assert.equal(qualifiesMessages(proof, proxyProof(good), 0, null, true), true);

  for (const diagnostics of ['', 'Proxy session synthetic summary: req=0 matched=0 blocked=0\n',
    'Proxy session synthetic summary: req=1 matched=0 blocked=1\n',
    'Proxy session synthetic summary: req=2 matched=1 blocked=1\n', good + good]) {
    assert.equal(qualifiesMessages(proof, proxyProof(diagnostics), 0, null, true), false);
  }

  assert.equal(qualifiesMessages(proof, proxyProof(good), 1, null, true), false);
  assert.equal(qualifiesMessages(proof, proxyProof(good), 0, 'SIGTERM', true), false);
  assert.equal(qualifiesMessages(proof, proxyProof(good), 0, null, false), false);
});

test('fixed prompt accepts a single exact text block, not extra messages or text', async () => {
  assert.equal((await exercise({ messages: [{ role: 'user', content: [{ type: 'text', text: fixturePrompt }] }] })).status, 200);

  for (const messages of [
    [{ role: 'user', content: fixturePrompt + ' extra' }],
    [{ role: 'user', content: fixturePrompt }, { role: 'user', content: 'extra' }],
    [{ role: 'user', content: [{ type: 'text', text: fixturePrompt }, { type: 'text', text: 'extra' }] }],
  ]) assert.equal((await exercise({ messages })).status, 400);
});

test('malformed tools never count as absent tools', async () => {
  for (const tools of [null, false, 0, '', {}, { length: 0 }]) assert.equal((await exercise({ tools })).status, 400);

  assert.equal((await exercise({ tools: [] })).status, 200);
});

test('additional requests permanently invalidate successful or rejected sequences', async () => {
  for (const firstOptions of [{}, { key: 'wrong' }]) {
    const first = await exercise(firstOptions);
    const second = await exercise(firstOptions.key ? {} : { path: '/unexpected' }, first.proof);
    const third = await exercise({}, first.proof);

    assert.equal(second.status, 400);
    assert.equal(third.status, 400);
    assert.equal(first.proof.invalidated, true);
    assert.equal(first.proof.replySent, false);
    assert.equal(qualifiesMessages(first.proof, proxyProof('Proxy session synthetic summary: req=1 matched=1 blocked=0'), 0, null, true), false);
  }
});

test('streaming Messages fixture follows text event lifecycle without a tool request', async () => {
  const result = await exercise({ stream: true });

  assert.equal(result.status, 200);
  const frames = result.payload.trim().split('\n\n').map(frame => JSON.parse(frame.split('\ndata: ')[1]));

  assert.deepEqual(frames.map(frame => frame.type), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.equal(frames[2].delta.text, fixtureReply);
  assert.equal(frames[4].delta.stop_reason, 'end_turn');
  assert.equal(result.payload.includes('tool_use'), false);
});

for (const [name, options] of Object.entries({ tools: { tools: [{ name: 'Bash' }] }, authentication: { key: 'placeholder-not-substituted' }, path: { path: '/unexpected' } })) {
  test(`fixture rejects ${name} mismatch rather than returning a successful reply`, async () => {
    const result = await exercise(options);

    assert.equal(result.status, 400);
    assert.equal(result.proof.replySent, false);
    assert.equal(result.payload, '');
  });
}
