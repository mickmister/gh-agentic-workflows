import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { dockerSandbox } from '@tanstack/ai-sandbox-docker';
import { createCausalSandbox, startCausalServer } from './opencode-causal-server.js';

const require = createRequire(import.meta.resolve('@tanstack/ai-sandbox-docker'));
const Dockerode = require('dockerode');

test('actual public Docker provider exec preserves process-scoped HOME/XDG and excludes secrets from container and argv', async t => {
  const commands: { Cmd: string[]; Env?: string[] }[] = [];
  const streams: PassThrough[] = [];
  let containerConfig: any;
  const container = {
    id: 'synthetic-container', start: async () => {}, stop: async () => {}, remove: async () => {},
    inspect: async () => ({ NetworkSettings: { Ports: { '4096/tcp': [{ HostPort: '12345' }] } } }),
    exec: async (options: { Cmd: string[]; Env?: string[] }) => {
      commands.push(options);
      const stream = new PassThrough();

      streams.push(stream);

      return {
        inspect: async () => ({ ExitCode: 0, Running: false }),
        start: async () => {
          setImmediate(() => {
            if (options.Cmd.join(' ').includes('opencode serve')) {
              const data = Buffer.from('opencode server listening\n');
              const frame = Buffer.alloc(8);

              frame[0] = 1;
              frame.writeUInt32BE(data.length, 4);
              stream.write(Buffer.concat([frame, data]));
            } else stream.end();
          });

          return stream;
        },
      };
    },
  };

  // Only Dockerode I/O is doubled. Real provider, handle environment merge,
  // command construction, stream demultiplexing and public server helper run.
  t.mock.method(Dockerode.prototype, 'getImage', () => ({ inspect: async () => ({}) }));
  t.mock.method(Dockerode.prototype, 'createContainer', async (options: unknown) => {
    containerConfig = options;

    return container;
  });
  const provider = dockerSandbox({ image: `sha256:${'a'.repeat(64)}`, workdir: '/workspace', publishPorts: [4096] });
  const sandbox = await createCausalSandbox(provider, 'synthetic');
  const env = { HOME: '/qualification-home', XDG_CONFIG_HOME: '/qualification-home/config',
    XDG_DATA_HOME: '/qualification-home/data', XDG_CACHE_HOME: '/qualification-home/cache',
    INFERENCE_API_KEY: 'synthetic-key-only', OPENCODE_CONFIG_CONTENT: 'synthetic-bridge-auth-only' };
  const unrelatedTurn = new AbortController();
  const server = await startCausalServer(sandbox, env);
  const command = commands.find(value => value.Cmd.join(' ').includes('opencode serve'))!;

  assert.equal(containerConfig.Env, undefined);
  for (const [key, value] of Object.entries(env)) assert.ok(command.Env?.includes(`${key}=${value}`));
  assert.equal(command.Env?.includes('HOME=/root'), false);
  assert.equal(command.Cmd.join(' ').includes('synthetic-key-only'), false);
  assert.equal(command.Cmd.join(' ').includes('synthetic-bridge-auth-only'), false);
  assert.equal(commands[0].Env?.some(value => value.startsWith('INFERENCE_API_KEY=')), false);
  unrelatedTurn.abort();
  assert.equal(streams.find((_, index) => commands[index] === command)?.destroyed, false);
  // End the synthetic process before dispose: exercise already-exited cleanup
  // without pretending to verify native process killing or container removal.
  streams.forEach(stream => stream.end());
  await new Promise(resolve => setImmediate(resolve));
  await server.dispose();
  await sandbox.destroy();
});
