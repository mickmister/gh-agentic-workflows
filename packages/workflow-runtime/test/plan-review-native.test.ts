// Select directly (or by managed-research pattern); never import test modules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { decodeRecord, encodeRecord, type Versioned } from '../../workflow-tools/src/admission.ts';
import { runRemoteDevelopment } from '../src/remote-native.ts';
import type { RemoteRecord } from '../../workflow-tools/src/remote-contract.ts';
import type { RemoteRunnerClaim } from '../src/remote-receiver.ts';

const runtime = new URL('../../../', import.meta.url).pathname;

for (const mode of ['complete', 'missing', 'foreign', 'malformed', 'schema-changed', 'actor', 'prefix', 'earlier-missing', 'overflow', 'overflow-invalid', 'producer-overflow'])
  test(`managed-research plan-review real pinned ${mode} packet/result/text and distinct sealed sessions`, async () => {
  const home = await mkdtemp(join(tmpdir(), 'plan-review-native-'));
  const packet = 'Immutable plan excerpt: add a read-only review. fixture/source@' + 'c'.repeat(40) + ':plan.md#L1; resource:context@revision-7. No repository access.';
  const authored = ['First authored critique', 'Reconciliation with discussion', 'Independent final critique'];
  // Multibyte optional commentary exceeds the producer's UTF-8 inline window.
  const overflowingCommentary = 'Private critique commentary: ' + '🧭'.repeat(33000) + ': exact end';
  const commentary = (index: number) => mode === 'producer-overflow' && index === 0 ? overflowingCommentary : `Commentary-${index}`;
  let turn = 0, passed = false;
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';

      for await (const part of req) body += part;
    const input = JSON.parse(body), messages = input.messages;
    const submitted = messages.some((message: any) => message.role === 'tool' && message.tool_call_id === 'seal');
    let delta: unknown;

    if (submitted) { delta = { role: 'assistant', content: commentary(turn++) }; }
    else if (mode === 'missing' && turn === 2) { delta = { role: 'assistant', content: 'Unsealed final commentary' }; turn++; }
    else {
      const text = JSON.stringify(messages);

        seen.push(text);
      assert.ok(text.includes(packet));

      if (turn > 0) assert.ok(text.includes(authored[0]));

      if (turn > 1) { assert.ok(text.includes(authored[1])); assert.ok(text.includes('Commentary-1')); }

      if (turn === 1 && mode !== 'producer-overflow') assert.ok(text.includes('Commentary-0'));

      if (turn > 0 && mode === 'producer-overflow') {
        assert.ok(!text.includes(overflowingCommentary), 'Unavailable inline commentary is not forwarded');
        assert.ok(text.includes(authored[0]), 'Complete authored critique still propagates');
      }

      assert.deepEqual(input.tools.map((tool: any) => tool.function.name).sort(), ['agent_result_submit', 'read', 'worker_discover', 'workspace_operation']);
      delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'seal', type: 'function', function: { name: 'agent_result_submit', arguments: JSON.stringify({ key: 'primary', payload: {
        summary: authored[turn], analysis: 'Grounded in ' + packet + (turn === 2 ? 'x'.repeat(140000) : ''),
        questions: [{ question: 'Is scope sufficient?', context: 'Packet explicitly excludes writes.', choices: ['Keep read-only: no publication.', 'Return to parent for broader authority.'] }], limitations: ['No repository access.'],
      } }) } }] };
    }

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'loopback', choices: [{ index: 0, delta, finish_reason: submitted ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const previous = { ...process.env };

  for (const key of Object.keys(process.env)) if (/TOKEN|SECRET|ACCESS|INFERENCE|API_KEY/.test(key)) delete process.env[key];
  Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, INFERENCE_API_KEY: 'loopback', WORKFLOW_MODEL_METADATA: '{"fixture":{"reasoning":false,"contextWindow":1000000,"maxTokens":100000}}' });

  try {
    const catalog = JSON.parse(await readFile(join(runtime, 'agent-workflows/remote-catalog.json'), 'utf8'));
    const entry = catalog.workflows.find((item: any) => item.descriptor.id === 'plan-review');
    const definition = { repository: 'fixture/deployment', commit: 'a'.repeat(40), path: entry.definition };
    const intent = { workspace: 'one', key: 'fresh-plan-review', workflow: 'plan-review', input: { packet } };
    const resolved = { intent, definition, runtime: { ...definition, path: 'package.json' }, sources: [], policies: { standaloneResult: 'receipt', onboardingStorage: 'configured-store', workflowPublication: 'explicit' } };
    const record = { id: 'd'.repeat(64), actor: 'github:1', specification: { intent, resolved, definition,
      resources: entry.resources.map((path: string) => ({ ...definition, path })), execution: { adapter: 'native-read', sources: [], model: 'fixture' } } } as unknown as RemoteRecord;
    const claim = { owner: '11111111-1111-4111-8111-111111111111', contextDigest: 'e'.repeat(64), deadline: Date.now() + 2140000000 } as RemoteRunnerClaim;
    const rows = new Map<string, Versioned>(); let revision = 0;
    const run = runRemoteDevelopment({ record, claim, runtime, home, source: join(home, 'INACCESSIBLE'), remote: '', signal: new AbortController().signal,
      async active() {}, graph: await readFile(join(runtime, entry.definition), 'utf8'),
      records: { async read(id) {
        const row = structuredClone(rows.get(id) ?? null);

        if (turn === 3 && row?.value.receipt.state === 'completed' && row.value.sealedResult) {
          if (mode === 'foreign') row.value.sealedResult.binding.contextDigest = 'f'.repeat(64);

          if (mode === 'malformed') row.value.receipt.result!.result_receipt = { malformed: true };

          if (mode === 'actor') row.value.actor = 'github:foreign';

          if (mode === 'prefix') row.value.completion!.head.prefixDigest = 'f'.repeat(64);

          if (mode === 'earlier-missing' && row.value.receipt.resolved.intent.input.invocation_key === 'critique') delete row.value.sealedResult;

          if (mode.startsWith('overflow')) {
            const output = row.value.receipt.result!;
            const sealedText = JSON.stringify(row.value.sealedResult!.payload);

            assert.equal(typeof output.text, 'string');
            output.output_status = 'overflow';
            output.output_evidence = { text_bytes: Buffer.byteLength(output.text as string), text_sha256: createHash('sha256').update(output.text as string).digest('hex'),
              result_bytes: Buffer.byteLength(sealedText), result_sha256: createHash('sha256').update(sealedText).digest('hex') };
            output.text = ''; // Consumer-only projection; real producer case never enters this block.

            if (mode === 'overflow-invalid') (output.output_evidence as any).result_sha256 = 'f'.repeat(64);
          }
        }

        return row;
      }, async replace(id, expected, value) {
        if ((rows.get(id)?.version ?? null) !== expected) return null;

        const row = { version: String(++revision), value: decodeRecord(encodeRecord(value)) };

            rows.set(id, row);

            return structuredClone(row);
      } }, async resource(_parent, ref) {
        assert.ok(entry.resources.includes(ref));

          return { pin: { ...definition, path: ref }, text: mode === 'schema-changed' && turn === 3 && ref.endsWith('review.json') ? '{"type":"object","additionalProperties":false}' : await readFile(join(runtime, ref), 'utf8') };
      } });

    if (!['complete', 'overflow', 'producer-overflow'].includes(mode)) {
      await assert.rejects(run);
      passed = true;

      return;
    }

    const result = await run;

    assert.ok('managedReview' in result);
    assert.equal(result.sourceEffects, 'none');
    assert.equal(result.managedReview.packet, packet); assert.equal(result.managedReview.status, ['overflow', 'producer-overflow'].includes(mode) ? 'partial' : 'complete');
    assert.equal(result.managedReview.turns.length, 3); assert.equal(new Set(result.managedReview.turns.map(item => item.origin)).size, 3);

    for (const [i, item] of result.managedReview.turns.entries()) {
      assert.equal((item.result as any).summary, authored[i]); assert.equal(item.receipt.invocation, item.invocation);
      assert.equal(item.receipt.session, item.origin); assert.ok(item.payload.includes(packet));
      const retained = rows.get(item.invocation)!.value;

      assert.ok(retained.sealedResult);
      assert.deepEqual(item.result, retained.sealedResult.payload);
      assert.deepEqual(item.receipt, retained.sealedResult.receipt);
      assert.deepEqual(item.completion, retained.completion);
      assert.deepEqual(item.resources, retained.receipt.resolved.intent.input.resources);

      if (mode === 'producer-overflow') {
        const output = retained.receipt.result!;

        assert.deepEqual(output.result, item.result, 'Producer preserves complete authoritative result');
        assert.deepEqual(output.result_receipt, item.receipt, 'Producer preserves receipt');
        assert.equal(output.validation, 'valid');
        assert.equal(output.output_status, i === 0 ? 'overflow' : 'inline');
        assert.equal(item.status, i === 0 ? 'overflow' : 'complete');
        assert.equal(item.text, i === 0 ? '' : commentary(i));
        const transcript = await readFile(join(home, 'native', item.origin, 'session.jsonl'), 'utf8');
        const entries = transcript.trim().split('\n').map(line => JSON.parse(line));
        const assistantText = entries.filter(entry => entry.message?.role === 'assistant')
          .flatMap(entry => entry.message.content).filter(part => part.type === 'text').map(part => part.text).join('');

        assert.equal(assistantText, commentary(i), 'Full exact private commentary remains in canonical native transcript');

        if (i === 0) {
          assert.ok(Buffer.byteLength(overflowingCommentary) > 128000);
          const resultText = JSON.stringify(item.result);

          assert.deepEqual(item.evidence, {
            text_bytes: Buffer.byteLength(overflowingCommentary),
            text_sha256: createHash('sha256').update(overflowingCommentary).digest('hex'),
            result_bytes: Buffer.byteLength(resultText),
            result_sha256: createHash('sha256').update(resultText).digest('hex'),
          });
        }
      }
    }

    assert.ok((result.managedReview.turns[2].result as any).analysis.length > 128000, 'Large valid authored results are not clipped');
    assert.equal(turn, 3); assert.equal(seen.length, 3);
    passed = true;
  } finally {
    process.env = previous; server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok()));

    if (passed) await rm(home, { recursive: true, force: true });
    else console.error('Private failed loopback evidence:', home);
  }
  });
