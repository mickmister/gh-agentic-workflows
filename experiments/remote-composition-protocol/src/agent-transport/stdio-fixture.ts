// Offline test peer only: no agents, environment/config reads, or network.
import { closeSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv[2] === 'broken-pipe') {
  closeSync(0);
  process.stdout.write('READY\n');
  setInterval(() => {}, 1000);
} else {
  const send = (message: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let turn: number | string | undefined;
  const lines = createInterface({ input: process.stdin });

  lines.on('line', (line) => {
    const request = JSON.parse(line);

    if (request.method === 'initialize') {
      send({ id: request.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    } else if (request.method === 'session/new') {
      send({ id: request.id, result: { sessionId: 'stdio-fixture' } });
    } else if (request.method === 'session/prompt') {
      turn = request.id;
      send({ method: 'session/update', params: { sessionId: 'stdio-fixture', update: {
        sessionUpdate: 'tool_call', toolCallId: 'fixture', title: 'fixture only', status: 'in_progress',
      } } });
    } else if (request.method === 'session/cancel' && turn !== undefined) {
      send({ id: turn, result: { stopReason: 'cancelled' } });
      turn = undefined;
    }
  });
}
