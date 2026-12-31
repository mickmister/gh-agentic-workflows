import { openProbe } from './probe.ts';
import type { AcpJsonRpcStream } from '@tanstack/ai-acp';

type Message = AcpJsonRpcStream['writable'] extends WritableStream<infer T> ? T : never;
const sentinel = 'SYNTHETIC_SDK_PRIVATE_SENTINEL';
const outbound = new TransformStream<Message, Message>();
const inbound = new TransformStream<Message, Message>();
const writer = inbound.writable.getWriter();
const send = (message: unknown) => writer.write(message as Message);
const server = (async () => {
  const reader = outbound.readable.getReader();

  while (true) {
    const next = await reader.read();

    if (next.done) return;

    const request = next.value as { id?: number; method: string };

    if (request.method === 'initialize') {
      // Exercise the installed SDK's real unknown-ID and malformed-message logs.
      await send({ jsonrpc: '2.0', id: sentinel, result: {} });
      await send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sentinel, update: { sessionUpdate: sentinel } } });
      await send({ malformed: sentinel });
      await send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    } else if (request.method === 'session/new') {
      await send({ jsonrpc: '2.0', id: request.id, result: { sessionId: 'synthetic-session' } });
    } else if (request.method === 'session/prompt') {
      await send({ jsonrpc: '2.0', id: request.id, result: { stopReason: 'end_turn' } });
    }
  }
})();

void server.catch(() => undefined);

try {
  const probe = await openProbe({ cwd: '/tmp', transport: { kind: 'stream',
    stream: { readable: inbound.readable, writable: outbound.writable },
    dispose: async () => { void writer.close().catch(() => undefined); } },
  diagnostic: event => { process.send?.(event); } });

  await probe.prompt('synthetic');
  await probe.dispose();
} catch {
  process.exitCode = 1;
} finally {
  process.disconnect?.();
}
