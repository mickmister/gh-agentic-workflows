import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { piAgentTurnHost } from '../src/agent-invocation.ts';
import { agentTurnProcess } from '../src/agent-turn-process.ts';
import { NativeFailure } from '../src/native-failure.ts';

test('actual pinned Pi text print completes streamed read/write workload that exceeds old JSON transport cap', { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-print-')), previous = { ...process.env };
  const payload = 'source-content-'.repeat(3000); let final = 'Verified final result';
  let requests = 0, toolCalls = 0;
  const server = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    const input = JSON.parse(body); requests++;
    const completed = input.messages.filter((m: any) => m.role === 'tool').length;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: unknown, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'print-fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    if (completed >= 2) { send({ role: 'assistant', content: final }, 'stop'); }
    else {
      const args = JSON.stringify({ area: 'fixture', operation: completed ? 'write' : 'read', args: completed ? { content: payload } : { path: 'fixture.txt' } });
      send({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${completed}`, type: 'function', function: { name: 'workspace_operation', arguments: '' } }] });
      // Many small provider deltas each acquire JSON event framing; canonical
      // session keeps only completed messages/tool results, not delta frames.
      for (let offset = 0; offset < args.length; offset += 5) send({ tool_calls: [{ index: 0, function: { arguments: args.slice(offset, offset + 5) } }] });
      send({}, 'tool_calls');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback-only',
      WORKFLOW_MODEL_METADATA: JSON.stringify({ fixture: { reasoning: false, contextWindow: 128000, maxTokens: 16000 } }) });
    const host = (old: boolean, outputBytes = 1000000) => piAgentTurnHost({ root: join(root, old ? 'json' : 'text'), outputBytes,
      async resource() { throw Error('unused'); },
      ...(old ? { process: (args: string[], options: Parameters<typeof agentTurnProcess>[1]) => {
        const changed = [...args]; const index = changed.indexOf('--mode'); assert.equal(changed[index + 1], 'text'); changed[index + 1] = 'json';
        return agentTurnProcess(changed, options);
      } } : {}),
      async tools() { return { async call(call) {
        toolCalls++;
        if (call.args.operation === 'read') return { content: payload };
        assert.equal(call.args.operation, 'write'); assert.equal(call.args.args.content, payload);
        await writeFile(join(root, 'written.txt'), call.args.args.content); return { written: true };
      } }; },
    });
    const input = { origin: 'd'.repeat(64), model: 'fixture', prompt: { text: 'Read then write fixture and return final result' }, policy: {},
      deadline: Date.now() + 45000, signal: new AbortController().signal, async authorize() {} } as any;
    await assert.rejects(host(true).run(input), error => { assert(error instanceof NativeFailure); assert.equal(error.kind, 'output-bound'); return true; });
    const failure = JSON.parse(await readFile(join(root, 'json', input.origin, 'failure.json'), 'utf8'));
    assert(failure.primary.facts.observedBytes > 1000000);
    const turn = await host(false).run(input);
    assert.equal(turn.text, final); assert.equal(turn.validation, 'not-requested'); assert(turn.nativeId);
    assert.equal(await readFile(join(root, 'written.txt'), 'utf8'), payload);
    const rows = turn.prefix.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.filter(row => row.type === 'message' && row.message?.role === 'toolResult').length, 2);
    assert(Buffer.byteLength(turn.prefix) < 2048000);
    const capture = JSON.parse(await readFile(join(root, 'text', input.origin, 'capture.json'), 'utf8'));
    assert.equal(capture.stdout.trim(), final); assert(Buffer.byteLength(capture.stdout + capture.stderr) < 1000000);
    assert(requests >= 5); assert(toolCalls >= 3);
    final = 'oversized-final-'.repeat(200);
    await assert.rejects(host(false, 1000).run({ ...input, origin: 'e'.repeat(64) }), error => {
      assert(error instanceof NativeFailure); assert.equal(error.kind, 'output-bound'); return true;
    });
    const oversized = JSON.parse(await readFile(join(root, 'text', 'e'.repeat(64), 'failure.json'), 'utf8'));
    assert(oversized.primary.facts.observedBytes > 1000);
  } finally {
    process.env = previous; server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); await rm(root, { recursive: true, force: true });
  }
});
