import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { createToolBridgeCore } from '@tanstack/ai-sandbox';
import { opencodeText } from '@tanstack/ai-opencode';
import type { HarnessHost } from '@tanstack/ai-harness';
import { createPreviewAgents, PreviewSubmission, previewTool, previewSdkTools, type PreviewProvision, type Work } from './preview.js';

const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');
const base = '1'.repeat(40);
const first = '2'.repeat(40);
const second = '3'.repeat(40);
const squash = '4'.repeat(40);
const work: Work = { runId: 'local-task', cwd: '/trusted/repo', repo: 'owner/repo', base };
const changes = (commits = [first]) => ({ taskId: work.runId, changes: [{ repo: work.repo, base, commits }] });
const signal = () => new AbortController().signal;

function fixture(options: { status?: string; wrongSession?: boolean; noTool?: boolean; duplicate?: boolean; discard?: boolean; sdkFailure?: boolean; malformed?: 'before' | 'after'; fresh?: boolean } = {}) {
  const calls = { sdk: 0, open: 0, send: 0, interviews: 0, nativeIds: [] as string[] };
  const provision: PreviewProvision = {
    isolation: 'established', cwd: work.cwd,
    implementer: { sessionId: options.fresh ? '94e6b65a-1369-442b-8998-a298343ca791' : 'claude-original', ...(options.fresh ? { start: 'new' as const } : {}), model: 'explicit-claude-model', options: { tools: [], settingSources: [] },
      async *query({ options: sdkOptions, prompt }) {
        calls.sdk++;

        if (sdkOptions.resume === 'claude-interview' || sdkOptions.sessionId === '275516b5-9073-4ddc-875b-840ea5bedb4a') {
          const interviewId = sdkOptions.sessionId ?? sdkOptions.resume;

          if (options.fresh) assert.equal(sdkOptions.resume, undefined);

          assert.deepEqual(sdkOptions.tools, []);
          assert.deepEqual(sdkOptions.allowedTools, []);
          assert.deepEqual(sdkOptions.mcpServers, {});
          assert.equal(sdkOptions.fallbackModel, undefined);
          assert.equal((await sdkOptions.canUseTool!('Bash', { command: 'forbidden' }, {} as never)).behavior, 'deny');

          yield { type: 'system', subtype: 'init', session_id: interviewId };
          yield { type: 'result', subtype: 'success', is_error: false, session_id: interviewId, result: 'Claude retrospective only' };

          return;
        }

        const expectedSession = provision.implementer.sessionId;

        if (options.fresh && calls.sdk === 1) {
          assert.equal(sdkOptions.sessionId, expectedSession);
          assert.equal(sdkOptions.resume, undefined);
        } else {
          assert.equal(sdkOptions.resume, expectedSession);
          assert.equal(sdkOptions.sessionId, undefined);
        }

        assert.equal(sdkOptions.cwd, work.cwd);
        assert.equal(sdkOptions.model, 'explicit-claude-model');
        const binding = JSON.parse(prompt.split('Trusted admission: ')[1].split('\n')[0]);

        yield { type: 'system', subtype: 'init', session_id: options.wrongSession ? 'replacement' : expectedSession };
        const server = sdkOptions.mcpServers!.preview as { instance: { connect: (transport: unknown) => Promise<void> } };
        const client = new Client({ name: 'offline-test', version: '1' });
        const [a, b] = InMemoryTransport.createLinkedPair();

        await server.instance.connect(a);
        await client.connect(b);

        try {
          if (!options.noTool) {
            if (options.malformed === 'before') assert.equal((await client.callTool({ name: 'submit_implementation', arguments: { ...binding, result: changes(), unexpected: true } })).isError, true);

            const result = await client.callTool({ name: 'submit_implementation', arguments: { ...binding, result: changes(calls.sdk === 1 ? [first] : options.discard ? [second] : [first, second]) }, _meta: { 'claudecode/toolUseId': `native-use-${calls.sdk}` } });

            assert.equal(result.isError === true, options.malformed === 'before');

            if (options.malformed === 'after') assert.equal((await client.callTool({ name: 'submit_implementation', arguments: { ...binding, result: changes(), unexpected: true } })).isError, true);

            if (options.duplicate) assert.equal((await client.callTool({ name: 'submit_implementation', arguments: { ...binding, result: changes() } })).isError, true);
          }
        } finally {
          await client.close();
        }

        yield { type: 'result', subtype: options.sdkFailure ? 'error_during_execution' : 'success', is_error: !!options.sdkFailure, session_id: expectedSession, result: 'APPROVED (ignored)' };
      } },
    reviewer: { sessionId: 'opencode-original', model: 'explicit-opencode-model', adapter: opencodeText('explicit-opencode-model', { directory: work.cwd }),
      host: { async open(harness: any) {
        if (harness.name === 'preview-reviewer-interview') {
          calls.interviews++;
          assert.deepEqual(harness.tools, []);
          assert.equal(harness.adapter.name, 'opencode');
          assert.equal(harness.adapter.model, 'explicit-opencode-model');

          return { send() {
            const operation = Promise.resolve().then(() => {
              harness.middleware[0].onChunk({ context: { run: { runId: 'interview-operation' } } }, { type: 'CUSTOM', name: 'opencode.session-id', value: { sessionId: 'review-interview' } });

              return { text: 'Separate retrospective, not approval' };
            });

            return Object.assign(operation, { id: 'interview-operation', status: () => 'completed', cancel: async () => {} });
          } };
        }

        calls.open++;
        const tools = harness.tools;
        const middleware = harness.middleware[0];

        return { send(prompt: string, input: { inputId: string }) {
          calls.send++;
          const nativeId = `native-operation-${calls.send}`;

          calls.nativeIds.push(nativeId);
          const operation = Promise.resolve().then(async () => {
            const binding = JSON.parse(prompt.split('Trusted admission: ')[1].split('\n')[0]);
            const context = { run: { runId: nativeId } };
            const config = middleware.onConfig({}, { modelOptions: {} });

            assert.equal(config.modelOptions.sessionId, 'opencode-original');
            assert.equal(input.inputId, binding.operationId);
            middleware.onChunk({ context }, { type: 'CUSTOM', name: 'opencode.session-id', value: { sessionId: options.wrongSession ? 'replacement' : 'opencode-original' } });
            const bridge = createToolBridgeCore(tools, { threadId: 'review-thread', context });

            if (!options.noTool) {
              const schema = bridge.listTools()[0].inputSchema as any;

              assert.deepEqual(schema.properties.result.required, ['decision', 'commit', 'feedback']);
              assert.equal(schema.properties.result.additionalProperties, false);
              assert.deepEqual(schema.properties.result.properties.decision.enum, ['approve', 'revise']);

              if (options.malformed === 'before') assert.equal((await bridge.callTool('submit_review', { ...binding, result: { decision: 'approve', commit: squash, feedback: '' }, unexpected: true })).isError, true);

              const response = await bridge.callTool('submit_review', { ...binding, result: { decision: calls.send === 1 ? 'revise' : 'approve', commit: squash, feedback: calls.send === 1 ? 'Add regression coverage' : '' } });

              assert.equal(response.isError === true, options.malformed === 'before');

              if (options.malformed === 'after') assert.equal((await bridge.callTool('submit_review', { ...binding, result: { decision: 'approve', commit: squash, feedback: '' }, unexpected: true })).isError, true);
            }

            return { text: 'approved', structured: { decision: 'approve' } };
          });

          return Object.assign(operation, { id: nativeId, status: () => options.status ?? 'completed', cancel: async () => {} });
        } };
      } } as unknown as Pick<HarnessHost, 'open'> },
    interviews: { implementerSessionId: options.fresh ? '275516b5-9073-4ddc-875b-840ea5bedb4a' : 'claude-interview', reviewerSessionId: 'review-interview', ...(options.fresh ? { implementerStart: 'new' as const } : {}) },
  };

  return { agents: createPreviewAgents(provision), calls, provision };
}

