import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { composeDevelop } from './compose.js';
import { PreviewSubmission, previewTool } from '../../agent-transport/preview.js';
import { createToolBridgeCore } from '@tanstack/ai-sandbox';
import { previewTurnFixture, turnContract } from '../../agent-transport/preview-turn-fixture.js';
import { runImplementTurn, implementEnvelope, implementReply, implementSession } from '../../agent-transport/preview-implement.js';

const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');

test('real Git one-round workflow consumes actual controlled SDK submission; stale Changes and approving review do not qualify', async () => {
  for (const variant of ['valid', 'stale', 'approve']) {
    let reviews = 0;
    let submitted: unknown;
    const run = composeDevelop({
      async implement(input, changes) {
        const contract = { work: input.work, task: input.task, round: 1 as const, changes };
        const stages = await runImplementTurn(input.work.cwd, async function* ({ options }) {
          yield { type: 'system', subtype: 'init', session_id: implementSession };
          const client = new Client({ name: 'composition-controlled', version: '1' });
          const [a, b] = InMemoryTransport.createLinkedPair();

          await (options.mcpServers!.preview as any).instance.connect(b);
          await client.connect(a);

          try {
            const envelope = implementEnvelope(contract);

            if (variant === 'stale') envelope.result.changes[0].base = '0'.repeat(40);

            const receipt = await client.callTool({ name: 'submit_implementation', arguments: envelope });

            assert.equal(receipt.isError ?? false, false);
          } finally { await client.close(); }

          yield { type: 'result', subtype: 'success', is_error: false, session_id: implementSession, result: implementReply };
        }, contract, value => { submitted = value; });

        assert.equal(stages.qualified, true);

        return submitted as typeof changes;
      },
      async review(input) {
        reviews++;
        assert.equal(input.round, 1);
        assert.equal(input.check.ok, true);
        assert.equal(input.check.commit, input.candidate.commit);
        assert.notEqual(input.candidate.commit, input.candidate.work.base);

        if (variant === 'approve') return { decision: 'approve', commit: input.candidate.commit, feedback: '' };

        const contract = turnContract(input.candidate.work.runId, input.candidate.commit, 1);
        const admission = { runId: input.candidate.work.runId, operationId: JSON.stringify([input.candidate.work.runId, 'reviewer', 1]),
          role: 'reviewer' as const, sessionId: 'controlled-review', tool: 'submit_review' as const, candidate: input.candidate.commit };
        const fixture = await previewTurnFixture(admission.sessionId, new AbortController().signal, () => {}, contract);

        try {
          const post = (body: unknown) => fetch(`${fixture.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
          const response = await post({ model: 'synthetic', stream: true, tools: [{ function: { name: 'tanstack_submit_review' } }],
            messages: [{ role: 'user', content: `Trusted admission: ${JSON.stringify(admission)}` }] });
          const frame = (await response.text()).split('\n').find(line => line.startsWith('data: {'))!;
          const call = JSON.parse(frame.slice(6)).choices[0].delta.tool_calls[0];
          const boundary = new PreviewSubmission(admission, input.candidate.work);

          boundary.observe(admission.sessionId);
          const bridge = createToolBridgeCore([previewTool(boundary)], { threadId: 'compose', context: { run: { runId: admission.operationId } } });
          const receipt = await bridge.callTool('submit_review', JSON.parse(call.function.arguments));
          const end = await post({ model: 'synthetic', stream: true, messages: [{ role: 'tool', tool_call_id: call.id,
            content: receipt.content.map(item => item.text).join('') }] });

          await end.text();
          await fixture.finalize();

          return boundary.finish(admission.sessionId, true) as typeof contract.result;
        } finally { await fixture.close(); }
      },
    });

    if (variant === 'valid') assert.equal((await run).status, 'blocked');
    else await assert.rejects(run, /Composition not qualified/);

    assert.equal(reviews, variant === 'stale' ? 0 : 1);
  }
});
