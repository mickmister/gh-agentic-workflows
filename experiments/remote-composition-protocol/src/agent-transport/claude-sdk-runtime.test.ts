import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { SdkBoundary, sdkOptions, isolatedSdkRuntime, consumeSdkTurn } from './claude-sdk.js';

const base = () => sdkOptions({ HOME: '/empty', PATH: '/bin', CLAUDE_CONFIG_DIR: '/config', CLAUDE_SDK_CWD: '/cwd',
  CLAUDE_NATIVE_EXECUTABLE: '/synthetic/claude', CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-token' });

/** Actual SDK protocol over memory streams. No executable, agent or provider. */
function syntheticQuery(messages: unknown[], atSpawn: (env: NodeJS.ProcessEnv, sdkEnv: NodeJS.ProcessEnv) => void) {
  const process = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
    killed: false, exitCode: null as number | null, kill: () => true });
  const options = isolatedSdkRuntime(base(), launch => {
    atSpawn(launch.env, options.env!);
    let buffer = '';
    let sent = false;

    process.stdin.on('data', chunk => {
      buffer += chunk.toString();
      let index: number;

      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);

        buffer = buffer.slice(index + 1);

        if (!line) continue;

        const request = JSON.parse(line);

        if (request.type === 'control_request') {
          process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: {} } }) + '\n');
        }

        if (request.type === 'user' && !sent) {
          sent = true;
          for (const message of messages) process.stdout.write(JSON.stringify(message) + '\n');
          process.stdout.end();
          process.exitCode = 0;
          process.emit('exit', 0, null);
        }
      }
    });

    return process;
  });

  return query({ prompt: 'synthetic protocol only', options });
}

const init = { type: 'system', subtype: 'init', session_id: 'original' };
const terminal = { type: 'result', subtype: 'success', is_error: false, session_id: 'original', result: 'PROBE_OK' };

test('actual SDK mutation is excluded from trusted spawn environment', async () => {
  let invoked = false;
  const stream = syntheticQuery([init, terminal], (env, sdkEnv) => {
    invoked = true;
    assert.equal(sdkEnv.CLAUDE_CODE_ENTRYPOINT, 'sdk-ts');
    assert.equal(env.CLAUDE_CODE_ENTRYPOINT, undefined);
    assert.deepEqual(Object.keys(env).sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'HOME', 'PATH']);
  });

  try {
    for await (const _message of stream) { /* drain actual SDK */ }

    assert.equal(invoked, true);
  } finally {
    stream.close();
  }
});

test('actual SDK stream cannot seal missing/malformed success or session fields', async () => {
  const { is_error: _omitted, ...missing } = terminal;
  const cases = [missing, { ...terminal, is_error: null }, { ...terminal, is_error: 0 },
    { ...terminal, is_error: 'false' }, { ...terminal, is_error: true },
    { ...terminal, session_id: 42 }, { ...terminal, session_id: '' },
    { ...terminal, session_id: 'replacement' }, { ...terminal, result: 42 }];

  for (const candidate of cases) {
    const boundary = new SdkBoundary('author', 'marker', () => {});

    boundary.begin('operation', 'main');
    boundary.observe('operation', 'original');
    boundary.submit('operation', 'author', { phase: 'main', marker: 'marker' });
    const stream = syntheticQuery([init, candidate], () => {});

    try {
      await assert.rejects(consumeSdkTurn(stream, boundary, 'operation'));
      assert.equal(boundary.sealed, 0);
    } finally {
      stream.close();
    }
  }
});

test('actual SDK stream seals explicit success only after exhaustion; malformed init rejected', async () => {
  for (const session of ['original', 42, '', null]) {
    const boundary = new SdkBoundary('author', 'marker', () => {});

    boundary.begin('operation', 'main');
    boundary.observe('operation', 'original');
    boundary.submit('operation', 'author', { phase: 'main', marker: 'marker' });
    const stream = syntheticQuery([{ ...init, session_id: session }, terminal], () => {});

    try {
      if (session === 'original') {
        await consumeSdkTurn(stream, boundary, 'operation');
        assert.equal(boundary.sealed, 1);
      } else {
        await assert.rejects(consumeSdkTurn(stream, boundary, 'operation'));
        assert.equal(boundary.sealed, 0);
      }
    } finally {
      stream.close();
    }
  }
});
