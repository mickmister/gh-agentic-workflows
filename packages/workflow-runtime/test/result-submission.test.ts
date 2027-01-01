import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { invocationFixture } from '../../workflow-tools/test/agent-invocation.test.ts';
import { AgentInvocationService } from '../../workflow-tools/src/agent-invocation.ts';
import { AgentResult } from '../../workflow-tools/src/agent-result.ts';
import { agentInvocationOutput } from '../../workflow-tools/src/agent-invocation-contract.ts';
import { piAgentTurnHost } from '../src/agent-invocation.ts';
import { agentTurnProcess } from '../src/agent-turn-process.ts';

test('pinned Pi submits corrected durable results, reconciles receipts, fences effects and starts fresh per resumed turn', { timeout: 90000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'submission-')), previous = { ...process.env };
  let mode = 'submit', requests = 0, taskEntries = 0, commentary = '';
  const server = createServer(async (req, res) => {
    let body = '';

    for await (const part of req) body += part;
    const input = JSON.parse(body);

    requests++;
    assert(input.tools.some((t: any) => t.function.name === 'agent_result_submit'));
    assert(!JSON.stringify(input.tools).includes('workspace_workers'));
    const last = input.messages.findLastIndex((m: any) => m.role === 'user');
    const results = input.messages.slice(last + 1).filter((m: any) => m.role === 'tool');
    const sequence = [
      ['agent_result_submit', { key: 'primary', payload: { verdict: 'typo' } }],
      ['agent_result_submit', { key: 'primary', payload: { verdict: 'reject' } }],
      ['agent_result_submit', { key: 'primary', payload: { verdict: 'reject' } }],
      ['agent_result_submit', { key: 'primary', payload: { verdict: 'approve' } }],
      ['worker_discover', {}],
    ];

    if (results.length === 1) assert.match(JSON.stringify(results[0]), /schema rejected/);

    if (results.length === 2) assert.match(JSON.stringify(results[1]), /receipt/);

    if (results.length === 3) assert.deepEqual(JSON.parse(results[1].content).value, JSON.parse(results[2].content).value);

    if (results.length === 4) assert.match(JSON.stringify(results[3]), /different intent/);

    if (results.length === 5) assert.match(JSON.stringify(results[4]), /no success may be inferred/);

    const item = mode === 'missing' ? undefined : sequence[results.length];
    const delta = item ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-' + results.length, type: 'function', function: { name: item[0], arguments: JSON.stringify(item[1]) } }] }
      : { role: 'assistant', content: commentary };

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'result', choices: [{ index: 0, delta, finish_reason: item ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback-only' });
    const f = await invocationFixture();
    const host = piAgentTurnHost({ root, outputBytes: 1000000,
      async resource(parent, ref) { const value = await f.host.resource(parent, ref);

        return ref === 'schema.json' ? { ...value, text: '{"type":"object","properties":{"verdict":{"enum":["approve","reject"]}},"required":["verdict"],"additionalProperties":false}' } : value; },
      async tools() { return { async call() { taskEntries++;

            throw new Error('Read-only policy'); } }; },
    });
    const service = new AgentInvocationService(f.authority, f.recovery, host);
    const input = { ...f.input, result_schema_ref: 'schema.json' };
    const first = await service.invoke(input, f.binding);

    assert.deepEqual(first.result, { verdict: 'reject' }); assert.equal(first.validation, 'valid'); assert(first.result_receipt);
    assert.equal(first.text, ''); assert.equal(taskEntries, 0);
    const native = (await readFile(join(root, first.session_ref.slice(8), 'session.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));

    assert.deepEqual(native.at(-1).message.content, []); assert.equal(native.at(-1).message.stopReason, 'stop');
    const row = [...f.records.values()].find(r => r.value.sealedResult)!;

    assert.deepEqual(row.value.sealedResult!.payload, first.result);
    assert.deepEqual(row.value.sealedResult!.receipt, first.result_receipt);
    const count = requests;

    assert.deepEqual(await service.invoke(input, f.binding), first); assert.equal(requests, count);
    const next = await service.invoke({ ...input, invocation_key: 'next', session_ref: first.session_ref }, f.binding);

    assert.equal(next.session_ref, first.session_ref); assert.notDeepEqual(next.result_receipt, first.result_receipt);
    const prefix = await readFile(join(root, first.session_ref.slice(8), 'session.jsonl'), 'utf8');

    assert.equal(prefix.split('\n').filter(s => s.includes('"type":"session"')).length, 1);
    const sealed = row.value.sealedResult!;

    for (const changed of [{ schemaDigest: 'f'.repeat(64) }, { invocation: 'foreign' }, { occurrence: 'stale' }, { contextDigest: 'e'.repeat(64) }]) {
      const wrong = new AgentResult({ ...sealed.binding, ...changed }, { async read() { return sealed; }, async write() { throw Error('must not write'); } }, () => {}, f.binding.signal);

      await assert.rejects(wrong.read(), /binding conflict/); assert(wrong.effectsDenied);
    }

    // Real Pi has submitted and persisted an empty clean final. Neither that
    // text nor a successful tool response can bypass subsequent seal/native checks.
    commentary = 'oversized 🧪 commentary\n'.repeat(10000);

    for (const fault of ['foreign', 'malformed', 'schema', 'interrupted', 'changed-prefix']) {
      const key = 'fault-' + fault;
      const guardedHost = piAgentTurnHost({ root, outputBytes: 1000000, resource: (parent, ref) => host.resource(parent, ref),
        async tools() { return { async call() { throw Error('Read-only policy'); } }; },
        async process(args, options) {
          const output = await agentTurnProcess(args, options);
          const current = [...f.records.values()].find(r => r.value.receipt.resolved.intent.input.invocation_key === key)!;
          const seal = current.value.sealedResult!;

          if (fault === 'foreign') seal.binding.invocation = 'foreign';

          if (fault === 'malformed') seal.receipt.id = '0'.repeat(64);

          if (fault === 'schema') seal.payload = { verdict: 'unknown' };

          if (fault === 'interrupted' || fault === 'changed-prefix') {
            const file = args[args.indexOf('--session') + 1];
            const text = await readFile(file, 'utf8');

            await writeFile(file, fault === 'interrupted' ? text.replace(/"stopReason":"stop"/g, '"stopReason":"aborted"') : text.replace('"type":"session"', '"type":"changed"'));
          }

          return output;
        },
      });
      const guarded = new AgentInvocationService(f.authority, f.recovery, guardedHost);

      await assert.rejects(guarded.invoke({ ...input, invocation_key: key,
        ...(fault === 'changed-prefix' ? { session_ref: next.session_ref } : {}) }, f.binding));
      const current = [...f.records.values()].find(r => r.value.receipt.resolved.intent.input.invocation_key === key)!;

      assert(current.value.sealedResult); assert.equal(current.value.completion, undefined);
      const origin = current.value.sealedResult!.binding.session;
      const failure = await readFile(join(root, origin, 'failure.json'), 'utf8');

      assert.match(failure, fault === 'foreign' ? /binding conflict/ : fault === 'malformed' ? /Corrupt result receipt/
        : fault === 'schema' ? /schema rejected/ : fault === 'interrupted' ? /finish normally/ : /Changed native prefix/);
      const before = requests;

      await assert.rejects(guarded.invoke({ ...input, invocation_key: key,
        ...(fault === 'changed-prefix' ? { session_ref: next.session_ref } : {}) }, f.binding), /uncertain|busy/);
      assert.equal(requests, before, 'bad native/seal evidence cannot authorize replay');
    }

    mode = 'missing';
    const missing = await service.invoke({ ...input, invocation_key: 'missing' }, f.binding);

    assert.equal(missing.text, ''); assert.equal(missing.output_status, 'overflow');
    assert.equal(missing.output_evidence!.text_bytes, Buffer.byteLength(commentary));

    // Metadata shape remains mandatory; overflow alone never implies submission.
    for (const patch of [{ output_evidence: null }, { text: 'clipped' },
      { output_evidence: { ...missing.output_evidence, text_bytes: -1 } },
      { output_evidence: { ...missing.output_evidence, text_sha256: 'corrupt' } }]) {
      assert.equal(agentInvocationOutput.safeParse({ ...missing, ...patch }).success, false);
    }

    assert.equal(missing.result, null); assert.equal(missing.result_receipt, null); assert.equal(missing.validation, 'invalid');
    assert.match(missing.validation_error, /pending/);
    const before = requests;

    assert.deepEqual(await service.invoke({ ...input, invocation_key: 'missing' }, f.binding), missing); assert.equal(requests, before);
    mode = 'submit';
    const failedHost = piAgentTurnHost({ root, outputBytes: 1000000, resource: (path, sources) => host.resource(path, sources),
      async tools() { return { async call() { throw Error('Read-only policy'); } }; },
      async process(args, options) { await agentTurnProcess(args, options);

        throw Error('Later reporting failed'); },
    });
    const failing = new AgentInvocationService(f.authority, f.recovery, failedHost);
    const failedInput = { ...input, invocation_key: 'sealed-reporting-failure' };

    await assert.rejects(failing.invoke(failedInput, f.binding), /host/);
    const failed = [...f.records.values()].find(r => r.value.receipt.resolved.intent.input.invocation_key === failedInput.invocation_key)!;

    assert.deepEqual(failed.value.sealedResult!.payload, { verdict: 'reject' });
    assert.equal(failed.value.completion, undefined, 'missing native verification never becomes completion');
    const failedCount = requests;

    await assert.rejects(failing.invoke(failedInput, f.binding), /uncertain/);
    assert.equal(requests, failedCount, 'sealed reporting failure never replays task work');
  } finally { process.env = previous; server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); }
});