const implementation = (round: number) => ({ work, task: 'Fix a local bug', round, feedback: round ? 'Add regression coverage' : '' });
const review = (round: number) => ({ candidate: { work, changes: changes(round ? [first, second] : [first]), commit: squash }, check: { ok: true, commit: squash, summary: 'Checks passed' }, task: 'Fix a local bug', round });

test('usable host path: SDK MCP implementation, independent Harness bridge review, repairs reuse originals; interviews stay separate', async () => {
  const { agents, calls } = fixture();

  assert.deepEqual(await agents.implement(implementation(0), signal()), changes());
  assert.deepEqual(await agents.review(review(0), signal()), { decision: 'revise', commit: squash, feedback: 'Add regression coverage' });
  assert.deepEqual(await agents.implement(implementation(1), signal()), changes([first, second]));
  assert.equal((await agents.review(review(1), signal())).decision, 'approve');
  assert.equal(calls.open, 1);
  assert.deepEqual(calls.nativeIds, ['native-operation-1', 'native-operation-2']);
  assert.equal(await agents.interview({ runId: work.runId, role: 'reviewer', cwd: work.cwd }, signal()), 'Separate retrospective, not approval');
  assert.equal(calls.interviews, 1);
  assert.equal(calls.send, 2);
  assert.equal(calls.sdk, 2);
  assert.equal(await agents.interview({ runId: work.runId, role: 'implementer', cwd: work.cwd }, signal()), 'Claude retrospective only');
});

