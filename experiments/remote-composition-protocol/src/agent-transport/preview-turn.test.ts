import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createToolBridgeCore } from '@tanstack/ai-sandbox';
import { PreviewSubmission, previewTool } from './preview.js';
import { request, Agent } from 'node:http';
import { connect } from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { previewTurnFixture, previewTurnEnvironment, previewTurnRun, previewTurnCommit, previewTurnResult } from './preview-turn-fixture.js';
import { verifyPreviewTurnHistory } from './preview-turn-parent.js';

const admission = { runId: previewTurnRun, operationId: JSON.stringify([previewTurnRun, 'reviewer', 0]), role: 'reviewer',
  sessionId: 'synthetic-session', tool: 'submit_review', candidate: previewTurnCommit };
const first = () => ({ model: 'synthetic', stream: true, tools: [{ type: 'function', function: { name: 'tanstack_submit_review' } }],
  messages: [{ role: 'user', content: [{ type: 'text', text: `Trusted admission: ${JSON.stringify(admission)}\nTask input: synthetic` }] }] });
const second = (content = '{"accepted":true}') => ({ model: 'synthetic', stream: true,
  messages: [{ role: 'tool', tool_call_id: 'call_preview_review', content }] });
const post = (url: string, body: unknown) => fetch(`${url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('fixed loopback fixture emits exact bound revise and requires typed tool acknowledgement', async () => {
  const events: string[] = [];
  const fixture = await previewTurnFixture(admission.sessionId, new AbortController().signal, stage => { events.push(stage); });

  try {
    const response = await post(fixture.url, first());

    assert.equal(response.status, 200);
    const frames = (await response.text()).split('\n\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    const call = frames[0].choices[0].delta.tool_calls[0];

    assert.equal(call.function.name, 'tanstack_submit_review');
    assert.deepEqual(JSON.parse(call.function.arguments), { ...admission, result: previewTurnResult });
    assert.throws(() => fixture.verify(), /incomplete/);
    const boundary = new PreviewSubmission({ ...admission, role: 'reviewer' }, { runId: previewTurnRun, cwd: '/synthetic', repo: '/synthetic', base: 'a'.repeat(40) });

    boundary.observe(admission.sessionId);
    const bridge = createToolBridgeCore([previewTool(boundary)], { threadId: 'synthetic', context: { run: { runId: admission.operationId } } });
    const acknowledgement = await bridge.callTool('submit_review', JSON.parse(call.function.arguments));

    assert.notEqual(acknowledgement.isError, true);
    const completion = await post(fixture.url, second(acknowledgement.content.map(part => part.text).join('')));

    assert.equal(completion.status, 200); assert.match(await completion.text(), /"finish_reason":"stop"/);
    fixture.verify();
    const receipt = fixture.finalize();

    assert.equal(fixture.finalize(), receipt);
    await receipt;
    assert.deepEqual(boundary.finish(admission.sessionId, true), previewTurnResult);
    assert.deepEqual(events, ['fixture-request', 'fixture-call', 'fixture-request', 'fixture-ack']);
  } finally { await fixture.close(); }
});

test('fixture fails closed for wrong binding, absent bridge, rejected ack and extra requests', async () => {
  for (const negative of ['session', 'candidate', 'tool', 'ack', 'extra']) {
    const fixture = await previewTurnFixture(admission.sessionId, new AbortController().signal, () => {});

    try {
      const request = first();

      if (negative === 'session' || negative === 'candidate') request.messages[0].content[0].text = `Trusted admission: ${JSON.stringify({ ...admission,
        [negative === 'session' ? 'sessionId' : 'candidate']: 'wrong' })}\n`;

      if (negative === 'tool') request.tools = [];

      const initial = await post(fixture.url, request);

 await initial.text();

      if (['session', 'candidate', 'tool'].includes(negative)) assert.equal(initial.status, 400);
      else {
        const ack = await post(fixture.url, second(negative === 'ack' ? '{"accepted":false}' : undefined));

 await ack.text();

        if (negative === 'ack') assert.equal(ack.status, 400);
        else { const extra = await post(fixture.url, second());

 assert.equal(extra.status, 400); await extra.text(); }
      }

      assert.throws(() => fixture.verify(), /incomplete/);
    } finally { await fixture.close(); }
  }
});

test('history requires original completed tool input and ack, never text-derived decisions', () => {
  const history = sdkHistory();

  verifyPreviewTurnHistory(history, admission.sessionId);
  assert.throws(() => verifyPreviewTurnHistory(history, 'replacement'));
  assert.throws(() => verifyPreviewTurnHistory([{ info: { role: 'assistant' }, parts: [{ type: 'text', text: 'revise' }] }], admission.sessionId));
  const changed = structuredClone(history);

 if ('state' in changed[1].parts[0]) changed[1].parts[0].state.status = 'error';

  assert.throws(() => verifyPreviewTurnHistory(changed, admission.sessionId));
  assert.throws(() => previewTurnEnvironment({}, 'https://example.com/v1'));
  const config = JSON.parse(previewTurnEnvironment({}, 'http://127.0.0.1:1234/v1').OPENCODE_CONFIG_CONTENT!);

  assert.deepEqual(config.permission, { '*': 'deny', tanstack_submit_review: 'allow' });
});

function sdkHistory() {
  const sessionID = admission.sessionId;

  return [{ info: { id: 'msg_user', role: 'user', sessionID, time: { created: 1 } },
    parts: [{ id: 'prt_user', sessionID, messageID: 'msg_user', type: 'text', text: 'synthetic task' }] },
  { info: { id: 'msg_assistant', role: 'assistant', sessionID, parentID: 'msg_user', time: { created: 2, completed: 3 },
    modelID: 'synthetic', providerID: 'fixture', mode: 'build', agent: 'build', path: { cwd: '/synthetic', root: '/synthetic' },
    cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, finish: 'tool-calls' },
    parts: [{ id: 'prt_tool', sessionID, messageID: 'msg_assistant', callID: 'call_preview_review', type: 'tool', tool: 'tanstack_submit_review',
      state: { status: 'completed', input: { ...admission, result: previewTurnResult }, output: '{"accepted":true}', title: 'submit_review', metadata: {}, time: { start: 2, end: 3 } } }] }];
}

test('final closed receipt catches late requests after provisional verification', async () => {
  const fixture = await previewTurnFixture(admission.sessionId, new AbortController().signal, () => {});

  try {
    await (await post(fixture.url, first())).text();
    await (await post(fixture.url, second())).text();
    fixture.verify();
    const late = await post(fixture.url, second());

    assert.equal(late.status, 400); await late.text();
    const receipt = fixture.finalize();

    assert.equal(receipt, fixture.finalize());
    await assert.rejects(receipt, /incomplete/);
    await assert.rejects(fixture.finalize(), /incomplete/);
  } finally { await fixture.close(); }
});

test('arrival reservation rejects overlaps and finalization destroys incomplete bodies without hangs', { timeout: 5000 }, async () => {
  for (const mode of ['overlap', 'incomplete', 'abort', 'late-incomplete']) {
    const controller = new AbortController();
    let arrived!: () => void;
    const arrival = new Promise<void>(yes => { arrived = yes; });
    const fixture = await previewTurnFixture(admission.sessionId, controller.signal, (stage, count) => { if (stage === 'fixture-request' && count === (mode === 'late-incomplete' ? 3 : 1)) arrived(); });

    if (mode === 'late-incomplete') {
      await (await post(fixture.url, first())).text();
      await (await post(fixture.url, second())).text();
      fixture.verify();
    }

    const partial = request(`${fixture.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '1000' } });
    const disconnected = new Promise<void>(yes => { partial.once('error', () => yes()); partial.once('close', () => yes()); });

    partial.on('response', response => response.resume());
    partial.write('{');

    try {
      await arrival;

      if (mode === 'overlap') { const overlap = await post(fixture.url, first());

 assert.equal(overlap.status, 400); await overlap.text(); }

      if (mode === 'abort') controller.abort();

      await assert.rejects(fixture.finalize(), /incomplete/);
      await disconnected;
      await assert.rejects(fixture.finalize(), /incomplete/);
    } finally { partial.destroy(); await fixture.close(); }
  }
});

