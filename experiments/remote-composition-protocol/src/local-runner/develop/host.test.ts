import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { Ctx } from '@tanstack/workflow-core';
import { defineWorkflowRuntime, inMemoryWorkflowExecutionStore } from '@tanstack/workflow-runtime';
import { createToolBridgeCore } from '@tanstack/ai-sandbox';
import { opencodeText } from '@tanstack/ai-opencode';
import type { HarnessHost } from '@tanstack/ai-harness';
import type { PreviewProvision } from '../../agent-transport/preview.js';
import type { PreviewHost } from '../../task-workspace/preview.js';
import type { Candidate, Review } from './contracts.js';
import { createPreviewDevelop } from './host.js';

// Same public MCP client + bridge dispatch seams as agent-transport/preview.test.ts.
// Only conversation responses are controlled. No SDK query or provider is launched.
const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
const { Client } = sdkRequire('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = sdkRequire('@modelcontextprotocol/sdk/inMemory.js');
const exec = promisify(execFile);
const toolEnv = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };
const positive = "const assert = require('node:assert/strict'); const sum = require('./sum.cjs'); assert.equal(sum(2, 3), 5);\n";
const repaired = "module.exports = (a, b) => a + b;\n";

async function files(root: string, prefix = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};

  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);

    if (entry.isDirectory()) Object.assign(result, await files(root, path));
    else result[path] = createHash('sha256').update(await readFile(join(root, path))).digest('hex');
  }

  return result;
}

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, denyAuthority = false) {
  const cwd = await mkdtemp(join(process.env.WIRE_EVIDENCE ?? tmpdir(), 'wire-develop-git-'));

  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
    cwd, env: { ...toolEnv, HOME: '/nonexistent-wire-test', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0',
      GIT_AUTHOR_NAME: 'Offline test', GIT_AUTHOR_EMAIL: 'offline@localhost', GIT_COMMITTER_NAME: 'Offline test', GIT_COMMITTER_EMAIL: 'offline@localhost' },
  })).stdout.trim();

  await git('init', '-b', 'destination');
  await writeFile(join(cwd, 'sum.cjs'), 'module.exports = () => 0;\n');
  await writeFile(join(cwd, 'check.cjs'), positive);
  await git('add', '.');
  await git('commit', '-m', 'disposable baseline');
  const base = await git('rev-parse', 'HEAD');

  await git('checkout', '-b', 'worker');
  const input = { runId: 'combined-preview', workspace: cwd, task: 'Implement addition for positive and negative integers, with regression coverage' };
  const commits: string[] = [];
  const candidates: string[] = [];
  const sessionIds: string[] = [];
  const calls = { implement: 0, review: 0, openReview: 0, interview: 0, verify: 0 };
  const receipts = new Map<string, { candidate: Candidate; review: Review }>();
  const events: string[] = [];
  let mainRecorded = false;
  const workspace: PreviewHost = {
    cwd, repo: 'local/combined', destination: 'refs/heads/destination', env: toolEnv, localCredentialFree: true,
    checks: [{ program: process.execPath, args: ['check.cjs'] }],
    async verifyReview(candidate, review) {
      calls.verify++;
      events.push('verify-review');
      const receipt = receipts.get(candidate.commit);

      assert.ok(receipt, 'only a completed independently dispatched approval has authority');
      assert.deepEqual(receipt, { candidate, review });
      assert.equal(await git('rev-parse', 'destination'), base, 'no early integration');

      return !denyAuthority;
    },
  };
  const provision: PreviewProvision = {
    isolation: 'established', cwd,
    implementer: { sessionId: 'original-claude', model: 'explicit-offline-claude', options: { tools: [], settingSources: [] },
      async *query({ prompt, options }) {
        sessionIds.push(options.resume!);
        assert.equal(options.cwd, cwd);
        assert.equal(options.model, 'explicit-offline-claude');

        if (options.resume === 'interview-claude') {
          assert.ok(mainRecorded);
          assert.deepEqual(options.tools, []);
          assert.deepEqual(options.mcpServers, {});
          calls.interview++;
          events.push('interview-implementer');
          yield { type: 'system', subtype: 'init', session_id: options.resume };
          yield { type: 'result', subtype: 'success', is_error: false, session_id: options.resume, result: 'Offline implementation retrospective' };

          return;
        }

        calls.implement++;
        events.push(`implement-${calls.implement}`);
        assert.equal(options.resume, 'original-claude');
        const binding = JSON.parse(prompt.split('Trusted admission: ')[1].split('\n')[0]);
        const payload = JSON.parse(prompt.split('Task input: ')[1]);

        assert.equal(payload.round, calls.implement);
        assert.equal(payload.work.base, base);
        assert.equal(payload.feedback, calls.implement === 1 ? '' : 'Negative inputs are wrong; add a negative-input regression');
        yield { type: 'system', subtype: 'init', session_id: options.resume };

        await writeFile(join(cwd, 'sum.cjs'), calls.implement === 1 ? 'module.exports = (a, b) => Math.abs(a + b);\n' : repaired);

        if (calls.implement === 2) await writeFile(join(cwd, 'check.cjs'), positive + 'assert.equal(sum(-2, -3), -5);\n');

        await git('add', 'sum.cjs', 'check.cjs');
        await git('commit', '-m', `offline implementation ${calls.implement}`);
        commits.push(await git('rev-parse', 'HEAD'));
        const client = new Client({ name: 'combined-offline', version: '1' });
        const [a, b] = InMemoryTransport.createLinkedPair();
        const server = options.mcpServers!.preview as { instance: { connect: (transport: unknown) => Promise<void> } };

        await server.instance.connect(a);
        await client.connect(b);

        try {
          const advertised = await client.listTools();

          assert.equal(advertised.tools[0].name, 'submit_implementation');
          const submitted = await client.callTool({ name: 'submit_implementation', arguments: { ...binding,
            result: { taskId: input.runId, changes: [{ repo: workspace.repo, base, commits: [...commits] }] },
          }, _meta: { 'claudecode/toolUseId': `combined-${calls.implement}` } });

          assert.notEqual(submitted.isError, true);
        } finally {
          await client.close();
        }

        yield { type: 'result', subtype: 'success', is_error: false, session_id: options.resume, result: 'Text is not the Changes result' };
      } },
    reviewer: { sessionId: 'original-opencode', model: 'explicit-offline-opencode', adapter: opencodeText('explicit-offline-opencode', { directory: cwd }),
      host: { async open(harness: any) {
        const interview = harness.name === 'preview-reviewer-interview';

        if (!interview) calls.openReview++;
        else assert.deepEqual(harness.tools, []);

        return { send(prompt: string) {
          const id = interview ? 'native-interview' : `native-review-${calls.review + 1}`;
          const operation = Promise.resolve().then(async () => {
            const sessionId = interview ? 'interview-opencode' : 'original-opencode';
            const context = { run: { runId: id } };
            const middleware = harness.middleware[0];
            const configured = middleware.onConfig({}, { modelOptions: {} });

            assert.equal(configured.modelOptions.sessionId, sessionId);
            sessionIds.push(sessionId);
            middleware.onChunk({ context }, { type: 'CUSTOM', name: 'opencode.session-id', value: { sessionId } });

            if (interview) {
              assert.ok(mainRecorded);
              assert.equal(await git('rev-parse', 'destination'), denyAuthority ? base : candidates[1]);
              calls.interview++;
              events.push('interview-reviewer');

              return { text: 'Offline review retrospective' };
            }

            calls.review++;
            events.push(`review-${calls.review}`);
            const binding = JSON.parse(prompt.split('Trusted admission: ')[1].split('\n')[0]);
            const payload = JSON.parse(prompt.split('Task input: ')[1]);
            const candidate: Candidate = payload.candidate;

            assert.equal(binding.candidate, candidate.commit);
            assert.equal(payload.check.ok, true, 'real automated checks passed before review');
            assert.equal(payload.check.commit, candidate.commit);
            assert.equal(await git('show', '-s', '--format=%P', candidate.commit), base);
            assert.equal(await git('rev-parse', `${candidate.commit}^{tree}`), await git('rev-parse', 'HEAD^{tree}'));
            assert.deepEqual(candidate.changes.changes[0].commits, commits);
            assert.equal(await git('rev-parse', 'destination'), base);
            candidates.push(candidate.commit);
            // Independent reviewer inspects the actual candidate behavior, not turn text.
            const negative = (await exec(process.execPath, ['-e', "console.log(require('./sum.cjs')(-2,-3))"], { cwd, env: toolEnv })).stdout.trim();

            assert.equal(negative, calls.review === 1 ? '5' : '-5');
            const review: Review = { decision: calls.review === 1 ? 'revise' : 'approve', commit: candidate.commit,
              feedback: calls.review === 1 ? 'Negative inputs are wrong; add a negative-input regression' : 'Exact squash reviewed' };
            const bridge = createToolBridgeCore(harness.tools, { threadId: 'combined-review', context });

            assert.equal(bridge.listTools()[0].name, 'submit_review');
            const result = await bridge.callTool('submit_review', { ...binding, result: review });

            assert.notEqual(result.isError, true);

            if (review.decision === 'approve') receipts.set(candidate.commit, structuredClone({ candidate, review }));

            return { text: 'Text is not approval' };
          });

          return Object.assign(operation, { id, status: () => 'completed', cancel: async () => {} });
        } };
      } } as unknown as Pick<HarnessHost, 'open'> },
    interviews: { implementerSessionId: 'interview-claude', reviewerSessionId: 'interview-opencode' },
  };
  const assembly = createPreviewDevelop({ workspace, agents: provision });
  const handler = assembly.workflow.handler;
  const runtime = defineWorkflowRuntime({ store: inMemoryWorkflowExecutionStore(), telemetry: false, workflows: {
    develop: { version: 'v1', load: async () => ({ ...assembly.workflow, handler: async ctx => {
      const observed: Ctx['step'] = async (id, fn, options) => {
        const value = await ctx.step(id, fn, options);

        if (id === 'record-main') {
          mainRecorded = true;
          events.push('record-main');
        }

        return value;
      };

      const output = await handler({ ...ctx, step: observed });

      await ctx.waitForEvent('finish', { id: 'offline-replay-boundary' });

      return output;
    } }) },
  } });

  return { cwd, git, base, input, runtime, commits, candidates, calls, events, sessionIds, workspace, provision };
}

