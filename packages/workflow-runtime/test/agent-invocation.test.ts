import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { invocationFixture } from '../../workflow-tools/test/agent-invocation.test.ts';
import { AgentInvocationService } from '../../workflow-tools/src/agent-invocation.ts';
import { piAgentTurnHost, serveAgentInvocation, verifyAgentTurn } from '../src/agent-invocation.ts';
import { workerDispatcher } from '../src/worker-operations.ts';
import { agentTurnProcess } from '../src/agent-turn-process.ts';

// Evidence remains private when requested; only deterministic loopback responses are used.
test('native installed package invokes fresh, continued and independent Pi sessions with retained replay', { skip: !process.env.SPECKIT_CLI, timeout: 120000 }, async () => {
  const root = await mkdtemp(join(process.env.AGENT_INVOCATION_EVIDENCE ?? tmpdir(), 'agent-turn-'));
  const previous = { ...process.env }, requests: any[] = []; let holdProvider = false, canceledConnection = false;
  let commentary = '';
  let submitted = { summary: 'sealed' };
  const server = createServer(async (req, res) => {
    let body = '';

    for await (const part of req) body += part;
    const payload = JSON.parse(body);

    requests.push(payload);
    await writeFile(join(root, 'requests.json'), JSON.stringify(requests));

    if (holdProvider) { res.on('close', () => canceledConnection = true);

      return; }

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const last = payload.messages.findLastIndex((m: any) => m.role === 'user');
    const done = payload.messages.slice(last + 1).some((m: any) => m.role === 'tool');

    if (done) assert(JSON.stringify(payload.messages.at(-1)).includes('receipt'));

    const delta = done ? { role: 'assistant', content: commentary } : { role: 'assistant', tool_calls: [{ index: 0, id: 'submit', type: 'function', function: { name: 'agent_result_submit', arguments: JSON.stringify({ key: 'primary', payload: submitted }) } }] };

    res.end(`data: ${JSON.stringify({ id: 'loopback', choices: [{ index: 0, delta, finish_reason: done ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  let bridge: Awaited<ReturnType<typeof serveAgentInvocation>> | undefined;

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback-only', WORKFLOW_MODEL_METADATA: JSON.stringify({ fixture: { reasoning: false, contextWindow: 128000, maxTokens: 1000 } }) });
    const f = await invocationFixture();
    const host = piAgentTurnHost({ root: join(root, 'sessions'), outputBytes: 1000000, resource: f.host.resource.bind(f.host),
      async tools() { return { async call() { throw new Error('No operator tools admitted'); } }; } });
    const service = new AgentInvocationService(f.authority, f.recovery, host);

    bridge = await serveAgentInvocation(join(root, 'invoke.sock'), service, f.binding, async () => {});
    const project = join(root, 'project');

    await mkdir(join(project, '.specify/workflows'), { recursive: true });
    const cli = (args: string[]) => new Promise<string>((resolve, reject) => {
      const child = spawn(process.env.SPECKIT_CLI!, args, { cwd: project, env: { ...process.env, HOME: project,
        WORKFLOW_TOOL_SOCKET: bridge!.socket, WORKFLOW_TOOL_TOKEN: bridge!.token }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';

      child.stdout.on('data', b => out += b); child.stderr.on('data', b => err += b);
      child.once('error', reject); child.once('close', async code => { await writeFile(join(root, `cli-${Date.now()}.json`), JSON.stringify({ args, code, out, err })); code === 0 ? resolve(out) : reject(new Error(err + out)); });
    });

    await cli(['workflow', 'add', new URL('../resources/spec-kit/agent-invocation', import.meta.url).pathname, '--dev']);

    const run = async (key: string, session = '', payload = '', workflow = 'agent-invocation') => {
      const yaml = `schema_version: '1.0'\nworkflow: {id: authored-parent, name: Authored, version: '0.0.1'}\nsteps:\n  - id: any-authored-label\n    type: workflow\n    workflow: ${workflow}\n    input:\n      execution_ref: '${f.binding.execution}'\n      invocation_key: '${key}'\n      logical_generation: candidate-1\n      harness: pi\n      model: fixture\n      prompt_ref: package/prompt.md\n      session_ref: '${session}'\n      payload: '${payload}'\n  - id: consume-explicit-output\n    type: shell\n    strict: true\n    env:\n      SESSION: '{{ steps.any-authored-label.output.session-ref }}'\n      TEXT: '{{ steps.any-authored-label.output.text }}'\n    run: 'printf "%s\\n%s" "$SESSION" "$TEXT" > received.txt'\n`;
      const file = join(project, 'parent.yml');

      await writeFile(file, yaml);
      const outcome = JSON.parse(await cli(['workflow', 'run', file, '--json']));

      assert.equal(outcome.status, 'completed', JSON.stringify(outcome));
      const checkpoint = JSON.parse(await readFile(join(project, '.specify/workflows/runs', outcome.run_id, 'state.json'), 'utf8'));
      const output = checkpoint.step_results['any-authored-label'].output;
      const row = [...f.records.values()].find(row => row.value.receipt.resolved.intent.input.invocation_key === key)!;
      const retained = row.value.receipt.result!;

      for (const field of ['session_ref', 'result', 'result_receipt', 'text', 'output_status', 'output_evidence', 'validation', 'validation_error']) {
        assert.deepEqual(output[field.replaceAll('_', '-')], retained[field], `installed resource preserves ${field}`);
      }

      const [ref, text] = (await readFile(join(project, 'received.txt'), 'utf8')).split('\n');

      assert.equal(text, '');

      return ref;
    };

    const first = await run('first', '', 'first dynamic payload');

    assert.equal(requests.length, 2);
    const sealed = f.records.get(first.slice(8))!.value.sealedResult!;

    assert.deepEqual(sealed.payload, { summary: 'sealed' }); assert(sealed.receipt.id);
    assert.equal(await run('first', '', 'first dynamic payload'), first); assert.equal(requests.length, 2, 'duplicate does not reach provider');
    assert.equal(await run('continued', first, 'second dynamic payload'), first); assert.equal(requests.length, 4);
    const independent = await run('independent');

    assert.notEqual(independent, first); assert.equal(requests.length, 6);
    assert(JSON.stringify(requests[0].messages).includes('first dynamic payload'));
    assert(JSON.stringify(requests[2].messages).includes('second dynamic payload'));
    await assert.rejects(run('first', '', 'conflicting payload'));
    assert.equal(requests.length, 6);
    assert(requests[2].messages.some((message: any) => message.role === 'tool' && message.content.includes('receipt')), 'provider sees previous receipt');
    const firstRows = (await readFile(join(root, 'sessions', first.slice(8), 'session.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
    const finals = firstRows.filter(row => row.type === 'message' && row.message?.role === 'assistant' && row.message.stopReason === 'stop');

    assert.equal(finals.length, 2); assert(finals.every(row => row.message.content.length === 0), 'real pinned Pi persisted empty native finals');
    assert(!requests[4].messages.some((message: any) => message.role === 'assistant'), 'independent session has no inherited messages');
    assert(!JSON.stringify(requests.map(request => request.tools)).includes('workspace_workers'));
    const firstHeader = JSON.parse((await readFile(join(root, 'sessions', first.slice(8), 'session.jsonl'), 'utf8')).split('\n')[0]);
    const independentHeader = JSON.parse((await readFile(join(root, 'sessions', independent.slice(8), 'session.jsonl'), 'utf8')).split('\n')[0]);

    assert.notEqual(firstHeader.id, independentHeader.id);
    // Submission precedes the oversized optional commentary. Exercise the actual
    // installed resource, not just a schema parse or the service return value.
    commentary = 'durable commentary 🧪\n'.repeat(10000);
    submitted = { summary: 'full structured payload 🧪'.repeat(7000) };
    const oversized = await run('sealed-overflow');
    const output = f.records.get(oversized.slice(8))!.value.receipt.result!;

    assert.equal(output.output_status, 'overflow'); assert.equal(output.text, '');
    assert.equal(output.validation, 'not-requested'); assert.deepEqual(output.result, submitted);
    assert.deepEqual(output.result_receipt, f.records.get(oversized.slice(8))!.value.sealedResult!.receipt);
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');

    assert.deepEqual(output.output_evidence, { text_bytes: Buffer.byteLength(commentary), text_sha256: sha(commentary),
      result_bytes: Buffer.byteLength(JSON.stringify(submitted)), result_sha256: sha(JSON.stringify(submitted)) });
    const transcript = await readFile(join(root, 'sessions', oversized.slice(8), 'session.jsonl'), 'utf8');
    const final = JSON.parse(transcript.trimEnd().split('\n').at(-1)!);

    assert.equal(final.message.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n'), commentary);
    const before = requests.length;

    assert.equal(await run('sealed-overflow'), oversized); assert.equal(requests.length, before);
    commentary = ''; submitted = { summary: 'continued after overflow' };
    assert.equal(await run('after-overflow', oversized), oversized);
    assert.equal(requests.length, before + 2);
    const continuedTranscript = await readFile(join(root, 'sessions', oversized.slice(8), 'session.jsonl'), 'utf8');

    assert(continuedTranscript.startsWith(transcript), 'complete overflow prefix survives continuation');
    assert.deepEqual(f.records.get(oversized.slice(8))!.value.receipt.result, output, 'origin result is not lost on continuation');
    // Public engine timeout in a private fixture copy: outer timeout kills exec client,
    // disconnect reaches service, owned in-flight Pi is stopped. Maintained package unchanged.
    const cancelPackage = join(root, 'cancel-package');

    await cp(new URL('../resources/spec-kit/agent-invocation', import.meta.url), cancelPackage, { recursive: true });
    const definition = join(cancelPackage, 'workflow.yml');

    await writeFile(definition, (await readFile(definition, 'utf8')).replace('id: agent-invocation', 'id: invocation-cancel').replace('timeout: 2147480', 'timeout: 4'));
    await cli(['workflow', 'add', cancelPackage, '--dev']);
    holdProvider = true;
    await assert.rejects(run('outer-cancel', '', 'held inference', 'invocation-cancel'));
    await bridge.quiesce(AbortSignal.timeout(5000));
    assert(canceledConnection, 'outer native timeout disconnected actual in-flight inference');
    const canceled = [...f.records.values()].find(row => row.value.receipt.resolved.intent.input.invocation_key === 'outer-cancel')!;

    assert.equal(canceled.value.phase, 'attempted'); assert.equal(canceled.value.completion, undefined);
    await writeFile(join(root, 'admissions.json'), JSON.stringify([...f.records.entries()]));
  } finally { await bridge?.quiesce(); await bridge?.close(); server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); process.env = previous; }
});

test('Pi adapter validates explicit judge shape and freshly narrows tools on continuation', { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(process.env.AGENT_INVOCATION_EVIDENCE ?? tmpdir(), 'agent-judge-'));
  const previous = { ...process.env }; let answer = '{"verdict":"reject"}', providerEntries = 0;
  const server = createServer(async (req, res) => { let body = '';

    for await (const part of req) body += part;
    const payload = JSON.parse(body);

    providerEntries++;
    const userIndex = payload.messages.findLastIndex((m: any) => m.role === 'user');
    const toolDone = payload.messages.slice(userIndex + 1).some((m: any) => m.role === 'tool');
    const delta = toolDone ? { role: 'assistant', content: answer } : { role: 'assistant', content: '', tool_calls: [{ index: 0, id: 'fixture-write', type: 'function', function: { name: 'workspace_operation', arguments: JSON.stringify({ area: 'source', operation: 'write', args: { path: 'file', text: 'fixture' } }) } }] };

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'loopback', choices: [{ index: 0, delta, finish_reason: toolDone ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback-only' });
    const f = await invocationFixture(); let handlerEntries = 0, denied = 0, activeEntries = 0;
    const host = piAgentTurnHost({ root: join(root, 'sessions'), outputBytes: 1000000, resource: f.host.resource.bind(f.host),
      async tools(policy) {
        const allowed = policy ? JSON.parse(policy.text).allowed : [];

        if (allowed.some((name: string) => !['read', 'write'].includes(name))) throw new Error('Operator ceiling');

        return workerDispatcher(allowed, { async call() { handlerEntries++;

            return { ok: true }; } });
      },
    });
    const pin = { repository: 'test/deployment', commit: 'a'.repeat(40), path: 'prompt.md' };
    const schema = { pin: { ...pin, path: 'judge.json' }, text: JSON.stringify({ type: 'object', properties: { verdict: { enum: ['approve', 'reject'] } }, required: ['verdict'], additionalProperties: false }) };
    // The actual Pi extension calls the authenticated tool server in each turn.
    const common = { prompt: { pin, text: 'Return explicit judge JSON' }, schema, model: 'fixture', deadline: Date.now() + 30000,
      signal: new AbortController().signal, authorize: async () => { activeEntries++; },
      submission: { binding: { invocation: 'test', session: 'origin', occurrence: 'turn', contextDigest: 'a'.repeat(64), schemaDigest: 'b'.repeat(64) }, async read() { return undefined; }, async write() { throw new Error('No durable store in prose-only fixture'); } } };
    const first = await host.run({ ...common, origin: '1'.repeat(64), policy: { pin, text: '{"allowed":["read","write"]}' } });

    assert.equal(first.result, null); assert.equal(first.validation, 'invalid', 'final JSON cannot submit');
    answer = '{"verdict":"unknown"}';
    const invalid = await host.run({ ...common, origin: '1'.repeat(64), prior: first.prefix, nativeId: first.nativeId, policy: { pin, text: '{"allowed":["read"]}' } });

    assert.equal(invalid.validation, 'invalid'); assert.match(invalid.validation_error!, /receipt required/);
    assert.equal(providerEntries, 4); assert(activeEntries >= 4);
    await assert.rejects(host.run({ ...common, origin: '2'.repeat(64), policy: { pin, text: '{"allowed":["delegate"]}' } }), /host/);
    assert.match(await readFile(join(root, 'sessions', '2'.repeat(64), 'failure.json'), 'utf8'), /ceiling/);
    assert.equal(providerEntries, 4);
    assert.equal(handlerEntries, 1, 'write enters first turn only'); assert.equal(denied, 0, 'narrowed continuation rejects write in the shared schema before dispatch');
  } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); process.env = previous; }
});

test('service retains missing submissions without final-JSON fallback, including scalar schemas', { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(process.env.AGENT_INVOCATION_EVIDENCE ?? tmpdir(), 'result-repair-'));
  const previous = { ...process.env }; let answer = '{"verdict":"unknown"}', entries = 0;
  const server = createServer(async (req, res) => { for await (const _ of req) {}

    entries++;
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ id: 'repair', choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback-only' });
    const f = await invocationFixture(); let schema = '{"type":"object","properties":{"verdict":{"enum":["reject"]}},"required":["verdict"]}';
    const host = piAgentTurnHost({ root, outputBytes: 1000000,
      async resource(parent, ref) { const value = await f.host.resource(parent, ref);

        return ref === 'schema.json' ? { ...value, text: schema } : value; },
      async tools() { return { async call() { throw new Error('No tools'); } }; },
    });
    const service = new AgentInvocationService(f.authority, f.recovery, host);
    const input = { ...f.input, result_schema_ref: 'schema.json' };
    const invalid = await service.invoke(input, f.binding);

    assert.equal(invalid.validation, 'invalid');
    assert.deepEqual(await service.invoke(input, f.binding), invalid); assert.equal(entries, 1);
    answer = '{"verdict":"reject"}';
    const repaired = await service.invoke({ ...input, invocation_key: 'repair', session_ref: invalid.session_ref, payload: 'Repair the JSON format only' }, f.binding);

    assert.equal(repaired.validation, 'invalid'); assert.equal(repaired.result, null);
    schema = '{"type":"boolean"}'; answer = 'false';
    const scalar = await service.invoke({ ...input, invocation_key: 'scalar' }, f.binding);

    assert.equal(scalar.validation, 'invalid'); assert.equal(scalar.result, null);

    for (const [type, text, expected] of [['null', 'null', null], ['array', '[1,"two"]', [1, 'two']]] as const) {
      schema = JSON.stringify(type === 'array' ? { type, items: {} } : { type }); answer = text;
      const output = await service.invoke({ ...input, invocation_key: type }, f.binding);

      assert.equal(output.validation, 'invalid'); assert.equal(output.result, null); assert.notEqual(expected, undefined);
    }

    schema = '{"type":"not-a-json-type"}';
    await assert.rejects(service.invoke({ ...input, invocation_key: 'invalid-schema' }, f.binding));
    await assert.rejects(service.invoke({ ...f.input, invocation_key: 'unsupported', harness: 'unknown' }, f.binding), /Unsupported agent harness/);
    assert.equal(entries, 5);
    assert(![...f.records.values()].some(row => row.value.receipt.resolved.intent.input.invocation_key === 'invalid-schema'));
  } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); process.env = previous; }
});

test('actual Pi inference and tool cancellation join cooperative work and fence unresolved callbacks', { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(process.env.AGENT_INVOCATION_EVIDENCE ?? tmpdir(), 'lifecycle-'));
  const previous = { ...process.env }; let mode = 'inference', entered!: () => void;
  let handlerEntered!: () => void, cleaned = false, handlerCount = 0, providerClosed = false;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {}

    if (mode === 'inference' || mode === 'stale') { res.on('close', () => providerClosed = true); entered();

      return; }

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'cancel', choices: [{ index: 0, delta: { role: 'assistant', content: '', tool_calls: [{ index: 0, id: 'held', type: 'function', function: { name: 'workspace_operation', arguments: '{"area":"source","operation":"read","args":{"path":"file"}}' } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback-only' });

    for (const behavior of ['inference', 'cooperative', 'unresolved', 'stale']) {
      mode = behavior; cleaned = false;
      const f = await invocationFixture(); const controller = new AbortController();
      const providerStarted = new Promise<void>(ok => entered = ok), toolStarted = new Promise<void>(ok => handlerEntered = ok);
      const host = piAgentTurnHost({ root: join(root, behavior), outputBytes: 1000000, resource: f.host.resource.bind(f.host),
        async tools() { return workerDispatcher(['read'], { async call(_call, signal) {
          handlerCount++; handlerEntered();

          if (behavior === 'unresolved') return new Promise(() => {});

          await new Promise<void>(ok => { signal.addEventListener('abort', () => ok(), { once: true });

                if (signal.aborted) ok(); });
          await new Promise(ok => setTimeout(ok, 30)); cleaned = true;

              throw new Error('handler canceled and joined');
        } }); },
      });
      const service = new AgentInvocationService(f.authority, f.recovery, host);
      const pending = service.invoke(f.input, { ...f.binding, signal: controller.signal });
      // Attach rejection observer before cancellation.
      const rejected = assert.rejects(pending, behavior === 'unresolved' ? /unresolved-effects/ : /canceled/);

      await (behavior === 'inference' || behavior === 'stale' ? providerStarted : toolStarted);

      if (behavior === 'stale') {
        const parent = f.records.get(f.binding.execution)!;

        parent.value.recovery = { ...parent.value.recovery!, owner: '11111111-1111-4111-8111-111111111111', fence: 2, continuations: 1 };
      } else controller.abort(new Error('test canceled'));

      await rejected;
      const attemptedOrigin = [...f.records.values()].find(row => row.value.nativeAttempts)?.value.nativeAttempts?.origins[0];

      assert(attemptedOrigin);
      const failure = JSON.parse(await readFile(join(root, behavior, attemptedOrigin, 'failure.json'), 'utf8'));

      assert.equal(failure.status, 'failed');

      if (behavior === 'unresolved') assert(failure.secondary.some((entry: any) => entry.kind === 'unresolved-effects'));

      if (behavior === 'cooperative') assert(cleaned, 'handler cleanup joined before service returned');

      const child = [...f.records.values()].find(row => row.value.receipt.resolved.intent.input.invocation_key === 'first')!;

      assert.equal(child.value.phase, 'attempted'); assert.equal(child.value.completion, undefined);
      await assert.rejects(service.invoke(f.input, f.binding), behavior === 'stale' ? /Stale/ : /uncertain/);
    }

    assert(providerClosed, 'owned inference connection closed'); assert.equal(handlerCount, 2);
  } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); process.env = previous; }
});

test('large-output durable overflow retains native evidence and supports explicit same-session repair', { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(process.env.AGENT_INVOCATION_EVIDENCE ?? tmpdir(), 'output-overflow-'));
  const previous = { ...process.env }; let answer = JSON.stringify('x'.repeat(2100000)), entries = 0;
  const server = createServer(async (req, res) => { for await (const _ of req) {}

    entries++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'overflow', choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });

  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));

  try {
    Object.assign(process.env, { INFERENCE_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v1`, INFERENCE_API_KEY: 'loopback-only' });
    const f = await invocationFixture();

    process.env.WORKFLOW_MODEL_METADATA = JSON.stringify({ fixture: { reasoning: false, contextWindow: 4000000, maxTokens: 1000000 } });
    const host = piAgentTurnHost({ root, outputBytes: 3000000,
      async resource(parent, ref) { const value = await f.host.resource(parent, ref);

        return ref === 'schema.json' ? { ...value, text: '{"type":"string"}' } : value; },
      async tools() { return { async call() { throw new Error('No tools'); } }; },
    });
    const service = new AgentInvocationService(f.authority, f.recovery, host);
    const input = { ...f.input, payload: 'p'.repeat(32000), result_schema_ref: 'schema.json' };
    const output = await service.invoke(input, f.binding);

    assert.equal(output.output_status, 'overflow'); assert.equal(output.validation, 'invalid'); assert.equal(output.text, '');
    assert.equal(output.output_evidence!.text_bytes, 2100002);
    assert.deepEqual(await service.invoke(input, f.binding), output); assert.equal(entries, 1);
    const origin = output.session_ref.slice(8);
    const session = await readFile(join(root, origin, 'session.jsonl'), 'utf8');

    assert(Buffer.byteLength(session) > 2048000);
    assert(session.split('\n').some(row => Buffer.byteLength(row) > 2000000));
    assert(session.includes('x'.repeat(2100000)), 'raw output retained only in private native evidence');
    answer = '"small repaired result"';
    const repaired = await service.invoke({ ...input, invocation_key: 'repair', session_ref: output.session_ref, payload: 'Return a short string' }, f.binding);

    assert.equal(repaired.output_status, 'inline'); assert.equal(repaired.validation, 'invalid');
    assert.equal(repaired.result, null); assert.equal(entries, 2);
    assert.equal(repaired.session_ref, output.session_ref);
    const continued = await readFile(join(root, origin, 'session.jsonl'), 'utf8');

    assert(continued.startsWith(session), 'large exact prefix survives native resume');
    assert.equal(JSON.parse(continued.split('\n')[0]).id, JSON.parse(session.split('\n')[0]).id);
    await writeFile(join(root, 'admissions.json'), JSON.stringify([...f.records.entries()]));
  } finally { server.closeAllConnections(); await new Promise<void>(ok => server.close(() => ok())); process.env = previous; }
});

