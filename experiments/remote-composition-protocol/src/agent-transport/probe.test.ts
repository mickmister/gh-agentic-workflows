import assert from 'node:assert/strict';
import test from 'node:test';
import type { AcpJsonRpcStream, AcpSessionTransport } from '@tanstack/ai-acp';
import { openProbe, ProbeError } from './probe.ts';
import type { ProbeDiagnostic } from './diagnostics.js';

type Message = AcpJsonRpcStream['writable'] extends WritableStream<infer T> ? T : never;

function fixture(options: { hang?: boolean; hangInit?: boolean; initFlood?: boolean; handshakeFlood?: boolean; version?: number; overflow?: boolean; fail?: boolean; auth?: boolean; response?: string; stop?: string } = {}) {
  const outbound = new TransformStream<Message, Message>();
  const inbound = new TransformStream<Message, Message>();
  const writer = inbound.writable.getWriter();
  const requests: Array<{ method: string; params?: unknown }> = [];
  let disposed = 0;
  let promptSeen!: () => void;
  const seen = new Promise<void>((resolve) => { promptSeen = resolve; });
  const send = (value: unknown) => writer.write(value as Message);
  const update = () => send({ jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'fixture-only', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture' } },
  } });
  const task = (async () => {
    const reader = outbound.readable.getReader();

    while (true) {
      const next = await reader.read();

      if (next.done) break;

      const request = next.value as { id?: string | number; method: string; params?: unknown };

      requests.push(request);

      if (request.method === 'initialize') {
        if (options.hangInit) continue;

        if (options.handshakeFlood) {
          for (let i = 0; i < 3; i++) await update();

          continue;
        }

        await send({ jsonrpc: '2.0', id: request.id, result: {
          protocolVersion: options.version ?? 1,
          agentCapabilities: {}, authMethods: [],
        } });
      } else if (request.method === 'session/new') {
        if (options.initFlood) {
          for (let i = 0; i < 3; i++) await update();

          continue;
        }

        await send({ jsonrpc: '2.0', id: request.id, result: { sessionId: 'fixture-only' } });
      } else if (request.method === 'session/prompt') {
        promptSeen();

        if (options.hang) continue;

        if (options.fail || options.auth) {
          await send({ jsonrpc: '2.0', id: request.id, error: { code: options.auth ? -32000 : -32603, message: 'SECRET_PROVIDER_TEXT' } });

          continue;
        }

        if (options.response !== undefined) {
          for (const text of [options.response.slice(0, 3), options.response.slice(3)]) {
            await send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fixture-only',
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
          }
        }

        const count = options.response !== undefined ? 0 : options.overflow ? 4 : 1;

        for (let i = 0; i < count; i++) {
          await send({ jsonrpc: '2.0', method: 'session/update', params: {
            sessionId: 'fixture-only',
            update: { sessionUpdate: 'tool_call', toolCallId: String(i), title: 'SECRET_TOOL_TITLE', status: 'pending' },
          } });
        }

        await send({ jsonrpc: '2.0', id: request.id, result: { stopReason: options.stop ?? 'end_turn' } });
      }
    }
  })();

  void task.catch(() => undefined);
  const transport: AcpSessionTransport = {
    kind: 'stream',
    stream: { readable: inbound.readable, writable: outbound.writable },
    dispose: async () => {
      disposed++;
      void writer.close().catch(() => undefined);
    },
  };

  return { transport, requests, seen, update, disposed: () => disposed };
}

const isCode = (code: string) => (error: unknown) => error instanceof ProbeError && error.code === code;

