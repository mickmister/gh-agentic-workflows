import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { implementHandler, newImplementProof } from './preview-varlock-implement.js';
import { implementPrompt, implementEnvelope } from '../agent-transport/preview-implement.js';
import { projectNativeResult } from './preview-varlock-native-result.js';

function reminderText(date = new Date().toISOString().slice(0, 10)) {
  return `<system-reminder>\nAs you answer the user's questions, you can use the following context:\n# currentDate\nToday's date is ${date}.\nIMPORTANT: this context may or may not be relevant to your tasks. You should not respond to this context unless it is highly relevant to your task.\n</system-reminder>`;
}

function first() {
  return { stream: true, tools: [{ name: 'mcp__preview__submit_implementation' }], messages: [{ role: 'user', content: [{ type: 'text', text: reminderText() }, { type: 'text', text: implementPrompt('/tmp/private-marker'), cache_control: { type: 'ephemeral' } }] }] };
}

function second() {
  return { stream: true, tools: first().tools, messages: [
    { role: 'user', content: [{ type: 'text', text: reminderText() }, { type: 'text', text: implementPrompt('/tmp/private-marker') }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_offline_implementation', name: 'mcp__preview__submit_implementation', input: implementEnvelope() }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_offline_implementation', content: [{ type: 'text', text: 'accepted pending successful turn' }], cache_control: { type: 'ephemeral' } }] },
  ] };
}

function setup(retained?: unknown[]) {
  const proof = newImplementProof();
  const handler = implementHandler(proof, 'synthetic', '/tmp/private-marker', undefined, retained);

  async function send(body: unknown, stream?: PassThrough) {
    const req = (stream ?? Readable.from([JSON.stringify(body)])) as IncomingMessage;

    req.method = 'POST'; req.url = '/v1/messages?beta=true'; req.headers = { 'x-api-key': 'synthetic' };
    let status = 0, output = '';

    await handler(req, { writeHead: (code: number) => { status = code; }, end: (value = '') => { output = value; } } as unknown as ServerResponse);

    return { status, output };
  }

  return { proof, send };
}

test('resumed submission requires exact retained history and prior successful reply on both requests', async () => {
  const retained = [
    { role: 'user', content: [{ type: 'text', text: 'controlled prior edit prompt' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/tmp/private-marker/value.cjs' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read', content: '0' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'edit', name: 'Edit', input: { old_string: '0', new_string: '1' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'success' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'PREVIEW_EDIT_OFFLINE_OK' }] },
  ];

  for (const variant of ['valid', 'missing', 'changed-read', 'changed-reply', 'duplicate-reminder', 'second-reminder', 'second-changed-history', 'second-lost', 'cached-second-prompt']) {
    const { proof, send } = setup(retained);
    const initial = first();

    // Parent-observed resume framing: six retained messages, then exactly one
    // cached text block. Build the request independently of receiver helpers.
    initial.messages = [...structuredClone(retained), { role: 'user', content: [
      { type: 'text', text: implementPrompt('/tmp/private-marker'), cache_control: { type: 'ephemeral' } },
    ] }] as any;

    if (variant === 'duplicate-reminder') initial.messages[6].content.unshift({ type: 'text', text: reminderText() });

    if (variant === 'missing') initial.messages.splice(0, retained.length);

    if (variant === 'changed-read') (initial.messages[2].content[0] as any).content = 'different';

    if (variant === 'changed-reply') (initial.messages[5].content[0] as any).text = 'different';

    const accepted = ['valid', 'second-lost', 'second-reminder', 'second-changed-history', 'cached-second-prompt'].includes(variant);

    assert.equal((await send(initial)).status, accepted ? 200 : 400);

    if (accepted) {
      const next = second();

      next.messages[0] = { role: 'user', content: [{ type: 'text', text: implementPrompt('/tmp/private-marker') }] };

      if (variant !== 'second-lost') next.messages = [...structuredClone(retained), ...next.messages] as any;

      if (variant === 'second-reminder') (next.messages[6].content as any[]).unshift({ type: 'text', text: reminderText() });

      if (variant === 'second-changed-history') (next.messages[0].content[0] as any).text += 'altered';

      if (variant === 'cached-second-prompt') (next.messages[6].content[0] as any).cache_control = { type: 'ephemeral' };

      assert.equal((await send(next)).status, variant === 'valid' ? 200 : 400);
    }

    assert.equal(proof.replySent, variant === 'valid');
  }
});

test('fresh submission cannot use resumed single-block framing, and resume requires six retained messages', async () => {
  const fresh = setup();
  const single = first();

  single.messages[0].content.shift();
  assert.equal((await fresh.send(single)).status, 400);
  assert.equal(fresh.proof.replySent, false);

  for (const retained of [[], [{ role: 'assistant', content: [{ type: 'text', text: 'PREVIEW_EDIT_OFFLINE_OK' }] }]]) {
    const resumed = setup(retained);
    const request = first();

    request.messages[0].content.shift();
    request.messages = [...retained, ...request.messages] as any;
    assert.equal((await resumed.send(request)).status, 400);
    assert.equal(resumed.proof.firstAccepted, false);
    assert.equal(resumed.proof.replySent, false);
  }
});

test('fixed implementation SSE and exact acknowledgement; safe projection excludes envelope and paths', async () => {
  const { proof, send } = setup();
  const response = await send(first());

  assert.equal(response.status, 200);
  const events = response.output.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));

  assert.deepEqual(JSON.parse(events.find(event => event.type === 'content_block_delta').delta.partial_json), implementEnvelope());
  assert.equal((await send(second())).status, 200);
  Object.assign(proof, { raw: '/tmp/private-marker', payload: implementEnvelope() });
  const safe = projectNativeResult({ version: '1.26.0', placeholder: 'unobserved', substitution: 'observed', childExecuted: true, observations: [], implementProof: proof });

  assert.deepEqual(safe.implementProof, { requests: 2, firstAccepted: true, acknowledgement: true, replySent: true, invalidated: false });
  assert.equal(JSON.stringify(safe).includes('private-marker'), false);
  assert.equal(JSON.stringify(safe).includes('operationId'), false);
  assert.equal((await send(second())).status, 400);
  assert.equal(proof.invalidated, true);
});

