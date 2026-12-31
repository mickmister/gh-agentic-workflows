import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { createRequire } from 'node:module';
import { ControlInput, ControlProbe, controlTools } from './control-probe.js';
import { sdkOptions, isolatedSdkRuntime } from './claude-sdk.js';

const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');

test('installed SDK streaming control and real MCP receipt require matching original-session native evidence', async () => {
  const client = new Client({ name: 'offline', version: '1' });
  const peer = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
    killed: false, exitCode: null as number | null, kill: () => true });
  const wire: string[] = [];
  const stages: string[] = [];
  const probe = new ControlProbe('fresh', stage => stages.push(stage));
  const server = controlTools(probe);
  const [a, b] = InMemoryTransport.createLinkedPair();

  await server.instance.connect(a);
  await client.connect(b);
  const input = new ControlInput();
  let delivery: Promise<void> | undefined;
  const send = (value: unknown) => peer.stdout.write(JSON.stringify(value) + '\n');
  let users = 0;
  let buffer = '';

  peer.stdin.on('data', chunk => {
    buffer += chunk.toString();
    let index: number;

    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);

      buffer = buffer.slice(index + 1);

      if (!line) continue;

      const message = JSON.parse(line);

      if (message.type === 'control_request') {
        const subtype = message.request.subtype;

        wire.push(subtype);
        send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } });

        if (subtype === 'interrupt') {
          // Let the actual SDK resolve its control promise before the terminal.
          setImmediate(() => send({ type: 'result', subtype: 'success', is_error: false, session_id: 'original', uuid: 'first', result: '' }));
        }
      }

      if (message.type === 'user') {
        users++;
        wire.push(`user-${users}`);

        if (users === 1) {
          send({ type: 'system', subtype: 'init', session_id: 'original' });
        } else {
          assert.equal(message.session_id, 'original');
          assert.ok(stages.includes('terminal'));
          delivery = (async () => {
            send({ type: 'assistant', session_id: 'original', parent_tool_use_id: null, uuid: 'assistant-new',
              message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ack-new', name: 'mcp__control__acknowledge_control', input: { marker: 'fresh' } }] } });
            const receipt = await client.callTool({ name: 'acknowledge_control', arguments: { marker: 'fresh' } });

            assert.notEqual(receipt.isError, true);
            send({ type: 'user', session_id: 'original', parent_tool_use_id: null, uuid: 'receipt-new',
              message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ack-new', content: receipt.content }] } });
            send({ type: 'result', subtype: 'success', is_error: false, session_id: 'original', uuid: 'second', result: 'CONTROL_OK' });
          })();
        }
      }
    }
  });
  const options = sdkOptions({ HOME: '/empty', PATH: '/bin', CLAUDE_CONFIG_DIR: '/config', CLAUDE_SDK_CWD: '/cwd',
    CLAUDE_NATIVE_EXECUTABLE: '/synthetic/claude', CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-token' });

  input.send({ type: 'user', session_id: '', parent_tool_use_id: null, message: { role: 'user', content: 'offline' } });
  const stream = query({ prompt: input, options: isolatedSdkRuntime(options, () => peer) });
  let holding: Promise<unknown> | undefined;
  const interrupt = probe.active.then(async () => {
    probe.interruptSent();
    await stream.interrupt();
    probe.interruptAck();
  });

  try {
    for await (const message of stream) {
      const outcome = probe.observe(message);

      // Memory peer models native output, while host tools use actual MCP dispatch.
      if (message.type === 'system' && message.subtype === 'init') holding = client.callTool({ name: 'hold_active', arguments: {} });

      if (outcome === 'terminal') input.send(probe.continue());

      if (outcome === 'qualified') break;
    }

    await interrupt;
    await holding;
    await delivery;
    assert.deepEqual(wire.filter(item => item === 'interrupt' || item.startsWith('user-')), ['user-1', 'interrupt', 'user-2']);
    assert.deepEqual(stages.filter(stage => !stage.startsWith('control-')), ['active', 'interrupt-sent', 'interrupt-ack', 'terminal', 'continued', 'fresh-ack', 'qualified']);
  } finally {
    input.end();
    stream.close();
    peer.stdout.end();
    peer.exitCode = 0;
    peer.emit('exit', 0, null);
    await Promise.allSettled([client.close(), server.instance.close()]);
  }
});
