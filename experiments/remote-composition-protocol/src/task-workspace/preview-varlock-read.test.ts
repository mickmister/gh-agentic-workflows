import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { newReadProof, readHandler, qualifiesRead, readPrompt } from './preview-varlock-read.js';
import { projectNativeResult } from './preview-varlock-native-result.js';

function first() {
  return { stream: true, tools: [{ name: 'Read', description: 'synthetic test', input_schema: { type: 'object' } }], messages: [{ role: 'user', content: [
    { type: 'text', text: `<system-reminder>\nAs you answer the user's questions, you can use the following context:\n# currentDate\nToday's date is ${new Date().toISOString().slice(0, 10)}.\nIMPORTANT: this context may or may not be relevant to your tasks. You should not respond to this context unless it is highly relevant to your task.\n</system-reminder>` },
    { type: 'text', text: readPrompt, cache_control: { type: 'ephemeral' } },
  ] }] };
}

const summary = 'Proxy session test summary: req=2 matched=2 blocked=0';

function setup() {
  const proof = newReadProof();
  const handler = readHandler(proof, 'synthetic', '/disposable/private-marker/preview-read.txt');

  async function send(input: unknown) {
    const req = Readable.from([JSON.stringify(input)]) as IncomingMessage;

    req.method = 'POST'; req.url = '/v1/messages?beta=true'; req.headers = { 'x-api-key': 'synthetic' };
    let status = 0, output = '';
    const res = { writeHead: (code: number) => { status = code; }, end: (body = '') => { output = body; } } as unknown as ServerResponse;

    await handler(req, res);

    return { status, output };
  }

  return { proof, send };
}

function second() {
  return { ...first(), messages: [
    { role: 'user', content: [{ type: 'text', text: first().messages[0].content[0].text }, { type: 'text', text: readPrompt }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_preview_read_once', name: 'Read', input: { file_path: '/disposable/private-marker/preview-read.txt' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_preview_read_once', content: '1\tPREVIEW_READ_SYNTHETIC_ONLY', cache_control: { type: 'ephemeral' } }] },
  ] };
}

test('Read canary emits one fixed Read then validates ordered result and only qualifies two matches', async () => {
  const { proof, send } = setup();
  const response = await send(first());

  assert.equal(response.status, 200);
  const events = response.output.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));

  assert.deepEqual(events.find(event => event.type === 'content_block_start').content_block,
    { type: 'tool_use', id: 'toolu_preview_read_once', name: 'Read', input: {} });
  assert.deepEqual(JSON.parse(events.find(event => event.type === 'content_block_delta').delta.partial_json),
    { file_path: '/disposable/private-marker/preview-read.txt' });
  assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
  const reply = await send(second());

  assert.equal(reply.status, 200);
  assert.equal(reply.output.includes('PREVIEW_OFFLINE_OK'), true);
  assert.equal(qualifiesRead(proof, summary, 0, null, true), true);

  for (const log of ['', summary + '\n' + summary, summary.replace('matched=2', 'matched=1'), summary.replace('blocked=0', 'blocked=1')]) {
    assert.equal(qualifiesRead(proof, log, 0, null, true), false);
  }

  assert.equal(qualifiesRead(proof, summary, 1, null, true), false);
  assert.equal(qualifiesRead(proof, summary, 0, null, false), false);
  Object.assign(proof, { raw: '/disposable/private-marker', payload: first() });
  const safe = projectNativeResult({ version: '1.26.0', placeholder: 'unobserved', substitution: 'observed', childExecuted: true, observations: [], readProof: proof });

  assert.equal(JSON.stringify(safe).includes('private-marker'), false);
  assert.equal(JSON.stringify(safe).includes(readPrompt), false);
  assert.equal(safe.readProof?.requests, 2);
  assert.equal(safe.readProof?.secondRequest?.firstExact, true);
  assert.equal(safe.readProof?.secondRequest?.resultExact, true);
  assert.equal(safe.readProof?.secondRequest?.exactNumberedText, true);
  assert.equal(safe.readProof?.secondRequest?.firstCacheChanged, true);
  assert.equal(safe.readProof?.secondRequest?.firstOriginalExact, false);
  assert.equal(safe.readProof?.invalidated, false);
  assert.equal((await send(second())).status, 400);
  assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
});

