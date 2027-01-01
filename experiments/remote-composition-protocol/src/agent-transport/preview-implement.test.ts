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
  for (const variant of ['valid', 'resume', 'resume-wrong-session', 'resume-missing-init', 'wrong-binding', 'duplicate', 'terminal-failure', 'wrong-session', 'no-tool']) {
    let acknowledged = false;
    const result = await runImplementTurn('/tmp/offline-controlled', async function* ({ prompt, options }) {
      // Compare the independently constructed receiver expectation with the real
      // prompt emitted by createPreviewAgents, not another fixture serialization.
      assert.equal(prompt, implementPrompt('/tmp/offline-controlled'));
      assert.equal(options.sessionId, variant.startsWith('resume') ? undefined : implementSession);
      assert.equal(options.resume, variant.startsWith('resume') ? implementSession : undefined);
      assert.deepEqual(options.tools, []);
      assert.deepEqual(options.allowedTools, ['mcp__preview__submit_implementation']);
      assert.equal((await options.canUseTool!('Bash', {}, {} as never)).behavior, 'deny');

      if (variant !== 'resume-missing-init') yield { type: 'system', subtype: 'init', session_id: variant === 'wrong-session' || variant === 'resume-wrong-session' ? 'wrong' : implementSession };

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

      if (variant.startsWith('resume')) {
        yield { type: 'assistant', session_id: implementSession, parent_tool_use_id: null };
        yield { type: 'user', session_id: implementSession, parent_tool_use_id: null };
      }

      yield { type: 'result', subtype: variant === 'terminal-failure' ? 'error_during_execution' : 'success', is_error: variant === 'terminal-failure', session_id: implementSession, result: implementReply };
    }, undefined, undefined, variant.startsWith('resume'));

    assert.equal(result.qualified, variant === 'valid' || variant === 'resume');

    if (variant === 'valid') assert.equal(acknowledged, true);

    assert.equal(JSON.stringify(result).includes(implementSession), false);
  }
});


test('resumed MCP delivery rejects contradictory SDK actors, including contradictions after terminal', async () => {
  const outcomes: { variant: string; qualified: boolean; delivered: number }[] = [];

  for (const variant of ['valid', 'assistant-session', 'user-session', 'nested', 'missing-session', 'missing-parent', 'other-event', 'after-terminal', 'no-execution']) {
    let delivered = 0;
    let acknowledgement: unknown;
    const evidence = (type: string) => ({ type, session_id: implementSession, parent_tool_use_id: null,
      message: { content: type === 'assistant' ? [{ type: 'tool_use', id: 'submit', name: 'mcp__preview__submit_implementation', input: implementEnvelope() }]
        : [{ type: 'tool_result', tool_use_id: 'submit', content: 'accepted pending successful turn' }] } });
    const result = await runImplementTurn('/tmp/offline-controlled', async function* ({ options }) {
      yield { type: 'system', subtype: 'init', session_id: implementSession };
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'provenance-regression', version: '1' });

      await (options.mcpServers!.preview as any).instance.connect(b);
      await client.connect(a);

      try { acknowledgement = await client.callTool({ name: 'submit_implementation', arguments: implementEnvelope() }); }
      finally { await client.close(); }

      const assistant: any = evidence('assistant');
      const user: any = evidence('user');

      if (variant === 'assistant-session') assistant.session_id = 'other';

      if (variant === 'user-session') user.session_id = 'other';

      if (variant === 'nested') assistant.parent_tool_use_id = user.parent_tool_use_id = 'nested-parent';

      if (variant === 'missing-session') delete assistant.session_id;

      if (variant === 'missing-parent') delete user.parent_tool_use_id;

      if (variant !== 'no-execution') { yield assistant; yield user; }

      if (variant === 'other-event') yield { type: 'system', subtype: 'status', session_id: 'other' };

      yield { type: 'result', subtype: 'success', is_error: false, session_id: implementSession, result: implementReply };

      if (variant === 'after-terminal') yield { type: 'system', subtype: 'status', session_id: 'other' };
    }, undefined, () => { delivered++; }, true);

    assert.equal((acknowledgement as any)?.isError ?? false, false, variant);
    outcomes.push({ variant, qualified: result.qualified, delivered });
  }

  assert.deepEqual(outcomes, outcomes.map(({ variant }) => ({ variant, qualified: variant === 'valid', delivered: variant === 'valid' ? 1 : 0 })));
});