test('combined native preview: real Git repair, typed submissions, exact squash fast-forward, separate interviews and effect-free replay', async t => {
  const f = await fixture(t);
  const started = await f.runtime.startRun({ workflowId: 'develop', runId: f.input.runId, input: f.input });

  assert.equal(started.kind, 'paused');
  assert.equal(f.calls.implement, 2);
  assert.equal(f.calls.review, 2);
  assert.equal(f.calls.openReview, 1, 'reviewer session is reused across repairs');
  assert.equal(f.calls.verify, 1);
  assert.equal(f.calls.interview, 2);
  assert.deepEqual(f.sessionIds, ['original-claude', 'original-opencode', 'original-claude', 'original-opencode', 'interview-claude', 'interview-opencode']);
  assert.deepEqual(f.events, ['implement-1', 'review-1', 'implement-2', 'review-2', 'verify-review', 'record-main', 'interview-implementer', 'interview-reviewer']);
  assert.notEqual(f.candidates[0], f.candidates[1]);
  assert.equal(await f.git('rev-parse', 'destination'), f.candidates[1]);
  assert.equal(await f.git('show', '-s', '--format=%P', 'destination'), f.base);
  assert.equal(await f.git('rev-list', '--count', `${f.base}..destination`), '1');
  assert.equal(await f.git('rev-list', '--count', `${f.base}..worker`), '2');
  assert.equal(await f.git('rev-parse', 'destination^{tree}'), await f.git('rev-parse', 'worker^{tree}'));
  assert.equal(await f.git('show', 'destination:sum.cjs'), repaired.trim());
  assert.equal(await f.git('status', '--porcelain'), '');
  const beforeFiles = await files(f.cwd);
  const beforeCalls = structuredClone(f.calls);
  const beforeSessions = [...f.sessionIds];
  const resumed = await f.runtime.deliverSignal({ runId: f.input.runId, signalId: 'finish-once', name: 'finish', payload: {} });

  assert.equal(resumed.kind, 'completed');
  assert.deepEqual(resumed.run!.output, { main: { status: 'integrated', commit: f.candidates[1] }, interviews: [
    { role: 'implementer', status: 'completed', response: 'Offline implementation retrospective' },
    { role: 'reviewer', status: 'completed', response: 'Offline review retrospective' },
  ] });
  assert.deepEqual(f.calls, beforeCalls, 'all completed native operations replay without new turns or authority calls');
  assert.deepEqual(f.sessionIds, beforeSessions);
  assert.deepEqual(await files(f.cwd), beforeFiles, 'no worktree, ref, reflog, index or object mutations on replay');
});