test('terminal receipt rejects partial headers and expectation paths after valid exchange', { timeout: 5000 }, async () => {
  for (const mode of ['headers', 'expectation', 'continue']) {
    const fixture = await previewTurnFixture(admission.sessionId, new AbortController().signal, () => {});

    try {
      await (await post(fixture.url, first())).text();
      await (await post(fixture.url, second())).text();
      fixture.verify();

      if (mode === 'headers') {
        const url = new URL(fixture.url);
        const socket = connect(Number(url.port), '127.0.0.1');

        socket.on('error', () => {});
        await new Promise<void>(yes => socket.once('connect', yes));
        socket.write('POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Unfinished: ');
        // Let loopback delivery run; verify is itself the observable admission check.
        let observed = false;

        for (let i = 0; i < 100 && !observed; i++) {
          await new Promise<void>(yes => setImmediate(yes));

          try { fixture.verify(); } catch { observed = true; }
        }

        assert.equal(observed, true, 'partial headers must invalidate provisional evidence');
        await assert.rejects(fixture.finalize(), /incomplete/);
        socket.destroy();
      } else {
        const status = await new Promise<number | undefined>((yes, no) => {
          const req = request(`${fixture.url}/chat/completions`, { method: 'POST', headers: { Expect: mode === 'continue' ? '100-continue' : 'unsupported-preview', 'content-length': '0' } }, res => {
            res.resume(); res.once('end', () => yes(res.statusCode));
          });

          req.once('error', no); req.end();
        });

        assert.equal(status, 417);
        await assert.rejects(fixture.finalize(), /incomplete/);
      }

      await assert.rejects(fixture.finalize(), /incomplete/);
    } finally { await fixture.close(); }
  }
});

