import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { nativeMessagesContract, nativeReminderContract } from './preview-varlock-native-contract.js';
import { fixturePrompt, messagesHandler, qualifiesMessages, type MessagesProof } from './preview-varlock-messages.js';
import { projectNativeResult } from './preview-varlock-native-result.js';

function envelope(date = new Date().toISOString().slice(0, 10)) {
  return { stream: true, tools: [] as unknown[], messages: [{ role: 'user', content: [
    { type: 'text', text: `<system-reminder>\nAs you answer the user's questions, you can use the following context:\n# currentDate\nToday's date is ${date}.\nIMPORTANT: this context may or may not be relevant to your tasks. You should not respond to this context unless it is highly relevant to your task.\n</system-reminder>` },
    { type: 'text', text: fixturePrompt, cache_control: { type: 'ephemeral' } },
  ] }] };
}

async function send(body: unknown, mode: 'native' | 'controlled', url: string, proof: MessagesProof = { received: false, authenticationMatches: false, requestAccepted: false, replySent: false }, method = 'POST', key = 'synthetic') {
  const req = Readable.from([JSON.stringify(body)]) as IncomingMessage;

  req.method = method; req.url = url; req.headers = { 'x-api-key': key };
  let status = 0;
  const res = { writeHead: (code: number) => { status = code; }, end: () => {} } as unknown as ServerResponse;

  await messagesHandler(proof, 'synthetic', mode)(req, res);

  return { status, proof };
}

test('shared reminder uses UTC day rather than local offset and requires exact block keys', () => {
  const now = new Date('2031-02-03T23:30:00-05:00');
  const reminder = envelope('2031-02-04').messages[0].content[0];

  assert.equal(nativeReminderContract(reminder, now), true);
  assert.equal(nativeMessagesContract(envelope('2031-02-04'), now), true);
  assert.equal(nativeReminderContract(envelope('2031-02-03').messages[0].content[0], now), false);
  assert.equal(nativeReminderContract({ ...reminder, cache_control: { type: 'ephemeral' } }, now), false);
  assert.equal(nativeReminderContract({ ...reminder, text: reminder.text + 'extra' }, now), false);
});

test('native pinned two-block envelope accepts only native URL/mode and streaming empty-tools contract', async () => {
  assert.equal(nativeMessagesContract(envelope()), true);
  const accepted = await send(envelope(), 'native', '/v1/messages?beta=true');

  assert.equal(accepted.status, 200);
  assert.equal(accepted.proof.requests?.[0].queryPresent, true);
  assert.equal(accepted.proof.requests?.[0].replySent, true);
  assert.equal(qualifiesMessages(accepted.proof, { summaryObserved: true, singleMatchedRequest: true }, 0, null, true), true);
  assert.equal((await send(envelope(), 'controlled', '/v1/messages?beta=true')).status, 400);
  assert.equal((await send(envelope(), 'controlled', '/v1/messages')).status, 400);
  const controlled = { messages: [{ role: 'user', content: fixturePrompt }], tools: [] };

  assert.equal((await send(controlled, 'controlled', '/v1/messages')).status, 200);
  assert.equal((await send(controlled, 'native', '/v1/messages?beta=true')).status, 400);
});