test('second-request diagnostics distinguish cache movement and fixed formatting without accepting them', async () => {
  const { proof, send } = setup();

  await send(first());
  const body = second() as any;

  delete body.messages[0].content[1].cache_control;
  body.messages[2].content[0].cache_control = { type: 'ephemeral' };
  body.messages[2].content[0].content = '1\tPREVIEW_READ_SYNTHETIC_ONLY\n<system-reminder>private-output-marker</system-reminder>';
  assert.equal((await send(body)).status, 400);
  const diagnostic = proof.secondRequest!;

  assert.equal(diagnostic.orderedArrival, true);
  assert.equal(diagnostic.firstExact, true);
  assert.equal(diagnostic.firstOriginalExact, false);
  assert.equal(diagnostic.firstCacheChanged, true);
  assert.equal(diagnostic.assistantExact, true);
  assert.equal(diagnostic.ephemeralCache, true);
  assert.equal(diagnostic.resultIdMatches, true);
  assert.equal(diagnostic.errorAbsent, true);
  assert.equal(diagnostic.numberedLinePresent, true);
  assert.equal(diagnostic.endsSystemReminder, true);
  assert.equal(diagnostic.exactNumberedText, false);
  assert.equal(diagnostic.resultExact, false);
  Object.assign(diagnostic, { raw: body, extra: 'private-output-marker', textString: 'private-output-marker' });
  const safe = projectNativeResult({ version: '1.26.0', placeholder: 'unobserved', substitution: 'blocked', childExecuted: true, observations: [], readProof: proof });

  assert.equal(safe.readProof?.secondRequest?.textString, false);
  assert.equal(Object.values(safe.readProof!.secondRequest!).every(value => typeof value === 'boolean'), true);

  for (const forbidden of ['private-output-marker', '/disposable/', 'PREVIEW_READ_SYNTHETIC_ONLY', readPrompt, 'cache_control']) {
    assert.equal(JSON.stringify(safe).includes(forbidden), false);
  }

  const snapshot = JSON.stringify(proof.secondRequest);

  assert.equal((await send(second())).status, 400);
  assert.equal(JSON.stringify(proof.secondRequest), snapshot);
  assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
});

test('format and history indicators do not confuse arbitrary suffixes or content changes with exact matches', async () => {
  const cases = [
    { text: 'PREVIEW_READ_SYNTHETIC_ONLY', bare: true, prefix: false, newline: false, suffix: false },
    { text: '1\tPREVIEW_READ_SYNTHETIC_ONLY\n', bare: false, prefix: true, newline: true, suffix: false },
    { text: 'private-prefix PREVIEW_READ_SYNTHETIC_ONLY private-suffix', bare: false, prefix: false, newline: false, suffix: false },
  ];

  for (const item of cases) {
    const { proof, send } = setup();

    await send(first());
    const body = second() as any;

    body.messages[0].content[1].text += ' extra';
    body.messages[2].content[0].content = item.text;
    body.messages[2].content[0].is_error = false;
    assert.equal((await send(body)).status, 400);
    assert.equal(proof.secondRequest?.firstExact, false);
    assert.equal(proof.secondRequest?.firstCacheChanged, false);
    assert.equal(proof.secondRequest?.bareMarkerText, item.bare);
    assert.equal(proof.secondRequest?.numberedPrefix, item.prefix);
    assert.equal(proof.secondRequest?.trailingNewline, item.newline);
    assert.equal(proof.secondRequest?.endsSystemReminder, item.suffix);
    assert.equal(proof.secondRequest?.errorAbsent, false);
    assert.equal(proof.secondRequest?.errorFalse, true);
    assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
  }
});

test('only demonstrated cache placement and tab result qualify; old hypothesis and metadata variants fail', async () => {
  const mutations: Array<(body: any) => void> = [
    body => { body.messages[2].content[0].content = '     1→PREVIEW_READ_SYNTHETIC_ONLY'; },
    body => { body.messages[2].content[0].content += '\n'; },
    body => { body.messages[2].content[0].content = '1 PREVIEW_READ_SYNTHETIC_ONLY'; },
    body => { body.messages[0].content[1].cache_control = { type: 'ephemeral' }; },
    body => { body.messages[0].content[0].cache_control = { type: 'ephemeral' }; },
    body => { delete body.messages[2].content[0].cache_control; },
    body => { body.messages[2].cache_control = { type: 'ephemeral' }; },
    body => { body.messages[2].content[0].cache_control.extra = true; },
    body => { body.messages[2].content[0].extra = true; },
    body => { body.messages[2].content[0].is_error = false; },
    body => { body.messages[0].content[1].text += ' extra'; },
    body => { body.messages[0].content[0].text += ' extra'; },
  ];

  for (const mutate of mutations) {
    const { proof, send } = setup();
    const initial = first();
    const snapshot = JSON.stringify(initial);

    assert.equal((await send(initial)).status, 200);
    const body = second() as any;

    mutate(body);
    assert.equal((await send(body)).status, 400);
    assert.equal(JSON.stringify(initial), snapshot);
    assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
    assert.equal((await send(second())).status, 400);
  }
});