test('controlled smoke requires exact streamed answer and end_turn, not resolved cancellation or textual failure', async () => {
  for (const [response, stop, accepted] of [['PROBE_OK', 'end_turn', true], ['PROBE_OK', 'cancelled', false],
    ['SECRET_TEXTUAL_FAILURE', 'end_turn', false], ['', 'end_turn', false]] as const) {
    const events: ProbeDiagnostic[] = [];
    const remote = fixture({ response, stop });
    const probe = await openProbe({ transport: remote.transport, cwd: '/tmp', expectedResponse: 'PROBE_OK', diagnostic: event => events.push(event) });

    if (accepted) await probe.prompt('controlled');
    else await assert.rejects(probe.prompt('controlled'), error => error instanceof ProbeError && error.failure === 'response-unverified');

    await probe.dispose();
    assert.equal(events.some(event => event.stage === 'prompt-completed'), accepted);
    assert.ok(!/SECRET_TEXTUAL_FAILURE|PROBE_OK|controlled/.test(JSON.stringify(events)));
  }
});

test('actual ACP errors differ from local deadlines without exposing SDK text', async () => {
  for (const kind of ['auth', 'fail', 'hang', 'hangInit'] as const) {
    const events: ProbeDiagnostic[] = [];
    const remote = fixture({ [kind]: true });

    const work = async () => {
      const probe = await openProbe({ transport: remote.transport, cwd: '/tmp', deadlineMs: 100,
        diagnostic: event => events.push(event) });

      await probe.prompt('SECRET_PROMPT');
    };

    await assert.rejects(work());
    const failure = events.find(event => event.failure)?.failure;

    assert.equal(failure, kind === 'auth' ? 'auth-rejected' : kind === 'fail' ? 'unknown' : 'probe-deadline');
    assert.ok(!/SECRET|fixture-only/.test(JSON.stringify(events)));
  }
});

test('Claude-compatible ACP stage diagnostics exclude provider errors and tool titles', async () => {
  const events: ProbeDiagnostic[] = [];
  const healthy = fixture();
  const probe = await openProbe({ transport: healthy.transport, cwd: '/tmp', diagnostic: event => events.push(event) });

  await probe.prompt('PRIVATE_PROMPT');
  await probe.dispose();
  assert.ok(events.some(event => event.stage === 'tool-observed' && event.tool === 'unknown'));
  assert.deepEqual(events.map(event => event.stage), ['session-start', 'session-ready', 'prompt-start', 'tool-observed', 'prompt-completed', 'dispose']);
  const failed = fixture({ fail: true });
  const failureProbe = await openProbe({ transport: failed.transport, cwd: '/tmp', diagnostic: event => events.push(event) });

  await assert.rejects(failureProbe.prompt('PRIVATE_PROMPT'));
  const evidence = JSON.stringify(events);

  assert.ok(evidence.includes('prompt-failed'));
  assert.ok(!/PRIVATE_PROMPT|SECRET_TOOL_TITLE|SECRET_PROVIDER_TEXT|fixture-only/.test(evidence));
});

test('real TanStack client handshakes, sends prompt/cancel; tool update is only an observation', async () => {
  const f = fixture();
  const probe = await openProbe({ transport: f.transport, cwd: '/fixture' });
  const result = await probe.prompt('fixture text');

  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.toolCalls, 1);
  await probe.cancel();
  await probe.dispose();
  await probe.dispose();
  assert.equal(f.disposed(), 1);
  assert.deepEqual(f.requests.map((r) => r.method), ['initialize', 'session/new', 'session/prompt', 'session/cancel']);
  assert.deepEqual(f.requests[0]?.params, {
    protocolVersion: 1,
    clientInfo: { name: '@tanstack/ai-acp', title: 'TanStack AI', version: '0.1.0' },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
  });
  assert.deepEqual(f.requests[1]?.params, { cwd: '/fixture', mcpServers: [] });
  await assert.rejects(probe.prompt('later'), isCode('closed'));
});