test('combined host refuses publication without independent authority, records blocked main before interviews', async t => {
  const f = await fixture(t, true);

  assert.equal((await f.runtime.startRun({ workflowId: 'develop', runId: f.input.runId, input: f.input })).kind, 'paused');
  assert.equal(await f.git('rev-parse', 'destination'), f.base);
  assert.equal(f.calls.verify, 1);
  assert.equal(f.calls.interview, 2);
  const before = await files(f.cwd);
  const beforeCalls = structuredClone(f.calls);
  const resumed = await f.runtime.deliverSignal({ runId: f.input.runId, signalId: 'finish-blocked', name: 'finish', payload: {} });
  const output = resumed.run!.output as { main: { status: string; reason: string } };

  assert.equal(resumed.kind, 'completed');
  assert.equal(output.main.status, 'blocked');
  assert.match(output.main.reason, /Unverified or stale review/);
  assert.deepEqual(f.calls, beforeCalls);
  assert.deepEqual(await files(f.cwd), before);
});

test('assembly rejects mismatched provisioning without turns or Git effects', async t => {
  const f = await fixture(t);
  const before = await files(f.cwd);

  assert.throws(() => createPreviewDevelop({ workspace: f.workspace, agents: { ...f.provision, cwd: '/different/repo' } }), /Matching trusted/);
  assert.throws(() => createPreviewDevelop(undefined as never), /Matching trusted/);
  assert.equal(f.calls.implement, 0);
  assert.equal(f.calls.review, 0);
  assert.deepEqual(await files(f.cwd), before);
});