test('complete native projection never calls either controlled prompt shape exact', async () => {
  const cases: Array<{ content: unknown; expected: string }> = [
    { content: fixturePrompt, expected: 'other' },
    { content: [{ type: 'text', text: fixturePrompt }], expected: 'other' },
    { content: fixturePrompt + ' private-extra-marker', expected: 'additional-text' },
    { content: [{ type: 'text', text: fixturePrompt, privateMetadata: 'private-extra-marker' }], expected: 'block-metadata' },
  ];

  for (const { content, expected } of cases) {
    const body = { stream: true, tools: [], messages: [{ role: 'user', content }] };
    const rejected = await send(body, 'native', '/v1/messages?beta=true');
    const safe = projectNativeResult({ version: '1.26.0', placeholder: 'unobserved', substitution: 'blocked', childExecuted: true, observations: [], messagesProof: rejected.proof });
    const diagnostic = safe.messagesProof?.requests?.[0];

    assert.equal(rejected.status, 400);
    assert.equal(safe.messagesProof?.requestAccepted, false);
    assert.equal(diagnostic?.accepted, false);
    assert.notEqual(diagnostic?.prompt, 'exact');
    assert.equal(diagnostic?.prompt, expected);
    assert.equal(JSON.stringify(safe).includes(fixturePrompt), false);
    assert.equal(JSON.stringify(safe).includes('private-extra-marker'), false);
    assert.equal(JSON.stringify(safe).includes('privateMetadata'), false);
  }

  // The same controlled shapes still qualify for their own contract.
  for (const content of [fixturePrompt, [{ type: 'text', text: fixturePrompt }]]) {
    const controlled = await send({ stream: true, tools: [], messages: [{ role: 'user', content }] }, 'controlled', '/v1/messages');

    assert.equal(controlled.status, 200);
    assert.equal(controlled.proof.requests?.[0].prompt, 'exact');
  }

  const accepted = await send(envelope(), 'native', '/v1/messages?beta=true');
  const safe = projectNativeResult({ version: '1.26.0', placeholder: 'unobserved', substitution: 'observed', childExecuted: true, observations: [], messagesProof: accepted.proof });

  assert.equal(accepted.status, 200);
  assert.equal(safe.messagesProof?.requestAccepted, true);
  assert.equal(safe.messagesProof?.requests?.[0].accepted, true);
  assert.equal(safe.messagesProof?.requests?.[0].prompt, 'exact');
  assert.equal(JSON.stringify(safe).includes('system-reminder'), false);
  assert.equal(JSON.stringify(safe).includes(fixturePrompt), false);
});

test('native rejects query variants, auth/method mismatch and repeats irreversibly', async () => {
  for (const url of ['/v1/messages', '/v1/messages?beta=false', '/v1/messages?beta=true&x=private', '/v1/messages?beta=true&beta=true', '/v1/messages?beta=true#x']) {
    assert.equal((await send(envelope(), 'native', url)).status, 400);
  }

  assert.equal((await send(envelope(), 'native', '/v1/messages?beta=true', undefined, 'GET')).status, 400);
  assert.equal((await send(envelope(), 'native', '/v1/messages?beta=true', undefined, 'POST', 'wrong')).status, 400);

  for (const firstBody of [envelope(), { messages: [] }]) {
    const first = await send(firstBody, 'native', '/v1/messages?beta=true');
    const retry = await send(envelope(), 'native', '/v1/messages?beta=true', first.proof);

    assert.equal(retry.status, 400);
    assert.equal(first.proof.invalidated, true);
    assert.equal(qualifiesMessages(first.proof, { summaryObserved: true, singleMatchedRequest: true }, 0, null, true), false);
    const safe = projectNativeResult({ version: '1.26.0', placeholder: 'unobserved', substitution: 'blocked', childExecuted: true, observations: [], messagesProof: first.proof });

    assert.equal(JSON.stringify(safe).includes(fixturePrompt), false);
    assert.equal(JSON.stringify(safe).includes('system-reminder'), false);
    assert.equal(safe.messagesProof?.requests?.length, 2);
  }
});

test('native exact matching rejects stale dates, extra keys/content/tools and substitutions', () => {
  const now = new Date('2026-07-04T00:00:00Z');

  assert.equal(nativeMessagesContract(envelope('2026-07-04'), now), true);
  assert.equal(nativeMessagesContract(envelope('2026-07-03'), now), false);
  const mutations: Array<(body: ReturnType<typeof envelope>) => void> = [
    body => { body.stream = false; },
    body => { body.tools.push({ name: 'private' }); },
    body => { Object.assign(body, { tools: null }); },
    body => { delete (body as Partial<typeof body>).tools; },
    body => { Object.assign(body.messages[0], { extra: 'private' }); },
    body => { Object.assign(body.messages[0].content[0], { extra: 'private' }); },
    body => { Object.assign(body.messages[0].content[1], { extra: 'private' }); },
    body => { Object.assign(body.messages[0].content[1].cache_control!, { extra: 'private' }); },
    body => { body.messages[0].content[1].cache_control!.type = 'other'; },
    body => { body.messages[0].content[1].text += ' extra'; },
    body => { body.messages[0].content[0].text = body.messages[0].content[0].text.replace('2026-07-04', '2026-07-03') + '2026-07-04'; },
    body => { body.messages[0].content.push({ type: 'text', text: 'extra' }); },
    body => { body.messages.push(body.messages[0]); },
    body => { body.messages[0].content.reverse(); },
  ];

  for (const mutate of mutations) {
    const body = envelope('2026-07-04');

    mutate(body);
    assert.equal(nativeMessagesContract(body, now), false);
  }
});