test('bounded stuck turn rejects concurrency, times out, tears down once', async () => {
  const f = fixture({ hang: true });
  const probe = await openProbe({ transport: f.transport, cwd: '/fixture', deadlineMs: 80 });
  const turn = probe.prompt('fixture');
  const rejected = assert.rejects(turn, isCode('deadline'));

  await f.seen;
  await assert.rejects(probe.prompt('concurrent'), isCode('busy'));
  await rejected;
  assert.equal(f.disposed(), 1);
  await assert.rejects(probe.prompt('late'), isCode('closed'));
});

test('unsupported negotiated version fails closed before session/new', async () => {
  const f = fixture({ version: 999 });

  await assert.rejects(openProbe({ transport: f.transport, cwd: '/fixture' }), isCode('transport'));
  assert.equal(f.disposed(), 1);
  assert.deepEqual(f.requests.map((r) => r.method), ['initialize']);
});

test('update flood stops turn rather than retaining payloads', async () => {
  const f = fixture({ overflow: true });
  const probe = await openProbe({ transport: f.transport, cwd: '/fixture', maxUpdates: 1 });

  await assert.rejects(probe.prompt('fixture'), isCode('update-limit'));
  assert.equal(f.disposed(), 1);
});

test('provider errors are redacted and failed transport is closed', async () => {
  const f = fixture({ fail: true });
  const probe = await openProbe({ transport: f.transport, cwd: '/fixture' });

  await assert.rejects(probe.prompt('fixture'), (error: unknown) => {
    assert.ok(error instanceof ProbeError);
    assert.equal(error.message, 'Agent transport probe: transport');
    assert.equal(error.cause, undefined);

    return true;
  });
  assert.equal(f.disposed(), 1);
});

test('initialization deadline tears down before any session is created', async () => {
  const f = fixture({ hangInit: true });

  await assert.rejects(openProbe({ transport: f.transport, cwd: '/fixture', deadlineMs: 40 }), isCode('deadline'));
  assert.equal(f.disposed(), 1);
  assert.deepEqual(f.requests.map((r) => r.method), ['initialize']);
});

test('cleanup has its own deadline and never retries an uncertain teardown', async () => {
  const f = fixture();
  let attempts = 0;
  const transport: AcpSessionTransport = {
    ...f.transport,
    dispose: () => {
      attempts++;

      return new Promise<void>(() => undefined);
    },
  };
  const probe = await openProbe({ transport, cwd: '/fixture', cleanupMs: 30 });

  await assert.rejects(probe.dispose(), isCode('deadline'));
  await assert.rejects(probe.dispose(), isCode('deadline'));
  assert.equal(attempts, 1);
  await assert.rejects(probe.prompt('late'), isCode('closed'));
});

test('invalid bounds fail before protocol I/O', async () => {
  const f = fixture();

  await assert.rejects(openProbe({ transport: f.transport, cwd: '/fixture', deadlineMs: 0 }), RangeError);
  assert.equal(f.requests.length, 0);
});


test('initialization overflow tears down without waiting for newSession response', async () => {
  const f = fixture({ initFlood: true });

  await assert.rejects(openProbe({ transport: f.transport, cwd: '/fixture', maxUpdates: 1 }), isCode('update-limit'));
  assert.equal(f.disposed(), 1);
});

test('initialize handshake overflow tears down before handshake response', async () => {
  const f = fixture({ handshakeFlood: true });

  await assert.rejects(openProbe({ transport: f.transport, cwd: '/fixture', maxUpdates: 1 }), isCode('update-limit'));
  assert.equal(f.disposed(), 1);
  assert.deepEqual(f.requests.map((r) => r.method), ['initialize']);
});

test('idle overflow tears down immediately, rejects subsequent operations, and ignores later updates', async () => {
  const f = fixture();
  const probe = await openProbe({ transport: f.transport, cwd: '/fixture', maxUpdates: 1 });

  await f.update();
  await f.update();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.disposed(), 1);
  await assert.rejects(probe.prompt('later'), isCode('update-limit'));
  await assert.rejects(probe.cancel(), isCode('update-limit'));
  await probe.dispose();
  assert.equal(f.disposed(), 1);
});