test('missing result and wrong tool ID produce negative exact-result diagnostics', async () => {
  for (const content of [[], [{ type: 'tool_result', tool_use_id: 'wrong', content: 'private-marker' }]]) {
    const { proof, send } = setup();

    await send(first());
    const body = second() as any;

    body.messages[2].content = content;
    assert.equal((await send(body)).status, 400);
    assert.equal(proof.secondRequest?.resultExact, false);
    assert.equal(proof.secondRequest?.resultIdMatches, false);
    assert.equal(proof.secondRequest?.markerPresent, false);
    assert.equal(proof.secondRequest?.oneResultBlock, content.length === 1);
  }
});

test('overlapping arrivals invalidate permanently in both body completion orders', async () => {
  for (const completionOrder of [[0, 1], [1, 0]]) {
    const proof = newReadProof();
    const handler = readHandler(proof, 'synthetic', '/disposable/private-marker/preview-read.txt');
    const statuses: number[] = [];
    const outputs: string[] = [];
    const streams = [new PassThrough(), new PassThrough()];
    const pending = streams.map(stream => {
      const req = stream as unknown as IncomingMessage;

      req.method = 'POST'; req.url = '/v1/messages?beta=true'; req.headers = { 'x-api-key': 'synthetic' };
      const res = { writeHead: (code: number) => { statuses.push(code); }, end: (body = '') => { outputs.push(body); } } as unknown as ServerResponse;

      return handler(req, res);
    });

    // Both handlers have arrived and reserved state; neither body has completed.
    assert.equal(proof.requests, 2);
    assert.equal(proof.invalidated, true);
    assert.equal(statuses.length, 0);
    const bodies = [first(), second()];

    for (const index of completionOrder) {
      streams[index].end(JSON.stringify(bodies[index]));
      await pending[index];
      assert.equal(proof.invalidated, true);
      assert.equal(proof.firstAccepted, false);
      assert.equal(proof.resultMatches, false);
      assert.equal(proof.replySent, false);
      assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
    }

    assert.deepEqual(statuses, [400, 400]);
    assert.equal(outputs.every(output => output === ''), true);

    // A fresh valid first request or a forged valid result cannot repair this run.
    for (const body of [first(), second()]) {
      const req = Readable.from([JSON.stringify(body)]) as IncomingMessage;

      req.method = 'POST'; req.url = '/v1/messages?beta=true'; req.headers = { 'x-api-key': 'synthetic' };
      let status = 0;

      await handler(req, { writeHead: (code: number) => { status = code; }, end: () => {} } as unknown as ServerResponse);
      assert.equal(status, 400);
      assert.equal(proof.invalidated, true);
      assert.equal(proof.replySent, false);
      assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
    }

    const safe = projectNativeResult({ version: '1.26.0', placeholder: 'unobserved', substitution: 'blocked', childExecuted: true, observations: [], readProof: proof });

    assert.equal(safe.readProof?.invalidated, true);
    assert.equal(safe.readProof?.replySent, false);
    assert.equal(safe.readProof?.secondRequest?.orderedArrival, false);
    assert.equal(safe.readProof?.secondRequest?.parsed, true);
  }
});

test('Read first stage rejects controlled no-tool shape, extra tools and modified prompt', async () => {
  for (const mutate of [
    (body: any) => { body.tools = []; },
    (body: any) => { body.tools[0].name = 'Bash'; },
    (body: any) => { body.tools.push({ name: 'Read' }); },
    (body: any) => { body.messages[0].content[1].text += ' extra'; },
    (body: any) => { body.messages[0].content[0].extra = true; },
  ]) {
    const { proof, send } = setup();
    const body = first();

    mutate(body);
    assert.equal((await send(body)).status, 400);
    assert.equal((await send(first())).status, 400);
    assert.equal(proof.firstAccepted, false);
    assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
  }
});

test('Read rejects missing, altered, mismatched and reordered results irreversibly', async () => {
  const mutations: Array<(body: any) => void> = [
    body => { body.messages.pop(); },
    body => { body.messages[2].content[0].tool_use_id = 'wrong'; },
    body => { body.messages[2].content[0].content += ' extra'; },
    body => { body.messages[2].content[0].is_error = true; },
    body => { body.messages[1].content[0].name = 'Bash'; },
    body => { body.messages[1].content[0].input.file_path = '/other'; },
    body => { body.messages.reverse(); },
    body => { body.tools.push({ name: 'Bash' }); },
  ];

  for (const mutate of mutations) {
    const { proof, send } = setup();

    assert.equal((await send(first())).status, 200);
    const body = second();

    mutate(body);
    assert.equal((await send(body)).status, 400);
    assert.equal((await send(second())).status, 400);
    assert.equal(proof.invalidated, true);
    assert.equal(qualifiesRead(proof, summary, 0, null, true), false);
  }

  const { proof, send } = setup();

  assert.equal((await send(second())).status, 400);
  assert.equal((await send(first())).status, 400);
  assert.equal(proof.invalidated, true);
});
