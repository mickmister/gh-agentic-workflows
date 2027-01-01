import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startOpencodeServerInSandbox } from '@tanstack/ai-opencode';
import type { SandboxHandle, SpawnHandle } from '@tanstack/ai-sandbox';

// Exercise the shipped public helper with a provider double, not a second server
// launcher. No HTTP, native process, environment reads or Docker calls occur.
test('exported sandbox server helper preserves endpoint auth and owns server disposal, not session control', async () => {
  for (const channel of [
    { url: 'http://synthetic.invalid', headers: { Authorization: 'synthetic-channel-header' } },
    { url: 'http://synthetic.invalid', token: 'synthetic-channel-token' },
  ]) {
    const calls: string[] = [];
    let killed = 0;
    const signal = new AbortController().signal;
    const processHandle: SpawnHandle = {
      pid: 123,
      stdout: (async function* () { yield 'opencode server listening'; })(),
      stderr: (async function* () {})(),
      stdin: { write: async () => {}, end: async () => {} },
      wait: async () => 0,
      kill: async () => { killed++; },
    };
    // Only the two capabilities consumed by the public helper are implemented.
    const sandbox = {
      process: { spawn: async (command: string, options: { cwd: string; signal: AbortSignal; env: Record<string, string> }) => {
        calls.push('spawn');
        assert.equal(command, 'opencode serve --hostname=0.0.0.0 --port=4096');
        assert.equal(options.cwd, '/workspace');
        assert.equal(options.signal, signal);
        assert.deepEqual(options.env, { OPENCODE_DISABLE_AUTOUPDATE: 'true' });

        return processHandle;
      } },
      ports: { connect: async (port: number) => {
        calls.push('connect');
        assert.equal(port, 4096);

        return channel;
      } },
    } as unknown as SandboxHandle;
    const server = await startOpencodeServerInSandbox(sandbox, { port: 4096, cwd: '/workspace', signal,
      env: { OPENCODE_DISABLE_AUTOUPDATE: 'true' } });

    assert.deepEqual(calls, ['spawn', 'connect']);
    assert.equal(server.baseUrl, channel.url);
    assert.deepEqual(server.headers, channel.headers ?? { Authorization: 'Bearer synthetic-channel-token' });
    assert.deepEqual(Object.keys(server).sort(), ['baseUrl', 'dispose', 'headers']);
    await server.dispose();
    assert.equal(killed, 1);
  }
});