test('acknowledgement, binding, tools and prompt mismatches cannot recover', async () => {
  for (const mutate of [
    (body: any) => { body.messages[1].content[0].input.operationId = 'wrong'; },
    (body: any) => { body.messages[2].content[0].content[0].text = 'rejected'; },
    (body: any) => { body.messages[2].content[0].is_error = true; },
    (body: any) => { body.messages.pop(); },
    (body: any) => { body.messages[0].content[0].text += 'extra'; },
    (body: any) => { body.messages[0].content[0].text = reminderText('2000-01-01'); },
    (body: any) => { body.messages[0].content[1].text += 'extra'; },
    (body: any) => { body.messages[0].content[0].text = reminderText().replace('date is', 'date is  '); },
    (body: any) => { body.messages[0].content[0].cache_control = { type: 'ephemeral' }; },
    (body: any) => { body.messages[0].content[1].cache_control = { type: 'ephemeral' }; },
    (body: any) => { body.messages[0].content.shift(); },
    (body: any) => { body.tools.push({ name: 'Bash' }); },
  ]) {
    const { proof, send } = setup();

    await send(first());
    const body = second();

    mutate(body);
    assert.equal((await send(body)).status, 400);
    assert.equal((await send(second())).status, 400);
    assert.equal(proof.replySent, false);
  }
});

test('first request rejects missing, stale, altered reminders and nonexact envelope keys', async () => {
  for (const mutate of [
    (body: any) => { body.messages[0].content.shift(); },
    (body: any) => { body.messages[0].content[0].text = reminderText('2000-01-01'); },
    (body: any) => { body.messages[0].content[0].text += 'extra'; },
    (body: any) => { body.messages[0].content[0].text = reminderText().replace('IMPORTANT:', 'Important:'); },
    (body: any) => { body.messages[0].content[0].cache_control = { type: 'ephemeral' }; },
    (body: any) => { body.messages[0].content[0].type = 'image'; },
    (body: any) => { body.messages[0].content[0].extra = true; },
    (body: any) => { body.messages[0].extra = true; },
    (body: any) => { body.messages[0].content.push({ type: 'text', text: 'extra' }); },
    (body: any) => { body.messages[0].content.reverse(); },
    (body: any) => { body.messages[0].content[1].cache_control.extra = true; },
    (body: any) => { delete body.messages[0].content[1].cache_control; },
    (body: any) => { body.messages[0].content[1].text += 'extra'; },
  ]) {
    const { proof, send } = setup();
    const body = first();

    mutate(body);
    const response = await send(body);

    assert.equal(response.status, 400);
    assert.equal(response.output, '');
    assert.equal(proof.firstAccepted, false);
    assert.equal(proof.invalidated, true);
    assert.equal((await send(first())).status, 400);
    assert.equal((await send(second())).status, 400);
    assert.equal(proof.replySent, false);
  }
});

test('accepted reminder formatting is preserved byte-for-byte, never normalized in history', async () => {
  const varied = reminderText().replace(/\n/g, '\n\n').replace(/\.\nIMPORTANT/, '\nIMPORTANT') + '\n';

  for (const preserve of [true, false]) {
    const { proof, send } = setup();
    const initial = first();

    initial.messages[0].content[0].text = varied;
    assert.equal((await send(initial)).status, 200);
    const result = second();

    if (preserve) {
      const reminder = result.messages[0].content[0];

      assert.ok('text' in reminder);
      reminder.text = varied;
    }

    assert.equal((await send(result)).status, preserve ? 200 : 400);
    assert.equal(proof.replySent, preserve);
  }
});

test('overlapping implement requests fail in both completion orders', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const { proof, send } = setup();
    const streams = [new PassThrough(), new PassThrough()];
    const bodies = [first(), second()];
    const pending = streams.map(stream => send(null, stream));

    assert.equal(proof.invalidated, true);

    for (const index of order) {
      streams[index].end(JSON.stringify(bodies[index]));
      assert.equal((await pending[index]).status, 400);
    }

    assert.equal(proof.replySent, false);
    assert.equal((await send(first())).status, 400);
  }
});