test('new Claude conversation creates the known UUID, then repairs resume that exact successful conversation', async () => {
  const { agents, calls } = fixture({ fresh: true });

  assert.deepEqual(await agents.implement(implementation(0), signal()), changes());
  assert.deepEqual(await agents.implement(implementation(1), signal()), changes([first, second]));
  assert.equal(calls.sdk, 2);
  assert.equal(await agents.interview({ runId: work.runId, role: 'implementer', cwd: work.cwd }, signal()), 'Claude retrospective only');
  const failed = fixture({ fresh: true, sdkFailure: true });

  await assert.rejects(failed.agents.implement(implementation(0), signal()));
  await assert.rejects(failed.agents.implement(implementation(1), signal()));
  assert.equal(failed.calls.sdk, 1, 'uncertain first creation is never replayed or resumed');
});

test('malformed then valid and valid then malformed poison both production native paths', async () => {
  for (const malformed of ['before', 'after'] as const) {
    for (const role of ['implementer', 'reviewer'] as const) {
      const { agents } = fixture({ malformed });

      await assert.rejects(role === 'implementer' ? agents.implement(implementation(0), signal()) : agents.review(review(0), signal()));
    }
  }
});

test('provisioning requires actual OpenCode identity/model and rejects every Claude fallback before dispatch', () => {
  const { provision, calls } = fixture();

  for (const adapter of [{} as never, opencodeText('different-model', { directory: work.cwd }), { ...provision.reviewer.adapter, name: 'other' } as never]) {
    assert.throws(() => createPreviewAgents({ ...provision, reviewer: { ...provision.reviewer, adapter } }), /provisioning/);
  }

  for (const fallbackModel of ['different-claude', provision.implementer.model, '']) {
    assert.throws(() => createPreviewAgents({ ...provision, implementer: { ...provision.implementer, options: { ...provision.implementer.options, fallbackModel } } }), /provisioning/);
  }

  assert.equal(calls.sdk, 0);
  assert.equal(calls.open, 0);
});

test('distinct reviewer interview adapter is handed to the empty-tool Harness and mismatches reject', async () => {
  const { provision } = fixture();
  const adapter = opencodeText(provision.reviewer.model, { directory: work.cwd, onPermissionRequest: async () => 'reject' as const });
  const originalOpen = provision.reviewer.host.open;
  let observed = false;

  provision.reviewer.host.open = async (harness, options) => {
    if (harness.name === 'preview-reviewer-interview') {
      observed = true;
      assert.equal(harness.adapter, adapter);
      assert.deepEqual(harness.tools, []);
    } else assert.equal(harness.adapter, provision.reviewer.adapter);

    return originalOpen(harness, options);
  };

  const interviews = { ...provision.interviews, reviewerAdapter: adapter };
  const agents = createPreviewAgents({ ...provision, interviews });

  await agents.review(review(0), signal());
  assert.equal(await agents.interview({ runId: work.runId, role: 'reviewer', cwd: work.cwd }, signal()), 'Separate retrospective, not approval');
  assert.equal(observed, true);
  assert.throws(() => createPreviewAgents({ ...provision, interviews: { ...interviews,
    reviewerAdapter: opencodeText('wrong/model', { directory: work.cwd }) } }), /provisioning/);
});

