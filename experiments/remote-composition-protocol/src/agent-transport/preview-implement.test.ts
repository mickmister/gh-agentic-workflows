import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runImplementTurn, implementEnvelope, implementSession, implementReply, implementPrompt } from './preview-implement.js';

const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');

test('missing or invalid query rejects before agent admission; no SDK fallback', async () => {
  // @ts-expect-error Deliberately exercise a JavaScript caller omitting the capability.
  await assert.rejects(runImplementTurn('not-an-absolute-directory'), { message: 'Explicit implementation query required' });

  for (const value of [undefined, null, {}, 'query']) {
    // Invalid cwd would fail agent admission if the capability check were late.
    await assert.rejects(runImplementTurn('not-an-absolute-directory', value as never), {
      message: 'Explicit implementation query required',
    });
  }
});

test('actual preview implement path accepts MCP acknowledgement only with original session and successful terminal', async () => {
  for (const variant of ['valid', 'wrong-binding', 'duplicate', 'terminal-failure', 'wrong-session', 'no-tool']) {
    let acknowledged = false;
    const result = await runImplementTurn('/tmp/offline-controlled', async function* ({ prompt, options }) {
      // Compare the independently constructed receiver expectation with the real
      // prompt emitted by createPreviewAgents, not another fixture serialization.
      assert.equal(prompt, implementPrompt('/tmp/offline-controlled'));
      assert.equal(options.sessionId, implementSession);
      assert.deepEqual(options.tools, []);
      assert.deepEqual(options.allowedTools, ['mcp__preview__submit_implementation']);
      assert.equal((await options.canUseTool!('Bash', {}, {} as never)).behavior, 'deny');
      yield { type: 'system', subtype: 'init', session_id: variant === 'wrong-session' ? 'wrong' : implementSession };
      const server = options.mcpServers!.preview as any;
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'controlled', version: '1' });

      await server.instance.connect(b);
      await client.connect(a);

      try {
        if (variant !== 'no-tool') {
          const envelope = implementEnvelope();

          if (variant === 'wrong-binding') envelope.operationId = 'wrong';

          const response = await client.callTool({ name: 'submit_implementation', arguments: envelope });

          acknowledged = !response.isError;

          if (variant === 'valid') assert.equal(response.content[0].text, 'accepted pending successful turn');

          if (variant === 'duplicate') await client.callTool({ name: 'submit_implementation', arguments: envelope });
        }
      } finally { await client.close(); }

      yield { type: 'result', subtype: variant === 'terminal-failure' ? 'error_during_execution' : 'success', is_error: variant === 'terminal-failure', session_id: implementSession, result: implementReply };
    });

    assert.equal(result.qualified, variant === 'valid');

    if (variant === 'valid') assert.equal(acknowledged, true);

    assert.equal(JSON.stringify(result).includes(implementSession), false);
  }
});