test('current-turn verifier accepts optional empty commentary but rejects old success, identity/model mismatch, interruption and changed prefix', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const line = (value: object) => JSON.stringify(value) + '\n';
  const header = line({ type: 'session', id });
  const user = line({ type: 'message', message: { role: 'user', content: 'turn' } });
  const assistant = (text: string, model = 'fixture', stopReason = 'stop') => line({ type: 'message', message: { role: 'assistant', model, stopReason, content: [{ type: 'text', text }] } });
  const prior = header + user + assistant('old');

  assert.throws(() => verifyAgentTurn(prior + user, prior, 'fixture', id));
  assert.throws(() => verifyAgentTurn(prior + user + assistant('new', 'other'), prior, 'fixture', id), /model/);
  assert.equal(verifyAgentTurn(prior + user + assistant(''), prior, 'fixture', id).text, '');
  assert.throws(() => verifyAgentTurn(prior + user + assistant('', 'fixture', 'aborted'), prior, 'fixture', id), /finish normally/);
  assert.throws(() => verifyAgentTurn(prior + user + assistant('', 'fixture', 'error'), prior, 'fixture', id), /finish normally/);
  assert.throws(() => verifyAgentTurn(prior + user + assistant('', 'fixture', 'aborted') + assistant(''), prior, 'fixture', id), /cancellation/);
  assert.throws(() => verifyAgentTurn(prior + user + assistant(''), prior, 'fixture', '22222222-2222-4222-8222-222222222222'), /identity/);
  assert.throws(() => verifyAgentTurn(prior + user + user + assistant(''), prior, 'fixture', id), /one current user/);
  assert.throws(() => verifyAgentTurn(header + user + assistant('new'), prior, 'fixture', id), /prefix/);
  assert.equal(verifyAgentTurn(prior + user + assistant('recovered', 'fixture', 'error') + assistant('new'), prior, 'fixture', id).text, 'new');
});

test('owned process cancellation and parent deadline stop work, verbose output does not', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-bounds-'));
  const options = { cwd: root, env: process.env, deadline: Date.now() + 10000, bytes: 100, signal: new AbortController().signal, prompt: '' };
  const verbose = await agentTurnProcess(['-e', 'process.stdout.write("x".repeat(1100000))'], options);

  assert.equal((await readFile(verbose.logs!.stdout)).length, 1100000);
  await assert.rejects(agentTurnProcess(['-e', 'setInterval(()=>{},1000)'], { ...options, deadline: Date.now() + 50 }), /deadline/);
  const controller = new AbortController(); const pending = agentTurnProcess(['-e', 'setInterval(()=>{},1000)'], { ...options, signal: controller.signal });

  controller.abort(new Error('explicit cancellation')); await assert.rejects(pending, /canceled/);
});
