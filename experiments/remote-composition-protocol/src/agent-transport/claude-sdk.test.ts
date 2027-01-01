import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { SdkBoundary, sdkOptions, sdkTools } from './claude-sdk.js';

// Exercise the SDK's own resolved MCP implementation, not an unpinned direct import.
const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');

test('explicit native runtime and OAuth-only env omit ambient auth and SDK config', () => {
  const options = sdkOptions({ HOME: '/empty', PATH: '/bin', CLAUDE_CONFIG_DIR: '/config', CLAUDE_SDK_CWD: '/cwd',
    CLAUDE_NATIVE_EXECUTABLE: '/audited/claude', CLAUDE_CODE_OAUTH_TOKEN: 'synthetic', ANTHROPIC_API_KEY: 'forbidden', NODE_OPTIONS: 'forbidden' });

  assert.equal(options.pathToClaudeCodeExecutable, '/audited/claude');
  assert.deepEqual(Object.keys(options.env!).sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'HOME', 'PATH']);
  assert.deepEqual(options.settingSources, []);
  assert.throws(() => sdkOptions({}));
});

test('actual SDK MCP dispatch rejects malformed/wrong submissions; only exact successful original session seals', async () => {
  const events: string[] = [];
  const boundary = new SdkBoundary('author', 'file-independent-test-marker', stage => events.push(stage));

  boundary.begin('trusted-main', 'main');
  boundary.observe('trusted-main', 'native-session');
  const server = sdkTools(boundary, 'trusted-main');
  const client = new Client({ name: 'offline', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();

  await server.instance.connect(a);
  await client.connect(b);

  try {
    const extra = await client.callTool({ name: 'submit_author', arguments: { phase: 'main', marker: 'file-independent-test-marker', operationId: 'injected', role: 'author' } });

    assert.equal(extra.isError, true);
    assert.equal(boundary.sealed, 0);
    assert.ok(!events.includes('receipt-pending'));
    assert.throws(() => boundary.finish('trusted-main', 'native-session', true, 'PROBE_OK'));
    assert.equal(boundary.sealed, 0);
    boundary.begin('trusted-main', 'main');
    boundary.observe('trusted-main', 'native-session');
    const malformed = await client.callTool({ name: 'submit_author', arguments: { phase: 'main', marker: 42 } });

    assert.equal(malformed.isError, true);
    const rejected = await client.callTool({ name: 'submit_author', arguments: { phase: 'main', marker: 'wrong' } });

    assert.equal(rejected.isError, true);
    const accepted = await client.callTool({ name: 'submit_author', arguments: { phase: 'main', marker: 'file-independent-test-marker' } });

    assert.notEqual(accepted.isError, true);
    assert.equal(boundary.sealed, 0);
    boundary.finish('trusted-main', 'native-session', true, 'PROBE_OK');
    boundary.begin('trusted-resume', 'resume');
    assert.throws(() => boundary.observe('trusted-resume', 'replacement'));
    boundary.observe('trusted-resume', 'native-session');
    assert.throws(() => boundary.submit('stale', 'author', { phase: 'resume', marker: 'file-independent-test-marker' }));
    assert.throws(() => boundary.submit('trusted-resume', 'auditor', { phase: 'resume', marker: 'file-independent-test-marker' }));
    boundary.submit('trusted-resume', 'author', { phase: 'resume', marker: 'file-independent-test-marker' });
    assert.throws(() => boundary.finish('trusted-resume', 'native-session', false, 'PROBE_OK'));
    assert.equal(boundary.sealed, 1);
    boundary.begin('trusted-retry', 'resume');
    boundary.observe('trusted-retry', 'native-session');
    boundary.submit('trusted-retry', 'author', { phase: 'resume', marker: 'file-independent-test-marker' });
    assert.throws(() => boundary.finish('trusted-retry', 'native-session', true, 'textual failure'));
    boundary.begin('trusted-final', 'resume');
    boundary.observe('trusted-final', 'native-session');
    boundary.submit('trusted-final', 'author', { phase: 'resume', marker: 'file-independent-test-marker' });
    boundary.finish('trusted-final', 'native-session', true, 'PROBE_OK');
    assert.equal(boundary.sealed, 2);
    assert.ok(!JSON.stringify(events).includes('native-session'));
  } finally {
    await Promise.allSettled([client.close(), server.instance.close()]);
  }
});