test('clean idle keepalive after both legitimate responses retains successful receipt', { timeout: 5000 }, async () => {
  const fixture = await previewTurnFixture(admission.sessionId, new AbortController().signal, () => {});
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const sockets = new Set<unknown>();

  try {
    for (const body of [first(), second()]) {
      const status = await new Promise<number | undefined>((yes, no) => {
        const req = request(`${fixture.url}/chat/completions`, { method: 'POST', agent, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(JSON.stringify(body)) } }, res => {
          res.resume(); res.once('end', () => yes(res.statusCode));
        });

        req.on('socket', socket => sockets.add(socket)); req.once('error', no); req.end(JSON.stringify(body));
      });

      assert.equal(status, 200);
    }

    assert.equal(sockets.size, 1);
    fixture.verify();
    const result = fixture.finalize();

 assert.equal(result, fixture.finalize()); await result;
    await fixture.close();
  } finally { agent.destroy(); await fixture.close(); }
});

test('exact boundaries reject coalesced trailing headers and allow split delimiters', { timeout: 5000 }, async () => {
  for (const trailing of [false, true]) {
    const fixture = await previewTurnFixture(admission.sessionId, new AbortController().signal, () => {});
    const socket = connect(Number(new URL(fixture.url).port), '127.0.0.1');

    socket.on('error', () => {});
    let received = ''; let wake: (() => void) | undefined;

    socket.on('data', chunk => { received += chunk.toString(); wake?.(); });

    const response = async () => {
      while (!received.includes('data: [DONE]') && !received.includes('400 Bad Request')) {
        await new Promise<void>(yes => { wake = yes; });
      }

      const value = received;

 received = '';

 return value;
    };

    try {
      await new Promise<void>(yes => socket.once('connect', yes));
      const header = (body: string) => `POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: keep-alive\r\n\r\n`;
      const one = JSON.stringify(first()); const two = JSON.stringify(second());

      // Split the first delimiter across writes without relying on packet boundaries.
      socket.write(header(one).slice(0, -1));
      await new Promise<void>(yes => setTimeout(yes, 10));
      socket.write('\n' + one);
      assert.match(await response(), /200 OK/);
      socket.write(header(two) + two + (trailing ? 'POST /v1/chat/completions HTTP/1.1\r\nHost: unfinished' : ''));
      const reply = await response();

      if (trailing) {
        assert.match(reply, /400 Bad Request/);
        assert.throws(() => fixture.verify(), /incomplete/);
        const receipt = fixture.finalize();

 assert.equal(receipt, fixture.finalize());
        await assert.rejects(receipt, /incomplete/);
        await assert.rejects(fixture.finalize(), /incomplete/);
      } else {
        assert.match(reply, /200 OK/); fixture.verify(); await fixture.finalize();
      }
    } finally { socket.destroy(); await fixture.close(); }
  }
});

test('persisted tool provenance rejects every contradictory SDK identity', () => {
  verifyPreviewTurnHistory(sdkHistory(), admission.sessionId);

  for (const mutation of ['session', 'message', 'call', 'user', 'missing-message', 'missing-part', 'duplicate-message']) {
    const history = sdkHistory();
    const assistant = history[1]; const part = assistant.parts[0];

    if (mutation === 'session') part.sessionID = 'replacement';

    if (mutation === 'message') part.messageID = 'unrelated';

    if (mutation === 'call' && 'callID' in part) part.callID = 'unrelated';

    if (mutation === 'user') assistant.info.role = 'user';

    if (mutation === 'missing-message') assistant.info.id = '';

    if (mutation === 'missing-part') part.id = '';

    if (mutation === 'duplicate-message') history.push(structuredClone(assistant));

    assert.throws(() => verifyPreviewTurnHistory(history, admission.sessionId), mutation);
  }
});

test('separate turn entry refuses missing parent admission with bounded diagnostics', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./preview-turn-parent.ts', import.meta.url))],
    { env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';

  child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
  const result = await new Promise<{ code: number | null; signal: string | null }>((yes, no) => {
    child.once('error', no); child.once('close', (code, signal) => yes({ code, signal }));
  });

  assert.ok(result.code === 1 && result.signal === null && stdout === '' && stderr === 'preview-turn:failed\n', 'unexpected direct-entry result');
});