test('native MCP metadata is accepted without authority; unknown tools and metadata-only binding cannot seal', async () => {
  const cases = [
    { meta: undefined, kind: 'valid' },
    { meta: {}, kind: 'valid' },
    { meta: { 'claudecode/toolUseId': 'synthetic-native-use' }, kind: 'valid' },
    { meta: { operationId: 'untrusted', sessionId: 'untrusted', result: 'approve', 'claudecode/toolUseId': 'synthetic' }, kind: 'valid' },
    { meta: { operationId: 'sdk-operation' }, kind: 'wrong-operation' },
    { meta: {}, kind: 'unknown-tool' },
    { meta: { 'claudecode/toolUseId': 'synthetic' }, kind: 'unknown-tool' },
  ];

  for (const { meta, kind } of cases) {
    const binding = { runId: work.runId, operationId: 'sdk-operation', role: 'implementer' as const, sessionId: 'sdk-session', tool: 'submit_implementation', candidate: null };
    const boundary = new PreviewSubmission(binding, work);
    const server = previewSdkTools(boundary);
    const client = new Client({ name: 'metadata-regression', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();

    boundary.observe('sdk-session');
    await server.instance.connect(a);
    await client.connect(b);

    try {
      const input = { ...binding, result: changes(), ...(kind === 'wrong-operation' ? { operationId: 'wrong' } : {}) };
      const result = await client.callTool({ name: kind === 'unknown-tool' ? 'unregistered_tool' : binding.tool,
        arguments: input, ...(meta === undefined ? {} : { _meta: meta }),
      });

      assert.equal(result.isError === true, kind !== 'valid');

      if (kind === 'valid') assert.deepEqual(boundary.finish('sdk-session', true), changes());
      else {
        const subsequent = await client.callTool({ name: binding.tool, arguments: { ...binding, result: changes() }, _meta: {} });

        assert.equal(subsequent.isError, true, 'invalid request must poison admission, not silently ignore the tool');
        assert.throws(() => boundary.finish('sdk-session', true));
      }
    } finally {
      await Promise.allSettled([client.close(), server.instance.close()]);
    }
  }
});

test('actual SDK tools/list advertises strict Changes schema and rejects nested malformed submissions in either order with metadata', async () => {
  for (const malformedFirst of [true, false]) {
    for (const patch of [
      { operationId: 'stale-operation' }, { sessionId: 'replacement-session' },
      { result: { ...changes(), surprise: true } }, { result: changes(['not-a-sha']) },
      { result: undefined }, { unexpected: true },
    ]) {
    const binding = { runId: work.runId, operationId: 'sdk-operation', role: 'implementer' as const, sessionId: 'sdk-session', tool: 'submit_implementation', candidate: null };
    const boundary = new PreviewSubmission(binding, work);
    const server = previewSdkTools(boundary);
    const client = new Client({ name: 'schema-regression', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();

    boundary.observe('sdk-session');
    await server.instance.connect(a);
    await client.connect(b);

    try {
      const schema = (await client.listTools()).tools[0].inputSchema;

      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(schema.properties.result.required, ['taskId', 'changes']);
      assert.equal(schema.properties.result.additionalProperties, false);
      assert.equal(schema.properties.result.properties.changes.items.additionalProperties, false);
      assert.deepEqual(schema.properties.result.properties.changes.items.required, ['repo', 'base', 'commits']);
      const commitItem = schema.properties.result.properties.changes.items.properties.commits.items;
      const resolvedCommit = commitItem.$ref ? commitItem.$ref.slice(2).split('/').reduce((node: any, key: string) => node[key], schema) : commitItem;

      assert.equal(resolvedCommit.type, 'string');
      assert.equal(typeof resolvedCommit.pattern, 'string');
      const valid = { ...binding, result: changes() };
      const malformed = { ...valid, ...patch };
      const attempts = malformedFirst ? [malformed, valid] : [valid, malformed];
      const results = [];

      for (const [index, input] of attempts.entries()) results.push(await client.callTool({ name: binding.tool, arguments: input,
        _meta: index === 0 ? {} : { 'claudecode/toolUseId': 'regression-use', operationId: binding.operationId },
      }));

      assert.equal(results[0].isError === true, malformedFirst);
      assert.equal(results[1].isError, true);
      assert.throws(() => boundary.finish('sdk-session', true));
    } finally {
      await Promise.allSettled([client.close(), server.instance.close()]);
    }
    }
  }
});

test('text, failed/unsettled turns, session replacement and duplicate tool calls cannot seal SDK output', async () => {
  for (const options of [{ noTool: true }, { wrongSession: true }, { duplicate: true }, { sdkFailure: true }]) {
    const { agents, calls } = fixture(options);

    await assert.rejects(agents.implement(implementation(0), signal()));
    await assert.rejects(agents.implement(implementation(1), signal()), /Unexpected/);
    assert.equal(calls.sdk, 1, 'uncertain turn must never replay');
  }
});

test('Harness structured/text approval is ignored without submitted input and settled native status', async () => {
  for (const options of [{ noTool: true }, { wrongSession: true }, { status: 'running' }, { status: 'cancelled' }]) {
    const { agents } = fixture(options);

    await assert.rejects(agents.review(review(0), signal()));
  }
});

test('real bridge rejects wrong operation, session, role, tool, candidate, unknown keys and malformed input', async () => {
  for (const patch of [{ operationId: 'stale' }, { sessionId: 'replacement' }, { role: 'implementer' }, { tool: 'submit_implementation' }, { candidate: first }, { result: { decision: 'approve', commit: first, feedback: '' } }, { extra: 'forbidden' }, { result: undefined }]) {
    const binding = { runId: work.runId, operationId: 'review-op', role: 'reviewer' as const, sessionId: 'review-session', tool: 'submit_review', candidate: squash };
    const boundary = new PreviewSubmission(binding, work);

    boundary.observe('review-session');
    const bridge = createToolBridgeCore([previewTool(boundary)], { threadId: 'thread', context: { run: { runId: 'review-op' } } });
    const result = await bridge.callTool('submit_review', { ...binding, result: { decision: 'approve', commit: squash, feedback: '' }, ...patch });

    assert.equal(result.isError, true);
    assert.throws(() => boundary.finish('review-session', true));
  }

  const binding = { runId: work.runId, operationId: 'review-op', role: 'reviewer' as const, sessionId: 'review-session', tool: 'submit_review', candidate: squash };
  const boundary = new PreviewSubmission(binding, work);

  boundary.observe('review-session');
  const stale = createToolBridgeCore([previewTool(boundary)], { threadId: 'thread', context: { run: { runId: 'stale-native-operation' } } });

  assert.equal((await stale.callTool('submit_review', { ...binding, result: { decision: 'approve', commit: squash, feedback: '' } })).isError, true);
  assert.throws(() => boundary.finish('review-session', true));
});

test('repair cannot discard history; wrong checked tree and task cwd fail before dispatch; abort prevents launch', async () => {
  const { agents, calls } = fixture({ discard: true });

  await agents.implement(implementation(0), signal());
  await assert.rejects(agents.implement(implementation(1), signal()), /discarded/);
  await assert.rejects(agents.review(review(1), signal()), /Unexpected/);
  assert.equal(calls.open, 0);
  const fresh = fixture();

  await assert.rejects(fresh.agents.review({ ...review(0), check: { ok: true, commit: first, summary: '' } }, signal()), /mismatch/);
  await assert.rejects(fresh.agents.implement({ ...implementation(0), work: { ...work, cwd: '/other' } }, signal()), /Unexpected/);
  const abort = new AbortController();

  abort.abort();
  await assert.rejects(fresh.agents.implement(implementation(0), abort.signal));
  assert.equal(fresh.calls.sdk, 0);
  assert.equal(fresh.calls.open, 0);
  assert.throws(() => createPreviewAgents(undefined as never), /provisioning/);
});
